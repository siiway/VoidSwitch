// Shared model-form pieces: the edit/create draft shapes, the pure helpers
// that parse and serialise their fields, the brand icon, and the models.dev
// lookup section. Used by the Models page (create + batch) and the global
// model cards (edit / detail / access) mounted by the Layout.

import { Button, Input, Spinner, Text, tokens } from "@fluentui/react-components";
import {
  ArrowSyncRegular,
  ChevronDownRegular,
  ChevronRightRegular,
} from "@fluentui/react-icons";
import JSON5 from "json5";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import type { ModelEntry, ModelsDevSearchResult } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { getBrandIcon, resolveBrandKey } from "./brand_icons";
import { Field, useNotify } from "./ui";
import type { UpstreamChoice } from "./UpstreamPicker";



export function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <Text size={200} weight="semibold" style={{ color: tokens.colorNeutralForeground3 }}>
        {label}
      </Text>
      <Text size={200} style={{ wordBreak: "break-all" }}>
        {value}
      </Text>
    </>
  );
}

export interface EditState {
  model_id: string;
  display_name: string;
  description: string;
  enabled: boolean;
  config: string;
  config_v2: string;
  limit_context: string;
  limit_input: string;
  limit_output: string;
  reasoning: boolean;
  capabilities: {
    text: boolean;
    image: boolean;
    audio: boolean;
    tool: boolean;
  };
  modalities_input: string;
  modalities_output: string;
  models_dev_id: string;
  category_id: string;
  brand: string;
}

export interface CreateState {
  model_id: string;
  display_name: string;
  description: string;
  enabled: boolean;
  upstream: UpstreamChoice | null;
  // True once the user picked an upstream or chose to skip it: the manual
  // fields stay visible from then on, even if the upstream is later cleared.
  formOpen: boolean;
  upstreamSkipped: boolean;
  category_id: string;
  config: string;
  config_v2: string;
  limit_context: string;
  limit_input: string;
  limit_output: string;
  reasoning: boolean;
  capabilities: EditState["capabilities"];
  modalities_input: string;
  modalities_output: string;
  models_dev_id: string;
  brand: string;
}

export type BatchEnabled = "unchanged" | "enabled" | "disabled";

// The capability flags a model can declare. These drive the card badges and the
// capability filter, so both stay in sync with the edit form.
export const MODEL_CAPABILITIES = ["text", "image", "audio", "tool"] as const;

export function prettyJson(value: unknown): string {
  if (!value || (typeof value === "object" && Object.keys(value).length === 0)) {
    return "";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

export function parseConfig(text: string): Record<string, unknown> | "INVALID" {
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON5.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return "INVALID";
  } catch {
    return "INVALID";
  }
}

export function modalityList(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(", ");
  if (typeof value === "string") return value;
  return "";
}

export function parseModalities(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function intOrEmpty(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isNaN(n) ? null : Math.max(0, Math.floor(n));
}

export function relativeHealthTime(value: string, t: (key: string) => string): string {
  const seconds = Math.max(1, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 3600) {
    return t("models.minutes").replace("{n}", String(Math.max(1, Math.round(seconds / 60))));
  }
  if (seconds < 86400) {
    return t("models.hours").replace("{n}", String(Math.max(1, Math.round(seconds / 3600))));
  }
  return t("models.days").replace("{n}", String(Math.max(1, Math.round(seconds / 86400))));
}

// Brand-aware title-casing for the display-name placeholder, e.g.
// "claude-fable-5" -> "Claude Fable 5", "deepseek-v4-flash" -> "DeepSeek v4 Flash".
const BRAND_TITLES: Record<string, string> = {
  deepseek: "DeepSeek",
  openai: "OpenAI",
  gpt: "GPT",
  claude: "Claude",
  anthropic: "Anthropic",
  gemini: "Gemini",
  google: "Google",
  qwen: "Qwen",
  kimi: "Kimi",
  moonshot: "Moonshot",
  glm: "GLM",
  zhipu: "Zhipu",
  grok: "Grok",
  mistral: "Mistral",
  llama: "Llama",
  meta: "Meta",
  minimax: "MiniMax",
  sensenova: "SenseNova",
  doubao: "Doubao",
  step: "Step",
  yi: "Yi",
};

function titleWord(w: string): string {
  if (!w) return w;
  const lower = w.toLowerCase();
  if (BRAND_TITLES[lower]) return BRAND_TITLES[lower];
  if (/^\d+$/.test(w)) return w;
  // version-like token (letter + digits), e.g. "v4" — keep lowercase
  if (/^[a-z]\d+$/.test(lower) && lower.length <= 4) return lower;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function displayNamePlaceholder(modelId: string): string {
  return modelId
    .split(/[-_]+/)
    .filter((part) => part.length > 0)
    .map(titleWord)
    .join(" ");
}

export function providerSlugOf(m: ModelEntry): string {
  // The backend names the passthrough provider explicitly; a passthrough id is
  // also "<provider-slug>/<exposed-id>". ``category_slug`` is the model's real
  // category and must never be read as a provider slug.
  if (m.provider_slug) return m.provider_slug;
  const id = m.model_id ?? "";
  const slash = id.indexOf("/");
  if (slash > 0) return id.slice(0, slash);
  if (m.category_slug) return m.category_slug;
  const u = (m.upstreams ?? [])[0];
  if (u) {
    const s = u.indexOf("/");
    return s > 0 ? u.slice(0, s) : u;
  }
  return "";
}

export function providerNameOf(m: ModelEntry): string {
  if (m.provider_name) return m.provider_name;
  return providerSlugOf(m);
}

// Auto-fill an edit form from a models.dev model entry (leave existing values
// alone; only fill what's empty/unset).
export function applyModelsDev<T extends EditState | CreateState>(
  f: T,
  entry: Record<string, unknown>,
): T {
  const id = String(entry.id ?? "");
  const provider = String(entry.provider ?? "");
  const fullId = provider ? `${provider}/${id}` : id;
  const name = String(entry.name ?? "");
  const desc = String(entry.description ?? "");
  const limit = (entry.limit ?? {}) as Record<string, unknown>;
  const mods = (entry.modalities ?? {}) as { input?: unknown; output?: unknown };
  const inList = Array.isArray(mods.input) ? (mods.input as string[]) : [];
  const outList = Array.isArray(mods.output) ? (mods.output as string[]) : [];
  const family = String(entry.family ?? "");
  const brand = resolveBrandKey(family || provider) ?? resolveBrandKey(provider);

  return {
    ...f,
    models_dev_id: fullId,
    display_name: f.display_name || name,
    description: f.description || desc,
    limit_context: f.limit_context || (limit.context != null ? String(limit.context) : ""),
    limit_input: f.limit_input || (limit.input != null ? String(limit.input) : ""),
    limit_output: f.limit_output || (limit.output != null ? String(limit.output) : ""),
    modalities_input: f.modalities_input || inList.join(", "),
    modalities_output: f.modalities_output || outList.join(", "),
    reasoning: f.reasoning || entry.reasoning === true,
    capabilities: {
      text: f.capabilities.text || outList.includes("text") || inList.includes("text"),
      image: f.capabilities.image || outList.includes("image") || inList.includes("image"),
      audio: f.capabilities.audio || outList.includes("audio") || inList.includes("audio"),
      tool: f.capabilities.tool || entry.tool_call === true,
    },
    brand: f.brand || brand || "",
  } as T;
}

export function BrandIcon({ brand, modelId }: { brand?: string | null; modelId: string }) {
  const icon = getBrandIcon(brand, modelId);
  if (icon) {
    return (
      <svg
        viewBox="0 0 24 24"
        width={24}
        height={24}
        role="img"
        aria-hidden="true"
        style={{
          flexShrink: 0,
          fill: "currentColor",
          color: tokens.colorNeutralForeground1,
        }}
      >
        <path d={icon.path} />
      </svg>
    );
  }
  // No brand/icon: fall back to the first letter of the model name.
  const nameToken = modelId.split(/[/-]+/).pop() ?? modelId;
  const firstLetter = (nameToken.charAt(0) || "?").toUpperCase();
  return (
    <span
      style={{
        width: 24,
        height: 24,
        flexShrink: 0,
        borderRadius: tokens.borderRadiusMedium,
        background: tokens.colorNeutralBackground3,
        color: tokens.colorNeutralForeground3,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 13,
        fontWeight: 700,
        fontFamily: "system-ui, sans-serif",
      }}
    >
      {firstLetter}
    </span>
  );
}


export function normalizeModelKey(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^\/+|\/+$/g, "");
}

// Auto-search input: drop an org/aggregator prefix ("deepseek-v4-pro" from
// "deepseek/deepseek-v4-pro") so the registry lookup still finds the model, but
// keep the full token otherwise.
export function modelsDevSearchTerm(value: string): string {
  const key = normalizeModelKey(value);
  const slash = key.lastIndexOf("/");
  const tail = slash >= 0 ? key.slice(slash + 1) : key;
  return tail || key;
}

export function ModelsDevSection({
  modelsDevId,
  autoSearchQuery,
  onPick,
}: {
  modelsDevId: string;
  autoSearchQuery?: string;
  onPick: (entry: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Record<string, unknown>[]>([]);
  const [searching, setSearching] = useState(false);
  const [syncingMd, setSyncingMd] = useState(false);
  const [devSectionOpen, setDevSectionOpen] = useState(false);
  const reqSeq = useRef(0);

  function fullIdOf(entry: Record<string, unknown>): string {
    const id = String(entry.id ?? "");
    const provider = String(entry.provider ?? "");
    return provider ? `${provider}/${id}` : id;
  }

  function label(entry: Record<string, unknown>): string {
    return String(entry.name ?? entry.id ?? "");
  }

  // Stable order: registry relevance is kept, ties broken by full id so the
  // list never reshuffles between renders or re-searches.
  function ordered(list: Record<string, unknown>[]): Record<string, unknown>[] {
    return [...list].sort((a, b) => fullIdOf(a).localeCompare(fullIdOf(b)));
  }

  async function runSearch(query: string): Promise<Record<string, unknown>[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const seq = ++reqSeq.current;
    setSearching(true);
    try {
      const r = await api.get<ModelsDevSearchResult>(
        "/api/models/models-dev/search",
        { q: trimmed },
      );
      // A newer search superseded this one: discard the stale response so it
      // never overwrites the draft or a fresher result set.
      if (seq !== reqSeq.current) return [];
      const list = ordered(r.results ?? []);
      setResults(list);
      return list;
    } catch (e) {
      if (seq === reqSeq.current) {
        notify(
          t("models.modelsDevSearchFailed" as TK),
          e instanceof Error ? e.message : String(e),
          "error",
        );
      }
      return [];
    } finally {
      if (seq === reqSeq.current) setSearching(false);
    }
  }

  function search() {
    void runSearch(q);
  }

  // Run the automatic search once, when the form first has a candidate id. Only
  // an unambiguous exact hit fills blank fields; a fuzzy hit stays for manual
  // selection so nothing is silently guessed.
  useEffect(() => {
    const term = (autoSearchQuery ?? "").trim();
    if (!term) return;
    const wanted = normalizeModelKey(term);
    const primary = modelsDevSearchTerm(term);
    const timer = window.setTimeout(() => {
      setQ(primary);
      void runSearch(primary).then((list) => {
        const full = list.filter((entry) => normalizeModelKey(fullIdOf(entry)) === wanted);
        const exact = full.length ? full : list.filter((entry) => normalizeModelKey(String(entry.id ?? "")) === primary);
        if (exact.length === 1 && !modelsDevId) onPick(exact[0]);
      });
    }, 300);
    return () => { window.clearTimeout(timer); reqSeq.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSearchQuery]);

  async function syncMd() {
    setSyncingMd(true);
    try {
      const r = await api.post<{ synced: number }>("/api/models/models-dev/sync");
      notify(
        t("models.modelsDevSynced" as TK),
        t("models.modelsDevSyncedDetail" as TK).replace(
          "{count}",
          String(r.synced),
        ),
        "success",
      );
    } catch (e) {
      notify(
        t("models.modelsDevSearchFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSyncingMd(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
      <Button
        appearance="subtle"
        icon={devSectionOpen ? <ChevronDownRegular /> : <ChevronRightRegular />}
        onClick={() => setDevSectionOpen((v) => !v)}
        style={{
          justifyContent: "flex-start",
          padding: "8px 12px",
          fontWeight: 600,
          color: tokens.colorNeutralForeground1,
          flexWrap: "wrap",
          overflowWrap: "anywhere",
        }}
      >
        {t("models.modelsDevTitle" as TK)}
        {modelsDevId ? (
          <Text
            size={200}
            style={{ color: tokens.colorNeutralForeground3, marginLeft: 8 }}
          >
            {modelsDevId}
          </Text>
        ) : null}
      </Button>
      <div
        style={{
          display: devSectionOpen ? "flex" : "none",
          border: `1px solid ${tokens.colorNeutralStroke2}`,
          borderRadius: tokens.borderRadiusLarge,
          padding: 12,
          flexDirection: "column",
          gap: 8,
          background: tokens.colorNeutralBackground2,
        }}
      >
        {modelsDevId ? (
          <Field label={t("models.modelsDevLinked" as TK)}>
            <Input readOnly value={modelsDevId} />
          </Field>
        ) : null}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Input
            placeholder={t("models.modelsDevSearch" as TK)}
            value={q}
            style={{ flex: "1 1 160px", minWidth: 0 }}
            onChange={(_, d) => setQ(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") search();
            }}
          />
          <Button disabled={searching || !q.trim()} onClick={search}>
            {searching ? <Spinner size="tiny" /> : t("models.modelsDevSearchBtn" as TK)}
          </Button>
          <Button
            disabled={syncingMd}
            onClick={syncMd}
            icon={syncingMd ? <Spinner size="tiny" /> : <ArrowSyncRegular />}
          >
            {syncingMd
              ? t("models.modelsDevSyncing" as TK)
              : t("models.modelsDevSync" as TK)}
          </Button>
        </div>
        {results.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              maxHeight: 200,
              overflowY: "auto",
            }}
          >
            {results.map((entry, i) => {
              const fullId = fullIdOf(entry);
              const selected = fullId === modelsDevId;
              return (
                <div
                  key={fullId || i}
                  style={{
                    display: "flex",
                    gap: 8,
                    alignItems: "center",
                    justifyContent: "space-between",
                    border: `1px solid ${tokens.colorNeutralStroke2}`,
                    borderRadius: tokens.borderRadiusMedium,
                    padding: "6px 8px",
                    background: tokens.colorNeutralBackground1,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {label(entry)}
                    </div>
                    <Text size={100} style={{ color: tokens.colorNeutralForeground3, overflowWrap: "anywhere" }}>
                      {fullId}
                      {entry.provider_name ? ` · ${String(entry.provider_name)}` : ""}
                    </Text>
                  </div>
                  <Button
                    size="small"
                    appearance={selected ? "primary" : "subtle"}
                    onClick={() => onPick(entry)}
                    title={t("models.modelsDevAutoFill" as TK)}
                  >
                    {selected
                      ? t("models.modelsDevSelected" as TK)
                      : t("models.modelsDevUse" as TK)}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}