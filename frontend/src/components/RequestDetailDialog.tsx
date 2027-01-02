// A request-log detail dialog, decoupled from the Logs page. Any page can open
// it via `?request=<id>` (info) or `?debug_request=<id>` (debug detail) so the
// operator never has to switch pages to inspect a request — the sync-failure
// toast's "open request" action, the Ctrl+K request search, and the Logs page
// all funnel here.
//
// Renders the same detail as the Logs page used to inline: the summary grid,
// the error, the attempt trail (with headers/bodies for owners), and the
// copy/download/close actions. Both a centred popup and a resizable right-hand
// drawer are supported through PreferenceOverlay.

import {
  Badge,
  Button,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogTitle,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ChatRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  CopyRegular,
} from "@fluentui/react-icons";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import i18n from "../i18n";
import { formatGrouped } from "../lib/formatNumber";
import { api, getToken, API_BASE, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { isRequestLog, type RequestLog, type RequestLogAttempt, type RequestLogDetail } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { CopyButton, CopyableCode, CopyField, CopyIdTrigger, ErrorText, Loading, PreferenceDialog, PreferenceSurface, formatDate, formatDateMs, useNotify } from "./ui";

type TK = keyof Translations;

const useStyles = makeStyles({
  detailGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: "4px 16px",
    fontSize: tokens.fontSizeBase200,
    minWidth: 0,
  },
});

export function parseLogTs(value?: string | null): number {
  if (!value) return NaN;
  const trimmed = value.trim();
  const hasTz = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const d = new Date(hasTz ? trimmed : `${trimmed}Z`);
  return d.getTime();
}

// Request duration: fixed once finished. While a request is still in progress
// it only counts up live when the live SSE stream is connected (`liveEnabled`)
// — without it the number would just be a client-side estimate of a stale row,
// so we show "—" instead.
export function requestDurationMs(
  r: RequestLog,
  now: number,
  liveEnabled = false,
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
export function tokensPerSecondOf(
  r: RequestLog,
  now: number,
  liveEnabled = false,
): string {
  if (!r.stream) return "—";
  const ms = requestDurationMs(r, now, liveEnabled);
  if (ms == null || ms <= 0 || !r.completion_tokens) return "—";
  return (r.completion_tokens / (ms / 1000)).toFixed(2);
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}m ${rest}s`;
}

function redactProxyUrl(raw: string): string {
  return raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\s"'@]*@/i, "$1");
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
  showBodies?: boolean;
}) {
  const { t } = useTranslation();
  const styles = useStyles();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setOpen((prev) => ({ ...prev, [key]: !prev[key] }));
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
      <Text size={200} weight="semibold" block style={{ color: tokens.colorNeutralForeground3, marginBottom: 4 }}>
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
                <div role="button" tabIndex={0} onClick={() => toggle(key)} onKeyDown={onKey(key)} style={headerStyle}>
                  {chevron}
                  <Badge appearance="tint" color="informative">#{a.attempt ?? i + 1}</Badge>
                  <Badge appearance="filled" color="warning">{t("logs.skipped" as TK)}</Badge>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {a.provider ?? "—"}
                    {a.upstream_model ? ` · ${a.upstream_model}` : ""}
                    {a.pool ? ` · pool ${a.pool}` : ""}
                  </Text>
                </div>
                <div style={detailStyle}>
                  {route ? <Text size={200} block style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace }}>{route}</Text> : null}
                  {a.error ? (
                    <Text size={200} block style={{ color: tokens.colorPaletteYellowForeground1, fontFamily: tokens.fontFamilyMonospace, marginTop: 4 }}>
                      {a.error}
                    </Text>
                  ) : null}
                </div>
              </div>
            );
          }
          const ok = !a.network_error && a.status_code != null && a.status_code >= 200 && a.status_code < 300;
          const statusLabel = a.network_error ? t("logs.networkError" as TK) : (a.status_code ?? "ERR");
          const policyDetails = [
            a.original_classification && a.final_classification
              ? `${a.original_classification} → ${a.final_classification}`
              : a.final_classification,
            a.policy_action,
            a.provenance,
            a.matched_rule_name ? `${t("logs.matchedRule" as TK)}: ${a.matched_rule_name}` : null,
          ].filter(Boolean).join(" · ");
          return (
            <div key={key} style={cardStyle}>
              <div role="button" tabIndex={0} onClick={() => toggle(key)} onKeyDown={onKey(key)} style={headerStyle}>
                {chevron}
                <Badge appearance="tint" color="informative">#{a.attempt ?? i + 1}</Badge>
                <Badge appearance="filled" color={ok ? "success" : "danger"}>{statusLabel}</Badge>
                {a.error_class ? <Badge appearance="outline">{a.error_class}</Badge> : null}
                {a.cancel_source ? (
                  <Badge appearance="tint" color={a.cancel_source === "client" ? "informative" : "warning"}>
                    {a.cancel_source === "client" ? t("logs.cancelClient" as TK) : t("logs.cancelServer" as TK)}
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
                  {a.connect_ms != null ? <DetailRow label={t("logs.connectTime" as TK)} value={`${Math.round(a.connect_ms)}ms`} /> : null}
                  {a.duration_ms != null ? <DetailRow label={t("logs.latency" as TK)} value={`${Math.round(a.duration_ms)}ms`} /> : null}
                  {a.total_tokens ? (
                    <DetailRow label={t("logs.tokens" as TK)} value={`${formatGrouped(a.prompt_tokens ?? 0, i18n.language || "en")}+${formatGrouped(a.completion_tokens ?? 0, i18n.language || "en")}=${formatGrouped(a.total_tokens, i18n.language || "en")}`} />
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
                        <Text key={`${networkAttempt.attempt}-${networkIndex}`} size={200} block style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, wordBreak: "break-all" }}>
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
                <Text size={200} block style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, wordBreak: "break-all", marginBottom: 4 }}>
                  {`${a.method ?? "POST"} ${a.url ?? "—"}`}
                </Text>
                {a.error ? (
                  <Text size={200} block style={{ color: tokens.colorPaletteRedForeground1, fontFamily: tokens.fontFamilyMonospace, whiteSpace: "pre-wrap", wordBreak: "break-all", marginBottom: 4 }}>
                    {a.error}
                  </Text>
                ) : null}
                <CodeBlock label={t("logs.reqHeaders" as TK)} value={a.req_headers} />
                {showBodies ? <CodeBlock label={t("logs.reqBody" as TK)} value={a.req_body} /> : null}
                <CodeBlock label={t("logs.respHeaders" as TK)} value={a.resp_headers} />
                {showBodies ? <CodeBlock label={t("logs.respBody" as TK)} value={a.resp_body} /> : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const REQ_STATUS_LABEL: Record<string, string> = {
  pending: "logs.reqStatusPending",
  completed: "logs.reqStatusCompleted",
  cancelled: "logs.reqStatusCancelled",
  error: "logs.reqStatusError",
  terminated: "logs.reqStatusTerminated",
};

export function RequestDetailDialog({
  requestId,
  debug = false,
  onClose,
}: {
  requestId: number | null;
  debug?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const styles = useStyles();
  const { user, isOwner, isStaff: isStaffView, isRoleGroupAdmin: isRoleGroupAdminView } = useAuth();
  const navigate = useNavigate();
  const notify = useNotify();

  const [detailLog, setDetailLog] = useState<RequestLogDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detailExport, setDetailExport] = useState<{ id: number; text: string } | null>(null);
  const [detailExportFailed, setDetailExportFailed] = useState(false);
  const [detailExportRetry, setDetailExportRetry] = useState(0);
  const reqRef = useRef<number | null>(null);

  const loadDetail = useCallback(
    async (id: number) => {
      reqRef.current = id;
      setLoading(true);
      setErrorMessage(null);
      setDetailLog(null);
      if (debug && !isStaffView) {
        const denied = t("login.accessDeniedTitle" as TK);
        setErrorMessage(denied);
        notify(denied, `#${id}`, "warning");
        setLoading(false);
        return;
      }
      try {
        const d = await api.get<unknown>(`/api/admin/logs/requests/${id}`);
        if (reqRef.current !== id) return;
        if (!isRequestLog(d)) throw new Error("unexpected log-detail shape");
        setDetailLog(d as RequestLogDetail);
      } catch (e) {
        if (reqRef.current !== id) return;
        const message = e instanceof Error ? e.message : String(e);
        const missing = e instanceof ApiError && e.status === 404;
        setErrorMessage(missing ? t("logs.requestNotFound" as TK) : message);
        notify(
          t("logs.requestNotFound" as TK),
          message,
          "warning",
        );
      } finally {
        if (reqRef.current === id) setLoading(false);
      }
    },
    [debug, isStaffView, notify, t],
  );

  useEffect(() => {
    setDetailExport(null);
    setDetailExportFailed(false);
    setErrorMessage(null);
    if (requestId != null) void loadDetail(requestId);
    return () => {
      reqRef.current = null;
    };
  }, [requestId, loadDetail]);

  // Copy/export JSON for staff.
  useEffect(() => {
    if (detailLog == null || detailLog.id !== requestId || !(isStaffView || isRoleGroupAdminView)) return;
    const controller = new AbortController();
    const id = detailLog.id;
    const token = getToken();
    void fetch(`${API_BASE}/api/admin/logs/requests/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload: unknown = await response.json();
        if (!controller.signal.aborted) setDetailExport({ id, text: JSON.stringify(payload, null, 2) });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setDetailExportFailed(true);
          notify(t("logs.copyFailed" as TK), error instanceof Error ? error.message : String(error), "error");
        }
      });
    return () => controller.abort();
  }, [requestId, detailLog?.id, isStaffView, isRoleGroupAdminView, detailExportRetry, notify, t]);

  async function downloadDetail() {
    if (!detailLog) return;
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/logs/requests/${detailLog.id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    });
    if (!response.ok) {
      notify(t("logs.downloadFailed" as TK), `HTTP ${response.status}`, "error");
      return;
    }
    const payload = await response.json();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `voidswitch-request-${detailLog.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const open = requestId != null;

  const body = (
    <>
      <DialogTitle>
        <CopyIdTrigger id={`#${detailLog?.id ?? requestId ?? ""}`} label={t("common.copy" as TK)}>
          {t("logs.requestDetailTitle" as TK).replace("{id}", String(detailLog?.id ?? requestId ?? ""))}
        </CopyIdTrigger>
        {debug ? <Badge color="warning" appearance="tint" style={{ marginLeft: 8 }}>debug</Badge> : null}
      </DialogTitle>
      <DialogContent style={{ overflowY: "auto", flex: "1 1 auto", minHeight: 0 }}>
        {loading ? (
          <Loading />
        ) : errorMessage ? (
          <ErrorText error={errorMessage} />
        ) : detailLog ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: tokens.fontFamilyBase }}>
            <div className={styles.detailGrid}>
              <DetailRow label={t("logs.time" as TK)} value={formatDate(detailLog.ts)} />
              <DetailRow label={t("logs.startedAt" as TK)} value={detailLog.started_at ? formatDateMs(detailLog.started_at) : "—"} />
              {detailLog.finished_at ? <DetailRow label={t("logs.finishedAt" as TK)} value={formatDateMs(detailLog.finished_at)} /> : null}
              {detailLog.first_token_ms != null ? <DetailRow label={t("logs.colTtft" as TK)} value={`${Math.round(detailLog.first_token_ms)}ms`} /> : null}
              <DetailRow label={t("logs.colDuration" as TK)} value={formatDuration(requestDurationMs(detailLog, Date.now()))} />
              {detailLog.latency_ms != null ? <DetailRow label={t("logs.connectTime" as TK)} value={`${Math.round(detailLog.latency_ms)}ms`} /> : null}
              <DetailRow label={t("logs.colReqStatus" as TK)} value={detailLog.req_status ? t(REQ_STATUS_LABEL[detailLog.req_status] as TK) : "—"} />
              <DetailRow label={t("logs.colClientIp" as TK)} value={detailLog.client_ip ?? "—"} />
              <DetailRow
                label={t("logs.user" as TK)}
                value={
                  detailLog.user_nickname
                    ? `${detailLog.user_name ?? detailLog.user_sub ?? "—"} (${detailLog.user_nickname})`
                    : detailLog.user_name ?? detailLog.user_sub ?? "—"
                }
              />
              <DetailRow label={t("logs.token" as TK)} value={detailLog.token_name ?? (detailLog.token_id != null ? `#${detailLog.token_id}` : "—")} />
              <DetailRow label={t("logs.model" as TK)} value={detailLog.model ?? "—"} />
              <DetailRow label={t("logs.route" as TK)} value={`${detailLog.inbound_style ?? "?"}→${detailLog.upstream_style ?? "?"}`} />
              <DetailRow label={t("logs.stream" as TK)} value={detailLog.stream ? "yes" : "no"} />
              <DetailRow label={t("logs.tries" as TK)} value={String(detailLog.attempts)} />
              <DetailRow label={t("logs.userAgent" as TK)} value={detailLog.user_agent ?? "—"} />
              <DetailRow label={t("logs.opencodePlugin" as TK)} value={detailLog.opencode_plugin ?? "—"} />
              {detailLog.conversation_id != null ? (
                <DetailRow
                  label={t("chatLink.open" as TK)}
                  value={
                    chatLinkFor(detailLog, isOwner, user?.id)
                      ? chatLinkFor(detailLog, isOwner, user?.id) ?? "—"
                      : t("chatLink.unavailable" as TK)
                  }
                />
              ) : null}
            </div>
            {detailLog.conversation_id != null && chatLinkFor(detailLog, isOwner, user?.id) ? (
              <Button appearance="secondary" icon={<ChatRegular />} onClick={() => navigate(chatLinkFor(detailLog, isOwner, user?.id) ?? "")}>
                {t("chatLink.open" as TK)}
              </Button>
            ) : null}
            {detailLog.proxy_url ? (
              <div className={styles.detailGrid}>
                <DetailRow label={t("logs.proxy" as TK)} value={redactProxyUrl(detailLog.proxy_url)} />
              </div>
            ) : null}
            {detailLog.error && (
              <div>
                <Text size={200} weight="semibold" block style={{ color: tokens.colorPaletteRedForeground1, marginBottom: 2 }}>
                  {t("logs.error" as TK)}
                </Text>
                <Text size={200} block style={{ color: tokens.colorPaletteRedForeground1, fontFamily: tokens.fontFamilyMonospace, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                  {detailLog.error}
                </Text>
              </div>
            )}
            {(() => {
              const attempts = debug ? (detailLog.debug_attempts ?? detailLog.attempts_summary) : detailLog.attempts_summary;
              if (!attempts || attempts.length === 0) {
                return debug ? (
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("logs.attemptsEmpty" as TK)}
                  </Text>
                ) : null;
              }
              return (
                <div style={debug ? { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: 8 } : undefined}>
                  {debug ? <Text size={200} weight="semibold" block style={{ marginBottom: 8 }}>{t("logs.debugData" as TK)}</Text> : null}
                  <AttemptTrail attempts={attempts} showBodies={debug && isOwner} />
                </div>
              );
            })()}
          </div>
        ) : null}
      </DialogContent>
      <DialogActions>
        {(isStaffView || isRoleGroupAdminView) && detailLog ? (
          <>
            <Tooltip content={t("logs.copyJsonHint" as TK)} relationship="description">
              <CopyButton
                key={detailLog.id}
                appearance="subtle"
                icon={<CopyRegular />}
                text={detailExport?.id === detailLog.id ? detailExport.text : ""}
                disabled={detailExport?.id !== detailLog.id || detailLog.id !== requestId}
              >
                {t("logs.copyJson" as TK)}
              </CopyButton>
            </Tooltip>
            <Button
              appearance="subtle"
              style={{ display: detailExportFailed ? "inline-flex" : "none" }}
              onClick={() => setDetailExportRetry((value) => value + 1)}
            >
              {t("login.tryAgain" as TK)}
            </Button>
            <Button appearance="subtle" icon={<ArrowDownloadRegular />} onClick={() => void downloadDetail()}>
              {t("logs.downloadJson" as TK)}
            </Button>
          </>
        ) : null}
        <Button appearance="primary" onClick={onClose}>
          {t("common.close" as TK)}
        </Button>
      </DialogActions>
    </>
  );

  return (
    <PreferenceDialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <PreferenceSurface style={{ maxWidth: 820, width: "100%" }}>
        <DialogBody>{body}</DialogBody>
      </PreferenceSurface>
    </PreferenceDialog>
  );
}
