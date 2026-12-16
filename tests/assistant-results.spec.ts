import { expect, test, type Page } from "@playwright/test";
import {
  answer,
  assignProposal,
  chatId,
  composer,
  decided,
  feedAlerts,
  incidentId,
  me,
  omer,
  panel,
  paragraph,
  principal,
  proposalTurn,
  setup,
  sse,
  tenant,
  userMessage,
  type Options,
  type Recorded,
  type Row,
} from "./assistant-fixtures";

const feed = `/tenants/${tenant}/alerts`;
const ask = "Take the critical alerts nobody owns and assign them to me";
const card = (page: Page) => panel(page).locator("section.cc");

/** Opens the panel on the Feed and asks for the four critical alerts. */
async function propose(
  page: Page,
  options: Options = {},
  proposal: Record<string, unknown> = assignProposal(),
) {
  const recorded = await setup(page, {
    turn: (body) => ({ stream: proposalTurn(String(body.text), proposal) }),
    ...options,
  });
  await page.goto(feed);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await composer(page).fill(ask);
  await composer(page).press("Enter");
  await expect(card(page).first()).toBeVisible();
  return recorded;
}

/** The Feed after the approval: the applied alerts are acknowledged by me. */
function assignInFeed(recorded: Recorded, count: number) {
  recorded.alerts = recorded.alerts.map((row, index) =>
    index < count
      ? { ...row, assignee_id: principal, assignee_display_name: me }
      : row,
  );
}

/**
 * Requirements: REV-79; assistant 4, 5, 6; verification Keep assistant 4. A
 * turn shows its steps, then the answer and a change card with the old and
 * new Status and Owner of every alert; nothing runs before approval.
 */
test("a turn shows its steps, then the change card with old and new values", async ({
  page,
}) => {
  const recorded = await propose(page);
  const log = panel(page).getByRole("log").or(panel(page).locator(".ai-log"));
  await expect(log.getByText(ask)).toBeVisible();
  await expect(log.getByText("Read your view: Feed")).toBeVisible();
  await expect(log.getByText("Searched alerts")).toBeVisible();
  await expect(
    log.locator("code", {
      hasText: 'severity == "critical" && assignee_id == null',
    }),
  ).toBeVisible();
  await expect(
    log.getByText("I found 4 critical alerts nobody owns."),
  ).toBeVisible();

  const proposal = card(page);
  await expect(proposal).toHaveAttribute("data-proposal-state", "pending");
  await expect(
    proposal.getByRole("heading", { name: "Assign 4 alerts to you" }),
  ).toBeVisible();
  await expect(proposal).toContainText("Needs approval");
  const items = proposal.locator(".cc-item");
  await expect(items).toHaveCount(4);
  const first = items.first();
  await expect(
    first.getByRole("link", { name: feedAlerts()[0].message as string }),
  ).toBeVisible();
  await expect(first.locator(".dl").nth(0)).toHaveText(
    /Status\s*was Firing\s*Acknowledged/,
  );
  await expect(first.locator(".dl").nth(1)).toHaveText(
    /Owner\s*was Unassigned\s*DL\s*Dana Levi \(you\)/,
  );
  await expect(proposal).toContainText(
    "Each alert's history will say “via assistant”.",
  );
  await expect(
    proposal.getByRole("button", { name: "Approve 4 changes" }),
  ).toBeVisible();
  expect(recorded.commands).toHaveLength(0);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 5, 16.
 * Approving ticks each applied item, and the Feed shows the changed Status
 * and Owner cells highlighted with a note under the table.
 */
test("approving ticks every item and highlights the changed Feed cells", async ({
  page,
}) => {
  let recorded!: Recorded;
  recorded = await propose(page, {
    command: (operation) => {
      if (operation !== "approve") return undefined;
      assignInFeed(recorded, 4);
      return { json: decided(assignProposal(), "applied") };
    },
  });
  const queries = recorded.alertQueries.length;
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  await expect(card(page)).toContainText("Applied");
  await expect(card(page).getByRole("img", { name: "Applied" })).toHaveCount(4);
  await expect(panel(page).getByText("Done · 4 of 4 applied")).toBeVisible();
  await expect(
    panel(page).getByText(
      "Each change is in its history, marked “via assistant”.",
    ),
  ).toBeVisible();
  expect(recorded.commands).toHaveLength(1);
  expect(recorded.commands[0].body).toEqual({
    command_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expect(recorded.alertQueries.length).toBeGreaterThan(queries);

  const alerts = feedAlerts();
  for (const alert of alerts.slice(0, 4)) {
    const row = page.locator(`[data-alert-id="${alert.id}"]`);
    await expect(row.locator('[data-field="status"] .cell-chg')).toHaveText(
      "Acknowledged",
    );
    await expect(row.locator('[data-field="owner"] .cell-chg')).toHaveText(
      "Dana Levi (you)",
    );
  }
  await expect(
    page.locator(`[data-alert-id="${alerts[4].id}"] .cell-chg`),
  ).toHaveCount(0);
  await expect(
    page.getByText("Highlighted cells were changed by the assistant just now"),
  ).toBeVisible();
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 6. When one
 * alert changed hands before approval, three apply and the card says why the
 * fourth didn't, with its current values.
 */
test("a partial approval names the item that was not applied and why", async ({
  page,
}) => {
  let recorded!: Recorded;
  recorded = await propose(page, {
    command: (operation) => {
      if (operation !== "approve") return undefined;
      assignInFeed(recorded, 3);
      return { json: decided(assignProposal(), "partial") };
    },
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "partial");
  await expect(card(page)).toContainText("3 of 4 applied");
  await expect(card(page).getByRole("img", { name: "Applied" })).toHaveCount(3);
  const last = card(page).locator(".cc-item").last();
  await expect(last).toContainText(
    "Not applied: Omer Katz took it 20 seconds before you approved.",
  );
  await expect(last.locator(".dl")).toHaveText(
    /Now\s*Acknowledged\s*·\s*OK\s*Omer Katz/,
  );
  await expect(
    panel(page).getByRole("status").filter({ hasText: "3 of 4 applied" }),
  ).toContainText("One couldn't be applied");
  await expect(page.locator('[data-field="status"] .cell-chg')).toHaveCount(3);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 11. Cancel
 * ends the proposal; nothing changes and the Feed shows no highlight.
 */
test("cancel leaves everything as it was", async ({ page }) => {
  const recorded = await propose(page, {
    command: (operation) =>
      operation === "cancel"
        ? { json: { ...assignProposal(), state: "cancelled" } }
        : undefined,
  });
  await card(page).getByRole("button", { name: "Cancel" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "cancelled");
  await expect(card(page).locator(".ai-chip")).toHaveText("Cancelled");
  await expect(
    panel(page).getByText("Cancelled · nothing changed."),
  ).toBeVisible();
  await expect(card(page).getByRole("button")).toHaveCount(0);
  expect(recorded.commands.map((item) => item.operation)).toEqual(["cancel"]);
  await expect(page.locator(".cell-chg")).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 11. When
 * nothing could be applied, Prepare it again builds a new proposal from the
 * current state, which needs approval again; the old card stays as it was.
 */
test("nothing applied offers Prepare it again", async ({ page }) => {
  const again = assignProposal(4, { id: "p-again", message_id: "m5" });
  const recorded = await propose(page, {
    command: (operation) =>
      operation === "approve"
        ? { json: decided(assignProposal(), "not_applied") }
        : operation === "prepare-again"
          ? {
              json: {
                message: answer("m5", [
                  paragraph("I prepared it again from what's there now."),
                ]),
                proposal: again,
              },
            }
          : undefined,
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page).first()).toHaveAttribute(
    "data-proposal-state",
    "not_applied",
  );
  await expect(card(page).first().locator(".ai-chip")).toHaveText(
    "Not applied",
  );
  await expect(card(page).first().locator(".cc-why").first()).toHaveText(
    "Omer Katz took it 20 seconds before you approved.",
  );
  await panel(page).getByRole("button", { name: "Prepare it again" }).click();
  await expect(
    panel(page).getByText("I prepared it again from what's there now."),
  ).toBeVisible();
  await expect(card(page)).toHaveCount(2);
  await expect(card(page).nth(1)).toHaveAttribute(
    "data-proposal-state",
    "pending",
  );
  await expect(
    card(page).nth(1).getByRole("button", { name: "Approve 4 changes" }),
  ).toBeVisible();
  await expect(card(page).nth(0)).toHaveAttribute(
    "data-proposal-state",
    "not_applied",
  );
  expect(recorded.commands.map((item) => item.operation)).toEqual([
    "approve",
    "prepare-again",
  ]);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 16. A long
 * change shows five items, then Show all.
 */
test("a long change folds after five items", async ({ page }) => {
  await propose(page, {}, assignProposal(7));
  const items = card(page).locator(".cc-item");
  await expect(items).toHaveCount(5);
  const more = card(page).getByRole("button", { name: "Show all 7" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(items).toHaveCount(7);
  await expect(
    card(page).getByRole("button", { name: "Show fewer" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    card(page).getByRole("button", { name: "Approve 7 changes" }),
  ).toBeVisible();
});

/**
 * Requirements: REV-79; assistant 7; verification Keep assistant 11. One
 * press of Undo puts the change back: the inverse change runs at once, never
 * asks for approval, says what it left out, and the Feed shows the result.
 */
test("Undo changes it back without asking for approval", async ({ page }) => {
  const inverse = {
    ...assignProposal(1, { id: "p-undo", message_id: "m6" }),
    state: "approving",
    title: "Undo: give the alert back",
    icon: "undo",
    footnote: "3 alerts without an owner were left out.",
    undo_of: assignProposal().id,
    items: [
      {
        index: 0,
        kind: "alert.unassign",
        target: {
          type: "alert",
          id: feedAlerts()[0].id,
          title: feedAlerts()[0].message,
          severity: "critical",
        },
        fields: [
          {
            label: "Status",
            kind: "status",
            old: "acknowledged",
            new: "firing",
          },
          {
            label: "Owner",
            kind: "person",
            old: { id: principal, name: me, is_you: true },
            new: null,
          },
        ],
      },
    ],
  };
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  let recorded!: Recorded;
  recorded = await propose(page, {
    command: (operation, id) => {
      if (operation === "undo")
        return {
          json: {
            message: answer("m6", [paragraph("Here is the undo.")]),
            proposal: inverse,
          },
        };
      if (operation !== "approve") return undefined;
      if (id !== "p-undo") {
        assignInFeed(recorded, 4);
        return { json: decided(assignProposal(), "applied") };
      }
      recorded.alerts = recorded.alerts.map((row, index) =>
        index === 0
          ? { ...row, assignee_id: null, assignee_display_name: null }
          : row,
      );
      return { json: decided(inverse, "applied") };
    },
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  await page.route("**/assistant/proposals/p-undo/approve", async (route) => {
    await finished;
    await route.fallback();
  });
  const press = card(page).first().getByRole("button", { name: "Undo" });
  await press.click();
  await expect(card(page)).toHaveCount(2);
  const undo = card(page).nth(1);
  await expect(
    undo.getByRole("heading", { name: "Undo: give the alert back" }),
  ).toBeVisible();
  // While it runs there is nothing to approve, finish or undo a second time.
  await expect(undo).toHaveAttribute("data-proposal-state", "approving");
  await expect(undo).toContainText("Applying the changes one by one…");
  await expect(undo.getByRole("button")).toHaveCount(0);
  await expect(press).toBeDisabled();
  finish();
  await expect(undo).toHaveAttribute("data-proposal-state", "applied");
  await expect(undo.locator(".dl").nth(1)).toHaveText(
    /Owner\s*was DL\s*Dana Levi \(you\)\s*Unassigned/,
  );
  await expect(undo).toContainText(
    "3 alerts without an owner were left out. Undone",
  );
  await expect(undo.getByRole("button", { name: /Approve/ })).toHaveCount(0);
  await expect(press).toBeEnabled();
  await expect(
    page
      .locator(`[data-alert-id="${feedAlerts()[0].id}"]`)
      .locator('[data-field="owner"] .cell-chg'),
  ).toHaveText("Unassigned");
  expect(recorded.commands.map((item) => [item.operation, item.id])).toEqual([
    ["approve", assignProposal().id],
    ["undo", assignProposal().id],
    ["approve", "p-undo"],
  ]);
});

/**
 * Requirements: REV-79; assistant 6, 7; verification Keep assistant 11. Undo
 * leaves an item someone changed since as it is and says who changed it;
 * Prepare it again is the way to replace that change after a preview.
 */
test("Undo leaves what someone changed since and says why", async ({
  page,
}) => {
  const inverse = {
    ...assignProposal(1, { id: "p-undo", message_id: "m6" }),
    state: "approving",
    title: "Undo: Assign 4 alerts to you",
    icon: "undo",
    undo_of: assignProposal().id,
  };
  const kept = decided(inverse, "not_applied");
  const reason = "Omer Katz took it 20 seconds before you pressed Undo.";
  for (const item of kept.items)
    Object.assign((item as Row).result as Row, { reason });
  await propose(page, {
    command: (operation, id) =>
      operation === "undo"
        ? {
            json: {
              message: answer("m6", [paragraph("Here is the undo.")]),
              proposal: inverse,
            },
          }
        : operation === "approve"
          ? {
              json:
                id === "p-undo" ? kept : decided(assignProposal(), "applied"),
            }
          : undefined,
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await card(page).first().getByRole("button", { name: "Undo" }).click();
  const undo = card(page).nth(1);
  await expect(undo).toHaveAttribute("data-proposal-state", "not_applied");
  await expect(undo.locator(".cc-why").first()).toHaveText(reason);
  await expect(
    panel(page).getByRole("button", { name: "Prepare it again" }),
  ).toBeVisible();
});

/**
 * Requirements: REV-79; assistant 6. The proposed note can be edited before
 * approval; the edit goes with the approval as `edits`.
 */
test("editing the note before approval sends the edit", async ({ page }) => {
  const note = {
    ...assignProposal(1),
    title: "Add a note to Settlement degraded",
    icon: "note",
    items: [
      {
        index: 0,
        kind: "incident.note_add",
        target: {
          type: "incident",
          id: incidentId,
          title: "Settlement degraded",
        },
        editable: "text",
        fields: [
          {
            label: "Note",
            kind: "note",
            text: "Handover: the EU acquirer is retrying.",
          },
        ],
      },
    ],
  };
  const recorded = await propose(
    page,
    {
      command: (operation, _id, body) =>
        operation === "approve"
          ? {
              json: {
                ...decided(note, "applied"),
                can_undo: false,
                items: [
                  {
                    ...note.items[0],
                    fields: [
                      {
                        label: "Note",
                        kind: "note",
                        text: (body.edits as Row[])[0].text,
                      },
                    ],
                    result: { outcome: "applied" },
                  },
                ],
              },
            }
          : undefined,
    },
    note,
  );
  await expect(card(page)).toContainText(`New note · by ${me}`);
  await card(page).getByRole("button", { name: "Edit note" }).click();
  const text = card(page).getByRole("textbox", { name: "Note text" });
  await expect(text).toHaveValue("Handover: the EU acquirer is retrying.");
  await text.fill("Handover: retries stopped at 08:40.");
  await card(page).getByRole("button", { name: "Approve and add" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  await expect(card(page)).toContainText("Handover: retries stopped at 08:40.");
  expect(recorded.commands[0].body).toMatchObject({
    edits: [{ index: 0, text: "Handover: retries stopped at 08:40." }],
  });
});

/**
 * Requirements: REV-79; assistant 6; incident operations 1. A new incident's
 * severity is never defaulted: Approve waits until the user chooses one,
 * which goes with the approval.
 */
test("a new incident needs a chosen severity before approval", async ({
  page,
}) => {
  const create = {
    ...assignProposal(1),
    title: "Create an incident",
    icon: "incident",
    items: [
      {
        index: 0,
        kind: "incident.create",
        target: { type: "incident", title: "Settlement batch failures" },
        editable: "severity",
        fields: [
          { label: "Title", kind: "text", new: "Settlement batch failures" },
          { label: "Status", kind: "incident_status", new: "open" },
        ],
      },
    ],
  };
  const recorded = await propose(
    page,
    {
      command: (operation) =>
        operation === "approve"
          ? { json: { ...decided(create, "applied"), can_undo: false } }
          : undefined,
    },
    create,
  );
  await expect(card(page).locator("dl.kv")).toContainText(
    "Settlement batch failures",
  );
  await expect(card(page).locator("dl.kv")).toContainText("Open");
  const approve = card(page).getByRole("button", {
    name: "Approve and create",
  });
  await expect(approve).toBeDisabled();
  await expect(card(page)).toContainText("Choose a severity to approve.");
  const severities = card(page).getByRole("radio");
  await expect(severities).toHaveText(["Critical", "High", "Medium", "Low"]);
  await card(page).getByRole("radio", { name: "High" }).click();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  expect(recorded.commands[0].body).toMatchObject({
    edits: [{ index: 0, severity: "high" }],
  });
});

/**
 * Requirements: REV-79; assistant 5; shared system contracts 7. An approval
 * that failed without an answer is retried with the same command id.
 */
test("a retried approval keeps its command id", async ({ page }) => {
  let attempt = 0;
  const recorded = await propose(page, {
    command: (operation) => {
      if (operation !== "approve") return undefined;
      attempt += 1;
      return attempt === 1
        ? {
            status: 503,
            json: {
              error: { code: "unavailable", message: "Try again shortly." },
            },
          }
        : { json: decided(assignProposal(), "applied") };
    },
  });
  const approve = card(page).getByRole("button", { name: "Approve 4 changes" });
  await approve.click();
  await expect(card(page)).toContainText("Try again shortly.");
  await expect(card(page)).toHaveAttribute("data-proposal-state", "pending");
  await approve.click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  expect(recorded.commands).toHaveLength(2);
  expect(recorded.commands[1].body.command_id).toBe(
    recorded.commands[0].body.command_id,
  );
});

/**
 * Requirements: REV-79; assistant 5; shared system contracts 7. An approval
 * whose success answer can't be read may have run, so it is retried with the
 * same command id.
 */
test("an unreadable approval answer keeps its command id", async ({ page }) => {
  await propose(page, {
    command: (operation) =>
      operation === "approve"
        ? { json: decided(assignProposal(), "applied") }
        : undefined,
  });
  const ids: unknown[] = [];
  await page.route("**/assistant/proposals/*/approve", (route) => {
    ids.push((route.request().postDataJSON() as Row).command_id);
    return ids.length === 1
      ? route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<html>Gateway</html>",
        })
      : route.fallback();
  });
  const approve = card(page).getByRole("button", { name: "Approve 4 changes" });
  await approve.click();
  await expect(card(page)).toContainText("unreadable response");
  await expect(card(page)).toHaveAttribute("data-proposal-state", "pending");
  await approve.click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 7. An
 * approval that stopped part-way stays `approving`; reopened later, its card
 * offers to finish, which approves again and applies the rest.
 */
test("an interrupted approval can be finished from the card", async ({
  page,
}) => {
  const applied = decided(assignProposal(), "applied");
  const approving = {
    ...applied,
    state: "approving",
    decided_at: null,
    can_undo: false,
    items: (applied.items as Row[]).map((item, index) =>
      index < 2 ? item : { ...item, result: undefined },
    ),
  };
  const recorded = await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Critical alerts nobody owns",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        applied_items: 2,
        pending_proposals: 0,
      },
    ],
    chat: (id) =>
      id === chatId
        ? {
            id,
            title: "Critical alerts nobody owns",
            created_at: "2026-12-07T09:00:00Z",
            updated_at: "2026-12-07T09:00:00Z",
            messages: [
              userMessage("m1", ask),
              answer("m2", [
                paragraph("I found 4 critical alerts nobody owns."),
              ]),
            ],
            proposals: [approving],
          }
        : undefined,
    command: (operation) =>
      operation === "approve" ? { json: applied } : undefined,
  });
  await page.goto(feed);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("list", { name: "Your chats" })
    .getByRole("button", { name: /^Critical alerts nobody owns/ })
    .click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "approving");
  await expect(card(page).getByRole("img", { name: "Applied" })).toHaveCount(2);
  await card(page).getByRole("button", { name: "Finish applying" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  await expect(panel(page).getByText("Done · 4 of 4 applied")).toBeVisible();
  expect(recorded.commands).toHaveLength(1);
  expect(recorded.commands[0]).toMatchObject({
    operation: "approve",
    id: assignProposal().id,
  });
});

/**
 * Requirements: REV-79; assistant 4. A proposal too large for its event
 * arrives as a reference, and the panel reads the chat to show it.
 */
test("an oversized proposal is read from the chat", async ({ page }) => {
  const proposal = assignProposal();
  await propose(
    page,
    {
      turn: (body) => ({
        stream: sse(
          ["turn", { user_message: userMessage("m1", String(body.text)) }],
          ["message", { message: answer("m2", [paragraph("Here it is.")]) }],
          ["proposal", { proposal_id: proposal.id, truncated: true }],
          ["done", {}],
        ),
      }),
      chat: (id) =>
        id === chatId
          ? {
              id,
              title: "Critical alerts",
              created_at: "2026-12-07T09:00:00Z",
              updated_at: "2026-12-07T09:00:00Z",
              messages: [
                userMessage("m1", ask),
                answer("m2", [paragraph("Here it is.")]),
              ],
              proposals: [proposal],
            }
          : undefined,
    },
    proposal,
  );
  await expect(
    card(page).getByRole("heading", { name: "Assign 4 alerts to you" }),
  ).toBeVisible();
  await expect(panel(page).getByText("Here it is.")).toHaveCount(1);
});

/**
 * Requirements: REV-79; assistant 2, 5. Show in Feed opens the Feed with the
 * answer's CEL as a temporary view: the address stays the plain Feed and
 * nothing is saved. The panel and its chat follow the user there.
 */
test("Show in Feed applies the CEL without changing the URL", async ({
  page,
}) => {
  const cel = 'severity == "critical" && assignee_id == null';
  const recorded = await setup(page, {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: userMessage("m1", String(body.text)) }],
        [
          "message",
          {
            message: answer("m2", [
              paragraph("4 critical alerts have no owner."),
              {
                kind: "cel",
                cel,
                context: "feed",
                valid: true,
                matches: 4,
              },
              {
                kind: "actions",
                items: [{ kind: "show_in_feed", label: "Show in Feed", cel }],
              },
            ]),
          },
        ],
        ["done", {}],
      ),
    }),
  });
  const first = feedAlerts()[0];
  await page.goto(`/tenants/${tenant}/alerts/${first.id}`);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await composer(page).fill("Which critical alerts have no owner?");
  await composer(page).press("Enter");
  await expect(
    panel(page).getByText("Checked by Keep · matches 4 alerts now"),
  ).toBeVisible();
  await panel(page).getByRole("button", { name: "Show in Feed" }).click();
  await expect(page).toHaveURL(new RegExp(`/tenants/${tenant}/alerts$`));
  await expect(page.locator(".alerts-filter textarea").first()).toHaveValue(
    cel,
  );
  await expect.poll(() => recorded.alertQueries.at(-1)?.get("cel")).toBe(cel);
  expect(page.url()).not.toContain("cel");
  await expect(panel(page)).toBeVisible();
  await expect(
    panel(page).getByText("4 critical alerts have no owner."),
  ).toBeVisible();
  await expect(panel(page).getByText("Sees your screen:")).toContainText(
    "Feed (5 alerts)",
  );
});

/**
 * Requirements: REV-79; assistant 2, 5. Show in Feed from a page with unsaved
 * work asks first; staying leaves no Feed view waiting, so the Feed opens
 * later as it was.
 */
test("a cancelled Show in Feed leaves the Feed as it was", async ({ page }) => {
  const cel = 'severity == "critical" && assignee_id == null';
  const recorded = await setup(page, {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: userMessage("m1", String(body.text)) }],
        [
          "message",
          {
            message: answer("m2", [
              paragraph("4 critical alerts have no owner."),
              {
                kind: "actions",
                items: [{ kind: "show_in_feed", label: "Show in Feed", cel }],
              },
            ]),
          },
        ],
        ["done", {}],
      ),
    }),
  });
  const first = feedAlerts()[0];
  await page.goto(`/tenants/${tenant}/alerts/${first.id}`);
  const note = page.getByRole("textbox", { name: "Add a note" });
  await note.fill("Draft note");
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await composer(page).fill("Which critical alerts have no owner?");
  await composer(page).press("Enter");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await panel(page).getByRole("button", { name: "Show in Feed" }).click();
  await expect(note).toHaveValue("Draft note");
  await expect(page).toHaveURL(new RegExp(`/alerts/${first.id}$`));

  await note.fill("");
  await page
    .getByRole("navigation", { name: "Tenant navigation" })
    .getByRole("link", { name: "Feed" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/tenants/${tenant}/alerts$`));
  await expect(page.getByText(feedAlerts()[1].message as string)).toBeVisible();
  // The Feed's own default filter, not the answer's CEL.
  await expect(page.locator(".alerts-filter textarea").first()).toHaveValue(
    "true",
  );
  expect(recorded.alertQueries.some((query) => query.get("cel") === cel)).toBe(
    false,
  );
});

/**
 * Requirements: REV-79; assistant 4, 5. An answer's replies are one list of
 * equal choices in the model's order, each a severity name led by its mark;
 * choosing one sends its text and removes the list, which never comes back
 * (the user's request, 2026-12-12). Show in Feed sits after the replies,
 * outside their list.
 */
test("replies are one list of choices that goes once one is chosen", async ({
  page,
}) => {
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  const replies = ["Critical", "High", "Medium", "Low"];
  const recorded = await setup(page, {
    turn: (body, index) => ({
      wait: index === 1 ? hold : undefined,
      stream: sse(
        ["turn", { user_message: userMessage(`u${index}`, String(body.text)) }],
        [
          "message",
          {
            message: answer(
              `a${index}`,
              index === 0
                ? [
                    paragraph("What severity should the incident have?"),
                    {
                      kind: "actions",
                      items: replies.map((label) => ({
                        kind: "reply",
                        label,
                        text: label,
                      })),
                    },
                  ]
                : [
                    paragraph("Opened it. 2 of its alerts are still firing."),
                    {
                      kind: "actions",
                      items: [
                        {
                          kind: "show_in_feed",
                          label: "Show in Feed",
                          cel: 'severity == "high"',
                        },
                        {
                          kind: "reply",
                          label: "Also resolve the alerts",
                          text: "Also resolve the alerts.",
                        },
                      ],
                    },
                  ],
            ),
          },
        ],
        ["done", {}],
      ),
    }),
  });
  await page.goto(feed);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await composer(page).fill("Open an incident for the payment API timeouts");
  await composer(page).press("Enter");

  const first = panel(page)
    .getByRole("group", { name: "Suggested replies" })
    .first();
  await expect(first.getByRole("button")).toHaveText(replies);
  await expect(
    first.getByRole("button", { name: "Critical" }).locator(".sev-critical i"),
  ).toHaveCount(1);
  await expect(
    first.getByRole("button", { name: "Low" }).locator(".sev-low i"),
  ).toHaveCount(1);

  await first.getByRole("button", { name: "High" }).click();
  await expect.poll(() => recorded.messages.length).toBe(2);
  expect(recorded.messages[1].body.text).toBe("High");
  const groups = panel(page).getByRole("group", { name: "Suggested replies" });
  await expect(groups).toHaveCount(0);
  for (const label of replies)
    await expect(
      panel(page).getByRole("button", { name: label, exact: true }),
    ).toHaveCount(0);

  release();
  await expect(
    panel(page).getByText("Opened it. 2 of its alerts are still firing."),
  ).toBeVisible();
  await expect(groups).toHaveCount(1);
  for (const label of replies)
    await expect(
      panel(page).getByRole("button", { name: label, exact: true }),
    ).toHaveCount(0);
  const second = groups.first();
  await expect(second.getByRole("button")).toHaveText([
    "Also resolve the alerts",
  ]);
  await expect(second.locator("[class*='sev-'] i")).toHaveCount(0);
  await expect(
    second.getByRole("button", { name: "Show in Feed" }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "Show in Feed" }),
  ).toBeEnabled();
});

/**
 * Requirements: REV-79; assistant 4, 5, 9. A typed message answers too: a
 * reopened chat shows replies only on an answer no user message follows,
 * keeps Show in Feed on the answered one, and writing again removes the rest
 * (the user's request, 2026-12-12).
 */
test("a reopened chat keeps replies only on the unanswered answer", async ({
  page,
}) => {
  const severities = ["Critical", "High"];
  await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Payment API timeouts",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        applied_items: 0,
        pending_proposals: 0,
      },
    ],
    chat: (id) =>
      id === chatId
        ? {
            id,
            title: "Payment API timeouts",
            created_at: "2026-12-12T09:00:00Z",
            updated_at: "2026-12-12T09:00:00Z",
            messages: [
              userMessage(
                "h1",
                "Open an incident for the payment API timeouts",
              ),
              answer("h2", [
                paragraph("What severity should the incident have?"),
                {
                  kind: "actions",
                  items: [
                    ...severities.map((label) => ({
                      kind: "reply",
                      label,
                      text: label,
                    })),
                    {
                      kind: "show_in_feed",
                      label: "Show in Feed",
                      cel: 'service == "payment-api"',
                    },
                  ],
                },
              ]),
              userMessage("h3", "Make it high"),
              answer("h4", [
                paragraph("Opened it as high."),
                {
                  kind: "actions",
                  items: [
                    {
                      kind: "reply",
                      label: "Also resolve the alerts",
                      text: "Also resolve the alerts.",
                    },
                  ],
                },
              ]),
            ],
            proposals: [],
          }
        : undefined,
  });
  await page.goto(feed);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("list", { name: "Your chats" })
    .getByRole("button", { name: /^Payment API timeouts/ })
    .click();
  await expect(panel(page).getByText("Opened it as high.")).toBeVisible();

  const groups = panel(page).getByRole("group", { name: "Suggested replies" });
  await expect(groups).toHaveCount(1);
  await expect(groups.getByRole("button")).toHaveText([
    "Also resolve the alerts",
  ]);
  for (const label of severities)
    await expect(
      panel(page).getByRole("button", { name: label, exact: true }),
    ).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "Show in Feed" }),
  ).toBeEnabled();

  await composer(page).fill("Leave them open");
  await composer(page).press("Enter");
  await expect(panel(page).getByText("Done.")).toBeVisible();
  await expect(groups).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "Show in Feed" }),
  ).toBeEnabled();
});

/**
 * Requirements: REV-79; assistant 8; verification Keep assistant 5. History
 * entries an approved assistant change wrote keep the user as the actor and
 * say "via assistant"; others don't.
 */
test("alert and incident history mark changes via assistant", async ({
  page,
}) => {
  const first = feedAlerts()[0];
  await setup(page, {
    alertHistory: [
      {
        id: "h1",
        kind: "set_assignee",
        actor_id: principal,
        actor_display_name: me,
        recorded_at: "2026-12-07T09:05:00Z",
        evidence: {
          before: { assignee_id: null },
          after: { assignee_id: principal, assignee_display_name: me },
          context: { via: "assistant", proposal_id: "p1" },
        },
      },
      {
        id: "h2",
        kind: "set_acknowledged",
        actor_display_name: "Omer Katz",
        recorded_at: "2026-12-07T08:05:00Z",
        evidence: { after: { acknowledged: true } },
      },
    ],
    incidentActivity: [
      {
        id: "a1",
        kind: "status",
        actor_display_name: me,
        recorded_at: "2026-12-07T09:05:00Z",
        evidence: { status: "investigating", via: "assistant" },
      },
      {
        id: "a2",
        kind: "status",
        actor_display_name: "Omer Katz",
        recorded_at: "2026-12-07T08:05:00Z",
        evidence: { status: "open" },
      },
    ],
  });
  await page.goto(`/tenants/${tenant}/alerts/${first.id}`);
  const assigned = page.locator(".tl-i").filter({ hasText: "Assigned" });
  await expect(assigned.locator(".via")).toHaveText("via assistant");
  await expect(assigned).toContainText(me);
  await expect(page.locator(".tl-i .via")).toHaveCount(1);

  await page.goto(`/tenants/${tenant}/incidents/${incidentId}`);
  const entries = page.locator("#inc-pane-activity .tl-i");
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0).locator(".via")).toHaveText("via assistant");
  await expect(entries.nth(0)).toContainText(me);
  await expect(entries.nth(1).locator(".via")).toHaveCount(0);
});

const ruleId = "00000000-0000-4000-8000-000000000401";
/**
 * keep-api's `rule.edit` proposal: one item whose rows come from `rule_rows`,
 * then, when the edit resets the rule, `row("Warning", "warning", text=…)`
 * with the reason's text from `RESET_WARNINGS`.
 */
function ruleEdit(fields: Row[], unchanged: string[]) {
  return assignProposal(1, {
    title: "Change “Payments DB lag”",
    icon: "rule",
    footnote: null,
    actions: [
      { kind: "open", label: "Open rule", ref: { type: "rule", id: ruleId } },
    ],
    items: [
      {
        index: 0,
        kind: "rule.edit",
        target: { type: "rule", id: ruleId, title: "Payments DB lag" },
        fields,
        unchanged_fields: unchanged,
      },
    ],
  });
}
const ruleEdits: {
  name: string;
  fields: Row[];
  unchanged: string[];
  warning: string | null;
}[] = [
  {
    name: "an edit that changes grouping shows the grouping warning",
    fields: [
      {
        label: "Group by",
        kind: "text",
        old: "Application",
        new: "Application, Host",
      },
      {
        label: "Warning",
        kind: "warning",
        text: "This edit changes grouping: the rule starts new groups and clears what it has collected, and new incidents use the new grouping. Incidents it already created stay as they are. Reset reason: grouping changed.",
      },
    ],
    unchanged: [
      "name",
      "description",
      "DB lag condition",
      "window",
      "severity",
      "turned on",
    ],
    warning:
      "This edit changes grouping: the rule starts new groups and clears what it has collected, and new incidents use the new grouping. Incidents it already created stay as they are. Reset reason: grouping changed.",
  },
  {
    name: "an edit that resets evidence shows the evidence-reset warning",
    fields: [
      {
        label: "DB lag",
        kind: "cel_diff",
        diff: [
          { op: "same", text: "replica_lag_seconds > " },
          { op: "del", text: "120" },
          { op: "ins", text: "60" },
        ],
      },
      {
        label: "Warning",
        kind: "warning",
        text: "This edit resets evidence: the rule clears what it has collected and starts again with alerts that arrive after the change. Incidents it already created stay as they are. Reset reason: logic changed.",
      },
    ],
    unchanged: [
      "name",
      "description",
      "window",
      "grouping",
      "severity",
      "turned on",
    ],
    warning:
      "This edit resets evidence: the rule clears what it has collected and starts again with alerts that arrive after the change. Incidents it already created stay as they are. Reset reason: logic changed.",
  },
  {
    name: "a rename shows no reset warning",
    fields: [
      {
        label: "Name",
        kind: "text",
        old: "Payments DB lag",
        new: "Payments replica lag",
      },
    ],
    unchanged: [
      "description",
      "DB lag condition",
      "window",
      "grouping",
      "severity",
      "turned on",
    ],
    warning: null,
  },
];
for (const edit of ruleEdits) {
  /**
   * Requirements: REV-79; SC 9; assistant 3, 5; verification Keep assistant
   * 17. A correlation-rule change card draws the server's `warning` row as
   * the warning notice under the changed rows, not as a field, when the edit
   * resets the rule's evidence or changes its grouping; other edits have none.
   */
  test(`rule change card: ${edit.name}`, async ({ page }) => {
    const recorded = await propose(
      page,
      {},
      ruleEdit(edit.fields, edit.unchanged),
    );
    const proposal = card(page);
    await expect(
      proposal.getByRole("heading", { name: "Change “Payments DB lag”" }),
    ).toBeVisible();
    await expect(proposal.locator(".cc-same")).toHaveText(
      `Unchanged: ${edit.unchanged.join(", ")}`,
    );
    const warning = proposal.locator(".ai-warn");
    if (edit.warning) {
      await expect(warning).toHaveCount(1);
      await expect(warning).toHaveText(edit.warning);
      await expect(warning.locator("svg")).toBeVisible();
      // The notice follows the change it warns about, and is not a field.
      await expect(
        proposal.locator(".cc-item :is(.dl, .dl-blk) + .ai-warn"),
      ).toHaveCount(1);
      await expect(
        proposal.locator(".dl-f, dt", { hasText: /^Warning$/ }),
      ).toHaveCount(0);
    } else {
      await expect(warning).toHaveCount(0);
      await expect(proposal).not.toContainText("Reset reason");
    }
    if (edit.fields[0].kind === "cel_diff") {
      const diff = proposal.locator(".dl-blk").filter({ hasText: "DB lag" });
      await expect(diff.locator("del")).toContainText("120");
      await expect(diff.locator("ins")).toContainText("60");
    } else {
      await expect(proposal.locator(".dl").first()).toHaveText(
        new RegExp(
          `${edit.fields[0].label}\\s*was ${edit.fields[0].old}\\s*${edit.fields[0].new}`,
        ),
      );
    }
    await expect(
      proposal.getByRole("button", { name: "Approve 1 change" }),
    ).toBeVisible();
    expect(recorded.commands).toHaveLength(0);
  });
}

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 17. The
 * Feed's highlighted cells stay for five minutes after the approval, then go
 * away with the note under the table.
 */
test("the Feed highlight goes away five minutes after the approval", async ({
  page,
}) => {
  await page.clock.install();
  let recorded!: Recorded;
  recorded = await propose(page, {
    command: (operation) => {
      if (operation !== "approve") return undefined;
      assignInFeed(recorded, 4);
      return { json: decided(assignProposal(), "applied") };
    },
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  const cells = page.locator(".cell-chg");
  const note = page.getByText(
    "Highlighted cells were changed by the assistant just now",
  );
  await expect(cells).toHaveCount(8);
  await expect(note).toBeVisible();

  // The page clock also runs in real time, so the first jump leaves a
  // minute's margin for a slow machine before the five minutes are up.
  await page.clock.fastForward("04:00");
  await expect(cells).toHaveCount(8);
  await expect(note).toBeVisible();

  await page.clock.fastForward("01:01");
  await expect(cells).toHaveCount(0);
  await expect(note).toHaveCount(0);
  // The values stay; only the highlight goes.
  const first = page.locator(`[data-alert-id="${feedAlerts()[0].id}"]`);
  await expect(first.locator('[data-field="owner"]')).toContainText(me);
});

/**
 * Requirements: REV-79; assistant 6; verification Keep assistant 17. The next
 * approval replaces the highlight: only the cells it changed are highlighted,
 * and those of the earlier approval are not.
 */
test("the next approval replaces the Feed highlight", async ({ page }) => {
  const alerts = feedAlerts();
  const second = assignProposal(1, {
    id: "00000000-0000-4000-8000-00000000p002",
    message_id: "m4",
    title: "Assign 1 alert to you",
    items: [
      {
        index: 0,
        kind: "alert.assign",
        target: {
          type: "alert",
          id: alerts[4].id,
          title: alerts[4].message,
          severity: "high",
        },
        fields: [
          {
            label: "Status",
            kind: "status",
            old: "firing",
            new: "acknowledged",
          },
          {
            label: "Owner",
            kind: "person",
            old: { id: omer, name: "Omer Katz", is_you: false },
            new: { id: principal, name: me, is_you: true },
          },
        ],
      },
    ],
  });
  let recorded!: Recorded;
  recorded = await propose(page, {
    turn: (body, index) => ({
      stream:
        index === 0
          ? proposalTurn(String(body.text))
          : sse(
              ["turn", { user_message: userMessage("m3", String(body.text)) }],
              [
                "message",
                {
                  message: answer("m4", [
                    paragraph("Omer's refund backlog alert is the last one."),
                  ]),
                },
              ],
              ["proposal", { proposal: second }],
              ["done", {}],
            ),
    }),
    command: (operation, id) => {
      if (operation !== "approve") return undefined;
      if (id === second.id) {
        recorded.alerts = recorded.alerts.map((row) =>
          row.id === alerts[4].id
            ? {
                ...row,
                status: "acknowledged",
                assignee_id: principal,
                assignee_display_name: me,
              }
            : row,
        );
        return { json: decided(second, "applied") };
      }
      assignInFeed(recorded, 4);
      return { json: decided(assignProposal(), "applied") };
    },
  });
  await card(page).getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card(page)).toHaveAttribute("data-proposal-state", "applied");
  await expect(page.locator(".cell-chg")).toHaveCount(8);

  await composer(page).fill("And Omer's refund backlog alert too");
  await composer(page).press("Enter");
  await expect(card(page)).toHaveCount(2);
  await card(page)
    .nth(1)
    .getByRole("button", { name: "Approve 1 change" })
    .click();
  await expect(card(page).nth(1)).toHaveAttribute(
    "data-proposal-state",
    "applied",
  );
  const last = page.locator(`[data-alert-id="${alerts[4].id}"]`);
  await expect(last.locator('[data-field="status"] .cell-chg')).toHaveText(
    "Acknowledged",
  );
  await expect(last.locator('[data-field="owner"] .cell-chg')).toHaveText(
    "Dana Levi (you)",
  );
  await expect(page.locator(".cell-chg")).toHaveCount(2);
  for (const alert of alerts.slice(0, 4))
    await expect(
      page.locator(`[data-alert-id="${alert.id}"] .cell-chg`),
    ).toHaveCount(0);
  await expect(
    page.getByText("Highlighted cells were changed by the assistant just now"),
  ).toBeVisible();
});
