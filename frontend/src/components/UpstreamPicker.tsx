import { Badge, Button, Input, Text, tokens } from "@fluentui/react-components";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import type { Provider } from "../api/types";
import { upstreamScore } from "../lib/upstreamSearch";
import { deriveBrand, getBrandIcon, resolveBrandKey } from "./brand_icons";
import {
  Field,
SearchSelect, useAsync,
} from "./ui";

export interface UpstreamChoice {
  provider_id: number;
  upstream_model: string;
  name?: string;
  description?: string;
  add_extra?: boolean;
}

type Candidate = UpstreamChoice & { provider: Provider; stale?: string };
interface Source { providers: Provider[]; candidates: Candidate[] }
// One provider's picker projection from the batch endpoint
// (/api/admin/providers/catalog/summaries): identity + sync state + slim models.
interface CatalogSummary {
  provider_id: number;
  provider_slug: string;
  provider_name: string;
  provider_enabled: boolean;
  settings: { enabled: boolean };
  status: { state: string; last_success_at?: string };
  anomaly: { source_changed: boolean };
  models: { upstream_model_id: string; display_name?: string; description?: string; missing?: boolean; sources: string[] }[];
}

export function useUpstreams(enabled = true) {
  return useAsync<Source>(async () => {
    if (!enabled) return { providers: [], candidates: [] };
    const [providers, summaries] = await Promise.all([
      api.get<Provider[]>("/api/admin/providers"),
      api.get<{ providers: CatalogSummary[] }>("/api/admin/providers/catalog/summaries"),
    ]);
    const byId = new Map(providers.map((p) => [p.id, p]));
    const candidates: Candidate[] = [];
    for (const catalog of summaries.providers ?? []) {
      const provider = byId.get(catalog.provider_id);
      if (!provider) continue;
      const stale = !catalog.settings.enabled || catalog.status.state !== "ok" || catalog.anomaly.source_changed;
      for (const m of catalog.models ?? []) {
        if (m.missing && !m.sources?.includes("extra")) continue;
        candidates.push({
          provider, provider_id: provider.id, upstream_model: m.upstream_model_id,
          name: m.display_name, description: m.description,
          stale: stale && m.sources?.includes("sync") ? catalog.status.last_success_at?.slice(0,10) : undefined,
        });
      }
    }
    return { providers, candidates };
  }, [enabled]);
}

function key(choice: UpstreamChoice) {
  return JSON.stringify([choice.provider_id, choice.upstream_model]);
}

export function UpstreamPicker({ value, onChange, source }: {
  value: UpstreamChoice | null;
  onChange: (value: UpstreamChoice | null) => void;
  source?: ReturnType<typeof useUpstreams>;
}) {
  const { t } = useTranslation();
  const local = useUpstreams(!source);
  const { data, loading, error } = source ?? local;
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<{provider: number | null; id: string} | null>(null);
  const results = useMemo(() => {
    const scored = (data?.candidates ?? []).map((item) => {
      const { provider, upstream_model: id } = item;
      const fields = [provider.name, provider.slug, String(provider.id), id, item.name ?? "", deriveBrand(id) ?? "", resolveBrandKey(provider.slug) ?? ""];
      return { item, score: upstreamScore(query, fields) };
    });
    const matched = scored.filter(({score}) => Number.isFinite(score)).sort((a,b) => a.score-b.score).map(({item}) => item);
    // Enabled providers first; disabled providers sit at the bottom.
    return [
      ...matched.filter((item) => item.provider.enabled),
      ...matched.filter((item) => !item.provider.enabled),
    ];
  }, [data, query]);
  const byKey = new Map(results.map((item) => [key(item),item]));
  const options: { value: string; label: string; group?: string }[] = results.map((item) => ({
    value: key(item),
    label: `${item.provider.name} / ${item.upstream_model}${item.provider.enabled ? "" : ` · ${t("upstream.disabled")}`}${item.stale ? ` · ${item.stale}` : ""}`,
    group: item.provider.enabled ? undefined : t("upstream.disabledGroup"),
  }));
  const trimmedQuery = query.trim();
  const exactMatch = trimmedQuery.length > 0 && (data?.candidates ?? []).some(
    (item) => item.upstream_model.toLowerCase() === trimmedQuery.toLowerCase(),
  );
  const canAddQuery = trimmedQuery.length > 0 && !exactMatch && Boolean(data?.providers.length);
  const ADD_QUERY = "__add_extra_query__";
  if (canAddQuery) {
    options.unshift({ value: ADD_QUERY, label: t("upstream.addQuery").replace("{query}", trimmedQuery) });
  }
  if (!query && value && !byKey.has(key(value))) {
    const provider = data?.providers.find((p) => p.id === value.provider_id);
    options.unshift({value:key(value),label:`${provider?.name ?? value.provider_id} / ${value.upstream_model}`});
  }
  const messages = { empty:t("upstream.empty"), noMatch:t("upstream.noMatch") };
  return <div style={{minWidth:0}}>
    <SearchSelect {...messages} label={t("models.routeUpstream")} remote width="content" maxWidth={360} onQuery={setQuery} loading={loading} error={error ?? undefined} options={options} value={value ? [key(value)] : []}
      onChange={([selected]) => {
        if (selected === ADD_QUERY) {
          setDraft({ provider: value?.provider_id ?? null, id: trimmedQuery });
          setQuery("");
          return;
        }
        const item = selected ? byKey.get(selected) : null;
        if (item === undefined) return;
        setDraft(null);
        onChange(item && {provider_id:item.provider_id,upstream_model:item.upstream_model,name:item.name,description:item.description});
      }} renderOption={(option) => {
        if (option.value === ADD_QUERY) {
          return <span style={{ color: tokens.colorBrandForeground1 }}>{option.label}</span>;
        }
        const item = byKey.get(option.value);
        if (!item) return option.label;
        const icon = getBrandIcon(item.provider.slug,item.upstream_model);
        return (
          <div style={{ display: "flex", alignItems: "flex-start", gap: 6, overflowWrap: "anywhere" }}>
            {icon ? (
              <svg
                width={16}
                height={16}
                viewBox="0 0 24 24"
                aria-hidden
                style={{ flexShrink: 0, marginTop: 2 }}
              >
                <path fill="currentColor" d={icon.path} />
              </svg>
            ) : null}
            <div style={{ minWidth: 0 }}>
              <div>
                {item.provider.name}{" "}
                <span style={{ color: tokens.colorNeutralForeground3 }}>/</span>{" "}
                {item.upstream_model}{" "}
                {item.provider.enabled ? null : (
                  <Badge size="small" appearance="tint" color="subtle">
                    {t("upstream.disabled")}
                  </Badge>
                )}{" "}
                {item.stale ? (
                  <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                    {item.stale}
                  </Text>
                ) : null}
              </div>
              {item.name ? (
                <Text block style={{ color: tokens.colorNeutralForeground3 }}>
                  {item.name}
                </Text>
              ) : null}
            </div>
          </div>
        );
      }}/>
    <div style={{display:draft?"grid":"none",gap:tokens.spacingVerticalS}}>
      <SearchSelect {...messages} label={t("models.routeProvider")} width="content" maxWidth={320} options={(data?.providers??[]).map(p=>({label:p.name,value:String(p.id),keywords:[p.slug]}))} value={draft?.provider?[String(draft.provider)]:[]} onChange={([id])=>setDraft(d=>d&&{...d,provider:id?Number(id):null})}/>
      <Field label={t("models.routeUpstream")} hint={t("upstream.deferred")}><Input value={draft?.id??""} onChange={(_,d)=>setDraft(current=>current&&{...current,id:d.value})}/></Field>
      <div><Button type="button" disabled={!draft?.provider||!draft.id.trim()} onClick={()=>{
        if (!draft?.provider || !draft.id.trim()) return;
        const choice={provider_id:draft.provider,upstream_model:draft.id.trim()};
        onChange({...choice,add_extra:!data?.candidates.some(c=>key(c)===key(choice))});setDraft(null);
      }}>{t("common.confirm")}</Button><Button type="button" onClick={()=>setDraft(null)}>{t("common.cancel")}</Button></div>
    </div>
  </div>;
}
