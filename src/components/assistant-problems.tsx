"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, count, request, type Envelope } from "@/lib/api";
import { useCommand, useResource } from "@/lib/hooks";
import type { Scope } from "./workspace";
import { CommandFeedback } from "./ui";
import { Page, RelativeTime } from "./page";

/**
 * Administration › Assistant (REV-82; assistant 15): what the assistant got
 * wrong and what needs fixing, for global super admins. Picture view shows the
 * same list on plain pages to photograph for a coding agent.
 */
export const problemsPath = "/api/admin/assistant/problems";

type State = "open" | "fixed" | "dismissed";
interface Problem {
  number: string;
  type: string;
  wrong: string;
  needs_fixing: string;
  example: string;
  state: State;
  times: string;
  users: string;
  last_seen_at: string;
  came_back: string;
  fixed_at?: string;
  since_fix?: string;
  changed_at?: string;
  changed_by?: string | null;
  revision: string;
}
interface Meta {
  next_cursor: string | null;
  counts: Record<State | "came_back", string>;
  service: {
    state: "running" | "stopped" | "off";
    last_review_at: string | null;
  };
  build: string | null;
  model: string | null;
}

const VIEWS: [State, string][] = [
  ["open", "Open"],
  ["fixed", "Fixed"],
  ["dismissed", "Dismissed"],
];
const TYPES: Record<string, string> = {
  misunderstood: "Misunderstood request",
  wrong_answer: "Wrong answer",
  wrong_change: "Wrong change",
  missing_ability: "Missing ability",
  needless_question: "Needless question",
};
const SAID: Record<State, string> = {
  fixed: "Marked fixed. If it happens again, it comes back to Open.",
  dismissed: "Dismissed. It stays out of Open even if it happens again.",
  open: "Moved back to Open.",
};

const plural = (value: string, one: string, many = `${one}s`) =>
  `${count(value)} ${value === "1" ? one : many}`;

/** "5 December", with the year when it isn't this one or when asked for. */
function day(value: string | number, year = false) {
  const date = new Date(value);
  const other = date.getFullYear() !== new Date().getFullYear();
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(year || other ? { year: "numeric" } : {}),
  });
}

function cameBack(times: string) {
  if (times === "1") return "Came back";
  return times === "2" ? "Came back twice" : `Came back ${count(times)} times`;
}

function describeList(total: string, state: State, back: boolean) {
  const what = `${state} ${total === "1" ? "problem" : "problems"}`;
  return `${count(total)} ${what}${back ? " that came back" : ""}`;
}

export function AssistantProblems({ scope }: { scope: Scope }) {
  if (!scope.session.global_super_admin)
    return (
      <Page
        scope={scope}
        title="Assistant problems"
        crumbs={[{ label: "Administration" }]}
        className="adm-page"
      >
        <div className="panel adm-notice-panel">
          <p className="notice">
            Assistant problems need global administration access.
          </p>
        </div>
      </Page>
    );
  return <ProblemList scope={scope} />;
}

function ProblemList({ scope }: { scope: Scope }) {
  const [state, setState] = useState<State>("open");
  const [back, setBack] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [picture, setPicture] = useState(false);
  const table = useRef<HTMLDivElement>(null);
  const query = `state=${state}${back ? "&came_back=true" : ""}`;
  const result = useResource<Problem[]>(
    `${problemsPath}?${query}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    scope.onDenied,
    cursor ? 0 : scope.version,
  );
  // The counts and the service's state stay while another view loads.
  const [known, setKnown] = useState<Meta>();
  const meta = (result.data?.meta as Meta | undefined) ?? known;
  useEffect(() => {
    if (result.data?.meta) setKnown(result.data.meta as unknown as Meta);
  }, [result.data]);
  const rows = result.data?.data;
  const total = meta ? (back ? meta.counts.came_back : meta.counts[state]) : "";
  const reviewed = meta?.service.last_review_at;
  function show(next: State, returned: boolean) {
    setState(next);
    setBack(returned);
    setCursor(null);
    setSaid("");
  }
  function changed(next: State) {
    setSaid(SAID[next]);
    again();
    // The row leaves this view; the keyboard stays at the list.
    table.current?.focus();
  }
  // From the first page: a page cursor lives 15 minutes.
  function again() {
    setCursor(null);
    result.reload();
  }
  function stale() {
    setSaid("Its status was changed meanwhile. This is the list now.");
    again();
  }
  return (
    <Page
      scope={scope}
      title="Assistant problems"
      crumbs={[{ label: "Administration" }]}
      role="Global super admin"
      extra={
        <span className="adm-subtitle">
          What it got wrong and what needs fixing · shown only to global super
          admins
        </span>
      }
      className="adm-page"
      actions={
        <button
          type="button"
          className="btn"
          title="Large text on a plain page, to photograph for the coding agent"
          disabled={!rows?.length}
          onClick={() => setPicture(true)}
        >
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
            <path d="M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />
          </svg>
          Picture view
        </button>
      }
    >
      <ServiceBanner service={meta?.service} />
      <div className="adm-toolbar">
        <div className="seg" role="group" aria-label="Show problems">
          {VIEWS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={state === key}
              onClick={() => show(key, back)}
            >
              {label} {meta && <b>{count(meta.counts[key])}</b>}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`qv${back ? " qv-on" : ""}`}
          aria-pressed={back}
          onClick={() => show(state, !back)}
        >
          Came back
          {meta && (
            <span className="qv-count">{count(meta.counts.came_back)}</span>
          )}
        </button>
        <span className="adm-note" role="status">
          {said}
        </span>
        <span className="adm-spacer" />
        {meta && (
          <span className="ap-reviewed">
            {reviewed ? (
              <>
                Last chat reviewed <RelativeTime value={reviewed} />
              </>
            ) : (
              "No chat reviewed yet"
            )}
          </span>
        )}
      </div>
      {result.error ? (
        <div className="ap-failed">
          <div className="notice error" role="alert">
            The problems couldn’t be loaded. Try again in a moment.
          </div>
          <button type="button" className="btn" onClick={again}>
            Try again
          </button>
        </div>
      ) : null}
      <div className="panel table-panel">
        <div
          ref={table}
          role="table"
          tabIndex={-1}
          aria-label={`${VIEWS.find(([key]) => key === state)![1]} assistant problems`}
          className="table-body ap-table"
        >
          <div role="row" className="row head g-ap">
            <span role="columnheader">No.</span>
            <span role="columnheader">What was wrong</span>
            <span role="columnheader">What needs fixing</span>
            <span role="columnheader">Type</span>
            <span role="columnheader" className="ap-num">
              Times
            </span>
            <span role="columnheader" className="ap-num">
              Users
            </span>
            <span role="columnheader">Last seen</span>
            <span role="columnheader">
              <span className="sr-only">Actions</span>
            </span>
          </div>
          {rows?.map((problem) => (
            <ProblemRow
              key={problem.number}
              scope={scope}
              problem={problem}
              onChanged={changed}
              onStale={stale}
            />
          ))}
          {result.loading && !rows && (
            <p className="adm-empty-row" role="status">
              Loading problems…
            </p>
          )}
          {rows && !rows.length && (
            <p className="adm-empty-row">
              {back
                ? `None of the ${state} problems came back after a fix.`
                : state === "open"
                  ? "No open problems. New ones appear here as chats are reviewed."
                  : state === "fixed"
                    ? "Nothing is marked fixed yet."
                    : "Nothing is dismissed."}
            </p>
          )}
        </div>
        {rows && meta && (
          <div className="table-footer-bar">
            <span>
              <b>{describeList(total, state, back)}</b>
              {rows.length > 1 && " · most frequent first"}
            </span>
            {(cursor || meta.next_cursor) && (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-g"
                  disabled={!cursor || result.loading}
                  onClick={() => setCursor(null)}
                >
                  First page
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-g"
                  disabled={!meta.next_cursor || result.loading}
                  onClick={() => setCursor(meta.next_cursor)}
                >
                  Next page
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {picture && (
        <PictureView
          query={query}
          state={state}
          back={back}
          onDenied={scope.onDenied}
          onClose={() => setPicture(false)}
        />
      )}
    </Page>
  );
}

function ServiceBanner({ service }: { service?: Meta["service"] }) {
  if (!service || service.state === "running") return null;
  return (
    <div className="banner bn-warn" role="status">
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 4l9 16H3zM12 10v4M12 17v.5" />
      </svg>
      {service.state === "off" ? (
        <span>
          <b>The assistant isn’t set up in this Keep.</b> Chats aren’t being
          reviewed. This list still works.
        </span>
      ) : (
        <span>
          <b>Chats aren’t being reviewed.</b>{" "}
          {service.last_review_at ? (
            <>
              The last review was{" "}
              <RelativeTime value={service.last_review_at} />.
            </>
          ) : (
            "No chat has been reviewed yet."
          )}{" "}
          This list still works, and the waiting chats are reviewed when the
          service is back.
        </span>
      )}
    </div>
  );
}

function ProblemRow({
  scope,
  problem,
  onChanged,
  onStale,
}: {
  scope: Scope;
  problem: Problem;
  onChanged: (state: State) => void;
  onStale: () => void;
}) {
  const command = useCommand(scope.session.csrf_token, scope.onDenied);
  // After an unknown outcome the next click repeats this one, whatever its button.
  const [asked, setAsked] = useState<State>();
  const open = problem.state === "open";
  const returned = problem.came_back !== "0";
  async function set(state: State) {
    setAsked(state);
    const done = await command.execute<Problem>(
      `${problemsPath}/${problem.number}/state`,
      { state, expected_revision: problem.revision },
    );
    if (done) onChanged(state);
  }
  // Someone else, or the service, changed its status: show what it is now.
  const stale =
    command.error instanceof ApiError && command.error.status === 409;
  const told = useRef(onStale);
  told.current = onStale;
  useEffect(() => {
    if (stale) told.current();
  }, [stale]);
  const action = (state: State, label: string) => (
    <button
      type="button"
      className="ibtn"
      aria-label={`${label} #${problem.number}`}
      disabled={command.busy || (command.uncertain && state !== asked)}
      onClick={() => void set(state)}
    >
      {label}
    </button>
  );
  const by = problem.changed_by ? ` by ${problem.changed_by}` : "";
  return (
    <div role="row" className="row g-ap ap-row">
      <div role="cell" className="ap-cell">
        #{problem.number}
      </div>
      <div role="cell" className="ap-text">
        {problem.wrong}
        {(returned || !open) && (
          <div className="ap-meta">
            {returned && (
              <span className={`chip ${open ? "b-amber" : "b-neutral"}`}>
                {cameBack(problem.came_back)}
              </span>
            )}
            {open ? (
              <span>
                {plural(problem.since_fix ?? "0", "time")} since the fix
                {problem.fixed_at ? ` on ${day(problem.fixed_at)}` : ""}
              </span>
            ) : (
              <span>
                {problem.state === "fixed" ? "Marked fixed" : "Dismissed"}
                {by}
                {problem.changed_at ? ` on ${day(problem.changed_at)}` : ""}
              </span>
            )}
          </div>
        )}
        {!stale && <CommandFeedback command={{ ...command, busy: false }} />}
      </div>
      <div role="cell" className="ap-text ap-need">
        {problem.needs_fixing}
      </div>
      <div role="cell" className="ap-cell">
        {TYPES[problem.type] ?? problem.type}
      </div>
      <div role="cell" className="ap-cell ap-num">
        {count(problem.times)}
      </div>
      <div role="cell" className="ap-cell ap-num">
        {count(problem.users)}
      </div>
      <div role="cell" className="ap-cell">
        <RelativeTime value={problem.last_seen_at} />
      </div>
      <div role="cell" className="adm-row-actions">
        {open ? (
          <>
            {action("fixed", "Mark fixed")}
            {action("dismissed", "Dismiss")}
          </>
        ) : (
          action("open", "Reopen")
        )}
      </div>
    </div>
  );
}

/** Every entry of a filter, across the list's pages. */
async function everyProblem(query: string, signal: AbortSignal) {
  const problems = new Map<string, Problem>();
  let cursor: string | null = null;
  let meta: Meta;
  do {
    const page: Envelope<Problem[]> = await request<Problem[]>(
      `${problemsPath}?${query}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      { signal },
    );
    for (const problem of page.data) problems.set(problem.number, problem);
    meta = page.meta as unknown as Meta;
    cursor = meta.next_cursor;
  } while (cursor);
  return { problems: [...problems.values()], meta };
}

/**
 * The filter's entries on plain pages of large text, each page as many as fit
 * without scrolling. Always light: `.ap-pic` takes the light colours in
 * theme.css.
 */
function PictureView({
  query,
  state,
  back,
  onDenied,
  onClose,
}: {
  query: string;
  state: State;
  back: boolean;
  onDenied: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [loaded, setLoaded] = useState<{ problems: Problem[]; meta: Meta }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The first entry of each page; undefined while every entry is measured.
  const [starts, setStarts] = useState<number[]>();
  const [page, setPage] = useState(0);
  const denied = useRef(onDenied);
  denied.current = onDenied;
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    everyProblem(query, controller.signal).then(setLoaded, (error) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && [401, 403].includes(error.status))
        denied.current();
      setFailed(true);
    });
    return () => controller.abort();
  }, [query, attempt]);
  useEffect(() => {
    const measure = () => setStarts(undefined);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  useLayoutEffect(() => {
    if (starts || !loaded || !list.current) return;
    const room = list.current.clientHeight;
    const found: number[] = [];
    let used = 0;
    Array.from(list.current.children).forEach((item, index) => {
      const height = item.getBoundingClientRect().height;
      if (!found.length || used + height > room) {
        found.push(index);
        used = 0;
      }
      used += height;
    });
    setStarts(found);
    setPage((current) => Math.min(current, Math.max(0, found.length - 1)));
  }, [starts, loaded]);
  const problems = loaded?.problems ?? [];
  const shown = starts
    ? problems.slice(starts[page], starts[page + 1])
    : problems;
  const pages = starts?.length ?? 1;
  const about = [
    loaded?.meta.build && `Keep API build ${loaded.meta.build}`,
    loaded?.meta.model && `model ${loaded.meta.model}`,
  ].filter(Boolean);
  return (
    <dialog
      ref={dialog}
      className="ap-pic"
      aria-label="Picture view"
      onClose={onClose}
    >
      <header className="ap-pic-head">
        <h1>
          Keep assistant
          {loaded && `: ${describeList(String(problems.length), state, back)}`}
        </h1>
        {loaded && (
          <>
            {/* While measuring, the widest it can get: the header's height is
                part of what is measured. */}
            <span>
              Page {starts ? page + 1 : problems.length} of{" "}
              {starts ? starts.length : problems.length}
            </span>
            <span>{day(Date.now(), true)}</span>
            {about.length > 0 && <span>{about.join(", ")}</span>}
          </>
        )}
      </header>
      <p className="ap-pic-lead">
        Each entry says what was wrong and what needs fixing, not how to fix it.
        Names in the examples are made up.
      </p>
      {failed ? (
        <p className="ap-pic-note" role="alert">
          The problems couldn’t be loaded.{" "}
          <button
            type="button"
            className="btn"
            onClick={() => setAttempt(attempt + 1)}
          >
            Try again
          </button>
        </p>
      ) : !loaded ? (
        <p className="ap-pic-note" role="status">
          Loading problems…
        </p>
      ) : null}
      <ol ref={list} className="ap-pic-list">
        {shown.map((problem) => (
          <li key={problem.number} className="ap-pic-item">
            <b className="ap-pic-no">#{problem.number}</b>
            <div>
              <p>
                <b>Wrong:</b> {problem.wrong}
              </p>
              <p>
                <b>Needs fixing:</b> {problem.needs_fixing}
              </p>
              <p>
                <b>Example:</b> {problem.example}
              </p>
              <p className="ap-pic-facts">
                {[
                  TYPES[problem.type] ?? problem.type,
                  `${plural(problem.times, "time")}, ${plural(problem.users, "user")}`,
                  `last seen ${day(problem.last_seen_at, true)}`,
                  ...(problem.state === "open" &&
                  problem.came_back !== "0" &&
                  problem.fixed_at
                    ? [
                        `${cameBack(problem.came_back).toLowerCase()}, last fixed on ${day(problem.fixed_at)}`,
                      ]
                    : []),
                ].join(" · ")}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <footer className="ap-pic-foot">
        <button
          type="button"
          className="btn"
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          Previous page
        </button>
        <button
          type="button"
          className="btn"
          disabled={page >= pages - 1}
          onClick={() => setPage(page + 1)}
        >
          Next page
        </button>
        <span className="adm-spacer" />
        <button
          type="button"
          className="btn"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </footer>
    </dialog>
  );
}
