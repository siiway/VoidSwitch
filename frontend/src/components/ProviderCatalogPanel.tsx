// The provider model panel: a provider's discovered catalog, its hand-entered
// extra models, the change history, and its sync settings — plus the
// passthrough whitelist that used to live in the provider edit form.
//
// Opens from the Providers table (the model-management button and the sync
// status cell). Every request goes to `/api/admin/providers/:id/catalog*` (the
// Phase 3 + 4 backend contract); nothing is registered, routed or opened here —
// discovery is metadata only.

import {
  Badge,
  Button,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  SpinButton,
  Switch,
  Tab,
  TabList,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowClockwiseRegular,
  CheckmarkCircleRegular,
  DeleteRegular,
  EditRegular,
  HistoryRegular,
  SettingsRegular,
  StackRegular,
} from "@fluentui/react-icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Field,
EmptyState, FormOverlay,
} from "./ui";
import { api } from "../api/client";
import type { Provider } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import type { OverlayMode } from "../lib/prefs";
import {
  CATALOG_STATE_COLORS,
  parsePassthroughEntry,
  providerCatalogApi,
  type CatalogModel,
  type CatalogPayload,
  type CatalogSettings,
  type ExtraModelInput,
  type PassthroughEntry,
} from "./providerCatalog";
import { DataTable, ErrorText, Loading, SearchSelect, useAsync, useConfirm, useNotify, useNotifyToast } from "./ui";
import { ApiError } from "../api/client";
import { useNavigate } from "react-router-dom";

// The settings form is seeded once per provider; a later refetch of the parent
// payload must not clobber the operator's in-progress edit with server values.
function CatalogSettingsForm({
  data,
  syncing,
  savingSettings,
  onSaveSettings,
  onSync,
}: {
  data: CatalogPayload;
  syncing: boolean;
  savingSettings: boolean;
  onSaveSettings: (body: Partial<CatalogSettings>) => void;
  onSync: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const s = data.settings;
  const [enabled, setEnabled] = useState(s.enabled);
  const [interval, setIntervalSeconds] = useState(s.interval_seconds);
  const [syncUrl, setSyncUrl] = useState(s.sync_url);
  const [method, setMethod] = useState(s.sync_method || "GET");
  const [keyId, setKeyId] = useState<number | null>(s.sync_key_id);
  const [autoPassthrough, setAutoPassthrough] = useState(!!s.auto_passthrough);
  const [preview, setPreview] = useState<{ url: string; warning: string | null; anonymous: boolean } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const keys = useAsync<{ id: number; index: number; note: string; pool: string; status: string }[]>(
    () => api.get(`/api/admin/providers/${data.provider_id}/fetch-models/keys`),
    [data.provider_id],
  );

  const previewSequence = useRef(0);
  useEffect(() => {
    const timer = window.setTimeout(() => void doPreview(), 250);
    return () => { window.clearTimeout(timer); previewSequence.current++; };
  }, [syncUrl, method, keyId, data.provider_id]);

  async function doPreview() {
    const sequence = ++previewSequence.current;
    setPreviewing(true);
    try {
      const r = await providerCatalogApi.preview(data.provider_id, { url: syncUrl, method, key_id: keyId });
      if (sequence === previewSequence.current) setPreview({ url: r.resolved_url, warning: r.warning, anonymous: r.anonymous });
    } catch {
      if (sequence === previewSequence.current) setPreview(null);
    } finally {
      if (sequence === previewSequence.current) setPreviewing(false);
    }
  }

  const keyOptions = [
    { value: "__anon__", label: t("providerCatalog.anonymous" as TK) },
    ...(keys.data ?? []).map((k) => ({
      value: String(k.id),
      label: `#${k.index}${k.pool ? ` · ${k.pool}` : ""}${k.note ? ` · ${k.note}` : ""}`,
    })),
  ];

  const stateColor = CATALOG_STATE_COLORS[data.status.state] ?? "subtle";

  return (
    <div className={styles.section}>
      <div className={styles.pinRow}>
        <Badge appearance="filled" color={stateColor}>
          {t(`providerCatalog.state.${data.status.state}` as TK)}
        </Badge>
        <Text className={styles.muted}>
          {t("providerCatalog.lastSuccess" as TK)}: {fmtTime(data.status.last_success_at)}
        </Text>
        <Text className={styles.muted}>
          {t("providerCatalog.lastAttempt" as TK)}: {fmtTime(data.status.last_attempt_at)}
        </Text>
        <Text className={styles.muted}>
          {t("providerCatalog.modelCount" as TK)}: {data.counts.total}
        </Text>
      </div>
      {data.status.last_error ? (
        <MessageBar intent={data.status.auth_failed ? "error" : "warning"}>
          <MessageBarBody>{data.status.last_error}</MessageBarBody>
        </MessageBar>
      ) : null}
      <div className={styles.row}>
        <Switch
          label={t("providerCatalog.syncEnabled" as TK)}
          checked={enabled}
          onChange={(_, d) => setEnabled(d.checked)}
        />
        <Field label={t("providerCatalog.interval" as TK)} hint={t("providerCatalog.intervalHint" as TK)}>
          <SpinButton
            value={interval}
            min={0}
            step={3600}
            onChange={(_, d) => {
              const next = d.value ?? (d.displayValue ? Number(d.displayValue) : undefined);
              if (next != null && !Number.isNaN(next)) setIntervalSeconds(Math.max(0, Math.round(next)));
            }}
          />
        </Field>
        <Field label={t("providerCatalog.effectiveInterval" as TK)}>
          <Text className={styles.muted}>
            {Math.round(s.effective_interval_seconds / 60)} {t("providerCatalog.minutes" as TK)}
          </Text>
        </Field>
      </div>
      <div className={styles.row}>
        <Field label={t("providerCatalog.syncUrl" as TK)} hint={t("providerCatalog.syncUrlHint" as TK)} className={styles.grow}>
          <Input value={syncUrl} placeholder={s.resolved_url} onChange={(_, d) => setSyncUrl(d.value)} />
        </Field>
        <Field label={t("providerCatalog.method" as TK)}>
          <Input value={method} style={{ width: 90 }} onChange={(_, d) => setMethod(d.value.toUpperCase())} />
        </Field>
        <Field label={t("providerCatalog.key" as TK)}>
          <SearchSelect
            label={t("providerCatalog.key" as TK)}
            options={keyOptions}
            value={[keyId == null ? "__anon__" : String(keyId)]}
            onChange={(v) => setKeyId(v[0] && v[0] !== "__anon__" ? Number(v[0]) : null)}
            loading={keys.loading}
            empty={t("providerCatalog.noKeys" as TK)}
            noMatch={t("providerCatalog.noKeys" as TK)}
          />
        </Field>
        <Button appearance="secondary" onClick={doPreview} disabled={previewing}>
          {previewing ? <Spinner size="tiny" /> : t("providerCatalog.preview" as TK)}
        </Button>
      </div>
      {preview ? (
        <div className={styles.hint}>
          <div className={styles.mono}>{preview.url}</div>
          <Text>
            {preview.anonymous ? t("providerCatalog.anonymousRequest" as TK) : t("providerCatalog.keyRequest" as TK)}
          </Text>
          {preview.warning ? (
            <MessageBar intent="warning">
              <MessageBarBody>{preview.warning}</MessageBarBody>
            </MessageBar>
          ) : null}
        </div>
      ) : null}
      <Switch
        label={t("providerCatalog.autoPassthrough" as TK)}
        checked={autoPassthrough}
        onChange={(_, d) => setAutoPassthrough(d.checked)}
      />
      <div className={styles.pinRow}>
        <Button
          appearance="primary"
          disabled={savingSettings}
          onClick={() =>
            onSaveSettings({
              enabled,
              interval_seconds: interval,
              sync_url: syncUrl,
              sync_method: method,
              sync_key_id: keyId ?? 0,
              auto_passthrough: autoPassthrough,
            })
          }
        >
          {t("common.save" as TK)}
        </Button>
        <Button icon={<ArrowClockwiseRegular />} disabled={syncing} onClick={onSync}>
          {syncing ? t("providerCatalog.syncing" as TK) : t("providerCatalog.syncNow" as TK)}
        </Button>
      </div>
    </div>
  );
}

type TK = keyof Translations;
type PanelTab = "catalog" | "extra" | "history" | "passthrough";

const useStyles = makeStyles({
  body: { display: "flex", flexDirection: "column", gap: "16px" },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    padding: "12px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
  },
  row: { display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" },
  grow: { flex: "1 1 220px" },
  meta: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    gap: "2px 12px",
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  muted: { color: tokens.colorNeutralForeground3 },
  hint: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  pinRow: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
});

function fmtTime(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

function metaLines(record: Record<string, unknown> | null | undefined): string {
  if (!record) return "—";
  const entries = Object.entries(record).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!entries.length) return "—";
  return entries.map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join("  ·  ");
}

function numOrNull(value: string): number | null {
  const n = Number(value);
  return value.trim() && Number.isFinite(n) ? n : null;
}

export interface ProviderCatalogPanelProps {
  provider: Provider;
  overlayMode: OverlayMode;
  onClose: () => void;
  onSaved: () => void;
}

export function ProviderCatalogPanel({ provider, overlayMode, onClose, onSaved }: ProviderCatalogPanelProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const notify = useNotify();
  const confirm = useConfirm();
  const [tab, setTab] = useState<PanelTab>("catalog");
  const catalog = useAsync<CatalogPayload>(() => providerCatalogApi.get(provider.id), [provider.id]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const notifyToast = useNotifyToast();
  const navigate = useNavigate();

  function fail(e: unknown) {
    // A failed sync echoes the operator-side fetch row it wrote; offer a jump
    // straight into its diagnostics instead of sending the user to the Logs
    // page to hunt for it.
    const logId =
      e instanceof ApiError && e.body && typeof e.body.request_log_id === "number"
        ? e.body.request_log_id
        : null;
    notifyToast({
      title: t("common.updateFailed" as TK),
      body: e instanceof Error ? e.message : String(e),
      intent: "error",
      action: logId ? (
        <Button
          size="small"
          appearance="secondary"
          onClick={() => {
            navigate(`/logs?detail=${logId}`);
          }}
        >
          {t("providerCatalog.openFetchLog" as TK)}
        </Button>
      ) : undefined,
    });
  }

  async function reload() {
    catalog.reload();
    onSaved();
  }

  return (
    <FormOverlay
      open
      mode={overlayMode}
      title={t("providerCatalog.title" as TK).replace("{name}", provider.name)}
      onClose={onClose}
      actions={(cancel) => (
        <Button appearance="secondary" onClick={cancel}>
          {t("common.close" as TK)}
        </Button>
      )}
    >
      {catalog.loading ? (
        <Loading />
      ) : catalog.error ? (
        <ErrorText error={catalog.error} />
      ) : catalog.data ? (
        <div className={styles.body}>
          <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as PanelTab)}>
            <Tab value="catalog" icon={<ArrowClockwiseRegular />}>
              {t("providerCatalog.tabCatalog" as TK)}
            </Tab>
            <Tab value="extra" icon={<AddRegular />}>
              {t("providerCatalog.tabExtra" as TK)}
            </Tab>
            <Tab value="history" icon={<HistoryRegular />}>
              {t("providerCatalog.tabHistory" as TK)}
            </Tab>
            <Tab value="passthrough" icon={<SettingsRegular />}>
              {t("providerCatalog.tabPassthrough" as TK)}
            </Tab>
          </TabList>

          <div style={{ display: tab === "catalog" ? "block" : "none" }}>
            <CatalogTab
              data={catalog.data}
              syncing={syncing}
              savingSettings={savingSettings}
              onSaveSettings={async (body) => {
                setSavingSettings(true);
                try {
                  await providerCatalogApi.settings(provider.id, body);
                  notify(t("providerCatalog.settingsSaved" as TK), provider.name, "success");
                  await reload();
                } catch (e) {
                  fail(e);
                } finally {
                  setSavingSettings(false);
                }
              }}
              onSync={async () => {
                setSyncing(true);
                try {
                  const r = await providerCatalogApi.sync(provider.id);
                  notify(t("providerCatalog.syncDone" as TK), r.message, "success");
                  await reload();
                } catch (e) {
                  fail(e);
                } finally {
                  setSyncing(false);
                }
              }}
              onAcceptEmpty={async () => {
                const ok = await confirm({
                  title: t("providerCatalog.acceptEmpty" as TK),
                  message: t("providerCatalog.acceptEmptyMsg" as TK),
                  confirmLabel: t("common.confirm" as TK),
                  tone: "danger",
                });
                if (!ok) return;
                try {
                  await providerCatalogApi.acceptEmpty(provider.id);
                  await reload();
                } catch (e) {
                  fail(e);
                }
              }}
              onFollowUpstream={async (ids) => {
                try {
                  await providerCatalogApi.followUpstream(provider.id, ids);
                  await reload();
                } catch (e) {
                  fail(e);
                }
              }}
              onConvert={async (ids) => {
                try {
                  const r = await providerCatalogApi.convert(provider.id, ids);
                  if (r.converted.length) {
                    notify(t("providerCatalog.converted" as TK), String(r.converted.length), "success");
                  } else {
                    notify(t("providerCatalog.convertNone" as TK), t("providerCatalog.convertNoneMsg" as TK), "warning");
                  }
                  await reload();
                } catch (e) {
                  fail(e);
                }
              }}
            />
          </div>

          <div style={{ display: tab === "extra" ? "block" : "none" }}>
            <ExtraTab
              providerId={provider.id}
              models={catalog.data.models.filter((m) => m.sources.includes("extra"))}
              onChanged={reload}
            />
          </div>

          <div style={{ display: tab === "history" ? "block" : "none" }}>
            <HistoryTab providerId={provider.id} />
          </div>

          <div style={{ display: tab === "passthrough" ? "block" : "none" }}>
            <PassthroughTab provider={provider} onChanged={reload} />
          </div>
        </div>
      ) : null}
    </FormOverlay>
  );
}

// ── catalog tab ─────────────────────────────────────────────────────────────

function CatalogTab({
  data,
  syncing,
  savingSettings,
  onSaveSettings,
  onSync,
  onAcceptEmpty,
  onFollowUpstream,
  onConvert,
}: {
  data: CatalogPayload;
  syncing: boolean;
  savingSettings: boolean;
  onSaveSettings: (body: Partial<CatalogSettings>) => void;
  onSync: () => void;
  onAcceptEmpty: () => void;
  onFollowUpstream: (ids: string[]) => void;
  onConvert: (ids: string[]) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [follow, setFollow] = useState<string[]>([]);

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  return (
    <div className={styles.body}>
      {data.anomaly.empty_catalog_pending ? (
        <MessageBar intent="warning">
          <MessageBarBody>
            {t("providerCatalog.emptyPending" as TK)}{" "}
            <Button size="small" appearance="subtle" onClick={onAcceptEmpty}>
              {t("providerCatalog.acceptEmpty" as TK)}
            </Button>
          </MessageBarBody>
        </MessageBar>
      ) : null}
      {data.anomaly.overlap_extra_models.length > 0 ? (
        <MessageBar intent="info">
          <MessageBarBody>
            {t("providerCatalog.overlapPrompt" as TK).replace("{count}", String(data.anomaly.overlap_extra_models.length))}{" "}
            <SearchSelect multiple label={t("providerCatalog.followUpstream" as TK)} value={follow} onChange={setFollow}
              options={data.anomaly.overlap_extra_models.map(value=>({value,label:value}))} empty={t("upstream.empty" as TK)} noMatch={t("upstream.noMatch" as TK)}/>
            <Button size="small" disabled={!follow.length} onClick={() => onFollowUpstream(follow)}>
              {t("providerCatalog.followUpstream" as TK)}
            </Button>
          </MessageBarBody>
        </MessageBar>
      ) : null}

      <CatalogSettingsForm
        data={data}
        syncing={syncing}
        savingSettings={savingSettings}
        onSaveSettings={onSaveSettings}
        onSync={onSync}
      />

      <DataTable ariaLabel={t("providerCatalog.models" as TK)} minWidth={680}>
        <TableHeader>
          <TableRow>
            <TableHeaderCell>{t("providerCatalog.modelId" as TK)}</TableHeaderCell>
            <TableHeaderCell>{t("providerCatalog.source" as TK)}</TableHeaderCell>
            <TableHeaderCell>{t("providerCatalog.displayName" as TK)}</TableHeaderCell>
            <TableHeaderCell>{t("providerCatalog.context" as TK)}</TableHeaderCell>
            <TableHeaderCell>{t("providerCatalog.references" as TK)}</TableHeaderCell>
            <TableHeaderCell />
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.models.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6}>
                <EmptyState icon={<StackRegular />} title={t("providerCatalog.noModels" as TK)} description={t("providerCatalog.noModelsDesc" as TK)} />
              </TableCell>
            </TableRow>
          ) : (
            data.models.map((m) => (
              <ModelRow
                key={m.upstream_model_id}
                model={m}
                expanded={expanded.has(m.upstream_model_id)}
                onToggle={() => toggle(m.upstream_model_id)}
                onConvert={() => onConvert([m.upstream_model_id])}
              />
            ))
          )}
        </TableBody>
      </DataTable>
    </div>
  );
}

function ModelRow({
  model,
  expanded,
  onToggle,
  onConvert,
}: {
  model: CatalogModel;
  expanded: boolean;
  onToggle: () => void;
  onConvert: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const refs =
    model.references.route_upstreams.length + model.references.passthrough.length;
  return (
    <>
      <TableRow>
        <TableCell className={styles.mono}>{model.upstream_model_id}</TableCell>
        <TableCell>
          {model.sources.map((src) => (
            <Badge key={src} appearance="tint" size="small" style={{ marginRight: 4 }}>
              {src}
            </Badge>
          ))}
          {model.missing ? (
            <Badge appearance="filled" color="warning" size="small">
              {t("providerCatalog.missing" as TK)}
            </Badge>
          ) : null}
        </TableCell>
        <TableCell>{model.display_name ?? "—"}</TableCell>
        <TableCell>{model.limit_context ?? "—"}</TableCell>
        <TableCell>{refs > 0 ? refs : "—"}</TableCell>
        <TableCell>
          <div style={{ display: "flex", gap: 4 }}>
            <Button size="small" appearance="subtle" onClick={onToggle}>
              {expanded ? t("providerCatalog.hideMeta" as TK) : t("providerCatalog.showMeta" as TK)}
            </Button>
            {!model.sources.includes("extra") ? (
              <Tooltip content={t("providerCatalog.convert" as TK)} relationship="label">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<CheckmarkCircleRegular />}
                  aria-label={t("providerCatalog.convert" as TK)}
                  onClick={onConvert}
                />
              </Tooltip>
            ) : null}
          </div>
        </TableCell>
      </TableRow>
      <TableRow style={{ display: expanded ? "table-row" : "none" }}>
        <TableCell colSpan={6}>
          <div className={styles.meta}>
            <span>{t("providerCatalog.description" as TK)}</span>
            <span>{model.description ?? "—"}</span>
            <span>{t("providerCatalog.limits" as TK)}</span>
            <span>
              ctx {model.limit_context ?? "—"} · in {model.limit_input ?? "—"} · out {model.limit_output ?? "—"}
            </span>
            <span>{t("providerCatalog.modalitiesLabel" as TK)}</span>
            <span className={styles.mono}>{metaLines(model.modalities)}</span>
            <span>{t("providerCatalog.capabilities" as TK)}</span>
            <span className={styles.mono}>{metaLines(model.capabilities)}</span>
            <span>{t("providerCatalog.firstSeen" as TK)}</span>
            <span>{fmtTime(model.first_seen_at)}</span>
            <span>{t("providerCatalog.lastSeen" as TK)}</span>
            <span>{fmtTime(model.last_seen_at)}</span>
            <span>{t("providerCatalog.references" as TK)}</span>
            <span className={styles.mono}>
              {model.references.route_upstreams
                .map((r) => `${r.exposed_model_id} (${r.provider_slug})`)
                .concat(model.references.passthrough.map((p) => `${p.exposed}${p.pool ? ` @ ${p.pool}` : ""}`))
                .join(", ") || "—"}
            </span>
          </div>
        </TableCell>
      </TableRow>
    </>
  );
}

// ── extra tab ───────────────────────────────────────────────────────────────

interface ExtraDraft {
  upstream_model_id: string;
  display_name: string;
  description: string;
  limit_context: string;
  limit_input: string;
  limit_output: string;
}

const EMPTY_EXTRA: ExtraDraft = {
  upstream_model_id: "",
  display_name: "",
  description: "",
  limit_context: "",
  limit_input: "",
  limit_output: "",
};

function toInput(draft: ExtraDraft): ExtraModelInput {
  return {
    upstream_model_id: draft.upstream_model_id.trim(),
    display_name: draft.display_name.trim() || null,
    description: draft.description.trim() || null,
    limit_context: numOrNull(draft.limit_context),
    limit_input: numOrNull(draft.limit_input),
    limit_output: numOrNull(draft.limit_output),
  };
}

function ExtraTab({
  providerId,
  models,
  onChanged,
}: {
  providerId: number;
  models: CatalogModel[];
  onChanged: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const notify = useNotify();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<ExtraDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!draft || !draft.upstream_model_id.trim()) return;
    setSaving(true);
    try {
      if (editingId) await providerCatalogApi.updateExtra(providerId, editingId, toInput(draft));
      else await providerCatalogApi.addExtra(providerId, toInput(draft));
      notify(t("providerCatalog.extraSaved" as TK), draft.upstream_model_id.trim(), "success");
      setDraft(null);
      setEditingId(null);
      onChanged();
    } catch (e) {
      notify(t("common.saveFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSaving(false);
    }
  }

  async function remove(m: CatalogModel) {
    const ok = await confirm({
      title: t("providerCatalog.deleteExtra" as TK),
      message: t("providerCatalog.deleteExtraMsg" as TK).replace("{id}", m.upstream_model_id),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await providerCatalogApi.deleteExtra(providerId, m.upstream_model_id);
      onChanged();
    } catch (e) {
      notify(t("common.deleteFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  function edit(m: CatalogModel) {
    setEditingId(m.upstream_model_id);
    setDraft({
      upstream_model_id: m.upstream_model_id,
      display_name: m.display_name ?? "",
      description: m.description ?? "",
      limit_context: m.limit_context != null ? String(m.limit_context) : "",
      limit_input: m.limit_input != null ? String(m.limit_input) : "",
      limit_output: m.limit_output != null ? String(m.limit_output) : "",
    });
  }

  return (
    <div className={styles.body}>
      <div className={styles.pinRow}>
        <Button
          icon={<AddRegular />}
          onClick={() => {
            setEditingId(null);
            setDraft({ ...EMPTY_EXTRA });
          }}
        >
          {t("providerCatalog.addExtra" as TK)}
        </Button>
        <Text className={styles.hint}>{t("providerCatalog.extraHint" as TK)}</Text>
      </div>

      {draft ? (
        <div className={styles.section}>
          <div className={styles.row}>
            <Field label={t("providerCatalog.modelId" as TK)} required className={styles.grow}>
              <Input
                value={draft.upstream_model_id}
                disabled={!!editingId}
                onChange={(_, d) => setDraft({ ...draft, upstream_model_id: d.value })}
              />
            </Field>
            <Field label={t("providerCatalog.displayName" as TK)} className={styles.grow}>
              <Input value={draft.display_name} onChange={(_, d) => setDraft({ ...draft, display_name: d.value })} />
            </Field>
          </div>
          <Field label={t("providerCatalog.description" as TK)}>
            <Textarea
              rows={2}
              value={draft.description}
              onChange={(_, d) => setDraft({ ...draft, description: d.value })}
            />
          </Field>
          <div className={styles.row}>
            <Field label={t("providerCatalog.context" as TK)}>
              <Input
                type="number"
                value={draft.limit_context}
                onChange={(_, d) => setDraft({ ...draft, limit_context: d.value })}
              />
            </Field>
            <Field label={t("providerCatalog.limitInput" as TK)}>
              <Input
                type="number"
                value={draft.limit_input}
                onChange={(_, d) => setDraft({ ...draft, limit_input: d.value })}
              />
            </Field>
            <Field label={t("providerCatalog.limitOutput" as TK)}>
              <Input
                type="number"
                value={draft.limit_output}
                onChange={(_, d) => setDraft({ ...draft, limit_output: d.value })}
              />
            </Field>
          </div>
          <div className={styles.pinRow}>
            <Button appearance="primary" disabled={saving || !draft.upstream_model_id.trim()} onClick={save}>
              {t("common.save" as TK)}
            </Button>
            <Button
              appearance="secondary"
              onClick={() => {
                setDraft(null);
                setEditingId(null);
              }}
            >
              {t("common.cancel" as TK)}
            </Button>
          </div>
        </div>
      ) : null}

      {models.length === 0 ? (
        <EmptyState icon={<StackRegular />} title={t("providerCatalog.noExtra" as TK)} description={t("providerCatalog.noExtraDesc" as TK)} />
      ) : (
        models.map((m) => (
          <div key={m.upstream_model_id} className={styles.section}>
            <div className={styles.pinRow}>
              <span className={styles.mono}>{m.upstream_model_id}</span>
              {m.sources.map((src) => (
                <Badge key={src} appearance="tint" size="small">
                  {src}
                </Badge>
              ))}
              <div style={{ marginLeft: "auto", display: "flex" }}>
                <Button size="small" appearance="subtle" icon={<EditRegular />} aria-label={t("common.edit" as TK)} onClick={() => edit(m)} />
                <Button size="small" appearance="subtle" icon={<DeleteRegular />} aria-label={t("common.delete" as TK)} onClick={() => remove(m)} />
              </div>
            </div>
            <Text className={styles.hint}>
              {m.display_name ?? "—"} · ctx {m.limit_context ?? "—"}
            </Text>
          </div>
        ))
      )}
    </div>
  );
}

// ── history tab ─────────────────────────────────────────────────────────────

function HistoryTab({ providerId }: { providerId: number }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const changes = useAsync(() => providerCatalogApi.changes(providerId, 30), [providerId]);
  if (changes.loading) return <Loading />;
  if (changes.error) return <ErrorText error={changes.error} />;
  const diffs = changes.data?.diffs ?? [];
  if (!diffs.length) return <EmptyState icon={<HistoryRegular />} title={t("providerCatalog.noChanges" as TK)} description={t("providerCatalog.noChangesDesc" as TK)} />;
  return (
    <div className={styles.body}>
      {diffs.map((d) => (
        <div key={d.id} className={styles.section}>
          <div className={styles.pinRow}>
            <Badge appearance="filled" color="informative" size="small">
              {d.is_first ? t("providerCatalog.firstSnapshot" as TK) : "diff"}
            </Badge>
            <span className={styles.mono}>models.json</span>
            <Text className={styles.muted} style={{ marginLeft: "auto" }}>
              {fmtTime(d.created_at)}
            </Text>
          </div>
          <pre
            className={styles.mono}
            style={{
              margin: 0,
              whiteSpace: "pre",
              overflowX: "auto",
              maxHeight: 360,
              overflowY: "auto",
              padding: 8,
              borderRadius: tokens.borderRadiusMedium,
              background: tokens.colorNeutralBackground2,
              fontSize: tokens.fontSizeBase100,
              lineHeight: tokens.lineHeightBase200,
            }}
          >
            {d.diff.split("\n").map((line, i) => {
              const color = line.startsWith("+") && !line.startsWith("+++")
                ? tokens.colorPaletteGreenForeground1
                : line.startsWith("-") && !line.startsWith("---")
                  ? tokens.colorPaletteRedForeground1
                  : line.startsWith("@@")
                    ? tokens.colorPaletteBlueForeground2
                    : undefined;
              return (
                <div key={i} style={{ color }}>{line || " "}</div>
              );
            })}
          </pre>
        </div>
      ))}
    </div>
  );
}

// ── passthrough tab ─────────────────────────────────────────────────────────

function PassthroughTab({ provider, onChanged }: { provider: Provider; onChanged: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const notify = useNotify();
  const [entries, setEntries] = useState<PassthroughEntry[]>(() =>
    provider.passthrough_mappings?.map((m): PassthroughEntry => {
      const parsed = parsePassthroughEntry(m.raw ?? "");
      const faithful =
        !m.raw || (parsed.exposed === m.exposed && parsed.upstream === m.upstream && parsed.pool === m.pool);
      return faithful
        ? { exposed: m.exposed, upstream: m.upstream, pool: m.pool }
        : { exposed: m.raw ?? m.exposed, upstream: m.raw ?? m.upstream, pool: "", raw: true };
    }) ?? (provider.passthrough_models ?? []).map(parsePassthroughEntry),
  );
  const [saving, setSaving] = useState(false);

  function update(index: number, patch: Partial<PassthroughEntry>) {
    setEntries((prev) => prev.map((e, i) => (i === index ? { ...e, ...patch } : e)));
  }

  async function save() {
    const rows = entries
      .map((e) => {
        const exposed = e.exposed.trim();
        if (e.raw) return { exposed, upstream: exposed, pool: "", raw: exposed };
        return { exposed, upstream: (e.upstream || e.exposed).trim(), pool: e.pool.trim() };
      })
      .filter((e) => e.exposed);
    const seen = new Set<string>();
    for (const e of rows) {
      if (seen.has(e.exposed)) {
        notify(t("providerCatalog.passthroughDuplicate" as TK), e.exposed, "error");
        return;
      }
      seen.add(e.exposed);
    }
    setSaving(true);
    try {
      await api.patch(`/api/admin/providers/${provider.id}`, { passthrough_mappings: rows });
      notify(t("providerCatalog.passthroughSaved" as TK), provider.name, "success");
      onChanged();
    } catch (e) {
      notify(t("common.saveFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSaving(false);
    }
  }

  const [ptEnabled, setPtEnabled] = useState(provider.passthrough_enabled);
  const [toggling, setToggling] = useState(false);

  async function togglePassthrough(enabled: boolean) {
    setToggling(true);
    try {
      await api.patch(`/api/admin/providers/${provider.id}`, { passthrough_enabled: enabled });
      setPtEnabled(enabled);
      notify(t("providerCatalog.passthroughSaved" as TK), provider.name, "success");
      onChanged();
    } catch (e) {
      notify(t("common.saveFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    } finally {
      setToggling(false);
    }
  }

  return (
    <div className={styles.body}>
      <Switch
        label={t("providers.passthroughEnabled" as TK)}
        checked={ptEnabled}
        disabled={toggling}
        onChange={(_, d) => void togglePassthrough(d.checked)}
      />
      <MessageBar intent={ptEnabled ? "success" : "warning"}>
        <MessageBarBody>
          {ptEnabled
            ? t("providerCatalog.passthroughOn" as TK).replace("{count}", String(entries.length))
            : t("providerCatalog.passthroughOff" as TK).replace("{count}", String(entries.length))}
        </MessageBarBody>
      </MessageBar>
      <div className={styles.hint}>{t("providerCatalog.passthroughHint" as TK)}</div>
      {entries.map((entry, i) => (
        <div key={i} className={styles.row}>
          {entry.raw ? (
            <Field label={t("providerCatalog.rawEntry" as TK)} hint={t("providerCatalog.rawEntryHint" as TK)} className={styles.grow}>
              <div className={styles.pinRow}>
                <span className={styles.mono}>{entry.exposed}</span>
                <Badge appearance="filled" color="warning">
                  {t("providerCatalog.rawEntry" as TK)}
                </Badge>
                <Button
                  appearance="subtle"
                  icon={<DeleteRegular />}
                  aria-label={t("common.delete" as TK)}
                  onClick={() => setEntries((prev) => prev.filter((_, j) => j !== i))}
                />
              </div>
            </Field>
          ) : (
            <>
              <Field label={t("providerCatalog.exposed" as TK)}>
                <Input value={entry.exposed} onChange={(_, d) => update(i, { exposed: d.value })} />
              </Field>
              <Field label={t("providerCatalog.upstream" as TK)}>
                <Input value={entry.upstream} onChange={(_, d) => update(i, { upstream: d.value })} />
              </Field>
              <Field label={t("providerCatalog.pool" as TK)}>
                <Input value={entry.pool} onChange={(_, d) => update(i, { pool: d.value })} />
              </Field>
              <Button
                appearance="subtle"
                icon={<DeleteRegular />}
                aria-label={t("common.delete" as TK)}
                onClick={() => setEntries((prev) => prev.filter((_, j) => j !== i))}
              />
            </>
          )}
        </div>
      ))}
      <div className={styles.pinRow}>
        <Button
          icon={<AddRegular />}
          onClick={() => setEntries((prev) => [...prev, { exposed: "", upstream: "", pool: "" }])}
        >
          {t("providerCatalog.addPassthrough" as TK)}
        </Button>
        <Button appearance="primary" disabled={saving} onClick={save}>
          {t("common.save" as TK)}
        </Button>
      </div>
    </div>
  );
}
