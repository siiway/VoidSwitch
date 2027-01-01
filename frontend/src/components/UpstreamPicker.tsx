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
interface Catalog {
  models: { upstream_model_id: string; display_name?: string; description?: string; missing?: boolean; sources: string[] }[];
  settings: { enabled: boolean };
  status: { state: string; last_success_at?: string };
  anomaly: { source_changed: boolean };
}

export function useUpstreams(enabled = true) {
  return useAsync<Source>(async () => {
    if (!enabled) return { providers: [], candidates: [] };
    const providers = await api.get<Provider[]>("/api/admin/providers");
    const rows: Candidate[][] = [];
    let cursor = 0;
    await Promise.all(Array.from({length:Math.min(4,providers.length)}, async () => {
      while (cursor < providers.length) {
        const i = cursor++;
        const provider = providers[i];
        const catalog = await api.get<Catalog>(`/api/admin/providers/${provider.id}/catalog`);
        const stale = !catalog.settings.enabled || catalog.status.state !== "ok" || catalog.anomaly.source_changed;
        rows[i] = catalog.models.filter(m => !m.missing || m.sources?.includes("extra")).map(m => ({
          provider, provider_id: provider.id, upstream_model: m.upstream_model_id,
          name: m.display_name, description: m.description,
          stale: stale && m.sources?.includes("sync") ? catalog.status.last_success_at?.slice(0,10) : undefined,
        }));
      }
    }));
    return { providers, candidates: rows.flat() };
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
  if (!query && value && !byKey.has(key(value))) {
    const provider = data?.providers.find((p) => p.id === value.provider_id);
    options.unshift({value:key(value),label:`${provider?.name ?? value.provider_id} / ${value.upstream_model}`});
  }
  const messages = { empty:t("upstream.empty"), noMatch:t("upstream.noMatch") };
  return <div style={{minWidth:0}}>
    <SearchSelect {...messages} label={t("models.routeUpstream")} remote onQuery={setQuery} loading={loading} error={error ?? undefined} options={options} value={value ? [key(value)] : []}
      onChange={([selected]) => {
        const item = selected ? byKey.get(selected) : null;
        if (item === undefined) return;
        setDraft(null);
        onChange(item && {provider_id:item.provider_id,upstream_model:item.upstream_model,name:item.name,description:item.description});
      }} renderOption={(option) => {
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
    <Button type="button" appearance="subtle" disabled={!data?.providers.length} onMouseDown={e=>e.preventDefault()} onClick={()=>setDraft({provider:value?.provider_id??null,id:query.trim()})}>{t("upstream.add")}</Button>
    <div style={{display:draft?"grid":"none",gap:tokens.spacingVerticalS}}>
      <SearchSelect {...messages} label={t("models.routeProvider")} options={(data?.providers??[]).map(p=>({label:p.name,value:String(p.id),keywords:[p.slug]}))} value={draft?.provider?[String(draft.provider)]:[]} onChange={([id])=>setDraft(d=>d&&{...d,provider:id?Number(id):null})}/>
      <Field label={t("models.routeUpstream")} hint={t("upstream.deferred")}><Input value={draft?.id??""} onChange={(_,d)=>setDraft(current=>current&&{...current,id:d.value})}/></Field>
      <div><Button type="button" disabled={!draft?.provider||!draft.id.trim()} onClick={()=>{
        if (!draft?.provider || !draft.id.trim()) return;
        const choice={provider_id:draft.provider,upstream_model:draft.id.trim()};
        onChange({...choice,add_extra:!data?.candidates.some(c=>key(c)===key(choice))});setDraft(null);
      }}>{t("common.confirm")}</Button><Button type="button" onClick={()=>setDraft(null)}>{t("common.cancel")}</Button></div>
    </div>
  </div>;
}
