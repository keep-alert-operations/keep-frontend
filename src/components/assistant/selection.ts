"use client";
/**
 * The alerts ticked in a list, as the assistant uses them (REV-80; assistant 4
 * and 6): the panel sends their IDs with each message, and an approved change
 * keeps them selected while they still match the list.
 */
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { RecordData, request, tenantPath } from "@/lib/api";
import { celForAlerts } from "@/lib/assistant";
import { DEFAULT_SORT, alertVocabulary } from "@/lib/preset-choices";
import type { Scope } from "../workspace";
import {
  useAssistantReports,
  useAssistantView,
  type Revisions,
} from "./context";

/** Alert ID to the revision its next change expects. */
type Selection = Map<string, string>;
/** What the list shows: its whole filter, quick view included. */
interface ListFilter {
  cel: string;
  q: string;
  include_suppressed: boolean;
}
interface Check {
  ids: string[];
  until: number;
  /** The index position that is sure to hold the approved change. */
  target?: bigint;
  busy?: boolean;
  again?: boolean;
}
/** How long an approval waits for the index before it leaves the selection. */
const CHECK_MS = 30000;

const whole = (value: unknown) =>
  typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : undefined;

function raised(selection: Selection, revisions: Revisions) {
  let next = selection;
  for (const [id, revision] of selection) {
    const known = whole(revision),
      current = whole(revisions[id]);
    if (known === undefined || current === undefined || current <= known)
      continue;
    if (next === selection) next = new Map(selection);
    next.set(id, revisions[id]);
  }
  return next;
}

/** Tells the panel which alerts are ticked. View access can't change them, so
 * a viewer's ticks stay in the list. */
export function useReportedSelection(scope: Scope, selection: Selection) {
  const { reportSelection } = useAssistantReports();
  const canChange = scope.tenant.role !== "view";
  useEffect(() => {
    reportSelection(canChange ? [...selection.keys()] : []);
  }, [reportSelection, canChange, selection]);
  useEffect(() => () => reportSelection([]), [reportSelection]);
}

/**
 * After an approval or an Undo, the selected alerts take their new revisions,
 * so the next bulk action doesn't conflict, and those that no longer match the
 * list leave the selection. Search trails a change by seconds, so alerts leave
 * only on an answer that includes it; a failed search drops nothing.
 */
export function useSelectionAfterApproval(
  scope: Scope,
  filter: ListFilter,
  selection: Selection,
  setSelection: Dispatch<SetStateAction<Selection>>,
) {
  const { approvals, revisions } = useAssistantView();
  // Also when the selection changes: a row ticked again before the list
  // rereads still carries its old revision.
  useEffect(() => {
    setSelection((current) => raised(current, revisions));
  }, [revisions, selection, setSelection]);

  const check = useRef<Check | undefined>(undefined);
  async function run() {
    const current = check.current;
    if (!current) return;
    if (current.busy) {
      current.again = true;
      return;
    }
    if (Date.now() > current.until) {
      check.current = undefined;
      return;
    }
    current.busy = true;
    current.again = false;
    const page = await request<RecordData[]>(
      `${tenantPath(scope.tenant.id)}/presets/preview`,
      {
        method: "POST",
        csrf: scope.session.csrf_token,
        body: {
          cel: celForAlerts(filter.cel, current.ids),
          sort: DEFAULT_SORT,
          columns: alertVocabulary(scope.tenant.kind).defaultColumns,
          q: filter.q,
          include_suppressed: filter.include_suppressed,
          limit: current.ids.length,
        },
        signal: AbortSignal.timeout(15000),
      },
    ).catch(() => undefined);
    current.busy = false;
    // Another approval, filter or page took over while this one was asking.
    if (check.current !== current) return;
    const meta = page?.meta as
      | {
          watermark?: { searchable_seq?: unknown };
          observed?: { committed_seq?: unknown };
        }
      | undefined;
    const searched = whole(meta?.watermark?.searchable_seq);
    current.target ??= whole(meta?.observed?.committed_seq);
    if (
      Array.isArray(page?.data) &&
      searched !== undefined &&
      current.target !== undefined &&
      searched >= current.target
    ) {
      check.current = undefined;
      const matching = new Set(page.data.map((row) => row.id));
      const gone = current.ids.filter((id) => !matching.has(id));
      if (gone.length)
        setSelection((value) => {
          const next = new Map(value);
          for (const id of gone) next.delete(id);
          return next;
        });
    } else if (current.again) void run();
  }

  const key = JSON.stringify([
    scope.tenant.id,
    filter.cel,
    filter.q,
    filter.include_suppressed,
  ]);
  useEffect(
    () => () => {
      check.current = undefined;
    },
    [key],
  );
  const seen = useRef(approvals);
  useEffect(() => {
    if (seen.current !== approvals) {
      seen.current = approvals;
      check.current = selection.size
        ? { ids: [...selection.keys()], until: Date.now() + CHECK_MS }
        : undefined;
    }
    void run();
    // The live version changes when the index catches up.
  }, [approvals, scope.version]);
}
