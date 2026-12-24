import { expect, test, type Page } from "@playwright/test";

/*
 * Requirements: REV-85; alert operations 3; preset operations 6; UI acceptance
 * A9 (approved mock https://claude.ai/artifact/FvUWZPMnk8h1vDJUuJnN1U).
 * A v2 alert's environment shows capitalised (Stage) in Details after Site, in
 * the Feed's group headers and in a preset's Environment column. The fixed
 * Global tenant holds only v1 alerts, which have none, so it offers no
 * Environment, like Site.
 */

const tenant = "00000000-0000-4000-8000-000000000001";
const stageId = "00000000-0000-4000-8000-000000000011";
const productionId = "00000000-0000-4000-8000-000000000012";
const base = {
  revision: "1",
  schema_version: "v2",
  message: "5xx responses above 5%",
  application: "checkout-api",
  object: null,
  component: "api-gateway",
  node_name: null,
  site: "tlv-dc1",
  operator: "00000000-0000-4000-8000-000000000005",
  operator_display_name: "Payments Grafana",
  provider: "grafana",
  impact: "Checkout errors",
  runbook_url: null,
  severity: "high",
  status: "firing",
  display_status: "firing",
  assignee_id: null,
  suppressed: false,
  timestamp: "2026-12-19T09:00:00Z",
  first_received_at: "2026-12-19T08:50:00Z",
  occurrence_number: "1",
};
const stage = {
  ...base,
  id: stageId,
  name: "checkout-api error rate",
  environment: "stage",
};
const production = {
  ...base,
  id: productionId,
  name: "checkout-api error rate",
  environment: "production",
  severity: "critical",
};

async function setup(page: Page, kind: "global" | "specific" = "specific") {
  const groups: unknown[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: "reviewer", display_name: "Design reviewer" },
          csrf_token: "test-csrf",
          tenants: [
            {
              id: tenant,
              name: kind === "global" ? "Global" : "Payments",
              kind,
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
    if (path.endsWith("/alerts/groups")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      groups.push(body.group_by);
      return route.fulfill({
        json: {
          data: [
            {
              key: "production",
              total: "1",
              severity: { critical: "1", high: "0", warning: "0", clear: "0" },
              data: [production],
              next_cursor: null,
            },
            {
              key: "stage",
              total: "1",
              severity: { critical: "0", high: "1", warning: "0", clear: "0" },
              data: [stage],
              next_cursor: null,
            },
          ],
          meta: { total: "2", group_count: "2", group_by: body.group_by },
          next_group_cursor: null,
        },
      });
    }
    for (const row of [stage, production])
      if (path.endsWith(`/alerts/${row.id}`))
        return route.fulfill({ json: { data: row } });
    if (path.endsWith("/alerts") || path.endsWith("/presets/preview"))
      return route.fulfill({
        json: {
          data: [production, stage],
          meta: { total: "2" },
          next_cursor: null,
        },
      });
    return route.fulfill({
      json: { data: [], meta: { total: "0" }, next_cursor: null },
    });
  });
  return { groups };
}

test("the Feed groups alerts by environment under capitalised headers", async ({
  page,
}) => {
  // Requirements: REV-85; REV-44; preset operations 6; UI acceptance A9.
  const { groups } = await setup(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  await page.getByRole("button", { name: "Group by", exact: true }).click();
  const items = (await page.getByRole("menuitemradio").allTextContents()).map(
    (text) => text.trim(),
  );
  // Environment comes right after Alert name, as in the mock.
  expect(items.slice(0, 5)).toEqual([
    "No grouping",
    "Severity",
    "Status",
    "Alert name",
    "Environment",
  ]);
  await page.getByRole("menuitemradio", { name: "Environment" }).click();
  await expect(
    page.getByRole("button", { name: "Group by Environment" }),
  ).toBeVisible();
  await expect.poll(() => groups).toContain("environment");
  const grouped = page.getByRole("region", {
    name: "Alerts grouped by Environment",
  });
  await expect(grouped.locator(".ag-value")).toHaveText([
    "Production",
    "Stage",
  ]);
  await expect(
    grouped.getByRole("region", { name: "Stage, 1 alert" }),
  ).toBeVisible();
});

test("Global's Feed offers no Environment grouping", async ({ page }) => {
  // Requirements: REV-85; REV-77; UI acceptance A9.
  await setup(page, "global");
  await page.goto(`/tenants/${tenant}/alerts`);
  await page.getByRole("button", { name: "Group by", exact: true }).click();
  await expect(page.getByRole("menuitemradio").first()).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", { name: "Environment" }),
  ).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { name: "Site" })).toHaveCount(
    0,
  );
});

test("a stage alert's details show Stage after Site", async ({ page }) => {
  // Requirements: REV-85; alert operations 3; UI acceptance A9.
  await setup(page);
  await page.goto(`/tenants/${tenant}/alerts/${stageId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "checkout-api error rate",
  );
  const details = page.getByRole("region", { name: "Details" });
  const labels = details.locator(".ad-fields dt");
  await expect(labels.nth(3)).toHaveText("Site");
  await expect(labels.nth(4)).toHaveText("Environment");
  await expect(
    details.locator(".fld", { hasText: "Environment" }).locator("dd"),
  ).toHaveText("Stage");
});

test("a preset's Environment column shows each alert's environment", async ({
  page,
}) => {
  // Requirements: REV-85; preset operations 6; UI acceptance A9.
  await setup(page);
  await page.goto(`/tenants/${tenant}/presets/new`);
  await page.getByLabel("Name", { exact: true }).fill("By environment");
  await page.getByRole("tab", { name: /^Columns/ }).click();
  // A ticked column leaves this list, so check() would wait for a tick forever.
  await page
    .locator(".pe-add-list label", { hasText: "Environment" })
    .getByRole("checkbox")
    .click();
  await expect(
    page
      .getByRole("list", { name: "Columns, in order", exact: true })
      .locator(".pe-col-label")
      .last(),
  ).toHaveText("Environment");
  const preview = page.getByRole("region", { name: "Draft preview" });
  await expect(
    preview.getByRole("columnheader").filter({ hasText: "Environment" }),
  ).toHaveCount(1);
  const headers = (
    await preview.getByRole("columnheader").allTextContents()
  ).map((text) => text.trim());
  const column = headers.findIndex((text) => text.startsWith("Environment"));
  const cell = (id: string) =>
    preview.locator(`[data-alert-id="${id}"] [role="cell"]`).nth(column);
  await expect(cell(stageId)).toHaveText("Stage");
  await expect(cell(productionId)).toHaveText("Production");
});
