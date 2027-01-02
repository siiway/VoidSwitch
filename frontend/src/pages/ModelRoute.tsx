import {
  Badge,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Option,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  DeleteRegular,
  DragRegular,
  SaveRegular,
  WeatherSunnyRegular,
} from "@fluentui/react-icons";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type {
  ApiKey,
  ModelWithRoute,
  Route,
  RouteUpstream,
  UpstreamAllCooledBehavior,
  UpstreamRankAlgorithm,
  UpstreamSelectMode,
} from "../api/types";
import { useAuth } from "../auth/AuthContext";
import {
  Field,
  ErrorText,
  FormOverlay,
  Loading,
  SearchSelect,
  useAsync,
  useNotify,
} from "../components/ui";
import { UpstreamPicker, useUpstreams } from "../components/UpstreamPicker";
import type { Translations } from "../i18n/locales/en";
import { useOverlayMode } from "../lib/prefs";

type TK = keyof Translations;
type DraftUpstream = RouteUpstream & { pk: string };
type DraftGroup = { pk: string; enabled: boolean; upstreams: DraftUpstream[] };

const useStyles = makeStyles({
  flow: { display: "flex", flexDirection: "column", gap: "8px" },
  settings: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    gap: "8px 12px",
    padding: "12px",
    marginBottom: "12px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  settingField: { flex: "0 1 auto", minWidth: "0" },
  group: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground2,
  },
  groupOff: { opacity: 0.6 },
  groupHeader: { display: "flex", alignItems: "center", gap: "6px", minHeight: "28px" },
  dragHandle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "22px",
    height: "24px",
    flexShrink: 0,
    color: tokens.colorNeutralForeground3,
    cursor: "grab",
    borderRadius: tokens.borderRadiusSmall,
    ":hover": { color: tokens.colorNeutralForeground1, backgroundColor: tokens.colorNeutralBackground3 },
  },
  dragging: { opacity: 0.45 },
  entry: {
    position: "relative",
    display: "flex",
    gap: "8px",
    alignItems: "flex-start",
    flexWrap: "wrap",
    padding: "8px 10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  entryOff: { opacity: 0.6 },
  entryMain: { display: "flex", alignItems: "flex-start", gap: "8px", flex: "1 1 360px", minWidth: 0 },
  entrySide: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "4px",
    flexShrink: 0,
  },
  entryFields: { display: "flex", gap: "8px", alignItems: "flex-end", flex: "1 1 280px", minWidth: 0, flexWrap: "wrap" },
  poolField: { flex: "0 1 160px", minWidth: "120px" },
  weightField: { flex: "0 0 68px", minWidth: 0 },
  health: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexBasis: "100%",
    color: tokens.colorNeutralForeground3,
    minWidth: 0,
  },
  dropLine: {
    position: "absolute",
    left: 0,
    right: 0,
    height: "2px",
    borderRadius: "1px",
    backgroundColor: tokens.colorBrandStroke1,
    pointerEvents: "none",
    zIndex: 3,
  },
  dropLineTop: { top: "-5px" },
  dropLineBottom: { bottom: "-5px" },
});

let pkCounter = 0;
const nextPk = () => `upstream-${++pkCounter}`;
const pct = (value?: number | null) =>
  value == null ? "--" : `${(value <= 1 ? value * 100 : value).toFixed(1)}%`;

export function ModelRoute() {
  // The old standalone page redirects to the Models page, where ?route=<id>
  // opens the global route card.
  const { modelId } = useParams<{ modelId: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    navigate(`/models?route=${encodeURIComponent(modelId ?? "")}`, { replace: true });
  }, [modelId, navigate]);
  return null;
}

/** The model-route editor card. */
export function ModelRouteDialog({ modelId, onClose }: { modelId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const styles = useStyles();
  const notify = useNotify();
  const { isOwner } = useAuth();
  const overlayMode = useOverlayMode();
  const decoded = modelId;
  const routeData = useAsync<ModelWithRoute | null>(
    () => decoded ? api.get(`/api/models/${encodeURIComponent(decoded)}/route`) : Promise.resolve(null),
    [decoded],
  );
  const providers = useUpstreams();
  const health = routeData.data?.health;
  const [groups, setGroups] = useState<DraftGroup[] | null>(null);
  const [selectMode, setSelectMode] = useState<UpstreamSelectMode>("");
  const [rankAlgorithm, setRankAlgorithm] = useState<UpstreamRankAlgorithm>("");
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [allCooled, setAllCooled] = useState<UpstreamAllCooledBehavior>("");
  const [saving, setSaving] = useState(false);
  const [poolsByProvider, setPoolsByProvider] = useState<Record<number, string[]>>({});
  const loadedPools = useRef(new Set<number>());
  const [drag, setDrag] = useState<
    | { kind: "group"; pk: string }
    | { kind: "upstream"; groupPk: string; pk: string }
    | null
  >(null);
  const [drop, setDrop] = useState<{ kind: "group" | "upstream"; pk: string; side: "before" | "after" } | null>(null);

  const SELECT_MODE_LABEL: Record<"best" | "balanced" | "pinned_best" | "pinned_balanced", string> = {
    best: t("models.selectModeBest" as TK),
    balanced: t("models.selectModeBalanced" as TK),
    pinned_best: t("models.selectModePinnedBest" as TK),
    pinned_balanced: t("models.selectModePinnedBalanced" as TK),
  };
  const RANK_LABEL: Record<"weighted" | "tiered", string> = {
    weighted: t("models.rankWeighted" as TK),
    tiered: t("models.rankTiered" as TK),
  };
  const COOLED_LABEL: Record<"fail_fast" | "ignore_cooldown", string> = {
    fail_fast: t("models.cooledBehaviorFailFast" as TK),
    ignore_cooldown: t("models.cooledBehaviorIgnoreCooldown" as TK),
  };

  useEffect(() => {
    const route = routeData.data?.route;
    if (!route || groups !== null) return;
    setSelectMode(route.upstream_select_mode);
    setRankAlgorithm(route.upstream_rank_algorithm);
    setMaxAttempts(route.max_upstream_attempts);
    setAllCooled(route.upstream_all_cooled_behavior);
    const grouped = new Map<number, DraftUpstream[]>();
    for (const entry of route.upstreams ?? []) {
      const position = Math.max(0, entry.group_position ?? 0);
      const members = grouped.get(position) ?? [];
      members.push({ ...entry, pk: nextPk() });
      grouped.set(position, members);
    }
    setGroups([...grouped.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, upstreams]) => ({ pk: nextPk(), enabled: upstreams.some((u) => u.enabled) || upstreams.length === 0, upstreams })));
  }, [routeData.data, groups]);

  const dirty =
    groups != null &&
    routeData.data?.route != null &&
    (selectMode !== routeData.data.route.upstream_select_mode ||
      rankAlgorithm !== routeData.data.route.upstream_rank_algorithm ||
      maxAttempts !== routeData.data.route.max_upstream_attempts ||
      allCooled !== routeData.data.route.upstream_all_cooled_behavior ||
      JSON.stringify(
        (groups ?? []).flatMap((g, gi) =>
          g.upstreams
            .filter((u) => u.provider_id != null)
            .map(({ pk: _pk, ...u }) => ({ ...u, group_position: gi, enabled: g.enabled ? u.enabled : false })),
        ),
      ) !==
        JSON.stringify(
          routeData.data.route.upstreams?.map((u) => ({
            provider_id: u.provider_id,
            upstream_model: u.upstream_model,
            key_pool: u.key_pool,
            weight: u.weight,
            enabled: u.enabled,
            group_position: u.group_position,
            position: u.position,
          })) ?? [],
        ));

  const providerIds = useMemo(
    () => [...new Set((groups ?? []).flatMap((group) => group.upstreams).map((entry) => entry.provider_id).filter((id): id is number => id != null))],
    [groups],
  );
  useEffect(() => {
    for (const id of providerIds) {
      if (loadedPools.current.has(id)) continue;
      loadedPools.current.add(id);
      api.get<ApiKey[]>(`/api/admin/providers/${id}/keys`).then((keys) => {
        setPoolsByProvider((current) => ({
          ...current,
          [id]: [...new Set(keys.map((key) => key.pool).filter(Boolean))].sort(),
        }));
      }).catch(() => loadedPools.current.delete(id));
    }
  }, [providerIds]);

  const patchUpstream = (groupPk: string, pk: string, patch: Partial<DraftUpstream>) =>
    setGroups((current) => (current ?? []).map((group) => group.pk !== groupPk ? group : {
      ...group,
      upstreams: group.upstreams.map((entry) => entry.pk === pk ? { ...entry, ...patch } : entry),
    }));

  function addGroup() {
    setGroups((current) => [...(current ?? []), { pk: nextPk(), enabled: true, upstreams: [] }]);
  }
  function removeGroup(groupPk: string) {
    setGroups((current) => (current ?? []).filter((group) => group.pk !== groupPk));
  }
  function setGroupEnabled(groupPk: string, enabled: boolean) {
    setGroups((current) => (current ?? []).map((group) => group.pk === groupPk ? { ...group, enabled } : group));
  }

  function moveGroup(sourcePk: string, targetPk: string, side: "before" | "after") {
    setGroups((current) => {
      const list = [...(current ?? [])];
      const from = list.findIndex((g) => g.pk === sourcePk);
      if (from < 0 || sourcePk === targetPk) return list;
      const [item] = list.splice(from, 1);
      const target = list.findIndex((g) => g.pk === targetPk);
      if (target < 0) return [item, ...list];
      list.splice(side === "before" ? target : target + 1, 0, item);
      return list;
    });
  }
  function moveUpstream(groupPk: string, sourcePk: string, targetPk: string, side: "before" | "after") {
    setGroups((current) => (current ?? []).map((group) => {
      if (group.pk !== groupPk) return group;
      const list = [...group.upstreams];
      const from = list.findIndex((u) => u.pk === sourcePk);
      if (from < 0 || sourcePk === targetPk) return group;
      const [item] = list.splice(from, 1);
      const target = list.findIndex((u) => u.pk === targetPk);
      if (target < 0) return { ...group, upstreams: [item, ...list] };
      list.splice(side === "before" ? target : target + 1, 0, item);
      return { ...group, upstreams: list };
    }));
  }

  function sideOf(event: DragEvent<HTMLElement>): "before" | "after" {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  }

  function onGroupDragStart(event: DragEvent<HTMLDivElement>, pk: string) {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", pk);
    setDrag({ kind: "group", pk });
  }
  function onGroupDragOver(event: DragEvent<HTMLDivElement>, pk: string) {
    if (drag?.kind !== "group" || drag.pk === pk) return;
    event.preventDefault();
    event.stopPropagation();
    setDrop({ kind: "group", pk, side: sideOf(event) });
  }
  function onGroupDrop(event: DragEvent<HTMLDivElement>, pk: string) {
    if (drag?.kind !== "group") return;
    event.preventDefault();
    event.stopPropagation();
    const side = sideOf(event);
    if (drag.pk !== pk) moveGroup(drag.pk, pk, side);
    setDrag(null);
    setDrop(null);
  }
  function onUpstreamDragStart(event: DragEvent<HTMLDivElement>, groupPk: string, pk: string) {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", pk);
    setDrag({ kind: "upstream", groupPk, pk });
  }
  function onUpstreamDragOver(event: DragEvent<HTMLDivElement>, groupPk: string, pk: string) {
    if (drag?.kind !== "upstream" || drag.groupPk !== groupPk || drag.pk === pk) return;
    event.preventDefault();
    event.stopPropagation();
    setDrop({ kind: "upstream", pk, side: sideOf(event) });
  }
  function onUpstreamDrop(event: DragEvent<HTMLDivElement>, groupPk: string, pk: string) {
    if (drag?.kind !== "upstream") return;
    event.preventDefault();
    event.stopPropagation();
    const side = sideOf(event);
    if (drag.pk !== pk) moveUpstream(groupPk, drag.pk, pk, side);
    setDrag(null);
    setDrop(null);
  }

  function duplicateKeys(groupPosition: number, upstreams: RouteUpstream[]): Set<string> {
    const seen = new Map<string, number>();
    const dup = new Set<string>();
    for (const u of upstreams) {
      if (u.provider_id == null) continue;
      const k = `${groupPosition}|${u.provider_id}|${u.upstream_model.trim()}|${(u.key_pool ?? "").trim()}`;
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      if (n > 1) dup.add(k);
    }
    return dup;
  }

  function firstDuplicate(): { groupPosition: number; providerId: number; upstreamModel: string } | null {
    const seen = new Set<string>();
    for (const [gi, group] of (groups ?? []).entries()) {
      for (const u of group.upstreams) {
        if (u.provider_id == null) continue;
        const k = `${gi}|${u.provider_id}|${u.upstream_model.trim()}|${(u.key_pool ?? "").trim()}`;
        if (seen.has(k)) return { groupPosition: gi, providerId: u.provider_id, upstreamModel: u.upstream_model.trim() };
        seen.add(k);
      }
    }
    return null;
  }

  async function save() {
    const dup = firstDuplicate();
    if (dup) {
      notify(
        t("models.duplicateUpstream" as TK),
        t("models.layerLabel" as TK).replace("{n}", String(dup.groupPosition + 1)),
        "error",
      );
      return;
    }
    const body: Omit<Route, "id" | "exposed_model_id"> = {
      upstream_select_mode: selectMode,
      upstream_rank_algorithm: rankAlgorithm,
      max_upstream_attempts: Math.max(0, maxAttempts),
      upstream_all_cooled_behavior: allCooled,
      upstreams: (groups ?? []).flatMap((group, groupPosition) => group.upstreams
        .filter((entry) => entry.provider_id != null)
        .map(({ pk: _pk, ...entry }, position) => ({
          ...entry,
          provider_id: entry.provider_id as number,
          upstream_model: entry.upstream_model.trim(),
          key_pool: entry.key_pool.trim(),
          weight: Math.max(1, entry.weight),
          enabled: group.enabled ? entry.enabled : false,
          group_position: groupPosition,
          position,
        }))),
    };
    setSaving(true);
    try {
      await api.put(`/api/models/${encodeURIComponent(decoded)}/route`, body);
      notify(t("models.routeSaved" as TK), decoded, "success");
      onClose();
    } catch (error) {
      notify(t("common.saveFailed" as TK), error instanceof Error ? error.message : String(error), "error");
    } finally { setSaving(false); }
  }

  async function clearCooldown(upstreamId: number) {
    try {
      await api.post(`/api/models/${encodeURIComponent(decoded)}/route/upstreams/${upstreamId}/clear-cooldown`);
      notify(t("models.cooldownCleared" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.updateFailed" as TK), error instanceof Error ? error.message : String(error), "error");
    }
  }

  if (!decoded) return null;

  return (
    <FormOverlay
      open
      onClose={onClose}
      title={t("models.routeTitle" as TK).replace("{id}", decoded)}
      mode={overlayMode}
      width={780}
      dirty={dirty}
      actions={(cancel) => (
        <>
          <Button appearance="secondary" onClick={cancel}>
            {t("common.cancel" as TK)}
          </Button>
          <Button appearance="primary" icon={<SaveRegular />} disabled={saving} onClick={save} data-shortcut="save">
            {saving ? t("models.routeSaving" as TK) : t("common.save" as TK)}
          </Button>
        </>
      )}
    >
      {routeData.loading || providers.loading ? (
        <Loading />
      ) : routeData.error ? (
        <ErrorText error={routeData.error} />
      ) : providers.error ? (
        <ErrorText error={providers.error} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Text size={200} block style={{ color: tokens.colorNeutralForeground3 }}>{t("models.routeHint" as TK)}</Text>
          <div className={styles.settings}>
            <div className={styles.settingField} style={{ flex: "1 1 190px" }}>
              <Dropdown
                aria-label={t("models.upstreamSelectMode" as TK)}
                style={{ width: "100%", minWidth: 0 }}
                selectedOptions={[selectMode]}
                value={selectMode ? SELECT_MODE_LABEL[selectMode as keyof typeof SELECT_MODE_LABEL] : t("common.default" as TK)}
                onOptionSelect={(_, d) => setSelectMode((d.optionValue as UpstreamSelectMode) ?? "")}
              >
                <Option value="">{t("common.default" as TK)}</Option>
                {(["best", "balanced", "pinned_best", "pinned_balanced"] as const).map((mode) => <Option key={mode} value={mode}>{SELECT_MODE_LABEL[mode]}</Option>)}
              </Dropdown>
            </div>
            <div className={styles.settingField} style={{ flex: "1 1 150px" }}>
              <Dropdown
                aria-label={t("models.upstreamRankAlgorithm" as TK)}
                style={{ width: "100%", minWidth: 0 }}
                selectedOptions={[rankAlgorithm]}
                value={rankAlgorithm ? RANK_LABEL[rankAlgorithm as keyof typeof RANK_LABEL] : t("common.default" as TK)}
                onOptionSelect={(_, d) => setRankAlgorithm((d.optionValue as UpstreamRankAlgorithm) ?? "")}
              >
                <Option value="">{t("common.default" as TK)}</Option>
                {(["weighted", "tiered"] as const).map((algorithm) => <Option key={algorithm} value={algorithm}>{RANK_LABEL[algorithm]}</Option>)}
              </Dropdown>
            </div>
            <div className={styles.settingField} style={{ flex: "0 0 112px" }}>
              <Field label={t("models.maxUpstreamAttemptsShort" as TK)}>
                <Input type="number" min={0} style={{ width: "100%", minWidth: 0 }} value={String(maxAttempts)} onChange={(_, d) => setMaxAttempts(Math.max(0, Number(d.value) || 0))} />
              </Field>
            </div>
            <div className={styles.settingField} style={{ flex: "1 1 150px" }}>
              <Dropdown
                aria-label={t("models.allCooledBehavior" as TK)}
                style={{ width: "100%", minWidth: 0 }}
                selectedOptions={[allCooled]}
                value={allCooled ? COOLED_LABEL[allCooled as keyof typeof COOLED_LABEL] : t("common.default" as TK)}
                onOptionSelect={(_, d) => setAllCooled((d.optionValue as UpstreamAllCooledBehavior) ?? "")}
              >
                <Option value="">{t("common.default" as TK)}</Option>
                {(["fail_fast", "ignore_cooldown"] as const).map((behavior) => <Option key={behavior} value={behavior}>{COOLED_LABEL[behavior]}</Option>)}
              </Dropdown>
            </div>
          </div>

          <div className={styles.flow}>
            {(groups ?? []).map((group, groupIndex) => (
              <div
                key={group.pk}
                className={mergeClasses(styles.group, !group.enabled && styles.groupOff, drag?.kind === "group" && drag.pk === group.pk && styles.dragging)}
                onDragOver={(e) => onGroupDragOver(e, group.pk)}
                onDrop={(e) => onGroupDrop(e, group.pk)}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  if (drop?.kind === "group" && drop.pk === group.pk) setDrop(null);
                }}
              >
                {drop?.kind === "group" && drop.pk === group.pk ? (
                  <span className={mergeClasses(styles.dropLine, drop.side === "before" ? styles.dropLineTop : styles.dropLineBottom)} />
                ) : null}
                <div className={styles.groupHeader}>
                  <span
                    className={styles.dragHandle}
                    draggable
                    role="button"
                    tabIndex={-1}
                    aria-label={t("common.drag" as TK)}
                    title={t("common.drag" as TK)}
                    onDragStart={(e) => onGroupDragStart(e as unknown as DragEvent<HTMLDivElement>, group.pk)}
                    onDragEnd={() => { setDrag(null); setDrop(null); }}
                  >
                    <DragRegular />
                  </span>
                  <Checkbox
                    checked={group.enabled}
                    onChange={(_, d) => setGroupEnabled(group.pk, d.checked === true)}
                    aria-label={t("models.layerEnabled" as TK)}
                  />
                  <Text weight="semibold" style={{ flex: "0 1 auto" }}>
                    {t("models.layerLabel" as TK).replace("{n}", String(groupIndex + 1))}
                  </Text>
                  <Badge appearance="outline" color="informative" size="small">
                    {t("models.modelCount" as TK).replace("{count}", String(group.upstreams.length))}
                  </Badge>
                  <span style={{ flex: 1 }} />
                  <Tooltip content={t("common.delete" as TK)} relationship="label">
                    <Button appearance="subtle" size="small" icon={<DeleteRegular />} onClick={() => removeGroup(group.pk)} aria-label={t("common.delete" as TK)} />
                  </Tooltip>
                </div>
                {group.upstreams.map((entry) => {
                  const dups = duplicateKeys(groupIndex, group.upstreams);
                  const dupKey = entry.provider_id == null ? "" : `${groupIndex}|${entry.provider_id}|${entry.upstream_model.trim()}|${(entry.key_pool ?? "").trim()}`;
                  const isDup = dupKey !== "" && dups.has(dupKey);
                  const upstreamHealth = health?.upstreams?.find((item) => item.upstream_id === entry.id);
                  const useModelHistory = health?.sufficient_data && (health.upstreams?.length ?? 0) === 1;
                  const shownStatus = useModelHistory ? health.status : upstreamHealth?.status;
                  const shownSuccess = useModelHistory ? health.recent_success_rate : upstreamHealth?.success_rate;
                  const shownTtft = useModelHistory ? health.recent_avg_ttft_ms : upstreamHealth?.ttft_ms;
                  return (
                    <div
                      key={entry.pk}
                      className={mergeClasses(styles.entry, !(group.enabled && entry.enabled) && styles.entryOff, drag?.kind === "upstream" && drag.pk === entry.pk && styles.dragging)}
                      style={isDup ? { borderColor: tokens.colorPaletteRedBorder2 } : undefined}
                      onDragOver={(e) => onUpstreamDragOver(e, group.pk, entry.pk)}
                      onDrop={(e) => onUpstreamDrop(e, group.pk, entry.pk)}
                      onDragLeave={(e) => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        if (drop?.kind === "upstream" && drop.pk === entry.pk) setDrop(null);
                      }}
                    >
                      {drop?.kind === "upstream" && drop.pk === entry.pk ? (
                        <span className={mergeClasses(styles.dropLine, drop.side === "before" ? styles.dropLineTop : styles.dropLineBottom)} />
                      ) : null}
                      <div className={styles.entryMain}>
                        <div className={styles.entrySide}>
                          <span
                            className={styles.dragHandle}
                            draggable
                            role="button"
                            tabIndex={-1}
                            aria-label={t("common.drag" as TK)}
                            title={t("common.drag" as TK)}
                            onDragStart={(e) => onUpstreamDragStart(e as unknown as DragEvent<HTMLDivElement>, group.pk, entry.pk)}
                            onDragEnd={() => { setDrag(null); setDrop(null); }}
                          >
                            <DragRegular />
                          </span>
                          <Checkbox
                            checked={entry.enabled}
                            disabled={!group.enabled}
                            onChange={(_, d) => patchUpstream(group.pk, entry.pk, { enabled: d.checked === true })}
                            aria-label={t("common.enabled" as TK)}
                          />
                          <Tooltip content={t("common.delete" as TK)} relationship="label">
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={<DeleteRegular />}
                              aria-label={t("common.delete" as TK)}
                              onClick={() => setGroups((current) => (current ?? []).map((item) => item.pk === group.pk ? { ...item, upstreams: item.upstreams.filter((candidate) => candidate.pk !== entry.pk) } : item))}
                            />
                          </Tooltip>
                        </div>
                        <div className={styles.entryFields}>
                          <Field label={t("models.routeSearch" as TK)} style={{ flex: "1 1 220px", minWidth: 0 }}>
                            <UpstreamPicker source={providers} value={entry.provider_id ? { provider_id: entry.provider_id, upstream_model: entry.upstream_model } : null}
                              onChange={(choice) => patchUpstream(group.pk, entry.pk, {
                                provider_id: choice?.provider_id ?? null, upstream_model: choice?.upstream_model ?? "",
                                key_pool: choice?.provider_id === entry.provider_id ? entry.key_pool : "", add_extra: choice?.add_extra,
                              })} />
                          </Field>
                          <div className={styles.poolField}>
                            <Field label={t("models.routeKeyPool" as TK)}>
                              <SearchSelect label={t("models.routeKeyPoolAny" as TK)} empty={t("models.routeKeyPoolAny" as TK)} noMatch={t("upstream.noMatch" as TK)} width="content" maxWidth={180}
                                value={entry.key_pool ? [entry.key_pool] : []} options={(poolsByProvider[entry.provider_id ?? 0] ?? []).map((pool) => ({ value: pool, label: pool }))}
                                onChange={([pool]) => patchUpstream(group.pk, entry.pk, { key_pool: pool ?? "" })} />
                            </Field>
                          </div>
                          <div className={styles.weightField}>
                            <Field label={t("models.routeWeight" as TK)}>
                              <Input type="number" min={1} style={{ width: "100%", minWidth: 0 }} value={String(entry.weight)} onChange={(_, d) => patchUpstream(group.pk, entry.pk, { weight: Math.max(1, Number(d.value) || 1) })} />
                            </Field>
                          </div>
                        </div>
                      </div>
                      <div className={styles.health}>
                        <Text size={200} truncate>{shownStatus ? `${t(`models.health.${shownStatus}` as TK)} · ${t("models.successRate" as TK)} ${pct(shownSuccess)} · ${t("models.ttft" as TK)} ${shownTtft == null ? "--" : `${Math.round(shownTtft)} ms`}` : t("models.healthLearning" as TK)}</Text>
                        {upstreamHealth?.cooled_until && isOwner ? <Tooltip content={t("models.clearCooldown" as TK)} relationship="label"><Button size="small" appearance="subtle" icon={<WeatherSunnyRegular />} onClick={() => void clearCooldown(upstreamHealth.upstream_id)} aria-label={t("models.clearCooldown" as TK)} /></Tooltip> : null}
                      </div>
                    </div>
                  );
                })}
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<AddRegular />}
                  style={{ alignSelf: "flex-start" }}
                  onClick={() => setGroups((current) => (current ?? []).map((item) => item.pk === group.pk ? { ...item, upstreams: [...item.upstreams, { pk: nextPk(), provider_id: null, upstream_model: "", weight: 1, enabled: true, key_pool: "" }] } : item))}
                >
                  {t("models.routeAddEntry" as TK)}
                </Button>
              </div>
            ))}
          </div>
          <Button style={{ alignSelf: "flex-start" }} icon={<AddRegular />} onClick={addGroup}>{t("models.routeAddLayer" as TK)}</Button>
        </div>
      )}
    </FormOverlay>
  );
}
