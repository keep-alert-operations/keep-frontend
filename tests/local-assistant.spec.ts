/**
 * Opt-in Keep assistant journey against a real local stack (REV-79): Keep's
 * own sign-in page, the real Product API with a model endpoint (the local fake
 * model, `keep-delivery/scripts/local_assistant_model.py`, in either provider
 * mode), PostgreSQL and search. No request mocks or injected session.
 *
 * Requirements: REV-79; assistant 2, 3, 5, 6 and 8; plan A19 (assign 4 firing
 * alerts to me, approve, the Feed shows them Acknowledged with highlighted
 * cells, and the alert history shows "via assistant").
 *
 * The stack must hold at least four firing alerts without an owner in the
 * Global tenant, and the assistant must be on (`KEEP_ASSISTANT_*`).
 * `KEEP_LOCAL_ASSISTANT_ORIGIN` is the UI's origin (default the local stack's
 * https://localhost:3443) and `KEEP_LOCAL_DELIVERY_DIR` the keep-delivery
 * checkout whose `.local/identity/credentials.json` holds the local users.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repository =
  process.env.KEEP_LOCAL_DELIVERY_DIR ??
  resolve(__dirname, "../../keep-delivery");
const username = process.env.KEEP_LOCAL_ASSISTANT_USER ?? "local-editor";

type Credentials = { users: Record<string, { password: string }> };
type Proposal = {
  id: string;
  state: string;
  title: string;
  items: {
    target: { id: string };
    fields: { label: string; kind: string }[];
  }[];
};

test.skip(
  process.env.KEEP_LOCAL_ASSISTANT_TEST !== "1",
  "Requires a local stack with the assistant on",
);

async function signIn(page: Page) {
  const credentials: Credentials = JSON.parse(
    readFileSync(
      resolve(repository, ".local/identity/credentials.json"),
      "utf8",
    ),
  );
  await page.goto("/sign-in");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page
    .getByLabel("Password", { exact: true })
    .fill(credentials.users[username].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
  const session = await page.request.get("/auth/session");
  expect(session.status()).toBe(200);
  const data = (await session.json()).data;
  return {
    me: String(data.principal?.id ?? data.id ?? ""),
    tenant: data.tenants.find(
      (item: { kind: string }) => item.kind === "global",
    ).id as string,
  };
}

async function latestProposal(page: Page, tenant: string): Promise<Proposal> {
  const base = `/api/tenants/${tenant}/assistant`;
  const chats = (await (await page.request.get(`${base}/chats`)).json()).data;
  const chat = (
    await (await page.request.get(`${base}/chats/${chats[0].id}`)).json()
  ).data;
  return chat.proposals[chat.proposals.length - 1];
}

test("assign four firing alerts to me through the assistant and approve", async ({
  page,
}) => {
  const { tenant } = await signIn(page);
  await page.goto(`/tenants/${tenant}/alerts`);
  const status = await page.request.get(
    `/api/tenants/${tenant}/assistant/status`,
  );
  expect((await status.json()).data).toMatchObject({
    enabled: true,
    can_change: true,
  });

  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const panel = page.locator("#assistant");
  const composer = panel.getByRole("textbox", {
    name: "Message the assistant",
  });
  await expect(composer).toBeFocused();
  await composer.fill("Assign 4 firing alerts to me");
  await composer.press("Enter");

  const card = panel.locator("section.cc").last();
  await expect(
    card.getByRole("heading", { name: "Assign 4 alerts to you" }),
  ).toBeVisible({ timeout: 60000 });
  await expect(
    panel.getByText(
      "I prepared the change below. Nothing changes until you approve it.",
    ),
  ).toBeVisible();

  // Nothing changed before approval (A5): the stored preview and the alerts.
  const proposal = await latestProposal(page, tenant);
  expect(proposal.state).toBe("pending");
  expect(proposal.items).toHaveLength(4);
  const ids = proposal.items.map((item) => item.target.id);
  for (const item of proposal.items)
    expect(item.fields.map((field) => field.label)).toEqual([
      "Status",
      "Owner",
    ]);
  for (const id of ids) {
    const alert = (
      await (
        await page.request.get(`/api/tenants/${tenant}/alerts/${id}`)
      ).json()
    ).data;
    expect(alert.assignee_id ?? null).toBeNull();
  }

  await card.getByRole("button", { name: "Approve 4 changes" }).click();
  await expect(card).toHaveAttribute("data-proposal-state", "applied", {
    timeout: 60000,
  });
  await expect(card.getByRole("img", { name: "Applied" })).toHaveCount(4);
  await expect(panel.getByText("Done · 4 of 4 applied")).toBeVisible();

  // The Feed shows them Acknowledged, with the changed cells highlighted (A18).
  for (const id of ids) {
    const row = page.locator(`[data-alert-id="${id}"]`);
    await expect(row.locator('[data-field="status"] .cell-chg')).toHaveText(
      "Acknowledged",
      { timeout: 30000 },
    );
    await expect(row.locator('[data-field="owner"] .cell-chg')).toContainText(
      "(you)",
    );
  }
  await expect(
    page.getByText("Highlighted cells were changed by the assistant just now"),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("feed-after-approval.png"),
    fullPage: false,
  });

  // The alert history names the user and marks the entry "via assistant" (A6).
  await page.goto(`/tenants/${tenant}/alerts/${ids[0]}`);
  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByText("via assistant").first()).toBeVisible();
  const history = (
    await (
      await page.request.get(`/api/tenants/${tenant}/alerts/${ids[0]}/history`)
    ).json()
  ).data as {
    evidence?: { context?: { via?: string; proposal_id?: string } };
  }[];
  expect(
    history.some(
      (entry) =>
        entry.evidence?.context?.via === "assistant" &&
        entry.evidence.context.proposal_id === proposal.id,
    ),
  ).toBe(true);
});
