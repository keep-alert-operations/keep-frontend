"use client";
/**
 * What the assistant knows about the user (REV-82, REV-83; assistant 5, 9, 13): the
 * list with Forget and Clear everything, and the receipt of a change the user
 * asked for in a chat.
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, message as errorText } from "@/lib/api";
import {
  clearMemory,
  forgetMemory,
  readMemory,
  type MemoryBlock,
  type MemoryItem,
} from "@/lib/assistant";
import type { ConfirmOptions } from "../page";
import { ErrorNotice } from "../ui";
import { AlertIcon, CheckIcon } from "./answer";

const GROUPS: [MemoryItem["area"], string][] = [
  ["words", "What your words mean"],
  ["usual", "What you usually look at"],
  ["style", "How you like answers"],
  ["notes", "Other things you asked me to remember"],
];

/** "today", "yesterday", "5 days ago" or "3 weeks ago", by calendar day. */
function dayOf(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const day = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(date)) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return days < 14 ? `${days} days ago` : `${Math.floor(days / 7)} weeks ago`;
}
const origin = (item: MemoryItem) =>
  item.source === "told"
    ? `You told me, ${dayOf(item.updated_at)}`
    : `From ${item.chats} chat${item.chats === 1 ? "" : "s"}, last used ${dayOf(item.last_used_at)}`;

export function KnownView({
  tenantId,
  tenantName,
  csrf,
  version,
  confirm,
  onCleared,
}: {
  tenantId: string;
  tenantName: string;
  csrf: string;
  /** Reads the list again when it changes: the panel opened or a turn ended. */
  version: string;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** The server blanked what the user's chats showed of it. */
  onCleared: () => void;
}) {
  const [items, setItems] = useState<MemoryItem[]>();
  const [loadError, setLoadError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const said = useRef<HTMLParagraphElement>(null);
  // An exact retry of the same action reuses its command identity.
  const commandIds = useRef(new Map<string, string>());

  useEffect(() => {
    const abort = new AbortController();
    setLoadError(undefined);
    readMemory(tenantId, abort.signal).then(setItems, (failure) => {
      if (!abort.signal.aborted) setLoadError(failure);
    });
    return () => abort.abort();
  }, [tenantId, version, attempt]);

  // The button that had the focus is gone by now.
  useEffect(() => {
    if (status) said.current?.focus();
  }, [status]);

  async function run(
    key: string,
    action: (commandId: string) => Promise<unknown>,
    done: () => void,
  ) {
    if (busy) return;
    const commandId = commandIds.current.get(key) ?? crypto.randomUUID();
    commandIds.current.set(key, commandId);
    setBusy(true);
    setError(undefined);
    setStatus("");
    try {
      await action(commandId);
      commandIds.current.delete(key);
      done();
    } catch (failure) {
      setError(failure);
      if (failure instanceof ApiError && failure.status < 500) {
        commandIds.current.delete(key);
        if (failure.status === 404) setAttempt((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  const forget = (item: MemoryItem) =>
    run(
      item.id,
      (commandId) => forgetMemory(tenantId, item.id, commandId, csrf),
      () => {
        setItems((list) => list?.filter((known) => known.id !== item.id));
        // A note is never learned, so there is nothing to promise.
        setStatus(
          item.area === "notes"
            ? "Forgotten."
            : "Forgotten. I won’t learn that one again.",
        );
      },
    );
  async function clear() {
    const sure = await confirm({
      title: "Clear everything I know about you?",
      body: (
        <p>
          This includes what you told me, and can’t be undone. I start learning
          again from your next chat. Your chats stay.
        </p>
      ),
      confirmLabel: "Clear everything",
      danger: true,
    });
    if (!sure) return;
    await run(
      "clear",
      (commandId) => clearMemory(tenantId, commandId, csrf),
      () => {
        setItems([]);
        setStatus("Cleared.");
      },
    );
    // Also after an error: the server may have done it.
    onCleared();
  }

  return (
    <div className="ai-log">
      {!items && !loadError && (
        <p className="ai-note" role="status">
          Loading what I know…
        </p>
      )}
      {Boolean(loadError) && (
        <div className="ai-hist-err">
          <div className="notice error" role="alert">
            What I know about you couldn’t be loaded. Chats still work without
            it.
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      )}
      {items && items.length > 0 && (
        <>
          <p className="ai-p ai-muted">
            I picked this up from how you work with me in {tenantName}, and I
            use it when your message leaves something out. You can also tell me
            to remember, change or forget something.
          </p>
          {GROUPS.map(([area, title]) => {
            const group = items.filter((item) => item.area === area);
            return (
              group.length > 0 && (
                <section key={area} className="lrn">
                  <h3 id={`known-${area}`}>{title}</h3>
                  <ul aria-labelledby={`known-${area}`}>
                    {group.map((item) => (
                      <li key={item.id}>
                        <div className="lrn-t" title={item.full}>
                          <b>{item.name}</b>
                          {item.text}
                          <span className="lrn-m">{origin(item)}</span>
                        </div>
                        <button
                          type="button"
                          className="ai-ib"
                          aria-label={`Forget ${item.name}`}
                          title="Forget this"
                          disabled={busy}
                          onClick={() => void forget(item)}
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
                            <path d="M6 6l12 12M18 6L6 18" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            );
          })}
        </>
      )}
      {items && !items.length && (
        <div className="ai-empty">
          <p className="ai-p ai-hello">Nothing learned yet</p>
          <p className="ai-p ai-muted">
            I pick up your words and habits as we chat, and you can tell me to
            remember something.
          </p>
        </div>
      )}
      <ErrorNotice error={error} />
      <p
        className="ai-note"
        role="status"
        ref={said}
        tabIndex={-1}
        hidden={!status}
      >
        {status}
      </p>
      {items && (
        <div className="lrn-foot">
          {items.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-d"
              disabled={busy}
              onClick={() => void clear()}
            >
              Clear everything
            </button>
          )}
          <p className="ai-note ai-fine">
            Only you can see this. It never changes your permissions or what
            needs your approval. Habits you stop using fade out. What you told
            me stays until you change it.
          </p>
        </div>
      )}
    </div>
  );
}

const ACTIONS = {
  remembered: "Remembered",
  changed: "Changed",
  forgotten: "Forgotten",
};
/** What Undo did, by the change it took back. */
const undone = (block: MemoryBlock) =>
  block.action === "remembered"
    ? `Undone. I no longer remember ${block.name}.`
    : block.action === "forgotten"
      ? `Undone. I remember ${block.name} again.`
      : `Undone. ${block.name} is back to what it was.`;

export interface ReceiptHandlers {
  undo: (changeId: string) => void;
  /** The change whose Undo is running. */
  busy?: string;
  errors: Record<string, unknown>;
}

/** The receipt of one change the user asked for. */
export function MemoryReceipt({
  block,
  handlers,
}: {
  block: MemoryBlock;
  handlers?: ReceiptHandlers;
}) {
  if (block.action === "not_saved")
    return (
      <div className="ai-rcpt warn" role="status">
        <AlertIcon />
        <div>
          <b>Nothing was saved</b>
          {block.text}
        </div>
      </div>
    );
  if (block.state === "cleared")
    return (
      <p className="ai-note">
        {ACTIONS[block.action]}, then cleared with everything else.
      </p>
    );
  if (block.state === "undone")
    return (
      <p className="ai-note" role="status">
        {undone(block)}
      </p>
    );
  const error = handlers?.errors[block.id];
  return (
    <>
      <div className="ai-rcpt" role="status">
        <CheckIcon />
        <div>
          <b>{ACTIONS[block.action]}</b>
          {block.name}
          {block.text}
        </div>
        {handlers && (
          <button
            type="button"
            className="cel-link"
            aria-label={`Undo: ${ACTIONS[block.action]} ${block.name}`}
            disabled={handlers.busy === block.id}
            onClick={() => handlers.undo(block.id)}
          >
            Undo
          </button>
        )}
      </div>
      {Boolean(error) && (
        <p className="ai-note ai-bad" role="alert">
          {errorText(error)}
        </p>
      )}
    </>
  );
}
