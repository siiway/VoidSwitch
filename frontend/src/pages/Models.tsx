import {
  Badge,
  Button,
  Checkbox,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogTitle,
  Dropdown,
  Input,
  Option,
  Spinner,
  Switch,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowRoutingRegular,
  ArrowSyncRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  EditRegular,
  FolderAddRegular,
  PeopleTeamRegular,
  SearchRegular,
  StackRegular,
} from "@fluentui/react-icons";
import JSON5 from "json5";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api } from "../api/client";
import { useSiteConfig } from "../site/SiteConfigContext";
import { useAuth } from "../auth/AuthContext";
import type {
  ModelCategory,
  ModelDetailResponse,
  ModelEntry,
  ModelsDevSearchResult,
  RoleGroup,
} from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { BRAND_KEYS, getBrandIcon, resolveBrandKey } from "../components/brand_icons";
import { UpstreamPicker, useUpstreams } from "../components/UpstreamPicker";
import type { UpstreamChoice } from "../components/UpstreamPicker";
import { ModelRouteDialog } from "./ModelRoute";
import {
  Field,
EmptyState,
  ErrorText,
  FormOverlay,
  PreferenceDialog,
  PreferenceSurface as DialogSurface,
  Loading,
  MultiSelectFilter,
  PageHeader,
  SearchSelect,
  openRowActions,
  type RowAction,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";
import { queryEnum, queryStrings, useQuerySearch, useQueryState } from "../lib/queryState";
import { useOverlayMode } from "../lib/prefs";

const useStyles = makeStyles({
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    marginBottom: "16px",
    flexWrap: "wrap",
  },
  search: { flex: "1 1 240px", maxWidth: "360px" },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
    gap: "14px",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    ...shorthands.padding("16px"),
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
    transition: "box-shadow 0.15s",
    cursor: "pointer",
    ":hover": {
      borderTopColor: tokens.colorNeutralForeground1,
      borderRightColor: tokens.colorNeutralForeground1,
      borderBottomColor: tokens.colorNeutralForeground1,
      borderLeftColor: tokens.colorNeutralForeground1,
    },
  },
  cardHidden: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    ...shorthands.padding("16px"),
    opacity: 0.55,
    cursor: "pointer",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
  },
  modelId: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    wordBreak: "break-all",
  },
  desc: {
    color: tokens.colorNeutralForeground2,
    minHeight: "18px",
    whiteSpace: "pre-line",
  },
  badges: { display: "flex", flexWrap: "wrap", gap: "6px", minWidth: 0 },
  badge: { maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  actions: { display: "flex", gap: "4px" },
  dim: { color: tokens.colorNeutralForeground3 },
  // Limits / modalities sit in equal-width columns so the numeric inputs line
  // up instead of drifting to their content width.
  limits: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(140px, 100%), 1fr))",
    gap: "12px",
    "& > *": { minWidth: 0 },
    "& .fui-Input": { minWidth: 0, maxWidth: "100%", boxSizing: "border-box" },
  },
});

interface EditState {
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

interface CreateState {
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

type BatchEnabled = "unchanged" | "enabled" | "disabled";

// The capability flags a model can declare. These drive the card badges and the
// capability filter, so both stay in sync with the edit form.
const MODEL_CAPABILITIES = ["text", "image", "audio", "tool"] as const;
type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

// Which field(s) the catalog search box matches against.
type SearchField = "all" | "id" | "name" | "description";

function prettyJson(value: unknown): string {
  if (!value || (typeof value === "object" && Object.keys(value).length === 0)) {
    return "";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function parseConfig(text: string): Record<string, unknown> | "INVALID" {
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

function modalityList(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(", ");
  if (typeof value === "string") return value;
  return "";
}

function parseModalities(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function intOrEmpty(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isNaN(n) ? null : Math.max(0, Math.floor(n));
}

function relativeHealthTime(value: string, t: (key: string) => string): string {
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

function providerSlugOf(m: ModelEntry): string {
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

function providerNameOf(m: ModelEntry): string {
  if (m.provider_name) return m.provider_name;
  return providerSlugOf(m);
}

// Auto-fill an edit form from a models.dev model entry (leave existing values
// alone; only fill what's empty/unset).
function applyModelsDev<T extends EditState | CreateState>(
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

function BrandIcon({ brand, modelId }: { brand?: string | null; modelId: string }) {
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

export function Models() {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const styles = useStyles();
  const notify = useNotify();
  const confirm = useConfirm();
  const { isStaff, isOwner } = useAuth();
  const catalog = useAsync<ModelEntry[]>(() => api.get("/api/models"));
  const roleGroups = useAsync<RoleGroup[]>(() =>
    isStaff ? api.get("/api/admin/role-groups") : Promise.resolve([]),
  );
  const categories = useAsync<ModelCategory[]>(
    () => api.get<ModelCategory[]>("/api/models/categories").catch(() => []),
    [],
  );
  const providersSource = useUpstreams(isStaff);

  // The search and filters are kept in the URL, so a filtered view can be
  // reloaded and shared.
  const searchState = useQuerySearch("q");
  const search = searchState.search;
  const [searchField, setSearchField] = useQueryState(
    "field",
    "all",
    queryEnum(["all", "id", "name", "description"] as const, "all"),
  );
  const [filterAvail, setFilterAvail] = useQueryState("avail", "all");
  const [filterGroupsList, setFilterGroupsList] = useQueryState("group", [], queryStrings);
  const filterGroups = useMemo(() => new Set(filterGroupsList), [filterGroupsList]);
  const setFilterGroups = (next: Set<string>) => setFilterGroupsList([...next]);
  const [filterCategory, setFilterCategory] = useQueryState("category", "all");
  const [capabilityList, setCapabilityList] = useQueryState("capability", [], queryStrings);
  const filterCapabilities = new Set(MODEL_CAPABILITIES.filter((cap) => capabilityList.includes(cap)));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The model whose details are open, by `model_id`, in the URL.
  const [detailId, setDetailId] = useQueryState("model", "");
  const [editId, setEditId] = useQueryState("edit", "");
  // The model whose route editor is open, by `model_id` (opened via
  // /models?route=<id>, which /models/:id/route now redirects to).
  const [routeId, setRouteId] = useQueryState("route", "");
  const items = catalog.data ?? [];
  const detail = useMemo(
    () => items.find((m) => m.model_id === detailId) ?? null,
    [items, detailId],
  );
  const setDetail = (m: ModelEntry | null) => setDetailId(m?.model_id ?? "");
  const [edit, setEdit] = useState<EditState | null>(null);
  // Snapshot of the saved values the edit form opened with, for the dirty check.
  const [editBase, setEditBase] = useState<string | null>(null);
  // A deep link (?edit=<model_id>) opens that model's edit form once the list
  // is loaded; closing the form clears the parameter.
  useEffect(() => {
    if (!editId || edit) return;
    const target = items.find((m) => m.model_id === editId);
    if (target) {
      openEdit(target);
      // Consumed: clear the parameter so closing the form doesn't re-run this
      // effect and pop the dialog right back open.
      setEditId("");
    }
  }, [editId, edit, items, setEditId]);
  const [create, setCreate] = useState<CreateState | null>(null);
  const [saving, setSaving] = useState(false);
  const overlayMode = useOverlayMode();
  // Card sizing comes from the public config, so an operator can tune density
  // without a rebuild.
  const { config: site } = useSiteConfig();
  const cardMinWidth = site.models_card_min_width && site.models_card_min_width > 0 ? site.models_card_min_width : 280;
  const cardMaxWidth = site.models_card_max_width ?? 0;
  const gridStyle = {
    gridTemplateColumns: `repeat(auto-fill, minmax(${cardMinWidth}px, ${
      cardMaxWidth > 0 ? `${cardMaxWidth}px` : "1fr"
    }))`,
  };

  const [categoryOpen, setCategoryOpen] = useState(false);
  const [manageCategoriesOpen, setManageCategoriesOpen] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categorySaving, setCategorySaving] = useState(false);

  // Collapsed model categories (persisted locally; default = all expanded).
  const COLLAPSED_KEY = "voidswitch.models.collapsedCategories";
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_KEY);
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  }, [collapsed]);

  function toggleCollapse(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const [groupEdit, setGroupEdit] = useState<{
    model_id: string;
    ids: Set<number>;
  } | null>(null);
  // Sorted ids the access dialog opened with, for the dirty check.
  const [groupEditBase, setGroupEditBase] = useState<string | null>(null);
  const [groupSearch, setGroupSearch] = useState("");
  // Inline "create role group" form, so the access dialog does not dead-end
  // when the group the user needs does not exist yet.
  const [newGroup, setNewGroup] = useState<{ name: string; description: string } | null>(
    null,
  );
  const customGroups = (roleGroups.data ?? []).filter((g) => !g.builtin);

  function openNewGroup() {
    setNewGroup({ name: "", description: "" });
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
      // Pre-select the group we just created for the model being edited.
      if (groupEdit && created?.id != null) toggleGroup(created.id);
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

  function openGroupEdit(m: ModelEntry) {
    setGroupSearch("");
    const ids = new Set(m.allowed_role_group_ids);
    setGroupEdit({ model_id: m.model_id, ids });
    setGroupEditBase(JSON.stringify([...ids].sort()));
  }

  function toggleGroup(id: number) {
    setGroupEdit((g) => {
      if (!g) return g;
      const ids = new Set(g.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { ...g, ids };
    });
  }

  async function saveGroups() {
    if (!groupEdit) return;
    setSaving(true);
    try {
      await api.put("/api/models", {
        model_id: groupEdit.model_id,
        allowed_role_group_ids: [...groupEdit.ids],
      });
      notify(t("models.accessSaved" as TK), groupEdit.model_id, "success");
      setGroupEdit(null);
      catalog.reload();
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
  const [cleaning, setCleaning] = useState(false);

  const [batchOpen, setBatchOpen] = useState(false);
  const [batchDescOn, setBatchDescOn] = useState(true);
  const [batchDesc, setBatchDesc] = useState("");
  const [batchEnabled, setBatchEnabled] = useState<BatchEnabled>("unchanged");
  const [batchGroupsOn, setBatchGroupsOn] = useState(false);
  const [batchGroupIds, setBatchGroupIds] = useState<Set<number>>(new Set());
  const [batchGroupSearch, setBatchGroupSearch] = useState("");
  const [batchConfigOn, setBatchConfigOn] = useState(false);
  const [batchConfig, setBatchConfig] = useState("");
  const [batchConfigV2On, setBatchConfigV2On] = useState(false);
  const [batchConfigV2, setBatchConfigV2] = useState("");
  const [batchConfigMode, setBatchConfigMode] = useState<"merge" | "overwrite">(
    "merge",
  );
  const [batchCapabilitiesOn, setBatchCapabilitiesOn] = useState(false);
  const [batchCapabilities, setBatchCapabilities] = useState({
    text: false,
    image: false,
    audio: false,
    tool: false,
  });
  const [batchReasoningOn, setBatchReasoningOn] = useState(false);
  const [batchReasoning, setBatchReasoning] = useState<BatchEnabled>("unchanged");
  const [batchLimitsOn, setBatchLimitsOn] = useState(false);
  const [batchLimitContext, setBatchLimitContext] = useState("");
  const [batchLimitInput, setBatchLimitInput] = useState("");
  const [batchLimitOutput, setBatchLimitOutput] = useState("");
  const [batchCategoryOn, setBatchCategoryOn] = useState(false);
  const [batchCategoryId, setBatchCategoryId] = useState("");

  function openBatch() {
    setBatchDescOn(false);
    setBatchDesc("");
    setBatchEnabled("unchanged");
    setBatchGroupsOn(false);
    setBatchGroupIds(new Set());
    setBatchGroupSearch("");
    setBatchConfigOn(false);
    setBatchConfig("");
    setBatchConfigV2On(false);
    setBatchConfigV2("");
    setBatchConfigMode("merge");
    setBatchCapabilitiesOn(false);
    setBatchCapabilities({ text: false, image: false, audio: false, tool: false });
    setBatchReasoningOn(false);
    setBatchReasoning("unchanged");
    setBatchLimitsOn(false);
    setBatchLimitContext("");
    setBatchLimitInput("");
    setBatchLimitOutput("");
    setBatchCategoryOn(false);
    setBatchCategoryId("");
    setBatchOpen(true);
  }

  function toggleBatchGroup(id: number) {
    setBatchGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }


  function emptyCreate(): CreateState {
    return {
      model_id: "",
      display_name: "",
      description: "",
      enabled: true,
      upstream: null,
      formOpen: false,
      upstreamSkipped: false,
      category_id: "",
      config: "",
      config_v2: "",
      limit_context: "",
      limit_input: "",
      limit_output: "",
      reasoning: false,
      capabilities: { text: false, image: false, audio: false, tool: false },
      modalities_input: "",
      modalities_output: "",
      models_dev_id: "",
      brand: "",
    };
  }

  // Start the create form, optionally from a picked upstream. Only fields the
  // user has not filled are prefilled, so a later upstream change never
  // overwrites a typed draft.
  function openCreate(choice?: UpstreamChoice | null) {
    const base = emptyCreate();
    setCreate(choice ? applyUpstream(base, choice) : base);
  }

  function applyUpstream(f: CreateState, choice: UpstreamChoice | null): CreateState {
    if (!choice) return { ...f, upstream: null };
    return {
      ...f,
      upstream: choice,
      formOpen: true,
      model_id: f.model_id.trim() && f.model_id !== f.upstream?.upstream_model ? f.model_id : choice.upstream_model,
      display_name: f.display_name.trim() && f.display_name !== f.upstream?.name ? f.display_name : choice.name ?? "",
      description: f.description.trim() && f.description !== f.upstream?.description ? f.description : choice.description ?? "",
    };
  }

  const filtered = items.filter((m) => {
    const q = search.trim().toLowerCase();
    let match = true;
    if (q) {
      const modelId = m.model_id.toLowerCase();
      const name = (m.display_name ?? "").toLowerCase();
      const desc = (m.description ?? "").toLowerCase();
      switch (searchField) {
        case "id":
          match = modelId.includes(q);
          break;
        case "name":
          match = name.includes(q);
          break;
        case "description":
          match = desc.includes(q);
          break;
        default:
          match = modelId.includes(q) || name.includes(q) || desc.includes(q);
      }
    }
    if (match && filterAvail === "available") match = m.enabled;
    else if (match && filterAvail === "hidden") match = !m.enabled;
    if (match && filterGroups.size > 0) {
      // Group membership is OR across the picked groups: selecting two groups
      // shows models reachable by either, which is what a multi-select filter
      // means.
      const wantsUnassigned = filterGroups.has("unassigned");
      const ids = [...filterGroups]
        .filter((v) => v !== "unassigned")
        .map(Number)
        .filter((n) => !Number.isNaN(n));
      match =
        (wantsUnassigned && m.allowed_role_group_ids.length === 0) ||
        m.allowed_role_group_ids.some((gid) => ids.includes(gid));
    }
    if (match && filterCategory !== "all") {
      if (filterCategory === "uncategorized")
        match = (m.category_id == null) && !m.provider;
      else if (filterCategory.startsWith("provider:")) {
        const slug = filterCategory.slice("provider:".length);
        match = !!m.provider && providerSlugOf(m) === slug;
      } else
        match = String(m.category_id ?? "") === filterCategory;
    }
    if (match && filterCapabilities.size > 0) {
      const caps = (m.capabilities ?? {}) as Record<string, unknown>;
      // Every selected capability must be present (AND), which narrows the
      // catalog as the user adds filters.
      for (const cap of filterCapabilities) {
        if (!caps[cap]) {
          match = false;
          break;
        }
      }
    }
    return match;
  });

// Unserved = exposed models whose route resolves to no enabled upstream. The
// backend computes ``unserved`` with the same logic the clean action deletes,
// so the count shown in the confirm matches exactly what gets removed.
const unserved = items.filter((m) => !m.provider && m.unserved === true);
const cleanable = items.filter((m) => !m.provider && m.unserved === true);

  // Model counts per group for the "manage groups" dialog: the pill answers
  // "how much lives in here", so it is computed from the full catalog rather
  // than the filtered view.
  const categoryCounts = useMemo(() => {
    const byCategory = new Map<number, number>();
    const byProvider = new Map<string, number>();
    for (const m of items) {
      if (m.provider) {
        const slug = providerSlugOf(m);
        if (slug) byProvider.set(slug, (byProvider.get(slug) ?? 0) + 1);
        continue;
      }
      if (m.category_id != null) {
        byCategory.set(m.category_id, (byCategory.get(m.category_id) ?? 0) + 1);
      }
    }
    return { byCategory, byProvider };
  }, [items]);

  const providerPassthrough = Array.from(
    new Map(
      (isStaff ? providersSource.data?.providers ?? [] : items.filter((m) => m.provider))
        .filter((item) =>
          "passthrough_enabled" in item ? item.passthrough_enabled : item.provider,
        )
        .map((item) =>
          "passthrough_enabled" in item
            ? [item.slug, item.name] as const
            : [providerSlugOf(item), providerNameOf(item)] as const,
        )
        .filter(([slug]) => Boolean(slug)),
    ).entries(),
  )
    .map(([slug, name]) => ({ slug, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Group the filtered models by category (manual / provider passthrough /
  // uncategorized), preserving a stable order even when "all" is shown.
  interface CategoryGroup {
    key: string;
    label: string;
    provider: boolean;
    models: ModelEntry[];
  }
  const grouped = useMemo<CategoryGroup[]>(() => {
    const order: string[] = [];
    const map = new Map<string, CategoryGroup>();
    const push = (key: string, label: string, provider: boolean) => {
      if (!map.has(key)) {
        map.set(key, { key, label, provider, models: [] });
        order.push(key);
      }
    };
    for (const m of filtered) {
      let key: string;
      let label: string;
      let provider = false;
      if (m.provider) {
        key = `provider:${providerSlugOf(m)}`;
        label = providerNameOf(m);
        provider = true;
      } else if (m.category_id != null) {
        key = `cat:${m.category_id}`;
        label = m.category_name ?? String(m.category_id);
      } else {
        key = "uncategorized";
        label = t("models.filterUncategorized" as TK);
      }
      push(key, label, provider);
      map.get(key)!.models.push(m);
    }
    // Manual categories first (DB order), then provider passthrough, then
    // uncategorized at the end.
    const sorted = order.sort((a, b) => {
      const at = a.startsWith("cat:") ? 0 : a.startsWith("provider:") ? 1 : 2;
      const bt = b.startsWith("cat:") ? 0 : b.startsWith("provider:") ? 1 : 2;
      if (at !== bt) return at - bt;
      if (a.startsWith("cat:")) {
        return (
          (categories.data ?? []).findIndex((c) => `cat:${c.id}` === a) -
          (categories.data ?? []).findIndex((c) => `cat:${c.id}` === b)
        );
      }
      return a.localeCompare(b);
    });
    return sorted.map((k) => map.get(k)!);
  }, [filtered, categories.data, t]);

  function categoryFilterLabel(): string {
    if (filterCategory === "all") return t("models.filterAllCategories" as TK);
    if (filterCategory === "uncategorized")
      return t("models.filterUncategorized" as TK);
    if (filterCategory.startsWith("provider:")) {
      const slug = filterCategory.slice("provider:".length);
      const name = providerPassthrough.find((p) => p.slug === slug)?.name ?? slug;
      return `${name} · ${t("models.providerBadge" as TK)}`;
    }
    const cat = (categories.data ?? []).find(
      (c) => String(c.id) === filterCategory,
    );
    return cat?.name ?? filterCategory;
  }

  function categoryLabel(catId: string): string {
    if (!catId) return t("models.filterUncategorized" as TK);
    const id = Number(catId);
    const cat = (categories.data ?? []).find((c) => c.id === id);
    return cat?.name ?? catId;
  }

  async function saveCategory() {
    const name = categoryName.trim();
    if (!name) return;
    setCategorySaving(true);
    try {
      await api.post("/api/models/categories", { name, position: 0 });
      notify(t("models.categoryCreated" as TK), name, "success");
      setCategoryName("");
      setCategoryOpen(false);
      categories.reload();
    } catch (e) {
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setCategorySaving(false);
    }
  }

  async function deleteCategory(category: ModelCategory) {
    const ok = await confirm({
      title: t("models.deleteCategoryTitle" as TK),
      message: t("models.deleteCategoryMsg" as TK).replace("{name}", category.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/models/categories/${category.id}`);
      notify(t("models.categoryDeleted" as TK), category.name, "success");
      if (filterCategory === String(category.id)) setFilterCategory("uncategorized");
      categories.reload();
      catalog.reload();
    } catch (e) {
      notify(t("common.deleteFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  async function deleteProviderGroup(slug: string, name: string) {
    const ok = await confirm({
      title: t("models.deleteProviderGroupTitle" as TK),
      message: t("models.deleteProviderGroupMsg" as TK).replace("{name}", name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/models/provider-groups/${encodeURIComponent(slug)}`);
      notify(t("models.providerGroupDeleted" as TK), name, "success");
      catalog.reload();
      providersSource.reload();
    } catch (e) {
      notify(t("common.deleteFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  function searchFieldLabel(field: SearchField): string {
    switch (field) {
      case "id":
        return t("models.searchFieldId" as TK);
      case "name":
        return t("models.searchFieldName" as TK);
      case "description":
        return t("models.searchFieldDescription" as TK);
      default:
        return t("models.searchFieldAll" as TK);
    }
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleFilteredSelection() {
    const ids = filtered.map((m) => m.model_id);
    const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  const filteredSelectedCount = filtered.filter((m) => selected.has(m.model_id)).length;
  const filteredAllSelected = filtered.length > 0 && filteredSelectedCount === filtered.length;
  const filteredSomeSelected = filteredSelectedCount > 0 && !filteredAllSelected;

  async function doClean() {
    if (!cleanable.length) return;
    const ok = await confirm({
      title: t("models.cleanTitle" as TK),
      message:
        t("models.cleanMsg" as TK).replace(
          "{count}",
          String(cleanable.length),
        ) +
        "\n" +
        cleanable.map((m) => `• ${m.model_id}`).join("\n"),
      confirmLabel: t("models.cleanConfirm" as TK),
      tone: "danger",
    });
    if (!ok) return;
    setCleaning(true);
    try {
      const r = await api.post<{ deleted: number; model_ids: string[] }>(
        "/api/models/clean",
      );
      notify(
        t("models.cleaned" as TK),
        t("models.cleanedDetail" as TK).replace(
          "{count}",
          String(r.deleted),
        ),
        "success",
      );
      if (r.model_ids?.length) {
        const gone = new Set(r.model_ids);
        setSelected((prev) => {
          const next = new Set([...prev].filter((id) => !gone.has(id)));
          return next.size === prev.size ? prev : next;
        });
      }
      catalog.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setCleaning(false);
    }
  }

  const CAP_WORDS = MODEL_CAPABILITIES;

  function openEdit(m: ModelEntry) {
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
    setEditBase(JSON.stringify(draft));
  }

  async function saveEdit() {
    if (!edit) return;
    const config = parseConfig(edit.config);
    if (config === "INVALID") {
      notify(
        t("models.invalidConfig" as TK),
        t("models.invalidConfigMsg" as TK),
        "error",
      );
      return;
    }
    const configV2 = parseConfig(edit.config_v2);
    if (configV2 === "INVALID") {
      notify(
        t("models.invalidConfig" as TK),
        t("models.invalidConfigMsg" as TK),
        "error",
      );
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
    for (const w of CAP_WORDS) {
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
      setEdit(null);
      setEditId("");
      catalog.reload();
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

  async function saveCreate() {
    if (!create) return;
    const modelId = create.model_id.trim();
    if (!modelId) {
      notify(
        t("models.invalidConfig" as TK),
        "Model ID is required.",
        "error",
      );
      return;
    }
    const config = parseConfig(create.config);
    if (config === "INVALID") {
      notify(t("models.invalidConfig" as TK), t("models.invalidConfigMsg" as TK), "error");
      return;
    }
    const configV2 = parseConfig(create.config_v2);
    if (configV2 === "INVALID") {
      notify(t("models.invalidConfig" as TK), t("models.invalidConfigMsg" as TK), "error");
      return;
    }
    const payload: Record<string, unknown> = {
      model_id: modelId,
      enabled: create.enabled,
      opencode_config: config,
      opencode_config_v2: configV2,
      reasoning: create.reasoning,
      capabilities: {},
      modalities: {},
    };
    if (create.display_name.trim()) payload.display_name = create.display_name.trim();
    if (create.description.trim()) payload.description = create.description.trim();
    if (create.category_id) payload.category_id = intOrEmpty(create.category_id);
    for (const w of CAP_WORDS) {
      if (create.capabilities[w]) (payload.capabilities as Record<string, unknown>)[w] = true;
    }
    const mi = parseModalities(create.modalities_input);
    const mo = parseModalities(create.modalities_output);
    if (mi.length) (payload.modalities as Record<string, unknown>).input = mi;
    if (mo.length) (payload.modalities as Record<string, unknown>).output = mo;
    const lc = intOrEmpty(create.limit_context);
    const li = intOrEmpty(create.limit_input);
    const lo = intOrEmpty(create.limit_output);
    if (lc != null) payload.limit_context = lc;
    if (li != null) payload.limit_input = li;
    if (lo != null) payload.limit_output = lo;
    if (create.models_dev_id.trim()) payload.models_dev_id = create.models_dev_id.trim();
    payload.brand = create.brand.trim() || null;
    // The initial route is created atomically with the model, so a failed route
    // never leaves a half-created model and never touches an existing one.
    if (create.upstream) {
      payload.initial_route = {
        provider_id: create.upstream.provider_id,
        upstream_model: create.upstream.upstream_model,
        add_extra: create.upstream.add_extra,
      };
    }
    setSaving(true);
    try {
      await api.post("/api/models", payload);
      notify(t("models.created" as TK), modelId, "success");
      setCreate(null);
      catalog.reload();
      providersSource.reload();
    } catch (e) {
      // A duplicate id keeps the draft on screen so the user can change it: the
      // create endpoint never overwrites an existing model or its route.
      if (e instanceof ApiError && e.status === 409) {
        notify(t("models.idTaken" as TK), t("models.idTakenMsg" as TK), "error");
        return;
      }
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveBatch() {
    const ids = [...selected];
    if (ids.length === 0) return;
    const payload: Record<string, unknown> = { model_ids: ids };
    if (batchDescOn) payload.description = batchDesc;
    if (batchEnabled !== "unchanged") payload.enabled = batchEnabled === "enabled";
    if (batchGroupsOn) payload.allowed_role_group_ids = [...batchGroupIds];
    if (batchConfigOn) {
      const cfg = parseConfig(batchConfig);
      if (cfg === "INVALID") {
        notify(
          t("models.invalidConfig" as TK),
          t("models.invalidConfigMsg" as TK),
          "error",
        );
        return;
      }
      payload.opencode_config = cfg;
      payload.opencode_config_mode = batchConfigMode;
    }
    if (batchConfigV2On) {
      const cfg = parseConfig(batchConfigV2);
      if (cfg === "INVALID") {
        notify(
          t("models.invalidConfig" as TK),
          t("models.invalidConfigMsg" as TK),
          "error",
        );
        return;
      }
      payload.opencode_config_v2 = cfg;
      payload.opencode_config_mode = batchConfigMode;
    }
    if (batchCapabilitiesOn) {
      const caps: Record<string, unknown> = {};
      for (const w of CAP_WORDS) {
        if (batchCapabilities[w]) caps[w] = true;
      }
      payload.capabilities = caps;
    }
    if (batchReasoningOn && batchReasoning !== "unchanged")
      payload.reasoning = batchReasoning === "enabled";
    if (batchLimitsOn) {
      const lc = intOrEmpty(batchLimitContext);
      const li = intOrEmpty(batchLimitInput);
      const lo = intOrEmpty(batchLimitOutput);
      if (lc != null) payload.limit_context = lc;
      if (li != null) payload.limit_input = li;
      if (lo != null) payload.limit_output = lo;
    }
    if (batchCategoryOn) {
      // 0 means "no category": null would be indistinguishable from "leave
      // unchanged" on the wire, so clearing a category silently did nothing.
      payload.category_id = intOrEmpty(batchCategoryId) ?? 0;
    }
    setSaving(true);
    try {
      await api.post("/api/models/batch", payload);
      notify(
        t("models.updated" as TK),
        t("models.batchUpdatedDetail" as TK).replace("{count}", String(ids.length)),
        "success",
      );
      setBatchOpen(false);
      setSelected(new Set());
      catalog.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSaving(false);
    }
  }

  async function remove(m: ModelEntry) {
    const isPassthrough = !!m.provider;
    if (!isPassthrough && m.id == null) return;
    const ok = await confirm({
      title: t("models.deleteTitle" as TK),
      message: isPassthrough
        ? t("models.deleteMsgPassthrough" as TK).replace("{id}", m.model_id)
        : t("models.deleteMsgServed" as TK).replace("{id}", m.model_id),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (isPassthrough) {
        const slash = m.model_id.indexOf("/");
        const slug = m.model_id.slice(0, slash);
        const exposed = m.model_id.slice(slash + 1);
        await api.del(
          `/api/models/passthrough/${encodeURIComponent(slug)}/${encodeURIComponent(exposed)}`,
        );
      } else {
        await api.del(`/api/models/${m.id}`);
      }
      notify(t("models.metadataRemoved" as TK), m.model_id, "success");
      setSelected((prev) => {
        if (!prev.has(m.model_id)) return prev;
        const next = new Set(prev);
        next.delete(m.model_id);
        return next;
      });
      catalog.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function removeSelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    const ok = await confirm({
      title: t("models.batchDeleteTitle" as TK),
      message: t("models.batchDeleteMsg" as TK)
        .replace("{count}", String(ids.length))
        .concat("\n", ids.map((id) => `• ${id}`).join("\n")),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    setSaving(true);
    try {
      const r = await api.post<{ deleted: number; model_ids: string[] }>(
        "/api/models/batch-delete",
        { model_ids: ids },
      );
      notify(
        t("models.batchDeleted" as TK),
        t("models.batchDeletedDetail" as TK).replace("{count}", String(r.deleted)),
        "success",
      );
      setSelected(new Set());
      catalog.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader
        title={t("models.title" as TK)}
        subtitle={t("models.subtitle" as TK)}
        onRefresh={catalog.reload}
        action={
          <div style={{ display: "flex", gap: 8 }}>
            {isStaff && selected.size > 0 && (
              <Button icon={<EditRegular />} onClick={openBatch}>
                {t("models.editSelected" as TK).replace("{count}", String(selected.size))}
              </Button>
            )}
            {isStaff && selected.size > 0 && (
              <Button
                icon={<DeleteRegular />}
                disabled={saving}
                onClick={removeSelected}
              >
                {t("models.deleteSelected" as TK).replace("{count}", String(selected.size))}
              </Button>
            )}
            {isStaff && unserved.length > 0 && (
              <Tooltip
                content={t("models.cleanTooltip" as TK)}
                relationship="label"
              >
                <Button
                  icon={<DeleteRegular />}
                  disabled={cleaning}
                  onClick={doClean}
                >
                  {cleaning
                    ? t("models.cleaning" as TK)
                    : t("models.clean" as TK)}
                </Button>
              </Tooltip>
            )}
            {isStaff && (
              <Button
                icon={<FolderAddRegular />}
                onClick={() => setManageCategoriesOpen(true)}
              >
                {t("models.manageCategories" as TK)}
              </Button>
            )}
            {isStaff && (
              <Button
                appearance="primary"
                icon={<AddRegular />}
                onClick={() => openCreate()}
              >
                {t("models.create" as TK)}
              </Button>
            )}
          </div>
        }
      />

      <div className={styles.toolbar}>
        {isStaff ? (
          <Checkbox
            checked={filteredSomeSelected ? "mixed" : filteredAllSelected}
            disabled={filtered.length === 0}
            onChange={toggleFilteredSelection}
            label={t("models.selectFiltered" as TK).replace(
              "{count}",
              String(filtered.length),
            )}
          />
        ) : null}
        <Dropdown
          aria-label={t("models.searchField" as TK)}
          style={{ minWidth: 130 }}
          selectedOptions={[searchField]}
          value={searchFieldLabel(searchField)}
          onOptionSelect={(_, d) =>
            setSearchField((d.optionValue as SearchField) ?? "all")
          }
        >
          <Option value="all">{t("models.searchFieldAll" as TK)}</Option>
          <Option value="id">{t("models.searchFieldId" as TK)}</Option>
          <Option value="name">{t("models.searchFieldName" as TK)}</Option>
          <Option value="description">
            {t("models.searchFieldDescription" as TK)}
          </Option>
        </Dropdown>
        <Input
          className={styles.search}
          contentBefore={<SearchRegular />}
          placeholder={t("models.search" as TK)}
          {...searchState.inputProps}
        />
        <Text size={200} className={styles.dim}>
          {t("models.count" as TK)
            .replace("{filtered}", String(filtered.length))
            .replace("{total}", String(items.length))}
        </Text>
        {isStaff && selected.size > 0 ? (
          <Button size="small" appearance="subtle" onClick={() => setSelected(new Set())}>
            {t("models.clearSelection" as TK).replace(
              "{count}",
              String(selected.size),
            )}
          </Button>
        ) : null}
      </div>

      <div className={styles.toolbar}>
        <Dropdown
          aria-label={t("models.filterAvailability" as TK)}
          style={{ minWidth: 130 }}
          selectedOptions={[filterAvail]}
          value={
            filterAvail === "all"
              ? t("models.filterAllAvail" as TK)
              : filterAvail === "available"
                ? t("common.enabled" as TK)
                : t("models.unavailableHidden" as TK)
          }
          onOptionSelect={(_, d) => setFilterAvail(d.optionValue ?? "all")}
        >
          <Option value="all">{t("models.filterAllAvail" as TK)}</Option>
          <Option value="available">{t("common.enabled" as TK)}</Option>
          <Option value="hidden">{t("models.unavailableHidden" as TK)}</Option>
        </Dropdown>
        <Dropdown
          aria-label={t("models.filterCategory" as TK)}
          style={{ minWidth: 150 }}
          selectedOptions={[filterCategory]}
          value={categoryFilterLabel()}
          onOptionSelect={(_, d) => setFilterCategory(d.optionValue ?? "all")}
        >
          <Option value="all">{t("models.filterAllCategories" as TK)}</Option>
          <Option value="uncategorized">{t("models.filterUncategorized" as TK)}</Option>
          {(categories.data ?? []).map((c) => (
            <Option key={c.id} value={String(c.id)}>{c.name}</Option>
          ))}
          {providerPassthrough.map(({ slug, name }) => {
            const label = `${name} · ${t("models.providerBadge" as TK)}`;
            return (
              <Option key={`provider:${slug}`} value={`provider:${slug}`} text={label}>
                {label}
              </Option>
            );
          })}
        </Dropdown>
        {isStaff && (
          <MultiSelectFilter
            ariaLabel={t("models.filterGroup" as TK)}
            placeholder={t("models.filterAllGroups" as TK)}
            clearLabel={t("models.filterGroupsClear" as TK)}
            options={[
              { value: "unassigned", label: t("models.filterUnassigned" as TK) },
              ...(roleGroups.data ?? [])
                .filter((g) => !g.builtin)
                .map((g) => ({ value: String(g.id), label: g.name })),
            ]}
            selected={filterGroups}
            onChange={setFilterGroups}
          />
        )}
        <MultiSelectFilter<ModelCapability>
          ariaLabel={t("models.filterCapabilities" as TK)}
          placeholder={t("models.filterCapabilities" as TK)}
          clearLabel={t("models.filterCapabilitiesClear" as TK)}
          options={MODEL_CAPABILITIES.map((cap) => ({ value: cap, label: t(`models.capability_${cap}` as TK) }))}
          selected={filterCapabilities}
          onChange={(next) => setCapabilityList([...next])}
        />
      </div>

      {catalog.loading ? (
        <Loading />
      ) : catalog.error ? (
        <ErrorText error={catalog.error} />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<StackRegular />} title={t((items.length ? "common.emptyResults" : "models.noModels") as TK)} description={t((items.length ? "common.emptyResultsDesc" : "models.emptyDesc") as TK)} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {grouped.map((g) => {
            const isCollapsed = collapsed.has(g.key);
            const chevron = isCollapsed ? <ChevronRightRegular /> : <ChevronDownRegular />;
            return (
              <div key={g.key}>
                <button
                  type="button"
                  onClick={() => toggleCollapse(g.key)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    width: "100%",
                    padding: "6px 4px",
                    marginBottom: 10,
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: tokens.colorNeutralForeground2,
                    fontSize: tokens.fontSizeBase400,
                    fontWeight: 600,
                  }}
                >
                  <span style={{ display: "inline-flex" }}>{chevron}</span>
                  <span>{g.label}</span>
                  {g.provider && (
                    <Badge appearance="tint" color="informative" shape="rounded">
                      {`${g.key.slice("provider:".length)}/`}
                    </Badge>
                  )}
                  <span style={{ color: tokens.colorNeutralForeground3, fontWeight: 400 }}>
                    {t("models.modelCount" as TK).replace("{count}", String(g.models.length))}
                  </span>
                </button>
                {!isCollapsed && (
                  <div className={styles.grid} style={gridStyle}>
                    {g.models.map((m) => {
                      const health = m.health;
                      const hasConfig =
                        (m.opencode_config && Object.keys(m.opencode_config).length > 0) ||
                        (m.opencode_config_v2 && Object.keys(m.opencode_config_v2).length > 0);
                      return (
                        <div
                          key={m.model_id}
                          className={m.enabled ? styles.card : styles.cardHidden}
                          data-selected={selected.has(m.model_id) || undefined}
                          style={
                            selected.has(m.model_id)
                              ? { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: 2 }
                              : undefined
                          }
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            // Ctrl/Cmd+click selects the card (toggling) instead
                            // of opening its detail, matching the multi-select
                            // batch actions.
                            if (e.ctrlKey || e.metaKey) {
                              e.preventDefault();
                              toggle(m.model_id);
                              return;
                            }
                            setDetail(m);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setDetail(m);
                            }
                          }}
                          aria-label={t("models.viewDetail" as TK).replace("{id}", m.model_id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (!isStaff) return;
                            const rowActions: RowAction[] = [
                              ...(!m.provider
                                ? [{ id: "route", label: t("models.route" as TK), icon: <ArrowRoutingRegular />, onRun: () => setRouteId(m.model_id) }]
                                : []),
                              { id: "edit", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openEdit(m) },
                              { id: "access", label: t("models.access" as TK), icon: <PeopleTeamRegular />, onRun: () => openGroupEdit(m) },
                              { id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => void remove(m) },
                            ];
                            openRowActions(e, rowActions);
                          }}
                        >
                          <div className={styles.head}>
                            <div style={{ display: "flex", gap: 8, alignItems: "flex-start", minWidth: 0 }}>
                              <BrandIcon brand={m.brand} modelId={m.model_id} />
                              <div style={{ minWidth: 0 }}>
                                {m.display_name && (
                                  <Text weight="semibold" block>
                                    {m.display_name}
                                  </Text>
                                )}
                                <Text weight={m.display_name ? "regular" : "semibold"} className={styles.modelId}>
                                  {m.model_id}
                                </Text>
                                {m.provider_name && (
                                  <Text size={100} className={styles.dim} block>
                                    {m.provider_name}
                                  </Text>
                                )}
                              </div>
                            </div>
                            {isStaff && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => e.stopPropagation()}
                              >
                                <Checkbox
                                  checked={selected.has(m.model_id)}
                                  onChange={() => toggle(m.model_id)}
                                  aria-label={`Select ${m.model_id}`}
                                />
                              </div>
                            )}
                          </div>

                          <Text size={200} className={styles.desc}>
                            {m.description || (
                              <span className={styles.dim}>{t("models.noDescription" as TK)}</span>
                            )}
                          </Text>

                          <div className={styles.badges}>
                            {!m.enabled && (
                              <Badge appearance="filled" color="subtle">
                                {t("models.unavailableHidden" as TK)}
                              </Badge>
                            )}
                            {m.reasoning && (
                              <Badge appearance="tint" color="brand">
                                {t("models.reasoningBadge" as TK)}
                              </Badge>
                            )}
                            {MODEL_CAPABILITIES.filter((c) =>
                              Boolean((m.capabilities as Record<string, unknown>)[c]),
                            ).map((c) => (
                              <Badge
                                key={c}
                                appearance="outline"
                                color="informative"
                                style={{ borderStyle: "dashed" }}
                              >
                                {t(`models.capability_${c}` as TK)}
                              </Badge>
                            ))}
                            {isStaff && m.models_dev_id && (
                              <Tooltip content={m.models_dev_id} relationship="label">
                                <Badge appearance="tint" color="brand">
                                  models.dev
                                </Badge>
                              </Tooltip>
                            )}
                            {hasConfig && (
                              <Badge appearance="tint" color="brand">
                                {t("common.customConfig" as TK)}
                              </Badge>
                            )}
                            {m.provider_name && (
                              <Badge appearance="tint" color="informative">
                                {m.provider_name}
                              </Badge>
                            )}
                            {m.category_name && !m.provider && (
                              <Badge appearance="outline" color="brand">
                                {m.category_name}
                              </Badge>
                            )}
                            {isStaff &&
                              (m.upstreams ?? []).map((u) => (
                                <Tooltip key={u} content={u} relationship="label">
                                  <Badge className={styles.badge} appearance="outline" color="informative">
                                    {u}
                                  </Badge>
                                </Tooltip>
                              ))}
                          </div>

                          {health &&
                            health.sufficient_data &&
                            health.recent_success_rate != null &&
                            health.recent_since && (
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  padding: "8px 10px",
                                  borderRadius: tokens.borderRadiusLarge,
                                  borderLeft: `3px solid ${health.status === "healthy" ? tokens.colorPaletteGreenBorderActive : tokens.colorPaletteDarkOrangeBorderActive}`,
                                  background: tokens.colorNeutralBackground2,
                                }}
                              >
                                <Badge
                                  appearance="tint"
                                  color={health.status === "healthy" ? "success" : "warning"}
                                >
                                  {t(`models.health.${health.status}` as TK)}
                                </Badge>
                                <Text size={200}>
                                  {t("models.recentHealthLine" as TK)
                                    .replace("{time}", relativeHealthTime(health.recent_since, t))
                                    .replace("{rate}", (health.recent_success_rate * 100).toFixed(1))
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
                                    )}
                                </Text>
                              </div>
                            )}

                          {isStaff && (
                            <div
                              className={styles.actions}
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              {!m.provider && (
                                <Tooltip content={t("models.route" as TK)} relationship="label">
                                  <Button
                                    size="small"
                                    appearance="subtle"
                                    icon={<ArrowRoutingRegular />}
                                    onClick={() => setRouteId(m.model_id)}
                                    aria-label={t("models.route" as TK)}
                                  />
                                </Tooltip>
                              )}
                              <Tooltip content={t("common.edit" as TK)} relationship="label">
                                <Button
                                  size="small"
                                  appearance="subtle"
                                  icon={<EditRegular />}
                                  onClick={() => openEdit(m)}
                                  aria-label={t("common.edit" as TK)}
                                />
                              </Tooltip>
                              <Tooltip
                                content={
                                  m.allowed_role_group_ids.length > 0
                                    ? t("models.accessCount" as TK).replace(
                                        "{count}",
                                        String(m.allowed_role_group_ids.length),
                                      )
                                    : t("models.accessTooltip" as TK)
                                }
                                relationship="label"
                              >
                                <Button
                                  size="small"
                                  appearance={
                                    m.allowed_role_group_ids.length > 0 ? "primary" : "subtle"
                                  }
                                  icon={<PeopleTeamRegular />}
                                  onClick={() => openGroupEdit(m)}
                                  aria-label={t("models.access" as TK)}
                                />
                              </Tooltip>
                              <Tooltip content={t("common.delete" as TK)} relationship="label">
                                <Button
                                  size="small"
                                  appearance="subtle"
                                  icon={<DeleteRegular />}
                                  onClick={() => remove(m)}
                                  aria-label={t("common.delete" as TK)}
                                />
                              </Tooltip>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <FormOverlay
        open={edit !== null}
        onClose={() => {
          setEdit(null);
          setEditId("");
        }}
        title={t("models.editModel" as TK)}
        mode={overlayMode}
        dirty={edit !== null && editBase !== null && JSON.stringify(edit) !== editBase}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={saving}
              onClick={saveEdit}
              data-shortcut="save"
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Field label={t("models.modelId" as TK)}>
            <Input value={edit?.model_id ?? ""} disabled />
          </Field>
          <Field
            label={t("models.displayName" as TK)}
            hint={t("models.displayNameHint" as TK)}
          >
            <Input
              value={edit?.display_name ?? ""}
              placeholder={displayNamePlaceholder(edit?.model_id ?? "")}
              onChange={(_, d) =>
                setEdit((f) => (f ? { ...f, display_name: d.value } : f))
              }
            />
          </Field>
          <Field label={t("models.description" as TK)}>
            <Textarea
              value={edit?.description ?? ""}
              rows={3}
              onChange={(_, d) =>
                setEdit((f) => (f ? { ...f, description: d.value } : f))
              }
            />
          </Field>
          <Field label={t("models.category" as TK)}>
            <SearchSelect
              label={t("models.category" as TK)}
              value={[edit?.category_id ?? ""]}
              onChange={(v) =>
                setEdit((f) => (f ? { ...f, category_id: v[0] ?? "" } : f))
              }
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
              value={[edit?.brand ?? ""]}
              onChange={(v) =>
                setEdit((f) => (f ? { ...f, brand: v[0] ?? "" } : f))
              }
              options={[
                { value: "", label: t("models.brandAuto" as TK) },
                ...BRAND_KEYS.map((b) => ({ value: b, label: b })),
              ]}
              empty={t("common.empty" as TK)}
              noMatch={t("common.noMatch" as TK)}
            />
          </Field>
          <div className={styles.limits}>
            <Field label={t("models.limitContext" as TK)}>
              <Input
                type="number"
                value={edit?.limit_context ?? ""}
                placeholder="200000"
                onChange={(_, d) =>
                  setEdit((f) => (f ? { ...f, limit_context: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.limitInput" as TK)}>
              <Input
                type="number"
                value={edit?.limit_input ?? ""}
                onChange={(_, d) =>
                  setEdit((f) => (f ? { ...f, limit_input: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.limitOutput" as TK)}>
              <Input
                type="number"
                value={edit?.limit_output ?? ""}
                onChange={(_, d) =>
                  setEdit((f) => (f ? { ...f, limit_output: d.value } : f))
                }
              />
            </Field>
          </div>
          <Switch
            label={t("models.reasoning" as TK)}
            checked={edit?.reasoning ?? false}
            onChange={(_, d) =>
              setEdit((f) => (f ? { ...f, reasoning: d.checked } : f))
            }
          />
          <Field label={t("models.capabilities" as TK)}>
            <SearchSelect
              label={t("models.capabilities" as TK)}
              multiple
              value={CAP_WORDS.filter((w) => edit?.capabilities[w])}
              onChange={(next) =>
                setEdit((f) =>
                  f
                    ? {
                        ...f,
                        capabilities: CAP_WORDS.reduce(
                          (acc, w) => ({ ...acc, [w]: next.includes(w) }),
                          {} as EditState["capabilities"],
                        ),
                      }
                    : f,
                )
              }
              options={CAP_WORDS.map((w) => ({
                value: w,
                label: t(`models.capability_${w}` as TK),
              }))}
              empty={t("common.empty" as TK)}
              noMatch={t("common.noMatch" as TK)}
            />
          </Field>
          <div className={styles.limits}>
            <Field label={t("models.modalitiesInput" as TK)} hint={t("models.modalitiesHint" as TK)}>
              <Input
                type="text"
                value={edit?.modalities_input ?? ""}
                placeholder="text, image"
                onChange={(_, d) =>
                  setEdit((f) => (f ? { ...f, modalities_input: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.modalitiesOutput" as TK)} hint={t("models.modalitiesHint" as TK)}>
              <Input
                type="text"
                value={edit?.modalities_output ?? ""}
                placeholder="text"
                onChange={(_, d) =>
                  setEdit((f) => (f ? { ...f, modalities_output: d.value } : f))
                }
              />
            </Field>
          </div>
          <Field label={t("models.configLabel" as TK)} hint={t("models.configHint" as TK)}>
            <Textarea
              value={edit?.config ?? ""}
              rows={6}
              placeholder={t("models.configPlaceholder" as TK)}
              style={{ fontFamily: tokens.fontFamilyMonospace }}
              onChange={(_, d) => setEdit((f) => (f ? { ...f, config: d.value } : f))}
            />
          </Field>
          <Field label={t("models.configV2Label" as TK)} hint={t("models.configV2Hint" as TK)}>
            <Textarea
              value={edit?.config_v2 ?? ""}
              rows={6}
              placeholder={t("models.configV2Placeholder" as TK)}
              style={{ fontFamily: tokens.fontFamilyMonospace }}
              onChange={(_, d) => setEdit((f) => (f ? { ...f, config_v2: d.value } : f))}
            />
          </Field>
          <Switch
            label={t("models.availableLabel" as TK)}
            checked={edit?.enabled ?? true}
            onChange={(_, d) =>
              setEdit((f) => (f ? { ...f, enabled: d.checked } : f))
            }
          />
          <ModelsDevSection
            modelsDevId={edit?.models_dev_id ?? ""}
            autoSearchQuery={edit?.model_id ?? ""}
            onPick={(entry) => setEdit((f) => (f ? applyModelsDev(f, entry) : f))}
          />
        </div>
      </FormOverlay>

      <FormOverlay
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        title={t("models.batchTitle" as TK).replace("{count}", String(selected.size))}
        mode={overlayMode}
        dirty={
          batchDescOn ||
          batchDesc.trim() !== "" ||
          batchEnabled !== "unchanged" ||
          batchGroupsOn ||
          batchGroupIds.size > 0 ||
          batchConfigOn ||
          batchConfig.trim() !== "" ||
          batchConfigV2On ||
          batchConfigV2.trim() !== "" ||
          batchCapabilitiesOn ||
          Object.values(batchCapabilities).some(Boolean) ||
          batchReasoningOn ||
          batchLimitsOn ||
          batchCategoryOn ||
          batchCategoryId !== ""
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" disabled={saving} onClick={saveBatch} data-shortcut="apply">
              {t("common.apply" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Checkbox
                checked={batchDescOn}
                onChange={(_, d) => setBatchDescOn(!!d.checked)}
                label={t("models.batchDescLabel" as TK)}
              />
              <Field>
                <Textarea
                  value={batchDesc}
                  rows={3}
                  disabled={!batchDescOn}
                  placeholder={t("models.batchDescPlaceholder" as TK)}
                  onChange={(_, d) => setBatchDesc(d.value)}
                />
              </Field>
              <Field label={t("models.batchAvailability" as TK)}>
                <Dropdown
                  value={
                    batchEnabled === "unchanged"
                      ? t("models.batchUnchanged" as TK)
                      : batchEnabled === "enabled"
                        ? t("models.batchAvailable" as TK)
                        : t("models.batchHidden" as TK)
                  }
                  selectedOptions={[batchEnabled]}
                  onOptionSelect={(_, d) =>
                    setBatchEnabled((d.optionValue as BatchEnabled) ?? "unchanged")
                  }
                >
                  <Option value="unchanged">{t("models.batchUnchanged" as TK)}</Option>
                  <Option value="enabled">{t("models.batchAvailable" as TK)}</Option>
                  <Option value="disabled">{t("models.batchHidden" as TK)}</Option>
                </Dropdown>
              </Field>

              <Checkbox
                checked={batchGroupsOn}
                onChange={(_, d) => setBatchGroupsOn(!!d.checked)}
                label={t("models.batchAccessLabel" as TK)}
              />
              <div
                style={{
                  display: batchGroupsOn ? "flex" : "none",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <Input
                  contentBefore={<SearchRegular />}
                  placeholder={t("models.accessSearch" as TK)}
                  value={batchGroupSearch}
                  onChange={(_, d) => setBatchGroupSearch(d.value)}
                />
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    maxHeight: 180,
                    overflowY: "auto",
                  }}
                >
                  {customGroups.length === 0 ? (
                    <Text size={200} className={styles.dim}>
                      {t("models.accessNoGroups" as TK)}
                    </Text>
                  ) : (
                    customGroups
                      .filter((g) => {
                        const q = batchGroupSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          g.name.toLowerCase().includes(q) ||
                          (g.description ?? "").toLowerCase().includes(q)
                        );
                      })
                      .map((g) => (
                        <Checkbox
                          key={g.id}
                          checked={batchGroupIds.has(g.id)}
                          onChange={() => toggleBatchGroup(g.id)}
                          label={g.name}
                        />
                      ))
                  )}
                </div>
                <Text size={100} className={styles.dim}>
                  {t("models.batchAccessHint" as TK)}
                </Text>
              </div>

              <Checkbox
                checked={batchConfigOn}
                onChange={(_, d) => setBatchConfigOn(!!d.checked)}
                label={t("models.batchConfigLabel" as TK)}
              />
              <div
                style={{
                  display: batchConfigOn ? "flex" : "none",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <Textarea
                  value={batchConfig}
                  rows={5}
                  placeholder={t("models.configPlaceholder" as TK)}
                  style={{ fontFamily: tokens.fontFamilyMonospace }}
                  onChange={(_, d) => setBatchConfig(d.value)}
                />
              </div>

              <Checkbox
                checked={batchConfigV2On}
                onChange={(_, d) => setBatchConfigV2On(!!d.checked)}
                label={t("models.batchConfigV2Label" as TK)}
              />
              <div
                style={{
                  display: batchConfigV2On ? "flex" : "none",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <Textarea
                  value={batchConfigV2}
                  rows={5}
                  placeholder={t("models.configV2Placeholder" as TK)}
                  style={{ fontFamily: tokens.fontFamilyMonospace }}
                  onChange={(_, d) => setBatchConfigV2(d.value)}
                />
              </div>

              <div
                style={{
                  display: batchConfigOn || batchConfigV2On ? "flex" : "none",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <Dropdown
                  value={
                    batchConfigMode === "merge"
                      ? t("models.batchConfigMerge" as TK)
                      : t("models.batchConfigOverwrite" as TK)
                  }
                  selectedOptions={[batchConfigMode]}
                  onOptionSelect={(_, d) =>
                    setBatchConfigMode(
                      (d.optionValue as "merge" | "overwrite") ?? "merge",
                    )
                  }
                >
                  <Option value="merge">{t("models.batchConfigMerge" as TK)}</Option>
                  <Option value="overwrite">
                    {t("models.batchConfigOverwrite" as TK)}
                  </Option>
                </Dropdown>
                <Text size={100} className={styles.dim}>
                  {batchConfigMode === "merge"
                    ? t("models.batchConfigMergeHint" as TK)
                    : t("models.batchConfigOverwriteHint" as TK)}
                </Text>
              </div>

              <Checkbox
                checked={batchCapabilitiesOn}
                onChange={(_, d) => setBatchCapabilitiesOn(!!d.checked)}
                label={t("models.batchCapabilitiesLabel" as TK)}
              />
              <div
                style={{
                  display: batchCapabilitiesOn ? "flex" : "none",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                {CAP_WORDS.map((w) => (
                  <Checkbox
                    key={w}
                    label={w}
                    checked={batchCapabilities[w]}
                    onChange={(_, d) =>
                      setBatchCapabilities((prev) => ({
                        ...prev,
                        [w]: !!d.checked,
                      }))
                    }
                  />
                ))}
              </div>

              <Checkbox
                checked={batchReasoningOn}
                onChange={(_, d) => setBatchReasoningOn(!!d.checked)}
                label={t("models.batchReasoningLabel" as TK)}
              />
              <div style={{ display: batchReasoningOn ? "block" : "none" }}>
                <Dropdown
                  value={
                    batchReasoning === "unchanged"
                      ? t("models.batchUnchanged" as TK)
                      : batchReasoning === "enabled"
                        ? t("models.batchAvailable" as TK)
                        : t("models.batchHidden" as TK)
                  }
                  selectedOptions={[batchReasoning]}
                  onOptionSelect={(_, d) =>
                    setBatchReasoning(
                      (d.optionValue as BatchEnabled) ?? "unchanged",
                    )
                  }
                >
                  <Option value="unchanged">{t("models.batchUnchanged" as TK)}</Option>
                  <Option value="enabled">{t("models.batchAvailable" as TK)}</Option>
                  <Option value="disabled">{t("models.batchHidden" as TK)}</Option>
                </Dropdown>
              </div>

              <Checkbox
                checked={batchLimitsOn}
                onChange={(_, d) => setBatchLimitsOn(!!d.checked)}
                label={t("models.batchLimitsLabel" as TK)}
              />
              <div
                style={{
                  display: batchLimitsOn ? "flex" : "none",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <Field label={t("models.limitContext" as TK)}>
                  <Input
                    type="number"
                    value={batchLimitContext}
                    placeholder="200000"
                    style={{ width: 140 }}
                    onChange={(_, d) => setBatchLimitContext(d.value)}
                  />
                </Field>
                <Field label={t("models.limitInput" as TK)}>
                  <Input
                    type="number"
                    value={batchLimitInput}
                    style={{ width: 140 }}
                    onChange={(_, d) => setBatchLimitInput(d.value)}
                  />
                </Field>
                <Field label={t("models.limitOutput" as TK)}>
                  <Input
                    type="number"
                    value={batchLimitOutput}
                    style={{ width: 140 }}
                    onChange={(_, d) => setBatchLimitOutput(d.value)}
                  />
                </Field>
              </div>

              <Checkbox
                checked={batchCategoryOn}
                onChange={(_, d) => setBatchCategoryOn(!!d.checked)}
                label={t("models.batchCategoryLabel" as TK)}
              />
              <div style={{ display: batchCategoryOn ? "block" : "none" }}>
                <Dropdown
                  value={categoryLabel(batchCategoryId)}
                  selectedOptions={[batchCategoryId]}
                  onOptionSelect={(_, d) =>
                    setBatchCategoryId(d.optionValue ?? "")
                  }
                >
                  <Option value="">{t("models.filterUncategorized" as TK)}</Option>
                  {(categories.data ?? []).map((c) => (
                    <Option key={c.id} value={String(c.id)}>{c.name}</Option>
                  ))}
                </Dropdown>
              </div>
        </div>
      </FormOverlay>

      <FormOverlay
        open={create !== null}
        onClose={() => setCreate(null)}
        title={t("models.createTitle" as TK)}
        mode={overlayMode}
        dirty={
          create !== null &&
          (create.model_id.trim() !== "" ||
            create.display_name.trim() !== "" ||
            create.description.trim() !== "" ||
            create.upstream !== null ||
            create.upstreamSkipped ||
            create.formOpen ||
            create.config.trim() !== "" ||
            create.config_v2.trim() !== "" ||
            create.limit_context.trim() !== "" ||
            create.limit_input.trim() !== "" ||
            create.limit_output.trim() !== "" ||
            create.reasoning ||
            Object.values(create.capabilities).some(Boolean) ||
            create.modalities_input.trim() !== "" ||
            create.modalities_output.trim() !== "" ||
            create.brand.trim() !== "")
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={saving || !create?.formOpen}
              onClick={saveCreate}
              data-shortcut="apply"
            >
              {t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            style={{
              border: `1px solid ${tokens.colorNeutralStroke2}`,
              borderRadius: tokens.borderRadiusLarge,
              padding: 12,
              display: create?.upstreamSkipped ? "none" : "flex",
              flexDirection: "column",
              gap: 8,
              background: tokens.colorNeutralBackground2,
            }}
          >
            <Field label={t("models.pickUpstream" as TK)} hint={t("models.pickUpstreamHint" as TK)}>
              <UpstreamPicker
                source={providersSource}
                value={create?.upstream ?? null}
                onChange={(choice) =>
                  setCreate((f) => (f ? applyUpstream(f, choice) : f))
                }
              />
            </Field>
            <div>
              <Button
                appearance="subtle"
                onClick={() =>
                  setCreate((f) => (f ? { ...f, formOpen: true, upstreamSkipped: true, upstream: null } : f))
                }
              >
                {t("models.skipUpstream" as TK)}
              </Button>
            </div>
          </div>

          <div
            style={{
              display: create?.formOpen ? "flex" : "none",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <ModelsDevSection
              modelsDevId={create?.models_dev_id ?? ""}
              autoSearchQuery={create?.upstream?.upstream_model || create?.model_id || ""}
              onPick={(entry) => setCreate((f) => (f ? applyModelsDev(f, entry) : f))}
            />
            <Field label={t("models.modelId" as TK)}>
              <Input
                value={create?.model_id ?? ""}
                placeholder={t("models.modelIdPlaceholder" as TK)}
                onChange={(_, d) =>
                  setCreate((f) => (f ? { ...f, model_id: d.value } : f))
                }
              />
            </Field>
            <Field
              label={t("models.displayName" as TK)}
              hint={t("models.displayNameHint" as TK)}
            >
              <Input
                value={create?.display_name ?? ""}
                placeholder={displayNamePlaceholder(create?.model_id ?? "")}
                onChange={(_, d) =>
                  setCreate((f) => (f ? { ...f, display_name: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.description" as TK)}>
              <Textarea
                value={create?.description ?? ""}
                rows={2}
                onChange={(_, d) =>
                  setCreate((f) => (f ? { ...f, description: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.category" as TK)}>
              <SearchSelect
                label={t("models.category" as TK)}
                value={[create?.category_id ?? ""]}
                onChange={(v) =>
                  setCreate((f) => (f ? { ...f, category_id: v[0] ?? "" } : f))
                }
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
                value={[create?.brand ?? ""]}
                onChange={(v) =>
                  setCreate((f) => (f ? { ...f, brand: v[0] ?? "" } : f))
                }
                options={[
                  { value: "", label: t("models.brandAuto" as TK) },
                  ...BRAND_KEYS.map((b) => ({ value: b, label: b })),
                ]}
                empty={t("common.empty" as TK)}
                noMatch={t("common.noMatch" as TK)}
              />
            </Field>

            <div className={styles.limits}>
              <Field label={t("models.limitContext" as TK)}>
                <Input
                  type="number"
                  value={create?.limit_context ?? ""}
                  placeholder="200000"
                  onChange={(_, d) =>
                    setCreate((f) => (f ? { ...f, limit_context: d.value } : f))
                  }
                />
              </Field>
              <Field label={t("models.limitInput" as TK)}>
                <Input
                  type="number"
                  value={create?.limit_input ?? ""}
                  onChange={(_, d) =>
                    setCreate((f) => (f ? { ...f, limit_input: d.value } : f))
                  }
                />
              </Field>
              <Field label={t("models.limitOutput" as TK)}>
                <Input
                  type="number"
                  value={create?.limit_output ?? ""}
                  onChange={(_, d) =>
                    setCreate((f) => (f ? { ...f, limit_output: d.value } : f))
                  }
                />
              </Field>
            </div>

            <Switch
              label={t("models.reasoning" as TK)}
              checked={create?.reasoning ?? false}
              onChange={(_, d) =>
                setCreate((f) => (f ? { ...f, reasoning: d.checked } : f))
              }
            />
            <Field label={t("models.capabilities" as TK)}>
              <SearchSelect
                label={t("models.capabilities" as TK)}
                multiple
                value={CAP_WORDS.filter((word) => create?.capabilities[word])}
                onChange={(next) =>
                  setCreate((f) =>
                    f
                      ? {
                          ...f,
                          capabilities: CAP_WORDS.reduce(
                            (acc, word) => ({ ...acc, [word]: next.includes(word) }),
                            {} as EditState["capabilities"],
                          ),
                        }
                      : f,
                  )
                }
                options={CAP_WORDS.map((word) => ({
                  value: word,
                  label: t(`models.capability_${word}` as TK),
                }))}
                empty={t("common.empty" as TK)}
                noMatch={t("common.noMatch" as TK)}
              />
            </Field>
            <div className={styles.limits}>
              <Field label={t("models.modalitiesInput" as TK)} hint={t("models.modalitiesHint" as TK)}>
                <Input
                  type="text"
                  value={create?.modalities_input ?? ""}
                  placeholder="text, image"
                  onChange={(_, d) =>
                    setCreate((f) => (f ? { ...f, modalities_input: d.value } : f))
                  }
                />
              </Field>
              <Field label={t("models.modalitiesOutput" as TK)} hint={t("models.modalitiesHint" as TK)}>
                <Input
                  type="text"
                  value={create?.modalities_output ?? ""}
                  placeholder="text"
                  onChange={(_, d) =>
                    setCreate((f) => (f ? { ...f, modalities_output: d.value } : f))
                  }
                />
              </Field>
            </div>
            <Field label={t("models.configLabel" as TK)} hint={t("models.configHint" as TK)}>
              <Textarea
                value={create?.config ?? ""}
                rows={6}
                placeholder={t("models.configPlaceholder" as TK)}
                style={{ fontFamily: tokens.fontFamilyMonospace }}
                onChange={(_, d) =>
                  setCreate((f) => (f ? { ...f, config: d.value } : f))
                }
              />
            </Field>
            <Field label={t("models.configV2Label" as TK)} hint={t("models.configV2Hint" as TK)}>
              <Textarea
                value={create?.config_v2 ?? ""}
                rows={6}
                placeholder={t("models.configV2Placeholder" as TK)}
                style={{ fontFamily: tokens.fontFamilyMonospace }}
                onChange={(_, d) =>
                  setCreate((f) => (f ? { ...f, config_v2: d.value } : f))
                }
              />
            </Field>
            <Switch
              label={t("models.availableLabel" as TK)}
              checked={create?.enabled ?? true}
              onChange={(_, d) =>
                setCreate((f) => (f ? { ...f, enabled: d.checked } : f))
              }
            />
          </div>
        </div>
      </FormOverlay>

      <FormOverlay
        open={groupEdit !== null}
        onClose={() => setGroupEdit(null)}
        title={t("models.accessTitle" as TK)}
        mode={overlayMode}
        dirty={groupEdit !== null && groupEditBase !== null && JSON.stringify([...groupEdit.ids].sort()) !== groupEditBase}
        actions={(cancel) => (
          <>
            {isOwner ? (
              <Button
                appearance="subtle"
                icon={<AddRegular />}
                onClick={openNewGroup}
                style={{ whiteSpace: "nowrap", flexShrink: 0, marginInlineEnd: "auto" }}
              >
                {t("models.createGroup" as TK)}
              </Button>
            ) : null}
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" disabled={saving} onClick={saveGroups} data-shortcut="save">
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
              <Text size={200} className={styles.dim}>
                {t("models.accessHelp" as TK).replace(
                  "{id}",
                  groupEdit?.model_id ?? "",
                )}
              </Text>
              <Input
                contentBefore={<SearchRegular />}
                placeholder={t("models.accessSearch" as TK)}
                value={groupSearch}
                onChange={(_, d) => setGroupSearch(d.value)}
              />
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  maxHeight: 280,
                  overflowY: "auto",
                }}
              >
                {customGroups.length === 0 ? (
                  <Text size={200} className={styles.dim}>
                    {t("models.accessNoGroups" as TK)}
                  </Text>
                ) : (
                  customGroups
                    .filter((g) => {
                      const q = groupSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        g.name.toLowerCase().includes(q) ||
                        (g.description ?? "").toLowerCase().includes(q)
                      );
                    })
                    .map((g) => (
                      <div
                        key={g.id}
                        style={{ display: "flex", alignItems: "center", gap: 8 }}
                      >
                        <Checkbox
                          checked={groupEdit?.ids.has(g.id) ?? false}
                          onChange={() => toggleGroup(g.id)}
                          label={g.name}
                        />
                        <Tooltip
                          content={t("models.groupModelCountTooltip" as TK)}
                          relationship="description"
                        >
                          <Badge appearance="outline" color="informative" size="small">
                            {t("roleGroups.modelCount" as TK).replace(
                              "{count}",
                              String(g.model_count),
                            )}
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
              {t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
              <Field label={t("roleGroups.name" as TK)}>
                <Input
                  value={newGroup?.name ?? ""}
                  autoFocus
                  onChange={(_, d) =>
                    setNewGroup((g) => (g ? { ...g, name: d.value } : g))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveNewGroup();
                  }}
                />
              </Field>
              <Field label={t("roleGroups.description" as TK)}>
                <Input
                  value={newGroup?.description ?? ""}
                  onChange={(_, d) =>
                    setNewGroup((g) => (g ? { ...g, description: d.value } : g))
                  }
                />
              </Field>
              <Text size={200} className={styles.dim}>
                {t("models.createGroupNote" as TK)}
              </Text>
        </div>
      </FormOverlay>

      <FormOverlay
        open={categoryOpen}
        onClose={() => setCategoryOpen(false)}
        title={t("models.createCategory" as TK)}
        mode={overlayMode}
        dirty={categoryName.trim() !== ""}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={categorySaving || !categoryName.trim()}
              onClick={() => void saveCategory()}
            >
              {t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
              <Field label={t("models.categoryName" as TK)}>
                <Input
                  value={categoryName}
                  autoFocus
                  onChange={(_, d) => setCategoryName(d.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveCategory();
                  }}
                />
              </Field>
        </div>
      </FormOverlay>
      <FormOverlay
        open={manageCategoriesOpen}
        onClose={() => setManageCategoriesOpen(false)}
        title={t("models.manageCategories" as TK)}
        mode={overlayMode}
        actions={(cancel) => (
          <Button appearance="secondary" onClick={cancel}>
            {t("common.close" as TK)}
          </Button>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          <Button
            icon={<FolderAddRegular />}
            style={{ alignSelf: "flex-start", minHeight: 32 }}
            onClick={() => setCategoryOpen(true)}
          >
            {t("models.createCategory" as TK)}
          </Button>
          {(categories.data ?? []).map((category) => (
            <div key={category.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                <Text truncate>{category.name}</Text>
                <Badge appearance="outline" color="informative" size="small">
                  {t("models.modelCount" as TK).replace(
                    "{count}",
                    String(categoryCounts.byCategory.get(category.id) ?? 0),
                  )}
                </Badge>
              </div>
              <Tooltip content={t("common.delete" as TK)} relationship="label">
                <Button appearance="subtle" icon={<DeleteRegular />} aria-label={t("common.delete" as TK)} onClick={() => void deleteCategory(category)} />
              </Tooltip>
            </div>
          ))}
          {providerPassthrough.map(({ slug, name }) => (
            <div key={slug} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                <Text truncate>{name}</Text>
                <Badge appearance="tint" color="informative" shape="rounded">{`${slug}/`}</Badge>
                <Badge appearance="outline" color="informative" size="small">
                  {t("models.modelCount" as TK).replace(
                    "{count}",
                    String(categoryCounts.byProvider.get(slug) ?? 0),
                  )}
                </Badge>
              </div>
              <Tooltip content={t("common.delete" as TK)} relationship="label">
                <Button appearance="subtle" icon={<DeleteRegular />} aria-label={t("common.delete" as TK)} onClick={() => void deleteProviderGroup(slug, name)} />
              </Tooltip>
            </div>
          ))}
        </div>
      </FormOverlay>

      <ModelDetailDialog
        model={detail}
        roleGroups={roleGroups.data ?? []}
        onClose={() => setDetail(null)}
        onEdit={(m) => {
          setDetail(null);
          openEdit(m);
        }}
        onAccess={(m) => {
          setDetail(null);
          openGroupEdit(m);
        }}
        onRoute={(m) => setRouteId(m.model_id)}
        onDelete={(m) => {
          setDetail(null);
          void remove(m);
        }}
      />

      {routeId ? (
        <ModelRouteDialog modelId={routeId} onClose={() => setRouteId("")} />
      ) : null}
    </div>
  );
}

// ModelDetailDialog is the click-through for a model card: the card's metadata
// plus the recent-traffic health summary and — staff only — every route
// candidate's own figures. The standalone Health page was folded into Models /
// Nodes, so this is where its per-model half now lives.
function ModelDetailDialog({
  model,
  roleGroups,
  onClose,
  onEdit,
  onAccess,
  onRoute,
  onDelete,
}: {
  model: ModelEntry | null;
  roleGroups: RoleGroup[];
  onClose: () => void;
  onEdit: (m: ModelEntry) => void;
  onAccess: (m: ModelEntry) => void;
  onRoute: (m: ModelEntry) => void;
  onDelete: (m: ModelEntry) => void;
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const styles = useStyles();
  const { isStaff } = useAuth();
  const detail = useAsync<ModelDetailResponse>(
    () =>
      model
        ? api.get("/api/health/model", { model_id: model.model_id })
        : Promise.resolve({ model_id: "", health: null, upstreams: [] }),
    [model?.model_id],
  );

  const overlayMode = useOverlayMode();
  if (!model) return null;
  // The drawer (PreferenceSurface) fills the viewport height; in drawer mode
  // Dialog drops its centred scale motion so the panel slides in from the
  // right instead of scaling in place.
  const health = detail.data?.health ?? model.health ?? null;
  // Members never receive the upstream list, but gate the render too so a stale
  // payload cannot surface provider names.
  const upstreams = isStaff ? detail.data?.upstreams ?? [] : [];
  const caps = MODEL_CAPABILITIES.filter((c) =>
    Boolean((model.capabilities as Record<string, unknown>)[c]),
  );
  const mods = (model.modalities ?? {}) as Record<string, unknown>;
  const groupNames = isStaff
    ? model.allowed_role_group_ids
        .map((id) => roleGroups.find((g) => g.id === id)?.name)
        .filter((name): name is string => Boolean(name))
    : [];
  const isPassthrough = !!model.provider;

  return (
    <PreferenceDialog open onOpenChange={(_, d) => !d.open && onClose()}>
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
              ...(overlayMode === "drawer"
                ? { overflowY: "auto", flex: "1 1 auto", minHeight: 0 }
                : {}),
            }}
          >
            {model.description ? (
              <Text size={200} style={{ whiteSpace: "pre-line" }}>
                {model.description}
              </Text>
            ) : (
              <Text size={200} className={styles.dim}>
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
              {!isStaff ? (
                <Text size={200} className={styles.dim}>
                  {model.allowed_role_group_ids.length === 0
                    ? t("models.accessStaffOnly" as TK)
                    : t("models.accessCount" as TK).replace(
                        "{count}",
                        String(model.allowed_role_group_ids.length),
                      )}
                </Text>
              ) : groupNames.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {groupNames.map((name) => (
                    <Badge key={name} appearance="tint" color="informative">
                      {name}
                    </Badge>
                  ))}
                </div>
              ) : (
                <Text size={200} className={styles.dim}>
                  {t("models.accessStaffOnly" as TK)}
                </Text>
              )}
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
                    onClick={() => onRoute(model)}
                  >
                    {t("models.route" as TK)}
                  </Button>
                )}
                <Button
                  appearance="subtle"
                  style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  icon={<EditRegular />}
                  onClick={() => onEdit(model)}
                >
                  {t("common.edit" as TK)}
                </Button>
                <Button
                  appearance="subtle"
                  style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  icon={<PeopleTeamRegular />}
                  onClick={() => onAccess(model)}
                >
                  {t("models.access" as TK)}
                </Button>
                <Button
                  appearance="subtle"
                  style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  icon={<DeleteRegular />}
                  onClick={() => onDelete(model)}
                >
                  {t("common.delete" as TK)}
                </Button>
              </div>
            )}
            <Button
              appearance="primary"
              style={{ whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={onClose}
            >
              {t("common.close" as TK)}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </PreferenceDialog>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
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

// Normalise a model id for comparison: lowercase, unify separators, and keep
// version/flash/pro/thinking tokens intact so distinct models stay distinct.
function normalizeModelKey(value: string): string {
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
function modelsDevSearchTerm(value: string): string {
  const key = normalizeModelKey(value);
  const slash = key.lastIndexOf("/");
  const tail = slash >= 0 ? key.slice(slash + 1) : key;
  return tail || key;
}

function ModelsDevSection({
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
