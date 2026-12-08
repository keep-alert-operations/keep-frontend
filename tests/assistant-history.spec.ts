/**
 * "via assistant" on the preset, dashboard, maintenance and correlation-rule
 * history timelines (REV-79; assistant 8). Alert and incident history are in
 * assistant-results.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  me,
  omer,
  principal,
  setup,
  tenant,
  type Row,
} from "./assistant-fixtures";

const objectId = "00000000-0000-4000-8000-000000000301";
const presetId = "00000000-0000-4000-8000-000000000302";
const newer = "2026-12-07T09:05:00Z";
const older = "2026-12-07T08:05:00Z";
const revisions = (page: Page) =>
  page.getByRole("list", { name: "Retained revisions" }).getByRole("listitem");

/**
 * Answers one object's history the way keep-api does: the list, each retained
 * revision, and (for presets and dashboards) the current definition. Anything
 * else falls back to the assistant fixtures.
 */
async function history(
  page: Page,
  section: string,
  answers: { list: Row[]; detail: Record<string, Row>; current?: Row },
) {
  const base = `/api/tenants/${tenant}/${section}/${objectId}`;
  await page.route(
    (url) => url.pathname === base || url.pathname.startsWith(`${base}/`),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === `${base}/history`)
        return route.fulfill({
          json: { data: answers.list, meta: {}, next_cursor: null },
        });
      const revision = path.match(/\/history\/(\d+)$/)?.[1];
      if (revision && answers.detail[revision])
        return route.fulfill({
          json: { data: answers.detail[revision], meta: {} },
        });
      if (path === base && answers.current)
        return route.fulfill({ json: { data: answers.current, meta: {} } });
      return route.fallback();
    },
  );
}

/** A configuration_activity row as `activity`; `via` is null unless marked. */
function activity(
  revision: string,
  actor: { id: string; name: string },
  changed: string[],
  via: string | null,
) {
  return {
    kind: "updated",
    command_id: `00000000-0000-4000-8000-0000000004${revision.padStart(2, "0")}`,
    actor_id: actor.id,
    actor_label: actor.name,
    actor_display_name: actor.name,
    before_revision: String(Number(revision) - 1),
    after_revision: revision,
    changed_fields: changed,
    recorded_at: revision === "3" ? newer : older,
    via,
  };
}
const you = { id: principal, name: me };
const omerKatz = { id: omer, name: "Omer Katz" };

for (const section of ["presets", "dashboards"] as const) {
  /**
   * Requirements: REV-79; assistant 8; verification Keep assistant 17. The
   * preset and dashboard history list and revision detail show "via
   * assistant" beside the actor of a revision whose `activity.via` is
   * "assistant"; a revision without the marker shows none.
   */
  test(`${section} history marks revisions made via assistant`, async ({
    page,
  }) => {
    await setup(page);
    const definition = (revision: string, name: string): Row =>
      section === "presets"
        ? {
            id: objectId,
            revision,
            name,
            cel: 'severity == "critical"',
            columns: ["severity", "message"],
            sort: [{ field: "timestamp", direction: "desc" }],
          }
        : {
            id: objectId,
            revision,
            name,
            panels: [
              {
                id: "00000000-0000-4000-8000-000000000303",
                type: "count",
                preset_id: presetId,
                title: "Critical",
                x: 0,
                y: 0,
                w: 4,
                h: 2,
              },
            ],
          };
    const name = section === "presets" ? "Critical payments" : "Payments";
    const changed = section === "presets" ? ["cel"] : ["panels"];
    await history(page, section, {
      current: definition("3", name),
      list: ["3", "2"].map((revision) => ({
        revision,
        recorded_at: revision === "3" ? newer : older,
        definition_available: true,
        activity_available: true,
      })),
      detail: {
        "3": {
          definition: definition("3", name),
          before_definition: definition("2", name),
          activity: activity("3", you, changed, "assistant"),
        },
        "2": {
          definition: definition("2", name),
          before_definition: definition("1", name),
          activity: activity("2", omerKatz, changed, null),
        },
      },
    });
    await page.goto(`/tenants/${tenant}/${section}/${objectId}/history`);

    const rows = revisions(page);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText(`Updated by ${me}`);
    await expect(rows.nth(0).locator(".via")).toHaveText("via assistant");
    await expect(rows.nth(1)).toContainText("Updated by Omer Katz");
    await expect(rows.nth(1).locator(".via")).toHaveCount(0);

    const head = page.locator(".hist-head");
    await expect(head).toContainText(`Updated by ${me}`);
    await expect(head.locator(".via")).toHaveText("via assistant");
    await rows.nth(1).getByRole("button").click();
    await expect(
      page.getByRole("heading", { name: "Revision 2", exact: true }),
    ).toBeVisible();
    await expect(head).toContainText("Updated by Omer Katz");
    await expect(head.locator(".via")).toHaveCount(0);
  });
}

/** A correlation rule's retained definition. */
const rule = (group: string[]): Row => ({
  name: "Payments DB lag",
  description: "Replica lag on the payments database",
  severity: "high",
  window_minutes: 10,
  group_by: group,
  conditions: [
    {
      id: "00000000-0000-4000-8000-000000000304",
      label: "DB lag",
      cel: "replica_lag_seconds > 120",
    },
  ],
  enabled: true,
});
/** A maintenance window's snapshot. */
const maintenanceWindow = (reason: string): Row => ({
  id: objectId,
  name: "Payments DB upgrade",
  reason,
  cel: 'application == "payments"',
  timezone: "UTC",
  phase: "scheduled",
  enabled: true,
  start_at: "2026-12-08T22:00:00Z",
  end_at: "2026-12-08T23:00:00Z",
});

/**
 * Requirements: REV-79; assistant 8; verification Keep assistant 17. A
 * maintenance revision whose `maintenance_revisions.via` is "assistant"
 * shows "via assistant" beside the actor in the list and the detail; a
 * revision without it shows none.
 */
test("maintenance window history marks revisions made via assistant", async ({
  page,
}) => {
  await setup(page);
  // keep-api returns the maintenance_revisions row, `via` included.
  const revision = (
    number: string,
    actor: { id: string; name: string },
    via: string | null,
  ): Row => ({
    tenant_id: tenant,
    window_id: objectId,
    revision: number,
    snapshot: maintenanceWindow(
      number === "4" ? "Extended by an hour" : "DB upgrade",
    ),
    action: "updated",
    recorded_at: number === "4" ? newer : older,
    actor_id: actor.id,
    actor_label: actor.name,
    via,
  });
  const list = [revision("4", you, "assistant"), revision("3", omerKatz, null)];
  await history(page, "maintenance", {
    list,
    detail: { "4": list[0], "3": list[1] },
  });
  await page.goto(`/tenants/${tenant}/maintenance/${objectId}/history`);

  const rows = revisions(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(`Updated by ${me}`);
  await expect(rows.nth(0).locator(".via")).toHaveText("via assistant");
  await expect(rows.nth(1)).toContainText("Updated by Omer Katz");
  await expect(rows.nth(1).locator(".via")).toHaveCount(0);

  const latest = page.getByRole("region", { name: "Revision 4 detail" });
  await expect(latest.locator(".th-head")).toContainText(`Updated by ${me}`);
  await expect(latest.locator(".th-head .via")).toHaveText("via assistant");
  await rows.nth(1).getByRole("button").click();
  const earlier = page.getByRole("region", { name: "Revision 3 detail" });
  await expect(earlier.locator(".th-head")).toContainText(
    "Updated by Omer Katz",
  );
  await expect(earlier.locator(".th-head .via")).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 8; verification Keep assistant 17. A
 * correlation-rule revision whose `activity.via` is "assistant" shows "via
 * assistant" beside the actor in the list and the detail; a revision without
 * it shows none.
 */
test("correlation rule history marks revisions made via assistant", async ({
  page,
}) => {
  await setup(page);
  // keep-api's history_public: the list leaves out `definition`.
  const revision = (
    number: string,
    actor: { id: string; name: string },
    via: string | null,
  ): Row => ({
    revision: number,
    recorded_at: number === "7" ? newer : older,
    activity: {
      action: "updated",
      reset_reason: number === "7" ? "grouping_changed" : null,
      changed_fields: number === "7" ? ["group_by"] : ["description"],
      command_id: `00000000-0000-4000-8000-0000000005${number.padStart(2, "0")}`,
      actor_id: actor.id,
      actor_label: actor.name,
      via,
    },
  });
  const list = [revision("7", you, "assistant"), revision("6", omerKatz, null)];
  await history(page, "correlation-rules", {
    list,
    detail: {
      "7": { ...list[0], definition: rule(["application", "host"]) },
      "6": { ...list[1], definition: rule(["application"]) },
    },
  });
  await page.goto(`/tenants/${tenant}/correlation-rules/${objectId}/history`);

  const rows = revisions(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(`Updated by ${me}`);
  await expect(rows.nth(0).locator(".via")).toHaveText("via assistant");
  await expect(rows.nth(1)).toContainText("Updated by Omer Katz");
  await expect(rows.nth(1).locator(".via")).toHaveCount(0);

  const latest = page.getByRole("region", { name: "Revision 7 detail" });
  await expect(latest.locator(".th-head")).toContainText(`Updated by ${me}`);
  await expect(latest.locator(".th-head .via")).toHaveText("via assistant");
  await rows.nth(1).getByRole("button").click();
  const earlier = page.getByRole("region", { name: "Revision 6 detail" });
  await expect(earlier.locator(".th-head")).toContainText(
    "Updated by Omer Katz",
  );
  await expect(earlier.locator(".th-head .via")).toHaveCount(0);
});
