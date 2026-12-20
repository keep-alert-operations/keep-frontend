import { expect, test, type Page } from "@playwright/test";
const tenant = "00000000-0000-4000-8000-000000000001",
  id = "00000000-0000-4000-8000-000000000010",
  presetId = "00000000-0000-4000-8000-000000000020",
  panelId = "00000000-0000-4000-8000-000000000030";
const at = "2026-09-23T10:00:00Z";
const preset = {
  id,
  revision: "9007199254740999",
  name: "Current preset",
  cel: "true",
  columns: ["severity", "message"],
  sort: [{ field: "timestamp", direction: "desc" }],
};
const oldPreset = {
  ...preset,
  revision: "2",
  name: "Historical preset",
  cel: 'alert.severity == "critical"',
};
const dashboard = {
  id,
  revision: "4",
  name: "Deleted dashboard",
  deleted_at: at,
  panels: [
    {
      id: panelId,
      preset_id: presetId,
      title: "Historical panel",
      x: 0,
      y: 0,
      w: 6,
      h: 2,
      thresholds: [{ lower_bound: "9007199254740999", color: "red" }],
    },
  ],
};
/** A list row shows its actions on hover, as for a pointer user. */
async function openRowMenu(page: Page, name: string) {
  await page.getByRole("row").filter({ hasText: name }).hover();
  await page.getByRole("button", { name: `More actions for ${name}` }).click();
}

async function setup(page: Page, section = "presets", role = "edit") {
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: {
            id: "00000000-0000-4000-8000-000000000099",
            display_name: "Synthetic history user",
          },
          csrf_token: "history-csrf",
          tenants: [
            { id: tenant, name: "Global", kind: "global", role, revision: "1" },
          ],
        },
      },
    }),
  );
  await page.route("**/api/tenants/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    if (path.endsWith(`/${section}/${id}/history`))
      return route.fulfill({
        json: {
          data: [
            {
              revision: section === "presets" ? "2" : "4",
              recorded_at: at,
              definition_available: true,
              activity_available: section !== "presets",
            },
          ],
          next_cursor: null,
        },
      });
    if (
      path.endsWith(
        `/${section}/${id}/history/${section === "presets" ? "2" : "4"}`,
      )
    )
      return route.fulfill({
        json: {
          data: {
            definition: section === "presets" ? oldPreset : dashboard,
            before_definition:
              section === "presets"
                ? { ...oldPreset, revision: "1", cel: "false" }
                : { ...dashboard, revision: "3", deleted_at: null },
            activity:
              section === "presets"
                ? null
                : {
                    kind: "deleted",
                    command_id: "00000000-0000-4000-8000-000000000088",
                    actor_id: "00000000-0000-4000-8000-000000000099",
                    actor_label: "Synthetic historical editor",
                    before_revision: "3",
                    after_revision: "4",
                    changed_fields: null,
                    recorded_at: at,
                  },
          },
        },
      });
    if (path.endsWith(`/${section}/${id}`))
      return section === "presets"
        ? route.fulfill({ json: { data: preset } })
        : route.fulfill({
            status: 404,
            json: {
              error: { code: "not_found", message: "Resource unavailable" },
            },
          });
    if (path.endsWith("/presets"))
      return route.fulfill({ json: { data: [{ ...preset, id: presetId }] } });
    if (path.endsWith(`/presets/${presetId}`))
      return route.fulfill({ json: { data: { ...preset, id: presetId } } });
    if (path.endsWith("/dashboards"))
      return route.fulfill({
        json: {
          data: url.searchParams.get("state") === "deleted" ? [dashboard] : [],
          next_cursor: null,
        },
      });
    return route.fulfill({ json: { data: [], next_cursor: null } });
  });
}

test("shared definition editing transfers keyboard focus and restores it after discard or save", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${id}`);
  const edit = page.getByRole("link", { name: "Edit preset", exact: true });
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/presets/${id}/edit$`));
  const name = page.getByLabel("Name", { exact: true });
  await expect(name).toBeFocused();
  await name.fill("Unsaved keyboard draft");
  await expect(
    page.getByText("Unsaved changes", { exact: true }),
  ).toBeVisible();
  const discard = page.getByRole("button", { name: "Discard", exact: true });
  await discard.focus();
  await page.keyboard.press("Enter");
  const confirm = page.getByRole("alertdialog", {
    name: "Discard unsaved changes?",
  });
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(discard).toBeFocused();
  await expect(name).toHaveValue("Unsaved keyboard draft");
  await page.keyboard.press("Enter");
  await confirm.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/presets/${id}$`));
  await expect(edit).toBeFocused();
  await expect(name).toHaveCount(0);
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  await page.route(`**/api/tenants/*/presets/${id}`, (route) => {
    if (route.request().method() !== "GET")
      writes.push({
        method: route.request().method(),
        body: route.request().postDataJSON(),
      });
    return route.fulfill({ json: { data: preset } });
  });
  await page.keyboard.press("Enter");
  await expect(name).toBeFocused();
  await name.fill("Saved keyboard draft");
  await page.getByRole("button", { name: "Save changes", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/presets/${id}$`));
  await expect(edit).toBeFocused();
  await expect(name).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0].method).toBe("PUT");
  expect(writes[0].body).toMatchObject({
    name: "Saved keyboard draft",
    cel: preset.cel,
    columns: preset.columns,
    sort: preset.sort,
    expected_revision: preset.revision,
  });
  expect(writes[0].body.command_id).toMatch(/^[0-9a-f-]{36}$/);
});

test("saved results use the saved preview while quick views and counts use candidates", async ({
  page,
}) => {
  await setup(page);
  const previews: Record<string, unknown>[] = [];
  const countQueries: Record<string, unknown>[] = [];
  await page.route("**/alerts/counts", (route) => {
    const queries = route.request().postDataJSON().queries as Record<
      string,
      unknown
    >[];
    countQueries.push(...queries);
    return route.fulfill({
      json: {
        data: {
          counts: Object.fromEntries(
            queries.map((q) => [q.id, "9007199254740993"]),
          ),
        },
      },
    });
  });
  let changed = false;
  await page.route("**/presets/preview", (route) => {
    const body = route.request().postDataJSON();
    previews.push(body);
    expect(route.request().headers()["x-csrf-token"]).toBe("history-csrf");
    if (changed && body.preset_id) {
      changed = false;
      return route.fulfill({
        status: 409,
        json: {
          error: { code: "preset_changed", message: "Preset changed" },
        },
      });
    }
    return route.fulfill({
      json: {
        data:
          body.limit === 1
            ? []
            : [
                {
                  id: presetId,
                  revision: "3",
                  severity: "error",
                  status: "firing",
                  message: body.cursor
                    ? "Second page alert"
                    : "First page alert",
                  application: "synthetic",
                  acknowledged: false,
                },
              ],
        meta: {
          total: body.limit === 1 ? "9007199254740993" : "9007199254740999",
          evaluated_at: at,
          updating: false,
        },
        next_cursor: body.cursor || body.limit === 1 ? null : "opaque-next",
      },
    });
  });
  await page.goto(`/tenants/${tenant}/presets/${id}`);
  await expect(
    page.getByText("9,007,199,254,740,999 matching alerts", { exact: false }),
  ).toBeVisible();
  const saved = previews.find((body) => body.preset_id);
  expect(saved).toMatchObject({
    preset_id: id,
    expected_revision: preset.revision,
    include_suppressed: false,
    limit: 50,
  });
  expect(saved).not.toHaveProperty("cel");
  expect(saved).not.toHaveProperty("sort");
  expect(saved).not.toHaveProperty("columns");
  expect(countQueries.length).toBeGreaterThan(0);
  expect(countQueries.some((query) => query.cel === preset.cel)).toBe(true);
  expect(previews.filter((body) => body.limit === 1)).toHaveLength(0);
  await page.getByRole("button", { name: "Next results page" }).click();
  await expect(
    page.getByRole("link", { name: "Open Second page alert" }),
  ).toBeVisible();
  expect(previews.findLast((body) => body.cursor)).toMatchObject({
    preset_id: id,
    expected_revision: preset.revision,
    cursor: "opaque-next",
    limit: 50,
  });
  // Global holds v1 alerts, so its quick views use v1 severities (REV-77).
  await page.getByRole("button", { name: "Error", exact: true }).click();
  await expect
    .poll(() =>
      previews.some(
        (body) =>
          body.limit === 50 &&
          body.cel === `(${preset.cel}) && (severity == "error")`,
      ),
    )
    .toBe(true);
  const quick = previews.findLast((body) => body.limit === 50);
  expect(quick).not.toHaveProperty("preset_id");
  expect(quick).not.toHaveProperty("cursor");
  expect(quick).toMatchObject({ sort: preset.sort, columns: preset.columns });
  await page.getByRole("button", { name: "All", exact: true }).click();
  const reads = { count: 0 };
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      new URL(request.url()).pathname.endsWith(`/presets/${id}`)
    )
      reads.count++;
  });
  changed = true;
  await page
    .getByRole("button", { name: "More preset actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Refresh results" }).click();
  await expect.poll(() => reads.count).toBeGreaterThan(0);
  await expect(
    page.getByText("9,007,199,254,740,999 matching alerts", { exact: false }),
  ).toBeVisible();
});

/* Delete preset dialog (REV-88): references rows and their revision. */
const referenceRevision = "a".repeat(64),
  changedRevision = "b".repeat(64),
  emptyRevision = "c".repeat(64);
const nocWall = "00000000-0000-4000-8000-000000000041",
  overview = "00000000-0000-4000-8000-000000000042";
const reference = (
  dashboardId: string,
  dashboardName: string,
  panel: string,
  title: string | null,
  type: string,
) => ({
  dashboard_id: dashboardId,
  dashboard_name: dashboardName,
  panel_id: `00000000-0000-4000-8000-0000000000${panel}`,
  panel_title: title,
  panel_type: type,
});
const usedBy = [
  reference(
    overview,
    "Payments overview",
    "53",
    "Checkout incidents",
    "incident_count",
  ),
  reference(nocWall, "NOC wall", "51", null, "count"),
  reference(nocWall, "NOC wall", "52", "Latest criticals", "table"),
];
const referencesBody = (rows: object[], revision: string) => ({
  data: rows,
  meta: { total: String(rows.length), reference_revision: revision },
  next_cursor: null,
});
const deleteReceipt = (presetIdValue: string, removed: string) => ({
  data: {
    id: presetIdValue,
    deleted: true,
    revision: "9007199254741000",
    removed_panels: removed,
    dashboards:
      removed === "0"
        ? []
        : [
            { id: nocWall, revision: "5" },
            { id: overview, revision: "8" },
          ],
  },
});
const unavailable = {
  status: 503,
  json: { error: { code: "unavailable", message: "Service unavailable" } },
};

test("preset deletion lists the panels it removes and sends revision headers", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 16.
  await setup(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const pages: (string | null)[] = [];
  await page.route("**/api/tenants/*/presets/*/references*", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    pages.push(cursor);
    await held;
    // Two pages: the dialog reads every page before enabling Delete. The read
    // held while the dialog was cancelled is already aborted, hence the catch.
    return route
      .fulfill({
        json: cursor
          ? referencesBody(usedBy.slice(2), referenceRevision)
          : {
              ...referencesBody(usedBy.slice(0, 2), referenceRevision),
              next_cursor: "page-2",
            },
      })
      .catch(() => {});
  });
  let deleted: Record<string, string> | undefined;
  await page.route(`**/api/tenants/*/presets/${id}`, (route) => {
    if (route.request().method() === "DELETE") {
      deleted = route.request().headers();
      return route.fulfill({ json: deleteReceipt(id, "3") });
    }
    return route.fulfill({ json: { data: preset } });
  });
  await page.goto(`/tenants/${tenant}/presets/${id}`);
  const menu = page.getByRole("button", {
    name: "More preset actions",
    exact: true,
  });
  await menu.click();
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  await expect(confirm).toBeVisible();
  await expect(
    confirm.getByText("Checking which dashboards use this preset…"),
  ).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(
    confirm.getByRole("button", { name: "Delete preset" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(menu).toBeFocused();
  expect(deleted).toBeUndefined();
  release();
  await menu.click();
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  await expect(
    confirm.getByText(
      "2 dashboards use this preset. Deleting it also removes these 3 panels, for everyone in Global:",
    ),
  ).toBeVisible();
  expect(pages).toContain("page-2");
  const dashboards = confirm
    .getByRole("list", { name: "Dashboards that use this preset" })
    .locator(":scope > li");
  await expect(dashboards).toHaveCount(2);
  await expect(dashboards.nth(0)).toContainText("NOC wall");
  await expect(dashboards.nth(0)).toContainText("2 panels");
  await expect(dashboards.nth(0)).toContainText(`${preset.name}· Count`);
  await expect(dashboards.nth(0)).toContainText("Latest criticals· Table");
  await expect(dashboards.nth(1)).toContainText("Payments overview");
  await expect(dashboards.nth(1)).toContainText(
    "Checkout incidents· Incident count",
  );
  const link = confirm.getByRole("link", { name: /^NOC wall/ });
  await expect(link).toHaveAttribute(
    "href",
    `/tenants/${tenant}/dashboards/${nocWall}`,
  );
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await confirm
    .getByRole("button", { name: "Delete preset and 3 panels" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/tenants/${tenant}/presets$`));
  await expect(
    page.getByRole("status").filter({
      hasText: `Deleted “${preset.name}” and removed 3 panels from NOC wall and Payments overview.`,
    }),
  ).toBeVisible();
  expect(deleted?.["if-match"]).toBe(`"${preset.revision}"`);
  expect(deleted?.["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(deleted?.["x-csrf-token"]).toBe("history-csrf");
  expect(deleted?.["if-references-match"]).toBe(`"${referenceRevision}"`);
});

test("preset deletion reloads the list when panels change before Delete", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 16.
  await setup(page);
  let current = referencesBody(usedBy.slice(1, 2), referenceRevision);
  await page.route("**/api/tenants/*/presets/*/references*", (route) =>
    route.fulfill({ json: current }),
  );
  const deletes: Record<string, string>[] = [];
  await page.route(`**/api/tenants/*/presets/${presetId}`, (route) => {
    if (route.request().method() !== "DELETE")
      return route.fulfill({ json: { data: { ...preset, id: presetId } } });
    deletes.push(route.request().headers());
    if (deletes.length === 1) {
      current = referencesBody(usedBy.slice(1), changedRevision);
      return route.fulfill({
        status: 409,
        json: {
          error: {
            code: "references_changed",
            message: "The panels using this preset changed",
            fields: {
              reference_count: "2",
              reference_revision: changedRevision,
            },
          },
        },
      });
    }
    return route.fulfill({ json: deleteReceipt(presetId, "2") });
  });
  await page.goto(`/tenants/${tenant}/presets`);
  await openRowMenu(page, preset.name);
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  await confirm
    .getByRole("button", { name: "Delete preset and 1 panel" })
    .click();
  await expect(
    confirm.getByText(
      "Another panel started using this preset while this was open. Nothing was deleted. Check the list, then delete again.",
    ),
  ).toBeVisible();
  const added = confirm
    .locator("li")
    .filter({ hasText: "Latest criticals" })
    .last();
  await expect(added.getByText("New", { exact: true })).toBeVisible();
  await expect(
    confirm.locator("li").filter({ hasText: "Current preset· Count" }).last(),
  ).not.toContainText("New");
  await expect(page).toHaveURL(new RegExp(`/tenants/${tenant}/presets$`));
  expect(deletes).toHaveLength(1);
  expect(deletes[0]["if-references-match"]).toBe(`"${referenceRevision}"`);
  await confirm
    .getByRole("button", { name: "Delete preset and 2 panels" })
    .click();
  await expect(confirm).toHaveCount(0);
  expect(deletes[1]["if-references-match"]).toBe(`"${changedRevision}"`);
  expect(deletes[1]["idempotency-key"]).not.toBe(deletes[0]["idempotency-key"]);
});

test("preset deletion stays off while its references can't be read", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 16.
  await setup(page);
  // Reads fail until Try again (a development mount may read twice).
  let failing = true,
    reads = 0;
  await page.route("**/api/tenants/*/presets/*/references*", (route) => {
    reads++;
    return failing
      ? route.fulfill(unavailable)
      : route.fulfill({
          json: referencesBody(usedBy.slice(1, 2), referenceRevision),
        });
  });
  let deleted = false;
  await page.route(`**/api/tenants/*/presets/${presetId}`, (route) => {
    if (route.request().method() === "DELETE") deleted = true;
    return route.fulfill({ json: { data: { ...preset, id: presetId } } });
  });
  await page.goto(`/tenants/${tenant}/presets`);
  await openRowMenu(page, preset.name);
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  await expect(
    confirm.getByRole("alert").filter({
      hasText:
        "Couldn’t check which dashboards use this preset. Nothing was deleted.",
    }),
  ).toBeVisible();
  await expect(
    confirm.getByRole("button", { name: "Delete preset" }),
  ).toBeDisabled();
  const failed = reads;
  failing = false;
  await confirm.getByRole("button", { name: "Try again" }).click();
  await expect(
    confirm.getByRole("button", { name: "Delete preset and 1 panel" }),
  ).toBeEnabled();
  expect(reads).toBe(failed + 1);
  expect(deleted).toBe(false);
});

test("preset deletion retries an unknown outcome with the same command and drops it on close", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 16.
  await setup(page);
  await page.route("**/api/tenants/*/presets/*/references*", (route) =>
    route.fulfill({
      json: referencesBody(usedBy.slice(1, 2), referenceRevision),
    }),
  );
  const deletes: Record<string, string>[] = [];
  await page.route(`**/api/tenants/*/presets/${presetId}`, (route) => {
    if (route.request().method() !== "DELETE")
      return route.fulfill({ json: { data: { ...preset, id: presetId } } });
    deletes.push(route.request().headers());
    return deletes.length < 3
      ? route.fulfill(unavailable)
      : route.fulfill({ json: deleteReceipt(presetId, "1") });
  });
  await page.goto(`/tenants/${tenant}/presets`);
  const open = async () => {
    await openRowMenu(page, preset.name);
    await page.getByRole("menuitem", { name: "Delete preset" }).click();
  };
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  await open();
  await confirm
    .getByRole("button", { name: "Delete preset and 1 panel" })
    .click();
  await expect(
    confirm.getByText("The outcome is uncertain.", { exact: false }),
  ).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Retry" })).toBeEnabled();
  // Closing drops the pending command: the next delete is a new command.
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await open();
  await confirm
    .getByRole("button", { name: "Delete preset and 1 panel" })
    .click();
  await expect(confirm.getByRole("button", { name: "Retry" })).toBeEnabled();
  await confirm.getByRole("button", { name: "Retry" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({
      hasText: `Deleted “${preset.name}” and removed 1 panel from NOC wall.`,
    }),
  ).toBeVisible();
  expect(deletes).toHaveLength(3);
  expect(deletes[1]["idempotency-key"]).not.toBe(deletes[0]["idempotency-key"]);
  expect(deletes[2]["idempotency-key"]).toBe(deletes[1]["idempotency-key"]);
  expect(deletes[2]["if-match"]).toBe(deletes[1]["if-match"]);
  expect(deletes[2]["if-references-match"]).toBe(`"${referenceRevision}"`);
});

test("preset deletion rereads the preset after a newer revision refuses it", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 17.
  await setup(page);
  await page.route("**/api/tenants/*/presets/*/references*", (route) =>
    route.fulfill({
      json: referencesBody(usedBy.slice(1, 2), referenceRevision),
    }),
  );
  const newer = "9007199254741001";
  const deletes: Record<string, string>[] = [];
  await page.route(`**/api/tenants/*/presets/${presetId}`, (route) => {
    if (route.request().method() !== "DELETE")
      return route.fulfill({
        json: {
          data: {
            ...preset,
            id: presetId,
            revision: deletes.length ? newer : preset.revision,
          },
        },
      });
    deletes.push(route.request().headers());
    return deletes.length === 1
      ? route.fulfill({
          status: 409,
          json: {
            error: {
              code: "revision_conflict",
              message: "A newer shared revision exists",
            },
          },
        })
      : route.fulfill({ json: deleteReceipt(presetId, "1") });
  });
  await page.goto(`/tenants/${tenant}/presets`);
  await openRowMenu(page, preset.name);
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  const remove = confirm.getByRole("button", {
    name: "Delete preset and 1 panel",
  });
  await remove.click();
  await expect(
    confirm.getByText("A newer shared revision exists", { exact: false }),
  ).toBeVisible();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect(confirm).toHaveCount(0);
  expect(deletes).toHaveLength(2);
  expect(deletes[0]["if-match"]).toBe(`"${preset.revision}"`);
  expect(deletes[1]["if-match"]).toBe(`"${newer}"`);
  expect(deletes[1]["idempotency-key"]).not.toBe(deletes[0]["idempotency-key"]);
});

test("deleting an unused preset keeps the plain dialog and still sends the reference revision", async ({
  page,
}) => {
  // Requirements: REV-88; presets 13 and 16.
  await setup(page);
  await page.route("**/api/tenants/*/presets/*/references*", (route) =>
    route.fulfill({ json: referencesBody([], emptyRevision) }),
  );
  let deleted: Record<string, string> | undefined;
  await page.route(`**/api/tenants/*/presets/${presetId}`, (route) => {
    if (route.request().method() === "DELETE") {
      deleted = route.request().headers();
      return route.fulfill({ json: deleteReceipt(presetId, "0") });
    }
    return route.fulfill({ json: { data: { ...preset, id: presetId } } });
  });
  await page.goto(`/tenants/${tenant}/presets`);
  await openRowMenu(page, preset.name);
  await page.getByRole("menuitem", { name: "Delete preset" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete preset “${preset.name}”?`,
  });
  await expect(
    confirm.getByText(
      "It is removed for everyone in Global. Retained history stays readable; there is no undelete.",
    ),
  ).toBeVisible();
  await expect(
    confirm.getByRole("list", { name: "Dashboards that use this preset" }),
  ).toHaveCount(0);
  await confirm
    .getByRole("button", { name: "Delete preset", exact: true })
    .click();
  await expect(confirm).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({
      hasText: `Deleted “${preset.name}”.`,
    }),
  ).toBeVisible();
  expect(deleted?.["if-match"]).toBe(`"${preset.revision}"`);
  expect(deleted?.["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(deleted?.["x-csrf-token"]).toBe("history-csrf");
  expect(deleted?.["if-references-match"]).toBe(`"${emptyRevision}"`);
});

test("history comparison reuses source with current revision and preserves conflict and retry drafts", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${id}/history`);
  await expect(
    page.getByText(
      "Activity metadata is unavailable for this retained revision.",
    ),
  ).toBeVisible();
  const comparison = page.getByRole("region", {
    name: "Revision 2 comparison",
  });
  await expect(
    comparison.getByRole("columnheader", {
      name: `Current · revision ${preset.revision}`,
    }),
  ).toBeVisible();
  await expect(comparison.getByText("Differs")).toHaveCount(2);
  await page.getByLabel("Compare with").selectOption("before");
  await expect(comparison.getByText("false", { exact: true })).toBeVisible();
  await expect(
    comparison.getByText(oldPreset.cel, { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Use this revision", exact: true })
    .click();
  await expect(page.getByLabel("Filter (CEL)", { exact: true })).toHaveValue(
    oldPreset.cel,
  );
  const writes: Record<string, unknown>[] = [];
  await page.route(`**/api/tenants/*/presets/${id}`, (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { data: preset } });
    writes.push(route.request().postDataJSON());
    expect(route.request().method()).toBe("PUT");
    return route.fulfill({
      status: 409,
      json: {
        error: {
          code: "revision_conflict",
          message: "A newer shared revision exists",
        },
      },
    });
  });
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    page.getByText("A newer shared revision exists", { exact: false }),
  ).toBeVisible();
  expect(writes[0]).toMatchObject({
    expected_revision: preset.revision,
    cel: oldPreset.cel,
  });
  await expect(page.getByLabel("Filter (CEL)", { exact: true })).toHaveValue(
    oldPreset.cel,
  );
  await page.getByRole("button", { name: "Save as new…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save as a new preset" });
  const copyName = dialog.getByLabel("New preset name", { exact: true });
  await expect(copyName).toHaveValue("");
  await copyName.fill("Explicit new preset name");
  const copies: Record<string, unknown>[] = [];
  await page.route(`**/api/tenants/${tenant}/presets`, (route) => {
    copies.push(route.request().postDataJSON());
    expect(route.request().headers()["x-csrf-token"]).toBe("history-csrf");
    return copies.length === 1
      ? route.fulfill({
          status: 503,
          json: {
            error: { code: "unavailable", message: "Outcome uncertain" },
          },
        })
      : route.fulfill({
          json: {
            data: { ...preset, id: presetId, name: "Explicit new preset name" },
          },
        });
  });
  await dialog.getByRole("button", { name: "Create preset" }).click();
  await expect(
    dialog.getByRole("button", { name: "Retry original command" }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "The outcome is uncertain." }),
  ).toBeVisible();
  await copyName.fill("Later local draft");
  await dialog.getByRole("button", { name: "Retry original command" }).click();
  await expect(
    page.getByRole("button", { name: "Open saved definition" }),
  ).toBeVisible();
  expect(copies).toHaveLength(2);
  expect(copies[1]).toEqual(copies[0]);
  expect(copies[0]).toMatchObject({
    name: "Explicit new preset name",
    cel: oldPreset.cel,
  });
  expect(copies[0]).not.toHaveProperty("expected_revision");
  expect(copies[0]).not.toHaveProperty("id");
  expect(copies[0].command_id).toMatch(/^[0-9a-f-]{36}$/);
});

test("deleted dashboard history creates a new named identity with new panel IDs and retained references", async ({
  page,
}) => {
  await setup(page, "dashboards");
  await page.goto(`/tenants/${tenant}/dashboards`);
  await page.getByRole("button", { name: "Deleted", exact: true }).click();
  await page.getByRole("link", { name: /Deleted dashboard/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${id}/history$`));
  await expect(
    page
      .getByRole("region", { name: "Revision 4 comparison" })
      .getByText("Deleted by Synthetic historical editor", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use this revision", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Save as new draft…", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Edit dashboard name", exact: true })
    .click();
  await expect(page.getByLabel("Dashboard name", { exact: true })).toHaveValue(
    "",
  );
  await page
    .getByLabel("Dashboard name", { exact: true })
    .fill("Explicit recovered dashboard");
  await page.getByLabel("Dashboard name", { exact: true }).press("Enter");
  let submitted: Record<string, unknown> | undefined;
  await page.route(`**/api/tenants/${tenant}/dashboards`, (route) => {
    submitted = route.request().postDataJSON();
    expect(route.request().method()).toBe("POST");
    return route.fulfill({
      json: {
        data: {
          id: presetId,
          revision: "1",
          name: "Explicit recovered dashboard",
        },
      },
    });
  });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Open saved definition" }),
  ).toBeVisible();
  expect(submitted).not.toHaveProperty("expected_revision");
  expect(submitted).not.toHaveProperty("deleted_at");
  const panels = submitted?.panels as typeof dashboard.panels;
  expect(panels).toHaveLength(1);
  expect(panels[0].id).not.toBe(panelId);
  expect(panels[0].id).toMatch(/^[0-9a-f-]{36}$/);
  expect(panels[0]).toMatchObject({
    preset_id: presetId,
    thresholds: dashboard.panels[0].thresholds,
  });
});

test("viewers compare retained history without persistence actions and expired details are not substituted", async ({
  page,
}) => {
  await setup(page, "presets", "view");
  await page.route(`**/presets/${id}/history?*`, (route) =>
    route.fulfill({
      json: {
        data: ["2", "1"].map((revision) => ({
          revision,
          recorded_at: at,
          definition_available: true,
          activity_available: false,
        })),
        next_cursor: null,
      },
    }),
  );
  await page.route(`**/presets/${id}/history/1`, (route) =>
    route.fulfill({
      status: 404,
      json: {
        error: { code: "not_found", message: "Retained revision expired" },
      },
    }),
  );
  await page.goto(`/tenants/${tenant}/presets/${id}/history`);
  await expect(
    page.getByRole("region", { name: "Revision 2 comparison" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use this revision", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save as new draft…", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Revision 1\b/ }).click();
  await expect(
    page.getByText("Retained revision expired", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: /comparison/ })).toHaveCount(0);
  await expect(page.getByText(oldPreset.cel, { exact: true })).toHaveCount(0);
});

test("lost tenant access clears retained history and its draft", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${id}/history`);
  await page
    .getByRole("button", { name: "Use this revision", exact: true })
    .click();
  await expect(page.getByLabel("Filter (CEL)", { exact: true })).toHaveValue(
    oldPreset.cel,
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "session_required", message: "Session expired" } },
    }),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Filter (CEL)", { exact: true })).toHaveCount(0);
  await expect(page.getByText(oldPreset.name, { exact: true })).toHaveCount(0);
});

test("refresh between pointer down and up preserves the selected revision action", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/tenants/${tenant}/presets/${id}/history`);
  const use = page.getByRole("button", {
    name: "Use this revision",
    exact: true,
  });
  await expect(use).toBeEnabled();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let pending = false;
  await page.route(`**/api/tenants/*/presets/${id}`, async (route) => {
    pending = true;
    await wait;
    await route.fulfill({ json: { data: preset } }).catch(() => {});
  });
  await use.hover();
  await page.mouse.down();
  await page
    .getByRole("button", { name: "Refresh history", exact: true })
    .evaluate((element: HTMLButtonElement) => element.click());
  await expect.poll(() => pending).toBe(true);
  await expect(use).toBeEnabled();
  await page.mouse.up();
  await expect(page.getByLabel("Filter (CEL)", { exact: true })).toHaveValue(
    oldPreset.cel,
  );
  release();
});
