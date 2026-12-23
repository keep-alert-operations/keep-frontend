"use client";
import { useEffect, useRef, useState } from "react";
import { ApiError, display, message, RecordData, tenantPath } from "@/lib/api";
import { useCommand, useResource } from "@/lib/hooks";
import type { Scope } from "./workspace";
import { ErrorNotice } from "./ui";
import { Severity } from "./page";
import { IncidentStatus } from "./incident-list";
import { IncidentSeverityField } from "./incident-severity";

type Mode = "existing" | "new";

/**
 * The alert's own text as a valid incident title (incident operations 2). It
 * also fits the Title field, which counts an emoji as two characters.
 */
function startingTitle(alert: RecordData): string {
  const text = alert.name ?? alert.message ?? alert.application;
  if (typeof text !== "string") return "";
  const line = text.replace(/[\u0000-\u001f\u2028\u2029]+/g, " ").trim();
  if (line.length <= 200) return line;
  let cut = "";
  for (const point of line) {
    if (cut.length + point.length > 199) break;
    cut += point;
  }
  return `${cut}…`;
}

/** The newer of the opened row and a later read of the same alert. */
function newest(opened: RecordData, read?: RecordData): RecordData {
  if (!read) return opened;
  const revision = (row: RecordData) =>
    /^\d+$/.test(String(row.revision)) ? BigInt(String(row.revision)) : 0n;
  return revision(read) >= revision(opened) ? read : opened;
}

/**
 * Link one alert to an incident from the alert itself: the alert page and the
 * alert row menu. The incident is an active one (REV-48) or a new one created
 * with the alert in it (REV-90). An alert another active incident owns is
 * moved there explicitly instead, since ordinary Link never steals an alert.
 */
export function LinkIncidentDialog({
  scope,
  alert: opened,
  onDone,
  onClose,
}: {
  scope: Scope;
  alert: RecordData;
  onDone: () => void;
  onClose: () => void;
}) {
  const prefix = tenantPath(scope.tenant.id);
  const [mode, setMode] = useState<Mode>("existing");
  const creating = mode === "new";
  // Creating met a conflict this many times. The row can be older than the
  // alert, so each one reads the alert and its owner again.
  const [conflicts, setConflicts] = useState(0);
  const reread = useResource<RecordData>(
    conflicts ? `${prefix}/alerts/${opened.id}` : null,
    scope.onDenied,
    conflicts,
  );
  const alert = newest(opened, reread.data?.data);
  const owner =
    typeof alert.active_incident_id === "string"
      ? alert.active_incident_id
      : null;
  const [q, setQ] = useState(""),
    [query, setQuery] = useState(""),
    [cursor, setCursor] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ id: string; revision: string }>();
  const [title, setTitle] = useState(() => startingTitle(opened)),
    [description, setDescription] = useState(""),
    [severity, setSeverity] = useState("");
  const [missing, setMissing] = useState({ title: false, severity: false });
  const params = new URLSearchParams({ view: "active", q: query, limit: "50" });
  if (cursor) params.set("cursor", cursor);
  const incidents = useResource<RecordData[]>(
    `${prefix}/incidents?${params}`,
    scope.onDenied,
  );
  // A move carries the owning incident's revision as well.
  const source = useResource<RecordData>(
    owner ? `${prefix}/incidents/${owner}` : null,
    scope.onDenied,
    conflicts,
  );
  const command = useCommand(scope.session.csrf_token, scope.onDenied);
  const [sentFrom, setSentFrom] = useState<Mode>();
  const locked = command.busy || command.uncertain;
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    dialog.current?.querySelector<HTMLElement>("#link-inc-q")?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !locked) onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [locked, onClose]);
  // The empty list's button disappears when it opens the form.
  const focusTitle = useRef(false);
  useEffect(() => {
    if (!focusTitle.current) return;
    focusTitle.current = false;
    dialog.current?.querySelector<HTMLElement>("#link-inc-name")?.focus();
  }, [mode]);
  useEffect(() => {
    if (
      sentFrom === "new" &&
      command.error instanceof ApiError &&
      command.error.status === 409
    )
      setConflicts((value) => value + 1);
  }, [command.error, sentFrom]);
  const text = display(
    alert.name ?? alert.message ?? alert.application ?? alert.id,
  );
  const ownerTitle = display(
    source.data?.data.title ??
      alert.active_incident_title ??
      "another incident",
  );
  const moving = owner !== null;
  const checking =
    (conflicts > 0 && reread.loading) ||
    (moving && (source.loading || !source.data?.data.revision));
  const unread = reread.error ?? source.error;
  function readAgain() {
    if (reread.error) reread.reload();
    if (source.error) source.reload();
    // The button disappears with the error.
    dialog.current?.querySelector<HTMLElement>("#link-inc-name")?.focus();
  }
  function finish(result: unknown) {
    if (!result) return;
    onDone();
    onClose();
  }
  async function submit() {
    if (!chosen) return;
    setSentFrom("existing");
    finish(
      moving
        ? await command.execute(`${prefix}/incidents/move-alerts`, {
            source_id: owner,
            destination_id: chosen.id,
            source_revision: source.data?.data.revision,
            destination_revision: chosen.revision,
            alert_ids: [alert.id],
          })
        : await command.execute(
            `${prefix}/incidents/${chosen.id}/alerts/link`,
            {
              expected_revision: chosen.revision,
              alert_ids: [alert.id],
            },
          ),
    );
  }
  async function create() {
    const absent = { title: !title.trim(), severity: !severity };
    setMissing(absent);
    if (absent.title || absent.severity) return;
    setSentFrom("new");
    const body = { title, description, severity, alert_ids: [alert.id] };
    finish(
      moving
        ? await command.execute(`${prefix}/incidents/move-to-new`, {
            ...body,
            source_id: owner,
            source_revision: source.data?.data.revision,
          })
        : await command.execute(`${prefix}/incidents`, body),
    );
  }
  const rows = incidents.data?.data ?? [];
  const alertSeverity = typeof alert.severity === "string" && alert.severity;
  return (
    <div
      className="dlg-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !locked) onClose();
      }}
    >
      <div
        ref={dialog}
        className="dlg link-inc-dlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="link-inc-title"
        aria-describedby="link-inc-help"
      >
        <h2 id="link-inc-title">Link to incident</h2>
        <div className="seg" role="group" aria-label="Which incident">
          <button
            type="button"
            aria-pressed={!creating}
            disabled={locked}
            onClick={() => setMode("existing")}
          >
            Existing incident
          </button>
          <button
            type="button"
            aria-pressed={creating}
            disabled={locked}
            onClick={() => setMode("new")}
          >
            New incident
          </button>
        </div>
        <p id="link-inc-help">
          {moving ? (
            <>
              <b>{text}</b> is linked to <b>{ownerTitle}</b>. An alert belongs
              to one active incident, so{" "}
              {creating ? "creating a new one" : "choosing another"} moves it
              there.
            </>
          ) : (
            <>
              {creating ? (
                <>
                  Creates an incident with <b>{text}</b> linked to it.
                </>
              ) : (
                <>
                  Choose an active incident for <b>{text}</b>.
                </>
              )}{" "}
              Linking does not change the alert&apos;s status, assignment or
              suppression.
            </>
          )}
        </p>
        {creating ? (
          <form
            id="link-inc-new"
            className="link-inc-panel"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            {unread ? (
              <div className="link-inc-failed">
                <ErrorNotice error={unread} />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={locked}
                  onClick={readAgain}
                >
                  Try again
                </button>
              </div>
            ) : null}
            <div className="f">
              <label className="lbl" htmlFor="link-inc-name">
                Title
              </label>
              <input
                id="link-inc-name"
                className="inp"
                value={title}
                maxLength={200}
                disabled={locked}
                aria-invalid={missing.title}
                aria-describedby={
                  missing.title ? "link-inc-name-error" : undefined
                }
                onChange={(event) => {
                  setTitle(event.target.value);
                  setMissing((value) => ({ ...value, title: false }));
                }}
              />
              {missing.title && (
                <span
                  id="link-inc-name-error"
                  className="inc-field-error"
                  role="alert"
                >
                  Enter a title.
                </span>
              )}
            </div>
            <div className="f link-inc-desc">
              <label className="lbl" htmlFor="link-inc-description">
                Description <span className="inc-optional">(optional)</span>
              </label>
              <textarea
                id="link-inc-description"
                className="inp"
                rows={3}
                value={description}
                maxLength={10000}
                disabled={locked}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <IncidentSeverityField
              id="link-inc-severity"
              value={severity}
              hint={
                alertSeverity
                  ? `The alert is ${alertSeverity[0].toUpperCase()}${alertSeverity.slice(1)}.`
                  : undefined
              }
              missing={missing.severity}
              disabled={locked}
              onChange={(value) => {
                setSeverity(value);
                setMissing((current) => ({ ...current, severity: false }));
              }}
            />
          </form>
        ) : (
          <div className="link-inc-panel">
            <form
              className="inc-member-search"
              onSubmit={(event) => {
                event.preventDefault();
                setQuery(q);
                setCursor(null);
              }}
            >
              <label className="sr-only" htmlFor="link-inc-q">
                Find active incidents
              </label>
              <input
                id="link-inc-q"
                className="inp grow"
                value={q}
                placeholder="Find active incidents"
                maxLength={256}
                onChange={(event) => setQ(event.target.value)}
              />
              <button className="btn btn-sm">Search</button>
            </form>
            <ErrorNotice error={incidents.error ?? source.error} />
            <div
              className="link-inc-list"
              role="radiogroup"
              aria-label="Active incidents"
            >
              {rows.map((row) => {
                const here = row.id === owner;
                const name = display(row.title);
                return (
                  <label
                    key={row.id}
                    className={`link-inc-row ${chosen?.id === row.id ? "r-sel" : ""} ${here ? "link-inc-here" : ""}`}
                  >
                    <input
                      type="radio"
                      name="link-inc-choice"
                      value={row.id}
                      aria-label={name}
                      checked={chosen?.id === row.id}
                      disabled={here || locked}
                      onChange={() =>
                        setChosen({ id: row.id, revision: row.revision })
                      }
                    />
                    <Severity value={row.severity} plain />
                    <span className="link-inc-title">{name}</span>
                    {here ? (
                      <span className="chip chip-inc">Linked here</span>
                    ) : (
                      <IncidentStatus value={row.status} />
                    )}
                  </label>
                );
              })}
              {incidents.loading && !incidents.data && (
                <p className="inc-table-state" role="status">
                  Loading active incidents…
                </p>
              )}
              {incidents.data && !rows.length && (
                <div className="link-inc-none">
                  <p>
                    {query
                      ? "No active incidents match."
                      : "No active incidents."}
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={locked}
                    onClick={() => {
                      focusTitle.current = true;
                      setMode("new");
                    }}
                  >
                    New incident
                  </button>
                </div>
              )}
            </div>
            {(cursor || incidents.data?.next_cursor) && (
              <div className="inc-member-bar">
                <span className="grow" />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!cursor}
                  onClick={() => setCursor(null)}
                >
                  First incidents
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!incidents.data?.next_cursor}
                  onClick={() => setCursor(incidents.data?.next_cursor ?? null)}
                >
                  Next incidents
                </button>
              </div>
            )}
          </div>
        )}
        {command.uncertain ? (
          <p className="banner bn-warn" role="status">
            The outcome is uncertain. Retry repeats the original command and
            values.
          </p>
        ) : command.error && sentFrom === mode ? (
          <p className="banner bn-err" role="alert">
            {message(command.error)}
          </p>
        ) : null}
        <div className="dlg-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={locked}
            onClick={onClose}
          >
            Cancel
          </button>
          {creating ? (
            <button
              key="create"
              type="submit"
              form="link-inc-new"
              className="btn btn-sm btn-p"
              disabled={command.busy || (checking && !command.uncertain)}
            >
              {command.uncertain
                ? "Retry original command"
                : moving
                  ? "Create and move"
                  : "Create and link"}
            </button>
          ) : (
            <button
              key="link"
              type="button"
              className="btn btn-sm btn-p"
              disabled={command.busy || !chosen || checking}
              onClick={() => void submit()}
            >
              {command.uncertain
                ? "Retry original command"
                : moving
                  ? "Move to incident"
                  : "Link to incident"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
