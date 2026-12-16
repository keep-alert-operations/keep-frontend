"use client";
/**
 * One of the user's chats in the assistant's list (REV-84; assistant 2, 9):
 * opens the chat, renames it in place and asks to delete it.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MAX_CHAT_NAME, type ChatSummary } from "@/lib/assistant";
import { Menu, dots } from "../ui";

export function ChatRow({
  chat,
  current,
  renaming,
  busy,
  children,
  onOpen,
  onRename,
  onSave,
  onDone,
  onDelete,
}: {
  chat: ChatSummary;
  current: boolean;
  renaming: boolean;
  busy: boolean;
  /** When it was used and what came of it. */
  children: ReactNode;
  onOpen: () => void;
  onRename: () => void;
  /** Whether the name was saved. */
  onSave: (name: string) => Promise<boolean>;
  /** The edit is over, saved or not. */
  onDone: () => void;
  onDelete: () => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  const edited = useRef(false);
  useEffect(() => {
    if (edited.current && !renaming)
      row.current?.querySelector<HTMLElement>(".row-menu")?.focus();
    edited.current = renaming;
  }, [renaming]);
  return (
    <li
      ref={row}
      onKeyDown={(event) => {
        // Escape closes the open menu; the panel must not close with it.
        if (
          event.key === "Escape" &&
          event.currentTarget.querySelector(".menu-pop")
        )
          event.preventDefault();
      }}
    >
      {renaming ? (
        <NameForm name={chat.title} onSave={onSave} onDone={onDone} />
      ) : (
        <>
          <button
            type="button"
            className="hist-open"
            aria-current={current ? "true" : undefined}
            onClick={onOpen}
          >
            <span className="hist-t">{chat.title}</span>
            <span className="hist-m">{children}</span>
          </button>
          <Menu
            label={`Actions for ${chat.title}`}
            className="row-menu"
            content={dots}
            flip
          >
            {(close) => (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={busy}
                  onClick={() => {
                    close();
                    onRename();
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item menu-danger"
                  disabled={busy}
                  onClick={() => {
                    close();
                    onDelete();
                  }}
                >
                  Delete chat
                </button>
              </>
            )}
          </Menu>
        </>
      )}
    </li>
  );
}

function NameForm({
  name,
  onSave,
  onDone,
}: {
  name: string;
  onSave: (name: string) => Promise<boolean>;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const node = input.current;
    node?.focus();
    // Selected from the end, so a long name shows its start.
    node?.setSelectionRange(0, node.value.length, "backward");
  }, []);

  async function save() {
    const next = draft.split(/\s+/).filter(Boolean).join(" ");
    if (!next || busy) return;
    if (next === name) return onDone();
    setBusy(true);
    setFailed(false);
    const saved = await onSave(next);
    if (saved) return onDone();
    setBusy(false);
    setFailed(true);
    input.current?.focus();
  }

  return (
    <form
      className="hist-edit"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (!event.nativeEvent.isComposing) onDone();
      }}
    >
      <input
        ref={input}
        className="inp"
        aria-label="Chat name"
        value={draft}
        maxLength={MAX_CHAT_NAME}
        readOnly={busy}
        onChange={(event) => setDraft(event.target.value)}
      />
      {failed && (
        <p className="ai-note ai-bad" role="alert">
          The name couldn’t be saved. Try again.
        </p>
      )}
      <div className="hist-edit-f">
        <button
          type="submit"
          className="btn btn-sm"
          disabled={busy || !draft.trim()}
        >
          Save
        </button>
        <button type="button" className="btn btn-sm btn-g" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
