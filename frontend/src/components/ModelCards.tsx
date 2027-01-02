// The global model cards: detail, edit, access and route. Mounted once by the
// Layout so any page can open them with a query parameter without leaving the
// page it is on:
//
//   ?model=<id>   detail          ?edit=<id>    edit form
//   ?access=<id>  access groups   ?route=<id>   route editor
//
// The Models page opens the same dialogs by writing those parameters, and the
// details dialog's buttons swap the parameter to move between them. Saves and
// deletes dispatch MODEL_CATALOG_CHANGED so an open Models page refreshes.

import {
  Badge,
  Button,
  Checkbox,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogTitle,
  Input,
  Switch,
  Text,
  Textarea,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowRoutingRegular,
  DeleteRegular,
  EditRegular,
  PeopleTeamRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import type {
  ModelCategory,
  ModelDetailResponse,
  ModelEntry,
  RoleGroup,
} from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { useOverlayMode } from "../lib/prefs";
import { useQueryPatch, useQueryState } from "../lib/queryState";
import { useAuth } from "../auth/AuthContext";
import { BRAND_KEYS } from "./brand_icons";
import {
  applyModelsDev,
  BrandIcon,
  DetailRow,
  displayNamePlaceholder,
  intOrEmpty,
  modalityList,
  MODEL_CAPABILITIES,
  ModelsDevSection,
  parseConfig,
  parseModalities,
  prettyJson,
  relativeHealthTime,
  type EditState,
} from "./ModelFormParts";
import { ModelRouteDialog } from "../pages/ModelRoute";
import {
  ErrorText,
  Field,
  FormOverlay,
  Loading,
  PreferenceDialog,
  PreferenceSurface as DialogSurface,
  SearchSelect,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
} from "./ui";

type TK = keyof Translations;

/** Broadcast after a global card changes or deletes a model. */
export const MODEL_CATALOG_CHANGED = "vs-model-catalog-changed";

function notifyCatalogChanged(detail?: { deleted?: string }) {
  window.dispatchEvent(new CustomEvent(MODEL_CATALOG_CHANGED, { detail }));
}

const PARAM_KEYS = ["model", "edit", "access", "route"] as const;
type CardParam = (typeof PARAM_KEYS)[number];

function decodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Read the card query parameters; an empty parameter is absent. */
export function useModelCardsState() {
  const [model] = useQueryState("model", "");
  const [edit] = useQueryState("edit", "");
  const [access] = useQueryState("access", "");
  const [route] = useQueryState("route", "");
  const ids = { model, edit, access, route } as Record<CardParam, string>;
  const open = PARAM_KEYS.find((key) => ids[key] !== "") ?? null;
  return { open, id: open ? decodeParam(ids[open]) : "", ids };
}

/** Close one of the card query parameters, or swap the open card. */
export function useModelCards() {
  const patch = useQueryPatch();
  return useMemo(
    () => ({
      close: (key: CardParam = "model") => patch({ [key]: null }),
      open: (key: CardParam, id: string) => {
        const next: Record<string, string | null> = {};
        for (const k of PARAM_KEYS) next[k] = null;
        next[key] = encodeURIComponent(id);
        patch(next);
      },
      switchTo: (from: CardParam, to: CardParam, id: string) =>
        patch({ [from]: null, [to]: encodeURIComponent(id) }),
    }),
    [patch],
  );
}

/** Global mount: reads the URL and renders the matching card. */
export function ModelCards() {
  const { open, id } = useModelCardsState();
  const overlayMode = useOverlayMode();
  if (!open || !id) return null;
  switch (open) {
    case "model":
      return <ModelDetailCard modelId={id} />;
    case "edit":
      return <ModelEditCard modelId={id} overlayMode={overlayMode} />;
    case "access":
      return <ModelAccessCard modelId={id} overlayMode={overlayMode} />;
    case "route":
      return <ModelRouteCard modelId={id} />;
  }
}

function ModelRouteCard({ modelId }: { modelId: string }) {
  const cards = useModelCards();
  return <ModelRouteDialog modelId={modelId} onClose={() => cards.close("route")} />;
}

/** The model row for an id, from the member-visible list. */
function useModelEntry(modelId: string, enabled = true) {
  const models = useAsync<ModelEntry[]>(
    () => (enabled ? api.get("/api/models") : Promise.resolve([])),
    [enabled],
  );
  const model = useMemo(
    () => (models.data ?? []).find((m) => m.model_id === modelId) ?? null,
    [models.data, modelId],
  );
  return { models, model };
}

function NotFoundCard({ modelId, onClose }: { modelId: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <PreferenceDialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{modelId}</DialogTitle>
          <DialogContent>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {t("models.notFound" as TK).replace("{id}", modelId)}
            </Text>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {t("common.close" as TK)}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </PreferenceDialog>
  );
}

/** ?model=<id> — the detail card. */
function ModelDetailCard({ modelId }: { modelId: string }) {
  const { t } = useTranslation();
  const cards = useModelCards();
  const { isStaff } = useAuth();
  const entry = useModelEntry(modelId);
  const detail = useAsync<ModelDetailResponse>(
    () => api.get("/api/health/model", { model_id: modelId }),
    [modelId],
  );
  const overlayMode = useOverlayMode();
  const roleGroups = useAsync<RoleGroup[]>(
    () => (isStaff ? api.get("/api/admin/role-groups") : Promise.resolve([])),
    [isStaff],
  );
  if (entry.models.loading) {
    return (
      <PreferenceDialog open onOpenChange={(_, d) => !d.open && cards.close("model")}>
        <DialogSurface style={{ maxWidth: 720, width: "100%" }}>
          <DialogBody>
            <DialogContent>{entry.models.error ? <ErrorText error={entry.models.error} /> : <Loading />}</DialogContent>
          </DialogBody>
        </DialogSurface>
      </PreferenceDialog>
    );
  }
  if (!entry.model) return <NotFoundCard modelId={modelId} onClose={() => cards.close("model")} />;

  const model = entry.model;
  const health = detail.data?.health ?? model.health ?? null;
  const upstreams = isStaff ? detail.data?.upstreams ?? [] : [];
  const caps = MODEL_CAPABILITIES.filter((c) =>
    Boolean((model.capabilities as Record<string, unknown>)[c]),
  );
  const mods = (model.modalities ?? {}) as Record<string, unknown>;
  const groupNames = isStaff
    ? model.allowed_role_group_ids
        .map((id) => (roleGroups.data ?? []).find((g) => g.id === id)?.name ?? "")
        .filter((name): name is string => Boolean(name))
    : [];
  const isPassthrough = !!model.provider;

  return (
    <PreferenceDialog open onOpenChange={(_, d) => !d.open && cards.close("model")}>
      <DialogSurface
        style={
          overlayMode === "drawer"
            ? {
                margin: "0 0 0 auto",
                height: "100dvh",
                maxHeight: "100dvh",
                maxWidth: 720,
                width: "100%",
                borderRadius: 0,
              }
            : { maxWidth: 720, width: "100%" }
        }
      >
        <DialogBody>
          <DialogTitle>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <BrandIcon brand={model.brand} modelId={model.model_id} />
              <span>{model.display_name || model.model_id}</span>
            </span>
          </DialogTitle>
          <DialogContent
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              overflowY: "auto",
              flex: "1 1 auto",
              minHeight: 0,
            }}
          >
            {model.description ? (
              <Text size={200} style={{ whiteSpace: "pre-line" }}>
                {model.description}
              </Text>
            ) : (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {t("models.noDescription" as TK)}
              </Text>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <Badge appearance="tint" color={isPassthrough ? "informative" : "brand"}>
                {isPassthrough
                  ? t("models.kindPassthrough" as TK)
                  : t("models.kindRegular" as TK)}
              </Badge>
              {!model.enabled ? (
                <Badge appearance="filled" color="subtle">
                  {t("models.unavailableHidden" as TK)}
                </Badge>
              ) : null}
              {model.reasoning ? (
                <Badge appearance="tint" color="brand">
                  {t("models.reasoningBadge" as TK)}
                </Badge>
              ) : null}
              {caps.map((c) => (
                <Badge key={c} appearance="outline" color="informative" style={{ borderStyle: "dashed" }}>
                  {t(`models.capability_${c}` as TK)}
                </Badge>
              ))}
              {model.category_name && !model.provider ? (
                <Badge appearance="outline" color="brand">
                  {model.category_name}
                </Badge>
              ) : null}
              {model.provider_name ? (
                <Badge appearance="tint" color="informative">
                  {model.provider_name}
                </Badge>
              ) : null}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 16px", fontSize: tokens.fontSizeBase200 }}>
              <DetailRow label={t("models.modelId" as TK)} value={model.model_id} />
              <DetailRow
                label={t("models.brand" as TK)}
                value={model.brand ? model.brand : t("models.brandAuto" as TK)}
              />
              <DetailRow
                label={t("models.limitContext" as TK)}
                value={model.limit_context != null ? String(model.limit_context) : "—"}
              />
              <DetailRow
                label={t("models.limitOutput" as TK)}
                value={model.limit_output != null ? String(model.limit_output) : "—"}
              />
              <DetailRow
                label={t("models.modalitiesInput" as TK)}
                value={modalityList(mods.input) || "—"}
              />
              <DetailRow
                label={t("models.modalitiesOutput" as TK)}
                value={modalityList(mods.output) || "—"}
              />
            </div>

            <div>
              <Text size={200} weight="semibold" block style={{ marginBottom: 4 }}>
                {t("models.access" as TK)}
              </Text>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                {groupNames.length > 0 ? (
                  groupNames.map((name) => (
                    <Badge key={name} appearance="tint" color="informative">
                      {name}
                    </Badge>
                  ))
                ) : (
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {isStaff ? t("models.accessStaffOnly" as TK) : t("models.accessCount" as TK).replace("{count}", String(model.allowed_role_group_ids.length))}
                  </Text>
                )}
                {isStaff ? (
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<PeopleTeamRegular />}
                    onClick={() => cards.switchTo("model", "access", model.model_id)}
                  >
                    {t("models.accessManage" as TK)}
                  </Button>
                ) : null}
              </div>
            </div>

            {health ? (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  padding: "10px 12px",
                  borderRadius: tokens.borderRadiusLarge,
                  borderLeft: `3px solid ${health.status === "healthy" ? tokens.colorPaletteGreenBorderActive : tokens.colorPaletteDarkOrangeBorderActive}`,
                  background: tokens.colorNeutralBackground2,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Badge appearance="tint" color={health.status === "healthy" ? "success" : "warning"}>
                    {t(`models.health.${health.status}` as TK)}
                  </Badge>
                  <Text size={200}>
                    {t("models.detailHealthLine" as TK)
                      .replace(
                        "{rate}",
                        health.recent_success_rate == null
                          ? "--"
                          : (health.recent_success_rate * 100).toFixed(1),
                      )
                      .replace(
                        "{ttft}",
                        health.recent_avg_ttft_ms == null
                          ? "--"
                          : String(Math.round(health.recent_avg_ttft_ms)),
                      )
                      .replace(
                        "{tps}",
                        health.tokens_per_second == null
                          ? "--"
                          : String(health.tokens_per_second),
                      )
                      .replace("{samples}", String(health.recent_request_count))}
                  </Text>
                </div>
                {health.recent_since ? (
                  <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("models.detailWindow" as TK).replace(
                      "{time}",
                      relativeHealthTime(health.recent_since, t),
                    )}
                  </Text>
                ) : null}
              </div>
            ) : null}

            {upstreams.length > 0 ? (
              <div>
                <Text size={200} weight="semibold" block style={{ marginBottom: 4 }}>
                  {t("models.detailUpstreams" as TK)} ({upstreams.length})
                </Text>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {upstreams.map((u) => (
                    <div
                      key={u.upstream_id}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 8px",
                        borderRadius: tokens.borderRadiusMedium,
                        background: tokens.colorNeutralBackground3,
                        fontSize: tokens.fontSizeBase200,
                      }}
                    >
                      <Badge appearance="outline" color="informative" size="small">
                        {u.provider_name ?? "—"}
                      </Badge>
                      <Text size={200} style={{ fontFamily: tokens.fontFamilyMonospace }}>
                        {u.upstream_model}
                      </Text>
                      <Badge
                        appearance="tint"
                        color={u.status === "healthy" ? "success" : u.status === "unavailable" ? "danger" : "warning"}
                        size="small"
                      >
                        {t(`models.health.${u.status}` as TK)}
                      </Badge>
                      <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                        {t("models.detailUpstreamLine" as TK)
                          .replace(
                            "{rate}",
                            u.success_rate == null ? "--" : (u.success_rate * 100).toFixed(1),
                          )
                          .replace(
                            "{ttft}",
                            u.ttft_ms == null ? "--" : String(Math.round(u.ttft_ms)),
                          )
                          .replace("{samples}", String(u.samples ?? 0))}
                      </Text>
                      {u.cooled_until ? (
                        <Badge appearance="outline" color="warning" size="small">
                          {t("models.cooledUntil" as TK).replace(
                            "{time}",
                            formatDate(u.cooled_until),
                          )}
                        </Badge>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </DialogContent>
          <DialogActions>
            {isStaff && (
              <div style={{ display: "flex", gap: 8, marginRight: "auto", flexWrap: "nowrap" }}>
                {!model.provider && (
                  <Button
                    appearance="subtle"
                    style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                    icon={<ArrowRoutingRegular />}
                    onClick={() => cards.switchTo("model", "route", model.model_id)}
                  >
                    {t("models.route" as TK)}
                  </Button>
                )}
                <Button
                  appearance="subtle"
                  style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  icon={<EditRegular />}
                  onClick={() => cards.switchTo("model", "edit", model.model_id)}
                >
                  {t("common.edit" as TK)}
                </Button>
                <ModelDeleteButton model={model} onDone={() => cards.close("model")} />
              </div>
            )}
            <Button
              appearance="primary"
              style={{ whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={() => cards.close("model")}
            >
              {t("common.close" as TK)}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </PreferenceDialog>
  );
}

function ModelDeleteButton({ model, onDone }: { model: ModelEntry; onDone: () => void }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const notify = useNotify();
  const isPassthrough = !!model.provider;
  async function remove() {
    if (!isPassthrough && model.id == null) return;
    const ok = await confirm({
      title: t("models.deleteTitle" as TK),
      message: isPassthrough
        ? t("models.deleteMsgPassthrough" as TK).replace("{id}", model.model_id)
        : t("models.deleteMsgServed" as TK).replace("{id}", model.model_id),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (isPassthrough) {
        const slash = model.model_id.indexOf("/");
        const slug = model.model_id.slice(0, slash);
        const exposed = model.model_id.slice(slash + 1);
        await api.del(
          `/api/models/passthrough/${encodeURIComponent(slug)}/${encodeURIComponent(exposed)}`,
        );
      } else {
        await api.del(`/api/models/${model.id}`);
      }
      notify(t("models.metadataRemoved" as TK), model.model_id, "success");
      notifyCatalogChanged({ deleted: model.model_id });
      onDone();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }
  return (
    <Button
      appearance="subtle"
      style={{ whiteSpace: "nowrap", flexShrink: 0 }}
      icon={<DeleteRegular />}
      onClick={() => void remove()}
    >
      {t("common.delete" as TK)}
    </Button>
  );
}

/** ?edit=<id> — the edit form. */
function ModelEditCard({
  modelId,
  overlayMode,
}: {
  modelId: string;
  overlayMode: "popup" | "drawer";
}) {
  const { t } = useTranslation();
  const cards = useModelCards();
  const notify = useNotify();
  const entry = useModelEntry(modelId);
  const categories = useAsync<ModelCategory[]>(
    () => api.get<ModelCategory[]>("/api/models/categories").catch(() => []),
    [],
  );
  const [edit, setEdit] = useState<EditState | null>(null);
  const [base, setBase] = useState<string>("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!entry.model || edit) return;
    const m = entry.model;
    const caps = (m.capabilities ?? {}) as Record<string, unknown>;
    const mods = (m.modalities ?? {}) as Record<string, unknown>;
    const draft: EditState = {
      model_id: m.model_id,
      display_name: m.display_name ?? "",
      description: m.description ?? "",
      enabled: m.enabled,
      config: prettyJson(m.opencode_config),
      config_v2: prettyJson(m.opencode_config_v2),
      limit_context: m.limit_context != null ? String(m.limit_context) : "",
      limit_input: m.limit_input != null ? String(m.limit_input) : "",
      limit_output: m.limit_output != null ? String(m.limit_output) : "",
      reasoning: !!m.reasoning,
      capabilities: {
        text: !!caps.text,
        image: !!caps.image,
        audio: !!caps.audio,
        tool: !!caps.tool,
      },
      modalities_input: modalityList(mods?.input),
      modalities_output: modalityList(mods?.output),
      models_dev_id: m.models_dev_id ?? "",
      category_id: m.category_id != null ? String(m.category_id) : "",
      brand: m.brand ?? "",
    };
    setEdit(draft);
    setBase(JSON.stringify(draft));
  }, [entry.model, edit]);

  const notifiedMissing = useRef(false);
  useEffect(() => {
    if (entry.models.loading || entry.models.error || !entry.models.data) return;
    if (!entry.model && !notifiedMissing.current) {
      notifiedMissing.current = true;
      cards.close("edit");
    }
  }, [entry.models.loading, entry.models.error, entry.models.data, entry.model, cards]);

  if (entry.models.loading || !edit) return null;
  if (!entry.model) return <NotFoundCard modelId={modelId} onClose={() => cards.close("edit")} />;

  async function save() {
    if (!edit) return;
    const config = parseConfig(edit.config);
    if (config === "INVALID") {
      notify(t("models.invalidConfig" as TK), t("models.invalidConfigMsg" as TK), "error");
      return;
    }
    const configV2 = parseConfig(edit.config_v2);
    if (configV2 === "INVALID") {
      notify(t("models.invalidConfig" as TK), t("models.invalidConfigMsg" as TK), "error");
      return;
    }
    const payload: Record<string, unknown> = {
      model_id: edit.model_id,
      display_name: edit.display_name.trim(),
      description: edit.description,
      opencode_config: config,
      opencode_config_v2: configV2,
      enabled: edit.enabled,
      reasoning: edit.reasoning,
      capabilities: {},
      modalities: {},
    };
    for (const w of MODEL_CAPABILITIES) {
      if (edit.capabilities[w]) (payload.capabilities as Record<string, unknown>)[w] = true;
    }
    const mi = parseModalities(edit.modalities_input);
    const mo = parseModalities(edit.modalities_output);
    if (mi.length) (payload.modalities as Record<string, unknown>).input = mi;
    if (mo.length) (payload.modalities as Record<string, unknown>).output = mo;
    const lc = intOrEmpty(edit.limit_context);
    const li = intOrEmpty(edit.limit_input);
    const lo = intOrEmpty(edit.limit_output);
    if (lc != null) payload.limit_context = lc;
    if (li != null) payload.limit_input = li;
    if (lo != null) payload.limit_output = lo;
    if (edit.models_dev_id.trim()) payload.models_dev_id = edit.models_dev_id.trim();
    if (edit.category_id) payload.category_id = intOrEmpty(edit.category_id);
    payload.brand = edit.brand.trim() || null;
    setSaving(true);
    try {
      await api.put("/api/models", payload);
      notify(t("models.saved" as TK), edit.model_id, "success");
      notifyCatalogChanged();
      cards.close("edit");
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

  return (
    <FormOverlay
      open
      onClose={() => cards.close("edit")}
      title={t("models.editModel" as TK)}
      mode={overlayMode}
      dirty={edit !== null && base !== "" && JSON.stringify(edit) !== base}
      actions={(cancel) => (
        <>
          <Button appearance="secondary" onClick={cancel}>
            {t("common.cancel" as TK)}
          </Button>
          <Button
            appearance="primary"
            disabled={saving}
            onClick={() => void save()}
            data-shortcut="save"
          >
            {t("common.save" as TK)}
          </Button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Field label={t("models.modelId" as TK)}>
          <Input value={edit.model_id} disabled />
        </Field>
        <Field label={t("models.displayName" as TK)} hint={t("models.displayNameHint" as TK)}>
          <Input
            value={edit.display_name}
            placeholder={displayNamePlaceholder(edit.model_id)}
            onChange={(_, d) => setEdit((f) => (f ? { ...f, display_name: d.value } : f))}
          />
        </Field>
        <Field label={t("models.description" as TK)}>
          <Textarea
            value={edit.description}
            rows={3}
            onChange={(_, d) => setEdit((f) => (f ? { ...f, description: d.value } : f))}
          />
        </Field>
        <Field label={t("models.category" as TK)}>
          <SearchSelect
            label={t("models.category" as TK)}
            value={[edit.category_id]}
            onChange={(v) => setEdit((f) => (f ? { ...f, category_id: v[0] ?? "" } : f))}
            options={[
              { value: "", label: t("models.filterUncategorized" as TK) },
              ...(categories.data ?? []).map((c) => ({
                value: String(c.id),
                label: c.name,
              })),
            ]}
            empty={t("common.empty" as TK)}
            noMatch={t("common.noMatch" as TK)}
          />
        </Field>
        <Field label={t("models.brand" as TK)} hint={t("models.brandHint" as TK)}>
          <SearchSelect
            label={t("models.brand" as TK)}
            value={[edit.brand]}
            onChange={(v) => setEdit((f) => (f ? { ...f, brand: v[0] ?? "" } : f))}
            options={[
              { value: "", label: t("models.brandAuto" as TK) },
              ...BRAND_KEYS.map((b: string) => ({ value: b, label: b })),
            ]}
            empty={t("common.empty" as TK)}
            noMatch={t("common.noMatch" as TK)}
          />
        </Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(140px, 100%), 1fr))", gap: 12 }}>
          <Field label={t("models.limitContext" as TK)}>
            <Input
              type="number"
              value={edit.limit_context}
              placeholder="200000"
              onChange={(_, d) => setEdit((f) => (f ? { ...f, limit_context: d.value } : f))}
            />
          </Field>
          <Field label={t("models.limitInput" as TK)}>
            <Input
              type="number"
              value={edit.limit_input}
              onChange={(_, d) => setEdit((f) => (f ? { ...f, limit_input: d.value } : f))}
            />
          </Field>
          <Field label={t("models.limitOutput" as TK)}>
            <Input
              type="number"
              value={edit.limit_output}
              onChange={(_, d) => setEdit((f) => (f ? { ...f, limit_output: d.value } : f))}
            />
          </Field>
        </div>
        <Switch
          label={t("models.reasoning" as TK)}
          checked={edit.reasoning}
          onChange={(_, d) => setEdit((f) => (f ? { ...f, reasoning: d.checked } : f))}
        />
        <Field label={t("models.capabilities" as TK)}>
          <SearchSelect
            label={t("models.capabilities" as TK)}
            multiple
            value={MODEL_CAPABILITIES.filter((w) => edit.capabilities[w])}
            onChange={(next) =>
              setEdit((f) =>
                f
                  ? {
                      ...f,
                      capabilities: MODEL_CAPABILITIES.reduce(
                        (acc, w) => ({ ...acc, [w]: next.includes(w) }),
                        {} as EditState["capabilities"],
                      ),
                    }
                  : f,
              )
            }
            options={MODEL_CAPABILITIES.map((w) => ({
              value: w,
              label: t(`models.capability_${w}` as TK),
            }))}
            empty={t("common.empty" as TK)}
            noMatch={t("common.noMatch" as TK)}
          />
        </Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(140px, 100%), 1fr))", gap: 12 }}>
          <Field label={t("models.modalitiesInput" as TK)} hint={t("models.modalitiesHint" as TK)}>
            <Input
              type="text"
              value={edit.modalities_input}
              placeholder="text, image"
              onChange={(_, d) => setEdit((f) => (f ? { ...f, modalities_input: d.value } : f))}
            />
          </Field>
          <Field label={t("models.modalitiesOutput" as TK)} hint={t("models.modalitiesHint" as TK)}>
            <Input
              type="text"
              value={edit.modalities_output}
              placeholder="text"
              onChange={(_, d) => setEdit((f) => (f ? { ...f, modalities_output: d.value } : f))}
            />
          </Field>
        </div>
        <Field label={t("models.configLabel" as TK)} hint={t("models.configHint" as TK)}>
          <Textarea
            value={edit.config}
            rows={6}
            placeholder={t("models.configPlaceholder" as TK)}
            style={{ fontFamily: tokens.fontFamilyMonospace }}
            onChange={(_, d) => setEdit((f) => (f ? { ...f, config: d.value } : f))}
          />
        </Field>
        <Field label={t("models.configV2Label" as TK)} hint={t("models.configV2Hint" as TK)}>
          <Textarea
            value={edit.config_v2}
            rows={6}
            placeholder={t("models.configV2Placeholder" as TK)}
            style={{ fontFamily: tokens.fontFamilyMonospace }}
            onChange={(_, d) => setEdit((f) => (f ? { ...f, config_v2: d.value } : f))}
          />
        </Field>
        <Switch
          label={t("models.availableLabel" as TK)}
          checked={edit.enabled}
          onChange={(_, d) => setEdit((f) => (f ? { ...f, enabled: d.checked } : f))}
        />
        <ModelsDevSection
          modelsDevId={edit.models_dev_id}
          autoSearchQuery={edit.model_id}
          onPick={(apiEntry) => setEdit((f) => (f ? applyModelsDev(f, apiEntry) : f))}
        />
      </div>
    </FormOverlay>
  );
}

/** ?access=<id> — the role-group access form. */
function ModelAccessCard({
  modelId,
  overlayMode,
}: {
  modelId: string;
  overlayMode: "popup" | "drawer";
}) {
  const { t } = useTranslation();
  const cards = useModelCards();
  const notify = useNotify();
  const { isOwner } = useAuth();
  const entry = useModelEntry(modelId);
  const roleGroups = useAsync<RoleGroup[]>(
    () => api.get("/api/admin/role-groups"),
    [],
  );
  const [ids, setIds] = useState<Set<number> | null>(null);
  const [base, setBase] = useState("");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [newGroup, setNewGroup] = useState<{ name: string; description: string } | null>(null);
  const notifiedMissing = useRef(false);
  const customGroups = (roleGroups.data ?? []).filter((g) => !g.builtin);

  useEffect(() => {
    if (!entry.model || ids) return;
    const next = new Set(entry.model.allowed_role_group_ids);
    setIds(next);
    setBase(JSON.stringify([...next].sort()));
  }, [entry.model, ids]);

  useEffect(() => {
    if (entry.models.loading || entry.models.error || !entry.models.data) return;
    if (!entry.model && !notifiedMissing.current) {
      notifiedMissing.current = true;
      cards.close("access");
    }
  }, [entry.models.loading, entry.models.error, entry.models.data, entry.model, cards]);

  if (entry.models.loading || !ids) return null;
  if (!entry.model) return <NotFoundCard modelId={modelId} onClose={() => cards.close("access")} />;

  function toggle(id: number) {
    setIds((g) => {
      if (!g) return g;
      const next = new Set(g);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function saveNewGroup() {
    if (!newGroup) return;
    const name = newGroup.name.trim();
    if (!name) {
      notify(t("common.saveFailed" as TK), t("roleGroups.nameRequired" as TK), "error");
      return;
    }
    try {
      const created = await api.post<RoleGroup>("/api/admin/role-groups", {
        name,
        description: newGroup.description.trim() || null,
        mappings: [],
      });
      if (created?.id != null) toggle(created.id);
      setNewGroup(null);
      roleGroups.reload();
      notify(t("roleGroups.saved" as TK), name, "success");
    } catch (e) {
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function save() {
    if (!ids) return;
    setSaving(true);
    try {
      await api.put("/api/models", {
        model_id: modelId,
        allowed_role_group_ids: [...ids],
      });
      notify(t("models.accessSaved" as TK), modelId, "success");
      notifyCatalogChanged();
      cards.close("access");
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

  return (
    <>
      <FormOverlay
        open
        onClose={() => cards.close("access")}
        title={t("models.accessTitle" as TK)}
        mode={overlayMode}
        dirty={base !== "" && JSON.stringify([...ids].sort()) !== base}
        actions={(cancel) => (
          <>
            {isOwner ? (
              <Button
                appearance="subtle"
                icon={<AddRegular />}
                onClick={() => setNewGroup({ name: "", description: "" })}
                style={{ whiteSpace: "nowrap", flexShrink: 0, marginInlineEnd: "auto" }}
              >
                {t("models.createGroup" as TK)}
              </Button>
            ) : null}
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" disabled={saving} onClick={() => void save()} data-shortcut="save">
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {t("models.accessHelp" as TK).replace("{id}", modelId)}
          </Text>
          <Input
            contentBefore={<SearchRegular />}
            placeholder={t("models.accessSearch" as TK)}
            value={search}
            onChange={(_, d) => setSearch(d.value)}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
            {customGroups.length === 0 ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {t("models.accessNoGroups" as TK)}
              </Text>
            ) : (
              customGroups
                .filter((g) => {
                  const q = search.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    g.name.toLowerCase().includes(q) ||
                    (g.description ?? "").toLowerCase().includes(q)
                  );
                })
                .map((g) => (
                  <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Checkbox
                      checked={ids.has(g.id)}
                      onChange={() => toggle(g.id)}
                      label={g.name}
                    />
                    <Tooltip content={t("models.groupModelCountTooltip" as TK)} relationship="description">
                      <Badge appearance="outline" color="informative" size="small">
                        {t("roleGroups.modelCount" as TK).replace("{count}", String(g.model_count))}
                      </Badge>
                    </Tooltip>
                  </div>
                ))
            )}
          </div>
        </div>
      </FormOverlay>
      <FormOverlay
        open={newGroup !== null}
        onClose={() => setNewGroup(null)}
        title={t("models.createGroup" as TK)}
        mode={overlayMode}
        dirty={newGroup !== null && (newGroup.name.trim() !== "" || newGroup.description.trim() !== "")}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={() => void saveNewGroup()}>
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Field label={t("roleGroups.name" as TK)}>
            <Input
              value={newGroup?.name ?? ""}
              onChange={(_, d) => setNewGroup((g) => (g ? { ...g, name: d.value } : g))}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveNewGroup();
              }}
            />
          </Field>
          <Field label={t("roleGroups.description" as TK)}>
            <Input
              value={newGroup?.description ?? ""}
              onChange={(_, d) => setNewGroup((g) => (g ? { ...g, description: d.value } : g))}
            />
          </Field>
        </div>
      </FormOverlay>
    </>
  );
}
