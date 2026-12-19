"use client";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  request,
  tenantPath,
  type Envelope,
  type RecordData,
} from "./api";
import { useResource } from "./hooks";
import { useSearchResource } from "./search-resource";

// Keep one result page and at most the dashboard's 24 selected references.
export function usePresetChoices(
  path: string | null,
  selectedIds: string[],
  onDenied: () => void,
  version: number,
) {
  const [name, setName] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const selectedKey = JSON.stringify(
    [...new Set(selectedIds.filter(Boolean))].sort(),
  );
  const selectionScope = `${path}:${selectedKey}:${version}:${refresh}`;
  const [selected, setSelected] = useState<{
    scope: string;
    rows: RecordData[];
    error?: unknown;
  }>({ scope: selectionScope, rows: [] });
  const denied = useRef(onDenied);
  denied.current = onDenied;
  const query = new URLSearchParams({ limit: "200", name });
  if (cursor) query.set("cursor", cursor);
  const page = useResource<RecordData[]>(
    path ? `${path}?${query}` : null,
    onDenied,
    version + refresh,
  );
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const ids = JSON.parse(selectedKey) as string[];
    void Promise.all(
      ids.map(async (id) => {
        try {
          const result = (
            await request<RecordData>(`${path}/${encodeURIComponent(id)}`, {
              signal: controller.signal,
            })
          ).data;
          if (result?.id !== id || typeof result.revision !== "string")
            throw new ApiError(
              502,
              "invalid_response",
              "Preset details are unavailable.",
            );
          return result;
        } catch (error) {
          // An absent reference stays visible by ID in the draft but cannot preview.
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        }
      }),
    ).then(
      (rows) => {
        if (!controller.signal.aborted)
          setSelected({
            scope: selectionScope,
            rows: rows.filter((row) => row !== null),
          });
      },
      (error) => {
        if (!controller.signal.aborted) {
          setSelected({ scope: selectionScope, rows: [], error });
          if (error instanceof ApiError && [401, 403].includes(error.status))
            denied.current();
        }
      },
    );
    return () => controller.abort();
  }, [path, selectedKey, selectionScope]);
  const resolved = selected.scope === selectionScope ? selected : undefined;
  const rows = new Map<string, RecordData>();
  for (const row of [...(page.data?.data ?? []), ...(resolved?.rows ?? [])])
    rows.set(row.id, row);
  return {
    rows: [...rows.values()],
    error: page.error ?? resolved?.error,
    loading: page.loading,
    cursor,
    nextCursor: page.data?.next_cursor,
    next: () => setCursor(page.data?.next_cursor ?? null),
    restart: () => {
      setCursor(null);
      setRefresh((value) => value + 1);
    },
    search: (value: string) => {
      setName(value);
      setCursor(null);
    },
  };
}

/** Preset definition vocabulary shared by the preset and dashboard screens. */
export interface SortItem {
  field: string;
  direction: string;
}
export const DEFAULT_COLUMNS = [
  "severity",
  "display_status",
  "message",
  "application",
  "component",
  "timestamp",
  "assignee_id",
];
export const DEFAULT_SORT: SortItem[] = [
  { field: "timestamp", direction: "desc" },
];
export const SELECTABLE_COLUMNS = [
  "severity",
  "message",
  "display_status",
  "application",
  "component",
  "node_name",
  "site",
  "environment",
  "operator",
  "provider",
  "timestamp",
  "time_created",
  "assignee_id",
  "suppressed",
  "impact",
  "active_incident_id",
];
export const SORT_FIELDS = [
  "timestamp",
  "severity",
  "status",
  "name",
  "environment",
  "application",
  "component",
  "node_name",
  "site",
  "operator",
  "time_created",
  "assignee_id",
];
/**
 * Alert field vocabulary for one tenant (REV-77). The fixed Global tenant holds
 * only native v1 alerts, stored as sent: `object` instead of `component` and
 * severities error/major/warning; v1 has no name, site, environment (REV-85)
 * or impact. Specific tenants hold only v2 alerts and keep the v2 lists.
 */
export interface AlertVocabulary {
  defaultColumns: string[];
  selectableColumns: string[];
  sortFields: string[];
  /** Group-by fields, in menu order; a subset of alert-groups' GROUP_FIELDS. */
  groupFields: string[];
  /** Severity quick views, in bar order; their CEL is `severity == "<key>"`. */
  severities: string[];
}
const V1_ABSENT = new Set([
  "component",
  "site",
  "impact",
  "name",
  "environment",
]);
const v1 = (fields: string[]) =>
  fields
    .map((field) => (field === "component" ? "object" : field))
    .filter((field) => !V1_ABSENT.has(field));
const V2_GROUP_FIELDS = [
  "severity",
  "display_status",
  "name",
  "environment",
  "application",
  "component",
  "node_name",
  "site",
  "assignee_id",
  "active_incident_id",
];
const V2_VOCABULARY: AlertVocabulary = {
  defaultColumns: DEFAULT_COLUMNS,
  selectableColumns: SELECTABLE_COLUMNS,
  sortFields: SORT_FIELDS,
  groupFields: V2_GROUP_FIELDS,
  severities: ["critical", "high", "warning"],
};
const V1_VOCABULARY: AlertVocabulary = {
  defaultColumns: v1(DEFAULT_COLUMNS),
  selectableColumns: v1(SELECTABLE_COLUMNS),
  sortFields: v1(SORT_FIELDS),
  groupFields: v1(V2_GROUP_FIELDS),
  severities: ["error", "major", "warning"],
};
/** `kind` is the tenant kind (`Tenant.kind`); "global" selects the v1 lists. */
export function alertVocabulary(kind: string | undefined): AlertVocabulary {
  return kind === "global" ? V1_VOCABULARY : V2_VOCABULARY;
}
export function nextQuickSort(
  current: SortItem | null,
  field: string,
): SortItem | null {
  if (current?.field !== field) return { field, direction: "asc" };
  if (current.direction === "asc") return { field, direction: "desc" };
  return null;
}
/** Fields offered by the editor's "Insert field" chips (reference S06). */
export const INSERT_FIELDS = [
  "name",
  "application",
  "component",
  "node_name",
  "site",
  "environment",
  "severity",
  "status",
  "display_status",
  "suppressed",
  "assignee_id",
  "operator",
  "provider",
  "impact",
  "message",
];
const LABELS: Record<string, string> = {
  severity: "Severity",
  // The title column shows the alert name with its message (REV-54).
  message: "Alert",
  name: "Alert name",
  status: "Lifecycle",
  display_status: "Status",
  application: "Application",
  component: "Component",
  object: "Object",
  node_name: "Node",
  site: "Site",
  environment: "Environment",
  operator: "Operator",
  provider: "Provider",
  alert_rule_url: "Alert rule",
  timestamp: "Last received",
  last_received_at: "Last received",
  time_created: "Created",
  first_received_at: "First received",
  acknowledged: "Legacy acknowledgement",
  assignee_id: "Assignee",
  suppressed: "Suppressed",
  impact: "Impact",
  active_incident_id: "Incident",
  opened_at: "Opened",
  resolved_at: "Resolved",
};
export function fieldLabel(field: string) {
  return LABELS[field] ?? field.replaceAll("_", " ");
}

/**
 * Adapt legacy columns in the current view; stored revisions stay untouched.
 * In Global (`kind` "global") a saved `component` column shows v1 `object`
 * (REV-77).
 */
export function currentAlertColumns(columns: string[], kind?: string) {
  const visible = columns
    .filter((field) => !["acknowledged_by", "acknowledged_at"].includes(field))
    .map((field) =>
      ["status", "acknowledged"].includes(field)
        ? "display_status"
        : kind === "global" && field === "component"
          ? "object"
          : field,
    );
  return visible.length ? [...new Set(visible)] : ["display_status"];
}
const TIME_FIELDS = new Set([
  "timestamp",
  "last_received_at",
  "time_created",
  "first_received_at",
  "opened_at",
  "resolved_at",
]);
export function directionLabel(field: string, direction: string) {
  if (TIME_FIELDS.has(field))
    return direction === "desc" ? "Newest first" : "Oldest first";
  return direction === "desc" ? "Descending" : "Ascending";
}
export function sortItems(value: unknown): SortItem[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is SortItem =>
          Boolean(item) &&
          typeof item.field === "string" &&
          typeof item.direction === "string",
      )
    : [];
}
/** "Last received ↓" or "Severity ↓, then last received ↓". */
export function sortSummary(value: unknown) {
  const items = sortItems(value);
  if (!items.length) return "Default order";
  return items
    .map((item, index) => {
      const label = fieldLabel(item.field);
      return `${index ? label.toLowerCase() : label} ${item.direction === "desc" ? "↓" : "↑"}`;
    })
    .join(", then ");
}
/** "Severity, then last received, newest first" (reference S07). */
export function sortSentence(value: unknown) {
  const items = sortItems(value);
  if (!items.length) return "Default order";
  return items
    .map((item, index) => {
      const label = fieldLabel(item.field);
      return `${index ? label.toLowerCase() : label}, ${directionLabel(item.field, item.direction).toLowerCase()}`;
    })
    .join(", then ");
}
export function columnsSummary(value: unknown) {
  return Array.isArray(value) && value.length
    ? value.map((column) => fieldLabel(String(column))).join(", ")
    : "None";
}

export type CelTokenKind = "k" | "s" | "o" | "n" | "t";
/** Lightweight CEL tokenizer for read-only syntax colouring. */
export function celTokens(
  source: string,
): { text: string; kind: CelTokenKind }[] {
  const tokens: { text: string; kind: CelTokenKind }[] = [];
  const pattern =
    /("(?:[^"\\n]|\.)*"?|'(?:[^'\\n]|\.)*'?)|(\b(?:\d+(?:\.\d+)?|true|false|null)\b)|(&&|\|\||==|!=|<=|>=|[<>!?:+\-*/%]|\bin\b)|([A-Za-z_][A-Za-z0-9_]*)/g;
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last)
      tokens.push({ text: source.slice(last, index), kind: "t" });
    const [text, string, literal, operator, identifier] = match;
    let kind: CelTokenKind = "t";
    if (string) kind = "s";
    else if (literal) kind = "n";
    else if (operator) kind = "o";
    else if (identifier) {
      const next = source.slice(index + text.length).match(/^\s*\(/);
      kind = next ? "t" : "k";
    }
    tokens.push({ text, kind });
    last = index + text.length;
  }
  if (last < source.length)
    tokens.push({ text: source.slice(last), kind: "t" });
  return tokens;
}

/** Browser display timezone as "Asia/Jerusalem (UTC+03:00)". */
export function timezoneLabel() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let offset = "";
  try {
    offset =
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        timeZoneName: "longOffset",
      })
        .formatToParts(new Date())
        .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    offset = "";
  }
  offset = offset === "GMT" ? "UTC+00:00" : offset.replace("GMT", "UTC");
  return offset ? `${zone} (${offset})` : zone;
}

/**
 * POST presets/preview for a saved preset (preset_id + expected_revision) or a
 * candidate definition (cel + sort + columns). Keeps the previous successful
 * page while a new request runs so the table can show it as stale.
 */
export function usePresetPreview(
  tenantId: string,
  csrf: string,
  onDenied: () => void,
  body: Record<string, unknown> | null,
  refresh: string | number = 0,
) {
  const state = useSearchResource(
    body ? `${tenantPath(tenantId)}/presets/preview` : null,
    csrf,
    onDenied,
    body ?? undefined,
    refresh,
  );
  const serialized = body ? JSON.stringify(body) : null;
  return {
    key: serialized,
    resultKey: state.dataKey ? JSON.parse(state.dataKey)[1] : undefined,
    result: state.data,
    error: state.error,
    loading: state.loading,
  };
}

/** Exact decimal total of one candidate/saved preview, or undefined. */
export async function previewTotal(
  tenantId: string,
  csrf: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
) {
  const result = await request<{ counts: Record<string, string> }>(
    `${tenantPath(tenantId)}/alerts/counts`,
    {
      method: "POST",
      csrf,
      body: {
        queries: [
          {
            id: "total",
            cel: body.cel ?? "true",
            q: body.q ?? "",
            include_suppressed: body.include_suppressed ?? false,
          },
        ],
      },
      signal,
    },
  );
  const total = result.data.counts?.total;
  return typeof total === "string" && /^\d+$/.test(total) ? total : undefined;
}
