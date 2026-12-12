"use client";
/**
 * Change card (REV-79; assistant 5–7): what a proposal will change, item by
 * item, with old values struck and new values highlighted. Field rows are
 * rendered generically by kind; keep-api builds every value from real state.
 */
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import type {
  AnswerAction,
  FieldRow,
  Item,
  Proposal,
  ProposalEdit,
} from "@/lib/assistant";
import { INCIDENT_STATUS } from "../incident-list";
import { ErrorNotice } from "../ui";
import { RelativeTime } from "../page";
import { AlertIcon, CheckIcon, RefLink, capital, type Links } from "./answer";

const ICONS: Record<string, string> = {
  assign: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0",
  resolve: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6",
  reopen: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
  dismiss:
    "M8.7 3A6 6 0 0 1 18 8a21 21 0 0 0 .6 5M17 17H3s3-2 3-9a4.7 4.7 0 0 1 .3-1.7M10.3 21a2 2 0 0 0 3.4 0M2 2l20 20",
  note: "M4 4h16v12H8l-4 4V4zM8 9h8M8 12h5",
  incident: "M12 3 2 8l10 5 10-5-10-5zM2 16l10 5 10-5",
  link: "M9 15l6-6M10 6l1-1a4 4 0 0 1 6 6l-1 1M14 18l-1 1a4 4 0 0 1-6-6l1-1",
  ticket: "M4 7h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4V7z",
  maintenance: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  preset: "M3 5h18l-7 8v6l-4-2v-4L3 5z",
  dashboard: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  rule: "M9 15l6-6M10 6l1-1a4 4 0 0 1 6 6l-1 1M14 18l-1 1a4 4 0 0 1-6-6l1-1",
  power: "M18.4 6.6a9 9 0 1 1-12.8 0M12 2v10",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  edit: "M4 20h4L19 9l-4-4L4 16v4z",
};
export function ProposalIcon({ name }: { name: string }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name] ?? ICONS.edit} />
    </svg>
  );
}

const Arrow = () => (
  <svg
    className="dl-arr"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    role="img"
    aria-label="becomes"
  >
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const INCIDENT_SEVERITIES = ["critical", "high", "medium", "low"];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const initials = (name: string) =>
  name
    .split(/[ ._-]+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
const SIMPLE = new Set([
  "status",
  "incident_status",
  "severity",
  "person",
  "incident",
  "text",
]);
const isSimple = (row: FieldRow) => SIMPLE.has(row.kind) || !row.kind;

/** One value of a field row, drawn with Keep's own marks. */
function FieldValue({ kind, value }: { kind: string; value: unknown }) {
  if (kind === "status" && typeof value === "string")
    return (
      <span className={`st st-${value}`}>
        <i aria-hidden="true" />
        {capital(value)}
      </span>
    );
  if (kind === "incident_status" && typeof value === "string")
    return (
      <span className={`ist ist-${value}`}>
        {INCIDENT_STATUS[value] ?? capital(value)}
      </span>
    );
  if (kind === "severity" && typeof value === "string")
    return (
      <span className={`sev sev-${value}`}>
        <i aria-hidden="true" />
        {capital(value)}
      </span>
    );
  if (kind === "person") {
    if (!isRecord(value)) return <>Unassigned</>;
    const name = typeof value.name === "string" ? value.name : "Someone";
    return (
      <>
        <span className="av" aria-hidden="true">
          {initials(name)}
        </span>
        {name}
        {value.is_you ? " (you)" : ""}
      </>
    );
  }
  if (kind === "incident") {
    if (!isRecord(value)) return <>No incident</>;
    return (
      <span className="chip chip-inc">
        {typeof value.title === "string" ? value.title : "Incident"}
      </span>
    );
  }
  if (value === null || value === undefined) return <>—</>;
  return (
    <>{typeof value === "object" ? JSON.stringify(value) : String(value)}</>
  );
}

function Diff({ row }: { row: FieldRow }) {
  const parts = row.diff ?? [];
  return (
    <p className={`diff${row.kind === "cel_diff" ? " mono" : ""}`}>
      {parts.map((part, index) => {
        const previous = parts[index - 1]?.text ?? "";
        const gap =
          index > 0 && !/\s$/.test(previous) && !/^\s/.test(part.text)
            ? " "
            : "";
        return (
          <span key={index}>
            {gap}
            {part.op === "del" ? (
              <del>
                <span className="sr-only">removed </span>
                {part.text}
              </del>
            ) : part.op === "ins" ? (
              <ins>
                <span className="sr-only">added </span>
                {part.text}
              </ins>
            ) : (
              part.text
            )}
          </span>
        );
      })}
    </p>
  );
}

function Layout({ row }: { row: FieldRow }) {
  const layout = isRecord(row.new) ? row.new : {};
  const panels = Array.isArray(layout.panels) ? layout.panels : [];
  const columns =
    typeof layout.columns === "number" && layout.columns > 0
      ? layout.columns
      : 12;
  return (
    <div
      className="mini-db"
      role="group"
      aria-label={row.label || "Layout preview"}
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      }}
    >
      {panels.filter(isRecord).map((panel, index) => {
        const state = panel.state;
        return (
          <span
            key={index}
            className={
              state === "new" ? "is-new" : state === "changed" ? "is-chg" : ""
            }
            style={{
              gridColumn: `${Number(panel.x) + 1} / span ${Number(panel.w) || 1}`,
              gridRow: `${Number(panel.y) + 1} / span ${Number(panel.h) || 1}`,
            }}
          >
            {String(panel.title ?? "")}
            {state === "new" && <span className="sr-only"> (new)</span>}
            {state === "changed" && <span className="sr-only"> (changed)</span>}
          </span>
        );
      })}
    </div>
  );
}

function Chips({ row }: { row: FieldRow }) {
  const value = isRecord(row.new) ? row.new : {};
  const list = (key: string) =>
    Array.isArray(value[key]) ? (value[key] as unknown[]).map(String) : [];
  return (
    <span className="cols">
      {list("kept").map((chip) => (
        <span key={`k:${chip}`}>{chip}</span>
      ))}
      {list("removed").map((chip) => (
        <span key={`r:${chip}`} className="rem">
          <span className="sr-only">removed </span>
          {chip}
        </span>
      ))}
      {list("added").map((chip) => (
        <span key={`a:${chip}`} className="add">
          <span className="sr-only">added </span>+ {chip}
        </span>
      ))}
    </span>
  );
}

/** A field row that is not a plain value: notes, diffs, layouts and notices. */
function BlockRow({
  row,
  me,
  noteDraft,
  onNote,
}: {
  row: FieldRow;
  me: string;
  noteDraft?: string;
  onNote?: (text: string) => void;
}) {
  if (row.kind === "note")
    return (
      <div className="addblk">
        <span className="addblk-l">New note · by {me}</span>
        {onNote ? (
          <textarea
            className="inp cc-note"
            aria-label="Note text"
            rows={4}
            value={noteDraft ?? row.text ?? ""}
            onChange={(event) => onNote(event.target.value)}
          />
        ) : (
          (noteDraft ?? row.text)
        )}
      </div>
    );
  if (row.kind === "warning")
    return (
      <div className="ai-warn">
        <AlertIcon size={14} />
        <span>{row.text}</span>
      </div>
    );
  if (row.kind === "test")
    return (
      <div className="ai-test">
        <CheckIcon />
        <span>{row.text}</span>
      </div>
    );
  if (row.kind === "text_diff" || row.kind === "cel_diff")
    return (
      <div className="dl-blk">
        <span className="dl-f">{row.label}</span>
        <Diff row={row} />
      </div>
    );
  if (row.kind === "chips")
    return (
      <div className="dl-blk">
        <span className="dl-f">{row.label}</span>
        <Chips row={row} />
      </div>
    );
  if (row.kind === "layout") return <Layout row={row} />;
  return null;
}

const nowStyle = new Set(["incident_status", "incident"]);

/** A plain field row: old → new, unchanged, or a new value. */
function ValueRow({ row, edit }: { row: FieldRow; edit: boolean }) {
  if (row.unchanged)
    return (
      <div className="dl">
        <span className="dl-f">{row.label}</span>
        <span className="dl-v">
          <FieldValue kind={row.kind} value={row.new} />
          <span className="dl-same">unchanged</span>
        </span>
      </div>
    );
  if (row.old !== undefined || !edit)
    return (
      <div className="dl">
        <span className="dl-f">{row.label}</span>
        <span className="dl-v">
          {row.old !== undefined && (
            <>
              <span className="dl-old">
                <span className="sr-only">was </span>
                <FieldValue kind={row.kind} value={row.old} />
              </span>
              <Arrow />
            </>
          )}
          <span className={`dl-new${nowStyle.has(row.kind) ? " now" : ""}`}>
            <FieldValue kind={row.kind} value={row.new} />
          </span>
        </span>
      </div>
    );
  return (
    <div className="dl">
      <span className="dl-f">{row.label}</span>
      <span className="dl-v">
        <span className="dl-new">
          <FieldValue kind={row.kind} value={row.new} />
        </span>
      </span>
    </div>
  );
}

/** Rows of one item; a new object (no old values) reads as a definition list. */
function Rows({
  rows,
  me,
  notes,
  onNote,
}: {
  rows: FieldRow[];
  me: string;
  notes?: string;
  onNote?: (text: string) => void;
}) {
  const edit = rows.some((row) => row.old !== undefined || row.unchanged);
  const out: React.ReactNode[] = [];
  let pending: FieldRow[] = [];
  const flush = () => {
    if (!pending.length) return;
    out.push(
      <dl className="kv" key={`kv:${out.length}`}>
        {pending.map((row, index) => (
          <div key={index} className="kv-r">
            <dt>{row.label}</dt>
            <dd>
              <FieldValue kind={row.kind} value={row.new} />
            </dd>
          </div>
        ))}
      </dl>,
    );
    pending = [];
  };
  rows.forEach((row, index) => {
    if (isSimple(row) && !edit) {
      pending.push(row);
      return;
    }
    flush();
    out.push(
      isSimple(row) ? (
        <ValueRow key={index} row={row} edit={edit} />
      ) : (
        <BlockRow
          key={index}
          row={row}
          me={me}
          noteDraft={row.kind === "note" ? notes : undefined}
          onNote={row.kind === "note" ? onNote : undefined}
        />
      ),
    );
  });
  flush();
  return <>{out}</>;
}

function Target({
  item,
  links,
  applied,
}: {
  item: Item;
  links: Links;
  applied: boolean;
}) {
  const { target } = item;
  const title = target.id ? (
    <RefLink links={links} target={{ type: target.type, id: target.id }}>
      {target.title}
    </RefLink>
  ) : (
    <span>{target.title}</span>
  );
  return (
    <div className="cc-t">
      {applied && (
        <svg
          className="ok-mark"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          role="img"
          aria-label="Applied"
        >
          <path d="M5 12l5 5L20 7" />
        </svg>
      )}
      {target.type === "incident" ? (
        <span className="chip chip-inc">INC</span>
      ) : target.severity ? (
        <span className={`sev sev-${target.severity}`}>
          {capital(target.severity)}
        </span>
      ) : null}
      {title}
    </div>
  );
}

function ItemView({
  item,
  proposal,
  links,
  me,
  single,
  note,
  onNote,
  severity,
  onSeverity,
}: {
  item: Item;
  proposal: Proposal;
  links: Links;
  me: string;
  single: boolean;
  note?: string;
  onNote?: (text: string) => void;
  severity?: string;
  onSeverity?: (value: string) => void;
}) {
  const result = item.result;
  const notApplied = result?.outcome === "not_applied";
  const showTarget =
    !single || item.target.type === "alert" || item.target.type === "incident";
  const severityLabel = useId();
  return (
    <li className="cc-item">
      {showTarget && (
        <Target
          item={item}
          links={links}
          applied={result?.outcome === "applied"}
        />
      )}
      {notApplied ? (
        <>
          {result?.now && result.now.length > 0 && (
            <div className="dl">
              <span className="dl-f">Now</span>
              <span className="dl-v">
                {result.now.map((row, index) => (
                  <span key={index} className="dl-now">
                    {index > 0 && (
                      <span className="dl-dot" aria-hidden="true">
                        ·
                      </span>
                    )}
                    <FieldValue kind={row.kind} value={row.new ?? row.old} />
                  </span>
                ))}
              </span>
            </div>
          )}
          <span className="cc-why">
            {proposal.state === "partial" ? "Not applied: " : ""}
            {result?.reason ?? "It couldn't be applied."}
          </span>
        </>
      ) : (
        <Rows rows={item.fields} me={me} notes={note} onNote={onNote} />
      )}
      {!notApplied &&
        item.unchanged_fields &&
        item.unchanged_fields.length > 0 && (
          <span className="cc-same">
            Unchanged: {item.unchanged_fields.join(", ")}
          </span>
        )}
      {onSeverity && (
        <div className="cc-sev">
          <span id={severityLabel} className="cc-sev-l">
            Severity <span>· can&apos;t be changed later</span>
          </span>
          <div
            className="seg"
            role="radiogroup"
            aria-labelledby={severityLabel}
          >
            {INCIDENT_SEVERITIES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={severity === value}
                className={severity === value ? "on" : undefined}
                onClick={() => onSeverity(value)}
              >
                <span className={`sev sev-${value}`}>
                  <i aria-hidden="true" />
                  {capital(value)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

const CHIPS: Record<string, [string, string]> = {
  pending: ["Needs approval", "warn"],
  approving: ["Applying…", "new"],
  applied: ["Applied", "ok"],
  not_applied: ["Not applied", "n"],
  cancelled: ["Cancelled", "n"],
  expired: ["Expired", "n"],
};

function approveLabel(items: Item[]) {
  if (items.length && items.every((item) => item.kind.endsWith(".create")))
    return "Approve and create";
  if (items.length && items.every((item) => item.kind.endsWith(".note_add")))
    return "Approve and add";
  return `Approve ${items.length} change${items.length === 1 ? "" : "s"}`;
}
const proposedSeverity = (item: Item) => {
  const row = item.fields.find((field) => field.kind === "severity");
  return typeof row?.new === "string" ? row.new : undefined;
};
const proposedNote = (item: Item) =>
  item.fields.find((field) => field.kind === "note")?.text ?? "";

export type CardOperation = "approve" | "cancel" | "prepare-again" | "undo";

export function ChangeCard({
  proposal,
  links,
  me,
  busy,
  error,
  onCommand,
  onAction,
  replyBusy,
}: {
  proposal: Proposal;
  links: Links;
  me: string;
  /** The operation in flight for this card, if any. */
  busy?: CardOperation;
  error?: unknown;
  onCommand: (operation: CardOperation, edits?: ProposalEdit[]) => void;
  onAction: (action: AnswerAction) => void;
  replyBusy?: boolean;
}) {
  const titleId = useId();
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [severities, setSeverities] = useState<Record<number, string>>({});
  const items = proposal.items ?? [];
  const state =
    busy === "approve" && proposal.state === "pending"
      ? "approving"
      : proposal.state;
  const applied = items.filter(
    (item) => item.result?.outcome === "applied",
  ).length;
  const [chip, tone] =
    state === "partial"
      ? [`${applied} of ${items.length} applied`, "warn"]
      : (CHIPS[state] ?? [capital(state), "n"]);
  const pending = state === "pending";
  const shown = all ? items : items.slice(0, 5);
  const editableText =
    pending && items.some((item) => item.editable === "text");
  const severityOf = (item: Item) =>
    severities[item.index] ?? proposedSeverity(item);
  const missingSeverity = items.some(
    (item) => item.editable === "severity" && !severityOf(item),
  );
  function approve() {
    const edits: ProposalEdit[] = [];
    for (const item of items) {
      if (item.editable === "text") {
        const text = notes[item.index];
        if (text !== undefined && text !== proposedNote(item))
          edits.push({ index: item.index, text });
      }
      if (item.editable === "severity") {
        const value = severityOf(item);
        if (value && value !== proposedSeverity(item))
          edits.push({ index: item.index, severity: value });
      }
    }
    onCommand("approve", edits);
  }
  const decided = ["applied", "partial"].includes(state);
  // Approve and Cancel go away with the pending state; focus then stays on
  // the card instead of dropping to the page, so Escape and Tab still work.
  const card = useRef<HTMLElement>(null);
  const settledFrom = useRef(state);
  useEffect(() => {
    const before = settledFrom.current;
    settledFrom.current = state;
    if (before === state || (before !== "pending" && before !== "approving"))
      return;
    const active = document.activeElement;
    if (!active || active === document.body) card.current?.focus();
  }, [state]);
  // Keep cancelled it while it waited (REV-81): the user wrote again, or a
  // newer card replaced it, since a chat has one card waiting. One line, no
  // preview and no Approve, so only the newer card can be approved. Prepare it
  // again brings it back, for example after the turn that cancelled it failed.
  const reason = state === "cancelled" ? proposal.cancelled_by : undefined;
  if (reason)
    return (
      <section
        ref={card}
        tabIndex={-1}
        className="cc cc-line"
        aria-labelledby={titleId}
        data-proposal-state={state}
      >
        <div className="cc-h">
          <span className="cc-ico" aria-hidden="true">
            <ProposalIcon name={proposal.icon} />
          </span>
          <h3 id={titleId}>{proposal.title}</h3>
          <span className={`ai-chip ${tone}`}>{chip}</span>
        </div>
        <div className="cc-f cc-f-row">
          <p>
            {reason === "newer_change"
              ? "Replaced by a newer change · nothing changed."
              : "Cancelled because you wrote again · nothing changed."}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(busy)}
            onClick={() => onCommand("prepare-again")}
          >
            Prepare it again
          </button>
        </div>
        {/* An Approve that lost the race with the message says only what the
            line already says, so just a failed Prepare it again shows. */}
        {Boolean(error) &&
          !(
            error instanceof ApiError && error.code === "proposal_not_pending"
          ) && (
            <div className="cc-f">
              <ErrorNotice error={error} />
            </div>
          )}
      </section>
    );
  return (
    <>
      <section
        ref={card}
        tabIndex={-1}
        className="cc"
        aria-labelledby={titleId}
        data-proposal-state={state}
      >
        <div className="cc-h">
          <span className="cc-ico" aria-hidden="true">
            <ProposalIcon name={proposal.icon} />
          </span>
          <h3 id={titleId}>{proposal.title}</h3>
          <span className={`ai-chip ${tone}`}>{chip}</span>
        </div>
        {proposal.summary && (
          <div className="cc-sum">
            <span className="cc-sum-l">{proposal.summary.label}</span>
            <Rows rows={proposal.summary.fields ?? []} me={me} />
            {proposal.summary.note && (
              <span className="ai-note">{proposal.summary.note}</span>
            )}
          </div>
        )}
        {items.length > 0 && (
          <ul className="cc-items">
            {shown.map((item) => (
              <ItemView
                key={item.index}
                item={item}
                proposal={proposal}
                links={links}
                me={me}
                single={items.length === 1}
                note={notes[item.index]}
                onNote={
                  pending && editing && item.editable === "text"
                    ? (text) =>
                        setNotes((previous) => ({
                          ...previous,
                          [item.index]: text,
                        }))
                    : undefined
                }
                severity={severityOf(item)}
                onSeverity={
                  pending && item.editable === "severity"
                    ? (value) =>
                        setSeverities((previous) => ({
                          ...previous,
                          [item.index]: value,
                        }))
                    : undefined
                }
              />
            ))}
          </ul>
        )}
        {items.length > 5 && (
          <div className="cc-more">
            <button
              type="button"
              className="btn btn-sm btn-g"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${items.length}`}
            </button>
          </div>
        )}
        {pending && (
          <div className="cc-f">
            {proposal.footnote && <p>{proposal.footnote}</p>}
            {missingSeverity && (
              <p className="cc-need">Choose a severity to approve.</p>
            )}
            <ErrorNotice error={error} />
            <div className="cc-a">
              <button
                type="button"
                className="btn btn-sm btn-p"
                disabled={Boolean(busy) || missingSeverity}
                onClick={approve}
              >
                {approveLabel(items)}
              </button>
              {editableText && (
                <button
                  type="button"
                  className="btn btn-sm btn-g"
                  aria-pressed={editing}
                  disabled={Boolean(busy)}
                  onClick={() => setEditing(!editing)}
                >
                  Edit note
                </button>
              )}
              {(proposal.actions ?? []).map((action, index) => (
                <button
                  key={`${action.kind}:${index}`}
                  type="button"
                  className="btn btn-sm"
                  disabled={
                    Boolean(busy) || (action.kind === "reply" && replyBusy)
                  }
                  onClick={() => onAction(action)}
                >
                  {action.label}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-sm btn-g"
                disabled={Boolean(busy)}
                onClick={() => onCommand("cancel")}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {state === "approving" && (
          <div className="cc-f">
            <p role="status">Applying the changes one by one…</p>
            <ErrorNotice error={error} />
            {/* An approval that stopped part-way (a reload, a budget, a
                sleeping machine) stays approving; approving again finishes
                the rest and replays what was done. */}
            {!busy && (
              <div className="cc-a">
                <button
                  type="button"
                  className="btn btn-sm btn-p"
                  onClick={() => onCommand("approve")}
                >
                  Finish applying
                </button>
              </div>
            )}
          </div>
        )}
        {decided && (
          <div className="cc-f cc-f-row">
            <p>
              {/* An undo runs without a preview, so this is where it says what
                  it left out. */}
              {proposal.undo_of && proposal.footnote && (
                <>{proposal.footnote} </>
              )}
              {proposal.undo_of ? "Undone" : "Approved"}{" "}
              {proposal.decided_at ? (
                <RelativeTime value={proposal.decided_at} />
              ) : (
                "just now"
              )}
            </p>
            {proposal.can_undo && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={Boolean(busy)}
                onClick={() => onCommand("undo")}
              >
                Undo
              </button>
            )}
          </div>
        )}
        {decided && Boolean(error) && (
          <div className="cc-f">
            <ErrorNotice error={error} />
          </div>
        )}
      </section>
      {state === "applied" && (
        <div className="ai-rcpt" role="status">
          <CheckIcon size={16} />
          <div>
            <b>
              Done · {applied} of {items.length} applied
            </b>
            Each change is in its history, marked “via assistant”.
          </div>
        </div>
      )}
      {state === "partial" && (
        <div className="ai-rcpt warn" role="status">
          <AlertIcon />
          <div>
            <b>
              {applied} of {items.length} applied
            </b>
            {items.length - applied === 1
              ? "One couldn't be applied, so I left it as it is. The card says why."
              : `${items.length - applied} couldn't be applied, so I left them as they are. The card says why.`}
          </div>
        </div>
      )}
      {state === "cancelled" && (
        <p className="ai-note">Cancelled · nothing changed.</p>
      )}
      {state === "expired" && (
        <p className="ai-note">
          Expired · nothing changed. A change waits 60 minutes for approval.
        </p>
      )}
      {(state === "not_applied" || state === "expired") && (
        <div className="cc-a">
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(busy)}
            onClick={() => onCommand("prepare-again")}
          >
            Prepare it again
          </button>
          <ErrorNotice error={error} />
        </div>
      )}
    </>
  );
}
