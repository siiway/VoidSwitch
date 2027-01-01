import {
  Button,
  Checkbox,
  Dropdown,
  Input,
  Option,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowUpRegular,
  DeleteRegular,
  SaveRegular,
  WeatherSunnyRegular,
} from "@fluentui/react-icons";
import { useEffect, useMemo, useRef, useState } from "react";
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
ErrorText, FormOverlay, Loading, SearchSelect, useAsync, useNotify,
} from "../components/ui";
import { UpstreamPicker, useUpstreams } from "../components/UpstreamPicker";
import type { Translations } from "../i18n/locales/en";
import { useOverlayMode } from "../lib/prefs";

type TK = keyof Translations;
type DraftUpstream = RouteUpstream & { pk: string };
type DraftGroup = { pk: string; upstreams: DraftUpstream[] };

const useStyles = makeStyles({
  flow: { display: "flex", flexDirection: "column", gap: "10px" },
  settings: {
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
    padding: "16px",
    marginBottom: "16px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  group: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground2,
  },
  groupHeader: { display: "flex", alignItems: "center", gap: "8px" },
  entry: {
    display: "flex",
    gap: "8px",
    alignItems: "flex-end",
    flexWrap: "wrap",
    padding: "12px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  health: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexBasis: "100%",
    color: tokens.colorNeutralForeground3,
  },
});

let pkCounter = 0;
const nextPk = () => `upstream-${++pkCounter}`;
const pct = (value?: number | null) =>
  value == null ? "--" : `${(value <= 1 ? value * 100 : value).toFixed(1)}%`;

export function ModelRoute() {
  // A thin shim: the route page is gone — opening /models/:id/route now redirects
  // to /models?route=<id> and the dialog opens there. This component is kept only
  // so the old URL still resolves during the redirect.
  const { modelId } = useParams<{ modelId: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    navigate(`/models?route=${encodeURIComponent(modelId ?? "")}`, { replace: true });
  }, [modelId, navigate]);
  return null;
}

/** The model-route editor, rendered as a dialog on the Models page. */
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
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [allCooled, setAllCooled] = useState<UpstreamAllCooledBehavior>("");
  const [saving, setSaving] = useState(false);
  const [poolsByProvider, setPoolsByProvider] = useState<Record<number, string[]>>({});
  const loadedPools = useRef(new Set<number>());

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
      .map(([, upstreams]) => ({ pk: nextPk(), upstreams })));
  }, [routeData.data, groups]);

  // The form is dirty once any editable field differs from the route as loaded.
  const dirty =
    groups != null &&
    routeData.data?.route != null &&
    (selectMode !== routeData.data.route.upstream_select_mode ||
      rankAlgorithm !== routeData.data.route.upstream_rank_algorithm ||
      maxAttempts !== routeData.data.route.max_upstream_attempts ||
      allCooled !== routeData.data.route.upstream_all_cooled_behavior ||
      JSON.stringify(
        (groups ?? []).map((g) =>
          g.upstreams
            .filter((u) => u.provider_id != null)
            .map(({ pk: _pk, ...u }) => u),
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
  const moveUpstream = (groupPk: string, index: number, direction: -1 | 1) => setGroups((current) => (current ?? []).map((group) => {
    if (group.pk !== groupPk) return group;
    const next = [...group.upstreams];
    const target = index + direction;
    if (target < 0 || target >= next.length) return group;
    [next[index], next[target]] = [next[target], next[index]];
    return { ...group, upstreams: next };
  }));
  const moveGroup = (index: number, direction: -1 | 1) => setGroups((current) => {
    const next = [...(current ?? [])];
    const target = index + direction;
    if (target < 0 || target >= next.length) return next;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  async function save() {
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
      width={760}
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
        <Field label={t("models.upstreamSelectMode" as TK)}>
          <Dropdown selectedOptions={[selectMode]} value={selectMode || t("common.default" as TK)} onOptionSelect={(_, d) => setSelectMode((d.optionValue as UpstreamSelectMode) ?? "")}>
            <Option value="">{t("common.default" as TK)}</Option>
            {(["best", "balanced", "pinned_best", "pinned_balanced"] as const).map((mode) => <Option key={mode} value={mode}>{SELECT_MODE_LABEL[mode]}</Option>)}
          </Dropdown>
        </Field>
        <Field label={t("models.upstreamRankAlgorithm" as TK)}>
          <Dropdown selectedOptions={[rankAlgorithm]} value={rankAlgorithm || t("common.default" as TK)} onOptionSelect={(_, d) => setRankAlgorithm((d.optionValue as UpstreamRankAlgorithm) ?? "")}>
            <Option value="">{t("common.default" as TK)}</Option>
            {(["weighted", "tiered"] as const).map((algorithm) => <Option key={algorithm} value={algorithm}>{RANK_LABEL[algorithm]}</Option>)}
          </Dropdown>
        </Field>
        <Field label={t("models.maxUpstreamAttempts" as TK)}><Input type="number" min={0} value={String(maxAttempts)} onChange={(_, d) => setMaxAttempts(Math.max(0, Number(d.value) || 0))} /></Field>
        <Field label={t("models.allCooledBehavior" as TK)}>
          <Dropdown selectedOptions={[allCooled]} value={allCooled || t("common.default" as TK)} onOptionSelect={(_, d) => setAllCooled((d.optionValue as UpstreamAllCooledBehavior) ?? "")}>
            <Option value="">{t("common.default" as TK)}</Option>
            {(["fail_fast", "ignore_cooldown"] as const).map((behavior) => <Option key={behavior} value={behavior}>{COOLED_LABEL[behavior]}</Option>)}
          </Dropdown>
        </Field>
      </div>
      <div className={styles.flow}>
        {(groups ?? []).map((group, groupIndex) => <div key={group.pk} className={styles.group}>
          <div className={styles.groupHeader}>
            <Text weight="semibold">{t("models.layerLabel" as TK).replace("{n}", String(groupIndex + 1))}</Text>
            <span style={{ flex: 1 }} />
            <Tooltip content={t("common.up" as TK)} relationship="label"><Button appearance="subtle" icon={<ArrowUpRegular />} disabled={groupIndex === 0} onClick={() => moveGroup(groupIndex, -1)} aria-label={t("common.up" as TK)} /></Tooltip>
            <Tooltip content={t("common.down" as TK)} relationship="label"><Button appearance="subtle" icon={<ArrowDownRegular />} disabled={groupIndex === (groups?.length ?? 0) - 1} onClick={() => moveGroup(groupIndex, 1)} aria-label={t("common.down" as TK)} /></Tooltip>
            <Tooltip content={t("common.delete" as TK)} relationship="label"><Button appearance="subtle" icon={<DeleteRegular />} onClick={() => setGroups((current) => (current ?? []).filter((item) => item.pk !== group.pk))} aria-label={t("common.delete" as TK)} /></Tooltip>
          </div>
          {group.upstreams.map((entry, index) => {
          const upstreamHealth = health?.upstreams?.find((item) => item.upstream_id === entry.id);
          const useModelHistory = health?.sufficient_data && (health.upstreams?.length ?? 0) === 1;
          const shownStatus = useModelHistory ? health.status : upstreamHealth?.status;
          const shownSuccess = useModelHistory
            ? health.recent_success_rate
            : upstreamHealth?.success_rate;
          const shownTtft = useModelHistory ? health.recent_avg_ttft_ms : upstreamHealth?.ttft_ms;
          return (
            <div key={entry.pk} className={styles.entry}>
              <Checkbox checked={entry.enabled} onChange={(_, d) => patchUpstream(group.pk, entry.pk, { enabled: d.checked === true })} aria-label={t("common.enabled" as TK)} />
              <Field label={t("models.routeSearch" as TK)} style={{ flex: "1 1 360px" }}>
                <UpstreamPicker source={providers} value={entry.provider_id ? { provider_id: entry.provider_id, upstream_model: entry.upstream_model } : null}
                  onChange={(choice) => patchUpstream(group.pk, entry.pk, {
                    provider_id: choice?.provider_id ?? null, upstream_model: choice?.upstream_model ?? "",
                    key_pool: choice?.provider_id === entry.provider_id ? entry.key_pool : "", add_extra: choice?.add_extra,
                  })} />
              </Field>
              <Field label={t("models.routeKeyPool" as TK)}>
                <SearchSelect label={t("models.routeKeyPoolAny" as TK)} empty={t("models.routeKeyPoolAny" as TK)} noMatch={t("upstream.noMatch" as TK)}
                  value={entry.key_pool ? [entry.key_pool] : []} options={(poolsByProvider[entry.provider_id ?? 0] ?? []).map((pool) => ({ value: pool, label: pool }))}
                  onChange={([pool]) => patchUpstream(group.pk, entry.pk, { key_pool: pool ?? "" })} />
              </Field>
              <Field label={t("models.routeWeight" as TK)}><Input type="number" min={1} style={{ width: 72 }} value={String(entry.weight)} onChange={(_, d) => patchUpstream(group.pk, entry.pk, { weight: Math.max(1, Number(d.value) || 1) })} /></Field>
              <Tooltip content={t("common.up" as TK)} relationship="label"><Button appearance="subtle" icon={<ArrowUpRegular />} disabled={index === 0} onClick={() => moveUpstream(group.pk, index, -1)} aria-label={t("common.up" as TK)} /></Tooltip>
              <Tooltip content={t("common.down" as TK)} relationship="label"><Button appearance="subtle" icon={<ArrowDownRegular />} disabled={index === group.upstreams.length - 1} onClick={() => moveUpstream(group.pk, index, 1)} aria-label={t("common.down" as TK)} /></Tooltip>
              <Tooltip content={t("common.delete" as TK)} relationship="label"><Button appearance="subtle" icon={<DeleteRegular />} onClick={() => setGroups((current) => (current ?? []).map((item) => item.pk === group.pk ? { ...item, upstreams: item.upstreams.filter((candidate) => candidate.pk !== entry.pk) } : item))} aria-label={t("common.delete" as TK)} /></Tooltip>
              <div className={styles.health}>
                <Text size={200}>{shownStatus ? `${t(`models.health.${shownStatus}` as TK)} · ${t("models.successRate" as TK)} ${pct(shownSuccess)} · ${t("models.ttft" as TK)} ${shownTtft == null ? "--" : `${Math.round(shownTtft)} ms`}` : t("models.healthLearning" as TK)}</Text>
                {upstreamHealth?.cooled_until && isOwner ? <Tooltip content={t("models.clearCooldown" as TK)} relationship="label"><Button size="small" appearance="subtle" icon={<WeatherSunnyRegular />} onClick={() => void clearCooldown(upstreamHealth.upstream_id)} aria-label={t("models.clearCooldown" as TK)} /></Tooltip> : null}
              </div>
            </div>
          );
          })}
          <Button icon={<AddRegular />} onClick={() => setGroups((current) => (current ?? []).map((item) => item.pk === group.pk ? { ...item, upstreams: [...item.upstreams, { pk: nextPk(), provider_id: null, upstream_model: "", weight: 1, enabled: true, key_pool: "" }] } : item))}>{t("models.routeAddEntry" as TK)}</Button>
        </div>)}
      </div>
      <Button style={{ marginTop: 16 }} icon={<AddRegular />} onClick={() => setGroups((current) => [...(current ?? []), { pk: nextPk(), upstreams: [] }])}>{t("models.routeAddLayer" as TK)}</Button>
        </div>
      )}
    </FormOverlay>
  );
}
