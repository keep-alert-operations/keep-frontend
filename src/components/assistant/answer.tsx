"use client";
/**
 * Assistant answers (REV-79; assistant 4–5): steps and blocks. Every value is
 * rendered as plain text; links exist only for objects keep-api returned.
 */
import type { AnswerAction, Block, Ref, Segment, Step } from "@/lib/assistant";
import { RelativeTime } from "../page";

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

/** What the assistant did in a turn, one line per step. */
export function Steps({ steps }: { steps: Step[] }) {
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
}

/** Buttons for show_in_feed, open and reply; the first is the strongest. */
export function ActionRow({
  actions,
  handlers,
}: {
  actions: AnswerAction[];
  handlers: AnswerActions;
}) {
  if (!actions.length) return null;
  return (
    <div className="cc-a">
      {actions.map((action, index) => (
        <button
          key={`${action.kind}:${index}`}
          type="button"
          className={`btn btn-sm${index ? " btn-g" : ""}`}
          disabled={action.kind === "reply" && handlers.busy}
          onClick={() => handlers.onAction(action)}
        >
          {action.label}
        </button>
      ))}
    </div>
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
          default:
            return null;
        }
      })}
    </>
  );
}
