/**
 * The assistant and the selected alerts (REV-80), against a mocked keep-api
 * that keeps eight alerts and a search index which can trail them.
 */
import { expect, test, type Page } from "@playwright/test";
import { celForAlerts } from "../src/lib/assistant";
import {
  answer,
  assignProposal,
  chatId,
  composer,
  decided,
  me,
  omer,
  panel,
  paragraph,
  principal,
  setup,
  sse,
  tenant,
  userMessage,
  type Options,
  type Recorded,
  type Row,
} from "./assistant-fixtures";

const presetId = "00000000-0000-4000-8000-000000000301";
const presetName =
  "EU acquirer settlement and refund errors for the night shift";
const lists = {
  Feed: `/tenants/${tenant}/alerts`,
  preset: `/tenants/${tenant}/presets/${presetId}`,
};
const named = (n: number) => `Synthetic alert ${n}`;
const idOf = (n: number) => `00000000-0000-4000-8000-00000000010${n}`;

/** Five firing alerts and three that Omer already acknowledged. */
const eight = (): Row[] =>
  Array.from({ length: 8 }, (_, index) => ({
    id: idOf(index + 1),
    revision: "9",
    message: named(index + 1),
    severity: index % 2 ? "high" : "critical",
    status: "firing",
    display_status: index < 5 ? "firing" : "acknowledged",
    application: "payments",
    assignee_id: index < 5 ? null : omer,
    assignee_display_name: index < 5 ? null : "Omer Katz",
    active_incident_id: null,
    timestamp: "2026-12-07T09:00:00Z",
    last_received_at: "2026-12-07T09:00:00Z",
  }));

interface World {
  recorded: Recorded;
  /** PostgreSQL's position (its rows are `recorded.alerts`). */
  committed: number;
  /** The index: its own position and rows, which searches answer from. */
  searchable: number;
  indexed: Row[];
  catchUp: () => void;
  /** Which indexed alerts match the list's filter. */
  matches: (row: Row) => boolean;
  /** Searches that asked which selected alerts still match. */
  checks: Row[];
  /** Answers those searches with an error. */
  broken: boolean;
  /** Holds their answers until it settles. */
  hold?: Promise<unknown>;
  bulk: Row[];
}

async function world(page: Page, options: Options = {}, groupBy?: string) {
  const recorded = await setup(page, { alerts: eight(), ...options });
  const state: World = {
    recorded,
    committed: 20,
    searchable: 20,
    indexed: recorded.alerts,
    catchUp() {
      state.searchable = state.committed;
      state.indexed = recorded.alerts;
    },
    matches: () => true,
    checks: [],
    broken: false,
    bulk: [],
  };
  const vector = () => ({ view_generation: String(state.searchable) });
  const rows = () => state.indexed.filter((row) => state.matches(row));
  const position = () => ({
    watermark: { searchable_seq: String(state.searchable) },
    observed: { committed_seq: String(state.committed) },
  });
  const listed = (data: Row[]) => ({
    data,
    meta: {
      total: String(data.length),
      evaluated_at: new Date().toISOString(),
      ...position(),
    },
    next_cursor: null,
  });
  await page.route("**/events", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: `event: state\ndata: ${JSON.stringify(vector())}\n\n`,
    }),
  );
  await page.route("**/view-state", (route) =>
    route.fulfill({ json: { data: vector() } }),
  );
  await page.route("**/alerts?**", (route) =>
    route.fulfill({ json: listed(rows()) }),
  );
  await page.route(`**/api/**/presets/${presetId}`, (route) =>
    route.fulfill({
      json: {
        data: {
          id: presetId,
          revision: "7",
          name: presetName,
          cel: 'application == "payments"',
          columns: ["severity", "display_status", "message", "assignee_id"],
          sort: [{ field: "timestamp", direction: "desc" }],
          group_by: groupBy ?? null,
        },
      },
    }),
  );
  await page.route("**/presets/preview", async (route) => {
    const body = route.request().postDataJSON() as Row;
    const cel = String(body.cel ?? "");
    if (!cel.includes("id in ["))
      return route.fulfill({ json: listed(rows()) });
    const reply = listed(
      rows().filter((row) => cel.includes(JSON.stringify(row.id))),
    );
    const broken = state.broken;
    state.checks.push(body);
    if (state.hold) await state.hold;
    return broken
      ? route.fulfill({
          status: 503,
          json: { error: { code: "search_unavailable", message: "Down" } },
        })
      : route.fulfill({ json: reply });
  });
  for (const path of ["**/alerts/groups", "**/presets/preview/groups"])
    await page.route(path, (route) => {
      const groups = ["firing", "acknowledged", "resolved"]
        .map((key) => ({
          key,
          data: rows().filter((row) => row.display_status === key),
        }))
        .filter((group) => group.data.length);
      return route.fulfill({
        json: {
          data: groups.map(({ key, data }) => ({
            key,
            total: String(data.length),
            data: data.slice(0, 5),
            next_cursor: data.length > 5 ? `${key}-cursor` : null,
          })),
          meta: {
            total: String(rows().length),
            group_count: String(groups.length),
            group_by: "display_status",
            evaluated_at: new Date().toISOString(),
          },
          next_group_cursor: null,
        },
      });
    });
  await page.route("**/alerts/bulk-commands", (route) => {
    state.bulk.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: [], meta: {} } });
  });
  return state;
}

const chip = (page: Page) => panel(page).locator(".asst-ctx .ai-chip");
const bar = (page: Page) => page.getByRole("toolbar", { name: "Bulk actions" });
const card = (page: Page) => panel(page).locator("section.cc");
const tick = async (page: Page, ...numbers: number[]) => {
  for (const n of numbers)
    await page.getByLabel(`Select ${named(n)}`, { exact: true }).check();
};
const openPanel = (page: Page) =>
  page.getByRole("button", { name: "Assistant", exact: true }).click();
const ask = async (page: Page, text: string) => {
  await composer(page).fill(text);
  await composer(page).press("Enter");
};
async function groupByStatus(page: Page) {
  await page.getByRole("button", { name: "Group by", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Status" }).click();
  await expect(page.getByRole("region", { name: /^Firing/ })).toBeVisible();
}
/** A stored message that says how many selected alerts it came with. */
const stored = (id: string, body: Row) => ({
  ...userMessage(id, String(body.text)),
  ...((body.context as Row).selected_alert_ids
    ? {
        selected_alerts: ((body.context as Row).selected_alert_ids as string[])
          .length,
      }
    : {}),
});
const replies = (body: Row, index: number) => ({
  stream: sse(
    ["turn", { user_message: stored(`u${index}`, body) }],
    ["message", { message: answer(`a${index}`, [paragraph("Done.")]) }],
    ["done", {}],
  ),
});

for (const [where, path] of Object.entries(lists))
  for (const grouped of [false, true]) {
    /**
     * Requirements: REV-80; assistant 2, 5; verification Keep assistant 22.
     * The strip counts the ticked alerts instead of the list's total, the
     * message carries their IDs and says how many, and clearing the selection
     * takes both away.
     */
    test(`${where}${grouped ? ", grouped" : ""}: a message carries the selected alerts`, async ({
      page,
    }) => {
      let release = () => {};
      const wait = new Promise<void>((resolve) => (release = resolve));
      const { recorded } = await world(
        page,
        {
          turn: (body, index) => ({
            ...replies(body, index),
            wait: index ? undefined : wait,
          }),
        },
        grouped ? "display_status" : undefined,
      );
      await page.goto(path);
      await openPanel(page);
      if (grouped && where === "Feed") await groupByStatus(page);
      const sees = panel(page).locator(".asst-ctx-l");
      await expect(sees).toHaveText(
        where === "Feed"
          ? "Sees your screen: Feed (8 alerts)"
          : `Sees your screen: Preset · ${presetName}`,
      );
      await expect(chip(page)).toHaveCount(0);

      await tick(page, 2, 6);
      await expect(chip(page)).toHaveText("2 selected");
      if (where === "Feed")
        await expect(sees).toHaveText("Sees your screen: Feed");
      else {
        // The long name is cut on one line; the count stays whole.
        await expect(sees).toHaveAttribute("title", `Preset · ${presetName}`);
        expect(
          await sees.evaluate((node) => node.scrollWidth > node.clientWidth),
        ).toBe(true);
        const strip = (await panel(page).locator(".asst-ctx").boundingBox())!;
        const count = (await chip(page).boundingBox())!;
        expect(count.x + count.width).toBeLessThanOrEqual(
          strip.x + strip.width - 18,
        );
        expect(strip.height).toBeLessThan(40);
      }

      await ask(page, "Assign them to me");
      const bubble = panel(page).locator(".ai-me");
      await expect(bubble).toHaveText("Assign them to me2 selected alerts");
      release();
      await expect(panel(page).getByText("Done.")).toBeVisible();
      await expect(bubble).toHaveText("Assign them to me2 selected alerts");
      expect(
        (recorded.messages[0].body.context as Row).selected_alert_ids,
      ).toEqual([idOf(2), idOf(6)]);

      await bar(page).getByRole("button", { name: "Clear" }).click();
      await expect(chip(page)).toHaveCount(0);
      await ask(page, "What changed?");
      await expect.poll(() => recorded.messages.length).toBe(2);
      expect(recorded.messages[1].body.context).not.toHaveProperty(
        "selected_alert_ids",
      );
      await expect(bubble.nth(1)).toHaveText("What changed?");
    });
  }

/**
 * Requirements: REV-80; assistant 2; verification Keep assistant 22. Preset
 * results show a viewer checkboxes, but what they tick is not sent.
 */
test("a viewer's ticked rows in a preset are not sent", async ({ page }) => {
  const { recorded } = await world(page, { role: "view", turn: replies });
  await page.goto(lists.preset);
  await openPanel(page);
  await tick(page, 1, 2);
  await ask(page, "What do they have in common?");
  await expect(panel(page).getByText("Done.")).toBeVisible();
  await expect(chip(page)).toHaveCount(0);
  expect(recorded.messages[0].body.context).toEqual({
    section: "presets",
    preset_id: presetId,
  });
});

/**
 * Requirements: REV-80; assistant 2; verification Keep assistant 22. A new
 * chat offers the approved mock's starting points for the selection.
 */
test("a new chat suggests what to do with the selection", async ({ page }) => {
  const { recorded } = await world(page, { turn: replies });
  await page.goto(lists.Feed);
  await openPanel(page);
  const label = panel(page).locator(".ai-sugs-l");
  const suggestions = panel(page).locator(".ai-sug");
  await expect(label).toHaveText("For this view");

  await tick(page, 1);
  await expect(label).toHaveText("For the selected alert");
  await expect(suggestions).toHaveText([
    "Assign it to me",
    "Why is it firing, and has it happened before?",
    "Resolve it",
  ]);
  await tick(page, 2, 3);
  await expect(label).toHaveText("For the 3 selected alerts");
  await expect(suggestions).toHaveText([
    "Assign them to me",
    "What do they have in common?",
    "Resolve them",
    "Add a note that I’m looking into them",
  ]);
  await suggestions.first().click();
  await expect(panel(page).getByText("Done.")).toBeVisible();
  expect(recorded.messages[0].body).toMatchObject({
    text: "Assign them to me",
    context: { selected_alert_ids: [idOf(1), idOf(2), idOf(3)] },
  });
});

/**
 * Requirements: REV-80; assistant 2, 5; verification Keep assistant 22. A
 * chat reopened from history still says how many alerts each message had.
 */
test("a reopened chat keeps the number of selected alerts", async ({
  page,
}) => {
  const summary = {
    id: chatId,
    title: "Assign them to me",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await world(page, {
    chats: () => [summary],
    chat: (id) => ({
      ...summary,
      id,
      messages: [
        { ...userMessage("m1", "Assign them to me"), selected_alerts: 3 },
        answer("m2", [paragraph("Done.")]),
        { ...userMessage("m3", "Resolve it"), selected_alerts: 1 },
        answer("m4", [paragraph("Done too.")]),
        userMessage("m5", "Thanks"),
      ],
      proposals: [],
    }),
  });
  await page.goto(lists.Feed);
  await openPanel(page);
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("button", { name: /^Assign them to me/ })
    .click();
  await expect(panel(page).locator(".ai-me")).toHaveText([
    "Assign them to me3 selected alerts",
    "Resolve it1 selected alert",
    "Thanks",
  ]);
});

/**
 * Requirements: REV-80; assistant 4; verification Keep assistant 22. Try
 * again sends the alerts of the first try, whether the turn failed after the
 * message was stored or the message was refused, although the selection
 * changed since.
 */
for (const failure of ["a failed turn", "a refused message"])
  test(`Try again after ${failure} keeps the first selection`, async ({
    page,
  }) => {
    const { recorded } = await world(page, {
      turn: (body, index) =>
        index
          ? replies(body, index)
          : failure === "a failed turn"
            ? {
                stream: sse(
                  ["turn", { user_message: stored("u0", body) }],
                  ["error", { code: "assistant_timeout", message: "" }],
                  ["done", {}],
                ),
              }
            : {
                status: 429,
                headers: { "Retry-After": "10" },
                json: { error: { code: "assistant_busy", message: "Busy" } },
              },
    });
    await page.goto(lists.Feed);
    await openPanel(page);
    await tick(page, 1, 2);
    await ask(page, "Assign them to me");
    const again = panel(page).getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await expect(panel(page).locator(".ai-me")).toHaveText(
      failure === "a failed turn"
        ? "Assign them to me2 selected alerts"
        : "Assign them to me2 selected alertsNot sent",
    );

    await bar(page).getByRole("button", { name: "Clear" }).click();
    await page.getByRole("button", { name: "Firing", exact: true }).click();
    await tick(page, 4);
    await expect(chip(page)).toHaveText("1 selected");
    await again.click();
    await expect(panel(page).getByText("Done.")).toBeVisible();
    const [first, second] = recorded.messages.map((item) => item.body);
    expect((first.context as Row).selected_alert_ids).toEqual([
      idOf(1),
      idOf(2),
    ]);
    expect(second.context).toEqual(first.context);
    expect(second.command_id).not.toBe(first.command_id);
    await expect(panel(page).locator(".ai-me").last()).toHaveText(
      "Assign them to me2 selected alerts",
    );

    // The next message goes with what is selected now.
    await ask(page, "And this one?");
    await expect.poll(() => recorded.messages.length).toBe(3);
    expect(
      (recorded.messages[2].body.context as Row).selected_alert_ids,
    ).toEqual([idOf(4)]);
  });

/** One alert after a change, or the same object when it isn't touched. */
type Change = (row: Row, number: number) => Row;
/**
 * A change card and its Undo. Each approval changes PostgreSQL only and
 * advances the revision of what it changed; the index follows on `catchUp`,
 * or with the card's own approval when `indexed`.
 */
function changes(
  apply: Change,
  undo: Change = (row) => row,
  { indexed = false } = {},
) {
  const held: { state?: World } = {};
  const proposal = assignProposal(4, {
    items: (assignProposal(4).items as Row[]).map((item, index) => ({
      ...item,
      target: {
        type: "alert",
        id: idOf(index + 1),
        title: named(index + 1),
        severity: "critical",
      },
    })),
  });
  const inverse = {
    ...proposal,
    id: "p-undo",
    message_id: "m6",
    state: "approving",
    undo_of: proposal.id,
  };
  const commit = (body: Row, change: Change) => {
    const state = held.state!;
    state.committed += 8;
    state.recorded.alerts = state.recorded.alerts.map((row, index) => {
      const next = change(row, index + 1);
      return next === row
        ? row
        : { ...next, revision: String(Number(row.revision) + 1) };
    });
    const selected = (body.selected_alert_ids ?? []) as unknown[];
    const onCard: unknown[] = [1, 2, 3, 4].map(idOf);
    return {
      alert_revisions: Object.fromEntries(
        state.recorded.alerts
          .filter((row) => selected.includes(row.id) || onCard.includes(row.id))
          .map((row) => [row.id, row.revision]),
      ),
    };
  };
  const options: Options = {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: stored("m1", body) }],
        ["message", { message: answer("m2", [paragraph("Here it is.")]) }],
        ["proposal", { proposal }],
        ["done", {}],
      ),
    }),
    command: (operation, id, body) => {
      if (operation === "undo")
        return {
          json: {
            message: answer("m6", [paragraph("Putting them back.")]),
            proposal: inverse,
          },
        };
      if (operation !== "approve") return undefined;
      if (id === "p-undo")
        return { json: decided(inverse, "applied"), meta: commit(body, undo) };
      const meta = commit(body, apply);
      if (indexed) held.state!.catchUp();
      return { json: decided(proposal, "applied"), meta };
    },
  };
  return { held, options };
}
const mine: Change = (row) => ({
  ...row,
  display_status: "acknowledged",
  assignee_id: principal,
  assignee_display_name: me,
});
/** Resolves the first three and assigns the fourth, which keeps matching. */
const resolveThree: Change = (row, n) =>
  n <= 3
    ? { ...row, display_status: "resolved" }
    : n === 4
      ? { ...row, assignee_id: principal }
      : row;
const unresolved = (row: Row) => row.display_status !== "resolved";
async function approve(page: Page) {
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page).first()).toHaveAttribute(
    "data-proposal-state",
    "applied",
  );
}
async function undo(page: Page) {
  await card(page).first().getByRole("button", { name: "Undo" }).click();
  await expect(card(page).nth(1)).toHaveAttribute(
    "data-proposal-state",
    "applied",
  );
}
const expecting = (revision: string, ...numbers: number[]) =>
  numbers.map((n) => ({ alert_id: idOf(n), expected_revision: revision }));

for (const [where, path] of Object.entries(lists)) {
  const filter = where === "Feed" ? "true" : 'application == "payments"';

  /**
   * Requirements: REV-80; assistant 6, 7; verification Keep assistant 23. All
   * eight alerts still match after the assignment, so they stay selected even
   * though their group shows five rows; the next bulk action expects the new
   * revisions, after the approval and again after Undo.
   */
  test(`${where}: alerts that still match stay selected with new revisions`, async ({
    page,
  }) => {
    const { held, options } = changes(mine, (row, n) => ({
      ...row,
      display_status: n <= 5 ? "firing" : "acknowledged",
      assignee_id: n <= 5 ? null : omer,
    }));
    const state = (held.state = await world(page, options, "display_status"));
    const all = [1, 2, 3, 4, 5, 6, 7, 8];
    await page.goto(path);
    await openPanel(page);
    if (where === "Feed") await groupByStatus(page);
    await tick(page, ...all);
    await ask(page, "Assign them to me");
    await approve(page);
    state.catchUp();
    expect(state.recorded.commands[0].body.selected_alert_ids).toEqual(
      all.map(idOf),
    );
    await expect(
      page.getByRole("region", { name: "Acknowledged, 8 alerts" }),
    ).toBeVisible();
    await expect(page.locator("[data-alert-id]")).toHaveCount(5);
    await expect.poll(() => state.checks.length).toBeGreaterThan(0);
    expect(state.checks[0]).toMatchObject({
      cel: `(${filter}\n) && (id in ${JSON.stringify(all.map(idOf))})`,
      q: "",
      include_suppressed: false,
      limit: 8,
    });
    await expect(chip(page)).toHaveText("8 selected");
    await expect(bar(page)).toContainText("8 selected");

    await undo(page);
    state.catchUp();
    await expect(
      page.getByRole("region", { name: "Firing, 5 alerts" }),
    ).toBeVisible();
    await expect(bar(page)).toContainText("8 selected");
    await bar(page).getByRole("button", { name: "Resolve" }).click();
    await expect.poll(() => state.bulk.length).toBe(1);
    expect(state.bulk[0].items).toEqual(expecting("11", ...all));
  });

  /**
   * Requirements: REV-80; assistant 6; verification Keep assistant 23. While
   * the index answers from before the change, nothing leaves the selection and
   * the search is repeated. Once it holds the change, the resolved alerts
   * leave and alerts ticked meanwhile stay. A row ticked again before it was
   * reread still goes with the revision the approval returned.
   */
  test(`${where}: alerts leave the selection once the index caught up`, async ({
    page,
  }) => {
    const { held, options } = changes(resolveThree);
    const state = (held.state = await world(page, options));
    state.matches = unresolved;
    await page.goto(path);
    await openPanel(page);
    await tick(page, 1, 2, 3, 4);
    await ask(page, "Resolve them");
    await approve(page);
    // Each reload of the live version repeats the search, and the mocked live
    // stream ends after one event, so its reconnects can add searches here too.
    await expect.poll(() => state.checks.length).toBeGreaterThan(0);
    const before = state.checks.length;
    // The index moves on, but not as far as this change.
    state.searchable += 1;
    await expect
      .poll(() => state.checks.length, { timeout: 15000 })
      .toBeGreaterThan(before);
    await expect(bar(page)).toContainText("4 selected");
    await page.getByLabel(`Select ${named(4)}`).uncheck();
    await tick(page, 4, 5);
    await expect(chip(page)).toHaveText("5 selected");

    state.catchUp();
    await expect(chip(page)).toHaveText("2 selected", { timeout: 15000 });
    // That was the final answer: later changes ask nothing more.
    const checks = state.checks.length;
    state.committed += 1;
    state.catchUp();
    await page.waitForTimeout(3000);
    expect(state.checks).toHaveLength(checks);
    await bar(page).getByRole("button", { name: "Resolve" }).click();
    await expect.poll(() => state.bulk.length).toBe(1);
    expect(state.bulk[0].items).toEqual([
      ...expecting("10", 4),
      ...expecting("9", 5),
    ]);
  });

  /**
   * Requirements: REV-80; assistant 6; verification Keep assistant 23. A bulk
   * action pressed right after the approval, while searches fail, expects the
   * revisions the approval returned, and a failed search drops nothing.
   */
  test(`${where}: a failed search drops nothing and a bulk action works`, async ({
    page,
  }) => {
    const { held, options } = changes(resolveThree);
    const state = (held.state = await world(page, options));
    state.matches = unresolved;
    state.broken = true;
    await page.goto(path);
    await openPanel(page);
    await tick(page, 1, 2, 3, 4);
    await ask(page, "Resolve them");
    await approve(page);
    await expect.poll(() => state.checks.length).toBeGreaterThan(0);
    state.catchUp();
    await page.waitForTimeout(2000);
    await expect(bar(page)).toContainText("4 selected");
    await bar(page).getByRole("button", { name: "Resolve" }).click();
    await expect.poll(() => state.bulk.length).toBe(1);
    expect(state.bulk[0].items).toEqual(expecting("10", 1, 2, 3, 4));
  });
}

/**
 * Resolves alerts 1 to 4; the fourth changed before approval, so three apply.
 * The index stays where it was until a test catches it up.
 */
function resolving() {
  const held: { state?: World } = {};
  const proposal = assignProposal(4, {
    title: "Resolve 4 alerts",
    icon: "resolve",
    items: [1, 2, 3, 4].map((n, index) => ({
      index,
      kind: "alert.resolve",
      target: {
        type: "alert",
        id: idOf(n),
        title: named(n),
        severity: "critical",
      },
      fields: [
        { label: "Status", kind: "status", old: "firing", new: "resolved" },
      ],
    })),
  });
  const options: Options = {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: stored("m1", body) }],
        ["message", { message: answer("m2", [paragraph("Here it is.")]) }],
        ["proposal", { proposal }],
        ["done", {}],
      ),
    }),
    command: (operation) => {
      if (operation !== "approve") return undefined;
      const state = held.state!;
      state.committed += 3;
      state.recorded.alerts = state.recorded.alerts.map((row, index) =>
        index < 3
          ? {
              ...row,
              status: "resolved",
              display_status: "resolved",
              revision: "10",
            }
          : row,
      );
      return {
        json: decided(proposal, "partial"),
        meta: {
          alert_revisions: Object.fromEntries(
            [1, 2, 3, 4].map((n) => [idOf(n), n < 4 ? "10" : "9"]),
          ),
        },
      };
    },
  };
  return { held, options };
}
const statusOf = (page: Page, n: number) =>
  page.locator(`[data-alert-id="${idOf(n)}"] [data-field="status"]`);
const ownerOf = (page: Page, n: number) =>
  page.locator(`[data-alert-id="${idOf(n)}"] [data-field="owner"]`);

for (const [where, path] of Object.entries(lists)) {
  /**
   * Requirements: REV-79, REV-80; assistant 6. The rows an approval changed
   * show the approved status as soon as the card says it applied, while the
   * index still answers from before the change; an item that wasn't applied
   * keeps its row. Once the index holds a later change, that change shows.
   */
  test(`${where}: approved values show before the index catches up`, async ({
    page,
  }) => {
    const { held, options } = resolving();
    const state = (held.state = await world(page, options));
    await page.goto(path);
    await openPanel(page);
    await ask(page, "Resolve the first four");
    await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
    await expect(card(page)).toHaveAttribute("data-proposal-state", "partial");
    for (const n of [1, 2, 3])
      await expect(statusOf(page, n)).toHaveText("Resolved");
    await expect(statusOf(page, 4)).toHaveText("Firing");
    await expect(statusOf(page, 5)).toHaveText("Firing");
    expect(state.searchable).toBeLessThan(state.committed);

    // A source reopens the first alert, and the index catches up with it.
    state.committed += 1;
    state.recorded.alerts = state.recorded.alerts.map((row) =>
      row.id === idOf(1)
        ? { ...row, status: "firing", display_status: "firing", revision: "11" }
        : row,
    );
    state.catchUp();
    await expect(statusOf(page, 1)).toHaveText("Firing", { timeout: 15000 });
    for (const n of [2, 3])
      await expect(statusOf(page, n)).toHaveText("Resolved");
  });
}

/**
 * Requirements: REV-79, REV-80; assistant 6. An approved assignment shows its
 * owner and the acknowledged status before the index holds it.
 */
test("an approved owner shows before the index catches up", async ({
  page,
}) => {
  const { held, options } = changes(mine);
  const state = (held.state = await world(page, options));
  await page.goto(lists.Feed);
  await openPanel(page);
  await ask(page, "Assign the first four to me");
  await approve(page);
  for (const n of [1, 2, 3, 4]) {
    await expect(ownerOf(page, n)).toHaveText(`${me} (you)`);
    await expect(statusOf(page, n)).toHaveText("Acknowledged");
  }
  await expect(ownerOf(page, 5)).toHaveText("Unassigned");
  expect(state.searchable).toBeLessThan(state.committed);
});

/**
 * Requirements: REV-80; assistant 5, 6; verification Keep assistant 23. An
 * alert the card changed that is ticked only after the approval, while its row
 * is still the old one, goes with its new revision.
 */
test("an alert on the card ticked before the list rereads is current", async ({
  page,
}) => {
  const { held, options } = changes(mine);
  const state = (held.state = await world(page, options));
  await page.goto(lists.Feed);
  await openPanel(page);
  await tick(page, 1, 2, 3);
  await ask(page, "Assign them to me");
  await approve(page);
  expect(state.recorded.commands[0].body.selected_alert_ids).toEqual(
    [1, 2, 3].map(idOf),
  );
  await tick(page, 4);
  await bar(page).getByRole("button", { name: "Resolve" }).click();
  await expect.poll(() => state.bulk.length).toBe(1);
  expect(state.bulk[0].items).toEqual(expecting("10", 1, 2, 3, 4));
});

/**
 * Requirements: REV-80; assistant 6, 7; verification Keep assistant 23. An
 * Undo before the index caught up starts over: an answer for the first
 * approval, which shows the alerts as resolved, no longer counts.
 */
test("an Undo before the index caught up keeps the alerts selected", async ({
  page,
}) => {
  const { held, options } = changes(
    resolveThree,
    (row, n) =>
      n <= 4 ? { ...row, display_status: "firing", assignee_id: null } : row,
    { indexed: true },
  );
  const state = (held.state = await world(page, options));
  state.matches = unresolved;
  await page.goto(lists.Feed);
  await openPanel(page);
  await tick(page, 1, 2, 3, 4);
  await ask(page, "Resolve them");
  let release = () => {};
  state.hold = new Promise<void>((resolve) => (release = resolve));
  // The held answer is final for the first approval: it would drop three.
  await approve(page);
  await expect.poll(() => state.checks.length).toBe(1);
  await undo(page);
  release();
  state.hold = undefined;
  // The index holds the resolve but not yet its undo.
  await expect
    .poll(() => state.checks.length, { timeout: 15000 })
    .toBeGreaterThan(2);
  await expect(chip(page)).toHaveText("4 selected");
  state.catchUp();
  await expect(page.locator("[data-alert-id]")).toHaveCount(8);
  await expect(chip(page)).toHaveText("4 selected");
  await bar(page).getByRole("button", { name: "Resolve" }).click();
  await expect.poll(() => state.bulk.length).toBe(1);
  expect(state.bulk[0].items).toEqual(expecting("11", 1, 2, 3, 4));
});

/**
 * Requirements: REV-80; assistant 6; verification Keep assistant 23. An answer
 * for a filter the user has left doesn't touch what they ticked since.
 */
test("a late answer for another filter drops nothing", async ({ page }) => {
  const { held, options } = changes(resolveThree, undefined, { indexed: true });
  const state = (held.state = await world(page, options));
  state.matches = unresolved;
  await page.goto(lists.Feed);
  await openPanel(page);
  await tick(page, 1, 2, 3, 4);
  await ask(page, "Resolve them");
  let release = () => {};
  state.hold = new Promise<void>((resolve) => (release = resolve));
  // The held answer is final and lacks the resolved alerts.
  await approve(page);
  await expect.poll(() => state.checks.length).toBe(1);
  state.matches = () => true;
  await page.getByRole("button", { name: "Resolved", exact: true }).click();
  await expect(bar(page)).toHaveCount(0);
  await tick(page, 1, 2);
  release();
  await page.waitForTimeout(1500);
  await expect(chip(page)).toHaveText("2 selected");
  expect(state.checks).toHaveLength(1);
});

/**
 * Requirements: REV-80; assistant 6; verification Keep assistant 23. The
 * bulk bar sits over the table footer, so its note about highlighted cells
 * waits until nothing is selected; the cells are marked either way.
 */
test("a filter that ends in a comment can be narrowed to the selection", () => {
  expect(celForAlerts('severity == "critical" // only these', ["a", "b"])).toBe(
    '(severity == "critical" // only these\n) && (id in ["a","b"])',
  );
});

test("the highlighted cells note is hidden while alerts are selected", async ({
  page,
}) => {
  const { held, options } = changes(mine);
  const state = (held.state = await world(page, options));
  await page.goto(lists.Feed);
  await openPanel(page);
  await tick(page, 1, 2, 3, 4);
  await ask(page, "Assign them to me");
  await approve(page);
  state.catchUp();
  await expect(page.locator(".cell-chg").first()).toBeVisible();
  const note = page.getByText(
    "Highlighted cells were changed by the assistant",
  );
  await expect(note).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Clear" }).click();
  await expect(note).toBeVisible();
});
