import {
  Badge,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Option,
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
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  EditRegular,
  FolderAddRegular,
  PeopleTeamRegular,
  SearchRegular,
  StackRegular,
} from "@fluentui/react-icons";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api } from "../api/client";
import { useSiteConfig } from "../site/SiteConfigContext";
import { useAuth } from "../auth/AuthContext";
import type {
  ModelCategory,
  ModelEntry,
  RoleGroup,
} from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { UpstreamPicker, useUpstreams } from "../components/UpstreamPicker";
import type { UpstreamChoice } from "../components/UpstreamPicker";
import { BRAND_KEYS } from "../components/brand_icons";
import { useModelCards, MODEL_CATALOG_CHANGED } from "../components/ModelCards";
import {
  applyModelsDev,
  BrandIcon,
  displayNamePlaceholder,
  intOrEmpty,
  MODEL_CAPABILITIES,
  ModelsDevSection,
  parseConfig,
  parseModalities,
  providerNameOf,
  providerSlugOf,
  relativeHealthTime,
  type BatchEnabled,
  type CreateState,
  type EditState,
} from "../components/ModelFormParts";
import {
  Field,
EmptyState,
  ErrorText,
  FormOverlay,
  Loading,
  PageHeader,
  SearchSelect,
  FilterBuilder,
  validFilter,
  openRowActions,
  type RowAction,
  type FilterCondition,
  type FilterField,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";
import { useQuerySearch, useQueryState } from "../lib/queryState";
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

export function Models() {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const styles = useStyles();
  const notify = useNotify();
  const confirm = useConfirm();
  const { isStaff } = useAuth();
  const catalog = useAsync<ModelEntry[]>(() => api.get("/api/models"));
  const roleGroups = useAsync<RoleGroup[]>(() =>
    isStaff ? api.get("/api/admin/role-groups") : Promise.resolve([]),
  );
  const categories = useAsync<ModelCategory[]>(
    () => api.get<ModelCategory[]>("/api/models/categories").catch(() => []),
    [],
  );
  const providersSource = useUpstreams(isStaff);
  const CAP_WORDS = MODEL_CAPABILITIES;
  const customGroups = (roleGroups.data ?? []).filter((g) => !g.builtin);

  // The big search box and the structured filter set are kept in the URL, so a
  // filtered view can be reloaded and shared.
  const searchState = useQuerySearch("q");
  const search = searchState.search;
  const [encoded, setEncoded] = useQueryState("filters", "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const items = catalog.data ?? [];
  const cards = useModelCards();
  // A global card save/delete broadcasts a refresh, so an open Models page
  // catches changes made from another page's card.
  useEffect(() => {
    const onChanged = () => catalog.reload();
    window.addEventListener(MODEL_CATALOG_CHANGED, onChanged);
    return () => window.removeEventListener(MODEL_CATALOG_CHANGED, onChanged);
  }, [catalog]);
  const openDetail = (m: ModelEntry) => cards.open("model", m.model_id);
  const openEdit = (m: ModelEntry) => cards.open("edit", m.model_id);
  const openGroupEdit = (m: ModelEntry) => cards.open("access", m.model_id);
  const openRoute = (m: ModelEntry) => cards.open("route", m.model_id);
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

  const filterFields = useMemo<FilterField[]>(() => {
    const all: FilterField[] = [
      {
        id: "availability",
        label: t("models.filterAvailability" as TK),
        type: "choice",
        options: [
          { value: "enabled", label: t("common.enabled" as TK) },
          { value: "hidden", label: t("models.unavailableHidden" as TK) },
        ],
      },
      {
        id: "category",
        label: t("models.filterCategory" as TK),
        type: "choice",
        options: [
          { value: "uncategorized", label: t("models.filterUncategorized" as TK) },
          ...(categories.data ?? []).map((c) => ({ value: String(c.id), label: c.name })),
          ...providerPassthrough.map(({ slug, name }) => ({
            value: `provider:${slug}`,
            label: `${name} · ${t("models.providerBadge" as TK)}`,
          })),
        ],
      },
    ];
    if (isStaff) {
      all.push({
        id: "group",
        label: t("models.filterGroup" as TK),
        type: "set",
        options: [
          { value: "unassigned", label: t("models.filterUnassigned" as TK) },
          ...(roleGroups.data ?? [])
            .filter((g) => !g.builtin)
            .map((g) => ({ value: String(g.id), label: g.name })),
        ],
      });
    }
    all.push({
      id: "capability",
      label: t("models.filterCapabilities" as TK),
      type: "set",
      options: MODEL_CAPABILITIES.map((cap) => ({
        value: cap,
        label: t(`models.capability_${cap}` as TK),
      })),
    });
    return all;
  }, [t, categories.data, providerPassthrough, isStaff, roleGroups.data]);

  const conditions = useMemo<FilterCondition[]>(() => {
    try {
      const data: unknown = JSON.parse(encoded);
      return Array.isArray(data)
        ? data.filter((c): c is FilterCondition => !!c && validFilter(filterFields, c))
        : [];
    } catch {
      return [];
    }
  }, [encoded, filterFields]);

  function matchesCondition(m: ModelEntry, c: FilterCondition): boolean {
    const unary = c.operator === "empty" || c.operator === "notEmpty";
    const actualCategory = m.provider
      ? `provider:${providerSlugOf(m)}`
      : m.category_id != null
        ? String(m.category_id)
        : "uncategorized";
    switch (c.field) {
      case "availability": {
        const actual = m.enabled ? "enabled" : "hidden";
        if (unary) return false;
        if (c.operator === "ne") return actual !== c.values[0];
        if (c.operator === "notIn") return !c.values.includes(actual);
        if (c.operator === "in") return c.values.includes(actual);
        return actual === c.values[0];
      }
      case "category": {
        if (unary) return c.operator === "empty" ? m.category_id == null && !m.provider : m.category_id != null || !!m.provider;
        if (c.operator === "ne") return actualCategory !== c.values[0];
        if (c.operator === "notIn") return !c.values.includes(actualCategory);
        if (c.operator === "in") return c.values.includes(actualCategory);
        return actualCategory === c.values[0];
      }
      case "group": {
        const ids = new Set(
          c.values.filter((v) => v !== "unassigned").map(Number).filter((n) => !Number.isNaN(n)),
        );
        const hasUnassigned = m.allowed_role_group_ids.length === 0;
        const matchesSet = c.values.includes("unassigned") && hasUnassigned
          ? true
          : m.allowed_role_group_ids.some((gid) => ids.has(gid));
        switch (c.operator) {
          case "empty": return hasUnassigned;
          case "notEmpty": return !hasUnassigned;
          case "none": {
            const noneUnassigned = c.values.includes("unassigned") && hasUnassigned;
            const noneId = m.allowed_role_group_ids.some((gid) => ids.has(gid));
            return !noneUnassigned && !noneId;
          }
          case "all": {
            const wantedIds = [...ids];
            const allIds = wantedIds.every((gid) => m.allowed_role_group_ids.includes(gid));
            const unassignedOk = !c.values.includes("unassigned") || hasUnassigned;
            return allIds && unassignedOk;
          }
          default: return matchesSet;
        }
      }
      case "capability": {
        const caps = (m.capabilities ?? {}) as Record<string, unknown>;
        const has = (cap: string) => Boolean(caps[cap]);
        switch (c.operator) {
          case "empty": return c.values.every((v) => !has(v)) && c.values.length === 0;
          case "notEmpty": return c.values.some(has);
          case "none": return c.values.every((v) => !has(v));
          case "all": return c.values.every(has);
          default: return c.values.some(has);
        }
      }
      default:
        return true;
    }
  }

  const filtered = items.filter((m) => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length) {
      const haystack = [m.model_id, m.display_name ?? "", m.description ?? "", m.provider_name ?? ""]
        .join(" ")
        .toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return conditions.every((c) => matchesCondition(m, c));
  });

  // Keep the old categoryFilterLabel behavior for deleteCategory cleanup below.
  const filterCategory = conditions.find((c) => c.field === "category")?.values[0] ?? "all";

// Unserved = exposed models whose route resolves to no enabled upstream. The
// backend computes ``unserved`` with the same logic the clean action deletes,
// so the count shown in the confirm matches exactly what gets removed.
const unserved = items.filter((m) => !m.provider && m.unserved === true);
const cleanable = items.filter((m) => !m.provider && m.unserved === true);

  // Model counts per group for the "manage groups" dialog: the pill answers
  // "how much lives in here", so it is computed from the full catalog rather
  // than the filtered view.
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
      if (filterCategory === String(category.id)) {
        const next = conditions.map((c) =>
          c.field === "category" ? { ...c, values: ["uncategorized"] } : c,
        );
        setEncoded(next.length ? JSON.stringify(next) : "");
      }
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

      <div style={{ marginBottom: 12 }}>
        <Input
          size="large"
          className={styles.search}
          style={{ width: "100%", fontSize: tokens.fontSizeBase400 }}
          contentBefore={<SearchRegular />}
          placeholder={t("models.search" as TK)}
          {...searchState.inputProps}
        />
      </div>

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
        <FilterBuilder
          fields={filterFields}
          value={conditions}
          onChange={(next) => setEncoded(next.length ? JSON.stringify(next) : "")}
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
                            openDetail(m);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openDetail(m);
                            }
                          }}
                          aria-label={t("models.viewDetail" as TK).replace("{id}", m.model_id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (!isStaff) return;
                            const rowActions: RowAction[] = [
                              ...(!m.provider
                                ? [{ id: "route", label: t("models.route" as TK), icon: <ArrowRoutingRegular />, onRun: () => openRoute(m) }]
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
                                    onClick={() => openRoute(m)}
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

    </div>
  );
}

