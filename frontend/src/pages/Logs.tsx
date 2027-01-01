import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  OverlayDrawer,
  Input,
  MessageBar,
  MessageBarBody,
  SpinButton,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowEnterRegular,
  ArrowDownloadRegular,
  BugRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  ChatRegular,
  CopyRegular,
  EyeRegular,
  HistoryRegular,
  DocumentRegular,
  InfoRegular,
  LiveRegular,
  LockClosedRegular,
  PersonRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import type { BadgeProps } from "@fluentui/react-components";
import { useCanvasClass } from "@siiway/ui-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { formatGrouped } from "../lib/formatNumber";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  queryEnum,
  queryNumber,
  queryString,
  useQueryState,
  type QueryCodec,
} from "../lib/queryState";
import { api, getToken, API_BASE } from "../api/client";
import { useSiteConfig } from "../site/SiteConfigContext";
import { useAuth } from "../auth/AuthContext";
import { isRequestLog } from "../api/types";
import type {
  AuditFilterOptions,
  AuditLog,
  Page,
  RequestFilterOptions,
  RequestLog,
  RequestLogAttempt,
  RequestLogDetail,
} from "../api/types";
import type { Translations } from "../i18n/locales/en";
import {
  DataTable,
  EmptyState,
  ErrorText,
  FilterBuilder,
  matchesWildcard,
  useColumnReorder,
  filterQuery,
  ColumnOptions,
  ColumnResizeHandle,
  columnTableStyle,
  nextSort,
  visibleColumns,
  withCondition,
  type ColumnLayout,
  type LayoutColumn,
  type FilterCondition,
  type FilterField,
  type FilterOperator,
  type ListSort,
  type SearchChoice,
  Loading,
  PageHeader,
  Pager,
  UserHandle,
  formatDate,
  formatDateMs,
  useAsync,
  useConfirm,
  useNotify,
  useCellClasses,
  CopyableCode,
  CopyField,
  CopyIdTrigger,
  CopyButton,
} from "../components/ui";
import {
  useLiveLogCap,
  useOverlayMode,
  type OverlayMode,
  usePageSize,
  usePreference as useStoredPreference,
} from "../lib/prefs";

const DEFAULT_PAGE = 50;
const ID_INPUT_STYLE = { width: 112, minWidth: 0 };

// The lifecycle statuses a request log row can be in (req_status). Ordered for
// the filter dropdown; labels come from the i18n ``logs.reqStatus*`` keys.
const REQ_STATUS_VALUES: string[] = [
  "pending",
  "completed",
  "cancelled",
  "error",
  "terminated",
];

const REQ_STATUS_LABEL: Record<string, string> = {
  pending: "logs.reqStatusPending",
  completed: "logs.reqStatusCompleted",
  cancelled: "logs.reqStatusCancelled",
  error: "logs.reqStatusError",
  terminated: "logs.reqStatusTerminated",
};

// Persistent highlight for a row the user jumped to. Unlike a brief flash this
// stays visible (with a strong brand accent + left bar) until the user moves the
// pointer / scrolls / types, so it's easy to spot even after an auto-scroll.
const useHighlightStyles = makeStyles({
  row: {
    backgroundColor: tokens.colorBrandBackground2,
    boxShadow: `inset 4px 0 0 0 ${tokens.colorBrandStroke1}`,
    transition: "background-color 0.5s ease-out, box-shadow 0.5s ease-out",
    // The first cell is sticky with its own opaque background, so it must be
    // repainted too or the highlight would be clipped to columns 2+.
    "& td:first-child": {
      backgroundColor: tokens.colorBrandBackground2,
    },
  },
});

/**
 * Shared "jump to a row by id" behaviour for the log tables:
 *   • auto-scrolls the target row into view once it renders (even when it was
 *     already on the current page but off-screen);
 *   • keeps a strong highlight on it until the user moves the pointer, scrolls,
 *     or types — then it clears on its own.
 *
 * ``dataDep`` should be the current page data, so a jump that changes the page
 * re-runs the scroll once the new rows arrive.
 */
function useIdJump(dataDep: unknown) {
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [scrollTarget, setScrollTarget] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const autoScrolling = useRef(false);

  // Scroll the target into view once it's present in the DOM. Runs again when
  // the page data changes (i.e. after a cross-page jump reloads the rows).
  useEffect(() => {
    if (scrollTarget == null) return;
    const el = containerRef.current?.querySelector<HTMLElement>(
      `[data-log-row="${scrollTarget}"]`,
    );
    if (el) {
      autoScrolling.current = true;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setScrollTarget(null);
    }
  }, [scrollTarget, dataDep]);

  // Clear the highlight on user-initiated interaction (scroll, pointer move,
  // keypress). Ignores scroll events emitted during the auto-scroll animation.
  useEffect(() => {
    if (highlightId == null) return;
    const clear = () => {
      autoScrolling.current = false;
      setHighlightId(null);
    };
    const onScroll = () => {
      if (autoScrolling.current) {
        autoScrolling.current = false;
        return;
      }
      setHighlightId(null);
    };
    const el = containerRef.current;
    if (el) {
      el.addEventListener("scroll", onScroll, { passive: true });
    }
    window.addEventListener("pointermove", clear, { passive: true, once: true });
    window.addEventListener("touchmove", clear, { passive: true, once: true });
    window.addEventListener("keydown", clear, { passive: true, once: true });
    return () => {
      if (el) el.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", clear);
      window.removeEventListener("touchmove", clear);
      window.removeEventListener("keydown", clear);
    };
  }, [highlightId]);

  const markJump = useCallback((id: number) => {
    setHighlightId(id);
    setScrollTarget(id);
  }, []);

  return { highlightId, containerRef, markJump };
}

const useStyles = makeStyles({
  sortHeader: {
    appearance: "none",
    border: "none",
    background: "none",
    padding: 0,
    margin: 0,
    font: "inherit",
    color: "inherit",
    cursor: "pointer",
    textAlign: "left",
    ":hover": { color: tokens.colorBrandForegroundLink },
  },
  // Two columns only when there is room for two label/value pairs; on a narrow
  // dialog/drawer each pair gets the full width so values (timestamps, IPs)
  // stay on one line instead of wrapping character by character.
  detailGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: "4px 16px",
    fontSize: tokens.fontSizeBase200,
    minWidth: 0,
  },
  // The request-id box shares a row with the column chooser and three action
  // buttons on a phone; a narrower box keeps the buttons from pushing it off.
  idInput: {
    width: "112px",
    minWidth: 0,
    "@media (max-width: 640px)": { width: "64px" },
  },
  // The filter/search bar stays under the top edge while the table scrolls;
  // the opaque canvas keeps rows from showing through it. On a phone the whole
  // bar is the search box, so this is what keeps it from scrolling away.
  stickyFilter: {
    position: "sticky",
    top: 0,
    zIndex: 6,
    paddingBlock: "6px",
    marginTop: "-6px",
  },
});

const useFilterStyles = makeStyles({
  // A table value that fills the matching filter when clicked. Looks like plain
  // text until hovered, so the tables stay readable but every cell is actionable.
  clickable: {
    background: "none",
    border: "none",
    padding: 0,
    margin: 0,
    font: "inherit",
    color: "inherit",
    textAlign: "left",
    maxWidth: "100%",
    overflowWrap: "anywhere",
    cursor: "pointer",
    ":hover": { textDecoration: "underline" },
  },
});

export function Logs() {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const { isStaff, isRoleGroupAdmin, managedGroupNames } = useAuth();
  const [refreshKey, setRefreshKey] = useState(0);
  const [liveEnabled, setLiveEnabled] = useState(false);

  return (
    <div>
      <PageHeader
        title={t("logs.title" as TK)}
        subtitle={
          isStaff
            ? t("logs.subtitleStaff" as TK)
            : t("logs.subtitleMember" as TK)
        }
        onRefresh={() => setRefreshKey((k) => k + 1)}
        extraActions={<LiveStreamToggle enabled={liveEnabled} onToggle={setLiveEnabled} />}
      />
      {isRoleGroupAdmin && managedGroupNames.length > 0 && (
        <MessageBar intent="info" style={{ marginBottom: 12 }}>
          <MessageBarBody>
            {t("logs.roleGroupAdminHint" as TK).replace(
              "{groups}",
              managedGroupNames.join(", "),
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      <div>
        <RequestLogs refreshKey={refreshKey} liveEnabled={liveEnabled} />
      </div>
    </div>
  );
}

// Connect / disconnect button for the live request-log stream, rendered next to
// the page's refresh button.
function LiveStreamToggle({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  return (
    <Tooltip
      content={enabled ? t("logs.liveDisconnect" as TK) : t("logs.liveConnect" as TK)}
      relationship="label"
    >
      <Button
        size="small"
        appearance={enabled ? "primary" : "subtle"}
        icon={<LiveRegular />}
        onClick={() => onToggle(!enabled)}
        aria-label={
          enabled ? t("logs.liveDisconnect" as TK) : t("logs.liveConnect" as TK)
        }
      >
        {enabled ? t("logs.liveOn" as TK) : t("logs.liveConnect" as TK)}
      </Button>
    </Tooltip>
  );
}

// How many rows the live stream keeps, right where the rows arrive: the table
// stops paging while streaming, so this stands in for the pager. The choice
// belongs to this browser and outlives the page.
function LiveCapControl({
  cap,
  onChange,
}: {
  cap: number;
  onChange: (cap: number) => void;
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        alignItems: "center",
        justifyContent: "flex-start",
        paddingTop: 12,
      }}
    >
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
        {t("logs.liveCapLabel" as TK)}
      </Text>
      <SpinButton
        aria-label={t("logs.liveCapLabel" as TK)}
        value={cap}
        min={LIVE_LOG_CAP_MIN}
        max={LIVE_LOG_CAP_MAX}
        step={50}
        onChange={(_, d) => {
          const next = d.value ?? (d.displayValue ? Number(d.displayValue) : cap);
          if (next != null && Number.isFinite(next)) {
            onChange(Math.min(LIVE_LOG_CAP_MAX, Math.max(LIVE_LOG_CAP_MIN, Math.floor(next))));
          }
        }}
      />
      <Tooltip content={t("logs.liveCapHint" as TK)} relationship="description">
        <InfoRegular aria-hidden style={{ color: tokens.colorNeutralForeground3 }} />
      </Tooltip>
    </div>
  );
}

// The administrative audit trail lives on its own top-level route/tab (between
// Logs and Settings) rather than as a sub-tab of Logs, so staff can deep-link to
// it directly and it never gets bounced back to the request view.
export function Audit() {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const { isRoleGroupAdmin, managedGroupNames } = useAuth();
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <div>
      <PageHeader
        title={t("audit.title" as TK)}
        subtitle={t("audit.subtitle" as TK)}
        onRefresh={() => setRefreshKey((k) => k + 1)}
      />
      {isRoleGroupAdmin && managedGroupNames.length > 0 && (
        <MessageBar intent="info" style={{ marginBottom: 12 }}>
          <MessageBarBody>
            {t("logs.roleGroupAdminHint" as TK).replace(
              "{groups}",
              managedGroupNames.join(", "),
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      <div>
        <AuditLogs refreshKey={refreshKey} />
      </div>
    </div>
  );
}

// The requests table's columns: the identity columns stay pinned, every other
// column can be hidden, reordered and widened, and those choices are kept for
// this browser. `sortField` names the server-side order the heading cycles.
const REQUEST_COLUMNS: LayoutColumn[] = [
  { id: "id", label: "logs.id", width: 80, required: true },
  { id: "time", label: "logs.time", width: 170 },
  { id: "user_model", label: "logs.user", width: 240 },
  { id: "model", label: "logs.model", width: 160 },
  { id: "provider", label: "logs.provider", width: 140 },
  { id: "client_ip", label: "logs.colClientIp", width: 130 },
  { id: "req_status", label: "logs.colReqStatus", width: 120 },
  { id: "status_code", label: "logs.status", width: 110 },
  { id: "ttft", label: "logs.colTtft", width: 100 },
  { id: "duration", label: "logs.colDuration", width: 100 },
  { id: "tokens", label: "logs.colTokensTotal", width: 100 },
  { id: "tokens_per_sec", label: "logs.tokensPerSec", width: 90 },
  { id: "attempts", label: "logs.tries", width: 70 },
  { id: "actions", label: "common.actions", width: 96, required: true },
];

// Columns whose heading orders the list, by the column id the server knows.
const REQUEST_SORT_FIELDS: Record<string, string> = {
  user_model: "user",
  client_ip: "client_ip",
  provider: "provider",
  req_status: "req_status",
  status_code: "status_code",
  ttft: "ttft",
  duration: "duration",
  tokens: "tokens",
  attempts: "attempts",
};

function requestTableColumns(t: (key: string) => string): LayoutColumn[] {
  return REQUEST_COLUMNS.map((column) => ({
    ...column,
    label: column.label ? t(column.label) : "",
  }));
}

/**
 * How a detail dialog presents itself: a centred popup sized to its content, or
 * the right-hand drawer the user picked in the user menu. The drawer keeps the
 * whole window height and scrolls its content, so a long request trail reads
 * without the dialog growing past the viewport.
 */
function overlaySurface(mode: OverlayMode, maxWidth = 640): CSSProperties {
  return mode === "drawer"
    ? { margin: "0 0 0 auto", height: "100dvh", maxHeight: "100dvh", maxWidth, width: "100%", borderRadius: 0 }
    : { maxWidth, width: "100%" };
}

/** Strip credentials embedded in a proxy/egress URL ("scheme://user:pass@host"
 *  → "scheme://host"). The backend already redacts what it stores, but a legacy
 *  row or an old cache can still carry userinfo; never display a password. */
function redactProxyUrl(raw: string): string {
  return raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\s"'@]*@/i, "$1");
}

/** A stored column layout; anything unreadable falls back to the defaults. */
function parseColumnLayout(raw: string): ColumnLayout | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as ColumnLayout;
  } catch {
    return undefined;
  }
}

/** A layout with one column's width set, or back to its default. */
function columnWidthLayout(
  layout: ColumnLayout,
  id: string,
  width: number | undefined,
): ColumnLayout {
  const widths = { ...layout.widths };
  if (width == null) delete widths[id];
  else widths[id] = width;
  return { ...layout, widths };
}

/** The order the list is in, as the column heading's own sort value. */
function sortOf(sort: { column: string; direction: "asc" | "desc" }): ListSort | undefined {
  if (sort.column === "id") {
    return sort.direction === "desc" ? undefined : { id: "id", direction: "asc" };
  }
  return { id: sort.column, direction: sort.direction };
}

// --- the requests table's filter set ---------------------------------------- //

/** One field of the request table that can be filtered and ordered. */
interface RequestLogField extends FilterField {
  id: "id" | "time" | "user" | "token" | "model" | "provider" | "client_ip"
    | "req_status" | "status_code" | "ttft" | "duration" | "tokens" | "attempts";
  /** The column heading, also used as the field's name in the builder. */
  label: string;
}

/** The fields the request table can be filtered on, in table order. */
const REQUEST_FILTER_FIELDS: {
  id: RequestLogField["id"];
  heading: string;
  field?: Omit<RequestLogField, "id" | "label" | "options">;
}[] = [
  { id: "id", heading: "logs.id", field: { type: "number" } },
  { id: "time", heading: "logs.time", field: { type: "time", defaultOperator: "between" } },
  { id: "user", heading: "logs.user", field: { type: "choice" } },
  { id: "token", heading: "logs.token", field: { type: "choice" } },
  { id: "model", heading: "logs.model", field: { type: "choice" } },
  { id: "provider", heading: "logs.provider", field: { type: "choice" } },
  { id: "client_ip", heading: "logs.colClientIp", field: { type: "text", defaultOperator: "contains" } },
  { id: "req_status", heading: "logs.colReqStatus", field: { type: "choice" } },
  { id: "status_code", heading: "logs.status", field: { type: "number" } },
  { id: "ttft", heading: "logs.colTtft", field: { type: "number" } },
  { id: "duration", heading: "logs.colDuration", field: { type: "number" } },
  { id: "tokens", heading: "logs.colTokensTotal", field: { type: "number" } },
  { id: "attempts", heading: "logs.tries", field: { type: "number" } },
];

function requestLogFilterFields(
  t: (key: string) => string,
  conditions: FilterCondition[],
  options?: RequestFilterOptions,
): RequestLogField[] {
  const choices = (current: string[], candidates: SearchChoice[]) => {
    // A value already filtered on stays offered even when it dropped out of the
    // candidate list, so editing the condition never silently loses it.
    const known = new Set(candidates.map((c) => c.value));
    return [...candidates, ...current.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v }))];
  };
  const users: SearchChoice[] = (options?.users ?? []).map((u) => ({ value: u.sub, label: u.name }));
  const models: SearchChoice[] = (options?.models ?? []).map((m) => ({ value: m, label: m }));
  const providers: SearchChoice[] = (options?.providers ?? []).map((p) => ({ value: p, label: p }));
  const tokens: SearchChoice[] = (options?.tokens ?? []).map((tk) => ({
    value: String(tk.id),
    label: tk.user_name ? `${tk.name} · ${tk.user_name}` : tk.name,
  }));
  const statuses: SearchChoice[] = REQ_STATUS_VALUES.map((s) => ({
    value: s,
    label: t(REQ_STATUS_LABEL[s]),
  }));

  return REQUEST_FILTER_FIELDS.map((column): RequestLogField | undefined => {
    if (!column.field) return undefined;
    const current = conditions.find((c) => c.field === column.id)?.values ?? [];
    const candidates =
      column.id === "user" ? choices(current, users)
      : column.id === "token" ? choices(current, tokens)
      : column.id === "model" ? choices(current, models)
      : column.id === "provider" ? choices(current, providers)
      : column.id === "req_status" ? choices(current, statuses)
      : undefined;
    return {
      ...column.field,
      id: column.id,
      label: t(column.heading),
      allowEmpty: ["user", "token", "model", "provider", "client_ip", "req_status", "status_code", "ttft", "duration"].includes(column.id),
      ...(candidates ? { options: candidates } : {}),
    };
  }).filter((field): field is RequestLogField => field !== undefined);
}

/** The legacy single-value parameters the locate helper and the live stream
 *  still read, taken from an `eq` / `contains` condition on that field. */
function logFilterLegacyValues(conditions: FilterCondition[]): Record<string, string> {
  const out: Record<string, string> = {};
  const pick = (field: string, key: string) => {
    const condition = conditions.find(
      (c) => c.field === field && (c.operator === "eq" || c.operator === "contains") && c.values.length === 1,
    );
    if (condition?.values[0]) out[key] = condition.values[0];
  };
  pick("model", "model");
  pick("user", "user_sub");
  pick("token", "token_id");
  pick("provider", "provider");
  pick("client_ip", "client_ip");
  pick("status_code", "status_code");
  pick("req_status", "req_status");
  return out;
}

/** Mirrors one condition against a streamed row, so a live row that would not
 *  be on the next page never appears at the top of the live view. */
function matchesFilterSet(
  r: RequestLog,
  conditions: FilterCondition[],
): boolean {
  for (const condition of conditions) {
    const values = condition.values.map((v) => v.trim()).filter(Boolean);
    const op = condition.operator;
    if (values.length === 0 && op !== "empty" && op !== "notEmpty") continue;
    const raw =
      condition.field === "id" ? String(r.id)
      : condition.field === "time" ? (r.started_at ?? r.ts)
      : condition.field === "user" ? (r.user_sub ?? "")
      : condition.field === "token" ? (r.token_id != null ? String(r.token_id) : "")
      : condition.field === "model" ? (r.model ?? "")
      : condition.field === "provider" ? (r.provider_name ?? "")
      : condition.field === "client_ip" ? (r.client_ip ?? "")
      : condition.field === "req_status" ? (r.req_status ?? "")
      : condition.field === "status_code" ? (r.status_code != null ? String(r.status_code) : "")
      : condition.field === "ttft" ? String(r.first_token_ms ?? "")
      : condition.field === "duration" ? String(r.latency_ms ?? "")
      : condition.field === "tokens" ? String(r.total_tokens)
      : condition.field === "attempts" ? String(r.attempts)
      : null;
    if (raw == null) continue;
    if (op === "empty" || op === "notEmpty") {
      if ((raw === "") !== (op === "empty")) return false;
      continue;
    }
    const numeric = ["id", "token", "status_code", "ttft", "duration", "tokens", "attempts"].includes(condition.field);
    if (numeric) {
      if (raw === "") {
        if (op === "ne" || op === "notIn") continue;
        return false;
      }
      const got = Number(raw);
      const want = Number(values[0]);
      const ok =
        op === "eq" ? got === want
        : op === "ne" ? got !== want
        : op === "lt" ? got < want
        : op === "lte" ? got <= want
        : op === "gt" ? got > want
        : op === "gte" ? got >= want
        : op === "in" ? values.map(Number).includes(got)
        : op === "notIn" ? !values.map(Number).includes(got)
        : true;
      if (!ok) return false;
      continue;
    }
    if (condition.field === "time") {
      const got = Date.parse(raw);
      const start = Date.parse(values[0]);
      const end = values[1] ? Date.parse(values[1]) : NaN;
      const ok =
        op === "before" ? got < start
        : op === "after" ? got >= start
        : op === "between" ? !Number.isNaN(end) && got >= Math.min(start, end) && got < Math.max(start, end)
        : true;
      if (!ok) return false;
      continue;
    }
    const text = raw.toLowerCase();
    const needle = values[0].toLowerCase();
    if (op === "wildcard" && (
      (condition.field === "user" && r.user_sub == null) ||
      (condition.field === "model" && r.model == null) ||
      (condition.field === "provider" && r.provider_name == null) ||
      (condition.field === "client_ip" && r.client_ip == null) ||
      (condition.field === "req_status" && r.req_status == null)
    )) return false;
    const ok =
      op === "eq" ? text === needle
      : op === "ne" ? text !== needle
      : op === "contains" ? text.includes(needle)
      : op === "notContains" ? !text.includes(needle)
      : op === "prefix" ? text.startsWith(needle)
      : op === "wildcard" ? matchesWildcard(raw, values[0])
      : op === "in" ? values.map((v) => v.toLowerCase()).includes(text)
      : op === "notIn" ? !values.map((v) => v.toLowerCase()).includes(text)
      : true;
    if (!ok) return false;
  }
  return true;
}

// `f` in the URL: the committed filter set, as JSON per condition.
const queryFilters: QueryCodec<FilterCondition[]> = {
  parse: (values) =>
    values.flatMap((raw) => {
      try {
        const parsed: unknown = JSON.parse(raw);
        return isValidFilterCondition(parsed) ? [parsed] : [];
      } catch {
        return [];
      }
    }),
  serialize: (conditions) => (conditions.length ? conditions.map((c) => JSON.stringify(c)) : null),
};

function isValidFilterCondition(value: unknown): value is FilterCondition {
  if (typeof value !== "object" || value === null) return false;
  const { field, operator, values } = value as Partial<FilterCondition>;
  return (
    typeof field === "string" &&
    typeof operator === "string" &&
    Array.isArray(values) &&
    values.every((v) => typeof v === "string")
  );
}

/** The order the list is in: `id` (newest first) unless the URL names a column. */
function parseLogSortParam(raw: string): { column: string; direction: "asc" | "desc" } {
  const [column, direction] = raw.split(":");
  if (!column) return { column: "id", direction: "desc" };
  return { column, direction: direction === "asc" ? "asc" : "desc" };
}

const LIVE_LOG_CAP_MIN = 50;
const LIVE_LOG_CAP_MAX = 5000;

// Backend timestamps may be tz-less (naive UTC from SQLite) — parse them as UTC
// so durations computed against ``Date.now()`` are correct.
function parseLogTs(value?: string | null): number {
  if (!value) return NaN;
  const trimmed = value.trim();
  const hasTz = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const d = new Date(hasTz ? trimmed : `${trimmed}Z`);
  return d.getTime();
}

// Request duration: fixed once finished. While a request is still in progress
// it only counts up live when the live SSE stream is connected (``liveEnabled``)
// — without it the number would just be a client-side estimate of a stale row,
// so we show "—" instead.
function requestDurationMs(
  r: RequestLog,
  now: number,
  liveEnabled: boolean,
): number | null {
  const start = parseLogTs(r.started_at ?? r.ts);
  if (Number.isNaN(start)) return null;
  if (r.req_status === "pending" && !liveEnabled) return null;
  const end = r.finished_at ? parseLogTs(r.finished_at) : now;
  return Number.isNaN(end) ? null : Math.max(0, end - start);
}

// tokensPerSecondOf is generated (output) tokens over the whole request duration.
// Prompt tokens are excluded, and only a streamed response has a meaningful
// duration — a non-stream request is a single round trip — so those rows show "—".
function tokensPerSecondOf(
  r: RequestLog,
  now: number,
  liveEnabled: boolean,
): string {
  if (!r.stream) return "—";
  const ms = requestDurationMs(r, now, liveEnabled);
  if (ms == null || ms <= 0 || !r.completion_tokens) return "—";
  return (r.completion_tokens / (ms / 1000)).toFixed(2);
}

// Live request-log stream over SSE. EventSource can't attach the dashboard's
// Authorization header, so this drives a fetch() ReadableStream and parses the
// SSE ``data:`` frames by hand.
function useLogStream({
  enabled,
  query,
  afterId,
  onRow,
  onError,
}: {
  enabled: boolean;
  // Serialized query params (filters) sent to the stream endpoint. Changing
  // them reconnects the stream so it stays aligned with the current filters.
  query: string;
  // First id the stream should skip (the max id currently displayed).
  afterId: number;
  onRow: (row: RequestLog) => void;
  onError: (message: string) => void;
}): { status: "idle" | "connecting" | "connected" | "error" } {
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">(
    "idle",
  );
  const onRowRef = useRef(onRow);
  const onErrorRef = useRef(onError);
  const lastIdRef = useRef(afterId);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    onRowRef.current = onRow;
    onErrorRef.current = onError;
  }, [onRow, onError]);

  useEffect(() => {
    lastIdRef.current = afterId;
  }, [afterId]);

  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
      }
      return;
    }
    const token = getToken();
    if (!token) {
      setStatus("error");
      return;
    }
    let active = true;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    controllerRef.current = controller;

    // Reset lastIdRef to afterId whenever connecting/reconnecting with a new query
    lastIdRef.current = afterId;

    async function connect() {
      if (!active) return;
      setStatus("connecting");

      try {
        const params = new URLSearchParams(query);
        params.set("after_id", String(lastIdRef.current));
        const url = `${API_BASE}/api/admin/logs/requests/stream?${params}`;
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!active || controller.signal.aborted) { controller.abort(); return; }
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            detail = body.detail || detail;
          } catch { /* ignore */ }
          throw new Error(detail);
        }
        if (!res.body) throw new Error("empty stream");
        if (!active || controller.signal.aborted) { controller.abort(); return; }
        setStatus("connected");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done || !active || controller.signal.aborted) break;
          buffer += decoder.decode(value, { stream: true });
          let idx: number;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              const payload = line.slice(6).trim();
              if (!payload) continue;
              try {
                const row = JSON.parse(payload);
                if (isRequestLog(row)) {
                  lastIdRef.current = Math.max(lastIdRef.current, row.id);
                  if (active && !controller.signal.aborted) {
                    onRowRef.current(row);
                  }
                }
              } catch { /* skip malformed frame */ }
            }
          }
        }
        // Server closed cleanly — not an error, but no reconnect.
        if (active && !controller.signal.aborted) {
          setStatus("error");
          onErrorRef.current("Live stream ended.");
        }
      } catch (e) {
        if (!active || controller.signal.aborted) return;
        setStatus("error");
        onErrorRef.current(e instanceof Error ? e.message : String(e));
        // Auto-reconnect after a short delay.
        if (active && !controller.signal.aborted) {
          reconnectTimeout = setTimeout(() => {
            if (active && !controller.signal.aborted) void connect();
          }, 3000);
        }
      }
    }

    void connect();

    return () => {
      active = false;
      controller.abort();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      if (reconnectTimeout !== null) clearTimeout(reconnectTimeout);
      setStatus("idle");
    };
  }, [enabled, query]);

  return { status };
}

function formatDuration(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}m ${rest}s`;
}

// IPv4 addresses are at most 15 chars ("255.255.255.255"); reserve a little more
// and truncate anything longer (IPv6) with an ellipsis. The full value is shown
// on hover via the wrapping Tooltip.
const MAX_IP_CHARS = 17;

function truncateIp(ip: string): string {
  return ip.length > MAX_IP_CHARS ? `${ip.slice(0, MAX_IP_CHARS)}…` : ip;
}

export function chatLinkFor(r: RequestLog, isOwner: boolean, currentUserId?: number): string | null {
  if (r.conversation_id == null || r.chat_available === false) return null;
  if (!isOwner && r.chat_user_id !== currentUserId) return null;
  const params = new URLSearchParams();
  params.set("conversation", String(r.conversation_id));
  if (r.message_id != null) params.set("message", String(r.message_id));
  if (isOwner && r.chat_user_id != null && r.chat_user_id !== currentUserId) {
    params.set("user_id", String(r.chat_user_id));
  }
  params.set("request_log_id", String(r.id));
  return `/chat?${params.toString()}`;
}

function RequestLogs({
  refreshKey,
  liveEnabled,
}: {
  refreshKey: number;
  liveEnabled: boolean;
}) {
  const { t: tr } = useTranslation();
  type TK = keyof Translations;
  const { user, isOwner, isStaff: isStaffView, isRoleGroupAdmin: isRoleGroupAdminView } = useAuth();
  const navigate = useNavigate();
  const hl = useHighlightStyles();
  const cellStyles = useFilterStyles();
  const cell = useCellClasses();
  const notify = useNotify();
  const [liveLogCap, setLiveLogCap] = useLiveLogCap();
  const { config: site } = useSiteConfig();
  const overlayMode = useOverlayMode();
  const canvasClass = useCanvasClass();
  const [pageSizePref, setPageSizePref] = usePageSize("logs.requests.pageSize");
  const pageSize = Math.max(1, pageSizePref ?? site.logs_page_size ?? DEFAULT_PAGE);
  const [searchParams, setSearchParams] = useSearchParams();
  const [conditions, setConditions] = useQueryState<FilterCondition[], FilterCondition[]>(
    "f",
    [],
    queryFilters,
  );
  const [sortParam, setSortParam] = useQueryState("sort", "", queryString);
  const sort = parseLogSortParam(sortParam);
  // Which columns are shown, in what order, at what width is this browser's
  // choice; the order and the filters themselves live in the URL so a reload or
  // a shared link shows the same rows.
  const [layout, setLayout] = useStoredPreference<ColumnLayout>("logs.requests.columns", {}, parseColumnLayout);
  const styles = useStyles();
  const columns = useMemo(() => requestTableColumns(tr), [tr]);
  const shownColumns = useMemo(() => visibleColumns(columns, layout), [columns, layout]);
  const reorderColumn = useColumnReorder(columns, layout, setLayout);
  const [offset, setOffset] = useState(0);
  // Every change of the filter set or the order starts again from page one: the
  // old offset would otherwise point into a different result set.
  useEffect(() => {
    setOffset(0);
  }, [sortParam, conditions]);
  const options = useAsync<RequestFilterOptions>(
    () => api.get("/api/admin/logs/requests/filters"),
    [refreshKey],
  );
  const filterFields = useMemo(
    () => requestLogFilterFields(tr, conditions, options.data ?? undefined),
    // `tr` is stable for a language; the candidates refresh with the page.
    [tr, conditions, options.data],
  );
  // The legacy single-value parameters the live stream and the locate helper
  // accept, derived from the committed filter set.
  const legacy = useMemo(() => logFilterLegacyValues(conditions), [conditions]);
  const liveQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (legacy.model) params.set("model", legacy.model);
    if (legacy.user_sub) params.set("user_sub", legacy.user_sub);
    if (legacy.token_id) params.set("token_id", legacy.token_id);
    if (legacy.provider) params.set("provider", legacy.provider);
    if (legacy.client_ip) params.set("client_ip", legacy.client_ip);
    if (legacy.status_code) params.set("status_code", legacy.status_code);
    if (legacy.req_status) params.set("req_status", legacy.req_status);
    return params.toString();
  }, [legacy]);
  const [goToId, setGoToId] = useState("");
  // The open detail dialog is in the URL too (`detail` and `mode`), so a
  // reload or a shared link brings it back up.
  const [gotoIdParam, setGotoIdParam] = useQueryState("goto", "", queryString);
  useEffect(() => {
    if (!gotoIdParam) return;
    const id = Number(gotoIdParam);
    setGotoIdParam("");
    if (Number.isInteger(id) && id > 0) {
      setGoToId(String(id));
      void jumpToId(id);
    }
    // Runs once when a `?goto=<id>` link opens the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gotoIdParam]);
  const [detailId, setDetailId] = useQueryState("detail", null, queryNumber);
  const [detailModeParam] = useQueryState(
    "mode",
    "info",
    queryEnum(["info", "debug"] as const, "info"),
  );
  const [detailLog, setDetailLog] = useState<RequestLogDetail | null>(null);
  const [detailExport, setDetailExport] = useState<{ id: number; text: string } | null>(null);
  const [detailExportFailed, setDetailExportFailed] = useState(false);
  const [detailExportRetry, setDetailExportRetry] = useState(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailMode, setDetailMode] = useState<"info" | "debug">("info");
  // Guard against a detail fetch resolving after the dialog was closed (or a
  // different row opened): only the latest request may populate the dialog.
  const detailReqRef = useRef<{ id: number; mode: "info" | "debug" } | null>(null);

  useEffect(() => {
    setDetailExport(null);
    setDetailExportFailed(false);
    if (detailLog == null || detailLog.id !== detailId || !(isStaffView || isRoleGroupAdminView)) return;
    const controller = new AbortController();
    const id = detailLog.id;
    const token = getToken();
    void fetch(`${API_BASE}/api/admin/logs/requests/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (!controller.signal.aborted) setDetailExport({ id, text: JSON.stringify(payload, null, 2) });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setDetailExportFailed(true);
        notify(tr("logs.copyFailed" as TK), error instanceof Error ? error.message : String(error), "error");
      }
    });
    return () => controller.abort();
  }, [detailId, detailLog?.id, isStaffView, isRoleGroupAdminView, detailExportRetry]);

  // The committed filter set and the order are sent to the server, which
  // filters and sorts the whole match before cutting the page, so a page is
  // always a slice of one ordered result.
  const queryParams = useMemo(
    () => ({
      filters: filterQuery(conditions).getAll("filters"),
      sort: sort.column,
      dir: sort.direction,
    }),
    [conditions, sort.column, sort.direction],
  );

  const logs = useAsync<Page<RequestLog>>(
    () =>
      api.get("/api/admin/logs/requests", {
        limit: pageSize,
        offset,
        ...queryParams,
      }),
    [offset, refreshKey, pageSize, queryParams],
  );
  const { highlightId, containerRef, markJump } = useIdJump(logs.data);

  // Live request-log stream: new rows matching the current filters are pushed
  // over SSE and prepended to the table while enabled.
  const [liveRows, setLiveRows] = useState<RequestLog[]>([]);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);

  // Max id currently shown — new stream rows start strictly after it.
  const maxShownId = useMemo(
    () =>
      logs.data?.items.reduce((m, r) => Math.max(m, r.id), 0) ??
      liveRows.reduce((m, r) => Math.max(m, r.id), 0) ??
      0,
    [logs.data, liveRows],
  );

  const handleLiveRow = useCallback(
    (row: RequestLog) => {
      if (!matchesFilterSet(row, conditions)) return;
      // Merge by id so a streamed row that also landed in a concurrent reload
      // doesn't duplicate; keep the newest on top, capped to avoid unbounded
      // growth on a long-lived stream.
      setLiveRows((prev) => {
        const next = prev.filter((p) => p.id !== row.id);
        next.unshift(row);
        return next.slice(0, liveLogCap);
      });
    },
    [liveLogCap, conditions],
  );

  useLogStream({
    enabled: liveEnabled,
    query: liveQuery,
    afterId: liveEnabled ? maxShownId : 0,
    onRow: handleLiveRow,
    onError: (msg) => {
      setLiveNotice(msg);
    },
  });

  // Clear live rows when the stream is disconnected or filters change, and
  // expire the transient error notice.
  useEffect(() => {
    setLiveRows([]);
    setLiveNotice(null);
  }, [liveEnabled, liveQuery]);

  useEffect(() => {
    if (!liveNotice) return;
    const id = window.setTimeout(() => setLiveNotice(null), 6000);
    return () => window.clearTimeout(id);
  }, [liveNotice]);

  // While live is connected, show ONLY the rows pushed since connect (newest
  // first) — the pre-existing page is stale by definition and would otherwise
  // sit under the live rows. When disconnected, fall back to the fetched page.
  const liveFiltered = useMemo(
    () => (liveEnabled ? liveRows.filter((r) => matchesFilterSet(r, conditions)) : []),
    [liveEnabled, liveRows, conditions],
  );
  const allRows = useMemo(
    () => (liveEnabled ? liveFiltered : (logs.data?.items ?? [])),
    [liveEnabled, liveFiltered, logs.data],
  );
  // Live rows are capped in memory by liveLogCap but each page shows one page
  // of pageSize rows, the same pager as the fetched list: streaming never
  // renders an unbounded table.
  const pagedRows = useMemo(() => {
    if (!liveEnabled) return allRows;
    return liveFiltered.slice(offset, offset + pageSize);
  }, [liveEnabled, allRows, liveFiltered, offset, pageSize]);
  const liveTotal = liveEnabled ? liveFiltered.length : 0;

  // Re-render every second while the live stream is connected and any row is
  // still in progress, so the Duration column counts up live; it freezes once
  // the stream is disconnected or the row finalises. Without SSE we deliberately
  // do NOT tick — a pending row's duration would just be a client-side guess.
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    if (!liveEnabled) return;
    const hasPending = (allRows ?? []).some((r) => r.req_status === "pending");
    if (!hasPending) return;
    const id = window.setInterval(() => setNowTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [liveEnabled, allRows]);
  void nowTick; // nowTick only exists to force re-renders; time is read live.
  const durationNow = Date.now();

  /** Applies one field filter from a table cell, replacing any condition the
   *  user already had on that field. */
  function filterBy(field: string, value: string, operator: FilterOperator = "eq") {
    if (!value) return;
    setConditions((current) => withCondition(current, { field, operator, values: [value] }));
  }

  const hasFilters = conditions.length > 0;

  // Links into this page (statistics, the reveal dialog, a shared bookmark)
  // carry the legacy single-value query parameters (`token_id`, `user_sub`,
  // `model`, `provider`). Turn them into committed conditions so the table
  // filters on arrival instead of only changing the URL, then drop the
  // one-off parameters so a later "clear filters" stays cleared on reload.
  useEffect(() => {
    const incoming: FilterCondition[] = [];
    const add = (param: string, field: RequestLogField["id"], operator: FilterOperator = "eq") => {
      const value = searchParams.get(param);
      if (value) incoming.push({ field, operator, values: [value] });
    };
    add("user_sub", "user");
    add("token_id", "token");
    add("model", "model");
    add("provider", "provider");
    add("req_status", "req_status");
    add("status_code", "status_code");
    add("client_ip", "client_ip", "contains");
    if (incoming.length === 0) return;
    let merged = conditions;
    for (const condition of incoming) merged = withCondition(merged, condition);
    const next = new URLSearchParams(searchParams);
    for (const param of ["user_sub", "token_id", "model", "provider", "req_status", "status_code", "client_ip"]) {
      next.delete(param);
    }
    next.delete("f");
    for (const value of queryFilters.serialize(merged) ?? []) next.append("f", value);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  }, [searchParams, conditions, setSearchParams]);

  async function jumpToId(rawId?: number) {
    const id = rawId ?? Number(goToId.trim());
    if (Number.isNaN(id) || id <= 0) return;
    try {
      // The server numbers the rows under the current filter set and order, so
      // the jump lands on the page the row is actually on.
      const r = await api.get<{ offset: number; found: boolean }>(
        "/api/admin/logs/requests/locate",
        { id, ...legacy, sort: sort.column, dir: sort.direction },
      );
      if (!r.found) {
        notify(tr("logs.jumpNotFound" as TK), `#${id}`, "warning");
        return;
      }
      setOffset(Math.floor(r.offset / pageSize) * pageSize);
      markJump(id);
    } catch (e) {
      notify(
        tr("logs.jumpFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function closeDetail() {
    detailReqRef.current = null;
    setDetailLog(null);
    setDetailId(null);
    setDetailMode("info");
  }

  async function openRequestById(mode: "info" | "debug") {
    const id = Number(goToId.trim());
    if (!Number.isInteger(id) || id <= 0) return;
    const next = new URLSearchParams(searchParams);
    next.set("detail", String(id));
    if (mode === "debug") next.set("mode", "debug");
    else next.delete("mode");
    setSearchParams(next, { replace: true, preventScrollReset: true });
  }

  // Loads the detail for `id` into the dialog. The URL is the source of
  // truth for which row is open, so this is also what a shared link runs.
  async function loadDetail(id: number, mode: "info" | "debug") {
    const reqId = { id, mode };
    detailReqRef.current = reqId;
    setDetailLoading(true);
    setDetailMode(mode);
    try {
      const detail = await api.get<unknown>(`/api/admin/logs/requests/${id}`);
      if (detailReqRef.current !== reqId) return;
      if (!isRequestLog(detail)) throw new Error("unexpected log-detail shape");
      if (mode === "debug" && !isStaffView) {
        notify(tr("logs.debugNotAvailable" as TK), `#${id}`, "warning");
        return;
      }
      setDetailLog(detail as RequestLogDetail);
    } catch (e) {
      if (detailReqRef.current !== reqId) return;
      notify(
        tr("logs.requestNotFound" as TK),
        e instanceof Error ? e.message : String(e),
        "warning",
      );
    } finally {
      if (detailReqRef.current === reqId) setDetailLoading(false);
    }
  }

  async function loadRowDetail(r: RequestLog, mode: "info" | "debug") {
    const reqId = { id: r.id, mode };
    detailReqRef.current = reqId;
    setDetailLoading(true);
    setDetailMode(mode);
    try {
      const d = await api.get<unknown>(`/api/admin/logs/requests/${r.id}`);
      if (detailReqRef.current !== reqId) return; // stale — dialog closed / re-opened
      // Validate the shape at the boundary rather than trusting a blind cast, so
      // an API change surfaces as a controlled fallback instead of a broken
      // object rendered downstream.
      if (!isRequestLog(d)) throw new Error("unexpected log-detail shape");
      setDetailLog(d as RequestLogDetail);
    } catch {
      if (detailReqRef.current !== reqId) return;
      // Fallback to the row we already have. RequestLogDetail only adds optional
      // fields on top of RequestLog, so the row is a valid (if sparse) detail —
      // no unsafe cast needed.
      setDetailLog({ ...r });
    } finally {
      if (detailReqRef.current === reqId) setDetailLoading(false);
    }
  }

  // Which dialog is open comes from the URL. When `detail` names a row
  // that's on the page, its own data seeds the dialog at once and the full
  // detail follows; otherwise the detail is fetched by id.
  useEffect(() => {
    if (detailId == null) return;
    const mode = detailModeParam;
    const row = (logs.data?.items ?? []).find((r) => r.id === detailId);
    if (row) void loadRowDetail(row, mode);
    else void loadDetail(detailId, mode);
    // Runs when the URL's detail changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailId, detailModeParam]);

  function openDetail(r: RequestLog, mode: "info" | "debug") {
    setDetailMode(mode);
    const next = new URLSearchParams(searchParams);
    next.set("detail", String(r.id));
    if (mode === "debug") next.set("mode", "debug");
    else next.delete("mode");
    setSearchParams(next, { replace: true, preventScrollReset: true });
  }

  async function downloadDetail() {
    if (!detailLog) return;
    const payload = await fetchDetailExport(detailLog.id);
    if (payload == null) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `voidswitch-request-${detailLog.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Fetch the server's redacted export for one request log. Copy and download
   * share it so the clipboard never holds more than the file does.
   */
  async function fetchDetailExport(id: number): Promise<unknown | null> {
    const token = getToken();
    const response = await fetch(
      `${API_BASE}/api/admin/logs/requests/${id}/download`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" },
    );
    if (!response.ok) {
      notify(tr("logs.downloadFailed" as TK), `HTTP ${response.status}`, "error");
      return null;
    }
    return response.json();
  }

  /**
   * One cell of a request row, by column: `user_model` stacks the caller above
   * the token they used, and every value that can be filtered on is a button
   * that fills in the matching condition.
   */
  function renderRequestCell(r: RequestLog, columnId: string) {
    switch (columnId) {
      case "id":
        return (
          <span style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, whiteSpace: "nowrap" }}>
            {r.id}
          </span>
        );
      case "time":
        return (
          <span className={cell.nowrap} style={{ color: tokens.colorNeutralForeground3 }}>
            {formatDate(r.started_at ?? r.ts)}
          </span>
        );
      case "user_model":
        return r.user_sub || r.token_id != null ? (
          <div>
            {r.user_sub ? (
              <button
                type="button"
                className={cellStyles.clickable}
                title={
                  r.user_nickname
                    ? `${r.user_name ?? r.user_sub} · ${r.user_nickname} · ${tr("logs.clickToFilter" as TK)}`
                    : `${r.user_name ?? r.user_sub} · ${tr("logs.clickToFilter" as TK)}`
                }
                onClick={() => filterBy("user", r.user_sub ?? "")}
              >
                <UserHandle handle={r.user_name ?? r.user_sub} nickname={r.user_nickname} />
              </button>
            ) : (
              <span>—</span>
            )}
            {r.token_id != null ? (
              <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                <button
                  type="button"
                  className={cellStyles.clickable}
                  title={tr("logs.clickToFilter" as TK)}
                  onClick={() => filterBy("token", String(r.token_id))}
                >
                  {r.token_name ?? `#${r.token_id}`}
                </button>
              </Text>
            ) : (
              <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                {r.token_name ?? "—"}
              </Text>
            )}
          </div>
        ) : (
          "—"
        );
      case "model":
        return r.model ? (
          <button
            type="button"
            className={cellStyles.clickable}
            title={`${r.model} · ${tr("logs.clickToFilter" as TK)}`}
            onClick={() => filterBy("model", r.model ?? "")}
          >
            {r.model}
          </button>
        ) : (
          "—"
        );
      case "provider":
        return r.provider_name ? (
          <button
            type="button"
            className={cellStyles.clickable}
            title={`${r.provider_name} · ${tr("logs.clickToFilter" as TK)}`}
            onClick={() => filterBy("provider", r.provider_name ?? "")}
          >
            {r.provider_name}
          </button>
        ) : (
          <span style={{ color: tokens.colorNeutralForeground3 }}>—</span>
        );
      case "client_ip":
        return (
          <span
            style={{
              color: tokens.colorNeutralForeground3,
              fontFamily: tokens.fontFamilyMonospace,
              fontSize: 12,
              whiteSpace: "nowrap",
            }}
          >
            {r.client_ip ? (
              <button
                type="button"
                className={cellStyles.clickable}
                title={tr("logs.clickToFilter" as TK)}
                onClick={() => filterBy("client_ip", r.client_ip ?? "", "contains")}
              >
                {r.client_ip.length > MAX_IP_CHARS ? (
                  <Tooltip content={r.client_ip} relationship="label">
                    <span>{truncateIp(r.client_ip)}</span>
                  </Tooltip>
                ) : (
                  r.client_ip
                )}
              </button>
            ) : (
              "—"
            )}
          </span>
        );
      case "req_status":
        return r.req_status ? (
          <button
            type="button"
            className={cellStyles.clickable}
            title={tr("logs.clickToFilter" as TK)}
            onClick={() => filterBy("req_status", r.req_status ?? "")}
          >
            <Badge
              color={
                r.req_status === "completed" ? "success" :
                r.req_status === "pending" ? "warning" :
                r.req_status === "cancelled" ? "subtle" :
                r.req_status === "terminated" ? "danger" :
                r.req_status === "error" ? "danger" : "subtle"
              }
              appearance="filled"
              style={{ cursor: "pointer" }}
            >
              {r.req_status === "pending" ? tr("logs.reqStatusPending" as TK) :
               r.req_status === "completed" ? tr("logs.reqStatusCompleted" as TK) :
               r.req_status === "cancelled" ? tr("logs.reqStatusCancelled" as TK) :
               r.req_status === "terminated" ? tr("logs.reqStatusTerminated" as TK) :
               r.req_status === "error" ? tr("logs.reqStatusError" as TK) :
               r.req_status}
            </Badge>
          </button>
        ) : (
          "—"
        );
      case "status_code":
        return (
          <button
            type="button"
            className={cellStyles.clickable}
            title={tr("logs.clickToFilter" as TK)}
            onClick={() =>
              filterBy("status_code", r.status_code != null ? String(r.status_code) : "")
            }
          >
            <Badge color={r.success ? "success" : "danger"} appearance="filled" style={{ cursor: "pointer" }}>
              {r.status_code ?? "ERR"}
            </Badge>
          </button>
        );
      case "ttft":
        return (
          <span style={{ color: tokens.colorNeutralForeground3 }}>
            {r.first_token_ms != null ? `${Math.round(r.first_token_ms)}ms` : "—"}
          </span>
        );
      case "duration":
        return (
          <span
            style={{
              color: tokens.colorNeutralForeground3,
              fontFamily: tokens.fontFamilyMonospace,
              fontSize: 12,
              whiteSpace: "nowrap",
            }}
          >
            {formatDuration(requestDurationMs(r, durationNow, liveEnabled))}
          </span>
        );
      case "tokens":
        return formatGrouped(r.total_tokens, i18n.language || "en");
      case "tokens_per_sec":
        return (
          <span
            style={{
              color: tokens.colorNeutralForeground3,
              fontFamily: tokens.fontFamilyMonospace,
              fontSize: 12,
              whiteSpace: "nowrap",
            }}
          >
            {tokensPerSecondOf(r, durationNow, liveEnabled)}
          </span>
        );
      case "attempts":
        return r.attempts;
      default:
        return (
          <div style={{ display: "flex", gap: 4 }}>
            <Tooltip content={tr("logs.viewDetail" as TK)} relationship="label">
              <Button
                size="small"
                appearance="subtle"
                icon={<InfoRegular />}
                disabled={detailLoading}
                aria-label={tr("logs.viewDetail" as TK)}
                onClick={() => openDetail(r, "info")}
              />
            </Tooltip>
            {/* Debug detail: the per-attempt trail with redacted headers. Staff
                (admin and above) can open it for any row that made an attempt;
                bodies inside remain owner / co-owner only and are stripped
                server-side for everyone else. */}
            {isStaffView && r.attempts > 0 ? (
              <Tooltip content={tr("logs.viewDebug" as TK)} relationship="label">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<BugRegular />}
                  disabled={detailLoading}
                  aria-label={tr("logs.viewDebug" as TK)}
                  onClick={() => openDetail(r, "debug")}
                />
              </Tooltip>
            ) : null}
            {chatLinkFor(r, isOwner, user?.id) ? (
              <Tooltip content={tr("chatLink.open" as TK)} relationship="label">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ChatRegular />}
                  aria-label={tr("chatLink.open" as TK)}
                  onClick={() => navigate(chatLinkFor(r, isOwner, user?.id) ?? "")}
                />
              </Tooltip>
            ) : null}
          </div>
        );
    }
  }

  // The column chooser sits above the table, next to the count of what the
  // current filter set matched.
  const columnChooser = (
    <ColumnOptions columns={columns} value={layout} onChange={setLayout} />
  );

  if (logs.loading) return <Loading />;
  if (logs.error) return <ErrorText error={logs.error} />;
  const data = logs.data;
  if (!data) return null;

  const detailDialogBody = (insideDrawer: boolean) => (
    <>

            <DialogTitle>
              <CopyIdTrigger id={`#${detailLog?.id ?? ""}`} label={tr("common.copy" as TK)}>
                {tr("logs.requestDetailTitle" as TK).replace("{id}", String(detailLog?.id ?? ""))}
              </CopyIdTrigger>
              {detailMode === "debug" ? (
                <Badge color="warning" appearance="tint" style={{ marginLeft: 8 }}>debug</Badge>
              ) : null}
            </DialogTitle>
            <DialogContent style={insideDrawer ? { overflowY: "auto", flex: "1 1 auto", minHeight: 0 } : undefined}>
              {detailLog && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: tokens.fontFamilyBase }}>
                  {/* Summary grid */}
                  <div className={styles.detailGrid}>
                    <DetailRow label={tr("logs.time" as TK)} value={formatDate(detailLog.ts)} />
                    <DetailRow label={tr("logs.startedAt" as TK)} value={detailLog.started_at ? formatDateMs(detailLog.started_at) : "—"} />
                    {detailLog.finished_at ? <DetailRow label={tr("logs.finishedAt" as TK)} value={formatDateMs(detailLog.finished_at)} /> : null}
                    {detailLog.first_token_ms != null ? <DetailRow label={tr("logs.colTtft" as TK)} value={`${Math.round(detailLog.first_token_ms)}ms`} /> : null}
                    <DetailRow label={tr("logs.colDuration" as TK)} value={formatDuration(requestDurationMs(detailLog, Date.now(), liveEnabled))} />
                    {detailLog.latency_ms != null ? (
                      <DetailRow
                        label={tr("logs.connectTime" as TK)}
                        value={`${Math.round(detailLog.latency_ms)}ms`}
                      />
                    ) : null}
                    <DetailRow
                      label={tr("logs.colReqStatus" as TK)}
                      value={
                        detailLog.req_status
                          ? tr(REQ_STATUS_LABEL[detailLog.req_status] ?? "")
                          : "—"
                      }
                    />
                    <DetailRow label={tr("logs.colClientIp" as TK)} value={detailLog.client_ip ?? "—"} />
                    <DetailRow
                      label={tr("logs.user" as TK)}
                      value={
                        detailLog.user_nickname
                          ? `${detailLog.user_name ?? detailLog.user_sub ?? "—"} (${detailLog.user_nickname})`
                          : detailLog.user_name ?? detailLog.user_sub ?? "—"
                      }
                    />
                    <DetailRow
                      label={tr("logs.token" as TK)}
                      value={
                        detailLog.token_name ??
                        (detailLog.token_id != null ? `#${detailLog.token_id}` : "—")
                      }
                    />
                    <DetailRow label={tr("logs.model" as TK)} value={detailLog.model ?? "—"} />
                    <DetailRow label={tr("logs.route" as TK)} value={`${detailLog.inbound_style ?? "?"}→${detailLog.upstream_style ?? "?"}`} />
                    <DetailRow label={tr("logs.stream" as TK)} value={detailLog.stream ? "yes" : "no"} />
                    <DetailRow label={tr("logs.tries" as TK)} value={String(detailLog.attempts)} />
                    <DetailRow label={tr("logs.userAgent" as TK)} value={detailLog.user_agent ?? "—"} />
                    <DetailRow label={tr("logs.opencodePlugin" as TK)} value={detailLog.opencode_plugin ?? "—"} />
                    {detailLog.conversation_id != null ? (
                      <DetailRow
                        label={tr("chatLink.open" as TK)}
                        value={
                          chatLinkFor(detailLog, isOwner, user?.id)
                            ? chatLinkFor(detailLog, isOwner, user?.id) ?? "—"
                            : tr("chatLink.unavailable" as TK)
                        }
                      />
                    ) : null}
                  </div>
                  {detailLog.conversation_id != null && chatLinkFor(detailLog, isOwner, user?.id) ? (
                    <Button
                      appearance="secondary"
                      icon={<ChatRegular />}
                      onClick={() => navigate(chatLinkFor(detailLog, isOwner, user?.id) ?? "")}
                    >
                      {tr("chatLink.open" as TK)}
                    </Button>
                  ) : null}

                  {detailLog.error && (
                    <div>
                      <Text size={200} weight="semibold" block style={{ color: tokens.colorPaletteRedForeground1, marginBottom: 2 }}>
                        {tr("logs.error" as TK)}
                      </Text>
                      <Text size={200} block style={{ color: tokens.colorPaletteRedForeground1, fontFamily: tokens.fontFamilyMonospace, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                        {detailLog.error}
                      </Text>
                    </div>
                  )}

                  {/* Exactly one attempt trail per dialog. The debug view's copy
                      is a strict superset of the summary (chain + headers, plus
                      bodies for owners), so rendering both only repeated the
                      same rows. */}
                  {(() => {
                    const isDebug = detailMode === "debug";
                    // A row whose debug detail is withheld (an operator-side row
                    // an admin may see, or a level-1 client row) still has the
                    // always-visible chain, so fall back to it rather than
                    // claiming there is nothing.
                    const attempts = isDebug
                      ? (detailLog.debug_attempts ?? detailLog.attempts_summary)
                      : detailLog.attempts_summary;
                    if (!attempts || attempts.length === 0) {
                      return isDebug ? (
                        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                          {tr("logs.attemptsEmpty" as TK)}
                        </Text>
                      ) : null;
                    }
                    return (
                      <div
                        style={
                          isDebug
                            ? {
                                borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
                                paddingTop: 8,
                              }
                            : undefined
                        }
                      >
                        {isDebug ? (
                          <Text size={200} weight="semibold" block style={{ marginBottom: 8 }}>
                            {tr("logs.debugData" as TK)}
                          </Text>
                        ) : null}
                        <AttemptTrail attempts={attempts} showBodies={isDebug && isOwner} />
                      </div>
                    );
                  })()}
                </div>
              )}
            </DialogContent>
            <DialogActions>
              {(isStaffView || isRoleGroupAdminView) && detailLog ? (
                <>
                  <Tooltip content={tr("logs.copyJsonHint" as TK)} relationship="description">
                    <CopyButton
                      key={detailLog.id}
                      appearance="subtle"
                      icon={<CopyRegular />}
                      text={detailExport?.id === detailLog.id ? detailExport.text : ""}
                      disabled={detailExport?.id !== detailLog.id || detailLog.id !== detailId}
                    >
                      {tr("logs.copyJson" as TK)}
                    </CopyButton>
                  </Tooltip>
                  <Button
                    appearance="subtle"
                    style={{ display: detailExportFailed ? "inline-flex" : "none" }}
                    onClick={() => setDetailExportRetry((value) => value + 1)}
                  >{tr("common.retry" as TK)}</Button>
                  <Button appearance="subtle" icon={<ArrowDownloadRegular />} onClick={() => void downloadDetail()}>
                    {tr("logs.downloadJson" as TK)}
                  </Button>
                </>
              ) : null}
              <Button appearance="primary" onClick={closeDetail}>
                {tr("common.close" as TK)}
              </Button>
            </DialogActions>
              </>
  );


  return (
    <>
      <div
        className={mergeClasses(styles.stickyFilter, canvasClass)}
        style={{
          marginBottom: 12,
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "flex-end",
        }}
      >
        <div style={{ flex: "1 1 480px", minWidth: 280 }}>
          <FilterBuilder key={JSON.stringify(conditions)} fields={filterFields} value={conditions} onChange={setConditions} />
        </div>
        <span style={{ flex: "1 1 auto", minWidth: 8 }} />
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
            {columnChooser}
          </div>
          <Input
            aria-label={tr("logs.requestId" as TK)}
            placeholder={tr("logs.requestId" as TK)}
            value={goToId}
            type="number"
            className={styles.idInput}
            onChange={(_, d) => setGoToId(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void jumpToId();
            }}
          />
          <Tooltip content={tr("logs.viewDetail" as TK)} relationship="label">
            <Button
              appearance="subtle"
              icon={<InfoRegular />}
              disabled={!goToId.trim() || detailLoading}
              onClick={() => void openRequestById("info")}
              aria-label={tr("logs.viewDetail" as TK)}
            />
          </Tooltip>
          <Tooltip content={tr("logs.viewDebug" as TK)} relationship="label">
            <Button
              appearance="subtle"
              icon={<BugRegular />}
              disabled={!goToId.trim() || detailLoading || !isStaffView}
              onClick={() => void openRequestById("debug")}
              aria-label={tr("logs.viewDebug" as TK)}
            />
          </Tooltip>
          <Tooltip content={tr("logs.jump" as TK)} relationship="label">
            <Button
              appearance="subtle"
              icon={<ArrowEnterRegular />}
              disabled={!goToId.trim()}
              onClick={() => void jumpToId()}
              aria-label={tr("logs.jump" as TK)}
            />
          </Tooltip>
        </div>
      </div>
      {liveEnabled ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
            padding: "6px 10px",
            borderRadius: tokens.borderRadiusMedium,
            background: tokens.colorNeutralBackground3,
            color: tokens.colorNeutralForeground2,
            fontSize: 12,
          }}
        >
          <Badge
            color={liveNotice ? "danger" : "success"}
            appearance="filled"
            size="small"
          >
            {liveNotice
              ? tr("logs.liveError" as TK)
              : tr("logs.liveOn" as TK)}
          </Badge>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {liveNotice ?? tr("logs.liveHint" as TK)}
          </Text>
        </div>
      ) : null}
      <div ref={containerRef}>
      {!pagedRows.length ? (
        <EmptyState icon={<DocumentRegular />} title={tr((hasFilters ? "common.emptyResults" : "logs.emptyRequests") as TK)} description={tr((hasFilters ? "common.emptyResultsDesc" : "logs.emptyRequestsDesc") as TK)} />
      ) : <DataTable ariaLabel={tr("logs.requests" as TK)} style={columnTableStyle(shownColumns)} stickyHeader pinFirstColumn>
        <colgroup>{shownColumns.map((column) => <col key={column.id} style={{ width: column.width }} />)}</colgroup>
        <TableHeader>
          <TableRow>
            {shownColumns.map((column) => {
              const target = REQUEST_SORT_FIELDS[column.id];
              return (
                <TableHeaderCell
                  key={column.id}
                  {...reorderColumn(column.id)}
                  data-column-id={column.id}
                  style={{
                    width: column.width,
                    position: "relative",
                    paddingInlineEnd: 18,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  aria-sort={
                    target && sort.column === target
                      ? sort.direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                >
                  {target ? (
                    <button
                      type="button"
                      className={styles.sortHeader}
                      onClick={() => {
                        const next = nextSort(sortOf(sort), target);
                        setSortParam(
                          next ? `${REQUEST_SORT_FIELDS[next.id] ?? next.id}:${next.direction}` : "",
                        );
                      }}
                    >
                      {column.label}
                    </button>
                  ) : (
                    column.label
                  )}
                  <ColumnResizeHandle
                    label={column.label}
                    width={column.width}
                    onChange={(width) =>
                      setLayout(
                        columnWidthLayout(layout, column.id, width ?? undefined),
                      )
                    }
                  />
                </TableHeaderCell>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {pagedRows.map((r) => (
            <TableRow
              key={r.id}
              data-log-row={r.id}
              className={r.id === highlightId ? hl.row : undefined}
            >
              {shownColumns.map((column) => (
                <TableCell key={column.id} data-column-id={column.id}>
                  {renderRequestCell(r, column.id)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </DataTable>}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ flex: "1 1 auto", minWidth: 0 }}>
          {liveEnabled ? <LiveCapControl cap={liveLogCap} onChange={setLiveLogCap} /> : null}
        </div>
        <div style={{ marginLeft: "auto" }}>
          {liveEnabled ? (
            <Pager
              total={liveTotal}
              offset={offset}
              limit={pageSize}
              onChange={setOffset}
              onLimitChange={setPageSizePref}
            />
          ) : (
            <Pager
              total={data.total}
              offset={offset}
              limit={pageSize}
              onChange={setOffset}
              onLimitChange={setPageSizePref}
            />
          )}
        </div>
      </div>

      {/* Detail modal: the same Dialog in popup mode, a right-hand OverlayDrawer
          (slide-in) in drawer mode. */}
      {overlayMode === "drawer" ? (
        <OverlayDrawer
          open={detailLog !== null}
          onOpenChange={(_: unknown, d: { open: boolean }) => {
            if (!d.open) closeDetail();
          }}
          position="end"
          size="medium"
          style={{ width: "min(820px, 100vw)", maxWidth: "100vw", height: "100dvh", maxHeight: "100dvh", padding: tokens.spacingHorizontalXXL, boxSizing: "border-box" } as CSSProperties}
          backdrop={{ style: { backgroundColor: tokens.colorBackgroundOverlay } }}
        >
          {detailLog ? (
            <div style={{ display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM, height: "100%", minHeight: 0 }}>
              {detailDialogBody(true)}
            </div>
          ) : null}
        </OverlayDrawer>
      ) : (
      <Dialog
        open={detailLog !== null}
        onOpenChange={(_, d) => {
          if (!d.open) closeDetail();
        }}
      >
        <DialogSurface style={overlaySurface(overlayMode, 820)}>
          <DialogBody>{detailDialogBody(false)}</DialogBody>
        </DialogSurface>
      </Dialog>
      )}
    </>
  );
}

// A labelled value in the dialog, copied by the button at its end.
function DetailRow({ label, value }: { label: string; value: string }) {
  return <CopyField label={label} value={value} copyValue={value === "—" ? "" : value} />;
}

function CodeBlock({ label, value }: { label: string; value: unknown }) {
  if (value == null) return null;
  const str = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (!str || str === "{}" || str === "null") return null;
  return (
    <div style={{ marginBottom: 6 }}>
      <Text size={200} weight="semibold" block style={{ color: tokens.colorNeutralForeground3, marginBottom: 2 }}>
        {label}
      </Text>
      <CopyableCode
        text={str}
        language={typeof value === "string" ? undefined : "JSON"}
        maxHeight={240}
      />
    </div>
  );
}

function AttemptTrail({
  attempts,
  showBodies = false,
}: {
  attempts: RequestLogAttempt[];
  // Owner-only: request/response bodies inside each attempt entry. Headers
  // are shown to staff and above; the backend strips bodies for non-owners.
  showBodies?: boolean;
}) {
  const { t } = useTranslation();
  const styles = useStyles();
  type TK = keyof Translations;
  // Collapsed by default. Each attempt card expands independently. The detail
  // wrapper is display-toggled rather than conditionally mounted so a Dialog's
  // FocusTrapZone never re-focuses when an attempt opens.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) =>
    setOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  const onKey = (key: string) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle(key);
    }
  };

  const cardStyle = {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: 8,
  } as const;
  const headerStyle = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    cursor: "pointer",
  } as const;

  return (
    <div style={{ marginTop: 8 }}>
      <Text
        size={200}
        weight="semibold"
        block
        style={{ color: tokens.colorNeutralForeground3, marginBottom: 4 }}
      >
        {t("logs.attempts" as TK)} ({attempts.length})
      </Text>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {attempts.map((a, i) => {
          const key = String(a.attempt ?? i);
          const expanded = !!open[key];
          const chevron = expanded ? <ChevronDownRegular /> : <ChevronRightRegular />;
          const route = a.proxy_url
            ? redactProxyUrl(a.proxy_url)
            : a.local_address
              ? redactProxyUrl(a.local_address)
              : a.route_type;
          const detailStyle = { display: expanded ? "block" : "none", marginTop: 6 };

          if (a.skipped) {
            return (
              <div key={key} style={cardStyle}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => toggle(key)}
                  onKeyDown={onKey(key)}
                  style={headerStyle}
                >
                  {chevron}
                  <Badge appearance="tint" color="informative">
                    #{a.attempt ?? i + 1}
                  </Badge>
                  <Badge appearance="filled" color="warning">
                    {t("logs.skipped" as TK)}
                  </Badge>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {a.provider ?? "—"}
                    {a.upstream_model ? ` · ${a.upstream_model}` : ""}
                    {a.pool ? ` · pool ${a.pool}` : ""}
                  </Text>
                </div>
                <div style={detailStyle}>
                  {route ? <Text size={200} block style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace }}>{route}</Text> : null}
                  {a.error ? (
                    <Text
                      size={200}
                      block
                      style={{
                        color: tokens.colorPaletteYellowForeground1,
                        fontFamily: tokens.fontFamilyMonospace,
                        marginTop: 4,
                      }}
                    >
                      {a.error}
                    </Text>
                  ) : null}
                </div>
              </div>
            );
          }
          const ok =
            !a.network_error &&
            a.status_code != null &&
            a.status_code >= 200 &&
            a.status_code < 300;
          const statusLabel = a.network_error
            ? t("logs.networkError" as TK)
            : (a.status_code ?? "ERR");
          const policyDetails = [
            a.original_classification && a.final_classification
              ? `${a.original_classification} → ${a.final_classification}`
              : a.final_classification,
            a.policy_action,
            a.provenance,
            a.matched_rule_name
              ? `${t("logs.matchedRule" as TK)}: ${a.matched_rule_name}`
              : null,
          ].filter(Boolean).join(" · ");
          return (
            <div key={key} style={cardStyle}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggle(key)}
                onKeyDown={onKey(key)}
                style={headerStyle}
              >
                {chevron}
                <Badge appearance="tint" color="informative">
                  #{a.attempt ?? i + 1}
                </Badge>
                <Badge appearance="filled" color={ok ? "success" : "danger"}>
                  {statusLabel}
                </Badge>
                {a.error_class ? (
                  <Badge appearance="outline">{a.error_class}</Badge>
                ) : null}
                {a.cancel_source ? (
                  <Badge appearance="tint" color={a.cancel_source === "client" ? "informative" : "warning"}>
                    {a.cancel_source === "client"
                      ? t("logs.cancelClient" as TK)
                      : t("logs.cancelServer" as TK)}
                  </Badge>
                ) : null}
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                  {a.provider ?? "—"}
                  {a.upstream_model ? ` · ${a.upstream_model}` : ""}
                  {a.key_preview ? ` · ${a.key_preview}` : ""}
                  {a.duration_ms != null ? ` · ${Math.round(a.duration_ms)}ms` : ""}
                </Text>
              </div>
              <div style={detailStyle}>
                <div className={styles.detailGrid}>
                  <DetailRow label={t("logs.status" as TK)} value={String(statusLabel)} />
                  <DetailRow label={t("logs.provider" as TK)} value={a.provider ?? "—"} />
                  {a.upstream_model ? <DetailRow label={t("logs.modelRoute" as TK)} value={a.upstream_model} /> : null}
                  {a.key_preview ? <DetailRow label={t("logs.key" as TK)} value={a.key_preview} /> : null}
                  {route ? <DetailRow label={t("logs.proxy" as TK)} value={route} /> : null}
                  {a.connect_ms != null ? (
                    <DetailRow
                      label={t("logs.connectTime" as TK)}
                      value={`${Math.round(a.connect_ms)}ms`}
                    />
                  ) : null}
                  {a.duration_ms != null ? <DetailRow label={t("logs.latency" as TK)} value={`${Math.round(a.duration_ms)}ms`} /> : null}
                  {a.total_tokens ? (
                    <DetailRow
                      label={t("logs.tokens" as TK)}
                      value={`${formatGrouped(a.prompt_tokens ?? 0, i18n.language || "en")}+${formatGrouped(a.completion_tokens ?? 0, i18n.language || "en")}=${formatGrouped(a.total_tokens, i18n.language || "en")}`}
                    />
                  ) : null}
                  {a.pool ? <DetailRow label={t("logs.pool" as TK)} value={a.pool} /> : null}
                </div>
                {policyDetails ? (
                  <Text size={200} block style={{ color: tokens.colorNeutralForeground3, marginBottom: 4 }}>
                    {t("logs.policyDecision" as TK)}: {policyDetails}
                    {a.protected_repeat_used ? ` · ${t("logs.protectedRepeat" as TK)}` : ""}
                    {a.rule_status_matched ? ` · ${t("logs.statusMatched" as TK)}` : ""}
                    {a.rule_body_matched ? ` · ${t("logs.bodyMatched" as TK)}` : ""}
                  </Text>
                ) : null}
                {a.network_attempts && a.network_attempts.length > 0 ? (
                  <div style={{ marginBottom: 6, paddingLeft: 12, borderLeft: `2px solid ${tokens.colorNeutralStroke2}` }}>
                    <Text size={200} weight="semibold" block style={{ color: tokens.colorNeutralForeground3, marginBottom: 2 }}>
                      {t("logs.networkAttempts" as TK)} ({a.network_attempts.length})
                    </Text>
                    {a.network_attempts.map((networkAttempt, networkIndex) => {
                      const netRoute = networkAttempt.node_id != null
                        ? networkAttempt.node_note
                          ? `${t("logs.node" as TK)} #${networkAttempt.node_id} · ${networkAttempt.node_note}`
                          : `${t("logs.node" as TK)} #${networkAttempt.node_id}`
                        : networkAttempt.route_type;
                      return (
                        <Text
                          key={`${networkAttempt.attempt}-${networkIndex}`}
                          size={200}
                          block
                          style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, wordBreak: "break-all" }}
                        >
                          #{networkAttempt.attempt}
                          {netRoute ? ` · ${netRoute}` : ""}
                          {networkAttempt.status_code != null ? ` · HTTP ${networkAttempt.status_code}` : ""}
                          {networkAttempt.pool_timeout ? ` · ${t("logs.poolTimeout" as TK)}` : ""}
                          {networkAttempt.deadline_timeout ? ` · ${t("logs.deadlineTimeout" as TK)}` : ""}
                          {networkAttempt.duration_ms != null ? ` · ${Math.round(networkAttempt.duration_ms)}ms` : ""}
                          {networkAttempt.error ? ` · ${networkAttempt.error}` : ""}
                        </Text>
                      );
                    })}
                  </div>
                ) : null}
                <Text
                  size={200}
                  block
                  style={{
                    color: tokens.colorNeutralForeground3,
                    fontFamily: tokens.fontFamilyMonospace,
                    wordBreak: "break-all",
                    marginBottom: 4,
                  }}
                >
                  {`${a.method ?? "POST"} ${a.url ?? "—"}`}
                </Text>
                {a.error ? (
                  <Text
                    size={200}
                    block
                    style={{
                      color: tokens.colorPaletteRedForeground1,
                      fontFamily: tokens.fontFamilyMonospace,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all",
                      marginBottom: 4,
                    }}
                  >
                    {a.error}
                  </Text>
                ) : null}
                <CodeBlock label={t("logs.reqHeaders" as TK)} value={a.req_headers} />
                {showBodies ? (
                  <CodeBlock label={t("logs.reqBody" as TK)} value={a.req_body} />
                ) : null}
                <CodeBlock label={t("logs.respHeaders" as TK)} value={a.resp_headers} />
                {showBodies ? (
                  <CodeBlock label={t("logs.respBody" as TK)} value={a.resp_body} />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- the audit table's filter set ------------------------------------------ //

/** One field of the audit table that can be filtered and ordered. */
interface AuditLogField extends FilterField {
  id: "id" | "time" | "actor" | "scope" | "action" | "target_type" | "target_id"
    | "ip" | "user_agent" | "credential";
  label: string;
}

/** The audit table's columns with the filter each one gets. */
const AUDIT_COLUMNS: {
  id: AuditLogField["id"];
  heading: string;
  field?: Omit<AuditLogField, "id" | "label" | "options">;
  sortable?: boolean;
}[] = [
  { id: "id", heading: "logs.id", sortable: true },
  { id: "time", heading: "logs.time", sortable: true, field: { type: "time", defaultOperator: "between" } },
  { id: "actor", heading: "logs.actor", sortable: true, field: { type: "choice" } },
  { id: "scope", heading: "logs.scope", sortable: true, field: { type: "choice" } },
  { id: "action", heading: "logs.action", sortable: true, field: { type: "choice" } },
  { id: "target_type", heading: "logs.target", sortable: true, field: { type: "choice" } },
  { id: "ip", heading: "logs.ip", sortable: true, field: { type: "text", defaultOperator: "contains" } },
  { id: "user_agent", heading: "logs.userAgent", sortable: true, field: { type: "text", defaultOperator: "contains" } },
  { id: "credential", heading: "logs.credential", sortable: true, field: { type: "text" } },
];

function auditLogFilterFields(
  t: (key: string) => string,
  conditions: FilterCondition[],
  options?: AuditFilterOptions,
): AuditLogField[] {
  const choices = (current: string[], candidates: SearchChoice[]) => {
    const known = new Set(candidates.map((c) => c.value));
    return [...candidates, ...current.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v }))];
  };
  const candidates: Partial<Record<AuditLogField["id"], SearchChoice[]>> = {
    actor: (options?.actors ?? []).map((a) => ({ value: a.sub, label: a.name })),
    scope: (options?.scopes ?? []).map((s) => ({ value: s, label: s })),
    action: (options?.actions ?? []).map((a) => ({ value: a, label: a })),
    target_type: (options?.target_types ?? []).map((tt) => ({ value: tt, label: tt })),
    credential: (options?.credentials ?? []).map((c) => ({ value: c, label: c })),
  };
  return AUDIT_COLUMNS.map((column): AuditLogField | undefined => {
    if (!column.field) return undefined;
    const current = conditions.find((c) => c.field === column.id)?.values ?? [];
    const list = candidates[column.id];
    return {
      ...column.field,
      id: column.id,
      label: t(column.heading),
      allowEmpty: ["actor", "target_type", "target_id", "ip", "user_agent", "credential"].includes(column.id),
      ...(list ? { options: choices(current, list) } : {}),
    };
  }).filter((field): field is AuditLogField => field !== undefined);
}

function AuditLogs({
  refreshKey,
}: {
  refreshKey: number;
}) {
  const { t: ta } = useTranslation();
  type TK = keyof Translations;
  const { isOwner } = useAuth();
  const confirm = useConfirm();
  const notify = useNotify();
  const hl = useHighlightStyles();
  const cellStyles = useFilterStyles();
  const overlayMode = useOverlayMode();
  const [layout, setLayout] = useStoredPreference<ColumnLayout>("logs.audit.columns", {}, parseColumnLayout);
  const columns = useMemo<LayoutColumn[]>(() => [
    { id: "id", label: ta("logs.id" as TK), width: 96, required: true },
    { id: "time", label: ta("logs.time" as TK), width: 178 },
    { id: "actor", label: ta("logs.actor" as TK), width: 160 },
    { id: "scope", label: ta("logs.scope" as TK), width: 108 },
    { id: "action", label: ta("logs.action" as TK), width: 176 },
    { id: "target", label: ta("logs.target" as TK), width: 140 },
    { id: "detail", label: ta("logs.detail" as TK), width: 280 },
    { id: "ip", label: ta("logs.ip" as TK), width: 144 },
    { id: "userAgent", label: ta("logs.userAgent" as TK), width: 175 },
    ...(isOwner ? [{ id: "sensitive", label: ta("logs.sensitive" as TK), width: 110, required: true }] : []),
  ], [ta, isOwner]);
  const shownColumns = useMemo(() => visibleColumns(columns, layout), [columns, layout]);
  const reorderColumn = useColumnReorder(columns, layout, setLayout);
  const [pageSizePref, setPageSizePref] = usePageSize("logs.audit.pageSize");
  const { config: site } = useSiteConfig();
  const pageSize = Math.max(1, pageSizePref ?? site.logs_page_size ?? DEFAULT_PAGE);
  const [offset, setOffset] = useState(0);
  const [conditions, setConditions] = useQueryState<FilterCondition[], FilterCondition[]>(
    "f",
    [],
    queryFilters,
  );
  const [sortParam] = useQueryState("sort", "", queryString);
  const sort = parseLogSortParam(sortParam);
  // A different filter set or order is a different result: start again at its
  // first page.
  useEffect(() => {
    setOffset(0);
  }, [sortParam, conditions]);
  const [goToId, setGoToId] = useState("");
  const [revealed, setRevealed] = useState<{
    action: string;
    sensitive: unknown;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const options = useAsync<AuditFilterOptions>(
    () => api.get("/api/admin/logs/audit/filters"),
    [refreshKey],
  );
  const filterFields = useMemo(
    () => auditLogFilterFields(ta, conditions, options.data ?? undefined),
    [ta, conditions, options.data],
  );

  // The committed filter set and the order go to the server, which filters and
  // sorts the whole match before cutting the page.
  const queryParams = useMemo(
    () => ({
      filters: filterQuery(conditions).getAll("filters"),
      sort: sort.column,
      dir: sort.direction,
    }),
    [conditions, sort.column, sort.direction],
  );

  const logs = useAsync<Page<AuditLog>>(
    () =>
      api.get("/api/admin/logs/audit", {
        limit: pageSize,
        offset,
        ...queryParams,
      }),
    [offset, refreshKey, pageSize, queryParams],
  );
  const { highlightId, containerRef, markJump } = useIdJump(logs.data);

  async function jumpToId() {
    const id = Number(goToId.trim());
    if (Number.isNaN(id) || id <= 0) return;
    try {
      // The audit helper numbers the rows in the view the filter set and order
      // describe, so the jump lands on the page the row is actually on.
      const r = await api.get<{ offset: number; found: boolean }>(
        "/api/admin/logs/audit/locate",
        { id, filters: queryParams.filters },
      );
      if (!r.found) {
        notify(ta("logs.jumpNotFound" as TK), `#${id}`, "warning");
        return;
      }
      setOffset(Math.floor(r.offset / pageSize) * pageSize);
      markJump(id);
    } catch (e) {
      notify(
        ta("logs.jumpFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  /** Applies one field filter from a table cell, replacing any condition
   *  already on that field. */
  function filterBy(field: string, value: string, operator: FilterOperator = "eq") {
    if (!value) return;
    setConditions((current) => withCondition(current, { field, operator, values: [value] }));
  }

  // Links into this page (statistics, the reveal dialog, a shared bookmark)
  // carry the legacy single-value query parameters (`target_type`, `target_id`).
  // Turn them into committed conditions so the table filters on arrival.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const incoming: FilterCondition[] = [];
    const targetType = searchParams.get("target_type");
    if (targetType) incoming.push({ field: "target_type", operator: "eq", values: [targetType] });
    const targetId = searchParams.get("target_id");
    if (targetId) incoming.push({ field: "target_id", operator: "eq", values: [targetId] });
    const actor = searchParams.get("actor");
    if (actor) incoming.push({ field: "actor", operator: "eq", values: [actor] });
    if (incoming.length === 0) return;
    let merged = conditions;
    for (const condition of incoming) merged = withCondition(merged, condition);
    const next = new URLSearchParams(searchParams);
    next.delete("target_type");
    next.delete("target_id");
    next.delete("actor");
    next.delete("f");
    for (const value of queryFilters.serialize(merged) ?? []) next.append("f", value);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  }, [searchParams, conditions, setSearchParams]);

  const hasFilters = conditions.length > 0;
  const scopeLabel = (s: string) =>
    s === "admin"
      ? ta("common.admin" as TK)
        : s === "self"
          ? ta("common.self" as TK)
        : s === "system"
          ? ta("common.system" as TK)
          : s;
  // Each scope renders as a coloured pill wrapping its own icon, so the three
  // are told apart at a glance: admin (privileged) red, self (own action) blue,
  // system (automated/background) amber. Unknown scopes fall back to a neutral
  // text badge.
  const scopeMeta = (
    s: string,
  ): { icon: ReactElement; color: BadgeProps["color"] } | null => {
    if (s === "admin") return { icon: <LockClosedRegular />, color: "danger" };
    if (s === "self") return { icon: <PersonRegular />, color: "informative" };
    if (s === "system") return { icon: <SettingsRegular />, color: "warning" };
    return null;
  };

  async function reveal(a: AuditLog) {
    const ok = await confirm({
      title: ta("logs.revealTitle" as TK),
      message: ta("logs.revealMsg" as TK),
      confirmLabel: ta("logs.revealLabel" as TK),
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.post<{ action: string; sensitive: unknown }>(
        `/api/admin/logs/audit/${a.id}/reveal`,
      );
      setRevealed({ action: r.action, sensitive: r.sensitive });
    } catch (e) {
      notify(
        ta("logs.revealFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setBusy(false);
    }
  }

  const data = logs.data;

  return (
    <>
      <div
        style={{
          marginBottom: 12,
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "flex-end",
        }}
      >
        <div style={{ flex: "1 1 480px", minWidth: 280 }}>
          <FilterBuilder key={JSON.stringify(conditions)} fields={filterFields} value={conditions} onChange={setConditions} />
        </div>
        {/* Flexible gap pushes the display-options and jump-to-id tools to the far right. */}
        <span style={{ flex: "1 1 auto", minWidth: 8 }} />
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "nowrap" }}>
          <ColumnOptions columns={columns} value={layout} onChange={setLayout} />
          <Input
            aria-label={ta("logs.goToId" as TK)}
            placeholder={ta("logs.goToId" as TK)}
            value={goToId}
            type="number"
            style={ID_INPUT_STYLE}
            onChange={(_, d) => setGoToId(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void jumpToId();
            }}
          />
          <Tooltip content={ta("logs.jump" as TK)} relationship="label">
            <Button
              icon={<ArrowEnterRegular />}
              disabled={!goToId.trim()}
              onClick={() => void jumpToId()}
              aria-label={ta("logs.jump" as TK)}
            >
              {ta("logs.jump" as TK)}
            </Button>
          </Tooltip>
        </div>
      </div>

      {logs.loading ? (
        <Loading />
      ) : logs.error ? (
        <ErrorText error={logs.error} />
      ) : !data ? null : (
        <>
          <div ref={containerRef}>
          {!data.items.length ? (
            <EmptyState icon={<HistoryRegular />} title={ta((hasFilters ? "common.emptyResults" : "logs.emptyAudit") as TK)} description={ta((hasFilters ? "common.emptyResultsDesc" : "logs.emptyAuditDesc") as TK)} />
          ) : <DataTable ariaLabel={ta("logs.audit" as TK)} style={columnTableStyle(shownColumns)}>
            <colgroup>{shownColumns.map((column) => <col key={column.id} style={{ width: column.width }} />)}</colgroup>
            <TableHeader>
              <TableRow>
                {shownColumns.map((column) => (
                  <TableHeaderCell key={column.id} {...reorderColumn(column.id)} data-column-id={column.id} title={column.label} style={{ width: column.width, position: "relative", paddingInlineEnd: 18, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {column.label}
                    <ColumnResizeHandle label={column.label} width={column.width}
                      onChange={(width) => setLayout(columnWidthLayout(layout, column.id, width))} />
                  </TableHeaderCell>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((a) => {
                const cells: Record<string, ReactElement> = {
                  id: <TableCell key="id"
                    style={{
                      color: tokens.colorNeutralForeground3,
                      fontFamily: tokens.fontFamilyMonospace,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {a.id}
                  </TableCell>,
                  time: <TableCell key="time"
                    style={{
                      color: tokens.colorNeutralForeground3,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {formatDate(a.ts)}
                  </TableCell>,
                  actor: <TableCell key="actor">
                    {a.actor_sub ? (
                      <button
                        type="button"
                        className={cellStyles.clickable}
                        title={ta("logs.clickToFilter" as TK)}
                        onClick={() => filterBy("actor", a.actor_sub ?? "")}
                      >
                        {a.actor_name ?? a.actor_sub}
                      </button>
                    ) : (
                      "—"
                    )}
                    {a.credential ? (
                      <Tooltip
                        content={ta("logs.platformCredential" as TK, { fingerprint: a.credential })}
                        relationship="label"
                      >
                        <button
                          type="button"
                          className={cellStyles.clickable}
                          onClick={() => filterBy("credential", a.credential ?? "", "contains")}
                          style={{ display: "block", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 }}
                        >
                          {a.credential_key ? `${a.credential_key.name}#${a.credential_key.id}` : a.credential}
                        </button>
                      </Tooltip>
                    ) : null}
                  </TableCell>,
                  scope: <TableCell key="scope">
                    <button
                      type="button"
                      className={cellStyles.clickable}
                      title={ta("logs.clickToFilter" as TK)}
                      onClick={() => filterBy("scope", a.scope)}
                    >
                      <Tooltip content={scopeLabel(a.scope)} relationship="label">
                        {(() => {
                          const meta = scopeMeta(a.scope);
                          return meta ? (
                            <Badge
                              appearance="tint"
                              color={meta.color}
                              icon={meta.icon}
                              aria-label={scopeLabel(a.scope)}
                            >
                              {scopeLabel(a.scope)}
                            </Badge>
                          ) : (
                            <Badge appearance="tint">{scopeLabel(a.scope)}</Badge>
                          );
                        })()}
                      </Tooltip>
                    </button>
                  </TableCell>,
                  action: <TableCell key="action">
                    <button
                      type="button"
                      className={cellStyles.clickable}
                      title={ta("logs.clickToFilter" as TK)}
                      onClick={() => filterBy("action", a.action)}
                    >
                      {a.action}
                    </button>
                  </TableCell>,
                  target: <TableCell key="target">
                    {a.target_type ? (
                      <Tooltip
                        content={
                          a.target_label
                            ? `${a.target_label} · ${ta("logs.clickToFilter" as TK)}`
                            : ta("logs.clickToFilter" as TK)
                        }
                        relationship="description"
                        positioning="above"
                      >
                        <button
                          type="button"
                          className={cellStyles.clickable}
                          onClick={() => filterBy("target_type", a.target_type ?? "")}
                        >
                          {`${a.target_type}#${a.target_id ?? ""}`}
                        </button>
                      </Tooltip>
                    ) : (
                      "—"
                    )}
                  </TableCell>,
                  detail: <TableCell key="detail" style={{ maxWidth: 280 }}>
                    <DetailCell detail={a.detail} />
                  </TableCell>,
                  ip: <TableCell key="ip">
                    {a.ip ? (
                      <button
                        type="button"
                        className={cellStyles.clickable}
                        title={ta("logs.clickToFilter" as TK)}
                        onClick={() => filterBy("ip", a.ip ?? "", "contains")}
                      >
                        {a.ip}
                      </button>
                    ) : (
                      "—"
                    )}
                  </TableCell>,
                  userAgent: <TableCell key="userAgent">
                    {a.user_agent ? (
                      <Tooltip content={a.user_agent} relationship="label" positioning="above">
                        <button
                          type="button"
                          className={cellStyles.clickable}
                          title={ta("logs.clickToFilter" as TK)}
                          onClick={() => filterBy("user_agent", a.user_agent ?? "", "contains")}
                          style={{ color: tokens.colorNeutralForeground3 }}
                        >
                          {a.user_agent.length > 20 ? `${a.user_agent.slice(0, 20)}…` : a.user_agent}
                        </button>
                      </Tooltip>
                    ) : "—"}
                  </TableCell>,
                  sensitive: <TableCell key="sensitive">
                      {a.has_sensitive ? (
                        <Tooltip
                          content={ta("common.reveal" as TK)}
                          relationship="label"
                        >
                          <Button
                            size="small"
                            appearance="subtle"
                            icon={<EyeRegular />}
                            disabled={busy}
                            onClick={() => reveal(a)}
                            aria-label={ta("common.reveal" as TK)}
                          />
                        </Tooltip>
                      ) : (
                        "—"
                      )}
                    </TableCell>,
                };
                return (
                  <TableRow key={a.id} data-log-row={a.id} className={a.id === highlightId ? hl.row : undefined}>
                    {shownColumns.map((column) => cells[column.id])}
                  </TableRow>
                );
              })}
            </TableBody>
          </DataTable>}
          </div>
          <Pager
            total={data.total}
            offset={offset}
            limit={pageSize}
            onChange={setOffset}
            onLimitChange={setPageSizePref}
          />
        </>
      )}

      <Dialog
        open={revealed !== null}
        onOpenChange={(_, d) => !d.open && setRevealed(null)}
      >
        <DialogSurface style={overlaySurface(overlayMode)}>
          <DialogBody>
            <DialogTitle>{`${ta("logs.sensitiveTitle" as TK)} · ${revealed?.action}`}</DialogTitle>
            <DialogContent>
              <Text
                size={200}
                block
                style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
              >
                {ta("logs.sensitiveHint" as TK)}
              </Text>
              <Textarea
                readOnly
                value={
                  revealed ? JSON.stringify(revealed.sensitive, null, 2) : ""
                }
                rows={12}
                style={{ width: "100%", fontFamily: tokens.fontFamilyMonospace }}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setRevealed(null)}>
                {ta("common.close" as TK)}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

function DetailCell({ detail }: { detail: Record<string, unknown> }) {
  const str = JSON.stringify(detail);
  if (str.length <= 30) {
    return (
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
        {str}
      </Text>
    );
  }
  return (
    <Tooltip content={str} relationship="label" positioning="above" withArrow>
      <Text
        size={200}
        style={{
          color: tokens.colorNeutralForeground3,
          cursor: "default",
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {str}
      </Text>
    </Tooltip>
  );
}
