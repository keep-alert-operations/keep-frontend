import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Requirements: Q4, U5; preset operations 4; alert operations 24.
 * Feed and preset columns can be resized for as long as the page is open.
 */
const tenant = "00000000-0000-4000-8000-000000000001";
const preset = "00000000-0000-4000-8000-000000000002";
const me = "00000000-0000-4000-8000-000000000004";

const alert = (n: number, severity: string) => ({
  id: `00000000-0000-4000-8000-00000000010${n}`,
  revision: "3",
  message: `Synthetic alert ${n}`,
  severity,
  status: "firing",
  application: "payments-api",
  component: "db",
  schema_version: "v2",
  timestamp: "2026-10-26T12:00:00Z",
});
const group = (n: number, severity: string) => ({
  key: severity,
  total: "1",
  status: { firing: "1", acknowledged: "0", resolved: "0" },
  data: [alert(n, severity)],
  next_cursor: null,
});

async function setup(page: Page) {
  const calls: { method: string; path: string; query: URLSearchParams }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: me, display_name: "Test operator" },
          csrf_token: "resize-test-csrf",
          tenants: [
            {
              id: tenant,
              name: "Acme",
              kind: "specific",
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
    calls.push({
      method: route.request().method(),
      path,
      query: url.searchParams,
    });
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state") || path.endsWith("/health"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    if (path.endsWith("/presets/preview/groups"))
      return route.fulfill({
        json: {
          data: [group(1, "critical"), group(2, "high")],
          meta: { total: "2", group_count: "2", group_by: "severity" },
          next_group_cursor: null,
        },
      });
    if (path.endsWith(`/presets/${preset}`))
      return route.fulfill({
        json: {
          data: {
            id: preset,
            revision: "7",
            name: "Payments on-call",
            cel: "true",
            columns: ["severity", "message", "application", "component"],
            sort: [{ field: "timestamp", direction: "desc" }],
            group_by: "severity",
          },
        },
      });
    return route.fulfill({
      json: {
        data: path.endsWith("/alerts")
          ? [alert(1, "critical"), alert(2, "high")]
          : [],
        meta: { total: "2" },
        next_cursor: null,
      },
    });
  });
  return calls;
}

/** Rounded widths of the table's resizable columns, by heading. */
const widths = (table: Locator) =>
  table
    .getByRole("columnheader")
    .filter({ has: table.page().getByRole("separator") })
    .evaluateAll((cells) =>
      Object.fromEntries(
        cells.map((cell) => [
          cell.textContent!.replace(/ [↑↓]$/, ""),
          Math.round(cell.getBoundingClientRect().width),
        ]),
      ),
    );

async function drag(page: Page, handle: Locator, by: number) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 5 });
  await page.mouse.up();
}

test("dragging a heading's edge resizes that column until the Feed is left", async ({
  page,
}) => {
  const calls = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  const table = page.getByRole("table", { name: "Alerts", exact: true });
  await expect(table.getByText("Synthetic alert 1")).toBeVisible();
  const before = await widths(table);
  expect(Object.keys(before)).toEqual([
    "Severity",
    "Alert",
    "Status",
    "Last received",
    "Ownership",
    "Incident",
  ]);

  await drag(
    page,
    table.getByRole("separator", { name: "Resize Severity column" }),
    60,
  );
  const wider = { ...before, Severity: before.Severity + 60 };
  expect(await widths(table)).toEqual(wider);
  // Rows follow the headings.
  const status = (await table
    .getByRole("columnheader", { name: "Status" })
    .boundingBox())!;
  const cell = (await table
    .locator('[data-field="status"]')
    .first()
    .boundingBox())!;
  expect(Math.abs(cell.x - status.x)).toBeLessThan(1);

  // Releasing over the heading is not a click on it; a click still sorts.
  const sorts = () => calls.filter((call) => call.query.has("sort")).length;
  expect(sorts()).toBe(0);
  await table.getByRole("button", { name: "Severity" }).click();
  await expect.poll(sorts).toBe(1);
  await expect(
    table.getByRole("columnheader", { name: "Severity ↑" }),
  ).toBeVisible();
  expect(await widths(table)).toEqual(wider);

  await page.getByRole("link", { name: "Incidents", exact: true }).click();
  await expect(page).toHaveURL(`/tenants/${tenant}/incidents`);
  await page.getByRole("link", { name: "Feed", exact: true }).click();
  await expect(table.getByText("Synthetic alert 1")).toBeVisible();
  expect(await widths(table)).toEqual(before);
});

test("a preset's group tables share the widths, set by mouse or keyboard and never saved", async ({
  page,
}) => {
  const calls = await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${preset}`);
  const critical = page.getByRole("table", { name: "Alerts: Critical" });
  const high = page.getByRole("table", { name: "Alerts: High" });
  await expect(high.getByText("Synthetic alert 2")).toBeVisible();
  const before = await widths(critical);
  expect(Object.keys(before)).toEqual(["Alert", "Application", "Component"]);

  const handle = high.getByRole("separator", {
    name: "Resize Application column",
  });
  await handle.focus();
  await expect(handle).toHaveAttribute(
    "aria-valuenow",
    String(before.Application),
  );
  await handle.press("ArrowLeft");
  await handle.press("ArrowLeft");
  const narrower = { ...before, Application: before.Application - 32 };
  expect(await widths(high)).toEqual(narrower);
  expect(await widths(critical)).toEqual(narrower);

  // A column stops at a width that keeps its handle in reach.
  await drag(
    page,
    critical.getByRole("separator", { name: "Resize Component column" }),
    -900,
  );
  expect(await widths(high)).toEqual({ ...narrower, Component: 64 });
  expect(calls.filter((call) => call.method === "PUT")).toEqual([]);

  await page.reload();
  await expect(high.getByText("Synthetic alert 2")).toBeVisible();
  expect(await widths(high)).toEqual(before);
});
