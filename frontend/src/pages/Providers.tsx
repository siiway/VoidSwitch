import {
  Badge,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Option,
  Popover,
  PopoverSurface,
  SpinButton,
  Spinner,
  Switch,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  SearchBox,
  TableRow,
  Text,
  Textarea,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowLeftRegular,
  ArrowRightRegular,
  ArrowSwapRegular,
  ArrowSyncRegular,
  ArrowUpRegular,
  CheckmarkCircleRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  EditRegular,
  EyeRegular,
  KeyRegular,
  PinOffRegular,
  PinRegular,
  ProhibitedRegular,
  StackRegular,
} from "@fluentui/react-icons";
import { useEffect, useState, useMemo, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type {
  AdapterMeta,
  ApiKey,
  KeySelectMode,
  NewApiMode,
  NodeGroup,
  Provider,
  SelectiveIgnoreRule,
} from "../api/types";
import type { Translations } from "../i18n/locales/en";
import {
  Field,
DataTable,
  ErrorText,
  Loading,
  PageHeader,
  Pager,
  EmptyState,
  useAsync,
  useConfirm,
  useNotify,
  useNotifyToast,
  useRowClasses,
  useCellClasses,
} from "../components/ui";
import { queryNumber, useQuerySearch, useQueryState } from "../lib/queryState";
import { usePageSize, useOverlayMode, usePreference } from "../lib/prefs";
import { FilterBuilder, FormOverlay, validFilter, ColumnOptions, ColumnResizeHandle, columnTableStyle, visibleColumns, nextSort, useColumnReorder, matchesWildcard, useRowActionsMenu, type RowAction, type FilterCondition, type FilterField, type ColumnLayout, type LayoutColumn, type ListSort } from "../components/ui";
import { ProviderCatalogPanel } from "../components/ProviderCatalogPanel";
import {
  CATALOG_STATE_COLORS,
  providerCatalogApi,
  type CatalogState,
} from "../components/providerCatalog";

import { KeyRevealDialog } from "../components/KeyRevealDialog";

type TK = keyof Translations;

interface FormState {
  id?: number;
  name: string;
  slug: string;
  type: string;
  base_url: string;
  models: string;
  enabled: boolean;
  drop_opencode_identity_block: boolean;
  retry_on_zero_token: boolean;
  // OpenAI-style upstreams: remap ``role: "developer"`` to ``system`` on the
  // way out. Default true (safe for the majority of OpenAI-compatible
  // upstreams that reject ``developer``); operators turn it off per provider
  // for upstreams that speak the modern schema natively.
  normalize_developer_role_to_system: boolean;
  node_group_id: number | null;
  node_group_direct: boolean;
  key_select_mode: KeySelectMode;
  rate_limit_cooldown_seconds: number;
  passthrough_enabled: boolean;
  passthrough_models: string;
  sync_enabled?: boolean;
  sync_interval_seconds?: number;
  sync_url?: string;
  new_api_mode: NewApiMode;
  protected_error_retry_enabled: boolean;
  selective_ignore_rules: RuleFormState[];
  initial_keys: string;
  initial_keys_pool: string;
}

interface RuleFormState extends SelectiveIgnoreRule {
  localKey: string;
  body_substrings_text: string;
}

let nextRuleKey = 0;

function makeRule(rule?: SelectiveIgnoreRule): RuleFormState {
  nextRuleKey += 1;
  return {
    localKey: `selective-ignore-rule-${nextRuleKey}`,
    name: rule?.name ?? "",
    enabled: rule?.enabled ?? true,
    status_codes: rule?.status_codes ?? "",
    body_substrings: rule?.body_substrings ?? [],
    body_substrings_text: (rule?.body_substrings ?? []).join("\n"),
  };
}

function statusExpressionError(value: string): "format" | "range" | null {
  const expression = value.trim();
  if (!expression) return null;
  const parts = expression.split(",");
  for (const part of parts) {
    const match = part.trim().match(/^(\d{3})(?:\s*-\s*(\d{3}))?$/);
    if (!match) return "format";
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 100 || start > 599 || end < 100 || end > 599 || start > end) {
      return "range";
    }
  }
  return null;
}

function normalizeStatusExpression(value: string): string {
  return value
    .split(",")
    .map((part) => part.trim().replace(/\s*-\s*/, "-"))
    .filter(Boolean)
    .join(", ");
}

function ruleBodySubstrings(rule: RuleFormState): string[] {
  return rule.body_substrings_text
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean);
}

function ruleValidation(rule: RuleFormState) {
  const statusError = statusExpressionError(rule.status_codes);
  return {
    name: rule.name.trim() ? null : "name",
    status: statusError,
    conditions:
      !rule.status_codes.trim() && ruleBodySubstrings(rule).length === 0
        ? "conditions"
        : null,
  } as const;
}

// The catalog states a provider row can carry; mirrored for the filter choices
// and the status badge.
const CATALOG_STATE_OPTIONS: CatalogState[] = [
  "idle",
  "syncing",
  "ok",
  "failed",
  "auth_failed",
  "disabled",
  "anomaly",
];

// Whether the dialog's draft differs from the values it opened with. Compared
// field by field so the many nested rule objects do not rely on key order.
function formDirty(a: FormState, b: FormState): boolean {
  const keys = Object.keys(b) as (keyof FormState)[];
  return keys.some((key) => {
    if (key === "selective_ignore_rules") {
      return (
        JSON.stringify(a.selective_ignore_rules.map(stripRule)) !==
        JSON.stringify(b.selective_ignore_rules.map(stripRule))
      );
    }
    return a[key] !== b[key];
  });
}

function stripRule(rule: RuleFormState) {
  return {
    name: rule.name,
    enabled: rule.enabled,
    status_codes: rule.status_codes,
    body_substrings_text: rule.body_substrings_text,
  };
}

const EMPTY: FormState = {
  name: "",
  slug: "",
  type: "openai",
  base_url: "",
  models: "",
  enabled: true,
  drop_opencode_identity_block: false,
  retry_on_zero_token: false,
  normalize_developer_role_to_system: true,
  node_group_id: null,
  node_group_direct: false,
  key_select_mode: "round_robin",
  rate_limit_cooldown_seconds: 0,
  passthrough_enabled: false,
  passthrough_models: "",
  sync_enabled: true, sync_interval_seconds: 0, sync_url: "",
  new_api_mode: "auto",
  protected_error_retry_enabled: false,
  selective_ignore_rules: [],
  initial_keys: "",
  initial_keys_pool: "",
};

function SelectiveIgnoreRuleEditor({
  form,
  setForm,
}: {
  form: FormState | null;
  setForm: Dispatch<SetStateAction<FormState | null>>;
}) {
  const { t } = useTranslation();
  const addButtonRef = useRef<HTMLButtonElement>(null);

  function updateRule(
    localKey: string,
    update: Partial<RuleFormState>,
  ) {
    setForm((current) =>
      current
        ? {
            ...current,
            selective_ignore_rules: current.selective_ignore_rules.map((rule) =>
              rule.localKey === localKey ? { ...rule, ...update } : rule,
            ),
          }
        : current,
    );
  }

  function addRule() {
    const rule = makeRule();
    setForm((current) =>
      current
        ? {
            ...current,
            selective_ignore_rules: [...current.selective_ignore_rules, rule],
          }
        : current,
    );
    requestAnimationFrame(() =>
      document.getElementById(`${rule.localKey}-name`)?.focus(),
    );
  }

  function moveRule(index: number, offset: -1 | 1) {
    setForm((current) => {
      if (!current) return current;
      const rules = [...current.selective_ignore_rules];
      const target = index + offset;
      if (target < 0 || target >= rules.length) return current;
      [rules[index], rules[target]] = [rules[target], rules[index]];
      return { ...current, selective_ignore_rules: rules };
    });
  }

  function deleteRule(localKey: string) {
    setForm((current) =>
      current
        ? {
            ...current,
            selective_ignore_rules: current.selective_ignore_rules.filter(
              (rule) => rule.localKey !== localKey,
            ),
          }
        : current,
    );
    requestAnimationFrame(() => addButtonRef.current?.focus());
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: 12,
        border: `1px solid ${tokens.colorNeutralStroke2}`,
        borderRadius: tokens.borderRadiusLarge,
      }}
    >
      <div>
        <Text weight="semibold">
          {t("providers.selectiveIgnoreRules" as TK)}
        </Text>
        <div style={{ color: tokens.colorNeutralForeground3, fontSize: 12 }}>
          {t("providers.selectiveIgnoreRulesHint" as TK)}
        </div>
      </div>
      {(form?.selective_ignore_rules ?? []).map((rule, index) => {
        const validation = ruleValidation(rule);
        const conditionMessage = validation.conditions
          ? t("providers.ruleConditionsRequired" as TK)
          : undefined;
        return (
          <div
            key={rule.localKey}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 10,
              padding: 12,
              borderRadius: tokens.borderRadiusMedium,
              background: tokens.colorNeutralBackground2,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Switch
                label={t("providers.ruleEnabled" as TK)}
                checked={rule.enabled}
                onChange={(_, d) =>
                  updateRule(rule.localKey, { enabled: d.checked })
                }
              />
              <div style={{ display: "flex" }}>
                <Tooltip content={t("providers.ruleMoveUp" as TK)} relationship="label">
                  <Button
                    appearance="subtle"
                    icon={<ArrowUpRegular />}
                    disabled={index === 0}
                    onClick={() => moveRule(index, -1)}
                    aria-label={t("providers.ruleMoveUp" as TK)}
                  />
                </Tooltip>
                <Tooltip content={t("providers.ruleMoveDown" as TK)} relationship="label">
                  <Button
                    appearance="subtle"
                    icon={<ArrowDownRegular />}
                    disabled={index === (form?.selective_ignore_rules.length ?? 0) - 1}
                    onClick={() => moveRule(index, 1)}
                    aria-label={t("providers.ruleMoveDown" as TK)}
                  />
                </Tooltip>
                <Tooltip content={t("providers.ruleDelete" as TK)} relationship="label">
                  <Button
                    appearance="subtle"
                    icon={<DeleteRegular />}
                    onClick={() => deleteRule(rule.localKey)}
                    aria-label={t("providers.ruleDelete" as TK)}
                  />
                </Tooltip>
              </div>
            </div>
            <Field
              label={t("providers.ruleName" as TK)}
              required
              validationState={validation.name ? "error" : "none"}
              validationMessage={
                validation.name ? t("providers.ruleNameRequired" as TK) : undefined
              }
            >
              <Input
                id={`${rule.localKey}-name`}
                value={rule.name}
                onChange={(_, d) => updateRule(rule.localKey, { name: d.value })}
              />
            </Field>
            <Field
              label={t("providers.ruleStatusCodes" as TK)}
              hint={t("providers.ruleStatusCodesHint" as TK)}
              validationState={validation.status || validation.conditions ? "error" : "none"}
              validationMessage={
                validation.status === "format"
                  ? t("providers.ruleStatusInvalid" as TK)
                  : validation.status === "range"
                    ? t("providers.ruleStatusRangeInvalid" as TK)
                    : conditionMessage
              }
            >
              <Input
                value={rule.status_codes}
                placeholder="400-403, 409, 451"
                onChange={(_, d) =>
                  updateRule(rule.localKey, { status_codes: d.value })
                }
              />
            </Field>
            <Field
              label={t("providers.ruleBodySubstrings" as TK)}
              hint={t("providers.ruleBodySubstringsHint" as TK)}
              validationState={validation.conditions ? "error" : "none"}
              validationMessage={conditionMessage}
            >
              <Textarea
                rows={3}
                value={rule.body_substrings_text}
                placeholder={t("providers.ruleBodySubstringsPlaceholder" as TK)}
                onChange={(_, d) =>
                  updateRule(rule.localKey, { body_substrings_text: d.value })
                }
              />
            </Field>
          </div>
        );
      })}
      <Button ref={addButtonRef} icon={<AddRegular />} onClick={addRule}>
        {t("providers.ruleAdd" as TK)}
      </Button>
    </div>
  );
}

export function Providers() {
  const rowClasses = useRowClasses();
  const cell = useCellClasses();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const notify = useNotify();
  const notifyToast = useNotifyToast();
  const confirm = useConfirm();
  const { user: me, isStaff, isOwner } = useAuth();
  const overlayMode = useOverlayMode();
  const canEdit = (p: Provider) => isStaff || p.added_by === me?.id;
  const providers = useAsync<Provider[]>(() => api.get("/api/admin/providers"));
  const catalog = useAsync<AdapterMeta[]>(() =>
    api.get("/api/admin/providers/catalog/types"),
  );
  const nodeGroups = useAsync<NodeGroup[]>(() => api.get("/api/admin/node-groups"));
  const [form, setForm] = useState<FormState | null>(null);
  // The values the dialog opened with, so a close only asks to discard a real
  // unsaved change.
  const [initialForm, setInitialForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [fetchToken, setFetchToken] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchError, setFetchError] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [placeholderVals, setPlaceholderVals] = useState<Record<string, string>>({});
  const [fetchMethod, setFetchMethod] = useState("GET");
  const [fetchPath, setFetchPath] = useState("/models");
  const formType = form?.type;
  const formStyle = catalog.data?.find((a) => a.type === formType)?.style;
  useEffect(() => {
    setFetchPath(formStyle === "anthropic" ? "/v1/models" : "/models");
  }, [formType, formStyle]);
  // Whether the "fetch models from API" panel is expanded. Uses controlled
  // React state instead of the native ``<details>`` element — a native details
  // inside Fluent UI's focus-trapped dialog kept stealing focus back to the
  // summary on any click within the dialog, so inputs outside the panel could
  // not be edited while it was open.
  const [fetchPanelOpen, setFetchPanelOpen] = useState(false);
  // Per-provider key-management API credential (owner-only).
  const [revealOpen, setRevealOpen] = useState(false);
  // Key picker for fetch-models
  const [keyPickerOpen, setKeyPickerOpen] = useState(false);
  const keyPickerTriggerRef = useRef<HTMLButtonElement>(null);
  const [keyPickerKeys, setKeyPickerKeys] = useState<{ id: number; index: number; note: string; pool: string; status: string }[]>([]);
  const [keyPickerLoading, setKeyPickerLoading] = useState(false);
  const [catalogId,setCatalogId]=useQueryState("catalog",null,queryNumber);
  const catalogFor=providers.data?.find(p=>p.id===catalogId);
  const [encoded,setEncoded]=useQueryState("filters", "");
  const searchState = useQuerySearch("q");
  const search = searchState.search;
  const [sortKey,setSortKey]=useQueryState("sort", "");
  const [layout,setLayout]=usePreference<ColumnLayout>("providers.table.layout",{});
  const columns: LayoutColumn[] = [
    {id:"id",label:"ID",width:64},
    {id:"name",label:t("providers.name" as TK),width:200,required:true},
    {id:"type",label:t("providers.type" as TK),width:130},
    {id:"base_url",label:t("providers.baseUrl" as TK),width:250},
    {id:"key_count",label:t("providers.keys" as TK),width:100},
    {id:"added_by_name",label:t("providers.addedBy" as TK),width:150},
    {id:"catalog_state",label:t("providers.catalogState" as TK),width:175},
    {id:"enabled",label:t("providers.status" as TK),width:120},
    {id:"actions",label:t("providers.actions" as TK),width:200,required:true},
  ];
  const visible=visibleColumns(columns,layout);
  const reorderColumn=useColumnReorder(columns,layout,setLayout);
  const [sortId,direction]=sortKey.split(":");
  const sort:ListSort|undefined=columns.some(c=>c.id===sortId&&c.id!=="actions")&&(direction==="asc"||direction==="desc")?{id:sortId,direction}:undefined;
  const [pinnedIds, setPinnedIds] = usePreference<number[]>("providers.table.pins", []);
  const [pageSizePref, setPageSize] = usePageSize("providers.table.pageSize");
  const pageSize = pageSizePref ?? 25;
  const [page,setPage]=useQueryState("page",null,queryNumber);
  const offset=Math.max(0,Math.floor(page??1)-1)*pageSize;
  const setOffset=(n:number)=>setPage(n>0?Math.floor(n/pageSize)+1:null);
  // Which provider a one-off sync is running for (disables its row button).
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [batchSyncing, setBatchSyncing] = useState(false);
  // Selection spans pages: a Set of provider ids, cleared on filter change.
  const [checked, setChecked] = useState<Set<number>>(new Set());
  useEffect(()=>setChecked(new Set()),[encoded, search]);

  const phKeys = [
    ...new Set(
      ((form?.base_url ?? "").match(/\{(\w+)\}/g) ?? []).map((m) =>
        m.slice(1, -1),
      ),
    ),
  ];
  const allPhFilled = phKeys.every((k) => (placeholderVals[k] ?? "").trim());

  const KEY_SELECT_MODE_LABEL: Record<KeySelectMode, string> = {
    round_robin: t("providers.keyModeRoundRobin" as TK),
    random: t("providers.keyModeRandom" as TK),
    fallback: t("providers.keyModeFallback" as TK),
    pinned_round_robin: t("providers.keyModePinnedRoundRobin" as TK),
    pinned_random: t("providers.keyModePinnedRandom" as TK),
  };

  function openCreate() {
    setFetchPanelOpen(false);
    setInitialForm({ ...EMPTY });
    setForm({ ...EMPTY });
  }

  function openEdit(p: Provider) {
    setFetchPanelOpen(false);
    const next: FormState = {
      id: p.id,
      name: p.name,
      slug: p.slug ?? "",
      type: p.type,
      base_url: p.base_url,
      models: p.models.join("\n"),
      enabled: p.enabled,
      drop_opencode_identity_block: p.drop_opencode_identity_block,
      retry_on_zero_token: p.retry_on_zero_token,
      normalize_developer_role_to_system: p.normalize_developer_role_to_system ?? true,
      node_group_id: p.node_group_id ?? null,
      node_group_direct: false,
      key_select_mode: p.key_select_mode ?? "round_robin",
      rate_limit_cooldown_seconds: p.rate_limit_cooldown_seconds ?? 0,
      passthrough_enabled: p.passthrough_enabled ?? false,
      passthrough_models: (p.passthrough_models ?? []).join("\n"),
      new_api_mode: p.new_api_mode ?? "auto",
      protected_error_retry_enabled: p.protected_error_retry_enabled ?? false,
      selective_ignore_rules: (p.selective_ignore_rules ?? []).map(makeRule),
      initial_keys: "",
      initial_keys_pool: "",
    };
    setInitialForm(next);
    setForm(next);
  }

  function applyType(type: string) {
    const meta = catalog.data?.find((c) => c.type === type);
    setForm((f) =>
      f
        ? {
            ...f,
            type,
            base_url: f.base_url || meta?.default_base_url || "",
            models: f.models || (meta?.default_models.join("\n") ?? ""),
          }
        : f,
    );
  }

  async function fetchModelsFromApi() {
    if (!form?.base_url || !fetchToken) return;
    setFetching(true);
    setFetchError("");
    setFetchedModels([]);
    try {
      const url = form.base_url.replace(/\{(\w+)\}/g, (_, k: string) =>
        placeholderVals[k]?.trim() || `{${k}}`,
      );
      const body: Record<string, unknown> = {
        base_url: url,
        method: fetchMethod,
        path: fetchPath,
        type: form.type,
      };
      const kp = fetchToken.match(/^key_id:(\d+)$/);
      if (kp) {
        body.key_id = Number(kp[1]);
      } else {
        body.token = fetchToken;
      }
      const { models } = await api.post<{ models: string[] }>(
        "/api/admin/providers/fetch-models",
        body,
      );
      if (!models?.length) throw new Error("No models found in response");
      const sorted = [...models].sort();
      setFetchedModels(sorted);
      setSelectedIds(new Set(sorted));
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  }

  async function openKeyPicker() {
    if (!form?.id) return;
    setKeyPickerLoading(true);
    setKeyPickerOpen(true);
    try {
      const keys = await api.get<{ id: number; index: number; note: string; pool: string; status: string }[]>(
        `/api/admin/providers/${form.id}/fetch-models/keys`,
      );
      setKeyPickerKeys(keys);
    } catch (e) {
      notify(
        t("providers.fetchKeysFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setKeyPickerLoading(false);
    }
  }

  function selectKeyForFetch(keyId: number) {
    setFetchToken(`key_id:${keyId}`);
    setKeyPickerOpen(false);
  }

  // Trigger an immediate sync straight from a row, without opening the panel.
  async function syncRow(p: Provider) {
    setSyncingId(p.id);
    try {
      const r = await providerCatalogApi.sync(p.id);
      notify(t("providerCatalog.syncDone" as TK), r.message, "success");
      providers.reload();
    } catch (e) {
      // A failed sync echoes the operator-side fetch row it wrote; offer to
      // open the global request card in place instead of switching pages.
      const logId =
        e instanceof ApiError && e.body && typeof e.body.request_log_id === "number"
          ? e.body.request_log_id
          : null;
      notifyToast({
        title: t("providerCatalog.state.failed" as TK),
        body: e instanceof Error ? e.message : String(e),
        intent: "error",
        action: logId ? (
          <Button
            size="small"
            appearance="secondary"
            onClick={() => {
              const params = new URLSearchParams(window.location.search);
              params.delete("debug_request");
              params.set("request", String(logId));
              navigate({ pathname: window.location.pathname, search: `?${params.toString()}` }, { replace: true });
            }}
          >
            {t("providerCatalog.openFetchLog" as TK)}
          </Button>
        ) : undefined,
      });
    } finally {
      setSyncingId(null);
    }
  }

  // The filterable fields, with the operators the backend validates.
  const filterFields = useMemo<FilterField[]>(() => {
    const types = new Set<string>();
    const names = new Set<string>();
    for (const p of providers.data ?? []) {
      types.add(p.type);
      if (p.added_by_name) names.add(p.added_by_name);
    }
    return [
      { id: "name", label: t("providers.name" as TK), type: "text" },
      { id: "slug", label: t("providers.slug" as TK), type: "text" },
      { id: "base_url", label: t("providers.baseUrl" as TK), type: "text", allowEmpty: true },
      {
        id: "type",
        label: t("providers.type" as TK),
        type: "choice",
        options: [...types].sort().map((v) => ({ value: v, label: v })),
      },
      {
        id: "added_by",
        allowEmpty: true,
        label: t("providers.addedBy" as TK),
        type: "choice",
        options: [...names].sort().map((v) => ({ value: v, label: v })),
      },
      { id: "enabled", label: t("providers.status" as TK), type: "boolean", defaultOperator: "eq" },
      {
        id: "catalog_state",
        label: t("providers.catalogState" as TK),
        type: "choice",
        options: CATALOG_STATE_OPTIONS.map((v) => ({
          value: v,
          label: t(`providerCatalog.state.${v}` as TK),
        })),
      },
    ];
  }, [providers.data, t]);

  const conditions=useMemo(()=>{
    try {const data:unknown=JSON.parse(encoded);return Array.isArray(data)?data.filter((c): c is FilterCondition=>!!c&&validFilter(filterFields,c)):[];}catch{return []}
  },[encoded,filterFields]);

  function testCondition(p: Provider, c: FilterCondition): boolean {
    const num = (v: unknown) => Number(v);
    const text = (v: unknown) => String(v ?? "").toLowerCase();
    const values = c.values.map((v) => v.toLowerCase());
    const unary = c.operator === "empty" || c.operator === "notEmpty";
    const actual = ((): string | number | boolean | null => {
      switch (c.field) {
        case "name":
          return p.name;
        case "slug":
          return p.slug ?? "";
        case "base_url":
          return p.base_url ?? "";
        case "type":
          return p.type;
        case "added_by":
          return p.added_by_name ?? "";
        case "enabled":
          return p.enabled;
        case "catalog_state":
          return p.catalog_anomaly ? "anomaly" : p.catalog_state ?? "idle";
        default:
          return null;
      }
    })();
    if (c.field === "enabled" && !unary) {
      const want = values[0] === "true";
      return c.operator === "ne" ? actual !== want : actual === want;
    }
    if (actual === null) return false;
    const s = text(actual);
    if (unary) return (s === "") === (c.operator === "empty");
    switch (c.operator) {
      case "eq":
        return s === values[0];
      case "ne":
        return s !== values[0];
      case "contains":
        return values.every((v) => s.includes(v));
      case "notContains":
        return !values.some((v) => s.includes(v));
      case "prefix":
        return s.startsWith(values[0] ?? "");
      case "wildcard":
        return matchesWildcard(s, c.values[0]);
      case "in":
        return values.includes(s);
      case "notIn":
        return !values.includes(s);
      case "lt":
        return num(actual) < num(values[0]);
      case "lte":
        return num(actual) <= num(values[0]);
      case "gt":
        return num(actual) > num(values[0]);
      case "gte":
        return num(actual) >= num(values[0]);
      default:
        return true;
    }
  }

  // Every committed condition must hold (AND). Then pin the matched providers to
  // the top, sort within each group by id, and paginate — filters apply to the
  // whole set first, pins only reorder it.
  const filteredProviders = useMemo(() => {
    if (!providers.data) return [];
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return providers.data.filter((p) => {
      if (terms.length) {
        const haystack = [p.id, p.name, p.slug, p.type, p.base_url, p.added_by_name, ...(p.models ?? [])].join(" ").toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) return false;
      }
      return conditions.every((c) => testCondition(p,c));
    });
  },[providers.data,conditions,search]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  // Drop pins that no longer name an existing provider, so a stale id never
  // lingers in the preference.
  useEffect(() => {
    if (!providers.data || !pinnedIds.length) return;
    const live = new Set(providers.data.map((p) => p.id));
    const next = pinnedIds.filter((id) => live.has(id));
    if (next.length !== pinnedIds.length) setPinnedIds(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers.data]);

  const orderedProviders = useMemo(() => {
    const groupA: Provider[] = [];
    const groupB: Provider[] = [];
    for (const p of filteredProviders) (pinnedSet.has(p.id) ? groupA : groupB).push(p);
    const compare=(a:Provider,b:Provider)=>{
      if(!sort)return a.id-b.id;
      const field=sort.id as keyof Provider;
      return (sort.direction==="asc"?1:-1)*String(a[field]??"").localeCompare(String(b[field]??""),undefined,{numeric:true})||a.id-b.id;
    };
    groupA.sort(compare);
    groupB.sort(compare);
    return [...groupA, ...groupB];
  }, [filteredProviders, pinnedSet,sortKey]);

  const total = orderedProviders.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const maxOffset = (pageCount - 1) * pageSize;
  const clampedOffset = Math.min(offset, maxOffset);
  const pageProviders = orderedProviders.slice(clampedOffset, clampedOffset + pageSize);

  const pageAllChecked = pageProviders.length > 0 && pageProviders.every((p) => checked.has(p.id));
  const pageSomeChecked = pageProviders.some((p) => checked.has(p.id));

  function togglePage(checkedNow: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const p of pageProviders) checkedNow ? next.add(p.id) : next.delete(p.id);
      return next;
    });
  }

  async function batchEnable(enabled: boolean) {
    const ids = [...checked];
    if (!ids.length) return;
    const ok = await confirm({
      title: enabled ? t("providers.batchEnableTitle" as TK) : t("providers.batchDisableTitle" as TK),
      message: (enabled ? t("providers.batchEnableMsg" as TK) : t("providers.batchDisableMsg" as TK)).replace(
        "{count}",
        String(ids.length),
      ),
      confirmLabel: t("common.confirm" as TK),
      tone: enabled ? "primary" : "danger",
    });
    if (!ok) return;
    try {
      const r = await providerCatalogApi.batchEnable(ids, enabled);
      notify(t("providers.batchDone" as TK), String(r.updated), "success");
      setChecked(new Set());
      providers.reload();
    } catch (e) {
      notify(t("common.updateFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  // "Sync now" for the checked providers: each provider's catalog sync runs in
  // parallel and the result is summarised (a provider that fails does not stop
  // the rest).
  async function batchSync() {
    const ids = [...checked];
    if (!ids.length) return;
    setBatchSyncing(true);
    let ok = 0;
    let failed = 0;
    await Promise.all(
      ids.map(async (id) => {
        try {
          await providerCatalogApi.sync(id);
          ok++;
        } catch {
          failed++;
        }
      }),
    );
    setBatchSyncing(false);
    const summary = t("providers.batchSyncSummary" as TK)
      .replace("{ok}", String(ok))
      .replace("{failed}", String(failed));
    if (failed) {
      notify(t("providerCatalog.state.failed" as TK), summary, "warning");
    } else {
      notify(t("providers.batchSyncNow" as TK), summary, "success");
    }
    providers.reload();
  }

  function applyFetchedModels(mode: "prepend" | "append" | "replace") {
    if (!form || !selectedIds.size) return;
    const existing = form.models
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const picked = [...selectedIds];
    let merged: string[];
    if (mode === "replace") {
      merged = picked;
    } else if (mode === "prepend") {
      merged = [...picked, ...existing.filter((id) => !selectedIds.has(id))];
    } else {
      const existSet = new Set(existing);
      merged = [...existing, ...picked.filter((id) => !existSet.has(id))];
    }
    setForm({ ...form, models: merged.join("\n") });
  }

  async function save() {
    if (!form) return;
    if (form.selective_ignore_rules.some((rule) => {
      const validation = ruleValidation(rule);
      return validation.name || validation.status || validation.conditions;
    })) return;
    const models = form.models
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      name: form.name,
      slug: form.slug,
      type: form.type,
      base_url: form.base_url,
      models,
      enabled: form.enabled,
      drop_opencode_identity_block: form.drop_opencode_identity_block,
      retry_on_zero_token: form.retry_on_zero_token,
      normalize_developer_role_to_system: form.normalize_developer_role_to_system,
      node_group_id: form.node_group_id,
      key_select_mode: form.key_select_mode,
      rate_limit_cooldown_seconds: Math.max(
        0,
        form.rate_limit_cooldown_seconds,
      ),
      passthrough_enabled: form.passthrough_enabled,
      sync_enabled: form.sync_enabled, sync_interval_seconds: form.sync_interval_seconds, sync_url: form.sync_url,
      new_api_mode: form.new_api_mode,
      protected_error_retry_enabled: form.protected_error_retry_enabled,
      selective_ignore_rules: form.selective_ignore_rules.map((rule) => ({
        name: rule.name.trim(),
        enabled: rule.enabled,
        status_codes: normalizeStatusExpression(rule.status_codes),
        body_substrings: ruleBodySubstrings(rule),
      })),
    };
    setSaving(true);
    try {
      if (form.id) {
        await api.patch(`/api/admin/providers/${form.id}`, payload);
        notify(t("providers.updated" as TK), form.name, "success");
      } else {
        const created = await api.post<Provider>(
          "/api/admin/providers",
          payload,
        );
        notify(t("providers.created" as TK), form.name, "success");
        // Optionally seed upstream keys entered in the create dialog.
        const keyLines = form.initial_keys
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        if (keyLines.length && created?.id) {
          try {
            const createdKeys = await api.post<ApiKey[]>(
              `/api/admin/providers/${created.id}/keys`,
              { keys: keyLines, pool: form.initial_keys_pool.trim() },
            );
            notify(
              t("providerKeys.created" as TK),
              `${createdKeys.length} new key(s)${
                form.initial_keys_pool.trim()
                  ? ` in pool "${form.initial_keys_pool.trim()}"`
                  : ""
              }`,
              "success",
            );
          } catch (e) {
            notify(
              t("providerKeys.addFailed" as TK),
              e instanceof Error ? e.message : String(e),
              "error",
            );
          }
        }
      }
      setForm(null);
      setInitialForm(null);
      providers.reload();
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

  async function toggleEnabled(p: Provider) {
    try {
      await api.patch(`/api/admin/providers/${p.id}`, { enabled: !p.enabled });
      notify(t("providers.updated" as TK), p.name, "success");
      providers.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function remove(p: Provider) {
    const ok = await confirm({
      title: t("providers.deleteTitle" as TK),
      message: t("providers.deleteMsg" as TK).replace("{name}", p.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/admin/providers/${p.id}`);
      notify(t("providers.deleted" as TK), p.name, "success");
      providers.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  const systemGroup = (nodeGroups.data ?? []).find((g) => g.is_system);
  const nodeGroupKey = (() => {
    if (!form) return "default";
    if (form.node_group_direct) return "direct";
    if (form.node_group_id === null) return "default";
    if (form.node_group_id === systemGroup?.id) return "system";
    return String(form.node_group_id);
  })();
  const nodeGroupLabel = (() => {
    if (nodeGroupKey === "default") return t("providers.nodeGroupDefault" as TK);
    if (nodeGroupKey === "system") return t("providers.nodeGroupSystem" as TK);
    if (nodeGroupKey === "direct") return t("providers.nodeGroupDirect" as TK);
    const g = (nodeGroups.data ?? []).find((gg) => String(gg.id) === nodeGroupKey);
    return g?.name ?? `#${nodeGroupKey}`;
  })();
  const visibleGroups = (nodeGroups.data ?? []).filter(
    (g) => g.slug !== "default" && g.slug !== "system",
  );

  return (
    <div>
      <PageHeader
        title={t("providers.title" as TK)}
        subtitle={t("providers.subtitle" as TK)}
        onRefresh={providers.reload}
        action={
          <div style={{ display: "flex", gap: 8 }}>
            {isOwner ? (
              <Tooltip content={t("reveal.title" as TK)} relationship="label">
                <Button
                  appearance="subtle"
                  icon={<EyeRegular />}
                  onClick={() => setRevealOpen(true)}
                  aria-label={t("reveal.title" as TK)}
                />
              </Tooltip>
            ) : null}
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={openCreate}
            >
              {t("providers.add" as TK)}
            </Button>
          </div>
        }
      />
      <KeyRevealDialog open={revealOpen} defaultScope="provider" onClose={() => setRevealOpen(false)} />

      {providers.loading ? (
        <Loading />
      ) : providers.error ? (
        <ErrorText error={providers.error} />
      ) : (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <SearchBox
                aria-label={t("providers.providerFilterSearch" as TK)}
                placeholder={t("providers.providerFilterSearch" as TK)}
                style={{ flex: "1 1 320px", minWidth: 180, maxWidth: "100%" }}
                {...searchState.inputProps}
                onChange={(event, data) => {
                  searchState.inputProps.onChange(event, data);
                  setOffset(0);
                }}
              />
              <FilterBuilder fields={filterFields} value={conditions} onChange={next=>{setEncoded(next.length?JSON.stringify(next):"");setOffset(0)}}/>
              <ColumnOptions columns={columns} value={layout} onChange={setLayout}/>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {t("providers.count" as TK)
                  .replace("{filtered}", String(total))
                  .replace("{total}", String(providers.data?.length ?? 0))}
              </Text>
            </div>
          </div>

          {checked.size > 0 ? (
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                flexWrap: "wrap",
                padding: "8px 12px",
                marginBottom: 8,
                borderRadius: tokens.borderRadiusLarge,
                background: tokens.colorNeutralBackground2,
                border: `1px solid ${tokens.colorNeutralStroke2}`,
              }}
            >
              <Text>
                {t("providers.selectedSummary" as TK).replace("{count}", String(checked.size))}
              </Text>
              {pageAllChecked && checked.size < total ? (
                <Button size="small" appearance="subtle" onClick={() => setChecked(new Set(orderedProviders.map((p) => p.id)))}>
                  {t("providers.selectAllMatching" as TK).replace("{count}", String(total))}
                </Button>
              ) : null}
              <Button size="small" appearance="subtle" onClick={() => setChecked(new Set())}>
                {t("providers.clearSelection" as TK)}
              </Button>
              <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                <Button
                  size="small"
                  icon={<ArrowSyncRegular />}
                  disabled={batchSyncing}
                  onClick={() => void batchSync()}
                >
                  {t("providers.batchSyncNow" as TK)}
                </Button>
                <Button size="small" icon={<ArrowSyncRegular />} onClick={() => batchEnable(true)}>
                  {t("providers.batchEnable" as TK)}
                </Button>
                <Button size="small" icon={<ProhibitedRegular />} onClick={() => batchEnable(false)}>
                  {t("providers.batchDisable" as TK)}
                </Button>
              </div>
            </div>
          ) : null}

          {total === 0 ? (
            <EmptyState icon={<StackRegular />} title={t((conditions.length || search.trim() ? "common.emptyResults" : "providers.emptyTitle") as TK)} description={t((conditions.length || search.trim() ? "common.emptyResultsDesc" : "providers.emptyDesc") as TK)} />
          ) : <DataTable ariaLabel={t("providers.title" as TK)} style={columnTableStyle(visible, 36)}>
            <colgroup>
              <col style={{ width: 36 }} />
              {visible.map((column) => <col key={column.id} style={{ width: column.width }} />)}
            </colgroup>
            <TableHeader>
              <TableRow>
                <TableHeaderCell style={{ width: 36 }}>
                  <Checkbox
                    checked={pageAllChecked ? true : pageSomeChecked ? "mixed" : false}
                    disabled={pageProviders.length === 0}
                    onChange={(_, d) => togglePage(!!d.checked)}
                    aria-label={t("providers.selectPage" as TK).replace("{count}", String(pageProviders.length))}
                  />
                </TableHeaderCell>
                {visible.map(c=><TableHeaderCell key={c.id} {...reorderColumn(c.id)} style={{position:"relative",width:c.width,minWidth:c.width,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",paddingInlineEnd:18}}>
                  {c.id==="actions" ? c.label : <Button appearance="subtle" style={{maxWidth:"100%",minWidth:0}} onClick={()=>{const next=nextSort(sort,c.id);setSortKey(next?`${next.id}:${next.direction}`:"")}}>{c.label}{sort?.id===c.id?(sort.direction==="asc"?" ↑":" ↓"):null}</Button>}
                  <ColumnResizeHandle label={c.label} width={c.width} onChange={w=>{const widths={...layout.widths};if(w===undefined)delete widths[c.id];else widths[c.id]=w;setLayout({...layout,widths})}}/>
                </TableHeaderCell>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageProviders.map((p) => {
                  const state: CatalogState = p.catalog_anomaly ? "anomaly" : p.catalog_state ?? "idle";
                  const isPinned = pinnedSet.has(p.id);
                  return (
                    <TableRow
                      key={p.id}
                      className={!p.enabled ? rowClasses.dimmed : undefined}
                      onClick={(e) => {
                        // Ctrl/Cmd+click anywhere on the row toggles it into the
                        // multi-selection, so a batch can be picked without the
                        // checkbox column.
                        if (!(e.ctrlKey || e.metaKey)) return;
                        if ((e.target as HTMLElement).closest("button,a,input,[role='checkbox']")) return;
                        e.preventDefault();
                        setChecked((prev) => {
                          const next = new Set(prev);
                          if (next.has(p.id)) next.delete(p.id);
                          else next.add(p.id);
                          return next;
                        });
                      }}
                      onContextMenu={(e) => {
                        const rowActions: RowAction[] = [
                          {
                            id: "pin", label: isPinned ? t("providers.unpin" as TK) : t("providers.pin" as TK),
                            icon: isPinned ? <PinOffRegular /> : <PinRegular />,
                            onRun: () => setPinnedIds(isPinned ? pinnedIds.filter((id) => id !== p.id) : [...pinnedIds, p.id]),
                          },
                          { id: "keys", label: t("providers.keys" as TK), icon: <KeyRegular />, onRun: () => navigate(`/providers/${p.id}/keys`) },
                          { id: "catalog", label: t("providers.catalogManage" as TK), icon: <StackRegular />, onRun: () => setCatalogId(p.id) },
                          { id: "sync", label: t("providers.catalogSyncNow" as TK), icon: <ArrowSyncRegular />, disabled: syncingId === p.id, onRun: () => void syncRow(p) },
                          ...(canEdit(p) ? [{ id: "toggle", label: p.enabled ? t("common.disable" as TK) : t("common.enable" as TK), icon: p.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />, onRun: () => void toggleEnabled(p) }] : []),
                          ...(canEdit(p) ? [{ id: "edit", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openEdit(p) }] : []),
                          ...(isOwner ? [{ id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => void remove(p) }] : []),
                        ];
                        useRowActionsMenu(rowActions).onContextMenu(e);
                      }}
                    >
                      <TableCell>
                        <Checkbox
                          checked={checked.has(p.id)}
                          onChange={(_, d) =>
                            setChecked((prev) => {
                              const next = new Set(prev);
                              d.checked ? next.add(p.id) : next.delete(p.id);
                              return next;
                            })
                          }
                          aria-label={p.name}
                        />
                      </TableCell>
                      {(()=>{
                        const cells: Record<string,React.ReactNode>={
                          id: <span style={{ color: tokens.colorNeutralForeground3, fontVariantNumeric: "tabular-nums" }}>{p.id}</span>,
                          name: <>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                          {isPinned ? <PinRegular /> : null}
                          <Tooltip content={p.name} relationship="description">
                            <span className={cell.ellipsis}>{p.name}</span>
                          </Tooltip>
                        </div>
                      </>,
                          type: <>{p.type}</>,
                          base_url: <>
                        <Tooltip content={p.base_url} relationship="description">
                          <span className={cell.ellipsis}>{p.base_url}</span>
                        </Tooltip>
                      </>,
                          key_count: <>
                        {p.active_key_count}/{p.key_count}
                      </>,
                          added_by_name: <>
                        {p.added_by_name ?? "—"}
                      </>,
                          catalog_state: <>
                        <Tooltip
                          relationship="description"
                          content={
                            p.catalog_last_success_at
                              ? `${t("providerCatalog.lastSuccess" as TK)}: ${new Date(p.catalog_last_success_at).toLocaleString()}`
                              : t("providerCatalog.stateHint" as TK)
                          }
                        >
                          <Button
                            size="small"
                            appearance="transparent"
                            onClick={() => setCatalogId(p.id)}
                            aria-label={t("providers.catalogManage" as TK)}
                          >
                            <Badge appearance="filled" color={CATALOG_STATE_COLORS[state] ?? "subtle"}>
                              {t(`providerCatalog.state.${state}` as TK)}
                            </Badge>
                            {typeof p.catalog_model_count === "number" ? (
                              <Text size={200} style={{ marginLeft: 4 }}>
                                {p.catalog_model_count}
                              </Text>
                            ) : null}
                          </Button>
                        </Tooltip>
                      </>,
                          enabled: <>
                        <Badge color={p.enabled ? "success" : "subtle"} appearance="filled">
                          {p.enabled ? t("common.enabled" as TK) : t("common.disabled" as TK)}
                        </Badge>
                      </>,
                          actions: <>
                        <Tooltip content={isPinned ? t("providers.unpin" as TK) : t("providers.pin" as TK)} relationship="label">
                          <Button
                            size="small"
                            icon={isPinned ? <PinOffRegular /> : <PinRegular />}
                            appearance="subtle"
                            onClick={() =>
                              setPinnedIds(
                                isPinned ? pinnedIds.filter((id) => id !== p.id) : [...pinnedIds, p.id],
                              )
                            }
                            aria-label={isPinned ? t("providers.unpin" as TK) : t("providers.pin" as TK)}
                          />
                        </Tooltip>
                        <Tooltip content={t("providers.keys" as TK)} relationship="label">
                          <Button
                            size="small"
                            icon={<KeyRegular />}
                            appearance="subtle"
                            onClick={() => navigate(`/providers/${p.id}/keys`)}
                            aria-label={t("providers.keys" as TK)}
                          />
                        </Tooltip>
                        <Tooltip content={t("providers.catalogManage" as TK)} relationship="label">
                          <Button
                            size="small"
                            icon={<StackRegular />}
                            appearance="subtle"
                            onClick={() => setCatalogId(p.id)}
                            aria-label={t("providers.catalogManage" as TK)}
                          />
                        </Tooltip>
                        <Tooltip content={t("providers.catalogSyncNow" as TK)} relationship="label">
                          <Button
                            size="small"
                            icon={<ArrowSyncRegular />}
                            appearance="subtle"
                            disabled={syncingId === p.id}
                            onClick={() => syncRow(p)}
                            aria-label={t("providers.catalogSyncNow" as TK)}
                          />
                        </Tooltip>
                        {canEdit(p) && (
                          <Tooltip
                            content={p.enabled ? t("common.disable" as TK) : t("common.enable" as TK)}
                            relationship="label"
                          >
                            <Button
                              icon={p.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />}
                              appearance="subtle"
                              onClick={() => toggleEnabled(p)}
                              aria-label={p.enabled ? t("common.disable" as TK) : t("common.enable" as TK)}
                            />
                          </Tooltip>
                        )}
                        {canEdit(p) && (
                          <Tooltip content={t("common.edit" as TK)} relationship="label">
                            <Button
                              size="small"
                              icon={<EditRegular />}
                              appearance="subtle"
                              onClick={() => openEdit(p)}
                              aria-label={t("common.edit" as TK)}
                            />
                          </Tooltip>
                        )}
                        {isOwner && (
                          <Tooltip content={t("common.delete" as TK)} relationship="label">
                            <Button
                              size="small"
                              icon={<DeleteRegular />}
                              appearance="subtle"
                              onClick={() => remove(p)}
                              aria-label={t("common.delete" as TK)}
                            />
                          </Tooltip>
                        )}
                      </>};
                        return visible.map(c=><TableCell key={c.id} data-column-id={c.id} style={{width:c.width,maxWidth:c.width}}>{cells[c.id]}</TableCell>);
                      })()}
                    </TableRow>
                  );
                })}
            </TableBody>
          </DataTable>}
          {total > 0 ? (
            <Pager
              total={total}
              offset={clampedOffset}
              limit={pageSize}
              onChange={setOffset}
              onLimitChange={(limit) => setPageSize(limit)}
            />
          ) : null}
        </>
      )}

      <FormOverlay mode={overlayMode} open={form !== null} onClose={()=>setForm(null)}
        title={form?.id ? t("providers.edit" as TK) : t("providers.add" as TK)}
        dirty={!!form && !!initialForm && formDirty(form,initialForm)} actions={cancel => <>
              <Button appearance="secondary" onClick={cancel}>
                {t("common.cancel" as TK)}
              </Button>
              <Button
                appearance="primary"
                disabled={
                  saving ||
                  !form?.name ||
                  !!form?.selective_ignore_rules.some((rule) => {
                    const validation = ruleValidation(rule);
                    return validation.name || validation.status || validation.conditions;
                  })
                }
                onClick={save}
                data-shortcut={form?.id ? "save" : "apply"}
              >
                {form?.id ? t("common.save" as TK) : t("common.create" as TK)}
              </Button>
</>}>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 12,
                paddingTop: 8,
              }}
            >
              <Field
                label={t("providers.name" as TK)}
                hint={t("providers.nameEditHint" as TK)}
                required
              >
                <Input
                  value={form?.name ?? ""}
                  onChange={(_, d) =>
                    setForm((f) => (f ? { ...f, name: d.value } : f))
                  }
                />
              </Field>
              <Field label={t("providers.adapterType" as TK)}>
                <Dropdown
                  value={form?.type ?? ""}
                  selectedOptions={form ? [form.type] : []}
                  onOptionSelect={(_, d) =>
                    d.optionValue && applyType(d.optionValue)
                  }
                >
                  {(catalog.data ?? []).map((c) => (
                    <Option key={c.type} value={c.type} text={c.type}>
                      {c.type} ({c.style})
                    </Option>
                  ))}
                </Dropdown>
              </Field>
              <Field label={t("providers.baseUrl" as TK)} hint={t("providers.baseUrlHint" as TK)}>
                <Input
                  value={form?.base_url ?? ""}
                  onChange={(_, d) =>
                    setForm((f) => (f ? { ...f, base_url: d.value } : f))
                  }
                />
              </Field>
              <Field label={t("providers.modelsHint" as TK)}>
                <Textarea
                  value={form?.models ?? ""}
                  rows={4}
                  onChange={(_, d) =>
                    setForm((f) => (f ? { ...f, models: d.value } : f))
                  }
                />
              </Field>
              <div>
                <Button
                  appearance="subtle"
                  onClick={() => setFetchPanelOpen((v) => !v)}
                  icon={
                    fetchPanelOpen ? (
                      <ChevronDownRegular />
                    ) : (
                      <ChevronRightRegular />
                    )
                  }
                  style={{
                    justifyContent: "flex-start",
                    fontWeight: 600,
                    color: tokens.colorNeutralForeground1,
                  }}
                >
                  {t("providers.fetchModels" as TK)}
                </Button>
                <div
                  hidden={!fetchPanelOpen}
                  style={{
                    border: `1px solid ${tokens.colorNeutralStroke2}`,
                    borderRadius: tokens.borderRadiusLarge,
                    padding: 16,
                    marginTop: 8,
                    display: fetchPanelOpen ? "flex" : "none",
                    flexDirection: "column",
                    gap: 12,
                    background: tokens.colorNeutralBackground2,
                  }}
                >
                  <span style={{ fontWeight: 600 }}>
                      {t("providers.fetchModelsTitle" as TK)}
                    </span>
                  <div style={{
                    display: form?.base_url?.includes("api.cloudflare.com") ? "block" : "none",
                    padding: 12,
                    backgroundColor: tokens.colorStatusWarningBackground1,
                    border: `1px solid ${tokens.colorStatusWarningForeground1}`,
                    borderRadius: tokens.borderRadiusSmall,
                    fontSize: 13,
                  }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>
                      {t("providers.cfDetected" as TK)}
                    </div>
                    <div>
                      {t("providers.cfMessage" as TK)}{" "}
                      <a
                        href="https://developers.cloudflare.com/workers-ai/models/"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: tokens.colorBrandForeground1 }}
                      >
                        Cloudflare Workers AI Models
                      </a>
                    </div>
                  </div>
                  <div style={{ display: form?.base_url?.includes("api.cloudflare.com") ? "none" : "contents" }}>
                    <div style={{ display: phKeys.length > 0 ? "contents" : "none" }}>
                      {phKeys.map((k) => (
                        <Field key={k} label={k} required>
                          <Input
                            value={placeholderVals[k] ?? ""}
                            placeholder={`Enter value for {${k}}`}
                            onChange={(_, d) =>
                              setPlaceholderVals((prev) => ({
                                ...prev,
                                [k]: d.value,
                              }))
                            }
                          />
                        </Field>
                      ))}
                    </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                    <Field label="Method" style={{ flex: "0 0 auto" }}>
                      <Dropdown
                        style={{ minWidth: 80 }}
                        selectedOptions={[fetchMethod]}
                        value={fetchMethod}
                        onOptionSelect={(_, d) =>
                          d.optionValue && setFetchMethod(d.optionValue)
                        }
                      >
                        <Option value="GET" text="GET">GET</Option>
                        <Option value="POST" text="POST">POST</Option>
                      </Dropdown>
                    </Field>
                    <Field label="Path" style={{ flex: 1 }}>
                      <Input
                        value={fetchPath}
                        placeholder="/models (use ../models for CF Workers AI, or https://… for full URL)"
                        onChange={(_, d) => setFetchPath(d.value)}
                      />
                    </Field>
                  </div>
                  <Field label={t("providers.fetchTokenLabel" as TK)} hint={t("providers.fetchTokenHint" as TK)}>
                    <Input
                      type="text"
                      autoComplete="off"
                      value={fetchToken}
                      placeholder="sk-…"
                      onChange={(_, d) => setFetchToken(d.value)}
                    />
                  </Field>
                   <div style={{ display: form?.id ? "block" : "none" }}>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<KeyRegular />}
                        ref={keyPickerTriggerRef}
                        onClick={openKeyPicker}
                      >
                        {t("providers.useExistingKey" as TK)}
                      </Button>
                   </div>
                  <Button
                    appearance="primary"
                    disabled={fetching || !fetchToken || !form?.base_url || (phKeys.length > 0 && !allPhFilled)}
                    onClick={fetchModelsFromApi}
                  >
                    {fetching
                      ? t("providers.fetching" as TK)
                      : t("providers.fetchBtn" as TK)}
                  </Button>
                   <div style={{ display: fetching ? "flex" : "none", justifyContent: "center", padding: 8 }}>
                       <Spinner size="small" />
                   </div>
                   <div
                     style={{
                       display: fetchError ? "block" : "none",
                       color: tokens.colorStatusDangerForeground1,
                       fontSize: 13,
                       // The diagnostic spans several lines (request, status,
                       // headers, body); keep the line breaks legible.
                       whiteSpace: "pre-wrap",
                       wordBreak: "break-all",
                       fontFamily: tokens.fontFamilyMonospace,
                       maxHeight: 220,
                       overflowY: "auto",
                     }}
                   >
                       {fetchError}
                   </div>
                   <div style={{ display: fetchedModels.length > 0 ? "contents" : "none" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: 13, color: tokens.colorNeutralForeground3 }}>
                          {fetchedModels.length} {t("providers.modelsFound" as TK)}
                        </span>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() =>
                            setSelectedIds(
                              selectedIds.size === fetchedModels.length
                                ? new Set()
                                : new Set(fetchedModels),
                            )
                          }
                        >
                          {selectedIds.size === fetchedModels.length
                            ? t("providers.deselectAll" as TK)
                            : t("providers.selectAll" as TK)}
                        </Button>
                      </div>
                      <div
                        style={{
                          maxHeight: 240,
                          overflowY: "auto",
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                          padding: 4,
                          border: `1px solid ${tokens.colorNeutralStroke2}`,
                          borderRadius: tokens.borderRadiusSmall,
                          background: tokens.colorNeutralBackground1,
                        }}
                      >
                        {fetchedModels.map((id) => (
                          <Checkbox
                            key={id}
                            label={id}
                            checked={selectedIds.has(id)}
                            onChange={(_, d) =>
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                d.checked ? next.add(id) : next.delete(id);
                                return next;
                              })
                            }
                          />
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <Button
                          appearance="primary"
                          icon={<ArrowLeftRegular />}
                          disabled={!selectedIds.size}
                          onClick={() => applyFetchedModels("prepend")}
                        >
                          {t("providers.prepend" as TK)}
                        </Button>
                        <Button
                          appearance="primary"
                          icon={<ArrowRightRegular />}
                          disabled={!selectedIds.size}
                          onClick={() => applyFetchedModels("append")}
                        >
                          {t("providers.append" as TK)}
                        </Button>
                        <Button
                          appearance="primary"
                          icon={<ArrowSwapRegular />}
                          disabled={!selectedIds.size}
                          onClick={() => applyFetchedModels("replace")}
                        >
                          {t("providers.replace" as TK)}
                        </Button>
                      </div>
                   </div>
                  </div>
                </div>
              </div>
              <Field
                label={t("providers.slug" as TK)}
                hint={t("providers.slugHint" as TK)}
              >
                <Input
                  value={form?.slug ?? ""}
                  placeholder={
                    form?.slug?.trim()
                      ? ""
                      : form?.name
                          ?.toLowerCase()
                          .replace(/[^a-z0-9-_]/g, "-")
                          .replace(/-+/g, "-")
                          .replace(/^-+|-+$/g, "") || t("providers.slugPlaceholder" as TK)
                  }
                  onChange={(_, d) => {
                    const val = d.value
                      .toLowerCase()
                      .replace(/[^a-z0-9-_]/g, "-")
                      .replace(/-+/g, "-");
                    setForm((f) => (f ? { ...f, slug: val } : f));
                  }}
                />
              </Field>
              <Field
                label={t("providers.nodeGroup" as TK)}
              >
                <Dropdown
                  placeholder={t("providers.nodeGroupDefault" as TK)}
                  value={nodeGroupLabel}
                  selectedOptions={[nodeGroupKey]}
                  onOptionSelect={(_, d) => {
                    const v = d.optionValue ?? "default";
                    if (v === "default") {
                      setForm((f) => (f ? { ...f, node_group_id: null, node_group_direct: false } : f));
                    } else if (v === "system") {
                      setForm((f) => (f ? { ...f, node_group_id: systemGroup?.id ?? null, node_group_direct: false } : f));
                    } else if (v === "direct") {
                      setForm((f) => (f ? { ...f, node_group_id: null, node_group_direct: true } : f));
                    } else {
                      const n = Number(v);
                      setForm((f) => (f ? { ...f, node_group_id: Number.isNaN(n) ? null : n, node_group_direct: false } : f));
                    }
                  }}
                >
                  <Option value="default" text={t("providers.nodeGroupDefault" as TK)}>
                    {t("providers.nodeGroupDefault" as TK)}
                  </Option>
                  <Option value="system" text={t("providers.nodeGroupSystem" as TK)}>
                    {t("providers.nodeGroupSystem" as TK)}
                  </Option>
                  <Option value="direct" text={t("providers.nodeGroupDirect" as TK)}>
                    {t("providers.nodeGroupDirect" as TK)}
                  </Option>
                  {visibleGroups.map((g) => (
                    <Option key={g.id} value={String(g.id)} text={g.name}>
                      {g.name}
                      {g.is_system ? ` (${t("nodes.systemBadge" as TK)})` : ""}
                    </Option>
                  ))}
                </Dropdown>
              </Field>
              <Switch
                label={t("common.enabled" as TK)}
                checked={form?.enabled ?? true}
                onChange={(_, d) =>
                  setForm((f) => (f ? { ...f, enabled: d.checked } : f))
                }
              />
              <Field
                label={t("providers.keySelectMode" as TK)}
                hint={t("providers.keySelectModeHint" as TK)}
              >
                <Dropdown
                  value={
                    form
                      ? KEY_SELECT_MODE_LABEL[form.key_select_mode]
                      : KEY_SELECT_MODE_LABEL.round_robin
                  }
                  selectedOptions={
                    form ? [form.key_select_mode] : ["round_robin"]
                  }
                  onOptionSelect={(_, d) =>
                    d.optionValue &&
                    setForm((f) =>
                      f
                        ? {
                            ...f,
                            key_select_mode: d.optionValue as KeySelectMode,
                          }
                        : f,
                    )
                  }
                >
                  {(Object.keys(KEY_SELECT_MODE_LABEL) as KeySelectMode[]).map(
                    (m) => (
                      <Option key={m} value={m} text={KEY_SELECT_MODE_LABEL[m]}>
                        {KEY_SELECT_MODE_LABEL[m]}
                      </Option>
                    ),
                  )}
                </Dropdown>
              </Field>
              <Field
                label={t("providers.rateLimitCooldown" as TK)}
                hint={t("providers.rateLimitCooldownHint" as TK)}
              >
                <SpinButton
                  value={form?.rate_limit_cooldown_seconds ?? 0}
                  min={0}
                  onChange={(_, d) => {
                    const next =
                      d.value ??
                      (d.displayValue ? Number(d.displayValue) : undefined);
                    if (next != null && !Number.isNaN(next))
                      setForm((f) =>
                        f
                          ? { ...f, rate_limit_cooldown_seconds: Math.max(0, next) }
                          : f,
                      );
                  }}
                />
              </Field>
              <Field
                label={t("providers.newApiMode" as TK)}
                hint={t("providers.newApiModeHint" as TK)}
              >
                <Dropdown
                  value={t(`providers.newApiMode${
                    form?.new_api_mode === "enabled"
                      ? "Enabled"
                      : form?.new_api_mode === "disabled"
                        ? "Disabled"
                        : "Auto"
                  }` as TK)}
                  selectedOptions={[form?.new_api_mode ?? "auto"]}
                  onOptionSelect={(_, d) =>
                    d.optionValue &&
                    setForm((f) =>
                      f
                        ? { ...f, new_api_mode: d.optionValue as NewApiMode }
                        : f,
                    )
                  }
                >
                  <Option value="auto" text={t("providers.newApiModeAuto" as TK)}>
                    {t("providers.newApiModeAuto" as TK)}
                  </Option>
                  <Option value="enabled" text={t("providers.newApiModeEnabled" as TK)}>
                    {t("providers.newApiModeEnabled" as TK)}
                  </Option>
                  <Option value="disabled" text={t("providers.newApiModeDisabled" as TK)}>
                    {t("providers.newApiModeDisabled" as TK)}
                  </Option>
                </Dropdown>
              </Field>
              <Field
                label={t("providers.protectedErrorRetry" as TK)}
                hint={t("providers.protectedErrorRetryWarning" as TK)}
                style={{
                  padding: 12,
                  borderRadius: tokens.borderRadiusMedium,
                  background: tokens.colorStatusWarningBackground1,
                  border: `1px solid ${tokens.colorStatusWarningBorder1}`,
                }}
              >
                <Switch
                  checked={form?.protected_error_retry_enabled ?? false}
                  onChange={(_, d) =>
                    setForm((f) =>
                      f
                        ? { ...f, protected_error_retry_enabled: d.checked }
                        : f,
                    )
                  }
                />
              </Field>
              <SelectiveIgnoreRuleEditor form={form} setForm={setForm} />
              <div style={{ display: form?.type === "claude-code" ? "block" : "none" }}>
                <Switch
                  label={t("providers.dropIdentityLabel" as TK)}
                  checked={form?.drop_opencode_identity_block ?? false}
                  onChange={(_, d) =>
                    setForm((f) =>
                      f ? { ...f, drop_opencode_identity_block: d.checked } : f,
                    )
                  }
                />
              </div>
              <Field
                label={t("providers.retryZeroToken" as TK)}
                hint={t("providers.retryZeroTokenHint" as TK)}
              >
                <Switch
                  checked={form?.retry_on_zero_token ?? false}
                  onChange={(_, d) =>
                    setForm((f) =>
                      f ? { ...f, retry_on_zero_token: d.checked } : f,
                    )
                  }
                />
              </Field>
              {/* OpenAI-style upstreams only: gate the developer→system remap
                  per provider. Hidden for non-OpenAI-style adapters where the
                  backend already ignores the flag. */}
              <div style={{ display: form?.type === "openai" ? "block" : "none" }}>
                <Field
                  label={t("providers.normalizeDeveloperRole" as TK)}
                  hint={t("providers.normalizeDeveloperRoleHint" as TK)}
                >
                  <Switch
                    checked={form?.normalize_developer_role_to_system ?? true}
                    onChange={(_, d) =>
                      setForm((f) =>
                        f
                          ? { ...f, normalize_developer_role_to_system: d.checked }
                          : f,
                      )
                    }
                  />
                </Field>
              </div>
              <div style={{display:form?.id ? "none":"grid", gap:12}}>
                <Switch label={t("providerCatalog.syncEnabled" as TK)} checked={!!form?.sync_enabled} onChange={(_,d)=>setForm(f=>f&&{...f,sync_enabled:d.checked})}/>
                <Field label={t("providerCatalog.interval" as TK)} hint={t("providerCatalog.intervalHint" as TK)}><Input type="number" min={0} value={String(form?.sync_interval_seconds??0)} onChange={(_,d)=>setForm(f=>f&&{...f,sync_interval_seconds:Math.max(0,Math.floor(Number(d.value)||0))})}/></Field>
                <Field label={t("providerCatalog.syncUrl" as TK)} hint={t("providerCatalog.syncUrlHint" as TK)}><Input value={form?.sync_url??""} onChange={(_,d)=>setForm(f=>f&&{...f,sync_url:d.value})}/></Field>
              </div>
              {!form?.id && (
                <>
                  <Field
                    label={t("providers.initialKeys" as TK)}
                    hint={t("providers.initialKeysHint" as TK)}
                  >
                    <Textarea
                      value={form?.initial_keys ?? ""}
                      rows={4}
                      placeholder={"sk-...\nsk-... # optional description\nsk-..."}
                      onChange={(_, d) =>
                        setForm((f) => (f ? { ...f, initial_keys: d.value } : f))
                      }
                    />
                  </Field>
                  {(form?.initial_keys ?? "").trim() && (
                    <Field label={t("providers.initialKeysPool" as TK)}>
                      <Input
                        value={form?.initial_keys_pool ?? ""}
                        placeholder="(untagged)"
                        onChange={(_, d) =>
                          setForm((f) =>
                            f ? { ...f, initial_keys_pool: d.value } : f,
                          )
                        }
                      />
                    </Field>
                  )}
                </>
              )}
            </div>
      </FormOverlay>

      <Popover
        open={keyPickerOpen}
        onOpenChange={(_, d) => !d.open && setKeyPickerOpen(false)}
        positioning={{ target: keyPickerTriggerRef.current }}
      >
        <PopoverSurface>
          <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                paddingTop: 8,
                minWidth: 360,
              }}
          >
            <Text weight="semibold">{t("providers.useExistingKeyTitle" as TK)}</Text>
              <div style={{ display: keyPickerLoading ? "flex" : "none", justifyContent: "center", padding: 16 }}>
                <Spinner size="small" />
              </div>
              <div style={{ display: !keyPickerLoading && keyPickerKeys.length === 0 ? "block" : "none" }}>
                <Text style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("providers.useExistingKeyNoKeys" as TK)}
                </Text>
              </div>
              <div style={{ display: !keyPickerLoading && keyPickerKeys.length > 0 ? "flex" : "none", flexDirection: "column" }}>
                {keyPickerKeys.map((k) => (
                  <Button
                    key={k.id}
                    appearance="subtle"
                    style={{ justifyContent: "flex-start" }}
                    onClick={() => selectKeyForFetch(k.id)}
                  >
                    {t("providers.useExistingKeyNum" as TK).replace("{index}", String(k.index))}
                    {k.pool ? ` · ${k.pool}` : ""}
                    {k.note ? ` · ${k.note}` : ""}
                  </Button>
                ))}
              </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                appearance="secondary"
                onClick={() => setKeyPickerOpen(false)}
              >
                {t("common.cancel" as TK)}
              </Button>
            </div>
          </div>
        </PopoverSurface>
      </Popover>

      {catalogFor ? (
        <ProviderCatalogPanel
          provider={catalogFor}
          overlayMode={overlayMode}
          onClose={() => setCatalogId(null)}
          onSaved={providers.reload}
        />
      ) : null}

    </div>
  );
}
