import { expect, test, type Page } from "@playwright/test";

/*
 * Requirements: REV-45; REV-77; REV-86; preset operations 6.
 * The Assigned to me quick view filters on the signed-in principal's ID,
 * counts like the other views and is never saved. Pressing the selected
 * view again turns it off; with none left All is on. Several views can be on
 * at once: views of one group combine with OR, groups with AND (REV-86). The
 * tenant is Global, so its alert is v1 and its severity views are Error,
 * Major and Warning (REV-77).
 */

const tenant = "00000000-0000-4000-8000-000000000001";
const presetId = "00000000-0000-4000-8000-000000000003";
const me = "00000000-0000-4000-8000-000000000004";
const mine = `assignee_id == "${me}"`;
const row = {
  id: "00000000-0000-4000-8000-000000000002",
  revision: "4",
  message: "Database latency",
  application: "payments",
  object: "postgres",
  severity: "error",
  schema_version: "v1",
  status: "firing",
  display_status: "acknowledged",
  assignee_id: me,
  timestamp: "2026-10-27T10:00:00Z",
};

async function setup(page: Page) {
  const feeds: URLSearchParams[] = [];
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: me, display_name: "Design reviewer" },
          csrf_token: "test-csrf",
          tenants: [
            {
              id: tenant,
              name: "Global",
              kind: "global",
              role: "edit",
              revision: "1",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state") || path.endsWith("/health"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    if (route.request().method() === "POST")
      posts.push({ path, body: route.request().postDataJSON() });
    if (path.endsWith("/alerts/counts")) {
      const queries = route.request().postDataJSON().queries as {
        id: string;
      }[];
      return route.fulfill({
        json: {
          data: {
            counts: Object.fromEntries(
              queries.map((query) => [
                query.id,
                query.id === "mine" ? "1" : "3",
              ]),
            ),
          },
        },
      });
    }
    if (path.endsWith(`/presets/${presetId}`))
      return route.fulfill({
        json: {
          data: {
            id: presetId,
            name: "Payments on-call",
            cel: 'application == "payments"',
            sort: [{ field: "timestamp", direction: "desc" }],
            columns: ["severity", "display_status", "message", "assignee_id"],
            group_by: null,
            revision: "12",
          },
        },
      });
    if (path.endsWith("/alerts")) feeds.push(url.searchParams);
    return route.fulfill({
      json: { data: [row], meta: { total: "1" }, next_cursor: null },
    });
  });
  return { feeds, posts };
}

test("Assigned to me filters the Feed on the signed-in user and shows its count", async ({
  page,
}) => {
  const { feeds, posts } = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  const group = page.getByRole("group", { name: "Quick views, not saved" });
  const view = group.getByRole("button", { name: "Assigned to me" });
  await expect(view).toHaveText(/^Assigned to me1$/);
  const counts = posts.find((post) => post.path.endsWith("/alerts/counts"));
  expect(counts?.body.queries).toContainEqual(
    expect.objectContaining({ id: "mine", cel: `(true) && (${mine})` }),
  );
  await view.click();
  await expect(view).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => feeds.at(-1)?.get("cel")).toBe(`(true) && (${mine})`);
  await group.getByRole("button", { name: "All", exact: true }).click();
  await expect.poll(() => feeds.at(-1)?.get("cel")).toBe("true");
});

test("pressing the selected quick view again returns to All", async ({
  page,
}) => {
  const { feeds } = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  const group = page.getByRole("group", { name: "Quick views, not saved" });
  const all = group.getByRole("button", { name: "All", exact: true });
  for (const [name, cel] of [
    ["Error", 'severity == "error"'],
    ["Major", 'severity == "major"'],
    ["Assigned to me", mine],
  ]) {
    const view = group.getByRole("button", { name, exact: true });
    await view.click();
    await expect(view).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => feeds.at(-1)?.get("cel"))
      .toBe(`(true) && (${cel})`);
    await view.click();
    await expect(view).toHaveAttribute("aria-pressed", "false");
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => feeds.at(-1)?.get("cel")).toBe("true");
  }
  await all.click();
  await expect(all).toHaveAttribute("aria-pressed", "true");
});

test("Assigned to me narrows saved preset results without saving", async ({
  page,
}) => {
  const { posts } = await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${presetId}`);
  await page
    .getByRole("group", { name: "Quick views, not saved" })
    .getByRole("button", { name: "Assigned to me" })
    .click();
  await expect
    .poll(
      () =>
        posts.filter((post) => post.path.endsWith("/presets/preview")).at(-1)
          ?.body.cel,
    )
    .toBe(`(application == "payments") && (${mine})`);
  expect(posts.some((post) => post.path.endsWith(`/presets/${presetId}`))).toBe(
    false,
  );
});

const error = 'severity == "error"',
  major = 'severity == "major"',
  firing = 'display_status == "firing"';

test("several quick views combine on the Feed: OR within a group, AND across groups", async ({
  page,
}) => {
  const { feeds, posts } = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  const group = page.getByRole("group", { name: "Quick views, not saved" });
  const button = (name: string) =>
    group.getByRole("button", { name, exact: true });
  const all = button("All");
  // Clicked out of bar order: the CEL still follows the bar.
  for (const name of ["Assigned to me", "Firing", "Major", "Error"])
    await button(name).click();
  for (const name of ["Error", "Major", "Firing", "Assigned to me"])
    await expect(button(name)).toHaveAttribute("aria-pressed", "true");
  await expect(button("Warning")).toHaveAttribute("aria-pressed", "false");
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() => feeds.at(-1)?.get("cel"))
    .toBe(`(true) && ((${error}) || (${major})) && (${firing}) && (${mine})`);

  // Pressing a selected view turns off only that view.
  await button("Error").click();
  await expect(button("Error")).toHaveAttribute("aria-pressed", "false");
  await expect(button("Major")).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => feeds.at(-1)?.get("cel"))
    .toBe(`(true) && (${major}) && (${firing}) && (${mine})`);

  // All turns every view off.
  await all.click();
  await expect(all).toHaveAttribute("aria-pressed", "true");
  for (const name of ["Major", "Firing", "Assigned to me"])
    await expect(button(name)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => feeds.at(-1)?.get("cel")).toBe("true");

  // Each view still counts on its own, whatever is selected.
  for (const counts of posts.filter((post) =>
    post.path.endsWith("/alerts/counts"),
  ))
    expect(counts.body.queries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "all", cel: "true" }),
        expect.objectContaining({ id: "error", cel: `(true) && (${error})` }),
        expect.objectContaining({ id: "firing", cel: `(true) && (${firing})` }),
      ]),
    );
});

test("several quick views narrow saved preset results and the editor preview without saving", async ({
  page,
}) => {
  const { posts } = await setup(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      new URL(request.url()).pathname.endsWith(`/presets/${presetId}`)
    )
      writes.push(request.method());
  });
  let since = 0;
  const previewCel = () =>
    posts
      .slice(since)
      .filter((post) => post.path.endsWith("/presets/preview"))
      .at(-1)?.body.cel;
  const combined = `(application == "payments") && ((${error}) || (${major})) && (${firing})`;
  const pick = async () => {
    const group = page.getByRole("group", { name: "Quick views, not saved" });
    for (const name of ["Error", "Major", "Firing"])
      await group.getByRole("button", { name, exact: true }).click();
  };

  await page.goto(`/tenants/${tenant}/presets/${presetId}`);
  await pick();
  await expect.poll(previewCel).toBe(combined);

  since = posts.length;
  await page.goto(`/tenants/${tenant}/presets/${presetId}/edit`);
  await expect.poll(previewCel).toBe('application == "payments"');
  await pick();
  await expect.poll(previewCel).toBe(combined);
  expect(writes).toEqual([]);
});
