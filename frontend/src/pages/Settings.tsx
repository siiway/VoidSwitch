import {
  Button,
  Dropdown,
  Input,
  Option,
  SpinButton,
  Spinner,
  Switch,
  Text,
  Textarea,
  Tooltip,
  tokens,
  makeStyles,
} from "@fluentui/react-components";
import { BroomRegular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { ColorPickerInput, SettingsCard, SettingsPage } from "@siiway/ui-react";
import { DEFAULT_ACCENT } from "@siiway/ui-core";
import { useSiteConfig } from "../site/SiteConfigContext";
import type { LoginTokenStatus, LoginTokenWithSecret } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import type { Translations } from "../i18n/locales/en";
import {
  Field,
ErrorText,
  Loading,
  PageHeader,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";
import { useResetPreferences } from "../lib/prefs";
import { shortcutHint } from "../lib/useShortcuts";
import { routingEnumLabel } from "../lib/routingLabels";
import { clampChatLimit, type ChatLimitKey } from "../lib/chatPolicy";

type TK = keyof Translations;

const ROUTING_SETTING_OPTIONS: Record<string, string[]> = {
  upstream_select_mode: ["best", "balanced", "pinned_best", "pinned_balanced"],
  upstream_rank_algorithm: ["weighted", "tiered"],
  upstream_all_cooled_behavior: ["ignore_cooldown", "fail_fast"],
};

interface SettingsResponse {
  values: Record<string, unknown>;
}

// Ordered, grouped layout of the operational settings. Keys absent from every
// section fall into a trailing "Other" card so nothing is ever hidden by accident.
const useStyles = makeStyles({
  // A card's body, with the library's SettingsBody padding.
  body: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "16px 24px 20px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    "@media (max-width: 640px)": { padding: "16px" },
  },
  // The same, as a grid so two short fields share a row.
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    padding: "16px 24px 20px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    "@media (max-width: 640px)": { padding: "16px" },
    gap: "14px 24px",
    // A switch, a long text, a policy picker: the whole row.
    "& > [data-wide]": { gridColumn: "1 / -1" },
    "@media (max-width: 760px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
});

// Fields that read as a sentence (switches with their label beside them,
// URLs, multi-choice policies) get the row to themselves.
const WIDE_FIELDS = new Set([
  "static_proxy_url",
  "log_capture_policy",
  "accent_color",
  "docs_url",
]);

function isWideField(key: string | undefined): boolean {
  if (!key) return false;
  return WIDE_FIELDS.has(key);
}

const SECTIONS: { titleKey: string; keys: string[] }[] = [
  {
    titleKey: "settings.sectionProxy",
    keys: [
      "proxy_switching_enabled",
      "static_proxy_url",
      "max_proxy_failures",
      "proxy_probe_interval_seconds",
      "node_default_probe_url",
      "node_probe_interval_seconds",
      "node_rank_alpha",
      "node_rank_beta",
      "node_rank_gamma",
      "node_rank_ewma_half_life_seconds",
      "node_health_history_retention_days",
    ],
  },
  {
    titleKey: "settings.sectionKeys",
    keys: [
      "max_key_failures",
      "auto_disable_zero_balance",
      "balance_probe_enabled",
      "balance_probe_interval_seconds",
      "balance_rescan_enabled",
      "balance_rescan_interval_seconds",
      "balance_scan_rate_per_second",
    ],
  },
  {
    titleKey: "settings.sectionRateLimit",
    keys: ["rate_limit_recovery_seconds", "rate_limit_max_cooldown_seconds"],
  },
  {
    titleKey: "settings.sectionUpstreamRouting",
    keys: [
      "upstream_select_mode", "upstream_rank_algorithm", "upstream_rank_alpha",
      "upstream_rank_beta", "upstream_rank_gamma", "upstream_balance_tolerance",
      "upstream_pin_jitter", "upstream_ewma_half_life_seconds", "upstream_min_samples",
      "model_health_recent_request_count",
      "upstream_tier_healthy_threshold", "upstream_max_keys_per_attempt",
      "upstream_cooldown_status_codes", "upstream_cooldown_seconds",
      "upstream_cooldown_backoff_cap", "upstream_retry_after_headers",
      "upstream_all_cooled_behavior",
    ],
  },
  {
    titleKey: "settings.sectionTimeouts",
    keys: [
      "connect_timeout_seconds",
      "request_timeout_seconds",
      "response_timeout_seconds",
      "stream_idle_timeout_seconds",
      "max_provider_attempts",
      "network_max_attempts",
      "max_connections",
      "max_keepalive_connections",
    ],
  },
  {
    titleKey: "settings.sectionSession",
    keys: ["session_ttl_minutes"],
  },
  {
    titleKey: "settings.sectionPlatformApi",
    keys: [
      "platform_api_rate_limit_window_seconds",
      "platform_api_rate_limit_max_requests",
    ],
  },
  {
    titleKey: "settings.sectionLogs",
    keys: [
      "logs_page_size",
      "sse_max_connections_per_user",
      "log_cleanup_enabled",
      "log_cleanup_interval_seconds",
      "audit_log_retention_days",
      "request_log_retention_days",
      "debug_log_retention_days",
      "log_body_capture_max_bytes",
      "heatmap_retention_days",
    ],
  },
  {
    titleKey: "settings.sectionChat",
    keys: ["chat_max_conversations", "chat_max_bytes", "chat_auto_cleanup"],
  },
  {
    titleKey: "settings.sectionModelDisplay",
    keys: ["models_card_min_width", "models_card_max_width", "model_tps_display_max"],
  },
  {
    titleKey: "settings.sectionAppearance",
    keys: ["accent_color"],
  },
  {
    titleKey: "settings.sectionLogPolicy",
    // A single pseudo-key renders the two policy objects as dropdowns: one per
    // source and one per log level. The real keys are listed so they are not
    // collected into the "Other" card.
    keys: ["log_capture_policy", "log_access_policy", "log_internal_access"],
  },
  {
    titleKey: "settings.sectionOpencode",
    keys: [
      "opencode_default_model",
      "opencode_small_model",
    ],
  },
  {
    titleKey: "settings.sectionModels",
    keys: [
      "models_dev_sync_interval_minutes",
      "provider_catalog_sync_interval_seconds",
      "provider_catalog_sync_tick_seconds",
      "provider_catalog_sync_concurrency",
      "provider_catalog_sync_retries",
    ],
  },
  {
    titleKey: "settings.sectionPlatformInfo",
    keys: ["docs_url", "announcements_home_count", "chat_preset_questions"],
  },
];

// Proxy-pool settings that are meaningless when proxy switching is off (an
// external proxy handles egress, so there is no pool to tune, probe, or
// resurrect). Their background tasks are also short-circuited on the backend.
const PROXY_SWITCHING_ONLY = new Set([
  "max_proxy_failures",
  "proxy_probe_interval_seconds",
  "network_max_attempts",
  "node_default_probe_url",
  "node_probe_interval_seconds",
  "node_rank_alpha",
  "node_rank_beta",
  "node_rank_gamma",
  "node_rank_ewma_half_life_seconds",
  "node_health_history_retention_days",
]);

// The single static upstream proxy URL only applies when switching is OFF; with
// switching on the pool is used instead, so hide it.
const PROXY_SWITCHING_OFF_ONLY = new Set(["static_proxy_url"]);

// Fields that only make sense while their controlling toggle is on. When the
// toggle is explicitly disabled the dependent input is hidden (it would have no
// effect anyway). Keyed by the dependent field → the boolean key that gates it.
const DEPENDENT_ON: Record<string, string> = {
  balance_probe_interval_seconds: "balance_probe_enabled",
  balance_rescan_interval_seconds: "balance_rescan_enabled",
  log_cleanup_interval_seconds: "log_cleanup_enabled",
};

// Keys that were renamed / removed and should never appear in the UI. (The
// backend deletes the removed rows on boot; this keeps them hidden regardless.)
const HIDDEN_KEYS = new Set([
  "proxy_resurrector_enabled",
  "proxy_probe_url",
  "operation_rate_limit_window_seconds",
  "operation_rate_limit_max_requests",
  "call_rate_limit_window_seconds",
  "call_rate_limit_max_requests",
]);

export function Settings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const notify = useNotify();
  const confirm = useConfirm();
  const { isOwner } = useAuth();
  const { refresh } = useSiteConfig();
  const resetPreferences = useResetPreferences();
  const loaded = useAsync<SettingsResponse>(() =>
    api.get("/api/admin/settings"),
  );
  const loginToken = useAsync<LoginTokenStatus>(() =>
    api.get("/api/me/login-token"),
  );
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [rotatingLoginToken, setRotatingLoginToken] = useState(false);
  const [newLoginToken, setNewLoginToken] = useState<string | null>(null);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<string | null>(null);

  useEffect(() => {
    if (loaded.data) setValues(loaded.data.values);
  }, [loaded.data]);

  function set(key: string, value: unknown) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  // Default-on: treat an unset value (undefined, before settings load) as
  // enabled, matching the backend default. Only an explicit `false` turns it off.
  const proxySwitching = values.proxy_switching_enabled !== false;

  async function save() {
    setSaving(true);
    try {
      const saved = await api.put<{ values: Record<string, unknown> }>("/api/admin/settings", { values });
      setValues((current) => current === values ? saved.values : current);
      await refresh();
      notify(t("common.settingsSaved" as TK), undefined, "success");
    } catch (e) {
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSaving(false);
    }
  }

  async function cleanLogsNow() {
    const ok = await confirm({
      title: t("settings.cleanNowTitle" as TK),
      message: t("settings.cleanNowMsg" as TK),
      confirmLabel: t("settings.cleanNow" as TK),
      tone: "danger",
    });
    if (!ok) return;
    setCleaning(true);
    try {
      const r = await api.post<{
        deleted_request_logs: number;
        deleted_audit_logs: number;
        stripped_debug_logs: number;
      }>("/api/admin/settings/clean-logs");
      notify(
        t("settings.cleanedTitle" as TK),
        t("settings.cleanedDetail" as TK)
          .replace("{requests}", String(r.deleted_request_logs))
          .replace("{audits}", String(r.deleted_audit_logs))
          .replace("{debug}", String(r.stripped_debug_logs)),
        "success",
      );
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setCleaning(false);
    }
  }

  async function rotateLoginToken() {
    const ok = await confirm({
      title: t("settings.loginTokenRotateTitle" as TK),
      message: t("settings.loginTokenRotateMsg" as TK),
      confirmLabel: t("settings.loginTokenRotate" as TK),
    });
    if (!ok) return;
    setRotatingLoginToken(true);
    try {
      const r = await api.post<LoginTokenWithSecret>(
        "/api/me/login-token/rotate",
      );
      setNewLoginToken(r.token);
      loginToken.reload();
      notify(t("settings.loginTokenRotated" as TK), undefined, "success");
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setRotatingLoginToken(false);
    }
  }

  async function testStaticProxy() {
    const url = String(values.static_proxy_url ?? "").trim();
    if (!url) {
      notify(t("settings.testStaticProxyFail" as TK), "No URL provided", "error");
      return;
    }
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const r = await api.post<{ ok: boolean; status_code: number | null; latency_ms: number | null; error: string | null }>(
        "/api/admin/settings/test-static-proxy",
        { url },
      );
      if (r.ok) {
        setProxyTestResult(t("settings.testStaticProxyOk" as TK) + ` (${r.status_code}, ${r.latency_ms}ms)`);
        notify(t("settings.testStaticProxyOk" as TK), `${r.status_code}, ${r.latency_ms}ms`, "success");
      } else {
        setProxyTestResult(`${t("settings.testStaticProxyFail" as TK)}: ${r.error}`);
        notify(t("settings.testStaticProxyFail" as TK), r.error ?? "", "error");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setProxyTestResult(`${t("settings.testStaticProxyFail" as TK)}: ${msg}`);
      notify(t("settings.testStaticProxyFail" as TK), msg, "error");
    } finally {
      setTestingProxy(false);
    }
  }

  const labels = useMemo<Record<string, string>>(
    () => ({
      accent_color: t("settings.accentColor" as TK),
      docs_url: t("settings.docsUrl" as TK),
      max_proxy_failures: t("settings.maxProxyFailures" as TK),
      max_key_failures: t("settings.maxKeyFailures" as TK),
      proxy_probe_interval_seconds: t("settings.proxyProbeInterval" as TK),
      balance_probe_interval_seconds: t("settings.balanceProbeInterval" as TK),
      balance_rescan_interval_seconds: t(
        "settings.balanceRescanInterval" as TK,
      ),
      balance_scan_rate_per_second: t("settings.balanceScanRate" as TK),
      request_timeout_seconds: t("settings.requestTimeout" as TK),
      connect_timeout_seconds: t("settings.connectTimeout" as TK),
      response_timeout_seconds: t("settings.responseTimeout" as TK),
      session_ttl_minutes: t("settings.sessionTtlMinutes" as TK),
      max_provider_attempts: t("settings.maxProviderAttempts" as TK),
      network_max_attempts: t("settings.networkMaxAttempts" as TK),
      stream_idle_timeout_seconds: t("settings.streamIdleTimeout" as TK),
      rate_limit_recovery_seconds: t("settings.rateLimitRecovery" as TK),
      rate_limit_max_cooldown_seconds: t("settings.rateLimitMaxCooldown" as TK),
      auto_disable_zero_balance: t("settings.autoDisableZeroBalance" as TK),
      balance_probe_enabled: t("settings.balanceProbeEnabled" as TK),
      balance_rescan_enabled: t("settings.balanceRescanEnabled" as TK),
      opencode_default_model: t("settings.opencodeDefaultModel" as TK),
      opencode_small_model: t("settings.opencodeSmallModel" as TK),
      chat_preset_questions: t("settings.chatPresetQuestions" as TK),
      chat_max_conversations: t("settings.chatMaxConversations" as TK),
      chat_max_bytes: t("settings.chatMaxBytes" as TK),
      chat_auto_cleanup: t("settings.chatAutoCleanup" as TK),
      audit_log_retention_days: t("settings.auditLogRetentionDays" as TK),
      request_log_retention_days: t("settings.requestLogRetentionDays" as TK),
      debug_log_retention_days: t("settings.debugLogRetentionDays" as TK),
      log_body_capture_max_bytes: t("settings.logBodyCaptureMaxBytes" as TK),
      heatmap_retention_days: t("settings.heatmapRetentionDays" as TK),
      log_cleanup_enabled: t("settings.logCleanupEnabled" as TK),
      log_capture_policy: t("settings.logPolicyCapture" as TK),
      log_access_policy: t("settings.logPolicyAccess" as TK),
      log_internal_access: t("settings.logPolicyInternal" as TK),
      log_cleanup_interval_seconds: t("settings.logCleanupInterval" as TK),
      logs_page_size: t("settings.logsPageSize" as TK),
      provider_catalog_sync_interval_seconds: t("settings.catalogInterval" as TK),
      provider_catalog_sync_tick_seconds: t("settings.catalogTick" as TK),
      provider_catalog_sync_concurrency: t("settings.catalogConcurrency" as TK),
      provider_catalog_sync_retries: t("settings.catalogRetries" as TK),
      sse_max_connections_per_user: t("settings.sseMaxConnectionsPerUser" as TK),
      models_card_min_width: t("settings.modelsCardMinWidth" as TK),
      models_card_max_width: t("settings.modelsCardMaxWidth" as TK),
      model_tps_display_max: t("settings.modelTpsDisplayMax" as TK),
      platform_api_rate_limit_window_seconds: t("settings.platformApiRateWindow" as TK),
      platform_api_rate_limit_max_requests: t("settings.platformApiRateMax" as TK),
      model_health_recent_request_count: t("settings.modelHealthRecentRequestCount" as TK),
      upstream_select_mode: t("settings.upstreamSelectMode" as TK),
      upstream_rank_algorithm: t("settings.upstreamRankAlgorithm" as TK),
      upstream_rank_alpha: t("settings.upstreamRankAlpha" as TK),
      upstream_rank_beta: t("settings.upstreamRankBeta" as TK),
      upstream_rank_gamma: t("settings.upstreamRankGamma" as TK),
      upstream_balance_tolerance: t("settings.upstreamBalanceTolerance" as TK),
      upstream_pin_jitter: t("settings.upstreamPinJitter" as TK),
      upstream_ewma_half_life_seconds: t("settings.upstreamEwmaHalfLife" as TK),
      upstream_min_samples: t("settings.upstreamMinSamples" as TK),
      upstream_tier_healthy_threshold: t("settings.upstreamTierHealthyThreshold" as TK),
      upstream_max_keys_per_attempt: t("settings.upstreamMaxKeysPerAttempt" as TK),
      upstream_cooldown_status_codes: t("settings.upstreamCooldownStatusCodes" as TK),
      upstream_cooldown_seconds: t("settings.upstreamCooldownSeconds" as TK),
      upstream_cooldown_backoff_cap: t("settings.upstreamCooldownBackoffCap" as TK),
      upstream_retry_after_headers: t("settings.upstreamRetryAfterHeaders" as TK),
      upstream_all_cooled_behavior: t("settings.upstreamAllCooledBehavior" as TK),
      node_health_history_retention_days: t("settings.nodeHealthHistoryRetentionDays" as TK),
      proxy_switching_enabled: t("settings.proxySwitchingEnabled" as TK),
      static_proxy_url: t("settings.staticProxyUrl" as TK),
      max_connections: t("settings.maxConnections" as TK),
      max_keepalive_connections: t("settings.maxKeepaliveConnections" as TK),
      announcements_home_count: t("settings.announcementsHomeCount" as TK),
      node_default_probe_url: t("settings.nodeDefaultProbeUrl" as TK),
      node_probe_interval_seconds: t("settings.nodeProbeInterval" as TK),
      node_rank_alpha: t("settings.nodeRankAlpha" as TK),
      node_rank_beta: t("settings.nodeRankBeta" as TK),
      node_rank_gamma: t("settings.nodeRankGamma" as TK),
      node_rank_ewma_half_life_seconds: t(
        "settings.nodeRankEwmaHalfLife" as TK,
      ),
      models_dev_sync_interval_minutes: t(
        "settings.modelsDevSyncInterval" as TK,
      ),
    }),
    [t],
  );

  // Explanatory hints for the node-scheduling knobs: the weights are opaque
  // without the ranking formula they feed into, spelled out here.
  const hints = useMemo<Record<string, string>>(
    () => ({
      node_default_probe_url: t("settings.nodeDefaultProbeUrlHint" as TK),
      docs_url: t("settings.docsUrlHint" as TK),
      node_probe_interval_seconds: t("settings.nodeProbeIntervalHint" as TK),
      node_rank_alpha: t("settings.nodeRankAlphaHint" as TK),
      node_rank_beta: t("settings.nodeRankBetaHint" as TK),
      node_rank_gamma: t("settings.nodeRankGammaHint" as TK),
      node_rank_ewma_half_life_seconds: t(
        "settings.nodeRankEwmaHalfLifeHint" as TK,
      ),
      chat_max_bytes: t("settings.chatMaxBytesHint" as TK),
      response_timeout_seconds: t("settings.responseTimeoutHint" as TK),
      session_ttl_minutes: t("settings.sessionTtlMinutesHint" as TK),
      rate_limit_max_cooldown_seconds: t("settings.rateLimitMaxCooldownHint" as TK),
      max_key_failures: t("settings.maxKeyFailuresHint" as TK),
      balance_rescan_enabled: t("settings.balanceRescanEnabledHint" as TK),
      opencode_small_model: t("settings.opencodeSmallModelHint" as TK),
      audit_log_retention_days: t("settings.auditLogRetentionDaysHint" as TK),
      request_log_retention_days: t("settings.requestLogRetentionDaysHint" as TK),
      debug_log_retention_days: t("settings.debugLogRetentionDaysHint" as TK),
      log_body_capture_max_bytes: t("settings.logBodyCaptureMaxBytesHint" as TK),
      heatmap_retention_days: t("settings.heatmapRetentionDaysHint" as TK),
      logs_page_size: t("settings.logsPageSizeHint" as TK),
      sse_max_connections_per_user: t("settings.sseMaxConnectionsPerUserHint" as TK),
      platform_api_rate_limit_window_seconds: t("settings.platformApiRateWindowHint" as TK),
      platform_api_rate_limit_max_requests: t("settings.platformApiRateMaxHint" as TK),
      model_health_recent_request_count: t("settings.modelHealthRecentRequestCountHint" as TK),
      upstream_cooldown_status_codes: t("settings.upstreamCooldownStatusCodesHint" as TK),
      upstream_retry_after_headers: t("settings.upstreamRetryAfterHeadersHint" as TK),
      proxy_switching_enabled: t("settings.proxySwitchingEnabledHint" as TK),
      static_proxy_url: t("settings.staticProxyUrlHint" as TK),
      announcements_home_count: t("settings.announcementsHomeCountHint" as TK),
      models_dev_sync_interval_minutes: t("settings.modelsDevSyncIntervalHint" as TK),
      models_card_max_width: t("settings.modelsCardMaxWidthHint" as TK),
      model_tps_display_max: t("settings.modelTpsDisplayMaxHint" as TK),
      provider_catalog_sync_retries: t("settings.catalogRetriesHint" as TK),
      proxy_probe_interval_seconds: t("settings.proxyProbeIntervalHint" as TK),
      balance_probe_interval_seconds: t("settings.balanceProbeIntervalHint" as TK),
      balance_rescan_interval_seconds: t("settings.balanceRescanIntervalHint" as TK),
      balance_scan_rate_per_second: t("settings.balanceScanRateHint" as TK),
      request_timeout_seconds: t("settings.requestTimeoutHint" as TK),
      connect_timeout_seconds: t("settings.connectTimeoutHint" as TK),
      stream_idle_timeout_seconds: t("settings.streamIdleTimeoutHint" as TK),
      rate_limit_recovery_seconds: t("settings.rateLimitRecoveryHint" as TK),
      log_cleanup_interval_seconds: t("settings.logCleanupIntervalHint" as TK),
      provider_catalog_sync_interval_seconds: t("settings.catalogIntervalHint" as TK),
      provider_catalog_sync_tick_seconds: t("settings.catalogTickHint" as TK),
      upstream_ewma_half_life_seconds: t("settings.upstreamEwmaHalfLifeHint" as TK),
      upstream_cooldown_seconds: t("settings.upstreamCooldownSecondsHint" as TK),
      models_card_min_width: t("settings.modelsCardMinWidthHint" as TK),
      chat_preset_questions: t("settings.chatPresetQuestionsHint" as TK),
    }),
    [t],
  );

  function renderField(key: string) {
    if (!(key in values)) return null;
    if (key === "log_access_policy" || key === "log_internal_access") return null;
    if (key === "log_capture_policy") return renderLogPolicy();
    // Hide proxy-pool settings that don't apply when switching is off,
    // and the static-proxy URL that only applies when switching is off.
    if (!proxySwitching && PROXY_SWITCHING_ONLY.has(key)) return null;
    if (proxySwitching && PROXY_SWITCHING_OFF_ONLY.has(key)) return null;
    // Hide inputs whose controlling toggle is switched off.
    const gate = DEPENDENT_ON[key];
    if (gate && values[gate] === false) return null;
    const value = values[key];
    const label = labels[key] ?? key;

    if (key in ROUTING_SETTING_OPTIONS && typeof value === "string") {
      return (
        <Field key={key} label={label}>
          <Dropdown
            value={value}
            selectedOptions={[value]}
            disabled={!isOwner}
            onOptionSelect={(_, d) => d.optionValue && set(key, d.optionValue)}
          >
            {ROUTING_SETTING_OPTIONS[key].map((option) => (
              <Option key={option} value={option}>
                {routingEnumLabel(key, option, t)}
              </Option>
            ))}
          </Dropdown>
        </Field>
      );
    }

    if (key === "upstream_cooldown_status_codes" && Array.isArray(value)) {
      return (
        <Field key={key} label={label} hint={hints[key]}>
          <Textarea
            value={value.map((item) => String(item)).join(", ")}
            disabled={!isOwner}
            onChange={(_, d) =>
              set(
                key,
                d.value
                  .split(/[\s,]+/)
                  .map((item) => Number(item))
                  .filter((item) => Number.isInteger(item) && item >= 0),
              )
            }
          />
        </Field>
      );
    }
    if (key === "upstream_retry_after_headers" && Array.isArray(value)) {
      return (
        <Field key={key} label={label} hint={hints[key]}>
          <Textarea
            value={value.map((item) => String(item)).join("\n")}
            disabled={!isOwner}
            onChange={(_, d) =>
              set(
                key,
                d.value
                  .split(/[\n,]+/)
                  .map((item) => item.trim().toLowerCase())
                  .filter(Boolean),
              )
            }
          />
        </Field>
      );
    }
    if (key === "chat_preset_questions" && Array.isArray(value)) {
      return (
        <Field
          key={key}
          label={label}
          hint={hints.chat_preset_questions ?? t("settings.chatPresetQuestionsHint" as TK)}
        >
          <Textarea
            value={value.map((s) => String(s)).join("\n")}
            disabled={!isOwner}
            onChange={(_, d) =>
              set(
                key,
                d.value
                  .split("\n")
                  .map((s) => s.trim())
                  .filter(Boolean),
              )
            }
          />
        </Field>
      );
    }
    if (typeof value === "boolean") {
      if (key === "chat_auto_cleanup") {
        return (
          <div key={key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <Switch
              label={label}
              checked={value}
              disabled={!isOwner}
              onChange={(_, d) => set(key, d.checked)}
            />
            <Text
              size={100}
              style={{
                display: value ? "block" : "none",
                color: tokens.colorNeutralForeground3,
              }}
            >
              {t("settings.chatAutoCleanupWarning" as TK)}
            </Text>
          </div>
        );
      }
      // The auto-cleanup toggle gets an inline "clean now" action (owner-only).
      if (key === "log_cleanup_enabled") {
        return (
          <div
            key={key}
            style={{ display: "flex", alignItems: "center", gap: 12 }}
          >
            <Switch
              label={label}
              checked={value}
              disabled={!isOwner}
              onChange={(_, d) => set(key, d.checked)}
            />
            {isOwner ? (
              <Button
                size="small"
                icon={<BroomRegular />}
                disabled={cleaning}
                onClick={cleanLogsNow}
              >
                {cleaning ? t("settings.cleaning" as TK) : t("settings.cleanNow" as TK)}
              </Button>
            ) : null}
          </div>
        );
      }
      return (
        <div key={key} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <Switch
            label={label}
            checked={value}
            disabled={!isOwner}
            onChange={(_, d) => set(key, d.checked)}
          />
          {hints[key] ? (
            <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
              {hints[key]}
            </Text>
          ) : null}
        </div>
      );
    }
    if (typeof value === "number") {
      const chatLimit = key === "chat_max_conversations" || key === "chat_max_bytes";
      const limitKey = key as ChatLimitKey;
      return (
        <Field key={key} label={label} hint={hints[key]}>
          <SpinButton
            value={value}
            min={chatLimit ? 1 : 0}
            disabled={!isOwner}
            onChange={(_, d) => {
              const next =
                d.value ?? (d.displayValue ? Number(d.displayValue) : value);
              if (Number.isFinite(next)) {
                set(key, chatLimit ? clampChatLimit(limitKey, next) : next);
              }
            }}
          />
        </Field>
      );
    }
    if (typeof value === "string") {
      if (key === "accent_color") {
        return (
          <Field key={key} label={label} validationMessage={t("settings.accentColorHint" as TK)}>
            {isOwner ? (
              <ColorPickerInput
                value={value || null}
                nullable
                fallbackColor={DEFAULT_ACCENT}
                onChange={(next) => set(key, next ?? "")}
              />
            ) : (
              // Read-only for admins: a swatch and the colour's name.
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  aria-hidden
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: tokens.borderRadiusSmall,
                    border: `1px solid ${tokens.colorNeutralStroke1}`,
                    background: value || DEFAULT_ACCENT,
                  }}
                />
                <code>{value || `${DEFAULT_ACCENT} (${t("common.default" as TK)})`}</code>
              </div>
            )}
          </Field>
        );
      }
      if (key === "static_proxy_url") {
        return (
          <Field key={key} label={label}>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Input
                value={value}
                disabled={!isOwner}
                style={{ flex: 1 }}
                onChange={(_, d) => set(key, d.value)}
              />
              <Button
                size="small"
                disabled={!isOwner || testingProxy || !value}
                icon={testingProxy ? <Spinner size="extra-tiny" /> : undefined}
                onClick={testStaticProxy}
              >
                {testingProxy ? t("settings.testingStaticProxy" as TK) : t("settings.testStaticProxy" as TK)}
              </Button>
            </div>
            {proxyTestResult ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginTop: 4, display: "block" }}>
                {proxyTestResult}
              </Text>
            ) : null}
          </Field>
        );
      }
      return (
        <Field key={key} label={label} hint={hints[key]}>
          <Input
            value={value}
            disabled={!isOwner}
            onChange={(_, d) => set(key, d.value)}
          />
        </Field>
      );
    }
    return null;
  }

  // The log policies render as one block of dropdowns: sources → level, levels →
  // the least privileged viewer allowed to read them, then the two tiers that
  // govern operator-side rows (OAuth calls, provider catalog fetches).
  function renderLogPolicy() {
    const capture = (values.log_capture_policy ?? {}) as Record<string, unknown>;
    const access = (values.log_access_policy ?? {}) as Record<string, unknown>;
    const internal = (values.log_internal_access ?? {}) as Record<string, unknown>;
    const sources: { key: string; labelKey: string }[] = [
      { key: "success", labelKey: "settings.logSourceSuccess" },
      { key: "debug", labelKey: "settings.logSourceDebug" },
      { key: "error", labelKey: "settings.logSourceError" },
    ];
    const levels = [
      { value: "1", labelKey: "settings.logLevelNone" },
      { value: "2", labelKey: "settings.logLevelHeaders" },
      { value: "3", labelKey: "settings.logLevelBodies" },
      { value: "4", labelKey: "settings.logLevelError" },
    ];
    const tiers = [
      { value: "A", labelKey: "settings.logAccessUser" },
      { value: "B", labelKey: "settings.logAccessRoleGroup" },
      { value: "C", labelKey: "settings.logAccessAdmin" },
      { value: "D", labelKey: "settings.logAccessOwner" },
    ];

    return (
      <div key="log_capture_policy" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Text weight="semibold" size={300}>
          {t("settings.logPolicyCapture" as TK)}
        </Text>
        {sources.map((source) => {
          const current = String(capture[source.key] ?? "1");
          return (
            <Field key={source.key} label={t(source.labelKey as TK)}>
              <Dropdown
                value={levels.find((l) => l.value === current)?.labelKey
                  ? t(levels.find((l) => l.value === current)!.labelKey as TK)
                  : current}
                selectedOptions={[current]}
                disabled={!isOwner}
                onOptionSelect={(_, d) =>
                  d.optionValue &&
                  set("log_capture_policy", { ...capture, [source.key]: Number(d.optionValue) })
                }
              >
                {levels.map((level) => (
                  <Option key={level.value} value={level.value}>
                    {t(level.labelKey as TK)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          );
        })}

        <Text weight="semibold" size={300} style={{ marginTop: 4 }}>
          {t("settings.logPolicyAccess" as TK)}
        </Text>
        {levels.map((level) => {
          const current = String(access[level.value] ?? "A");
          return (
            <Field key={level.value} label={t(level.labelKey as TK)}>
              <Dropdown
                value={t(
                  (tiers.find((x) => x.value === current)?.labelKey ??
                    "settings.logAccessUser") as TK,
                )}
                selectedOptions={[current]}
                disabled={!isOwner}
                onOptionSelect={(_, d) =>
                  d.optionValue &&
                  set("log_access_policy", { ...access, [level.value]: d.optionValue })
                }
              >
                {tiers.map((tier) => (
                  <Option key={tier.value} value={tier.value}>
                    {t(tier.labelKey as TK)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          );
        })}

        <Text weight="semibold" size={300} style={{ marginTop: 4 }}>
          {t("settings.logPolicyInternal" as TK)}
        </Text>
        {[
          { key: "read", labelKey: "settings.logInternalRead", fallback: "C" },
          { key: "debug", labelKey: "settings.logInternalDebug", fallback: "D" },
        ].map((field) => {
          const current = String(internal[field.key] ?? field.fallback);
          return (
            <Field key={`internal-${field.key}`} label={t(field.labelKey as TK)}>
              <Dropdown
                value={t(
                  (tiers.find((x) => x.value === current)?.labelKey ??
                    (field.fallback === "D"
                      ? "settings.logAccessOwner"
                      : "settings.logAccessAdmin")) as TK,
                )}
                selectedOptions={[current]}
                disabled={!isOwner}
                onOptionSelect={(_, d) =>
                  d.optionValue &&
                  set("log_internal_access", { ...internal, [field.key]: d.optionValue })
                }
              >
                {tiers.map((tier) => (
                  <Option key={tier.value} value={tier.value}>
                    {t(tier.labelKey as TK)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          );
        })}
      </div>
    );
  }

  if (loaded.loading) return <Loading />;
  if (loaded.error) return <ErrorText error={loaded.error} />;

  const known = new Set([...SECTIONS.flatMap((s) => s.keys), ...HIDDEN_KEYS]);
  const otherKeys = Object.keys(values).filter((k) => !known.has(k));
  const sections = [
    ...SECTIONS,
    ...(otherKeys.length
      ? [{ titleKey: "settings.sectionOther", keys: otherKeys }]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title={t("settings.title" as TK)}
        subtitle={t("settings.subtitle" as TK)}
        onRefresh={loaded.reload}
        action={
          isOwner ? (
            <Tooltip
              content={shortcutHint(t("common.saveChanges" as TK), t("common.shortcutSave" as TK))}
              relationship="label"
            >
              <Button
                appearance="primary"
                disabled={saving}
                onClick={save}
                data-shortcut="save"
              >
                {t("common.saveChanges" as TK)}
              </Button>
            </Tooltip>
          ) : undefined
        }
      />
      {!isOwner ? (
        <Text
          size={200}
          block
          style={{ color: tokens.colorNeutralForeground3, marginBottom: 12 }}
        >
          {t("settings.readOnlyNote" as TK)}
        </Text>
      ) : null}

      <div className="vs-settings-host">
      <SettingsPage>
        <SettingsCard title={t("settings.sectionPersonal" as TK)}>
          <div className={styles.body}>
          {loginToken.loading ? (
            <Loading />
          ) : loginToken.error ? (
            <ErrorText error={loginToken.error} />
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <Text block>{t("settings.loginToken" as TK)}</Text>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {loginToken.data?.enabled
                      ? t("settings.loginTokenEnabled" as TK).replace(
                          "{prefix}",
                          loginToken.data.prefix ?? "",
                        )
                      : t("settings.loginTokenDisabled" as TK)}
                  </Text>
                </div>
                <Button disabled={rotatingLoginToken} onClick={rotateLoginToken}>
                  {t("settings.loginTokenRotate" as TK)}
                </Button>
              </div>
              {newLoginToken ? (
                <Field label={t("settings.loginTokenNew" as TK)}>
                  <Input readOnly value={newLoginToken} />
                </Field>
              ) : null}
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {t("settings.loginTokenHint" as TK)}
              </Text>
            </>
          )}
          {/* A view preference, so it stays beside the other personal setting
              even though the switches themselves sit on the pages they change. */}
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <Button
              onClick={() => {
                resetPreferences();
                notify(t("settings.resetPreferencesDone" as TK), undefined, "success");
              }}
            >
              {t("settings.resetPreferences" as TK)}
            </Button>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {t("settings.resetPreferencesHint" as TK)}
            </Text>
          </div>
          </div>
        </SettingsCard>
        {sections.map((section) => {
          const fields = section.keys
            .map((k) => renderField(k))
            .filter((node): node is ReactElement => node !== null);
          if (fields.length === 0) return null;
          return (
            <SettingsCard key={section.titleKey} title={t(section.titleKey as TK)}>
              {/* Two columns: a number or a short text beside another, a
                  switch, a long text or a policy picker across the row. */}
              <div className={styles.fields}>
                {fields.map((node, i) => (
                  <div key={node.key ?? i} data-wide={isWideField(section.keys[i]) || undefined}>
                    {node}
                  </div>
                ))}
              </div>
            </SettingsCard>
          );
        })}
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
          {t("common.settingsAppliedNote" as TK)}
        </Text>
      </SettingsPage>
      </div>
    </div>
  );
}

export { Settings as SettingsPage };
