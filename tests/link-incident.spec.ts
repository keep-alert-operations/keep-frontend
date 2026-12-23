import { expect, test, type Page } from "@playwright/test";

const tenant = "00000000-0000-4000-8000-000000000001";
const principal = "00000000-0000-4000-8000-0000000000aa";
const free = {
  id: "00000000-0000-4000-8000-000000000101",
  revision: "4",
  message: "Disk almost full",
  application: "payments",
  severity: "critical",
  status: "firing",
  assignee_id: null,
  active_incident_id: null,
};
const owned = {
  ...free,
  id: "00000000-0000-4000-8000-000000000102",
  message: "Checkout latency",
  active_incident_id: "00000000-0000-4000-8000-000000000201",
  active_incident_title: "Checkout degraded",
};
const incidents = [
  {
    id: "00000000-0000-4000-8000-000000000201",
    revision: "7",
    title: "Checkout degraded",
    severity: "high",
    status: "investigating",
  },
  {
    id: "00000000-0000-4000-8000-000000000202",
    revision: "3",
    title: "Storage pressure",
    severity: "critical",
    status: "open",
  },
];

async function setup(
  page: Page,
  role = "edit",
  options: {
    alerts?: Record<string, unknown>[];
    active?: () => Record<string, unknown>[];
    refuse?: (path: string) => { code: string; message: string } | undefined;
  } = {},
) {
  const alerts = options.alerts ?? [free, owned];
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: principal, display_name: "Reviewer" },
          csrf_token: "test-csrf",
          tenants: [
            {
              id: tenant,
              name: "Payments",
              kind: "global",
              role,
              revision: "1",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && /\/incidents(\/|$)/.test(path)) {
      posts.push({ path, body: request.postDataJSON() });
      const refused = options.refuse?.(path);
      if (refused)
        return route.fulfill({ status: 409, json: { error: refused } });
      return route.fulfill({ json: { data: incidents[1], meta: {} } });
    }
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state") || path.endsWith("/health"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    const incident = incidents.find((item) => path.endsWith(`/${item.id}`));
    if (incident) return route.fulfill({ json: { data: incident, meta: {} } });
    const alert = alerts.find((item) => path.endsWith(`/${item.id}`));
    if (alert) return route.fulfill({ json: { data: alert, meta: {} } });
    return route.fulfill({
      json: {
        data: path.endsWith("/alerts")
          ? alerts
          : path.endsWith("/incidents")
            ? (options.active?.() ?? incidents)
            : [],
        meta: { total: "2" },
        next_cursor: null,
      },
    });
  });
  return posts;
}

/**
 * Requirements: REV-48; incident operations 5–6. The Feed row menu links an
 * unowned alert to the chosen active incident at that incident's revision.
 */
test("the Feed row menu links an alert to an incident", async ({ page }) => {
  const posts = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  await page
    .getByRole("button", { name: "Actions for Disk almost full" })
    .click();
  await page.getByRole("menuitem", { name: "Link to incident" }).click();

  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await expect(dialog).toBeVisible();
  await expect(page.locator("#link-inc-q")).toBeFocused();
  const link = dialog.getByRole("button", { name: "Link to incident" });
  await expect(link).toBeDisabled();
  await dialog.getByRole("radio", { name: "Storage pressure" }).check();
  await link.click();

  await expect(dialog).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0].path).toBe(
    `/api/tenants/${tenant}/incidents/${incidents[1].id}/alerts/link`,
  );
  expect(posts[0].body).toMatchObject({
    expected_revision: "3",
    alert_ids: [free.id],
  });
});

/**
 * Requirements: REV-48; incident operations 5–6. An alert another active
 * incident owns is moved explicitly, never silently taken by Link.
 */
test("the alert page moves an owned alert to another incident", async ({
  page,
}) => {
  const posts = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts/${owned.id}`);
  await page.getByRole("button", { name: "Link to incident" }).click();

  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await expect(dialog).toContainText("is linked to Checkout degraded");
  await expect(
    dialog.getByRole("radio", { name: "Checkout degraded" }),
  ).toBeDisabled();
  await expect(dialog.getByText("Linked here")).toBeVisible();
  await dialog.getByRole("radio", { name: "Storage pressure" }).check();
  await dialog.getByRole("button", { name: "Move to incident" }).click();

  await expect(dialog).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0].path).toBe(`/api/tenants/${tenant}/incidents/move-alerts`);
  expect(posts[0].body).toMatchObject({
    source_id: incidents[0].id,
    destination_id: incidents[1].id,
    source_revision: "7",
    destination_revision: "3",
    alert_ids: [owned.id],
  });
});

/**
 * Requirements: REV-90; incident operations 1, 2 and 5. The Feed row menu
 * creates an incident holding the alert; severity is always a choice.
 */
test("the Feed row menu links an alert to a new incident", async ({ page }) => {
  const tabbed = { ...free, message: "Disk\talmost\r\nfull" };
  const posts = await setup(page, "edit", { alerts: [tabbed] });
  await page.goto(`/tenants/${tenant}/alerts`);
  await page.getByRole("button", { name: /^Actions for Disk/ }).click();
  await page.getByRole("menuitem", { name: "Link to incident" }).click();

  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await dialog
    .getByRole("button", { name: "New incident", exact: true })
    .click();
  const title = dialog.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue("Disk almost full");
  const severity = dialog.getByRole("radiogroup", { name: "Severity" });
  await expect(severity.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(dialog).toContainText("The alert is Critical.");

  const create = dialog.getByRole("button", { name: "Create and link" });
  await title.fill("  ");
  await create.click();
  await expect(dialog.getByText("Enter a title.")).toBeVisible();
  await expect(dialog.getByText("Choose a severity.")).toBeVisible();
  expect(posts).toHaveLength(0);

  await title.fill("Storage is filling up");
  await dialog.getByLabel(/^Description/).fill("Started after the backup.");
  await severity.getByRole("radio", { name: "High" }).click();
  await create.click();

  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(`/tenants/${tenant}/alerts`);
  expect(posts).toHaveLength(1);
  expect(posts[0].path).toBe(`/api/tenants/${tenant}/incidents`);
  expect(posts[0].body).toEqual({
    command_id: expect.any(String),
    title: "Storage is filling up",
    description: "Started after the backup.",
    severity: "high",
    alert_ids: [free.id],
  });
});

/**
 * Requirements: REV-90; incident operations 6 and 18; system completion 6.
 * Someone links the alert while the form is open: nothing typed is lost, the
 * dialog shows the current owner, and only another press sends the move.
 */
test("a conflict while creating keeps the draft and shows the current owner", async ({
  page,
}) => {
  const alert: Record<string, unknown> = { ...free };
  const source: Record<string, unknown> = { ...incidents[0] };
  let attempts = 0;
  const posts = await setup(page, "edit", {
    alerts: [alert],
    refuse: () => {
      attempts += 1;
      if (attempts === 1) {
        Object.assign(alert, {
          revision: "5",
          active_incident_id: source.id,
          active_incident_title: source.title,
        });
        return { code: "ownership_conflict", message: "Already owned." };
      }
      if (attempts === 2) {
        source.revision = "8";
        return { code: "revision_conflict", message: "The resource changed." };
      }
    },
  });
  await page.route(`**/api/**/incidents/${source.id}`, (route) =>
    route.fulfill({ json: { data: source, meta: {} } }),
  );
  await page.goto(`/tenants/${tenant}/alerts`);
  await page
    .getByRole("button", { name: "Actions for Disk almost full" })
    .click();
  await page.getByRole("menuitem", { name: "Link to incident" }).click();
  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await dialog
    .getByRole("button", { name: "New incident", exact: true })
    .click();
  const title = dialog.getByLabel("Title", { exact: true });
  await title.fill("Split from checkout");
  await dialog.getByRole("radio", { name: "Low" }).click();
  await dialog.getByRole("button", { name: "Create and link" }).click();

  const move = dialog.getByRole("button", { name: "Create and move" });
  await expect(move).toBeEnabled();
  await expect(dialog).toContainText("is linked to Checkout degraded");
  await expect(dialog.getByRole("alert")).toContainText("Already owned.");
  await expect(title).toHaveValue("Split from checkout");
  expect(posts).toHaveLength(1);

  await move.click();
  await expect(dialog.getByRole("alert")).toContainText("resource changed");
  await expect(move).toBeEnabled();
  await expect(title).toHaveValue("Split from checkout");
  expect(posts).toHaveLength(2);

  await move.click();
  await expect(dialog).toHaveCount(0);
  const path = `/api/tenants/${tenant}/incidents`;
  expect(posts.map((post) => post.path)).toEqual([
    path,
    `${path}/move-to-new`,
    `${path}/move-to-new`,
  ]);
  expect(posts.slice(1).map((post) => post.body.source_revision)).toEqual([
    "7",
    "8",
  ]);
  expect(posts[2].body).toEqual({
    command_id: expect.any(String),
    title: "Split from checkout",
    description: "",
    severity: "low",
    alert_ids: [free.id],
    source_id: source.id,
    source_revision: "8",
  });
});

/**
 * Requirements: REV-90; incident operations 5. One failed read of the current
 * owner after a conflict can be repeated, so the typed values are not stuck.
 */
test("a failed read after a conflict can be tried again", async ({ page }) => {
  const alert: Record<string, unknown> = { ...free };
  let reads = 0;
  const posts = await setup(page, "edit", {
    alerts: [alert],
    refuse: () => {
      if (alert.active_incident_id) return;
      Object.assign(alert, {
        revision: "5",
        active_incident_id: incidents[0].id,
      });
      return { code: "ownership_conflict", message: "Already owned." };
    },
  });
  await page.route(`**/api/**/incidents/${incidents[0].id}`, (route) =>
    (reads += 1) === 1
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Try later." } },
        })
      : route.fulfill({ json: { data: incidents[0], meta: {} } }),
  );
  await page.goto(`/tenants/${tenant}/alerts/${free.id}`);
  await page.getByRole("button", { name: "Link to incident" }).click();
  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await dialog
    .getByRole("button", { name: "New incident", exact: true })
    .click();
  await dialog.getByLabel("Title", { exact: true }).fill("Typed before");
  await dialog.getByRole("radio", { name: "Low" }).click();
  await dialog.getByRole("button", { name: "Create and link" }).click();
  const move = dialog.getByRole("button", { name: "Create and move" });
  await expect(dialog).toContainText("Try later.");
  await expect(move).toBeDisabled();
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(move).toBeEnabled();
  await move.click();
  await expect(dialog).toHaveCount(0);
  expect(posts[1].body).toMatchObject({
    title: "Typed before",
    source_id: incidents[0].id,
    source_revision: "7",
  });
});

/**
 * Requirements: REV-90; incident operations 2. A starting title fits the field,
 * which counts an emoji as two characters, so it can be edited and sent.
 */
test("a long emoji name gives a title that can be edited", async ({ page }) => {
  const posts = await setup(page, "edit", {
    alerts: [{ ...free, name: "\u{1F525}".repeat(150) }],
  });
  await page.goto(`/tenants/${tenant}/alerts/${free.id}`);
  await page.getByRole("button", { name: "Link to incident" }).click();
  const dialog = page.getByRole("dialog", { name: "Link to incident" });
  await dialog
    .getByRole("button", { name: "New incident", exact: true })
    .click();
  const title = dialog.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue(`${"\u{1F525}".repeat(99)}…`);
  await title.press("End");
  await title.press("Backspace");
  await dialog.getByRole("radio", { name: "Low" }).click();
  await dialog.getByRole("button", { name: "Create and link" }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts[0].body.title).toBe("\u{1F525}".repeat(99));
});

/** Requirements: REV-90; incident operations 5. An empty list offers the form. */
test("a list without incidents offers a new incident", async ({ page }) => {
  await setup(page, "edit", { active: () => [] });
  await page.goto(`/tenants/${tenant}/alerts/${free.id}`);
  await page.getByRole("button", { name: "Link to incident" }).click();
  const list = page.getByRole("radiogroup", { name: "Active incidents" });
  await expect(list).toContainText("No active incidents.");
  await list.getByRole("button", { name: "New incident" }).click();
  await expect(page.locator("#link-inc-name")).toBeFocused();
  await expect(page.locator("#link-inc-name")).toHaveValue("Disk almost full");
});

/** Requirements: REV-48; incident operations 5. Escape closes without linking. */
test("Escape closes the dialog and returns focus", async ({ page }) => {
  const posts = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts/${free.id}`);
  const open = page.getByRole("button", { name: "Link to incident" });
  await open.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(posts).toHaveLength(0);
});

/** Requirements: REV-48; incident operations 5. Viewers cannot link. */
test("viewers see no link action", async ({ page }) => {
  await setup(page, "view");
  await page.goto(`/tenants/${tenant}/alerts/${free.id}`);
  await expect(page.getByText("Disk almost full").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Link to incident" }),
  ).toHaveCount(0);
});

/**
 * Requirements: REV-59; incident operations 15. An alert opened from an
 * incident names that incident in its breadcrumb and returns to it, and
 * Previous and Next follow the linked alerts. A direct link starts at Feed.
 */
test("an alert opened from an incident keeps the incident as its path", async ({
  page,
}) => {
  await setup(page);
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  const incidentHref = `/tenants/${tenant}/incidents/${incidents[0].id}`;

  await page.goto(`/tenants/${tenant}/alerts/${owned.id}`);
  await expect(crumbs.getByRole("link", { name: "Feed" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "← Back to incident" }),
  ).toHaveCount(0);

  await page.goto(incidentHref);
  await page
    .getByRole("table", { name: "Linked alerts" })
    .getByRole("link", { name: "Checkout latency" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Checkout latency", level: 1 }),
  ).toBeVisible();
  await expect(crumbs.getByRole("link", { name: "Feed" })).toHaveCount(0);
  await expect(
    crumbs.getByRole("link", { name: "Incidents", exact: true }),
  ).toHaveAttribute("href", `/tenants/${tenant}/incidents`);
  await expect(
    crumbs.getByRole("link", { name: "Checkout degraded" }),
  ).toHaveAttribute("href", incidentHref);
  await expect(
    page.getByRole("button", { name: "Next alert in list" }),
  ).toBeDisabled();

  await page.getByRole("button", { name: "Previous alert in list" }).click();
  await expect(
    page.getByRole("heading", { name: "Disk almost full", level: 1 }),
  ).toBeVisible();
  await expect(
    crumbs.getByRole("link", { name: "Checkout degraded" }),
  ).toBeVisible();

  await page.getByRole("link", { name: "← Back to incident" }).click();
  await expect(page).toHaveURL(incidentHref);
  await expect(
    page.getByRole("heading", { name: "Checkout degraded", level: 1 }),
  ).toBeVisible();
});
