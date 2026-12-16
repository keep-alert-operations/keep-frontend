/**
 * Mocked keep-api for the assistant browser tests (REV-79). Every route is
 * answered here, the turn stream included, so the tests need no backend.
 */
import type { Page } from "@playwright/test";

export const tenant = "00000000-0000-4000-8000-000000000001";
export const otherTenant = "00000000-0000-4000-8000-000000000002";
export const principal = "00000000-0000-4000-8000-0000000000aa";
export const omer = "00000000-0000-4000-8000-0000000000bb";
export const me = "Dana Levi";
export const chatId = "00000000-0000-4000-8000-00000000c001";
export const incidentId = "00000000-0000-4000-8000-000000000201";
const at = "2026-12-07T09:00:00Z";

export type Row = Record<string, unknown>;

/** Four critical alerts nobody owns, and one Omer already took. */
export function feedAlerts(): Row[] {
  const base = {
    revision: "4",
    severity: "critical",
    status: "firing",
    application: "payments",
    assignee_id: null,
    assignee_display_name: null,
    active_incident_id: null,
    timestamp: at,
    last_received_at: at,
  };
  return [
    "Card authorisation latency above 2s",
    "Settlement batch failed for EU acquirer",
    "Payment DB replica lag over 120s",
    "Fraud scoring service 5xx above 8%",
  ]
    .map((message, index): Row => ({
      ...base,
      id: `00000000-0000-4000-8000-00000000010${index + 1}`,
      message,
      ...(index === 1
        ? {
            active_incident_id: incidentId,
            active_incident_title: "Settlement degraded",
          }
        : {}),
    }))
    .concat({
      ...base,
      id: "00000000-0000-4000-8000-000000000105",
      message: "Refund queue backlog over 5,000",
      severity: "high",
      assignee_id: omer,
      assignee_display_name: "Omer Katz",
    });
}

export const sse = (...events: [string, unknown][]) =>
  ": ping\n\n" +
  events
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");

export const userMessage = (id: string, text: string) => ({
  id,
  role: "user",
  created_at: at,
  text,
  context_label: "Feed",
});
export const answer = (
  id: string,
  blocks: unknown[],
  steps: unknown[] = [],
) => ({
  id,
  role: "assistant",
  created_at: at,
  steps,
  blocks,
});
export const paragraph = (text: string) => ({
  kind: "paragraph",
  segments: [{ text }],
});

const you = { id: principal, name: me, is_you: true };

/** The approved mock's proposal: take four critical alerts. */
export function assignProposal(
  count = 4,
  overrides: Row = {},
): Record<string, unknown> {
  const alerts = feedAlerts();
  const items = Array.from({ length: count }, (_, index) => {
    const alert = alerts[index % 4];
    return {
      index,
      kind: "alert.assign",
      target: {
        type: "alert",
        id: count > 4 ? `${alert.id}-${index}` : alert.id,
        title: count > 4 ? `${alert.message} #${index + 1}` : alert.message,
        severity: "critical",
      },
      fields: [
        { label: "Status", kind: "status", old: "firing", new: "acknowledged" },
        { label: "Owner", kind: "person", old: null, new: you },
      ],
    };
  });
  return {
    id: "00000000-0000-4000-8000-00000000p001",
    chat_id: chatId,
    message_id: "m2",
    state: "pending",
    title: `Assign ${count} alerts to you`,
    icon: "assign",
    created_at: at,
    expires_at: "2026-12-07T10:00:00Z",
    decided_at: null,
    items,
    footnote: `Runs as you, with Edit access in Payments. Each alert's history will say “via assistant”.`,
    actions: null,
    can_undo: false,
    ...overrides,
  };
}

/** The same proposal after approval: every item applied, or the last one lost. */
export function decided(
  proposal: Record<string, unknown>,
  state: "applied" | "partial" | "not_applied",
) {
  const items = proposal.items as Row[];
  return {
    ...proposal,
    state,
    decided_at: new Date().toISOString(),
    can_undo: state !== "not_applied",
    items: items.map((item, index) => ({
      ...item,
      result:
        state === "not_applied" ||
        (state === "partial" && index === items.length - 1)
          ? {
              outcome: "not_applied",
              code: "revision_conflict",
              reason: "Omer Katz took it 20 seconds before you approved.",
              now: [
                { label: "Status", kind: "status", new: "acknowledged" },
                {
                  label: "Owner",
                  kind: "person",
                  new: { id: omer, name: "Omer Katz", is_you: false },
                },
              ],
            }
          : { outcome: "applied" },
    })),
  };
}

/** A whole turn: stored message, two steps, the answer and its proposal. */
export function proposalTurn(text: string, proposal = assignProposal()) {
  return sse(
    ["turn", { user_message: userMessage("m1", text) }],
    ["step", { id: "s1", state: "running", label: "Read your view: Feed" }],
    ["step", { id: "s1", state: "done", label: "Read your view: Feed" }],
    [
      "step",
      {
        id: "s2",
        state: "done",
        label: "Searched alerts",
        detail: 'severity == "critical" && assignee_id == null',
        detail_kind: "cel",
      },
    ],
    [
      "message",
      {
        message: answer(
          "m2",
          [paragraph("I found 4 critical alerts nobody owns.")],
          [
            { id: "s1", state: "done", label: "Read your view: Feed" },
            {
              id: "s2",
              state: "done",
              label: "Searched alerts",
              detail: 'severity == "critical" && assignee_id == null',
              detail_kind: "cel",
            },
          ],
        ),
      },
    ],
    ["proposal", { proposal }],
    ["done", {}],
  );
}

export interface TurnAnswer {
  stream?: string;
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  /** Holds the answer until the promise settles. */
  wait?: Promise<unknown>;
}
export interface CommandAnswer {
  status?: number;
  json: unknown;
  meta?: Row;
  /** Holds the answer until the promise settles. */
  wait?: Promise<unknown>;
}
export interface Options {
  role?: string;
  status?: Record<string, unknown> | "error";
  /** A second tenant to switch to. */
  second?: boolean;
  alerts?: Row[];
  chats?: (tenantId: string) => Row[];
  chat?: (id: string) => Row | undefined;
  /** Answers rename and delete (REV-84); undefined lets them succeed. */
  chatCommand?: (
    operation: string,
    id: string,
    body: Row,
  ) =>
    | { status: number; code: string }
    | undefined
    | Promise<{ status: number; code: string } | undefined>;
  turn?: (body: Row, index: number) => TurnAnswer;
  command?: (
    operation: string,
    proposalId: string,
    body: Row,
  ) => CommandAnswer | undefined;
  alertHistory?: Row[];
  incidentActivity?: Row[];
  /** What the assistant knows about the user, by tenant (REV-82). */
  memory?: (tenantId: string) => Row[] | "error";
  /** Answers forget, clear and undo; refused with 409 when it says so. */
  memoryCommand?: (operation: string, body: Row) => "changed" | undefined;
}
export interface Recorded {
  messages: { path: string; body: Row }[];
  commands: { operation: string; id: string; body: Row }[];
  memory: { path: string; body: Row }[];
  chatCommands: { operation: string; id: string; body: Row }[];
  created: Row[];
  status: string[];
  alertQueries: URLSearchParams[];
  /** The Feed's rows, which tests may change after an approval. */
  alerts: Row[];
}

const ok = (data: unknown) => ({ json: { data, meta: {} } });

export async function setup(page: Page, options: Options = {}) {
  const role = options.role ?? "edit";
  const recorded: Recorded = {
    messages: [],
    commands: [],
    memory: [],
    chatCommands: [],
    created: [],
    status: [],
    alertQueries: [],
    alerts: options.alerts ?? feedAlerts(),
  };
  const tenants = [
    { id: tenant, name: "Payments", kind: "global", role, revision: "1" },
    ...(options.second
      ? [
          {
            id: otherTenant,
            name: "Storage",
            kind: "global",
            role,
            revision: "1",
          },
        ]
      : []),
  ];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        data: {
          principal: { id: principal, display_name: me },
          csrf_token: "test-csrf",
          tenants,
        },
      },
    }),
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const scoped = path.match(/^\/api\/tenants\/([^/]+)\/assistant(\/.*)$/);
    if (scoped) {
      const [, tenantId, rest] = scoped;
      if (rest === "/status") {
        recorded.status.push(tenantId);
        if (options.status === "error")
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal", message: "Failed" } },
          });
        return route.fulfill(
          ok(
            options.status ?? {
              enabled: true,
              provider: "anthropic",
              can_change: role !== "view",
            },
          ),
        );
      }
      if (rest === "/chats" && method === "GET")
        return route.fulfill(ok(options.chats?.(tenantId) ?? []));
      if (rest === "/chats" && method === "POST") {
        recorded.created.push(request.postDataJSON());
        return route.fulfill({
          status: 201,
          ...ok({
            id: chatId,
            title: "New chat",
            created_at: at,
            updated_at: at,
          }),
        });
      }
      const messages = rest.match(/^\/chats\/([^/]+)\/messages$/);
      if (messages && method === "POST") {
        const body = request.postDataJSON() as Row;
        recorded.messages.push({ path, body });
        const reply = options.turn?.(body, recorded.messages.length - 1) ?? {
          stream: sse(
            ["turn", { user_message: userMessage("m1", String(body.text)) }],
            ["message", { message: answer("m2", [paragraph("Done.")]) }],
            ["done", {}],
          ),
        };
        if (reply.wait) await reply.wait.catch(() => undefined);
        if (reply.stream !== undefined)
          return route.fulfill({
            contentType: "text/event-stream",
            body: reply.stream,
          });
        return route.fulfill({
          status: reply.status ?? 500,
          headers: reply.headers,
          json: reply.json,
        });
      }
      const named = rest.match(/^\/chats\/([^/]+)\/(rename|delete)$/);
      if (named && method === "POST") {
        const body = request.postDataJSON() as Row;
        const id = decodeURIComponent(named[1]);
        recorded.chatCommands.push({ operation: named[2], id, body });
        const refused = await options.chatCommand?.(named[2], id, body);
        return refused
          ? route.fulfill({
              status: refused.status,
              json: { error: { code: refused.code, message: "Refused" } },
            })
          : route.fulfill(ok({ id, state: "done" }));
      }
      const chat = rest.match(/^\/chats\/([^/]+)$/);
      if (chat && method === "GET") {
        const found = options.chat?.(decodeURIComponent(chat[1]));
        return found
          ? route.fulfill(ok(found))
          : route.fulfill({
              status: 404,
              json: { error: { code: "not_found", message: "Not found" } },
            });
      }
      if (rest === "/memory" && method === "GET") {
        const items = options.memory?.(tenantId) ?? [];
        return items === "error"
          ? route.fulfill({
              status: 500,
              json: { error: { code: "internal", message: "Failed" } },
            })
          : route.fulfill(ok({ items }));
      }
      if (rest.startsWith("/memory/") && method === "POST") {
        const body = request.postDataJSON() as Row;
        recorded.memory.push({ path: rest, body });
        const operation = rest.split("/").at(-1)!;
        return options.memoryCommand?.(operation, body) === "changed"
          ? route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "memory_changed",
                  message: "This changed later, so it can't be undone.",
                },
              },
            })
          : route.fulfill(ok({ state: "done" }));
      }
      const command = rest.match(/^\/proposals\/([^/]+)\/([a-z-]+)$/);
      if (command && method === "POST") {
        const body = request.postDataJSON() as Row;
        const id = decodeURIComponent(command[1]);
        recorded.commands.push({ operation: command[2], id, body });
        const reply = options.command?.(command[2], id, body);
        if (!reply)
          return route.fulfill({
            status: 409,
            json: {
              error: { code: "proposal_not_pending", message: "Not pending" },
            },
          });
        if (reply.wait) await reply.wait.catch(() => undefined);
        return route.fulfill({
          status: reply.status ?? 200,
          json:
            reply.status && reply.status >= 400
              ? reply.json
              : { data: reply.json, meta: reply.meta },
        });
      }
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "Not found" } },
      });
    }
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: state\ndata: {"view_generation":"1"}\n\n',
      });
    if (path.endsWith("/view-state") || path.endsWith("/health"))
      return route.fulfill({ json: { data: { view_generation: "1" } } });
    if (path.endsWith("/history") && path.includes("/alerts/"))
      return route.fulfill({
        json: {
          data: options.alertHistory ?? [],
          meta: {},
          next_cursor: null,
        },
      });
    if (path.endsWith("/activity") && path.includes("/incidents/"))
      return route.fulfill({
        json: {
          data: options.incidentActivity ?? [],
          meta: {},
          next_cursor: null,
        },
      });
    if (path.endsWith(`/incidents/${incidentId}`))
      return route.fulfill(
        ok({
          id: incidentId,
          revision: "7",
          title: "Settlement degraded",
          severity: "high",
          status: "investigating",
          origin: "manual",
        }),
      );
    const alert = recorded.alerts.find((item) =>
      path.endsWith(`/alerts/${item.id}`),
    );
    if (alert) return route.fulfill(ok(alert));
    if (path.endsWith("/alerts")) {
      recorded.alertQueries.push(url.searchParams);
      return route.fulfill({
        json: {
          data: recorded.alerts,
          meta: {
            total: String(recorded.alerts.length),
            evaluated_at: new Date().toISOString(),
          },
          next_cursor: null,
        },
      });
    }
    return route.fulfill({
      json: { data: [], meta: { total: "0" }, next_cursor: null },
    });
  });
  return recorded;
}

/** The assistant panel, by its landmark. */
export const panel = (page: Page) =>
  page.getByRole("complementary", { name: "Assistant" });
/** The composer. */
export const composer = (page: Page) =>
  panel(page).getByRole("textbox", { name: "Message the assistant" });
