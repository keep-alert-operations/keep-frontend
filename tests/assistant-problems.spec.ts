import { expect, test, type Page } from "@playwright/test";

/**
 * Requirements: REV-82; assistant 15. Administration › Assistant: the list of
 * what the assistant got wrong, its row actions and the Picture view.
 */
const tenant = "00000000-0000-4000-8000-000000000002";
const me = "00000000-0000-4000-8000-000000000099";
const address = `/tenants/${tenant}/assistant`;
const now = new Date("2026-12-15T10:00:00Z");
const ago = (hours: number) =>
  new Date(now.getTime() - hours * 3_600_000).toISOString();

type Problem = Record<string, string | null> & { state: string };
function problem(number: number, times: number, more: Partial<Problem> = {}) {
  return {
    number: String(number),
    type: "misunderstood",
    wrong: `Asked about last night, it answered with the last ${number} hours.`,
    needs_fixing: "“Last night” should mean the evening and night before.",
    example: "Asked at 09:00 what fired last night. It searched from 09:00.",
    state: "open",
    times: String(times),
    users: "1",
    last_seen_at: ago(2),
    came_back: "0",
    revision: "1",
    ...more,
  } as Problem;
}

interface Server {
  problems: Problem[];
  service: { state: string; last_review_at: string | null };
  size: number;
  build: string;
  model: string;
  fail: boolean;
  /** Changes are stored, but their answer is lost. */
  lost: boolean;
  /** Page cursors have expired. */
  expired: boolean;
  changes: Record<string, unknown>[];
}

/** Keep with a problems list that behaves as keep-api's. */
async function setup(page: Page, problems: Problem[], superAdmin = true) {
  const server: Server = {
    problems,
    service: { state: "running", last_review_at: ago(0.07) },
    size: 50,
    build: "5f2c9e1",
    model: "local-model-32b",
    fail: false,
    lost: false,
    expired: false,
    changes: [],
  };
  await page.clock.setFixedTime(now);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: me, display_name: "Dana Levi" },
          csrf_token: "problems-csrf",
          global_super_admin: superAdmin,
          tenants: [
            {
              id: tenant,
              name: "Payments",
              kind: "specific",
              role: "admin",
              revision: "1",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    return route.fulfill({ json: { data: [], meta: {}, next_cursor: null } });
  });
  await page.route("**/api/admin/assistant/problems**", (route) => {
    if (server.fail)
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Unavailable" } },
      });
    const query = new URL(route.request().url()).searchParams;
    if (server.expired && query.has("cursor"))
      return route.fulfill({
        status: 409,
        json: { error: { code: "cursor_expired", message: "Expired" } },
      });
    const of = (state: string) =>
      server.problems.filter((item) => item.state === state);
    const state = query.get("state")!;
    const rows = of(state)
      .filter((item) => !query.has("came_back") || item.came_back !== "0")
      .sort((a, b) => Number(b.times) - Number(a.times));
    const from = Number(query.get("cursor") ?? 0);
    const size = Math.min(server.size, Number(query.get("limit")));
    return route.fulfill({
      json: {
        data: rows.slice(from, from + size),
        meta: {
          next_cursor: from + size < rows.length ? String(from + size) : null,
          counts: {
            open: String(of("open").length),
            fixed: String(of("fixed").length),
            dismissed: String(of("dismissed").length),
            came_back: String(
              of(state).filter((item) => item.came_back !== "0").length,
            ),
          },
          service: { ...server.service, chats_waiting: "0" },
          build: server.build,
          model: server.model,
        },
      },
    });
  });
  await page.route("**/api/admin/assistant/problems/*/state", (route) => {
    const body = route.request().postDataJSON();
    const number = new URL(route.request().url()).pathname.split("/").at(-2);
    const item = server.problems.find((one) => one.number === number)!;
    const repeated = server.changes.some(
      (change) => change.command_id === body.command_id,
    );
    server.changes.push({ number, ...body });
    if (repeated) return route.fulfill({ json: { data: item, meta: {} } });
    if (item.revision !== body.expected_revision)
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict", message: "Changed" } },
      });
    Object.assign(item, {
      state: body.state,
      revision: String(Number(item.revision) + 1),
      changed_at: now.toISOString(),
      changed_by: "Dana Levi",
      ...(body.state === "open" ? { came_back: "0" } : {}),
    });
    if (server.lost) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { data: item, meta: {} } });
  });
  return server;
}

const rows = (page: Page) => page.locator(".ap-row");
const view = (page: Page, name: RegExp) =>
  page
    .getByRole("group", { name: "Show problems" })
    .getByRole("button", { name });
const back = (page: Page) => page.getByRole("button", { name: /^Came back/ });

/** Requirements: REV-82; assistant 15; plan A7. */
test("the list shows each status and its row actions move an entry", async ({
  page,
}) => {
  const server = await setup(page, [
    problem(118, 9, { users: "4" }),
    problem(88, 1204, {
      type: "needless_question",
      came_back: "2",
      fixed_at: "2026-12-09T08:00:00Z",
      since_fix: "3",
    }),
    problem(112, 8, {
      state: "fixed",
      came_back: "1",
      changed_at: "2026-12-05T08:00:00Z",
      changed_by: "Omer Katz",
    }),
    problem(109, 2, {
      state: "dismissed",
      changed_at: "2026-12-08T08:00:00Z",
      changed_by: "Dana Levi",
    }),
  ]);
  await page.goto(address);
  await expect(
    page.getByRole("heading", { name: "Assistant problems", level: 1 }),
  ).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Administration" });
  await expect(tabs.getByRole("link", { name: "Assistant" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByText("Last chat reviewed 4 minutes ago"),
  ).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText("#88");
  await expect(rows(page).first()).toContainText("Came back twice");
  await expect(rows(page).first()).toContainText(
    "3 times since the fix on 9 December",
  );
  await expect(rows(page).first()).toContainText("1,204");
  await expect(rows(page).last()).toContainText("Misunderstood request");
  await expect(page.locator(".table-footer-bar")).toHaveText(
    "2 open problems · most frequent first",
  );

  await back(page).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator(".table-footer-bar")).toHaveText(
    "1 open problem that came back",
  );
  await back(page).click();

  await page.getByRole("button", { name: "Mark fixed #118" }).click();
  await expect(page.locator(".adm-note")).toHaveText(
    "Marked fixed. If it happens again, it comes back to Open.",
  );
  await expect(rows(page)).toHaveCount(1);
  await expect(view(page, /^Fixed 2$/)).toBeVisible();
  await page.getByRole("button", { name: "Dismiss #88" }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(
    page.getByText(
      "No open problems. New ones appear here as chats are reviewed.",
    ),
  ).toBeVisible();

  await view(page, /^Fixed/).click();
  await expect(rows(page).last()).toContainText(
    "Came backMarked fixed by Omer Katz on 5 December",
  );
  await view(page, /^Dismissed/).click();
  await expect(rows(page).last()).toContainText(
    "Dismissed by Dana Levi on 8 December",
  );
  await page.getByRole("button", { name: "Reopen #88" }).click();
  await expect(page.locator(".adm-note")).toHaveText("Moved back to Open.");
  await view(page, /^Open/).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).not.toContainText("Came back");
  expect(
    server.changes.map(({ number, state, expected_revision }) => [
      number,
      state,
      expected_revision,
    ]),
  ).toEqual([
    ["118", "fixed", "1"],
    ["88", "dismissed", "1"],
    ["88", "open", "2"],
  ]);
});

/** Requirements: REV-82; assistant 15. A status that changed meanwhile isn't
 * overwritten; the list shows what it is now. */
test("a status changed by someone else reloads the list", async ({ page }) => {
  const server = await setup(page, [problem(118, 9), problem(121, 7)]);
  await page.goto(address);
  await expect(rows(page)).toHaveCount(2);
  Object.assign(server.problems[0], { state: "fixed", revision: "2" });
  await page.getByRole("button", { name: "Dismiss #118" }).click();
  await expect(page.locator(".adm-note")).toHaveText(
    "Its status was changed meanwhile. This is the list now.",
  );
  await expect(rows(page)).toHaveCount(1);
  expect(server.problems[0].state).toBe("fixed");
});

/** Requirements: REV-82; assistant 15; shared commands. After an unknown outcome only
 * the same action can be repeated, so the page never announces another one. */
test("a change whose answer was lost is repeated, not replaced", async ({
  page,
}) => {
  const server = await setup(page, [problem(118, 9), problem(121, 7)]);
  server.lost = true;
  await page.goto(address);
  const fixed = page.getByRole("button", { name: "Mark fixed #118" });
  const dismiss = page.getByRole("button", { name: "Dismiss #118" });
  await fixed.click();
  await expect(rows(page).first()).toContainText("The outcome is uncertain.");
  await expect(dismiss).toBeDisabled();
  server.lost = false;
  await fixed.click();
  await expect(page.locator(".adm-note")).toHaveText(
    "Marked fixed. If it happens again, it comes back to Open.",
  );
  await expect(rows(page)).toHaveCount(1);
  expect(server.changes).toHaveLength(2);
  expect(server.changes[1]).toEqual(server.changes[0]);
});

/** Requirements: REV-82; assistant 15. A page cursor lives 15 minutes. */
test("Try again leaves an expired page for the first one", async ({ page }) => {
  const server = await setup(
    page,
    Array.from({ length: 5 }, (_, at) => problem(101 + at, 9 - at)),
  );
  server.size = 2;
  await page.goto(address);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(rows(page).first()).toContainText("#103");
  server.expired = true;
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(rows(page).first()).toContainText("#101");
});

/** Requirements: REV-82; assistant 15; plan A7 and A14. */
test("the page says when chats aren't reviewed and when it can't load", async ({
  page,
}) => {
  const server = await setup(page, [problem(118, 9)]);
  server.service = { state: "stopped", last_review_at: ago(12) };
  await page.goto(address);
  const banner = page.locator(".banner");
  await expect(banner).toHaveText(
    "Chats aren’t being reviewed. The last review was 12 hours ago. This list still works, and the waiting chats are reviewed when the service is back.",
  );
  await expect(rows(page)).toHaveCount(1);
  server.service = { state: "off", last_review_at: null };
  await view(page, /^Fixed/).click();
  await expect(banner).toContainText(
    "The assistant isn’t set up in this Keep.",
  );
  await expect(page.getByText("Nothing is marked fixed yet.")).toBeVisible();
  await expect(page.getByText("No chat reviewed yet")).toBeVisible();
  server.service.state = "running";
  server.fail = true;
  await view(page, /^Dismissed/).click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "The problems couldn’t be loaded. Try again in a moment.",
    }),
  ).toBeVisible();
  server.fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Nothing is dismissed.")).toBeVisible();
  await expect(banner).toHaveCount(0);
});

/** Requirements: REV-82; assistant 15; plan A6. */
test("only global super admins get the Assistant tab", async ({ page }) => {
  await setup(page, [problem(118, 9)], false);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/assistant/problems"))
      asked.push(request.url());
  });
  await page.goto(address);
  await expect(
    page.getByText("Assistant problems need global administration access."),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Administration" }).getByRole("link"),
  ).toHaveText(["Operators", "Permissions", "Access audit"]);
  expect(asked).toEqual([]);
});

/** Requirements: REV-82; assistant 15; plan A8. The longest allowed texts (160,
 * 160 and 280 characters) fit on pages that never scroll, and every entry is on
 * exactly one page, also when the list itself has several. */
for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
])
  test(`Picture view needs no scrolling at ${size.width}×${size.height}`, async ({
    page,
  }) => {
    const words = (length: number) =>
      "Wide words make wrapping measurable ".repeat(9).slice(0, length - 1) +
      ".";
    const long = {
      wrong: words(160),
      needs_fixing: words(160),
      example: words(280),
      came_back: "2",
      fixed_at: "2026-12-09T08:00:00Z",
      since_fix: "3",
    };
    const server = await setup(
      page,
      Array.from({ length: 9 }, (_, index) =>
        problem(100 + index, 50 - index, index % 2 ? {} : long),
      ),
    );
    server.size = 4;
    // The path of a model in a private registry, and a full commit hash.
    server.model =
      "/mnt/models/mistralai/Mistral-Small-3.2-24B-Instruct-2506-awq";
    server.build = "0b8f9cb2282cdec7715f597b5ba50ad813267d48";
    await page.setViewportSize(size);
    await page.addInitScript(() => localStorage.setItem("keep-theme", "dark"));
    await page.goto(address);
    await expect(rows(page)).toHaveCount(4);
    const opener = page.getByRole("button", { name: "Picture view" });
    await opener.click();
    const picture = page.getByRole("dialog", { name: "Picture view" });
    await expect(picture.getByRole("heading", { level: 1 })).toHaveText(
      "Keep assistant: 9 open problems",
    );
    await expect(picture).toContainText(
      `15 December 2026Keep API build ${server.build}, model ${server.model}`,
    );
    // The title keeps its line, however long the build and the model are.
    expect(
      await picture
        .getByRole("heading", { level: 1 })
        .evaluate((title) => title.getBoundingClientRect().height),
    ).toBeLessThan(50);
    await expect(picture).toHaveCSS("background-color", "rgb(255, 255, 255)");
    const list = picture.getByRole("list");
    const next = picture.getByRole("button", { name: "Next page" });
    const seen: string[] = [];
    for (let number = 1; ; number++) {
      await expect(picture).toContainText(new RegExp(`Page ${number} of \\d`));
      const box = await list.evaluate((element) => [
        element.scrollHeight - element.clientHeight,
        element.scrollWidth - element.clientWidth,
      ]);
      expect(box).toEqual([0, 0]);
      seen.push(...(await picture.locator(".ap-pic-no").allTextContents()));
      if (await next.isDisabled()) break;
      await next.click();
    }
    expect(seen).toEqual(
      Array.from({ length: 9 }, (_, index) => `#${100 + index}`),
    );
    await page.keyboard.press("Escape");
    await expect(picture).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
