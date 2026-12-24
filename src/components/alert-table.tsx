"use client";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  alertSubtitle,
  alertTitle,
  ApiError,
  display,
  environmentLabel,
  providerLabel,
  RecordData,
  request,
  tenantPath,
} from "@/lib/api";
import { alertOperatorLabel } from "@/lib/alert-operator";
import { useCommand } from "@/lib/hooks";
import {
  alertVocabulary,
  currentAlertColumns,
  DEFAULT_SORT,
  fieldLabel,
  type SortItem,
} from "@/lib/preset-choices";
import type { Scope } from "./workspace";
import { useApprovedRows, type ChangedField } from "./assistant/context";
import {
  DismissalValue,
  DismissDialog,
  dismissedUntil,
  SuppressedChip,
} from "./dismiss-dialog";
import { DirectoryPicker } from "./directory-picker";
import { ErrorNotice, Menu, dots } from "./ui";
import {
  AlertStatus,
  NavLink,
  personLabel,
  RelativeTime,
  Severity,
} from "./page";

/**
 * Transient quick views (reference S02/S05); never saved into a preset.
 * REV-43 drops the former Active view; every severity and status view
 * carries a colored dot. REV-45 adds Assigned to me for the signed-in user.
 * REV-77: Global (v1) offers Error/Major/Warning, other tenants
 * Critical/High/Warning; `quickViewsFor` picks the tenant's views.
 * REV-86 makes them multi-select (see `composeCel`).
 */
export const QUICK_VIEWS = [
  { key: "all", label: "All", cel: "" },
  { key: "critical", label: "Critical", cel: 'severity == "critical"' },
  { key: "error", label: "Error", cel: 'severity == "error"' },
  { key: "high", label: "High", cel: 'severity == "high"' },
  { key: "major", label: "Major", cel: 'severity == "major"' },
  { key: "warning", label: "Warning", cel: 'severity == "warning"' },
  { key: "firing", label: "Firing", cel: 'display_status == "firing"' },
  {
    key: "acknowledged",
    label: "Acknowledged",
    cel: 'display_status == "acknowledged"',
  },
  { key: "resolved", label: "Resolved", cel: 'status == "resolved"' },
  {
    key: "mine",
    label: "Assigned to me",
    cel: (me: string) => `assignee_id == ${JSON.stringify(me)}`,
  },
] as const;
export type QuickViewKey = (typeof QUICK_VIEWS)[number]["key"];
/** The selected quick views in bar order; empty means All (REV-86). */
export type QuickSelection = readonly Exclude<QuickViewKey, "all">[];
const SEVERITY_VIEWS = new Set<string>([
  "critical",
  "error",
  "high",
  "major",
  "warning",
]);
/** The bar's groups, which its dividers separate: severity, status, assignee. */
const viewGroup = (key: QuickViewKey) =>
  SEVERITY_VIEWS.has(key) ? "severity" : key === "mine" ? "assignee" : "status";
/** The quick views shown in a tenant of `kind`, in bar order. */
export function quickViewsFor(kind: string | undefined) {
  const severities = alertVocabulary(kind).severities;
  return QUICK_VIEWS.filter(
    (view) => !SEVERITY_VIEWS.has(view.key) || severities.includes(view.key),
  );
}

/**
 * The applied CEL narrowed by the selected quick views (REV-86): views of one
 * group joined with OR, each group ANDed onto `base`, in bar order whatever
 * the order of clicks. `me` is the signed-in principal ID, used by Assigned
 * to me.
 */
export function composeCel(
  base: string,
  selection: QuickSelection,
  me: string,
) {
  const groups = new Map<string, string[]>();
  for (const view of QUICK_VIEWS) {
    if (view.key === "all" || !selection.includes(view.key)) continue;
    const cel = typeof view.cel === "function" ? view.cel(me) : view.cel;
    const group = viewGroup(view.key);
    groups.set(group, [...(groups.get(group) ?? []), cel]);
  }
  if (!groups.size) return base;
  const parts = [...groups.values()].map((cels) =>
    cels.length === 1 ? cels[0] : cels.map((cel) => `(${cel})`).join(" || "),
  );
  return [base, ...parts].map((part) => `(${part})`).join(" && ");
}

/**
 * The selection after pressing `key`: All clears it (REV-86); any other view
 * is added, or removed when it was selected (REV-45).
 */
export function toggleQuickView(
  selection: QuickSelection,
  key: QuickViewKey,
): QuickSelection {
  if (key === "all") return [];
  const next = selection.includes(key)
    ? selection.filter((item) => item !== key)
    : [...selection, key];
  return QUICK_VIEWS.flatMap((view) =>
    view.key !== "all" && next.includes(view.key) ? [view.key] : [],
  );
}

/** The selected views' labels, such as "Critical, Firing"; empty for All. */
export function quickViewLabel(selection: QuickSelection) {
  return QUICK_VIEWS.filter(
    (view) => view.key !== "all" && selection.includes(view.key),
  )
    .map((view) => view.label)
    .join(", ");
}

/**
 * Fetch exact quick-view totals and the hidden-suppression difference in one batch.
 */
export function useQuickViewCounts(
  scope: Scope,
  base: string | null,
  includeSuppressed: boolean,
  q: string,
  version: string,
) {
  const key = JSON.stringify([scope.tenant.id, base, includeSuppressed, q]);
  const [state, setState] = useState<{
    key: string;
    counts: Partial<Record<QuickViewKey, string>>;
    hidden?: string;
  }>({ key: "", counts: {} });
  const current = useRef(scope);
  current.current = scope;
  const trigger = useRef<() => void>(() => {});
  useEffect(() => {
    if (base === null) return;
    let stopped = false,
      busy = false,
      pending = false;
    async function run() {
      if (stopped || document.visibilityState !== "visible") return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      try {
        // Each view counts on its own, whatever is selected (REV-86).
        const queries = quickViewsFor(current.current.tenant.kind).map(
          (view) => ({
            id: view.key,
            cel: composeCel(
              base!,
              view.key === "all" ? [] : [view.key],
              current.current.session.principal.id,
            ),
            q,
            include_suppressed: includeSuppressed,
          }),
        );
        if (!includeSuppressed)
          queries.push({
            id: "including_suppressed" as QuickViewKey,
            cel: base!,
            q,
            include_suppressed: true,
          });
        const result = await request<{ counts: Record<string, string> }>(
          `${tenantPath(current.current.tenant.id)}/alerts/counts`,
          {
            method: "POST",
            csrf: current.current.session.csrf_token,
            body: { queries },
            signal: AbortSignal.timeout(15000),
          },
        );
        if (stopped) return;
        const counts = result.data.counts ?? {};
        const valid = (value: unknown): value is string =>
          typeof value === "string" && /^\d+$/.test(value);
        const all = counts.all,
          including = counts.including_suppressed;
        const hidden =
          !includeSuppressed &&
          valid(all) &&
          valid(including) &&
          BigInt(including) > BigInt(all)
            ? (BigInt(including) - BigInt(all)).toString()
            : undefined;
        setState({
          key,
          counts: Object.fromEntries(
            Object.entries(counts).filter(([, v]) => valid(v)),
          ),
          hidden,
        });
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && [401, 403].includes(error.status))
          current.current.onDenied();
        setState({ key, counts: {} });
      } finally {
        busy = false;
        if (pending && !stopped) {
          pending = false;
          void run();
        }
      }
    }
    trigger.current = () => void run();
    return () => {
      stopped = true;
      trigger.current = () => {};
    };
  }, [key]);
  useEffect(() => trigger.current(), [key, version]);
  return state.key === key ? state : { key, counts: {}, hidden: undefined };
}

export function QuickViews({
  kind,
  value,
  onChange,
  counts,
  hidden,
  includeSuppressed,
  onIncludeSuppressed,
  disabled,
  actions,
}: {
  /** Tenant kind; Global shows the v1 severity views (REV-77). */
  kind: string;
  value: QuickSelection;
  onChange: (value: QuickSelection) => void;
  counts?: Partial<Record<QuickViewKey, string>>;
  hidden?: string;
  includeSuppressed: boolean;
  onIncludeSuppressed: (value: boolean) => void;
  disabled?: boolean;
  /** View controls, such as Group by, placed before Include suppressed. */
  actions?: ReactNode;
}) {
  return (
    <div className="quick-view-bar">
      <div
        role="group"
        aria-label="Quick views, not saved"
        title="Quick views are not saved"
        className="quick-view-group"
      >
        {quickViewsFor(kind).map((view) => {
          const on =
            view.key === "all" ? value.length === 0 : value.includes(view.key);
          return (
            <Fragment key={view.key}>
              {(view.key === "firing" || view.key === "mine") && (
                <span className="qv-div" aria-hidden="true" />
              )}
              <button
                type="button"
                className={`qv ${on ? "qv-on" : ""}`}
                aria-pressed={on}
                aria-label={view.label}
                disabled={disabled}
                // Several views can be on (REV-86); pressing one again turns it
                // off, and with none left All is on (REV-45).
                onClick={() => onChange(toggleQuickView(value, view.key))}
              >
                {view.key !== "all" && view.key !== "mine" && (
                  <span
                    className={`qv-dot qv-${view.key}`}
                    aria-hidden="true"
                  />
                )}
                {view.label}
                {counts?.[view.key] !== undefined && (
                  <span className="qv-count">
                    {BigInt(counts[view.key]!).toLocaleString()}
                  </span>
                )}
              </button>
            </Fragment>
          );
        })}
      </div>
      {/* One right-aligned cluster, so Include suppressed stays beside the view controls. */}
      <div className="quick-view-end">
        {actions && (
          <>
            <div className="quick-view-actions">{actions}</div>
            <span className="qv-div" aria-hidden="true" />
          </>
        )}
        <label className="plain">
          <input
            type="checkbox"
            checked={includeSuppressed}
            disabled={disabled}
            onChange={(event) => onIncludeSuppressed(event.target.checked)}
          />
          Include suppressed
        </label>
        {!includeSuppressed && hidden && (
          <span className="chip chip-supp">
            {BigInt(hidden).toLocaleString()} hidden
          </span>
        )}
      </div>
    </div>
  );
}

export type RowCommand = (
  row: RecordData,
  kind: AlertCommandKind,
  value: string | DismissalValue | null,
) => Promise<boolean> | void;
export type AlertCommandKind = "set_status" | "set_assignee" | "set_dismissal";

/** Saved columns whose cells the assistant can mark as changed (REV-79). */
const CHANGED_FIELDS: Record<string, ChangedField | undefined> = {
  display_status: "status",
  status: "status",
  assignee_id: "owner",
};

/** One saved-column cell, shared with alert table panels (REV-63). */
export function AlertField({
  field,
  row,
  scope,
}: {
  field: string;
  row: RecordData;
  scope: Scope;
}) {
  const value = row[field];
  if (field === "severity") return <Severity value={value} plain />;
  if (field === "display_status" || field === "status")
    return (
      <AlertStatus value={row.status} assigneeId={row.assignee_id} plain />
    );
  if (field === "assignee_id")
    return personLabel(scope, value, row.assignee_display_name);
  if (field === "operator") return alertOperatorLabel(row);
  if (field === "provider") return providerLabel(value);
  if (field === "environment") return environmentLabel(value);
  if (
    [
      "timestamp",
      "last_received_at",
      "time_created",
      "first_received_at",
      "opened_at",
      "resolved_at",
    ].includes(field)
  )
    return <RelativeTime value={value} className="ago" />;
  if (field === "active_incident_id" && typeof value === "string")
    return (
      <NavLink
        scope={scope}
        className="chip chip-inc"
        href={`/tenants/${scope.tenant.id}/incidents/${value}`}
      >
        {display(row.active_incident_title ?? value)}
      </NavLink>
    );
  return display(value);
}

/** Resized column widths in pixels, by field. */
type ColumnWidths = Readonly<Record<string, number>>;
const MIN_COLUMN_WIDTH = 64;
const COLUMN_KEY_STEP = 16;

function createColumnWidths() {
  let widths: ColumnWidths = {};
  const listeners = new Set<() => void>();
  return {
    get: () => widths,
    set(next: ColumnWidths) {
      widths = { ...widths, ...next };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type ColumnWidthStore = ReturnType<typeof createColumnWidths>;

/**
 * Column widths for one page's alert tables. They last while the page is open
 * and are never saved (preset operations 4). A store instead of page state,
 * so that dragging a column re-renders no rows.
 */
export function useColumnWidths(): ColumnWidthStore {
  return useState(createColumnWidths)[0];
}
/** For tables whose columns can't be resized; never written to. */
const DEFAULT_WIDTHS = createColumnWidths();

interface GridColumn {
  field: string;
  minimum: number;
  /** Shares the row's spare width until the table is resized. */
  fills: boolean;
}

/**
 * The table element. It holds the rows' column sizes in CSS variables. Once a
 * column is resized every column has a width of its own. One that was not on
 * screen then, such as a field that was grouped, keeps its default and fills
 * the row; otherwise the space left over goes before the actions, which stay
 * at the row's right edge.
 */
function AlertGrid({
  store,
  columns,
  controlsWidth,
  sized,
  className,
  ...props
}: {
  store: ColumnWidthStore;
  columns: GridColumn[];
  /** The actions column's width; 0 without one. */
  controlsWidth: number;
  /** Set the column sizes even when none is resized. */
  sized: boolean;
} & ComponentProps<"div">) {
  const widths = useSyncExternalStore(store.subscribe, store.get, store.get);
  const spare = columns.some(({ field, fills }) => fills && !widths[field]);
  const tracks = columns.map(({ field, minimum, fills }) =>
    widths[field] || !fills
      ? `${widths[field] ?? minimum}px`
      : `minmax(${minimum}px, 1fr)`,
  );
  if (controlsWidth)
    tracks.push(
      spare ? `${controlsWidth}px` : `minmax(${controlsWidth}px, 1fr)`,
    );
  const minWidth = columns.reduce(
    (total, { field, minimum }) => total + (widths[field] ?? minimum) + 14,
    54 + (controlsWidth && controlsWidth + 14),
  );
  const set = sized || columns.some(({ field }) => widths[field]);
  return (
    <div
      role="table"
      {...props}
      className={`table-body alert-results ${set ? "g-set" : ""} ${className ?? ""}`}
      style={
        {
          "--alert-tracks": `18px ${tracks.join(" ")}`,
          "--alert-min-width": `${minWidth}px`,
          "--alert-actions": `${controlsWidth + 14}px`,
        } as CSSProperties
      }
    />
  );
}

/** The drawn width of every resizable column in the handle's table. */
function drawnWidths(handle: HTMLElement): ColumnWidths {
  const cells = handle
    .closest("[role=row]")!
    .querySelectorAll<HTMLElement>("[data-column]");
  return Object.fromEntries(
    Array.from(cells, (cell) => [
      cell.dataset.column!,
      cell.getBoundingClientRect().width,
    ]),
  );
}

/**
 * The handle on a heading's right edge: drag it, or focus it and press the
 * left and right arrow keys. Resizing sets every column's width, so the other
 * columns stay as they are instead of sharing the difference.
 */
function ColumnResizer({
  field,
  label,
  store,
}: {
  field: string;
  label: string;
  store: ColumnWidthStore;
}) {
  // Unset until a column of the table is resized.
  const width: number | undefined = useSyncExternalStore(
    store.subscribe,
    store.get,
    store.get,
  )[field];
  const drag = useRef<{ x: number; widths: ColumnWidths } | null>(null);
  const resize = (from: ColumnWidths, by: number) =>
    store.set({
      ...from,
      [field]: Math.max(MIN_COLUMN_WIDTH, Math.round(from[field] + by)),
    });
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuenow={width === undefined ? undefined : Math.round(width)}
      tabIndex={0}
      className="col-resize"
      onFocus={(event) => {
        // The layout decides an untouched column's width, so read it here.
        if (width === undefined)
          event.currentTarget.setAttribute(
            "aria-valuenow",
            String(Math.round(drawnWidths(event.currentTarget)[field])),
          );
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          x: event.clientX,
          widths: drawnWidths(event.currentTarget),
        };
      }}
      onPointerMove={(event) => {
        if (drag.current)
          resize(drag.current.widths, event.clientX - drag.current.x);
      }}
      onLostPointerCapture={() => (drag.current = null)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resize(
          drawnWidths(event.currentTarget),
          event.key === "ArrowLeft" ? -COLUMN_KEY_STEP : COLUMN_KEY_STEP,
        );
      }}
    />
  );
}

function ColumnHeading({
  field,
  label = fieldLabel(field),
  sort,
  sortFields,
  onSort,
  store,
}: {
  field: string;
  label?: string;
  sort: SortItem[];
  /** The tenant's sortable fields (REV-77). */
  sortFields: string[];
  onSort?: (field: string) => void;
  /** Makes the column resizable. */
  store?: ColumnWidthStore;
}) {
  const sortField = field === "last_received_at" ? "timestamp" : field;
  const index = sort.findIndex((item) => item.field === sortField);
  const direction = index < 0 ? undefined : sort[index].direction;
  const text = `${label}${direction ? ` ${direction === "asc" ? "↑" : "↓"}${sort.length > 1 ? index + 1 : ""}` : ""}`;
  const sortable =
    onSort &&
    (sortFields.includes(sortField) ||
      [
        "first_received_at",
        "occurrence_number",
        "opened_at",
        "resolved_at",
      ].includes(sortField));
  return (
    <span
      role="columnheader"
      data-column={store && field}
      // Keeps the handle's name out of the heading's.
      aria-label={store && text}
      aria-sort={
        index === 0
          ? direction === "asc"
            ? "ascending"
            : "descending"
          : undefined
      }
    >
      {sortable ? (
        <button
          type="button"
          className="alert-sort-heading"
          onClick={() => onSort(sortField)}
          title="Sort ascending, descending, then restore regular order"
        >
          {text}
        </button>
      ) : (
        <span className="alert-heading-text">{text}</span>
      )}
      {store && <ColumnResizer field={field} label={label} store={store} />}
    </span>
  );
}

/**
 * Explicit columns render in their configured order, including preset defaults.
 * Without columns, use the compact alert grid. `narrow` hides row actions.
 * Rows show severity and status as colored text and times relative to now;
 * the ⋯ menu holds assignment and resolution (REV-43). In grouped results
 * (REV-44) `hide` drops the grouped field's column and `label` names the group.
 * Status and owner cells carry `data-field`; `changed` marks the ones the
 * assistant changed with the user's approval just now (REV-79). A row search
 * returns from before such a change shows the approved values instead.
 * With `widths` the columns can be resized; the page that holds it can share
 * it between tables.
 */
export function AlertTable({
  scope,
  rows: searched,
  selection,
  onSelectionChange,
  onRowCommand,
  onLinkIncident,
  command,
  busy,
  narrow,
  columns,
  sort = DEFAULT_SORT,
  onSort,
  hide,
  label = "Alerts",
  selectAllLabel = "Select all on this page",
  changed,
  widths,
}: {
  scope: Scope;
  rows: RecordData[];
  selection?: Map<string, string>;
  onSelectionChange?: (next: Map<string, string>) => void;
  onRowCommand?: RowCommand;
  /** Opens Link to incident for the row (REV-48). */
  onLinkIncident?: (row: RecordData) => void;
  /** The caller's command state, shown inside the dismiss dialog. */
  command?: { error?: unknown; uncertain: boolean; busy: boolean };
  busy?: boolean;
  narrow?: boolean;
  columns?: string[];
  sort?: SortItem[];
  onSort?: (field: string) => void;
  hide?: string | string[];
  label?: string;
  selectAllLabel?: string;
  changed?: (id: string, field: ChangedField) => boolean;
  widths?: ColumnWidthStore;
}) {
  // Selection and row commands take the approved revision too.
  const rows = useApprovedRows(searched);
  const latest = useRef({ rows, onSelectionChange });
  latest.current = { rows, onSelectionChange };
  const drag = useRef<{
    start: string;
    base: Map<string, string>;
    adding: boolean;
    active: boolean;
  } | null>(null);
  const swallowClick = useRef(false);
  const stopDrag = useRef<() => void>(() => {});
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState<RecordData | null>(null);
  useEffect(() => () => stopDrag.current(), []);
  const sortFields = alertVocabulary(scope.tenant.kind).sortFields;
  const hidden = hide === undefined ? [] : Array.isArray(hide) ? hide : [hide];
  if (columns) {
    columns = currentAlertColumns(columns, scope.tenant.kind);
    const kept = columns.filter((field) => !hidden.includes(field));
    if (kept.length) columns = kept;
  }
  const shown = (field: string) =>
    columns !== undefined || !hidden.includes(field);
  const needsOpen = Boolean(columns && !columns.includes("message"));
  const showControls = needsOpen || (!narrow && scope.tenant.role !== "view");
  const grid = columns
    ? "g-custom"
    : narrow
      ? "g-narrow"
      : `g-full ${showControls ? "" : "g-full-no-actions"}`;
  const controlsWidth = needsOpen ? 196 : 48;
  // The default grid's columns; a hidden field drops out.
  const gridColumns: GridColumn[] = columns
    ? columns.map((field) => ({
        field,
        minimum: field === "message" ? 280 : 146,
        fills: true,
      }))
    : [
        { field: "severity", minimum: 96, fills: false },
        { field: "message", minimum: showControls ? 178 : 192, fills: true },
        { field: "display_status", minimum: 128, fills: false },
        { field: "timestamp", minimum: 132, fills: false },
        ...(narrow
          ? []
          : [
              { field: "assignee_id", minimum: 150, fills: false },
              { field: "active_incident_id", minimum: 168, fills: false },
            ]),
      ].filter(({ field }) => !hidden.includes(field));
  const heading = (field: string) => ({
    field,
    sort,
    sortFields,
    store: widths,
  });
  const mark = (id: string, field: ChangedField, content: React.ReactNode) =>
    changed?.(id, field) ? (
      <span
        className="cell-chg"
        title="Changed by you via the assistant just now"
      >
        {content}
      </span>
    ) : (
      content
    );
  const selectable = Boolean(selection && onSelectionChange);
  const actions = Boolean(onRowCommand) && scope.tenant.role !== "view";
  const allSelected =
    rows.length > 0 && rows.every((row) => selection?.has(row.id));
  function toggle(row: RecordData) {
    if (!selection || !onSelectionChange) return;
    const next = new Map(selection);
    if (next.has(row.id)) next.delete(row.id);
    else if (next.size < 100) next.set(row.id, row.revision);
    onSelectionChange(next);
  }
  /**
   * Press on a row and drag over others to select them until release: the
   * rows between the pressed row and the one under the pointer follow the
   * pressed row's state (select, or deselect when it was already selected).
   */
  function pressRow(event: ReactPointerEvent<HTMLDivElement>) {
    if (
      !selectable ||
      busy ||
      event.pointerType !== "mouse" ||
      event.button !== 0
    )
      return;
    const target = event.target as Element;
    if (target.closest("input, button, [role=menuitem], [role=columnheader]"))
      return;
    const id = target.closest<HTMLElement>("[data-alert-id]")?.dataset.alertId;
    if (!id) return;
    drag.current = {
      start: id,
      base: new Map(selection),
      adding: !selection!.has(id),
      active: false,
    };
    const end = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      stopDrag.current = () => {};
      const wasActive = drag.current?.active;
      drag.current = null;
      setDragging(false);
      // The click that follows a drag must not open the alert under the pointer.
      if (wasActive) setTimeout(() => (swallowClick.current = false), 0);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    stopDrag.current = end;
  }
  function dragOver(event: ReactPointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state) return;
    if ((event.buttons & 1) === 0) return stopDrag.current();
    const id = (event.target as Element).closest<HTMLElement>("[data-alert-id]")
      ?.dataset.alertId;
    if (!id || (id === state.start && !state.active)) return;
    const { rows: current, onSelectionChange: change } = latest.current;
    const from = current.findIndex((item) => item.id === state.start);
    const to = current.findIndex((item) => item.id === id);
    if (from < 0 || to < 0 || !change) return;
    if (!state.active) {
      state.active = true;
      swallowClick.current = true;
      setDragging(true);
    }
    window.getSelection()?.removeAllRanges();
    const next = new Map(state.base);
    const step = to >= from ? 1 : -1;
    for (let index = from; index !== to + step; index += step) {
      const item = current[index];
      if (!state.adding) next.delete(item.id);
      else if (next.size < 100) next.set(item.id, item.revision);
    }
    change(next);
  }
  return (
    <AlertGrid
      store={widths ?? DEFAULT_WIDTHS}
      columns={gridColumns}
      controlsWidth={showControls ? controlsWidth : 0}
      sized={Boolean(columns) || hidden.length > 0}
      aria-label={label}
      className={dragging ? "alert-dragging" : ""}
      onPointerDown={pressRow}
      onPointerMove={dragOver}
      onDragStart={(event) => {
        if (drag.current) event.preventDefault();
      }}
      onClickCapture={(event) => {
        if (!swallowClick.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div role="row" className={`row head ${grid}`}>
        <span role="columnheader">
          {selectable ? (
            <input
              type="checkbox"
              aria-label={selectAllLabel}
              checked={allSelected}
              disabled={busy}
              onChange={(event) => {
                const next = new Map(selection);
                for (const row of rows) {
                  if (event.target.checked) {
                    if (next.size < 100) next.set(row.id, row.revision);
                  } else next.delete(row.id);
                }
                onSelectionChange!(next);
              }}
            />
          ) : (
            <span className="sr-only">Selection</span>
          )}
        </span>
        {columns ? (
          columns.map((field) => (
            <ColumnHeading key={field} {...heading(field)} onSort={onSort} />
          ))
        ) : (
          <>
            {shown("severity") && (
              <ColumnHeading {...heading("severity")} onSort={onSort} />
            )}
            <ColumnHeading {...heading("message")} label="Alert" />
            {shown("display_status") && (
              <ColumnHeading {...heading("display_status")} onSort={onSort} />
            )}
            <ColumnHeading {...heading("timestamp")} onSort={onSort} />
            {!narrow && (
              <>
                {shown("assignee_id") && (
                  <ColumnHeading
                    {...heading("assignee_id")}
                    label="Ownership"
                    onSort={onSort}
                  />
                )}
                {shown("active_incident_id") && (
                  <ColumnHeading
                    {...heading("active_incident_id")}
                    label="Incident"
                  />
                )}
              </>
            )}
          </>
        )}
        {showControls && (
          <span role="columnheader" className="alert-actions-cell">
            <span className="sr-only">Actions</span>
          </span>
        )}
      </div>
      {rows.map((row) => {
        const title = alertTitle(row);
        const subtitle = alertSubtitle(row);
        const selected = selection?.has(row.id) ?? false;
        const resolved = row.status === "resolved";
        const mine = row.assignee_id === scope.session.principal.id;
        const assignee = personLabel(
          scope,
          row.assignee_id,
          row.assignee_display_name,
        );
        return (
          <div
            role="row"
            key={row.id}
            data-alert-id={row.id}
            className={`row arow alert-link-row ${grid} ${resolved ? "r-res" : ""} ${selected ? "r-sel" : ""}`}
          >
            <span role="cell">
              {selectable && (
                <input
                  type="checkbox"
                  aria-label={`Select ${title}`}
                  checked={selected}
                  disabled={busy}
                  onChange={() => toggle(row)}
                />
              )}
            </span>
            {columns ? (
              columns.map((field) => (
                <span
                  role="cell"
                  className={field === "message" ? "alert-cell" : "cell"}
                  key={field}
                  data-field={CHANGED_FIELDS[field]}
                >
                  {field === "message" ? (
                    <>
                      <span className="alert-title">
                        <NavLink
                          scope={scope}
                          className="msg alert-row-link"
                          href={`/tenants/${scope.tenant.id}/alerts/${row.id}`}
                          aria-label={`Open ${title}`}
                        >
                          {title}
                        </NavLink>
                        <SuppressedChip alert={row} />
                      </span>
                      {subtitle && (
                        <span className="alert-sub">{subtitle}</span>
                      )}
                    </>
                  ) : CHANGED_FIELDS[field] ? (
                    mark(
                      row.id,
                      CHANGED_FIELDS[field]!,
                      <AlertField field={field} row={row} scope={scope} />,
                    )
                  ) : (
                    <AlertField field={field} row={row} scope={scope} />
                  )}
                </span>
              ))
            ) : (
              <>
                {shown("severity") && (
                  <span role="cell" className="cell">
                    <Severity value={row.severity} plain />
                  </span>
                )}
                <span role="cell" className="alert-cell">
                  <span className="alert-title">
                    <NavLink
                      scope={scope}
                      className="msg alert-row-link"
                      href={`/tenants/${scope.tenant.id}/alerts/${row.id}`}
                      aria-label={`Open ${title}`}
                    >
                      {title}
                    </NavLink>
                    <SuppressedChip alert={row} />
                  </span>
                  {subtitle && <span className="alert-sub">{subtitle}</span>}
                </span>
                {shown("display_status") && (
                  <span role="cell" className="cell" data-field="status">
                    {mark(
                      row.id,
                      "status",
                      <AlertStatus
                        value={row.status}
                        assigneeId={row.assignee_id}
                        plain
                      />,
                    )}
                  </span>
                )}
                <span role="cell" className="cell">
                  <RelativeTime value={row.timestamp} className="ago" />
                </span>
                {!narrow && (
                  <>
                    {shown("assignee_id") && (
                      <span
                        role="cell"
                        className="owner-cell"
                        data-field="owner"
                      >
                        <span className="cell" style={{ fontSize: 13 }}>
                          {mark(row.id, "owner", assignee)}
                        </span>
                      </span>
                    )}
                    {shown("active_incident_id") && (
                      <span role="cell" style={{ minWidth: 0 }}>
                        {typeof row.active_incident_id === "string" && (
                          <NavLink
                            scope={scope}
                            className="chip chip-inc"
                            href={`/tenants/${scope.tenant.id}/incidents/${row.active_incident_id}`}
                            title={display(
                              row.active_incident_title ?? "Linked incident",
                            )}
                          >
                            {display(
                              row.active_incident_title ?? "Linked incident",
                            )}
                          </NavLink>
                        )}
                      </span>
                    )}
                  </>
                )}
              </>
            )}
            {showControls && (
              <span
                role="cell"
                className={`alert-actions-cell ${needsOpen ? "alert-cell" : "acts"}`}
              >
                {needsOpen && (
                  <>
                    <NavLink
                      scope={scope}
                      className="lnk alert-row-link"
                      href={`/tenants/${scope.tenant.id}/alerts/${row.id}`}
                      aria-label={`Open ${title}`}
                    >
                      Open alert
                    </NavLink>
                    <SuppressedChip alert={row} />
                  </>
                )}
                {actions && !narrow && (
                  <Menu
                    label={`Actions for ${title}`}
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
                            onRowCommand!(
                              row,
                              "set_assignee",
                              mine ? null : scope.session.principal.id,
                            );
                          }}
                        >
                          {mine ? "Unassign" : "Assign to me"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="menu-item"
                          disabled={busy}
                          onClick={() => {
                            close();
                            onRowCommand!(
                              row,
                              "set_status",
                              resolved ? "firing" : "resolved",
                            );
                          }}
                        >
                          {resolved ? "Reopen" : "Resolve"}
                        </button>
                        {onLinkIncident && (
                          <button
                            type="button"
                            role="menuitem"
                            className="menu-item"
                            disabled={busy}
                            onClick={() => {
                              close();
                              onLinkIncident(row);
                            }}
                          >
                            Link to incident
                          </button>
                        )}
                        {dismissedUntil(row) ? (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              className="menu-item"
                              disabled={busy}
                              onClick={() => {
                                close();
                                setDismissing(row);
                              }}
                            >
                              Change dismissal
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="menu-item"
                              disabled={busy}
                              onClick={() => {
                                close();
                                void onRowCommand!(row, "set_dismissal", null);
                              }}
                            >
                              Undismiss
                            </button>
                          </>
                        ) : (
                          !resolved && (
                            <button
                              type="button"
                              role="menuitem"
                              className="menu-item"
                              disabled={busy}
                              onClick={() => {
                                close();
                                setDismissing(row);
                              }}
                            >
                              Dismiss
                            </button>
                          )
                        )}
                      </>
                    )}
                  </Menu>
                )}
              </span>
            )}
          </div>
        );
      })}
      {dismissing && onRowCommand && (
        <DismissDialog
          alert={dismissing}
          command={command ?? { busy: Boolean(busy), uncertain: false }}
          onClose={() => setDismissing(null)}
          onSubmit={async (value) =>
            (await onRowCommand(dismissing, "set_dismissal", value)) === true
          }
        />
      )}
    </AlertGrid>
  );
}

/**
 * Floating bulk bar (reference S05): resolve, assign to me or
 * assign to a chosen user, applied atomically to at most 100 selected alerts.
 */
export function BulkBar({
  scope,
  selection,
  onDone,
  onClear,
}: {
  scope: Scope;
  selection: Map<string, string>;
  onDone: () => void;
  onClear: () => void;
}) {
  const command = useCommand(scope.session.csrf_token, scope.onDenied);
  const [picking, setPicking] = useState(false);
  if (!selection.size || scope.tenant.role === "view") return null;
  async function apply(
    kind: "set_status" | "set_assignee",
    value: string | null,
  ) {
    const result = await command.execute(
      `${tenantPath(scope.tenant.id)}/alerts/bulk-commands`,
      {
        kind,
        value,
        items: Array.from(selection, ([alert_id, expected_revision]) => ({
          alert_id,
          expected_revision,
        })),
      },
    );
    if (result) {
      setPicking(false);
      onDone();
    }
  }
  return (
    <div className="bulkbar-wrap">
      {(command.error || command.uncertain) && (
        <div className="bulkbar-feedback">
          <ErrorNotice error={command.error} />
          {command.uncertain && (
            <p className="notice" role="status">
              The outcome is uncertain. Retry repeats the original command.
            </p>
          )}
        </div>
      )}
      {picking && (
        <div className="bulkbar-picker panel">
          <div className="ad-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={command.busy || command.uncertain}
              onClick={() =>
                void apply("set_assignee", scope.session.principal.id)
              }
            >
              Assign to me
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={command.busy || command.uncertain}
              onClick={() => void apply("set_assignee", null)}
            >
              Unassign
            </button>
          </div>
          <DirectoryPicker
            endpoint={`${tenantPath(scope.tenant.id)}/assignees`}
            label="Assign selected alerts to"
            disabled={command.busy || command.uncertain}
            onDenied={scope.onDenied}
            onChoose={(principal) => void apply("set_assignee", principal.id)}
          />
        </div>
      )}
      <div role="toolbar" aria-label="Bulk actions" className="bulkbar">
        <strong>{selection.size} selected</strong>
        <button
          type="button"
          className="btn btn-sm"
          disabled={command.busy}
          onClick={() => void apply("set_status", "resolved")}
        >
          Resolve
        </button>
        <button
          type="button"
          className="btn btn-sm"
          aria-expanded={picking}
          disabled={command.busy}
          onClick={() => setPicking(!picking)}
        >
          Assign…
        </button>
        <span className="bulkbar-sep" aria-hidden="true" />
        <button
          type="button"
          className="btn btn-sm btn-g"
          disabled={command.busy}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
