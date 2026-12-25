"use client";
/**
 * The assistant side panel (REV-79; assistant 2, 4–7, 9–10): header, chat
 * history, the log of messages, steps, answers and change cards, and the
 * composer. Docked on the right from 1,180px, a floating layer below that.
 * Nothing is kept in local storage; an unsent message lives in this tab.
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError, message as errorText } from "@/lib/api";
import {
  AssistantError,
  MAX_MESSAGE,
  createChat,
  deleteChat,
  listChats,
  proposalCommand,
  proposalPath,
  readChat,
  renameChat,
  sendMessage,
  undoMemory,
  type AnswerAction,
  type CancelReason,
  type ChatSummary,
  type Message,
  type Proposal,
  type ProposalEdit,
  type ScreenContext,
  type Step,
} from "@/lib/assistant";
import { announceCommand } from "@/lib/hooks";
import { Icon } from "../icons";
import { useConfirm } from "../page";
import { ErrorNotice } from "../ui";
import type { AssistantController, Revisions } from "./context";
import {
  AlertIcon,
  Blocks,
  ErrorIcon,
  Steps,
  refPath,
  type Links,
} from "./answer";
import { ChangeCard, type CardOperation } from "./change-card";
import { ChatRow } from "./chat-row";
import { KnownView } from "./known";

interface Turn {
  key: string;
  text: string;
  /** How many selected alerts it was sent with. */
  selected: number;
  steps: Step[];
  stored: boolean;
  answered: boolean;
  /** What this turn tries again: hidden while it runs, back if it isn't stored. */
  replaces?: Attempt;
}
/** A stored message whose turn failed, and the reply that turn kept, if the
 * stream told it. */
interface Attempt {
  message: string;
  reply?: string;
}
/** A message's command identity and context, sent again exactly. */
interface Resend {
  command_id: string;
  context: ScreenContext;
  replaces_message_id?: string;
}
interface Notice {
  key: string;
  code: string;
  status?: number;
  message?: string;
  retryAfter?: number;
  /** The message this notice follows; "" puts it before every message. */
  after: string;
  /** A message the stream never confirmed; shown as not sent unless it has
   * a `resend`. */
  userText?: string;
  retryText?: string;
  /** The screen the message was first sent from; Try again keeps it, so "them"
   * still means the alerts that were selected then (REV-80). */
  context: ScreenContext;
  /** The server may have stored the message: Try again resends it as it was,
   * so a stored turn replays instead of running twice. */
  resend?: Resend;
  /** The stored attempt Try again replaces (assistant 4). */
  failed?: Attempt;
  steps?: Step[];
}

const upsert = <T extends { id: string }>(list: T[], value: T) => {
  const index = list.findIndex((item) => item.id === value.id);
  if (index < 0) return [...list, value];
  const next = [...list];
  next[index] = value;
  return next;
};
/** A card Keep cancelled while it waited (REV-81): why, and when. */
interface Cancelled {
  by: CancelReason;
  at: string;
}
/** The card as the panel knows it: an older answer or event that still reads
 * `pending` can't bring back Approve on a card Keep cancelled since. */
const settle = (proposal: Proposal, known: Map<string, Cancelled>) => {
  const mark = known.get(proposal.id);
  if (!mark || proposal.state !== "pending") return proposal;
  return {
    ...proposal,
    state: "cancelled",
    cancelled_by: proposal.cancelled_by ?? mark.by,
    decided_at: proposal.decided_at ?? mark.at,
    can_undo: false,
  } satisfies Proposal;
};
const valid = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
const upsertStep = (steps: Step[], step: Step) => {
  if (!step || typeof step.id !== "string") return steps;
  const index = steps.findIndex((item) => item.id === step.id);
  if (index < 0) return [...steps, step];
  const next = [...steps];
  next[index] = step;
  return next;
};
/** What the user sent in this chat, oldest first and in the log's order,
 * unsent and running messages included: the history Up and Down walk through
 * in the composer (REV-79). A message repeated in a row counts once. */
function sentHistory(
  messages: Message[],
  notices: Notice[],
  turn: Turn | undefined,
): string[] {
  const known = new Set(messages.map((item) => item.id));
  const texts: string[] = [];
  const add = (text?: string) => {
    if (text?.trim() && texts.at(-1) !== text) texts.push(text);
  };
  const after = (id: string) => {
    for (const notice of notices) if (notice.after === id) add(notice.userText);
  };
  after("");
  for (const item of messages) {
    if (item.role === "user") add(item.text);
    after(item.id);
  }
  for (const notice of notices)
    if (notice.after && !known.has(notice.after)) add(notice.userText);
  if (turn && !turn.stored) add(turn.text);
  return texts;
}

/** A failure after which the server may still have run the command. */
const outcomeUnknown = (failure: unknown) =>
  !(failure instanceof ApiError) ||
  failure.status >= 500 ||
  failure.code === "invalid_response";

/** What a failed turn tells the user, and whether Try again makes sense. */
function noticeCopy(notice: Notice): {
  title: string;
  body: string;
  tone: "err" | "warn";
  retry: boolean;
} {
  switch (notice.code) {
    case "assistant_model_unavailable":
      return {
        title: "The assistant isn't reachable right now",
        body: "Keep itself is working and nothing was changed. Try again in a minute.",
        tone: "err",
        retry: true,
      };
    case "assistant_timeout":
      return {
        title: "That took too long",
        body: "I stopped after 90 seconds. Finished steps are kept and nothing was changed.",
        tone: "err",
        retry: true,
      };
    case "assistant_tool_limit":
      return {
        title: "That needed too many steps",
        body: "I stopped after 12 steps and nothing was changed. Try asking for less at once.",
        tone: "err",
        retry: true,
      };
    case "assistant_busy":
      return {
        title: "The assistant is busy",
        body: `Too many people are asking right now. Try again in ${notice.retryAfter ?? 10} seconds.`,
        tone: "warn",
        retry: true,
      };
    case "assistant_turn_running":
      return {
        title: "Another message is still running",
        body: "Wait for it to finish, then send this again.",
        tone: "warn",
        retry: true,
      };
    case "assistant_not_configured":
      return {
        title: "The assistant is turned off",
        body: "It isn't connected to a model. Everything else in Keep works as usual.",
        tone: "warn",
        retry: false,
      };
    case "chat_gone":
      return {
        title: "This chat is no longer available",
        body: "It was deleted, or nothing happened in it for 30 days. Start a new chat to continue.",
        tone: "warn",
        retry: false,
      };
    case "offline":
      return {
        title: "You're offline",
        body: "Check your connection, then try again.",
        tone: "err",
        retry: true,
      };
    case "network":
      return {
        title: "Keep can't be reached",
        body: "Check your connection, then try again.",
        tone: "err",
        retry: true,
      };
    case "cut_off":
      return {
        title: "The reply was cut off",
        body: "The connection closed before the answer finished. What finished is shown above.",
        tone: "err",
        retry: true,
      };
    default:
      if (notice.status === 422)
        return {
          title: "That message can't be sent",
          body: notice.message || "A message is 1 to 4,000 characters.",
          tone: "warn",
          retry: false,
        };
      return {
        title: "The assistant couldn't answer",
        body: "Nothing was changed. Try again.",
        tone: "err",
        retry: true,
      };
  }
}

interface Suggestion {
  text: string;
  change?: boolean;
}
/** Starting points for the screen the user is on, from the approved mocks. */
function suggestionsFor(
  section: string,
  hasId: boolean,
  selected: number,
): Suggestion[] {
  if (selected === 1)
    return [
      { text: "Assign it to me", change: true },
      { text: "Why is it firing, and has it happened before?" },
      { text: "Resolve it", change: true },
    ];
  if (selected)
    return [
      { text: "Assign them to me", change: true },
      { text: "What do they have in common?" },
      { text: "Resolve them", change: true },
      { text: "Add a note that I’m looking into them", change: true },
    ];
  switch (section) {
    case "alerts":
      return hasId
        ? [
            { text: "Why is this firing, and has it happened before?" },
            { text: "Assign this alert to me", change: true },
            {
              text: "Add a note that it matches the nightly batch",
              change: true,
            },
          ]
        : [
            {
              text: "Take the critical alerts nobody owns and assign them to me",
              change: true,
            },
            { text: "What changed in the last hour?" },
            {
              text: "Make a preset for the firing critical alerts",
              change: true,
            },
            {
              text: "Hold alerts tonight from 22:00 to 02:00 for a deploy",
              change: true,
            },
          ];
    case "incidents":
      return hasId
        ? [
            { text: "Catch me up on this incident" },
            {
              text: "Write a handover note for the morning shift",
              change: true,
            },
            { text: "Mark this incident as being investigated", change: true },
          ]
        : [
            {
              text: "How many critical incidents did we have this week compared to last week?",
            },
            { text: "Which open incidents have no owner?" },
          ];
    case "presets":
      return [
        { text: "Which presets have the most firing alerts?" },
        {
          text: "Make a preset for firing critical alerts, newest first",
          change: true,
        },
      ];
    case "dashboards":
      return [
        { text: "What is this dashboard counting?" },
        {
          text: "Add an open incidents counter, red above 3",
          change: true,
        },
      ];
    case "correlation-rules":
      return hasId
        ? [
            { text: "Why didn't this rule open an incident last night?" },
            { text: "Widen this rule's window to 30 minutes", change: true },
          ]
        : [{ text: "Which rules opened incidents today?" }];
    case "maintenance":
      return [
        { text: "Which windows are suppressing alerts right now?" },
        {
          text: "Hold alerts tonight from 22:00 to 02:00 for a deploy",
          change: true,
        },
      ];
    case "reports":
      return [
        {
          text: "How many critical incidents did we have this week compared to last week?",
        },
      ];
    default:
      return [
        { text: "What's firing right now?" },
        {
          text: "Take the critical alerts nobody owns and assign them to me",
          change: true,
        },
      ];
  }
}

function chatWhen(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const day = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(date)) / 86400000);
  if (days <= 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${days} days ago`;
}
function ChatChip({ chat }: { chat: ChatSummary }) {
  const applied = Number(chat.applied_items ?? 0);
  if (applied > 0)
    return (
      <span className="ai-chip ok">
        {applied} change{applied === 1 ? "" : "s"} approved
      </span>
    );
  if (Number(chat.pending_proposals ?? 0) > 0)
    return <span className="ai-chip warn">Waiting for approval</span>;
  return <span className="ai-chip n">Questions only</span>;
}

/** What a delete takes along and what it leaves (REV-84; assistant 9). */
const deletion = (chat: ChatSummary) =>
  [
    "Its messages are deleted and can’t be restored.",
    Number(chat.pending_proposals ?? 0) > 0 &&
      "The change waiting for your approval goes with them, and nothing is applied.",
    Number(chat.applied_items ?? 0) > 0
      ? "The changes you approved in it stay, and so does what I know about you."
      : "What I know about you stays.",
  ]
    .filter(Boolean)
    .join(" ");

/** The user's message, with how many selected alerts went with it and a button
 * that copies what the user wrote, and only that. */
function Mine({
  text,
  selected = 0,
  unsent = false,
}: {
  text?: string;
  selected?: number;
  unsent?: boolean;
}) {
  const [copied, setCopied] = useState<"done" | "failed">();
  useEffect(() => {
    if (copied !== "done") return;
    const timer = setTimeout(() => setCopied(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <div className="ai-mine">
      <div className={`ai-me${unsent ? " ai-me-unsent" : ""}`}>
        {text}
        {selected > 0 && (
          <span className="ai-me-sel">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 4h16v16H4zM8 12l3 3 5-6" />
            </svg>
            {selected} selected alert{selected === 1 ? "" : "s"}
          </span>
        )}
        {unsent && <span className="ai-unsent">Not sent</span>}
      </div>
      {text && (
        <button
          type="button"
          className="ai-ib"
          aria-label="Copy message"
          title={copied === "done" ? "Copied" : "Copy message"}
          onClick={() => void copy(text)}
        >
          {ib(
            copied === "done"
              ? "M5 12.5l4.5 4.5L19 7.5"
              : "M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2",
          )}
        </button>
      )}
      {/* The log is a live region, so this is read out when it appears. */}
      {copied === "done" && <span className="sr-only">Copied</span>}
      {copied === "failed" && (
        <p className="ai-note ai-bad" role="alert">
          Couldn’t copy. Select the message and copy it.
        </p>
      )}
    </div>
  );
}

const ib = (path: string) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);

export function AssistantPanel({
  controller,
  navigate,
}: {
  controller: AssistantController;
  navigate: (url: string) => void;
}) {
  const tenant = controller.tenant!;
  const session = controller.session!;
  const tenantId = tenant.id;
  const csrf = session.csrf_token;
  const canChange = controller.status?.can_change === true;
  const me = session.principal.display_name;
  const screen = controller.screen;
  // An approval takes the alerts selected when it runs, an Undo's included.
  const selectedIds = useRef(screen.context.selected_alert_ids);
  selectedIds.current = screen.context.selected_alert_ids;
  const links: Links = { tenantId, navigate };

  const [view, setView] = useState<"chat" | "history" | "known">(
    controller.startWithHistory && controller.open ? "history" : "chat",
  );
  const [chatId, setChatId] = useState<string>();
  // The open chat's name, unknown until its first message gave it one.
  const [title, setTitle] = useState<string>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [turn, setTurn] = useState<Turn>();
  const [draft, setDraft] = useState("");
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<unknown>();
  const [chats, setChats] = useState<{
    loading: boolean;
    error?: unknown;
    data?: ChatSummary[];
  }>({ loading: false });
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  // What the last delete came to, until the next action in the list.
  const [deleted, setDeleted] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>();
  const [cardBusy, setCardBusy] = useState<Record<string, CardOperation>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, unknown>>({});
  const [undoing, setUndoing] = useState<string>();
  const [undoErrors, setUndoErrors] = useState<Record<string, unknown>>({});
  const [confirmation, confirm] = useConfirm();

  const chatRef = useRef<string | undefined>(undefined);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  const titleRef = useRef<string | undefined>(undefined);
  titleRef.current = title;
  const turnRef = useRef<Turn | null>(null);
  // The open chat must be read again once the running turn ends.
  const reread = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const createCommand = useRef<string | null>(null);
  const actionIds = useRef(new Map<string, string>());
  // Cards Keep cancelled, learned from turns, proposal events and Prepare it
  // again answers (REV-81): applied to every card the panel stores, so an
  // answer that arrives later or out of order can't show one waiting again.
  const cancelledRef = useRef(new Map<string, Cancelled>());
  const alive = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  // The sent message the composer shows (REV-79): its place in sentHistory
  // and the draft that comes back after the newest. Null while typing.
  const recall = useRef<{ at: number; typed: string } | null>(null);
  // Where the caret goes once a recalled message is in the box.
  const caret = useRef<number | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const listRead = useRef(0);
  const log = useRef<HTMLDivElement>(null);
  const inputId = useId(),
    hintId = useId(),
    searchId = useId();

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // Opening the panel moves focus to the composer, the chat search or Back.
  useEffect(() => {
    if (!controller.focusRequest) return;
    const timer = setTimeout(() => {
      (view === "history"
        ? search.current
        : view === "known"
          ? back.current
          : input.current
      )?.focus();
    }, 0);
    return () => clearTimeout(timer);
    // Only a new request moves focus, not a change of view.
  }, [controller.focusRequest]);

  useEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, proposals, notices, turn, view]);

  useLayoutEffect(() => {
    if (caret.current === null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft]);

  async function loadChats() {
    // Only the last read counts: an earlier one may still list a deleted chat.
    const read = ++listRead.current;
    const latest = () => alive.current && read === listRead.current;
    setChats((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const data = await listChats(tenantId);
      if (latest()) setChats({ loading: false, data });
      return data;
    } catch (failure) {
      if (latest())
        setChats((previous) => ({
          ...previous,
          loading: false,
          error: failure,
        }));
    }
  }
  const answering = Boolean(turn);
  useEffect(() => {
    // loadChats reads only the tenant, which keys this panel. Read again when
    // an answer or a card's command ends: what came of the chat changed.
    if (view === "history") void loadChats();
  }, [view, answering, proposals]);
  useEffect(() => {
    setRenaming(undefined);
    quiet();
  }, [view]);
  // A renamed chat can leave the searched list, and its ⋯ with it.
  useEffect(() => {
    if (
      view === "history" &&
      !renaming &&
      document.activeElement === document.body
    )
      search.current?.focus();
  }, [renaming]);

  // The row that had the focus is gone by now, unless the user moved on.
  useEffect(() => {
    if (deleted && document.activeElement === document.body)
      said.current?.focus();
  }, [deleted]);

  function quiet() {
    setDeleted(false);
    setDeleteError(undefined);
  }
  /** Runs a command on a chat of the list; an exact retry of the same action
   * reuses its command identity. Nothing is left to do for a chat that is gone.
   * An API without the command answers 404 too, so the list decides. */
  async function chatCommand(
    chat: ChatSummary,
    key: string,
    run: (commandId: string) => Promise<unknown>,
  ) {
    const commandId = actionIds.current.get(key) ?? crypto.randomUUID();
    actionIds.current.set(key, commandId);
    try {
      await run(commandId);
      actionIds.current.delete(key);
    } catch (failure) {
      if (!outcomeUnknown(failure)) actionIds.current.delete(key);
      if (failure instanceof ApiError && failure.status === 404) {
        const left = await loadChats();
        if (left && !left.some((item) => item.id === chat.id)) return;
      }
      throw failure;
    }
  }
  async function saveName(chat: ChatSummary, title: string) {
    // Only the last name is retried: repeating an earlier command would answer
    // "renamed" and change nothing.
    const names = `rename:${chat.id}:`;
    for (const key of [...actionIds.current.keys()])
      if (key.startsWith(names) && key !== names + title)
        actionIds.current.delete(key);
    try {
      await chatCommand(chat, names + title, (commandId) =>
        renameChat(tenantId, chat.id, title, commandId, csrf),
      );
    } catch {
      return false;
    }
    if (!alive.current) return true;
    if (chatRef.current === chat.id) setTitle(title);
    setChats((previous) => ({
      ...previous,
      data: previous.data?.map((item) =>
        item.id === chat.id ? { ...item, title } : item,
      ),
    }));
    void loadChats();
    return true;
  }
  async function remove(chat: ChatSummary) {
    const sure = await confirm({
      title: `Delete chat “${chat.title}”?`,
      body: <p>{deletion(chat)}</p>,
      confirmLabel: "Delete chat",
      danger: true,
    });
    if (!sure || !alive.current) return;
    setDeleting(true);
    try {
      await chatCommand(chat, `delete:${chat.id}`, (commandId) =>
        deleteChat(tenantId, chat.id, commandId, csrf),
      );
      if (!alive.current) return;
      setChats((previous) => ({
        ...previous,
        data: previous.data?.filter((item) => item.id !== chat.id),
      }));
      // Only now: a refused delete must not stop the answer being written.
      if (chatRef.current === chat.id) reset();
      // A retried create would answer with this chat if it was the one created.
      createCommand.current = null;
      setDeleted(true);
      void loadChats();
    } catch (failure) {
      if (alive.current) setDeleteError(failure);
    } finally {
      if (alive.current) setDeleting(false);
    }
  }

  /** Remembers the cards Keep cancelled, then stores `list`, `value` upserted,
   * with every known cancellation applied. */
  function putProposals(
    value?: Proposal | Proposal[],
    cancelled: string[] = [],
    by: CancelReason = "newer_change",
    at = new Date().toISOString(),
  ) {
    const known = cancelledRef.current;
    for (const id of cancelled) if (!known.has(id)) known.set(id, { by, at });
    setProposals((list) => {
      const next = Array.isArray(value)
        ? value
        : value
          ? upsert(list, value)
          : list;
      return next.map((proposal) => settle(proposal, known));
    });
  }
  function stopTurn() {
    abortRef.current?.abort();
    abortRef.current = null;
    turnRef.current = null;
    setTurn(undefined);
  }
  function reset(next?: ChatSummary) {
    stopTurn();
    recall.current = null;
    chatRef.current = next?.id;
    setChatId(next?.id);
    setTitle(next?.title);
    setMessages([]);
    setProposals([]);
    setNotices([]);
    setCardBusy({});
    setCardErrors({});
    setUndoErrors({});
    setOpenError(undefined);
  }
  function newChat() {
    reset();
    setView("chat");
    setTimeout(() => input.current?.focus(), 0);
  }
  async function refresh(id: string) {
    try {
      const chat = await readChat(tenantId, id);
      if (!alive.current || chatRef.current !== id) return;
      setTitle(chat.title);
      // A running turn's own messages may be missing from what was read.
      if (turnRef.current) reread.current = true;
      else setMessages(Array.isArray(chat.messages) ? chat.messages : []);
      putProposals(Array.isArray(chat.proposals) ? chat.proposals : []);
    } catch {
      /* The log keeps what it showed; the next action rereads. */
    }
  }
  /** The name of a chat whose turn didn't tell it: the model gave none, or the
   * turn was replayed. */
  async function readName(id: string) {
    try {
      const chat = await readChat(tenantId, id);
      if (alive.current && chatRef.current === id) setTitle(chat.title);
    } catch {
      /* "Your chats" shows it. */
    }
  }
  async function openChat(summary: ChatSummary) {
    const id = summary.id;
    reset(summary);
    setView("chat");
    setOpening(true);
    try {
      const chat = await readChat(tenantId, id);
      if (!alive.current || chatRef.current !== id) return;
      setTitle(chat.title);
      setMessages(Array.isArray(chat.messages) ? chat.messages : []);
      putProposals(Array.isArray(chat.proposals) ? chat.proposals : []);
    } catch (failure) {
      if (!alive.current || chatRef.current !== id) return;
      if (failure instanceof ApiError && failure.status === 404) {
        chatRef.current = undefined;
        setChatId(undefined);
        setTitle(undefined);
        setNotices([
          {
            key: crypto.randomUUID(),
            code: "chat_gone",
            after: "",
            context: screen.context,
          },
        ]);
      } else setOpenError(failure);
    } finally {
      if (alive.current) setOpening(false);
      setTimeout(() => input.current?.focus(), 0);
    }
  }

  async function send(raw: string, retryOf?: Notice) {
    const text = raw.trim();
    if (!text || text.length > MAX_MESSAGE || turnRef.current) return;
    if (retryOf)
      setNotices((list) => list.filter((notice) => notice.key !== retryOf.key));
    const key = crypto.randomUUID();
    const sent: Resend = retryOf?.resend ?? {
      command_id: crypto.randomUUID(),
      context: retryOf?.context ?? screen.context,
      replaces_message_id: retryOf?.failed?.message,
    };
    const local: Turn = {
      key,
      text,
      selected: sent.context.selected_alert_ids?.length ?? 0,
      steps: [],
      stored: false,
      answered: false,
      replaces: retryOf?.failed,
    };
    turnRef.current = local;
    setTurn(local);
    const abort = new AbortController();
    abortRef.current = abort;
    stopped.current = false;
    const current = () => turnRef.current?.key === key;
    let lastId = messagesRef.current.at(-1)?.id ?? "";
    let named =
      Boolean(titleRef.current) &&
      messagesRef.current.some((message) => message.role === "user");
    let stored = false,
      answered = false,
      truncated = false,
      done = false;
    let steps: Step[] = [];
    // What Try again replaces if this turn fails: the attempt it stored, or
    // else the one it was itself trying again.
    let attempt = retryOf?.failed;
    let failed: Omit<Notice, "key" | "after" | "context"> | undefined;
    // Only a refusal before the stream proves the message wasn't stored.
    let definite = false;
    let chat = chatRef.current;
    try {
      if (!chat) {
        createCommand.current ??= crypto.randomUUID();
        const created = await createChat(
          tenantId,
          createCommand.current,
          csrf,
          abort.signal,
        );
        createCommand.current = null;
        chat = created.id;
        if (!current()) return;
        chatRef.current = chat;
        setChatId(chat);
      }
      done = await sendMessage(
        tenantId,
        chat,
        { ...sent, text },
        csrf,
        abort.signal,
        {
          onTurn(message, cancelled, replaced) {
            if (!current()) return;
            stored = true;
            lastId = message.id;
            attempt = { message: message.id };
            if (replaced.length) {
              // What stood after the failed attempt now follows what was
              // before it.
              const before = new Map<string, string>();
              let kept = "";
              for (const item of messagesRef.current)
                if (replaced.includes(item.id)) before.set(item.id, kept);
                else kept = item.id;
              setNotices((list) =>
                list.map((notice) => ({
                  ...notice,
                  after: before.get(notice.after) ?? notice.after,
                })),
              );
            }
            setMessages((list) =>
              upsert(
                list.filter((item) => !replaced.includes(item.id)),
                message,
              ),
            );
            // Writing again cancelled the cards that waited (REV-81): only
            // the card this message leads to can be approved.
            if (cancelled.length)
              putProposals(undefined, cancelled, "message", message.created_at);
            setTurn((value) =>
              value?.key === key ? { ...value, stored: true } : value,
            );
          },
          onStep(step) {
            if (!current()) return;
            steps = upsertStep(steps, step);
            setTurn((value) =>
              value?.key === key
                ? { ...value, steps: upsertStep(value.steps, step) }
                : value,
            );
          },
          onMessage(message) {
            if (!current()) return;
            answered = true;
            lastId = message.id;
            if (attempt) attempt = { ...attempt, reply: message.id };
            setMessages((list) => upsert(list, message));
            setTurn((value) =>
              value?.key === key ? { ...value, answered: true } : value,
            );
          },
          onProposal(proposal, replaced) {
            // A chat has one card waiting (REV-81): this one replaced those.
            if (current()) putProposals(proposal, replaced, "newer_change");
          },
          onTruncated(_, replaced) {
            truncated = true;
            if (current() && replaced?.length)
              putProposals(undefined, replaced, "newer_change");
          },
          onError(code, message) {
            failed = { code, message, retryText: text };
          },
          onNamed(name) {
            if (!current()) return;
            named = true;
            setTitle(name);
          },
        },
      );
      if (!failed && !done && !abort.signal.aborted)
        failed = { code: "cut_off", retryText: text };
    } catch (failure) {
      if (abort.signal.aborted) {
        if (!stopped.current || !alive.current) return;
        failed = { code: "stopped" };
      } else if (failure instanceof ApiError) {
        definite = !outcomeUnknown(failure);
        failed = {
          code:
            failure.status === 404 &&
            failure.code !== "assistant_not_configured"
              ? "chat_gone"
              : failure.code,
          status: failure.status,
          message: failure.message,
          retryAfter:
            failure instanceof AssistantError ? failure.retryAfter : undefined,
          retryText: text,
        };
      } else if (stored)
        // The connection broke after the server stored the message: the
        // turn is the server's, so show what it kept, as for a cut-off.
        failed = { code: "cut_off", retryText: text };
      else
        failed = {
          code:
            typeof navigator !== "undefined" && navigator.onLine === false
              ? "offline"
              : "network",
          retryText: text,
        };
    } finally {
      if (turnRef.current?.key === key) {
        turnRef.current = null;
        abortRef.current = null;
        if (alive.current) setTurn(undefined);
      }
    }
    if (!alive.current) return;
    if (failed) {
      if (failed.code === "chat_gone") {
        chatRef.current = undefined;
        setChatId(undefined);
        setTitle(undefined);
      }
      const notice: Notice = {
        ...failed,
        key,
        // A retry that wasn't stored leaves the first attempt where it was.
        after: !stored && retryOf?.failed ? retryOf.after : lastId,
        context: sent.context,
        userText: stored || attempt ? undefined : text,
        failed: attempt,
        // A resent message stays resent: its first try may still be stored.
        resend: stored || (definite && !retryOf?.resend) ? undefined : sent,
        steps: answered ? undefined : steps,
      };
      setNotices((list) => [...list, notice]);
    }
    if (
      chat &&
      (truncated ||
        failed?.code === "cut_off" ||
        stopped.current ||
        reread.current)
    ) {
      reread.current = false;
      void refresh(chat);
    } else if (chat && stored && !named) void readName(chat);
  }

  async function command(
    proposal: Proposal,
    operation: CardOperation,
    edits?: ProposalEdit[],
  ) {
    if (cardBusy[proposal.id]) return;
    // An exact retry of the same action reuses its command identity.
    const idKey = `${proposal.id}:${operation}:${JSON.stringify(edits ?? [])}`;
    let commandId = actionIds.current.get(idKey);
    if (!commandId) {
      commandId = crypto.randomUUID();
      actionIds.current.set(idKey, commandId);
    }
    setCardBusy((value) => ({ ...value, [proposal.id]: operation }));
    setCardErrors((value) => ({ ...value, [proposal.id]: undefined }));
    // Like the list's own commands, an approval that ran (or may have) makes
    // the next live refresh come quickly, so search's view follows it at once.
    const ran = () => {
      if (operation === "approve")
        announceCommand(proposalPath(tenantId, proposal.id, operation));
    };
    try {
      const { data, meta } = await proposalCommand(
        tenantId,
        proposal.id,
        operation,
        commandId,
        csrf,
        edits,
        selectedIds.current,
      );
      ran();
      actionIds.current.delete(idKey);
      // An undo still runs after the user switched tenant.
      if (!alive.current && operation !== "undo") return;
      if (data && "proposal" in data && "message" in data) {
        setMessages((list) => upsert(list, data.message));
        // Prepare it again: the new card replaced the one that waited (REV-81).
        putProposals(
          data.proposal,
          valid(data.cancelled_proposal_ids),
          "newer_change",
          data.proposal.created_at,
        );
        // Pressing Undo is the approval: its change arrives approving and runs
        // at once. This card stays busy until then, so it can't be undone twice.
        if (operation === "undo") await command(data.proposal, "approve");
      } else if (data && "id" in data) {
        putProposals(data);
        if (operation === "approve")
          controller.approved(data, (meta?.alert_revisions ?? {}) as Revisions);
      }
    } catch (failure) {
      if (outcomeUnknown(failure)) ran();
      else actionIds.current.delete(idKey);
      if (!alive.current) return;
      setCardErrors((value) => ({ ...value, [proposal.id]: failure }));
      if (
        failure instanceof ApiError &&
        failure.code === "proposal_not_pending" &&
        chatRef.current
      )
        void refresh(chatRef.current);
    } finally {
      if (alive.current)
        setCardBusy((value) => {
          const next = { ...value };
          delete next[proposal.id];
          return next;
        });
    }
  }

  /** Undo one change to what the assistant knows, from its receipt (REV-82). */
  async function undoChange(messageId: string, changeId: string) {
    if (undoing) return;
    const commandId = actionIds.current.get(changeId) ?? crypto.randomUUID();
    actionIds.current.set(changeId, commandId);
    setUndoing(changeId);
    setUndoErrors((value) => ({ ...value, [changeId]: undefined }));
    try {
      await undoMemory(tenantId, messageId, changeId, commandId, csrf);
      actionIds.current.delete(changeId);
      if (!alive.current) return;
      setMessages((list) =>
        list.map((item) =>
          item.id === messageId
            ? {
                ...item,
                blocks: item.blocks?.map((block) =>
                  block.kind === "memory" && block.id === changeId
                    ? { ...block, state: "undone" as const }
                    : block,
                ),
              }
            : item,
        ),
      );
      input.current?.focus();
    } catch (failure) {
      if (!outcomeUnknown(failure)) actionIds.current.delete(changeId);
      if (alive.current)
        setUndoErrors((value) => ({ ...value, [changeId]: failure }));
    } finally {
      if (alive.current) setUndoing(undefined);
    }
  }
  function showKnown() {
    setView("known");
    setTimeout(() => back.current?.focus(), 0);
  }
  /** Clear everything blanked what the open chat showed of it (REV-82). */
  function cleared() {
    if (turnRef.current) reread.current = true;
    else if (chatRef.current) void refresh(chatRef.current);
  }
  function showChat() {
    setView("chat");
    setTimeout(() => input.current?.focus(), 0);
  }

  function onAction(action: AnswerAction) {
    if (action.kind === "show_in_feed")
      controller.showInFeed(action.cel, action.include_suppressed);
    else if (action.kind === "open") {
      const href = refPath(tenantId, action.ref);
      if (href) navigate(href);
    } else if (action.kind === "reply") void send(action.text);
  }

  function submit() {
    if (turnRef.current || !draft.trim()) return;
    const text = draft;
    recall.current = null;
    setDraft("");
    void send(text);
  }

  /** Up and Down walk what the user sent in this chat (REV-79), as in a
   * prompt box: Up recalls the previous message, Down the next one and, after
   * the newest, the draft being typed. A key recalls when the caret is at the
   * start (Up) or the end (Down), or when the box shows a recalled message
   * unedited; otherwise it moves the caret, so a long or multi-line draft is
   * crossed row by row first. Returns whether it recalled. */
  function walk(box: HTMLTextAreaElement, older: boolean): boolean {
    const { selectionStart: start, selectionEnd: end, value } = box;
    if (start !== end) return false;
    const sent = sentHistory(messages, notices, turn);
    const current = recall.current;
    if (!older && !current) return false;
    // sent.length stands for the draft being typed.
    const at = current ? Math.min(current.at, sent.length) : sent.length;
    const next = older ? at - 1 : at + 1;
    if (next < 0 || next > sent.length) return false;
    const unedited = current !== null && value === sent[at];
    if (!unedited && start !== (older ? 0 : value.length)) return false;
    const typed = current?.typed ?? value;
    recall.current = next === sent.length ? null : { at: next, typed };
    const text = next === sent.length ? typed : sent[next];
    // The caret ends up at the end, where typing goes on.
    if (text === value) box.setSelectionRange(text.length, text.length);
    else {
      caret.current = text.length;
      setDraft(text);
    }
    return true;
  }

  const handlers = { onAction, busy: Boolean(turn) };
  const answerHandlers = (item: Message, answered: boolean) => ({
    ...handlers,
    answered,
    receipts: {
      undo: (changeId: string) => void undoChange(item.id, changeId),
      busy: undoing,
      errors: undoErrors,
    },
  });
  // Answers before the newest user message have been answered, so they keep
  // no replies; a turn not stored yet follows every message in the log.
  const asked =
    turn && !turn.stored
      ? messages.length
      : messages.findLastIndex((item) => item.role === "user");
  const viewer = !canChange;
  const empty =
    !messages.length && !turn && !notices.length && !opening && !openError;
  const suggestions = suggestionsFor(
    screen.section,
    screen.hasId,
    screen.selected,
  ).filter((item) => canChange || !item.change);
  const roleLabel = `${tenant.role === "view" ? "View" : tenant.role === "admin" ? "Admin" : "Edit"} access`;
  const known = new Set(messages.map((item) => item.id));
  // Try again shows its message in place of the attempt that failed.
  const retried = turn && !turn.stored ? turn.replaces : undefined;
  const hidden = new Set([retried?.message, retried?.reply]);

  function card(proposal: Proposal) {
    return (
      <ChangeCard
        key={proposal.id}
        proposal={proposal}
        links={links}
        me={me}
        busy={cardBusy[proposal.id]}
        error={cardErrors[proposal.id]}
        replyBusy={Boolean(turn)}
        onCommand={(operation, edits) =>
          void command(proposal, operation, edits)
        }
        onAction={onAction}
      />
    );
  }
  function noticeView(notice: Notice) {
    const copy = noticeCopy(notice);
    return (
      <div key={notice.key} className="ai-turn">
        {notice.userText && (
          <Mine
            text={notice.userText}
            selected={notice.context.selected_alert_ids?.length}
            unsent={!notice.resend}
          />
        )}
        {notice.steps && <Steps steps={notice.steps} onKnown={showKnown} />}
        {notice.code === "stopped" ? (
          <p className="ai-note">Stopped. Finished steps are kept.</p>
        ) : (
          <div
            className={`ai-rcpt ${copy.tone}`}
            role={copy.tone === "err" ? "alert" : "status"}
          >
            {copy.tone === "err" ? <ErrorIcon /> : <AlertIcon />}
            <div>
              <b>{copy.title}</b>
              {copy.body}
            </div>
          </div>
        )}
        {copy.retry && notice.retryText && (
          <div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(turn)}
              onClick={() => void send(notice.retryText!, notice)}
            >
              Try again
            </button>
          </div>
        )}
        {notice.code === "chat_gone" && (
          <div>
            <button type="button" className="btn btn-sm" onClick={newChat}>
              Start a new chat
            </button>
          </div>
        )}
      </div>
    );
  }
  const noticesAfter = (id: string) =>
    notices.filter((notice) => notice.after === id).map(noticeView);

  const filtered = (chats.data ?? []).filter(
    (chat) =>
      chat.id === renaming ||
      chat.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <>
      <aside
        id="assistant"
        role="complementary"
        aria-label="Assistant"
        className={`asst ${controller.docked ? "asst-docked" : "asst-overlay"}`}
        hidden={!controller.open}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          // Wherever the focus is: an open menu closes itself, and an edit
          // closes before the panel (assistant 2).
          const open = event.currentTarget;
          if (open.querySelector(".menu-pop")) return;
          if (!open.querySelector(".hist-edit")) controller.close();
          else if (!event.nativeEvent.isComposing) setRenaming(undefined);
        }}
      >
        <div className="asst-h">
          {view !== "chat" && (
            <button
              type="button"
              ref={back}
              className="ai-ib"
              aria-label="Back to the chat"
              onClick={showChat}
            >
              {ib("M15 18l-6-6 6-6")}
            </button>
          )}
          <div className="asst-t">
            <h2>
              {view === "history"
                ? "Your chats"
                : view === "known"
                  ? "What I know about you"
                  : "Assistant"}
            </h2>
            {view !== "known" && <span className="role-chip">{roleLabel}</span>}
          </div>
          <button
            type="button"
            className="ai-ib"
            aria-label="What I know about you"
            aria-pressed={view === "known"}
            title="What I know about you"
            onClick={showKnown}
          >
            {ib("M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0")}
          </button>
          <button
            type="button"
            className="ai-ib"
            aria-label="Your chats from the last 30 days"
            aria-pressed={view === "history"}
            title="Your chats (30 days)"
            onClick={() => {
              setView("history");
              setTimeout(() => search.current?.focus(), 0);
            }}
          >
            {ib("M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2")}
          </button>
          <button
            type="button"
            className="ai-ib"
            aria-label="New chat"
            title="New chat"
            onClick={newChat}
          >
            {ib("M12 5v14M5 12h14")}
          </button>
          <button
            type="button"
            className="ai-ib"
            aria-label="Close the assistant"
            title="Close (Esc)"
            onClick={controller.close}
          >
            {ib("M6 6l12 12M18 6L6 18")}
          </button>
        </div>
        {view === "chat" && (
          <h3 className="asst-name" title={title}>
            {title ?? "New chat"}
          </h3>
        )}
        {view === "chat" && (
          <div className="asst-ctx">
            {ib(
              "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
            )}
            <span className="asst-ctx-l" title={screen.label}>
              Sees your screen: <b>{screen.label}</b>
              {screen.detail ? ` ${screen.detail}` : ""}
            </span>
            {screen.selected > 0 && (
              <span className="ai-chip new">{screen.selected} selected</span>
            )}
          </div>
        )}
        {view === "known" ? (
          <KnownView
            tenantId={tenantId}
            tenantName={tenant.name}
            csrf={csrf}
            version={`${controller.open}:${messages.length}`}
            confirm={confirm}
            onCleared={cleared}
          />
        ) : view === "history" ? (
          <div className="ai-log ai-hist" ref={log}>
            <div className="ai-search">
              <Icon name="search" size={14} />
              <label className="sr-only" htmlFor={searchId}>
                Search your chats
              </label>
              <input
                id={searchId}
                ref={search}
                className="inp"
                placeholder="Search your chats"
                value={query}
                maxLength={200}
                onChange={(event) => {
                  quiet();
                  setQuery(event.target.value);
                }}
              />
            </div>
            <p
              className="ai-note"
              role="status"
              ref={said}
              tabIndex={-1}
              hidden={!deleted}
            >
              {deleted ? "Chat deleted." : ""}
            </p>
            {deleteError instanceof ApiError &&
            deleteError.code === "assistant_change_running" ? (
              <div className="notice error" role="alert">
                A change from this chat is still being applied. Delete the chat
                when it has finished.
              </div>
            ) : (
              <ErrorNotice error={deleteError} />
            )}
            {chats.loading && !chats.data && (
              <p className="ai-note" role="status">
                Loading your chats…
              </p>
            )}
            {Boolean(chats.error) && (
              <div className="ai-hist-err">
                <ErrorNotice error={chats.error} />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void loadChats()}
                >
                  Try again
                </button>
              </div>
            )}
            {chats.data && !filtered.length && (
              <p className="ai-note">
                {query.trim()
                  ? "No chats match."
                  : "No chats in the last 30 days."}
              </p>
            )}
            {filtered.length > 0 && (
              <ul
                className="hist"
                aria-label="Your chats"
                onClickCapture={quiet}
              >
                {filtered.map((chat) => (
                  <ChatRow
                    key={chat.id}
                    chat={chat}
                    current={chat.id === chatId}
                    renaming={chat.id === renaming}
                    busy={deleting}
                    onOpen={() => void openChat(chat)}
                    onRename={() => setRenaming(chat.id)}
                    onSave={(title) => saveName(chat, title)}
                    onDone={() => setRenaming(undefined)}
                    onDelete={() => void remove(chat)}
                  >
                    {chatWhen(chat.updated_at)} <ChatChip chat={chat} />
                  </ChatRow>
                ))}
              </ul>
            )}
            <p className="ai-note ai-fine">
              No other user can open your chats. Keep reviews them
              automatically, to list what the assistant should do better and to
              learn how you work. A chat is hidden 30 days after its last
              activity.
            </p>
          </div>
        ) : (
          <div
            className="ai-log"
            ref={log}
            aria-live="polite"
            aria-busy={Boolean(turn) || opening}
          >
            {opening && (
              <p className="ai-note" role="status">
                Opening the chat…
              </p>
            )}
            {Boolean(openError) && (
              <div className="ai-rcpt err" role="alert">
                <ErrorIcon />
                <div>
                  <b>The chat couldn&apos;t be opened</b>
                  {errorText(openError)}
                </div>
              </div>
            )}
            {empty && (
              <>
                <div className="ai-empty">
                  <p className="ai-p ai-hello">
                    What do you need in {tenant.name}?
                  </p>
                  <p className="ai-p ai-muted">
                    {viewer
                      ? "Ask about alerts, incidents, presets, dashboards or maintenance. I find things and explain them, with links so you can check."
                      : "Ask about alerts, incidents, presets, dashboards or maintenance, or tell me what to change. Every change waits for your approval."}
                  </p>
                  {viewer && (
                    <p className="ai-note">
                      You have view access in {tenant.name}, so changes need
                      someone with edit access.
                    </p>
                  )}
                </div>
                {suggestions.length > 0 && (
                  <div className="ai-sugs">
                    <span className="ai-sugs-l">
                      {screen.selected === 0
                        ? "For this view"
                        : screen.selected === 1
                          ? "For the selected alert"
                          : `For the ${screen.selected} selected alerts`}
                    </span>
                    {suggestions.map((item) => (
                      <button
                        key={item.text}
                        type="button"
                        className="ai-sug"
                        onClick={() => void send(item.text)}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M5 12h14M13 6l6 6-6 6" />
                        </svg>
                        {item.text}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {noticesAfter("")}
            {messages.map((item, index) => (
              <Fragment key={item.id}>
                {hidden.has(item.id) ? null : item.role === "user" ? (
                  <Mine text={item.text} selected={item.selected_alerts} />
                ) : (
                  <div className="ai-msg">
                    <Steps steps={item.steps ?? []} onKnown={showKnown} />
                    <Blocks
                      blocks={item.blocks ?? []}
                      links={links}
                      handlers={answerHandlers(item, index < asked)}
                    />
                  </div>
                )}
                {proposals
                  .filter((proposal) => proposal.message_id === item.id)
                  .map(card)}
                {noticesAfter(item.id)}
              </Fragment>
            ))}
            {proposals
              .filter((proposal) => !known.has(proposal.message_id))
              .map(card)}
            {notices
              .filter((notice) => notice.after && !known.has(notice.after))
              .map(noticeView)}
            {turn && (
              <div className="ai-turn">
                {!turn.stored && (
                  <Mine text={turn.text} selected={turn.selected} />
                )}
                {!turn.answered && (
                  <>
                    <Steps steps={turn.steps} onKnown={showKnown} />
                    {!turn.steps.some((step) => step.state === "running") && (
                      <p className="ai-step" role="status">
                        <span className="ai-spin" aria-hidden="true" />
                        <span>Working…</span>
                      </p>
                    )}
                    <div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          stopped.current = true;
                          abortRef.current?.abort();
                        }}
                      >
                        Stop
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {view === "chat" && (
          <div className="ai-comp">
            <div className="ai-box">
              <label className="sr-only" htmlFor={inputId}>
                Message the assistant
              </label>
              <textarea
                id={inputId}
                ref={input}
                rows={2}
                maxLength={MAX_MESSAGE}
                value={draft}
                aria-describedby={hintId}
                placeholder={
                  viewer
                    ? `Ask about ${tenant.name}…`
                    : "Ask, or tell Keep what to change…"
                }
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    submit();
                  } else if (
                    (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                    !event.shiftKey &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.nativeEvent.isComposing &&
                    walk(event.currentTarget, event.key === "ArrowUp")
                  )
                    event.preventDefault();
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-p ai-send"
                aria-label="Send"
                disabled={Boolean(turn) || !draft.trim()}
                onClick={submit}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </button>
            </div>
            <p className="ai-hint" id={hintId}>
              <span>
                {turn
                  ? "Working on your message. You can type the next one."
                  : viewer
                    ? "View access: I can find and explain, not change."
                    : "Changes wait for your approval. Answers can be wrong; check them."}
              </span>
              {draft.length > MAX_MESSAGE - 400 && (
                <span className="ai-count">
                  {draft.length.toLocaleString()} /{" "}
                  {MAX_MESSAGE.toLocaleString()}
                </span>
              )}
            </p>
          </div>
        )}
      </aside>
      {/* Outside the panel, whose Escape key closes it. */}
      {confirmation}
    </>
  );
}
