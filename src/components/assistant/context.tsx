"use client";
/**
 * Shared assistant state (REV-79; assistant 2): the panel's open and docked
 * state, what the user is looking at and has selected (REV-80), "Show in Feed"
 * requests and what the last approval changed. Workspace owns it above the
 * tenant key, so it follows the user between screens; tenant-specific parts
 * reset on switch.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Session, Tenant } from "@/lib/api";
import {
  readStatus,
  type AssistantStatus,
  type ContextSection,
  type FeedView,
  type Proposal,
  type ScreenContext,
} from "@/lib/assistant";
import { rumAssistant } from "@/lib/rum";

/** The Feed's applied view, reported while the Feed is on screen. */
export interface FeedReport {
  view: FeedView;
  /** "Feed" or "Feed · Critical". */
  label: string;
  total?: string;
}
export interface FeedRequest {
  nonce: number;
  tenantId: string;
  cel: string;
  include_suppressed: boolean;
}
export type ChangedField = "status" | "owner";
export interface Highlights {
  cells: Map<string, Set<ChangedField>>;
  until: number;
}

interface Reports {
  reportTitle: (title: string | undefined) => void;
  reportFeed: (report: FeedReport | undefined) => void;
  /** The IDs of the alerts ticked in the list on screen. */
  reportSelection: (ids: string[]) => void;
  consumeFeedRequest: (nonce: number) => void;
}
/** Alert IDs with their current revision. */
export type Revisions = Record<string, string>;
export interface AssistantView {
  /** The panel is docked on the right and the page is narrower. */
  docked: boolean;
  feedRequest?: FeedRequest;
  highlights?: Highlights;
  /** Counts approvals in this tenant; alert lists reread when it changes. */
  approvals: number;
  /** The selected alerts' revisions right after the last approval. */
  revisions: Revisions;
}

const NONE: string[] = [];
const NO_REVISIONS: Revisions = {};

const ReportsContext = createContext<Reports>({
  reportTitle: () => {},
  reportFeed: () => {},
  reportSelection: () => {},
  consumeFeedRequest: () => {},
});
const ViewContext = createContext<AssistantView>({
  docked: false,
  approvals: 0,
  revisions: NO_REVISIONS,
});

export function useAssistantReports() {
  return useContext(ReportsContext);
}
export function useAssistantView() {
  return useContext(ViewContext);
}
/** A page reports its title so the panel can say what it sees. */
export function useScreenTitle(title: string | undefined) {
  const { reportTitle } = useAssistantReports();
  useEffect(() => {
    reportTitle(title);
    return () => reportTitle(undefined);
  }, [reportTitle, title]);
}

const WIDE = "(min-width: 1180px)";
function subscribeWide(listener: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const readWide = () => window.matchMedia(WIDE).matches;

const SECTIONS: Record<string, ContextSection> = {
  alerts: "alerts",
  incidents: "incidents",
  presets: "presets",
  dashboards: "dashboards",
  "correlation-rules": "rules",
  maintenance: "maintenance",
  reports: "reports",
  operators: "admin",
  permissions: "admin",
  audit: "admin",
  integrations: "admin",
  platform: "admin",
};
const ID_FIELDS: Record<string, keyof ScreenContext> = {
  alerts: "alert_id",
  incidents: "incident_id",
  presets: "preset_id",
  dashboards: "dashboard_id",
  "correlation-rules": "rule_id",
  maintenance: "window_id",
};
const NAMES: Record<string, [string, string]> = {
  alerts: ["Feed", "Alert"],
  incidents: ["Incidents", "Incident"],
  presets: ["Presets", "Preset"],
  dashboards: ["Dashboards", "Dashboard"],
  "correlation-rules": ["Correlation rules", "Rule"],
  maintenance: ["Maintenance", "Maintenance window"],
  reports: ["Reports", "Reports"],
};

export interface Screen {
  section: string;
  hasId: boolean;
  label: string;
  detail?: string;
  /** How many alerts are ticked; their IDs are in the context. */
  selected: number;
  context: ScreenContext;
}

function describeScreen(
  section: string,
  id: string | undefined,
  title: string | undefined,
  feed: FeedReport | undefined,
  selection: string[],
): Screen {
  const contextSection = SECTIONS[section] ?? "other";
  // "Loading dashboard…" and similar placeholders aren't names.
  if (title?.endsWith("…")) title = undefined;
  const objectId = id && id !== "new" ? id : undefined;
  const context: ScreenContext = { section: contextSection };
  const selected = selection.length;
  if (selected) context.selected_alert_ids = selection;
  const field = ID_FIELDS[section];
  if (objectId && field)
    (context as unknown as Record<string, unknown>)[field] = objectId;
  const [plural, singular] = NAMES[section] ?? [
    contextSection === "admin" ? "Administration" : (title ?? "Keep"),
    "",
  ];
  if (section === "alerts" && !id) {
    if (feed) context.feed = feed.view;
    const total =
      feed?.total && /^\d+$/.test(feed.total) ? BigInt(feed.total) : undefined;
    return {
      section,
      hasId: false,
      label: feed?.label ?? "Feed",
      // Two numbers side by side would compete; the selected count wins.
      detail:
        total === undefined || selected
          ? undefined
          : `(${total.toLocaleString()} alert${total === BigInt(1) ? "" : "s"})`,
      selected,
      context,
    };
  }
  const label =
    objectId && singular && title && title !== singular
      ? `${singular} · ${title}`
      : (title ?? (objectId && singular ? singular : plural));
  return { section, hasId: Boolean(objectId), label, selected, context };
}

export interface AssistantController {
  enabled: boolean;
  status?: AssistantStatus;
  open: boolean;
  docked: boolean;
  /** The panel should show the tenant's chats first (after a tenant switch). */
  startWithHistory: boolean;
  /** Changes whenever the panel should move focus to its composer. */
  focusRequest: number;
  screen: Screen;
  tenant?: Tenant;
  session?: Session;
  toggle: (opener?: Element | null) => void;
  close: () => void;
  showInFeed: (cel: string, includeSuppressed?: boolean) => void;
  approved: (proposal: Proposal, revisions: Revisions) => void;
  tile: React.RefObject<HTMLButtonElement | null>;
  reports: Reports;
  view: AssistantView;
}

/** Owns the assistant state for the Workspace; call before any early return. */
export function useAssistantController({
  tenant,
  session,
  section,
  id,
  navigate,
}: {
  tenant?: Tenant;
  session?: Session;
  section: string;
  id?: string;
  /** Opens a page; false when the user chose to stay with unsaved work. */
  navigate: (url: string) => boolean;
}): AssistantController {
  const tenantId = session ? tenant?.id : undefined;
  const [status, setStatus] = useState<{
    tenantId: string;
    data: AssistantStatus;
  }>();
  useEffect(() => {
    if (!tenantId) return;
    const controller = new AbortController();
    readStatus(tenantId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setStatus({
            tenantId,
            data:
              data && typeof data === "object"
                ? data
                : { enabled: false, can_change: false },
          });
      })
      .catch(() => {
        // Without a readable status the assistant stays off; Keep is unaffected.
        if (!controller.signal.aborted)
          setStatus({ tenantId, data: { enabled: false, can_change: false } });
      });
    return () => controller.abort();
  }, [tenantId]);
  const current = status && status.tenantId === tenantId ? status : undefined;
  const enabled = current?.data.enabled === true;

  const [open, setOpen] = useState(false);
  const wide = useSyncExternalStore(subscribeWide, readWide, () => true);
  const visible = open && enabled;
  const docked = visible && wide;

  const tile = useRef<HTMLButtonElement | null>(null);
  const opener = useRef<Element | null>(null);
  const returnFocus = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);

  const [title, setTitle] = useState<string>();
  const [feed, setFeed] = useState<FeedReport>();
  const [feedRequest, setFeedRequest] = useState<FeedRequest>();
  const [highlights, setHighlights] = useState<Highlights>();
  const [approvals, setApprovals] = useState(0);
  const [revisions, setRevisions] = useState(NO_REVISIONS);
  const [selection, setSelection] = useState(NONE);
  const [startWithHistory, setStartWithHistory] = useState(false);

  // A new tenant closes the open chat and shows that tenant's chats; Feed
  // requests, selected alerts and highlighted cells belong to their own tenant.
  // Adjusted while rendering, so the panel mounts with the new start view.
  const [seenTenant, setSeenTenant] = useState(tenantId);
  if (seenTenant !== tenantId) {
    setSeenTenant(tenantId);
    setHighlights(undefined);
    setFeedRequest(undefined);
    setApprovals(0);
    setRevisions(NO_REVISIONS);
    setSelection(NONE);
    setStartWithHistory(seenTenant !== undefined && tenantId !== undefined);
  }

  useEffect(() => {
    if (!highlights) return;
    const timer = setTimeout(
      () => setHighlights(undefined),
      Math.max(0, highlights.until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [highlights]);

  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    const target =
      opener.current instanceof HTMLElement && opener.current.isConnected
        ? opener.current
        : tile.current;
    opener.current = null;
    target?.focus();
  }, [open]);

  const close = useCallback(() => {
    returnFocus.current = true;
    setOpen(false);
  }, []);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const toggle = useCallback(
    (from?: Element | null) => {
      if (visibleRef.current) {
        close();
        return;
      }
      opener.current =
        from && from !== document.body ? from : document.activeElement;
      setStartWithHistory(false);
      setOpen(true);
      setFocusRequest((value) => value + 1);
      rumAssistant();
    },
    [close],
  );

  // Ctrl+/ (Cmd+/ on macOS) toggles the panel from anywhere in the workspace,
  // the composer included, but not while a dialog or menu is open.
  useEffect(() => {
    if (!enabled) return;
    const key = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.repeat ||
        (event.key !== "/" && event.code !== "Slash")
      )
        return;
      if (
        document.querySelector(
          "dialog[open], [aria-modal=true], .dlg-backdrop, [role=menu]",
        )
      )
        return;
      event.preventDefault();
      toggle(document.activeElement);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [enabled, toggle]);

  const nonce = useRef(0);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const where = useRef({ section, id });
  where.current = { section, id };
  const showInFeed = useCallback(
    (cel: string, includeSuppressed?: boolean) => {
      if (!tenantId) return;
      // A temporary view: the address stays the plain Feed, with no CEL in it.
      // Staying on a page with unsaved work leaves no request for later.
      if (
        (where.current.section !== "alerts" || where.current.id) &&
        !navigateRef.current(`/tenants/${tenantId}/alerts`)
      )
        return;
      nonce.current += 1;
      setFeedRequest({
        nonce: nonce.current,
        tenantId,
        cel,
        include_suppressed: includeSuppressed === true,
      });
    },
    [tenantId],
  );
  const approved = useCallback((proposal: Proposal, next: Revisions) => {
    const cells = new Map<string, Set<ChangedField>>();
    for (const item of proposal.items) {
      if (
        item.result?.outcome !== "applied" ||
        item.target.type !== "alert" ||
        !item.target.id
      )
        continue;
      const fields = new Set<ChangedField>();
      for (const row of item.fields) {
        if (row.unchanged || row.old === undefined) continue;
        if (row.kind === "status") fields.add("status");
        if (row.kind === "person") fields.add("owner");
      }
      if (fields.size) cells.set(item.target.id, fields);
    }
    setHighlights(
      cells.size ? { cells, until: Date.now() + 5 * 60 * 1000 } : undefined,
    );
    setRevisions(next);
    setApprovals((value) => value + 1);
  }, []);

  const reports = useMemo<Reports>(
    () => ({
      reportTitle: (value) => setTitle(value),
      reportFeed: (value) =>
        setFeed((previous) =>
          JSON.stringify(previous) === JSON.stringify(value) ? previous : value,
        ),
      reportSelection: (ids) =>
        setSelection((previous) =>
          previous.join() === ids.join() ? previous : ids,
        ),
      consumeFeedRequest: (value) =>
        setFeedRequest((previous) =>
          previous?.nonce === value ? undefined : previous,
        ),
    }),
    [],
  );
  const view = useMemo<AssistantView>(
    () => ({
      docked,
      feedRequest:
        feedRequest && feedRequest.tenantId === tenantId
          ? feedRequest
          : undefined,
      highlights,
      approvals,
      revisions,
    }),
    [docked, feedRequest, tenantId, highlights, approvals, revisions],
  );
  const screen = useMemo(
    () => describeScreen(section, id, title, feed, selection),
    [section, id, title, feed, selection],
  );
  return {
    enabled,
    status: current?.data,
    open: visible,
    docked,
    startWithHistory,
    focusRequest,
    screen,
    tenant,
    session,
    toggle,
    close,
    showInFeed,
    approved,
    tile,
    reports,
    view,
  };
}

export function AssistantProviders({
  controller,
  children,
}: {
  controller: AssistantController;
  children: React.ReactNode;
}) {
  return (
    <ReportsContext.Provider value={controller.reports}>
      <ViewContext.Provider value={controller.view}>
        {children}
      </ViewContext.Provider>
    </ReportsContext.Provider>
  );
}
