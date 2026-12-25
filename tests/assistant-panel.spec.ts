import { expect, test } from "@playwright/test";
import {
  answer,
  assignProposal,
  chatId,
  composer,
  decided,
  feedAlerts,
  otherTenant,
  panel,
  paragraph,
  proposalTurn,
  setup,
  sse,
  tenant,
  userMessage,
} from "./assistant-fixtures";

const feed = `/tenants/${tenant}/alerts`;
const tile = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Assistant", exact: true });

/**
 * Requirements: REV-79; assistant 2, 11; verification Keep assistant 2. When
 * the status says the assistant is off, the rail has no tile and Ctrl+/ does
 * nothing; Keep works as usual.
 */
test("an assistant that is off shows no tile and ignores Ctrl+/", async ({
  page,
}) => {
  const recorded = await setup(page, {
    status: { enabled: false, provider: null, can_change: false },
  });
  await page.goto(feed);
  await expect(page.getByText(feedAlerts()[0].message as string)).toBeVisible();
  await expect.poll(() => recorded.status.length).toBeGreaterThan(0);
  await expect(tile(page)).toHaveCount(0);
  await page.keyboard.press("Control+/");
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator("#assistant")).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 2. The rail tile and Ctrl+/ toggle the
 * panel from anywhere, the composer included; opening focuses the composer and
 * closing returns focus to the opener. Escape closes; an open menu keeps
 * Ctrl+/ for itself.
 */
test("the tile and Ctrl+/ toggle the panel and move focus", async ({
  page,
}) => {
  await setup(page);
  await page.goto(feed);
  const button = tile(page);
  await expect(button).toHaveAttribute("aria-keyshortcuts", "Control+/");
  await expect(button).toHaveAttribute("aria-pressed", "false");

  await button.click();
  await expect(panel(page)).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(button).toBeFocused();

  const search = page.getByLabel("Search text");
  await search.focus();
  await page.keyboard.press("Control+/");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Control+/");
  await expect(panel(page)).toBeHidden();
  await expect(search).toBeFocused();

  await page
    .getByRole("button", { name: `Actions for ${feedAlerts()[0].message}` })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Control+/");
  await expect(panel(page)).toBeHidden();
});

/**
 * Requirements: REV-79; assistant 2. At 1,180px and wider the panel docks at
 * 392px, the page narrows and the Feed drops its Incident column; below that
 * it floats over the page, which keeps its width and columns.
 */
test("the panel docks on wide screens and floats on narrow ones", async ({
  page,
}) => {
  await setup(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(feed);
  const incident = page.getByRole("columnheader", { name: "Incident" });
  await expect(incident).toBeVisible();
  await tile(page).click();
  await expect(panel(page)).toHaveClass(/asst-docked/);
  const box = await panel(page).boundingBox();
  expect(box?.width).toBe(392);
  expect(box?.x).toBe(1440 - 392);
  await expect(incident).toHaveCount(0);
  const main = await page.locator("#main-content").boundingBox();
  expect((main?.x ?? 0) + (main?.width ?? 0)).toBeLessThanOrEqual(1440 - 392);
  // The bulk bar stays centred on the narrower page: (76 + 1048) / 2.
  await page
    .getByRole("checkbox", { name: `Select ${feedAlerts()[0].message}` })
    .check();
  const bar = await page
    .getByRole("toolbar", { name: "Bulk actions" })
    .boundingBox();
  expect(Math.abs((bar?.x ?? 0) + (bar?.width ?? 0) / 2 - 562)).toBeLessThan(2);
  await page
    .getByRole("checkbox", { name: `Select ${feedAlerts()[0].message}` })
    .uncheck();
  await panel(page)
    .getByRole("button", { name: "Close the assistant" })
    .click();
  await expect(incident).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 768 });
  await tile(page).click();
  await expect(panel(page)).toHaveClass(/asst-overlay/);
  await expect(incident).toBeVisible();
  const wide = await page.locator("#main-content").boundingBox();
  expect((wide?.x ?? 0) + (wide?.width ?? 0)).toBeGreaterThan(1024 - 392);
});

/**
 * Requirements: REV-79; assistant 2. On a phone, where the panel is narrower
 * than 392px, the header keeps every button on screen and clear of the title
 * and the access chip, in each view and with the longest chip.
 */
test("the header's buttons stay on screen on a phone", async ({ page }) => {
  await setup(page, { role: "admin" });
  await page.goto(feed);
  await tile(page).click();
  const header = panel(page).locator(".asst-h");
  const button = (name: string) =>
    header.getByRole("button", { name, exact: true });
  const known = "What I know about you";
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const open of [undefined, "Your chats from the last 30 days", known]) {
      if (open) await button(open).click();
      await expect(button("Close the assistant")).toBeInViewport({ ratio: 1 });
      // The first of the four buttons starts where the title's block ends.
      const start = (await button(known).boundingBox())!.x;
      for (const text of await header.locator("h2, .role-chip").all()) {
        const box = (await text.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(start);
      }
    }
    await button("Back to the chat").click();
  }
});

/**
 * Requirements: REV-79; assistant 2, 5. The header says what the assistant
 * sees, following the Feed's applied view and the screen; each message
 * carries that context, with the Feed's CEL, and never puts it in the URL.
 */
test("the panel names the screen and sends it as context", async ({ page }) => {
  const recorded = await setup(page);
  await page.goto(feed);
  await tile(page).click();
  const sees = panel(page).getByText("Sees your screen:");
  await expect(sees).toContainText("Feed (5 alerts)");
  await page.getByRole("button", { name: "Firing", exact: true }).click();
  await expect(sees).toContainText("Feed · Firing");

  await composer(page).fill("Which of these are new?");
  await composer(page).press("Enter");
  await expect(panel(page).getByText("Done.")).toBeVisible();
  expect(recorded.created).toHaveLength(1);
  expect(recorded.messages[0].path).toBe(
    `/api/tenants/${tenant}/assistant/chats/${chatId}/messages`,
  );
  expect(recorded.messages[0].body).toMatchObject({
    text: "Which of these are new?",
    context: {
      section: "alerts",
      feed: {
        cel: '(true) && (display_status == "firing")',
        q: "",
        include_suppressed: false,
      },
    },
  });
  expect(recorded.messages[0].body.command_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(page.url()).toMatch(new RegExp(`/tenants/${tenant}/alerts$`));

  const first = feedAlerts()[0];
  await page.getByRole("link", { name: `Open ${first.message}` }).click();
  await expect(sees).toContainText(`Alert · ${first.message}`);
  await composer(page).fill("Why is this firing?");
  await composer(page).press("Enter");
  await expect.poll(() => recorded.messages.length).toBe(2);
  expect(recorded.messages[1].body.context).toEqual({
    section: "alerts",
    alert_id: first.id,
  });
});

/**
 * Requirements: REV-79; assistant 1. A viewer is told that changes need edit
 * access, gets only question suggestions and a matching hint.
 */
test("viewers see that changes need edit access", async ({ page }) => {
  await setup(page, { role: "view" });
  await page.goto(feed);
  await tile(page).click();
  await expect(
    panel(page).getByText(
      "You have view access in Payments, so changes need someone with edit access.",
    ),
  ).toBeVisible();
  await expect(
    panel(page).getByText("View access: I can find and explain, not change."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: "What changed in the last hour?" }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /assign them to me/ }),
  ).toHaveCount(0);
  await expect(composer(page)).toHaveAttribute(
    "placeholder",
    "Ask about Payments…",
  );
});

/**
 * Requirements: REV-79, REV-82; assistant 9; verification Keep assistant 15.
 * History lists the user's chats with what happened in each and says that
 * Keep reviews them, and opening one shows its messages and every card in its
 * final state.
 */
test("history lists chats and reopens one with its final cards", async ({
  page,
}) => {
  const partial = decided(assignProposal(), "partial");
  const cancelled = {
    ...assignProposal(1, { id: "p-cancelled", message_id: "m4" }),
    state: "cancelled",
    title: "Assign 1 alert to you",
  };
  await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Critical alerts nobody owns",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        applied_items: 3,
        pending_proposals: 0,
      },
      {
        id: "c2",
        title: "Hold alerts for the deploy",
        created_at: "2026-12-06T09:00:00Z",
        updated_at: "2026-12-06T09:00:00Z",
        applied_items: 0,
        pending_proposals: 1,
      },
      {
        id: "c3",
        title: "What changed overnight",
        created_at: "2026-12-01T09:00:00Z",
        updated_at: "2026-12-01T09:00:00Z",
        applied_items: 0,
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
              userMessage("m1", "Take the critical alerts nobody owns"),
              answer("m2", [paragraph("I found 4 critical alerts.")]),
              userMessage("m3", "And the refund one"),
              answer("m4", [paragraph("Omer owns it already.")]),
            ],
            proposals: [partial, cancelled],
          }
        : undefined,
  });
  await page.goto(feed);
  await tile(page).click();
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await expect(
    panel(page).getByRole("heading", { name: "Your chats" }),
  ).toBeVisible();
  const list = panel(page).getByRole("list", { name: "Your chats" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("listitem").nth(0)).toContainText(
    "3 changes approved",
  );
  await expect(list.getByRole("listitem").nth(1)).toContainText(
    "Waiting for approval",
  );
  await expect(list.getByRole("listitem").nth(2)).toContainText(
    "Questions only",
  );
  await expect(
    panel(page).getByText(
      "No other user can open your chats. Keep reviews them automatically, to list what the assistant should do better and to learn how you work. A chat is hidden 30 days after its last activity.",
    ),
  ).toBeVisible();
  await panel(page)
    .getByRole("textbox", { name: "Search your chats" })
    .fill("deploy");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await panel(page)
    .getByRole("textbox", { name: "Search your chats" })
    .fill("");

  await list
    .getByRole("button", { name: /^Critical alerts nobody owns/ })
    .click();
  await expect(
    panel(page).getByRole("heading", { name: "Assistant" }),
  ).toBeVisible();
  await expect(
    panel(page).getByText("Take the critical alerts nobody owns"),
  ).toBeVisible();
  const cards = panel(page).locator("section.cc");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute("data-proposal-state", "partial");
  await expect(cards.nth(0)).toContainText("3 of 4 applied");
  await expect(cards.nth(0)).toContainText(
    "Not applied: Omer Katz took it 20 seconds before you approved.",
  );
  await expect(cards.nth(1)).toHaveAttribute(
    "data-proposal-state",
    "cancelled",
  );
  await expect(
    panel(page).getByText("Cancelled · nothing changed."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveCount(0);
});

/** The user's chats as the server keeps them: rename and delete change them. */
function ownChats() {
  const rows = [
    { id: chatId, title: "Critical alerts nobody owns", applied: 3, waits: 0 },
    { id: "c2", title: "Hold alerts for the deploy", applied: 0, waits: 1 },
    { id: "c3", title: "What changed overnight", applied: 0, waits: 0 },
  ].map(({ id, title, applied, waits }) => ({
    id,
    title,
    created_at: "2026-12-07T09:00:00Z",
    updated_at: "2026-12-07T09:00:00Z",
    applied_items: applied,
    pending_proposals: waits,
  }));
  return {
    rows,
    apply(operation: string, id: string, title: unknown) {
      const at = rows.findIndex((row) => row.id === id);
      if (operation === "delete") rows.splice(at, 1);
      else rows[at].title = String(title);
    },
  };
}
const listRead = (page: import("@playwright/test").Page) =>
  page.waitForResponse(
    (answer) =>
      answer.request().method() === "GET" &&
      new URL(answer.url()).pathname.endsWith("/assistant/chats"),
  );
const openHistory = (page: import("@playwright/test").Page) =>
  panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();

/**
 * Requirements: REV-84; assistant 2, 5, 9; verification Keep assistant 39. A
 * chat is renamed in its row, with the keyboard alone. A failed save keeps
 * what was typed and repeats the same command; Escape closes the menu or the
 * edit, never the panel.
 */
test("a chat is renamed in its row", async ({ page }) => {
  const own = ownChats();
  let fails = true;
  const recorded = await setup(page, {
    role: "view",
    chats: () => own.rows,
    chatCommand: (operation, id, body) => {
      if (fails) return { status: 500, code: "internal" };
      own.apply(operation, id, body.title);
    },
  });
  await page.goto(feed);
  await tile(page).click();
  await openHistory(page);
  const list = panel(page).getByRole("list", { name: "Your chats" });
  const actions = list.getByRole("button", {
    name: "Actions for Hold alerts for the deploy",
  });
  await actions.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(actions).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab"); // out of the menu, which stays open
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(actions).toBeFocused();

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const name = list.getByRole("textbox", { name: "Chat name" });
  await expect(name).toBeFocused();
  await page.keyboard.type("Not this");
  await page.keyboard.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(actions).toBeFocused();
  expect(recorded.chatCommands).toEqual([]);

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  // The old name is selected, so typing replaces it.
  await page.keyboard.type("   ");
  await expect(list.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.keyboard.type("Deploy  window");
  await page.keyboard.press("Enter");
  await expect(list.getByRole("alert")).toHaveText(
    "The name couldn’t be saved. Try again.",
  );
  await expect(name).toHaveValue("   Deploy  window");
  fails = false;
  await list.getByRole("button", { name: "Save" }).click();
  await expect(
    list.getByRole("button", { name: "Actions for Deploy window" }),
  ).toBeFocused();
  await expect(list.getByRole("listitem")).toHaveText([
    /^Critical alerts nobody owns/,
    /^Deploy window/,
    /^What changed overnight/,
  ]);
  const [first, second] = recorded.chatCommands;
  expect(first).toMatchObject({ operation: "rename", id: "c2" });
  expect(first.body.title).toBe("Deploy window");
  expect(second).toEqual(first);
  await expect(panel(page)).toBeVisible();
});

/**
 * Requirements: REV-84; assistant 2, 5, 9; verification Keep assistant 39. The
 * name comes while the first message is answered, or is read after the turn
 * when the stream didn't tell it; a rename in the list reaches the open chat.
 */
test("the open chat shows its name at the top", async ({ page }) => {
  const own = ownChats();
  const at = "2026-12-07T09:00:00Z";
  let stored = "What is firing?";
  await setup(page, {
    chats: () => own.rows,
    chatCommand: (operation, id, body) => {
      own.apply(operation, id, body.title);
      stored = String(body.title);
      return undefined;
    },
    chat: (id) => ({
      id,
      title: stored,
      created_at: at,
      updated_at: at,
      messages: [],
      proposals: [],
    }),
    turn: (body, index) => ({
      stream: sse(
        ["turn", { user_message: userMessage("m1", String(body.text)) }],
        // Only the first chat hears its name in the stream.
        index === 0
          ? ["chat", { title: "Disk alerts on db-14" }]
          : ["step", { id: "s1", state: "done", label: "Counting alerts" }],
        ["message", { message: answer("m2", [paragraph("Done.")]) }],
        ["done", {}],
      ),
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  const name = panel(page).getByRole("heading", { level: 3 });
  await expect(name).toHaveText("New chat");
  const ask = async (text: string) => {
    await panel(page).getByRole("textbox").fill(text);
    await page.keyboard.press("Enter");
  };
  await ask("why is the disk of db-14 full again?");
  await expect(name).toHaveText("Disk alerts on db-14");

  await panel(page).getByRole("button", { name: "New chat" }).click();
  await expect(name).toHaveText("New chat");
  await ask("What is firing?");
  await expect(name).toHaveText("What is firing?");

  await openHistory(page);
  await expect(name).toHaveCount(0);
  const list = panel(page).getByRole("list", { name: "Your chats" });
  await list
    .getByRole("button", { name: "Actions for Critical alerts nobody owns" })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.keyboard.type("Night shift");
  await page.keyboard.press("Enter");
  await expect(
    list.getByRole("button", { name: "Actions for Night shift" }),
  ).toBeFocused();
  await panel(page).getByRole("button", { name: "Back to the chat" }).click();
  await expect(name).toHaveText("Night shift");
});

/**
 * Requirements: REV-84; assistant 2, 5; verification Keep assistant 39. An
 * edit keeps the focus and its text while another chat's name is still being
 * saved, a name used before is saved again, and a renamed chat that leaves the
 * searched list hands the focus to the search.
 */
test("renaming one chat leaves the others alone", async ({ page }) => {
  const own = ownChats();
  let answer: Promise<unknown> | undefined;
  let fails = false;
  const recorded = await setup(page, {
    chats: () => own.rows,
    chatCommand: async (operation, id, body) => {
      await answer;
      if (fails) return { status: 500, code: "internal" };
      own.apply(operation, id, body.title);
    },
  });
  await page.goto(feed);
  await tile(page).click();
  await openHistory(page);
  const list = panel(page).getByRole("list", { name: "Your chats" });
  const name = list.getByRole("textbox", { name: "Chat name" });
  const rename = async (title: string) => {
    await list.getByRole("button", { name: `Actions for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await expect(name).toHaveValue(title);
    await expect(name).toBeFocused();
  };
  await rename("What changed overnight");
  await rename("Critical alerts nobody owns");

  let release = () => {};
  answer = new Promise<void>((done) => (release = done));
  await page.keyboard.type("Mine");
  await page.keyboard.press("Enter");
  await rename("What changed overnight");
  await page.keyboard.type("Ni");
  release();
  await expect(
    list.getByRole("button", { name: "Actions for Mine" }),
  ).toBeVisible();
  await page.keyboard.type("ght");
  await expect(name).toHaveValue("Night");

  fails = true;
  await page.keyboard.press("Enter");
  await expect(list.getByRole("alert")).toBeVisible();
  fails = false;
  await name.fill("Overnight");
  await page.keyboard.press("Enter");
  await expect(
    list.getByRole("button", { name: "Actions for Overnight" }),
  ).toBeFocused();
  await rename("Overnight");
  await page.keyboard.type("Night");
  await page.keyboard.press("Enter");
  await expect(
    list.getByRole("button", { name: "Actions for Night" }),
  ).toBeFocused();
  const nights = recorded.chatCommands.filter(
    ({ body }) => body.title === "Night",
  );
  expect(nights).toHaveLength(2);
  expect(nights[1].body.command_id).not.toBe(nights[0].body.command_id);

  const search = panel(page).getByRole("textbox", {
    name: "Search your chats",
  });
  await rename("Night");
  await search.click();
  await page.keyboard.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(search).toBeFocused();

  await search.fill("night");
  await rename("Night");
  await page.keyboard.type("Morning");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText("No chats match.")).toBeVisible();
  await expect(search).toBeFocused();

  // A cancelled save that ends late leaves the next edit of its chat alone,
  // and so does a delete of another chat.
  await search.fill("");
  answer = new Promise<void>((done) => (release = done));
  await rename("Morning");
  await page.keyboard.type("Evening");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await rename("Morning");
  await page.keyboard.type("Noon");
  const read = listRead(page);
  release();
  await read;
  await expect(name).toHaveValue("Noon");
  answer = new Promise<void>((done) => (release = done));
  await list.getByRole("button", { name: "Actions for Mine" }).click();
  await page.getByRole("menuitem", { name: "Delete chat" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete chat" })
    .click();
  await name.click();
  release();
  await expect(panel(page).getByText("Chat deleted.")).toBeVisible();
  await expect(name).toBeFocused();
});

/**
 * Requirements: REV-84; assistant 2, 9; verification Keep assistant 40. A
 * message after the delete of an unfinished new chat starts a chat of its own,
 * the question names a change that came, or was approved, while the list was
 * open, and a chat already deleted in another tab leaves the panel too.
 */
test("a delete knows what the list did not show yet", async ({ page }) => {
  const own = ownChats();
  own.rows.splice(1, 2);
  own.rows[0].applied_items = 0;
  let release = () => {};
  const answered = new Promise<void>((done) => (release = done));
  let applied = () => {};
  const approved = new Promise<void>((done) => (applied = done));
  const recorded = await setup(page, {
    chats: () => own.rows,
    chatCommand: (operation, id, body) => {
      if (!own.rows.length) return { status: 404, code: "not_found" };
      own.apply(operation, id, body.title);
    },
    turn: (body) => ({
      stream: proposalTurn(String(body.text)),
      wait: answered,
    }),
    command: () => ({
      json: decided(assignProposal(), "applied"),
      wait: approved,
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  // The chat is created, and its answer is lost.
  const creates = (url: URL) => url.pathname.endsWith("/assistant/chats");
  await page.route(creates, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    recorded.created.push(route.request().postDataJSON());
    await route.abort();
  });
  await composer(page).fill("Take the critical alerts nobody owns");
  await composer(page).press("Enter");
  await expect.poll(() => recorded.created.length).toBe(1);
  await expect(panel(page).getByRole("button", { name: "Stop" })).toHaveCount(
    0,
  );
  await page.unroute(creates);
  await panel(page).getByRole("button", { name: "New chat" }).click();
  await openHistory(page);
  const list = panel(page).getByRole("list", { name: "Your chats" });
  const question = page.getByRole("alertdialog");
  const ask = async () => {
    await list
      .getByRole("button", { name: "Actions for Critical alerts nobody owns" })
      .click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
  };
  const [row] = own.rows;
  await ask();
  await question.getByRole("button", { name: "Delete chat" }).click();
  await expect(panel(page).getByText("Chat deleted.")).toBeVisible();
  await panel(page).getByRole("button", { name: "Back to the chat" }).click();
  await composer(page).fill("Take the critical alerts nobody owns");
  await composer(page).press("Enter");
  await expect.poll(() => recorded.messages.length).toBe(1);
  expect(recorded.created[1].command_id).not.toBe(
    recorded.created[0].command_id,
  );

  own.rows.push(row);
  await openHistory(page);
  await expect(list.getByText("Questions only")).toBeVisible();
  row.pending_proposals = 1;
  release();
  await expect(list.getByText("Waiting for approval")).toBeVisible();
  await ask();
  await expect(question).toHaveAccessibleDescription(
    /The change waiting for your approval goes with them/,
  );
  await question.getByRole("button", { name: "Cancel" }).click();
  await panel(page).getByRole("button", { name: "Back to the chat" }).click();
  await panel(page)
    .getByRole("button", { name: /^Approve/ })
    .click();
  const read = listRead(page);
  await openHistory(page);
  await read;
  row.pending_proposals = 0;
  row.applied_items = 4;
  applied();
  await expect(list.getByText("4 changes approved")).toBeVisible();
  await ask();
  await expect(question).toHaveAccessibleDescription(
    /The changes you approved in it stay/,
  );
  own.rows.pop();
  await question.getByRole("button", { name: "Delete chat" }).click();
  await expect(panel(page).getByText("Chat deleted.")).toBeFocused();
  await expect(list).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Back to the chat" }).click();
  await expect(panel(page).locator(".ai-me")).toHaveCount(0);
});

/**
 * Requirements: REV-84; assistant 2, 9; verification Keep assistant 40. The
 * question says what goes and what stays, Cancel sends nothing, a delete is
 * refused while a change is applied and stops nothing then, and deleting the
 * open chat stops its answer and leaves an empty chat.
 */
test("a chat is deleted after a question", async ({ page }) => {
  const own = ownChats();
  let refusal: { status: number; code: string } | undefined;
  const recorded = await setup(page, {
    chats: () => own.rows,
    chat: (id) => ({
      ...own.rows.find((row) => row.id === id),
      messages: [userMessage("m1", "Take the critical alerts nobody owns")],
      proposals: [],
    }),
    // The answer is still being written until the panel gives it up.
    turn: () => ({ wait: new Promise(() => undefined) }),
    chatCommand: (operation, id, body) => {
      if (refusal) return refusal;
      own.apply(operation, id, body.title);
    },
  });
  await page.goto(feed);
  await tile(page).click();
  await openHistory(page);
  const list = panel(page).getByRole("list", { name: "Your chats" });
  const question = page.getByRole("alertdialog");
  const ask = async (title: string) => {
    await list.getByRole("button", { name: `Actions for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await expect(question).toHaveAccessibleName(`Delete chat “${title}”?`);
  };
  const sure = question.getByRole("button", { name: "Delete chat" });
  const said = panel(page).getByText("Chat deleted.");

  await ask("Hold alerts for the deploy");
  await expect(question).toHaveAccessibleDescription(
    "Its messages are deleted and can’t be restored. The change waiting for your approval goes with them, and nothing is applied. What I know about you stays.",
  );
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toHaveCount(0);
  expect(recorded.chatCommands).toEqual([]);
  await ask("Hold alerts for the deploy");
  await sure.click();
  await expect(said).toBeFocused();
  await expect(list.getByRole("listitem")).toHaveCount(2);

  await list
    .getByRole("button", { name: /^Critical alerts nobody owns/ })
    .click();
  await composer(page).fill("And the refund one");
  await composer(page).press("Enter");
  const stop = panel(page).getByRole("button", { name: "Stop" });
  await expect(stop).toBeVisible();
  await openHistory(page);
  await expect(said).toHaveCount(0);
  refusal = { status: 409, code: "assistant_change_running" };
  await ask("Critical alerts nobody owns");
  await expect(question).toHaveAccessibleDescription(
    "Its messages are deleted and can’t be restored. The changes you approved in it stay, and so does what I know about you.",
  );
  await sure.click();
  await expect(panel(page).getByRole("alert")).toHaveText(
    "A change from this chat is still being applied. Delete the chat when it has finished.",
  );
  await expect(list.getByRole("listitem")).toHaveCount(2);
  const back = panel(page).getByRole("button", { name: "Back to the chat" });
  await back.click();
  await expect(stop).toBeVisible(); // a refused delete stops nothing

  await openHistory(page);
  refusal = undefined;
  await ask("Critical alerts nobody owns");
  await sure.click();
  await expect(said).toBeFocused();
  await expect(list.getByRole("listitem")).toHaveText([
    /^What changed overnight/,
  ]);
  await back.click();
  await expect(stop).toHaveCount(0);
  await expect(panel(page).getByText("What do you need in")).toBeVisible();
  await expect(panel(page).locator(".ai-me")).toHaveCount(0);
});

/**
 * Requirements: REV-81; assistant 5, 6; verification Keep assistant 26, 27.
 * A card's reply action sends a new message; once it is stored the old card
 * keeps its preview without Approve, only the new card can be approved,
 * and Prepare it again brings the old change back, replacing the card that
 * waited (a chat has one card waiting).
 */
test("a new message cancels the waiting card and only the new one can be approved", async ({
  page,
}) => {
  const first = assignProposal(4, {
    actions: [
      { kind: "reply", label: "Change the time", text: "Change the time" },
    ],
  });
  const second = assignProposal(1, {
    id: "00000000-0000-4000-8000-00000000p002",
    message_id: "a1",
    title: "Assign 1 alert to you",
  });
  const again = assignProposal(4, {
    id: "00000000-0000-4000-8000-00000000p003",
    message_id: "a2",
  });
  const recorded = await setup(page, {
    turn: (body, index) => ({
      stream:
        index === 0
          ? proposalTurn(String(body.text), first)
          : sse(
              [
                "turn",
                {
                  user_message: userMessage("u1", String(body.text)),
                  cancelled_proposal_ids: [first.id],
                },
              ],
              ["message", { message: answer("a1", [paragraph("Updated.")]) }],
              ["proposal", { proposal: second }],
              ["done", {}],
            ),
    }),
    command: (operation, id) =>
      operation === "prepare-again" && id === first.id
        ? {
            json: {
              message: answer("a2", [
                paragraph("I prepared this change again."),
              ]),
              proposal: again,
              cancelled_proposal_ids: [second.id],
            },
          }
        : undefined,
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("Take the critical alerts nobody owns");
  await composer(page).press("Enter");
  const cards = panel(page).locator("section.cc");
  await expect(
    panel(page).getByRole("button", { name: "Approve 4 changes" }),
  ).toBeVisible();

  await panel(page).getByRole("button", { name: "Change the time" }).click();
  await expect(cards).toHaveCount(2);
  const old = cards.nth(0);
  await expect(old).toHaveAttribute("data-proposal-state", "cancelled");
  await expect(old).toContainText("Assign 4 alerts to you");
  await expect(old).toContainText(
    "Cancelled because you wrote again · nothing changed.",
  );
  await expect(old).toContainText("Owner"); // the preview rows stay
  await expect(old.getByRole("button")).toHaveText(["Prepare it again"]);
  await expect(cards.nth(1)).toHaveAttribute("data-proposal-state", "pending");
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 1 change"]);
  expect(recorded.messages.map((item) => item.body.text)).toEqual([
    "Take the critical alerts nobody owns",
    "Change the time",
  ]);

  await old.getByRole("button", { name: "Prepare it again" }).click();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(2)).toHaveAttribute("data-proposal-state", "pending");
  // The new card replaced the one that waited: its preview, no Approve.
  const replaced = cards.nth(1);
  await expect(replaced).toHaveAttribute("data-proposal-state", "cancelled");
  await expect(replaced).toContainText(
    "Replaced by a newer change · nothing changed.",
  );
  await expect(replaced).toContainText("Owner");
  await expect(replaced.getByRole("button")).toHaveText(["Prepare it again"]);
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 4 changes"]);
  expect(recorded.commands.map((item) => [item.operation, item.id])).toEqual([
    ["prepare-again", first.id],
  ]);
});

/** An expired card, a turn held until `streamGate` opens whose card replaces
 * the card Prepare it again stores, and a Prepare it again answer held until
 * `answerGate` opens. */
function replacedWhileTurnRuns(
  streamGate: Promise<void>,
  answerGate?: Promise<void>,
) {
  const expired = assignProposal(4, {
    state: "expired",
    decided_at: "2026-12-07T10:00:00Z",
  });
  const again = assignProposal(4, {
    id: "00000000-0000-4000-8000-00000000p003",
    message_id: "a2",
  });
  const second = assignProposal(1, {
    id: "00000000-0000-4000-8000-00000000p002",
    message_id: "a1",
    title: "Assign 1 alert to you",
  });
  return {
    expired,
    options: {
      turn: (body: Record<string, unknown>, index: number) =>
        index === 0
          ? { stream: proposalTurn(String(body.text), expired) }
          : {
              wait: streamGate,
              stream: sse(
                [
                  "turn",
                  { user_message: userMessage("u1", String(body.text)) },
                ],
                ["message", { message: answer("a1", [paragraph("Updated.")]) }],
                [
                  "proposal",
                  { proposal: second, cancelled_proposal_ids: [again.id] },
                ],
                ["done", {}],
              ),
            },
      command: (operation: string, id: string) =>
        operation === "prepare-again" && id === expired.id
          ? {
              wait: answerGate,
              json: {
                message: answer("a2", [
                  paragraph("I prepared this change again."),
                ]),
                proposal: again,
              },
            }
          : undefined,
    },
  };
}
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

/**
 * Requirements: REV-81; assistant 5, 6; verification Keep assistant 27.
 * Prepare it again pressed while a turn runs: the turn's card arrives last
 * and its `proposal` event names the card Prepare it again stored, which then
 * shows as replaced; only the turn's card can be approved.
 */
test("a turn's card replaces the card prepared again while it ran", async ({
  page,
}) => {
  const stream = gate();
  const { options } = replacedWhileTurnRuns(stream.promise);
  await setup(page, options);
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("Take the critical alerts nobody owns");
  await composer(page).press("Enter");
  const cards = panel(page).locator("section.cc");
  await expect(cards).toHaveCount(1);
  await expect(cards.nth(0)).toHaveAttribute("data-proposal-state", "expired");

  await composer(page).fill("Only the refund one");
  await composer(page).press("Enter");
  // An expired card's button sits just below its section.
  await panel(page).getByRole("button", { name: "Prepare it again" }).click();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 4 changes"]);

  stream.open();
  await expect(
    panel(page).getByText("Replaced by a newer change · nothing changed."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 1 change"]);
});

/**
 * Requirements: REV-81; assistant 5, 6; verification Keep assistant 27. The
 * turn's `proposal` event names the replaced card before the Prepare it again
 * answer that stored it arrives: the panel remembers it, so the late answer
 * shows that card cancelled, never waiting.
 */
test("a replaced card stays replaced when its answer arrives after the event", async ({
  page,
}) => {
  const stream = gate();
  const reply = gate();
  const { options } = replacedWhileTurnRuns(stream.promise, reply.promise);
  const recorded = await setup(page, options);
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("Take the critical alerts nobody owns");
  await composer(page).press("Enter");
  const cards = panel(page).locator("section.cc");
  await expect(cards.nth(0)).toHaveAttribute("data-proposal-state", "expired");

  await composer(page).fill("Only the refund one");
  await composer(page).press("Enter");
  // An expired card's button sits just below its section.
  await panel(page).getByRole("button", { name: "Prepare it again" }).click();
  await expect.poll(() => recorded.commands.length).toBe(1);

  stream.open();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 1 change"]);
  reply.open();
  await expect(
    panel(page).getByText("I prepared this change again."),
  ).toBeVisible();
  await expect(cards).toHaveCount(3);
  await expect(
    panel(page).getByText("Replaced by a newer change · nothing changed."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveText(["Approve 1 change"]);
});

/**
 * Requirements: REV-81; assistant 5, 9; verification Keep assistant 26.
 * Reopening a chat shows a card cancelled by a later message, or replaced by
 * a newer change, with its preview, its reason and Prepare it again, and a
 * card cancelled with its button in full with its usual note.
 */
test("a reopened chat shows the card a later message cancelled with its preview", async ({
  page,
}) => {
  const byMessage = {
    ...assignProposal(4),
    state: "cancelled",
    decided_at: "2026-12-07T09:05:00Z",
    cancelled_by: "message",
  };
  const byButton = {
    ...assignProposal(1, { id: "p-button", message_id: "m4" }),
    state: "cancelled",
    title: "Assign 1 alert to you",
  };
  const byNewer = {
    ...assignProposal(2, { id: "p-newer", message_id: "m6" }),
    state: "cancelled",
    decided_at: "2026-12-07T09:09:00Z",
    cancelled_by: "newer_change",
    title: "Assign 2 alerts to you",
  };
  await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Critical alerts nobody owns",
        created_at: "2026-12-07T09:00:00Z",
        updated_at: "2026-12-07T09:00:00Z",
        applied_items: 0,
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
              userMessage("m1", "Take the critical alerts nobody owns"),
              answer("m2", [paragraph("I found 4 critical alerts.")]),
              userMessage("m3", "Only the refund one"),
              answer("m4", [paragraph("Here it is.")]),
              userMessage("m5", "And the two disk alerts"),
              answer("m6", [paragraph("Ready.")]),
            ],
            proposals: [byMessage, byButton, byNewer],
          }
        : undefined,
  });
  await page.goto(feed);
  await tile(page).click();
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("list", { name: "Your chats" })
    .getByRole("button", { name: /^Critical alerts nobody owns/ })
    .click();
  const cards = panel(page).locator("section.cc");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText(
    "Cancelled because you wrote again · nothing changed.",
  );
  await expect(cards.nth(0)).toContainText("Owner");
  await expect(cards.nth(0).getByRole("button")).toHaveText([
    "Prepare it again",
  ]);
  await expect(cards.nth(1)).toContainText("Owner");
  await expect(cards.nth(1).getByRole("button")).toHaveCount(0);
  await expect(cards.nth(2)).toContainText(
    "Replaced by a newer change · nothing changed.",
  );
  await expect(cards.nth(2)).toContainText("Owner");
  await expect(cards.nth(2).getByRole("button")).toHaveText([
    "Prepare it again",
  ]);
  await expect(
    panel(page).getByText("Cancelled · nothing changed."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /^Approve/ }),
  ).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 2, 9. Switching tenant closes the open
 * chat and shows that tenant's chats; requests go to the new tenant.
 */
test("switching tenant clears the open chat", async ({ page }) => {
  const recorded = await setup(page, {
    second: true,
    chats: (id) =>
      id === otherTenant
        ? [
            {
              id: "s1",
              title: "Storage capacity question",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              applied_items: 0,
              pending_proposals: 0,
            },
          ]
        : [],
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("What's firing right now?");
  await composer(page).press("Enter");
  await expect(panel(page).getByText("Done.")).toBeVisible();

  await page.getByLabel("Tenant", { exact: true }).selectOption(otherTenant);
  await expect(page).toHaveURL(new RegExp(`/tenants/${otherTenant}/alerts$`));
  await expect(
    panel(page).getByRole("heading", { name: "Your chats" }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: /^Storage capacity question/ }),
  ).toBeVisible();
  await expect(panel(page).getByText("What's firing right now?")).toHaveCount(
    0,
  );
  expect(recorded.status).toContain(otherTenant);
  await panel(page).getByRole("button", { name: "New chat" }).click();
  await expect(
    panel(page).getByText("What do you need in Storage?"),
  ).toBeVisible();
});

/**
 * Requirements: REV-79; assistant 2, 6. The whole flow works from the
 * keyboard: open, ask, approve, close, with focus visible where it lands.
 */
test("keyboard only: open, ask, approve and close", async ({ page }) => {
  const recorded = await setup(page, {
    turn: (body) => ({ stream: proposalTurn(String(body.text)) }),
    command: (operation, id) =>
      operation === "approve" && id === assignProposal().id
        ? { json: decided(assignProposal(), "applied") }
        : undefined,
  });
  await page.goto(feed);
  await page.getByLabel("Search text").focus();
  await page.keyboard.press("Control+/");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("Take the critical alerts nobody owns");
  await page.keyboard.press("Enter");
  const approve = panel(page).getByRole("button", {
    name: "Approve 4 changes",
  });
  await expect(approve).toBeVisible();

  await composer(page).focus();
  let reached = false;
  for (let step = 0; step < 40 && !reached; step++) {
    await page.keyboard.press("Shift+Tab");
    reached = await approve.evaluate((node) => node === document.activeElement);
  }
  expect(reached).toBe(true);
  const outline = await approve.evaluate(
    (node) => getComputedStyle(node).outlineStyle,
  );
  expect(outline).not.toBe("none");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText("Done · 4 of 4 applied")).toBeVisible();
  expect(recorded.commands.map((item) => item.operation)).toEqual(["approve"]);

  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(page.getByLabel("Search text")).toBeFocused();
});

/**
 * Requirements: REV-79; assistant 4, 10. The composer sends on Enter, keeps
 * Shift+Enter for a new line, counts near the 4,000-character limit and sends
 * nothing more while a turn runs; Stop ends the turn.
 */
test("the composer sends, counts and waits for the running turn", async ({
  page,
}) => {
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  const recorded = await setup(page, {
    turn: (body, index) => ({
      wait: index === 0 ? hold : undefined,
      stream: sse(
        ["turn", { user_message: userMessage(`u${index}`, String(body.text)) }],
        ["message", { message: answer(`a${index}`, [paragraph("Answer.")]) }],
        ["done", {}],
      ),
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  const box = composer(page);
  await box.fill("First line");
  await box.press("Shift+Enter");
  await box.pressSequentially("second line");
  await expect(box).toHaveValue("First line\nsecond line");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(panel(page).getByText("Working…")).toBeVisible();
  await expect(
    panel(page).getByText(
      "Working on your message. You can type the next one.",
    ),
  ).toBeVisible();
  await box.fill("Next question");
  const send = panel(page).getByRole("button", { name: "Send" });
  await expect(send).toBeDisabled();
  await box.press("Enter");
  expect(recorded.messages).toHaveLength(1);
  release();
  await expect(panel(page).getByText("Answer.")).toBeVisible();
  await expect(send).toBeEnabled();
  await box.press("Enter");
  await expect.poll(() => recorded.messages.length).toBe(2);
  expect(recorded.messages[0].body.text).toBe("First line\nsecond line");

  await box.fill("x".repeat(3601));
  await expect(panel(page).getByText("3,601 / 4,000")).toBeVisible();
  await expect(box).toHaveAttribute("maxlength", "4000");
});

/**
 * Requirements: REV-79; assistant 2; verification Keep assistant 28. Up and
 * Down in the composer walk the messages sent in the open chat, newest first,
 * and bring back the draft after the newest. A draft is crossed by the caret
 * before Up recalls; an unedited recalled message moves on at once; a
 * recalled message is sent as a new message. A new chat has nothing to
 * recall.
 */
test("Up and Down recall the messages sent in the chat", async ({ page }) => {
  const first = "Take the critical alerts nobody owns";
  const second = "And the refund one\nassign it to me too";
  const recorded = await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Critical alerts nobody owns",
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
            title: "Critical alerts nobody owns",
            created_at: "2026-12-07T09:00:00Z",
            updated_at: "2026-12-07T09:00:00Z",
            messages: [
              userMessage("m1", first),
              answer("m2", [paragraph("I found 4 critical alerts.")]),
              userMessage("m3", second),
              answer("m4", [paragraph("Omer owns it already.")]),
            ],
            proposals: [],
          }
        : undefined,
    turn: (body, index) => ({
      stream: sse(
        ["turn", { user_message: userMessage(`u${index}`, String(body.text)) }],
        ["message", { message: answer(`a${index}`, [paragraph("Answer.")]) }],
        ["done", {}],
      ),
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  const box = composer(page);
  const caretAt = () =>
    box.evaluate((node: HTMLTextAreaElement) => node.selectionStart);

  // A new chat has nothing to recall.
  await expect(box).toBeFocused();
  await box.press("ArrowUp");
  await expect(box).toHaveValue("");

  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("list", { name: "Your chats" })
    .getByRole("button", { name: /^Critical alerts nobody owns/ })
    .click();
  await expect(panel(page).getByText("Omer owns it already.")).toBeVisible();

  // The caret crosses a typed draft first; then Up recalls, newest first.
  await box.fill("half typed");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("half typed");
  expect(await caretAt()).toBe(0);
  await box.press("Shift+ArrowUp");
  await expect(box).toHaveValue("half typed");
  await box.press("ArrowUp");
  await expect(box).toHaveValue(second);
  expect(await caretAt()).toBe(second.length);
  // An unedited recalled message moves on although it has two lines.
  await box.press("ArrowUp");
  await expect(box).toHaveValue(first);
  await box.press("ArrowUp");
  await expect(box).toHaveValue(first);
  await box.press("ArrowDown");
  await expect(box).toHaveValue(second);
  await box.press("ArrowDown");
  await expect(box).toHaveValue("half typed");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("half typed");

  // In a draft of two lines Up moves to the first line, then to its start.
  await box.fill("line one\nline two");
  await box.press("ArrowUp");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("line one\nline two");
  expect(await caretAt()).toBe(0);
  await box.press("ArrowUp");
  await expect(box).toHaveValue(second);
  await box.press("ArrowDown");
  await expect(box).toHaveValue("line one\nline two");

  // A recalled message is a draft: edited and sent as a new message.
  await box.fill("");
  await box.press("ArrowUp");
  await box.press("ArrowUp");
  await expect(box).toHaveValue(first);
  await box.pressSequentially(" again");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect.poll(() => recorded.messages.length).toBe(1);
  expect(recorded.messages[0].body.text).toBe(`${first} again`);
  await expect(panel(page).getByText("Answer.")).toBeVisible();
  await box.press("ArrowUp");
  await expect(box).toHaveValue(`${first} again`);
  await box.press("ArrowUp");
  await expect(box).toHaveValue(second);

  await panel(page).getByRole("button", { name: "New chat" }).click();
  await box.fill("");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("");
});

/**
 * Requirements: REV-79, REV-80; assistant 2; verification Keep assistant 41.
 * Every message the user sent, and no answer, has a copy button, an unsent
 * one included, shown while its row is hovered or the keyboard is on it. It
 * copies what the user wrote, line breaks included, without the labels in the
 * bubble, and says when the browser refuses.
 */
test("each sent message can be copied as it was written", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const first = "Assign them to me\nand add a note";
  await setup(page, {
    chats: () => [
      {
        id: chatId,
        title: "Assign them to me",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        applied_items: 0,
        pending_proposals: 0,
      },
    ],
    chat: (id) => ({
      id,
      title: "Assign them to me",
      created_at: "2026-12-07T09:00:00Z",
      updated_at: "2026-12-07T09:00:00Z",
      messages: [
        { ...userMessage("m1", first), selected_alerts: 2 },
        answer("m2", [paragraph("Done.")]),
      ],
      proposals: [],
    }),
    turn: () => ({
      status: 429,
      headers: { "Retry-After": "10" },
      json: { error: { code: "assistant_busy", message: "Busy" } },
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  await panel(page)
    .getByRole("button", { name: "Your chats from the last 30 days" })
    .click();
  await panel(page)
    .getByRole("button", { name: /^Assign them to me/ })
    .click();
  await expect(panel(page).getByText("Done.")).toBeVisible();
  const copy = panel(page).getByRole("button", { name: "Copy message" });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await expect(copy).toHaveCount(1);

  // It shows while the pointer is anywhere on the message's row.
  const rows = panel(page).locator(".ai-mine");
  const shown = (index: number, opacity: string) =>
    expect(copy.nth(index)).toHaveCSS("opacity", opacity);
  await composer(page).hover();
  await shown(0, "0");
  await rows.first().hover({ position: { x: 4, y: 4 } });
  await shown(0, "1");
  await composer(page).hover();
  await shown(0, "0");

  // The keyboard reaches it without the pointer.
  await composer(page).press("Shift+Tab");
  await expect(copy).toBeFocused();
  await shown(0, "1");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText("Copied", { exact: true })).toBeAttached();
  // Windows hands line breaks back as CRLF.
  expect((await clipboard()).replaceAll("\r\n", "\n")).toBe(first);
  await expect(copy).toHaveAttribute("title", "Copy message");

  await composer(page).fill("And the rest?");
  await composer(page).press("Enter");
  await expect(panel(page).getByText("Not sent")).toBeVisible();
  await expect(copy).toHaveCount(2);
  await copy.last().click();
  await expect.poll(clipboard).toBe("And the rest?");
  // Only the hovered row shows its button, and a clicked one doesn't stay.
  await shown(0, "0");
  await shown(1, "1");
  await composer(page).hover();
  await shown(1, "0");

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
  });
  await copy.first().click();
  await expect(
    panel(page).getByText("Couldn’t copy. Select the message and copy it."),
  ).toBeVisible();
});

const failedStep = { id: "s1", state: "failed", label: "Asked the model" };

/**
 * Requirements: REV-79 (user decision 2026-12-25); assistant 4, 10; verification
 * Keep assistant 13, 44. A model that can't be reached ends the turn with a
 * readable error; the user's message is kept, and Try again replaces it, with
 * the steps and the error of the attempt that failed.
 */
test("model unavailable shows the error and Try again replaces it", async ({
  page,
}) => {
  const recorded = await setup(page, {
    turn: (body, index) =>
      index === 0
        ? {
            stream: sse(
              ["turn", { user_message: userMessage("u0", String(body.text)) }],
              ["step", failedStep],
              ["message", { message: answer("a0", [], [failedStep]) }],
              [
                "error",
                {
                  code: "assistant_model_unavailable",
                  message: "The model endpoint did not answer.",
                },
              ],
              ["done", {}],
            ),
          }
        : {
            stream: sse(
              [
                "turn",
                {
                  user_message: userMessage("u1", String(body.text)),
                  replaced_message_ids: ["u0", "a0"],
                },
              ],
              ["message", { message: answer("a1", [paragraph("Back now.")]) }],
              ["done", {}],
            ),
          },
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("What changed in the last hour?");
  await composer(page).press("Enter");
  const alert = panel(page).getByRole("alert");
  await expect(alert).toContainText("The assistant isn't reachable right now");
  await expect(alert).toContainText("nothing was changed");
  await expect(panel(page).locator(".ai-me")).toHaveText(
    "What changed in the last hour?",
  );
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(panel(page).getByText("Back now.")).toBeVisible();
  await expect(panel(page).locator(".ai-me")).toHaveText(
    "What changed in the last hour?",
  );
  await expect(panel(page).getByText("Asked the model")).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "Try again" }),
  ).toHaveCount(0);
  expect(recorded.messages).toHaveLength(2);
  expect(recorded.messages[0].body).not.toHaveProperty("replaces_message_id");
  expect(recorded.messages[1].body).toMatchObject({
    text: "What changed in the last hour?",
    replaces_message_id: "u0",
  });
  expect(recorded.messages[1].body.command_id).not.toBe(
    recorded.messages[0].body.command_id,
  );
});

/**
 * Requirements: REV-79 (user decision 2026-12-25); assistant 4; verification
 * Keep assistant 44. A retry that is refused leaves the one message with the
 * newest error, and the next Try again still replaces the first attempt. What
 * the user wrote in between stays above it.
 */
test("Try again keeps one message however often it fails", async ({ page }) => {
  const text = "What changed in the last hour?";
  const busy = {
    status: 429,
    headers: { "Retry-After": "10" },
    json: { error: { code: "assistant_busy", message: "Too many turns." } },
  };
  const recorded = await setup(page, {
    turn: (body, index) =>
      index === 0
        ? {
            stream: sse(
              ["turn", { user_message: userMessage("u0", String(body.text)) }],
              ["error", { code: "assistant_timeout", message: "" }],
              ["done", {}],
            ),
          }
        : index < 3
          ? busy
          : {
              stream: sse(
                [
                  "turn",
                  {
                    user_message: userMessage("u1", String(body.text)),
                    replaced_message_ids: ["u0"],
                  },
                ],
                ["message", { message: answer("a1", [paragraph("Back.")]) }],
                ["done", {}],
              ),
            },
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill(text);
  await composer(page).press("Enter");
  const mine = panel(page).locator(".ai-me");
  const again = panel(page).getByRole("button", { name: "Try again" });
  await expect(panel(page).getByText("That took too long")).toBeVisible();

  await again.click();
  await expect(panel(page).getByText("The assistant is busy")).toBeVisible();
  await expect(panel(page).getByText("That took too long")).toHaveCount(0);
  await expect(mine).toHaveText([text]);

  await composer(page).fill("And who is on call?");
  await composer(page).press("Enter");
  await expect(mine).toHaveText([text, "And who is on call?Not sent"]);

  await again.first().click();
  await expect(panel(page).getByText("Back.")).toBeVisible();
  await expect(mine).toHaveText(["And who is on call?Not sent", text]);
  expect(
    recorded.messages.map((item) => item.body.replaces_message_id),
  ).toEqual([undefined, "u0", undefined, "u0"]);
});

/**
 * Requirements: REV-79; assistant 10; verification Keep assistant 13. A busy
 * assistant (429 with Retry-After) leaves the message unsent with the wait
 * named; the other refusals read as plain sentences too.
 */
test("a busy assistant says when to try again", async ({ page }) => {
  await setup(page, {
    turn: (_body, index) =>
      index === 0
        ? {
            status: 429,
            headers: { "Retry-After": "10" },
            json: {
              error: { code: "assistant_busy", message: "Too many turns." },
            },
          }
        : {
            status: 503,
            json: {
              error: {
                code: "assistant_not_configured",
                message: "The assistant is not configured.",
              },
            },
          },
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("What's firing right now?");
  await composer(page).press("Enter");
  const notice = panel(page).getByRole("status").filter({
    hasText: "The assistant is busy",
  });
  await expect(notice).toContainText("Try again in 10 seconds.");
  await expect(panel(page).getByText("Not sent")).toBeVisible();
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(
    panel(page).getByText("The assistant is turned off"),
  ).toBeVisible();
  await expect(panel(page).getByText("The assistant is busy")).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "Try again" }),
  ).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 4, 5. A stream that breaks after the
 * server stored the message reads as cut off, and the panel rereads the chat
 * to show the stored reply and its change card.
 */
test("a stream that breaks after the turn started rereads the chat", async ({
  page,
}) => {
  // The first turn's connection fails after its stored events arrived.
  await page.addInitScript(() => {
    const original = window.fetch;
    let broken = false;
    window.fetch = async (input, options) => {
      if (broken || typeof input !== "string" || !input.endsWith("/messages"))
        return original(input, options);
      broken = true;
      const response = await original(input, options);
      const bytes = new Uint8Array(await response.arrayBuffer());
      let sent = false;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (sent) controller.error(new TypeError("network error"));
            else {
              sent = true;
              controller.enqueue(bytes);
            }
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
  });
  const text = "Take the critical alerts nobody owns and assign them to me";
  await setup(page, {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: userMessage("m1", String(body.text)) }],
        ["step", { id: "s1", state: "running", label: "Read your view: Feed" }],
      ),
    }),
    chat: (id) =>
      id === chatId
        ? {
            id,
            title: "Critical alerts nobody owns",
            created_at: "2026-12-07T09:00:00Z",
            updated_at: "2026-12-07T09:00:00Z",
            messages: [
              userMessage("m1", text),
              answer("m2", [
                paragraph("I found 4 critical alerts nobody owns."),
              ]),
            ],
            proposals: [assignProposal()],
          }
        : undefined,
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText(
    "The reply was cut off",
  );
  await expect(
    panel(page).getByText("I found 4 critical alerts nobody owns."),
  ).toBeVisible();
  await expect(panel(page).locator("section.cc")).toHaveAttribute(
    "data-proposal-state",
    "pending",
  );
  await expect(panel(page).getByText("Not sent")).toHaveCount(0);
});

/**
 * Requirements: REV-79; assistant 4, 5; shared system contracts 7. A message
 * whose request failed before the turn started may have been stored, so it
 * isn't called not sent, and Try again sends the same command id and context
 * so that the server replays a stored turn instead of running a second one.
 */
test("a message that got no answer is retried with its command id", async ({
  page,
}) => {
  await setup(page, {
    turn: (body) => ({
      stream: sse(
        ["turn", { user_message: userMessage("u1", String(body.text)) }],
        ["message", { message: answer("a1", [paragraph("Back now.")]) }],
        ["done", {}],
      ),
    }),
  });
  const sent: unknown[] = [];
  await page.route("**/assistant/chats/*/messages", (route) => {
    sent.push(route.request().postDataJSON());
    return sent.length === 1 ? route.abort("failed") : route.fallback();
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill("What's firing right now?");
  await composer(page).press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText(
    "Keep can't be reached",
  );
  await expect(panel(page).locator(".ai-me")).toHaveText(
    "What's firing right now?",
  );
  await expect(panel(page).getByText("Not sent")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(panel(page).getByText("Back now.")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

/**
 * Requirements: REV-79; assistant 2. A status that can't be read leaves the
 * assistant off without disturbing the page.
 */
test("an unreadable status keeps the assistant off", async ({ page }) => {
  await setup(page, { status: "error" });
  await page.goto(feed);
  await expect(page.getByText(feedAlerts()[0].message as string)).toBeVisible();
  await expect(tile(page)).toHaveCount(0);
  // Next's route announcer is an empty alert; no error notice is shown.
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(
    0,
  );
});

const knownItem = (id: string, more: Record<string, unknown>) => ({
  id,
  area: "words",
  source: "learned",
  chats: 6,
  last_used_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...more,
});
const services = knownItem("k-services", {
  name: "“my services”",
  text: ": checkout-api, payments-db, cart-worker, billing-api and 14 more",
  full: ": checkout-api, payments-db, cart-worker, billing-api, gateway and the rest",
});
const prod = knownItem("k-prod", {
  name: "“prod”",
  text: ": payments-eu",
  source: "told",
});
const period = knownItem("k-period", {
  area: "usual",
  name: "The last 24 hours",
  text: " when you give no time",
  last_used_at: new Date(Date.now() - 21 * 86400000).toISOString(),
});
// As long as a note may be, with a part that has no place to break.
const longNote = `“${"I hand over to the day team at 7. ".repeat(4)}${"x".repeat(64)}”`;
const notes = [
  knownItem("k-lassie", {
    area: "notes",
    name: "“call me lassie from now on”",
    text: "",
    source: "told",
  }),
  knownItem("k-long", {
    area: "notes",
    name: longNote,
    text: "",
    source: "told",
  }),
];
const knownButton = (page: import("@playwright/test").Page) =>
  panel(page).getByRole("button", { name: "What I know about you" });

/**
 * Requirements: REV-82; REV-83; assistant 5, 13. The person button lists what
 * the assistant knows, by kind and with where it came from; one item is
 * forgotten at once, and Clear everything asks first. A long note stays inside
 * a phone's width. Escape in that question keeps the panel. Another tenant has
 * its own list.
 */
test("what the assistant knows can be read, forgotten and cleared", async ({
  page,
}) => {
  let fails = true;
  const recorded = await setup(page, {
    second: true,
    memory: (id) =>
      fails
        ? "error"
        : id === otherTenant
          ? []
          : [services, prod, period, ...notes],
  });
  await page.goto(feed);
  await tile(page).click();
  await knownButton(page).click();
  await expect(
    panel(page).getByText(
      "What I know about you couldn’t be loaded. Chats still work without it.",
    ),
  ).toBeVisible();
  fails = false;
  await panel(page).getByRole("button", { name: "Try again" }).click();
  const words = panel(page).getByRole("list", { name: "What your words mean" });
  await expect(words.getByRole("listitem")).toHaveText([
    "“my services”: checkout-api, payments-db, cart-worker, billing-api and 14 moreFrom 6 chats, last used today",
    "“prod”: payments-euYou told me, today",
  ]);
  await expect(
    panel(page)
      .getByRole("list", { name: "What you usually look at" })
      .getByRole("listitem"),
  ).toHaveText(
    "The last 24 hours when you give no timeFrom 6 chats, last used 3 weeks ago",
  );

  await panel(page).getByRole("button", { name: "Forget “prod”" }).click();
  await expect(
    panel(page).getByText("Forgotten. I won’t learn that one again."),
  ).toBeFocused();
  await expect(words.getByRole("listitem")).toHaveCount(1);

  const told = panel(page).getByRole("list", {
    name: "Other things you asked me to remember",
  });
  await expect(told.getByRole("listitem")).toHaveText([
    "“call me lassie from now on”You told me, today",
    `${longNote}You told me, today`,
  ]);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await told.evaluate((list) => list.scrollWidth - list.clientWidth),
  ).toBe(0);
  await expect(
    told.getByRole("button", { name: `Forget ${longNote}` }),
  ).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(size);
  await told
    .getByRole("button", { name: "Forget “call me lassie from now on”" })
    .click();
  await expect(
    panel(page).getByText("Forgotten.", { exact: true }),
  ).toBeFocused();
  await expect(told.getByRole("listitem")).toHaveCount(1);
  expect(recorded.memory.map((item) => item.path)).toEqual([
    "/memory/k-prod/forget",
    "/memory/k-lassie/forget",
  ]);

  const clear = panel(page).getByRole("button", { name: "Clear everything" });
  await clear.click();
  const question = page.getByRole("alertdialog", {
    name: "Clear everything I know about you?",
  });
  await expect(question).toContainText("can’t be undone");
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(clear).toBeFocused();
  await clear.click();
  await question.getByRole("button", { name: "Clear everything" }).click();
  await expect(panel(page).getByText("Nothing learned yet")).toBeVisible();
  await expect(clear).toHaveCount(0);
  expect(recorded.memory.at(-1)?.path).toBe("/memory/clear");

  await page.getByLabel("Tenant", { exact: true }).selectOption(otherTenant);
  await expect(page).toHaveURL(new RegExp(`/tenants/${otherTenant}/alerts$`));
  await knownButton(page).click();
  await expect(panel(page).getByText("Nothing learned yet")).toBeVisible();
});

/**
 * Requirements: REV-82; assistant 4, 5, 13. A known word shows what was used
 * as a link to the list. A change the user asked for leaves a receipt whose
 * Undo takes it back, or says why it can't.
 */
test("the chat shows what was used and Undo takes a remembered word back", async ({
  page,
}) => {
  const step = {
    id: "s1",
    state: "done",
    label: "Used what I know",
    detail: "“my services” means 5 objects",
    detail_kind: "memory",
  };
  const receipt = (id: string, action: string, name: string, text: string) => ({
    kind: "memory",
    id,
    action,
    state: "saved",
    name,
    text,
  });
  const blocks = [
    receipt("r1", "remembered", "“prod”", " means payments-eu"),
    receipt("r2", "changed", "“tonight”", " means 20:00 to 06:00"),
  ];
  const text = "Remember that prod means payments-eu";
  const recorded = await setup(page, {
    memory: () => [services],
    memoryCommand: (_, body) =>
      body.change_id === "r2" ? "changed" : undefined,
    turn: () => ({
      stream: sse(
        ["turn", { user_message: userMessage("m1", text) }],
        ["step", step],
        ["message", { message: answer("m2", blocks, [step]) }],
        ["done", {}],
      ),
    }),
    chat: (id) => ({
      id,
      title: text,
      created_at: "2026-12-07T09:00:00Z",
      updated_at: "2026-12-07T09:00:00Z",
      messages: [userMessage("m1", text), answer("m2", blocks, [step])],
      proposals: [],
    }),
  });
  await page.goto(feed);
  await tile(page).click();
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(panel(page).getByText("“prod” means payments-eu")).toBeVisible();

  await panel(page)
    .getByRole("button", { name: "“my services” means 5 objects" })
    .click();
  await expect(
    panel(page).getByRole("heading", { name: "What I know about you" }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: "Back to the chat" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(composer(page)).toBeFocused();

  await panel(page)
    .getByRole("button", { name: "Undo: Changed “tonight”" })
    .click();
  await expect(
    panel(page).getByText("This changed later, so it can't be undone."),
  ).toBeVisible();
  await panel(page)
    .getByRole("button", { name: "Undo: Remembered “prod”" })
    .click();
  await expect(
    panel(page).getByText("Undone. I no longer remember “prod”."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: "Undo: Remembered “prod”" }),
  ).toHaveCount(0);
  expect(recorded.memory.map((item) => item.path)).toEqual([
    "/memory/undo",
    "/memory/undo",
  ]);
  expect(recorded.memory[1].body).toEqual({
    command_id: expect.any(String),
    message_id: "m2",
    change_id: "r1",
  });
});

/**
 * Requirements: REV-82; assistant 13. Clear everything blanks what the open chat
 * shows of it, whatever the user opens next, also when a turn was running.
 */
for (const running of [false, true])
  test(`Clear everything reaches the open chat${running ? " after a running turn" : ""}`, async ({
    page,
  }) => {
    const text = "Remember that prod means payments-eu";
    let state = "saved";
    const receipt = () =>
      state === "saved"
        ? {
            kind: "memory",
            id: "r1",
            action: "remembered",
            state,
            name: "“prod”",
            text: " means payments-eu",
          }
        : { kind: "memory", id: "r1", action: "remembered", state };
    const messages = () => [
      userMessage("m1", text),
      answer("m2", [receipt()]),
      ...(running ? [userMessage("m3", "And now?"), answer("m4", [])] : []),
    ];
    await setup(page, {
      memory: () => (state === "saved" ? [prod] : []),
      turn: (_, index) => ({
        stream: index
          ? sse(
              ["turn", { user_message: userMessage("m3", "And now?") }],
              ["message", { message: answer("m4", []) }],
              ["done", {}],
            )
          : sse(
              ["turn", { user_message: userMessage("m1", text) }],
              ["message", { message: answer("m2", [receipt()]) }],
              ["done", {}],
            ),
      }),
      chat: (id) => ({
        id,
        title: text,
        created_at: "2026-12-07T09:00:00Z",
        updated_at: "2026-12-07T09:00:00Z",
        messages: messages(),
        proposals: [],
      }),
    });
    await page.route("**/memory/clear", (route) => {
      state = "cleared";
      return route.fallback();
    });
    await page.goto(feed);
    await tile(page).click();
    await composer(page).fill(text);
    await composer(page).press("Enter");
    const shown = panel(page).getByText("“prod” means payments-eu");
    await expect(shown).toBeVisible();
    let finish = () => {};
    if (running) {
      const answered = new Promise<void>((resolve) => (finish = resolve));
      await page.route("**/messages", async (route) => {
        await answered;
        return route.fallback();
      });
      await composer(page).fill("And now?");
      await composer(page).press("Enter");
    }
    await knownButton(page).click();
    await panel(page).getByRole("button", { name: "Clear everything" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Clear everything" })
      .click();
    await expect(panel(page).getByText("Nothing learned yet")).toBeVisible();
    await panel(page)
      .getByRole("button", { name: "Your chats from the last 30 days" })
      .click();
    await panel(page).getByRole("button", { name: "Back to the chat" }).click();
    finish();
    await expect(
      panel(page).getByText("Remembered, then cleared with everything else."),
    ).toBeVisible();
    await expect(shown).toHaveCount(0);
  });
