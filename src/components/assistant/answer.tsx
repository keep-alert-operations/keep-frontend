"use client";
/**
 * Assistant answers (REV-79; assistant 4–5): steps and blocks. Every value is
 * rendered as plain text; links exist only for objects keep-api returned.
 */
import type { AnswerAction, Block, Ref, Segment, Step } from "@/lib/assistant";
import { RelativeTime } from "../page";
import { MemoryReceipt, type ReceiptHandlers } from "./known";

const REF_PATHS: Record<string, string> = {
  alert: "alerts",
  incident: "incidents",
  preset: "presets",
  dashboard: "dashboards",
  rule: "correlation-rules",
  maintenance: "maintenance",
};
export function refPath(tenantId: string, ref: Ref) {
  const section = REF_PATHS[ref.type];
  return section && ref.id
    ? `/tenants/${tenantId}/${section}/${encodeURIComponent(ref.id)}`
    : undefined;
}
export const capital = (value: unknown) =>
  typeof value === "string" && value
    ? value[0].toUpperCase() + value.slice(1).replaceAll("_", " ")
    : "—";

export interface Links {
  tenantId: string;
  navigate: (url: string) => void;
}

/** A link to a Keep object that keeps the unsaved-changes guard. */
export function RefLink({
  links,
  target,
  className,
  children,
}: {
  links: Links;
  target: Ref;
  className?: string;
  children: React.ReactNode;
}) {
  const href = refPath(links.tenantId, target);
  if (!href) return <>{children}</>;
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        links.navigate(href);
      }}
    >
      {children}
    </a>
  );
}

function Segments({ segments, links }: { segments: Segment[]; links: Links }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.ref ? (
          <RefLink key={index} links={links} target={segment.ref}>
            {segment.text}
          </RefLink>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export const CheckIcon = ({ size = 14 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12l5 5L20 7" />
  </svg>
);
export const AlertIcon = ({ size = 16 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
  </svg>
);
export const ErrorIcon = ({ size = 16 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16h.01" />
  </svg>
);

/** What the assistant did in a turn, one line per step. `onKnown` opens what
 * the assistant knows about the user (REV-82). */
export function Steps({
  steps,
  onKnown,
}: {
  steps: Step[];
  onKnown: () => void;
}) {
  if (!steps.length) return null;
  return (
    <ul className="ai-steps">
      {steps.map((step) => (
        <li key={step.id} className={`ai-step ai-step-${step.state}`}>
          {step.state === "running" ? (
            <span className="ai-spin" aria-hidden="true" />
          ) : step.state === "failed" ? (
            <span className="ai-step-x">
              <ErrorIcon size={14} />
            </span>
          ) : (
            <span className="ai-step-ok">
              <CheckIcon />
            </span>
          )}
          <span>
            <span className="sr-only">
              {step.state === "running"
                ? "Working: "
                : step.state === "failed"
                  ? "Failed: "
                  : "Done: "}
            </span>
            {step.label}
            {step.detail &&
              (step.detail_kind === "cel" ? (
                <>
                  {" "}
                  <code>{step.detail}</code>
                </>
              ) : step.detail_kind === "memory" ? (
                <>
                  :{" "}
                  <button type="button" className="cel-link" onClick={onKnown}>
                    {step.detail}
                  </button>
                </>
              ) : (
                <> · {step.detail}</>
              ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

const toneClass = { up: "ai-up", down: "ai-down", same: "ai-same" };

function clock(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
}

export interface AnswerActions {
  onAction: (action: AnswerAction) => void;
  busy?: boolean;
  /** A user message follows the answer, so its replies are gone. */
  answered?: boolean;
  /** Undo for the receipts in this answer (REV-82). */
  receipts?: ReceiptHandlers;
}

/** Severity names a reply can be: v2 alerts, incidents and Global's v1. */
const SEVERITIES = new Set([
  "critical",
  "error",
  "high",
  "major",
  "warning",
  "medium",
  "low",
  "clear",
]);

const stroke = {
  width: 14,
  height: 14,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/**
 * Replies, then show_in_feed and open (the user's choice list, 2026-12-12):
 * every reply is an equal row of one bordered list, led by its severity mark
 * when its label is a severity name and by an arrow otherwise; the others are
 * accent link buttons with an icon after the list. Replies answer only the
 * latest question: once the user wrote again, by a reply or by typing, the
 * list is gone and only the links stay (the user's request, 2026-12-12).
 */
export function ActionRow({
  actions,
  handlers,
}: {
  actions: AnswerAction[];
  handlers: AnswerActions;
}) {
  if (!actions.length) return null;
  const replies = handlers.answered
    ? []
    : actions.filter((action) => action.kind === "reply");
  const others = actions.filter((action) => action.kind !== "reply");
  return (
    <>
      {replies.length > 0 && (
        <div
          className={`ai-choices${handlers.busy ? " ai-choices-busy" : ""}`}
          role="group"
          aria-label="Suggested replies"
        >
          {replies.map((action, index) => {
            const severity = action.label.trim().toLowerCase();
            const sev = SEVERITIES.has(severity) ? ` sev-${severity}` : "";
            return (
              <button
                key={`reply:${index}`}
                type="button"
                className={`ai-choice${sev ? " ai-choice-sev" : ""}`}
                disabled={handlers.busy}
                onClick={() => handlers.onAction(action)}
              >
                <span className={`ai-choice-mark${sev}`} aria-hidden="true">
                  {sev ? (
                    <i />
                  ) : (
                    <svg {...stroke}>
                      <path d="M5 12h14M13 6l6 6-6 6" />
                    </svg>
                  )}
                </span>
                <span className={`ai-choice-l${sev}`}>{action.label}</span>
                <svg className="ai-choice-go" {...stroke}>
                  <path d="M9 10l-5 5 5 5M20 4v7a4 4 0 0 1-4 4H4" />
                </svg>
              </button>
            );
          })}
        </div>
      )}
      {others.length > 0 && (
        <div className="ai-links">
          {others.map((action, index) => (
            <button
              key={`${action.kind}:${index}`}
              type="button"
              className="ai-link"
              onClick={() => handlers.onAction(action)}
            >
              <svg {...stroke}>
                <path
                  d={
                    action.kind === "show_in_feed"
                      ? "M3 6h18M7 12h10M10 18h4"
                      : "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"
                  }
                />
              </svg>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function Blocks({
  blocks,
  links,
  handlers,
}: {
  blocks: Block[];
  links: Links;
  handlers: AnswerActions;
}) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "paragraph":
            return (
              <p key={index} className="ai-p">
                <Segments segments={block.segments ?? []} links={links} />
              </p>
            );
          case "list":
            return (
              <ul key={index} className="ai-list">
                {(block.items ?? []).map((segments, item) => (
                  <li key={item}>
                    <Segments segments={segments} links={links} />
                  </li>
                ))}
              </ul>
            );
          case "results":
            return (
              <ul
                key={index}
                className="ai-res"
                aria-label={block.type === "incident" ? "Incidents" : "Alerts"}
              >
                {(block.items ?? []).map((item) => (
                  <li key={item.id}>
                    <RefLink
                      links={links}
                      target={{ type: block.type, id: item.id }}
                    >
                      <span className={`sev sev-${item.severity ?? ""}`}>
                        {item.severity ? capital(item.severity) : ""}
                      </span>
                      <span className="m">{item.title}</span>
                      {item.at ? (
                        <RelativeTime value={item.at} className="ago" />
                      ) : (
                        <span />
                      )}
                    </RefLink>
                  </li>
                ))}
              </ul>
            );
          case "figures":
            return (
              <div key={index} className="ai-figures">
                <dl
                  className="ai-fig"
                  style={{
                    gridTemplateColumns: `repeat(${Math.min(Math.max(block.items?.length ?? 1, 1), 3)}, minmax(0, 1fr))`,
                  }}
                >
                  {(block.items ?? []).map((item, figure) => (
                    <div key={figure}>
                      <dt>{item.label}</dt>
                      <dd>
                        <b>{String(item.value)}</b>
                        {item.delta && (
                          <i className={item.tone ? toneClass[item.tone] : ""}>
                            {item.delta}
                          </i>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                {block.period && <p className="ai-note">{block.period}</p>}
              </div>
            );
          case "cel":
            return (
              <div key={index} className="ai-cel">
                <p className="diff mono">{block.cel}</p>
                <p className={`ai-note${block.valid ? "" : " ai-bad"}`}>
                  {block.valid
                    ? `Checked by Keep${
                        block.matches !== undefined && block.matches !== null
                          ? ` · matches ${block.matches} alert${String(block.matches) === "1" ? "" : "s"} now`
                          : ""
                      }`
                    : "Keep couldn't validate this filter. Don't use it as it is."}
                </p>
              </div>
            );
          case "timeline":
            return (
              <ul key={index} className="ai-res ai-tl" aria-label="Timeline">
                {(block.items ?? []).map((item, line) => (
                  <li key={line}>
                    <time dateTime={item.at}>{clock(item.at)}</time>
                    <span>{item.text}</span>
                  </li>
                ))}
              </ul>
            );
          case "actions":
            return (
              <ActionRow
                key={index}
                actions={block.items ?? []}
                handlers={handlers}
              />
            );
          case "memory":
            return (
              <MemoryReceipt
                key={block.id}
                block={block}
                handlers={handlers.receipts}
              />
            );
          default:
            return null;
        }
      })}
    </>
  );
}
