/**
 * Keep assistant client (REV-79; assistant 4–5). Hand-written types for the
 * HTTP contract and the turn stream until the generated client carries them.
 * Model text is data: it is shown as plain text and never evaluated.
 */
import { ApiError, Envelope, request, tenantPath } from "./api";
import { LiveEventParser } from "./live-stream";
import { apiOutcome, rumApi } from "./rum";

export type RefType =
  "alert" | "incident" | "preset" | "dashboard" | "rule" | "maintenance";
export interface Ref {
  type: RefType;
  id: string;
}
export interface Segment {
  text: string;
  ref?: Ref;
}
export type AnswerAction =
  | {
      kind: "show_in_feed";
      label: string;
      cel: string;
      include_suppressed?: boolean;
    }
  | { kind: "open"; label: string; ref: Ref }
  | { kind: "reply"; label: string; text: string };
export type Block =
  | { kind: "paragraph"; segments: Segment[] }
  | { kind: "list"; items: Segment[][] }
  | {
      kind: "results";
      type: "alert" | "incident";
      items: {
        id: string;
        title: string;
        severity?: string;
        status?: string;
        at?: string;
      }[];
    }
  | {
      kind: "figures";
      items: {
        label: string;
        value: string | number;
        delta?: string;
        tone?: "up" | "down" | "same";
      }[];
      period?: string;
    }
  | {
      kind: "cel";
      cel: string;
      context?: "feed" | "rule" | "correlation";
      valid: boolean;
      matches?: number | string;
    }
  | { kind: "timeline"; items: { at: string; text: string }[] }
  | { kind: "actions"; items: AnswerAction[] }
  | MemoryBlock;
/** The receipt of one change to what the assistant knows (REV-82). */
export interface MemoryBlock {
  kind: "memory";
  id: string;
  action: "remembered" | "changed" | "forgotten" | "not_saved";
  /** Absent when nothing was saved; `cleared` receipts have no name or text. */
  state?: "saved" | "undone" | "cleared";
  name?: string;
  /** Follows the name; for `not_saved`, why nothing was saved. */
  text?: string;
}
/** One thing the assistant knows about the user (REV-82, REV-83). */
export interface MemoryItem {
  id: string;
  area: "words" | "usual" | "style" | "notes";
  name: string;
  text: string;
  /** The whole text, when `text` is shortened. */
  full?: string;
  source: "told" | "learned";
  chats: number;
  last_used_at: string;
  updated_at: string;
}
export interface Step {
  id: string;
  state: "running" | "done" | "failed";
  label: string;
  detail?: string;
  /** `memory` is what the assistant knew and used (REV-82). */
  detail_kind?: "cel" | "text" | "memory";
}
export interface Message {
  id: string;
  role: "user" | "assistant";
  created_at: string;
  text?: string;
  context_label?: string;
  /** How many selected alerts the message was sent with (REV-80). */
  selected_alerts?: number;
  steps?: Step[];
  blocks?: Block[];
}
export interface Person {
  id: string;
  name: string;
  is_you?: boolean;
}
export interface DiffPart {
  op: "same" | "del" | "ins";
  text: string;
}
export interface LayoutPanel {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  state: "new" | "changed" | "same";
}
export type FieldKind =
  | "status"
  | "incident_status"
  | "severity"
  | "person"
  | "incident"
  | "text"
  | "text_diff"
  | "cel_diff"
  | "note"
  | "chips"
  | "layout"
  | "warning"
  | "test";
export interface FieldRow {
  label: string;
  kind: FieldKind | string;
  old?: unknown;
  new?: unknown;
  unchanged?: boolean;
  text?: string;
  diff?: DiffPart[];
}
export interface Item {
  index: number;
  kind: string;
  target: { type: RefType; id?: string; title: string; severity?: string };
  fields: FieldRow[];
  unchanged_fields?: string[];
  editable?: "text" | "severity";
  result?: {
    outcome: "applied" | "not_applied";
    code?: string;
    reason?: string;
    now?: FieldRow[];
  };
}
export type ProposalState =
  | "pending"
  | "approving"
  | "applied"
  | "partial"
  | "not_applied"
  | "cancelled"
  | "expired";
export interface Proposal {
  id: string;
  chat_id: string;
  message_id: string;
  state: ProposalState;
  title: string;
  icon: string;
  created_at: string;
  expires_at: string;
  decided_at?: string | null;
  summary?: { label: string; fields: FieldRow[]; note?: string } | null;
  items: Item[];
  footnote?: string | null;
  actions?: AnswerAction[] | null;
  undo_of?: string | null;
  can_undo: boolean;
  /**
   * Why Keep cancelled it while it waited (REV-81): a later message of the
   * user, or a newer change that replaced it (a chat has one card waiting).
   * Absent when its own Cancel button cancelled it.
   */
  cancelled_by?: CancelReason;
}
export type CancelReason = "message" | "newer_change";
export interface ChatSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  applied_items?: number;
  pending_proposals?: number;
}
export interface Chat extends ChatSummary {
  messages: Message[];
  proposals: Proposal[];
}
export interface AssistantStatus {
  enabled: boolean;
  provider?: string | null;
  can_change?: boolean;
}
export type ContextSection =
  | "alerts"
  | "incidents"
  | "presets"
  | "dashboards"
  | "rules"
  | "maintenance"
  | "reports"
  | "admin"
  | "other";
export interface FeedView {
  cel: string;
  q: string;
  include_suppressed: boolean;
}
export interface ScreenContext {
  section: ContextSection;
  alert_id?: string;
  incident_id?: string;
  preset_id?: string;
  dashboard_id?: string;
  rule_id?: string;
  window_id?: string;
  feed?: FeedView;
  /** The alerts ticked in the list, at most 100; absent when none are. */
  selected_alert_ids?: string[];
}
export interface ProposalEdit {
  index: number;
  text?: string;
  severity?: string;
}

/** An assistant answer that refused the request, with its Retry-After. */
export class AssistantError extends ApiError {
  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    public retryAfter?: number,
  ) {
    super(status, code, message, requestId);
  }
}

export const MAX_MESSAGE = 4000;
export const MAX_CHAT_NAME = 60;
const base = (tenantId: string) => `${tenantPath(tenantId)}/assistant`;

export async function readStatus(tenantId: string, signal?: AbortSignal) {
  return (
    await request<AssistantStatus>(`${base(tenantId)}/status`, { signal })
  ).data;
}
export async function listChats(tenantId: string, signal?: AbortSignal) {
  const result = await request<ChatSummary[]>(`${base(tenantId)}/chats`, {
    signal,
  });
  return Array.isArray(result.data) ? result.data : [];
}
export async function readChat(
  tenantId: string,
  chatId: string,
  signal?: AbortSignal,
) {
  return (
    await request<Chat>(
      `${base(tenantId)}/chats/${encodeURIComponent(chatId)}`,
      { signal },
    )
  ).data;
}
export async function createChat(
  tenantId: string,
  commandId: string,
  csrf: string,
  signal?: AbortSignal,
) {
  return (
    await request<ChatSummary>(`${base(tenantId)}/chats`, {
      method: "POST",
      csrf,
      signal,
      body: { command_id: commandId },
    })
  ).data;
}
/** Names a chat (REV-84); the server keeps it as one line without extra spaces. */
export const renameChat = (
  tenantId: string,
  chatId: string,
  title: string,
  commandId: string,
  csrf: string,
) =>
  request<unknown>(
    `${base(tenantId)}/chats/${encodeURIComponent(chatId)}/rename`,
    { method: "POST", csrf, body: { command_id: commandId, title } },
  );
/** Deletes a chat for good (REV-84). */
export const deleteChat = (
  tenantId: string,
  chatId: string,
  commandId: string,
  csrf: string,
) =>
  request<unknown>(
    `${base(tenantId)}/chats/${encodeURIComponent(chatId)}/delete`,
    { method: "POST", csrf, body: { command_id: commandId } },
  );
export type ProposalOperation = "approve" | "cancel" | "prepare-again" | "undo";
export const proposalPath = (
  tenantId: string,
  proposalId: string,
  operation: ProposalOperation,
) =>
  `${base(tenantId)}/proposals/${encodeURIComponent(proposalId)}/${operation}`;
export type ProposalAnswer =
  | Proposal
  | {
      message: Message;
      proposal: Proposal;
      /** The waiting proposals the new one replaced (REV-81). */
      cancelled_proposal_ids?: string[];
    };
/**
 * Runs one change card action. `approve` may name the selected alerts; its
 * answer holds their current revisions and those of the card's own alerts in
 * `meta.alert_revisions`.
 */
export async function proposalCommand(
  tenantId: string,
  proposalId: string,
  operation: ProposalOperation,
  commandId: string,
  csrf: string,
  edits?: ProposalEdit[],
  selectedAlertIds?: string[],
): Promise<Envelope<ProposalAnswer>> {
  return request<ProposalAnswer>(
    proposalPath(tenantId, proposalId, operation),
    {
      method: "POST",
      csrf,
      body: {
        command_id: commandId,
        ...(edits?.length ? { edits } : {}),
        ...(operation === "approve" && selectedAlertIds?.length
          ? { selected_alert_ids: selectedAlertIds }
          : {}),
      },
    },
  );
}

export async function readMemory(tenantId: string, signal?: AbortSignal) {
  return (
    await request<{ items: MemoryItem[] }>(`${base(tenantId)}/memory`, {
      signal,
    })
  ).data.items;
}
const memoryCommand = (
  tenantId: string,
  path: string,
  csrf: string,
  body: Record<string, string>,
) =>
  request<unknown>(`${base(tenantId)}/memory/${path}`, {
    method: "POST",
    csrf,
    body,
  });
export const forgetMemory = (
  tenantId: string,
  itemId: string,
  commandId: string,
  csrf: string,
) =>
  memoryCommand(tenantId, `${encodeURIComponent(itemId)}/forget`, csrf, {
    command_id: commandId,
  });
export const clearMemory = (
  tenantId: string,
  commandId: string,
  csrf: string,
) => memoryCommand(tenantId, "clear", csrf, { command_id: commandId });
export const undoMemory = (
  tenantId: string,
  messageId: string,
  changeId: string,
  commandId: string,
  csrf: string,
) =>
  memoryCommand(tenantId, "undo", csrf, {
    command_id: commandId,
    message_id: messageId,
    change_id: changeId,
  });

export interface TurnHandlers {
  /**
   * The message is stored. `cancelled` names the waiting proposals it
   * cancelled (REV-81): IDs only, so the panel marks those cards itself.
   * `replaced` names the messages of the failed attempt it took the place of.
   */
  onTurn: (message: Message, cancelled: string[], replaced: string[]) => void;
  onStep: (step: Step) => void;
  onMessage: (message: Message) => void;
  /** `replaced` names the waiting proposals the new one replaced (REV-81). */
  onProposal: (proposal: Proposal, replaced: string[]) => void;
  /** An oversized proposal arrived as a reference: read the chat instead. */
  onTruncated: (proposalId: string, replaced?: string[]) => void;
  onError: (code: string, message: string) => void;
  /** The assistant named the new chat (REV-84). */
  onNamed: (title: string) => void;
}

/**
 * Sends one message and reads its turn as a server-sent event stream (POST, so
 * EventSource can't be used). Errors before the stream starts are JSON and
 * throw an AssistantError; the stream's own `error` event goes to the handler.
 * Resolves with whether `done` arrived.
 */
export async function sendMessage(
  tenantId: string,
  chatId: string,
  body: {
    command_id: string;
    text: string;
    context: ScreenContext;
    /** Try again: the message whose turn failed (assistant 4). */
    replaces_message_id?: string;
  },
  csrf: string,
  signal: AbortSignal,
  handlers: TurnHandlers,
): Promise<boolean> {
  const path = `${base(tenantId)}/chats/${encodeURIComponent(chatId)}/messages`;
  const since = performance.now();
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Accept: "text/event-stream, application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": csrf,
      },
      body: JSON.stringify(body),
    });
  } catch (failure) {
    if (!signal.aborted) rumApi(path, "POST", since, "network");
    throw failure;
  }
  const type = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (!response.ok || type !== "text/event-stream" || !response.body) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const detail = (
      payload as {
        error?: { code?: string; message?: string; request_id?: string };
      } | null
    )?.error;
    const status = response.ok ? 502 : response.status;
    rumApi(
      path,
      "POST",
      since,
      response.ok ? "unreadable" : apiOutcome(status),
      status,
      detail?.request_id,
    );
    const retry = Number(response.headers.get("retry-after"));
    throw new AssistantError(
      status,
      detail?.code ?? (response.ok ? "invalid_response" : "request_failed"),
      detail?.message ??
        (response.ok
          ? "The service response does not match its API contract."
          : "The request could not be completed."),
      detail?.request_id,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }
  rumApi(path, "POST", since, "ok", response.status);
  let done = false;
  const parser = new LiveEventParser(
    (event) => {
      if (signal.aborted || done) return;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!data || typeof data !== "object") return;
      const ids = (value: unknown) =>
        Array.isArray(value)
          ? value.filter((id): id is string => typeof id === "string")
          : [];
      const cancelled = ids(data.cancelled_proposal_ids);
      if (event.type === "turn" && data.user_message) {
        handlers.onTurn(
          data.user_message as Message,
          cancelled,
          ids(data.replaced_message_ids),
        );
        // Too many cancelled cards to name: read the chat after the turn.
        if (data.cancelled_proposals_truncated === true)
          handlers.onTruncated("");
      } else if (event.type === "step")
        handlers.onStep(data as unknown as Step);
      else if (event.type === "message" && data.message)
        handlers.onMessage(data.message as Message);
      else if (event.type === "proposal") {
        if (data.truncated && typeof data.proposal_id === "string")
          handlers.onTruncated(data.proposal_id, cancelled);
        else if (data.proposal)
          handlers.onProposal(data.proposal as Proposal, cancelled);
      } else if (event.type === "error")
        handlers.onError(
          typeof data.code === "string" ? data.code : "assistant_failed",
          typeof data.message === "string" ? data.message : "",
        );
      else if (event.type === "chat" && typeof data.title === "string")
        handlers.onNamed(data.title);
      else if (event.type === "done") done = true;
    },
    // ": ping" keeps the connection open; nothing to do with it.
    () => {},
  );
  const reader = response.body.getReader();
  try {
    while (!done) {
      const result = await reader.read();
      if (result.done) break;
      parser.push(result.value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* Aborted network reader. */
    }
    reader.releaseLock();
  }
  return done;
}

/** A list's filter narrowed to these alerts. The line break ends a `//` comment. */
export const celForAlerts = (cel: string, ids: string[]) =>
  `(${cel}\n) && (id in ${JSON.stringify(ids)})`;
