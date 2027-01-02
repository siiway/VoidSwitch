import {
  Badge,
  Button,
  Checkbox,
  Divider,
  Input,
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
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowSyncRegular,
  CheckmarkCircleRegular,
  CopyRegular,
  DeleteRegular,
  DismissRegular,
  EditRegular,
  EyeRegular,
  KeyRegular,
  ProhibitedRegular,
} from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Translations } from "../i18n/locales/en";
import { api, API_BASE } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { KeyRevealDialog } from "../components/KeyRevealDialog";
import type {
  PlatformAPIKey,
  PlatformAPIKeyScopeCatalogue,
  PlatformAPIKeyWithSecret,
} from "../api/types";
import { queryEnum, useQueryState } from "../lib/queryState";
import { useOverlayMode, usePreference } from "../lib/prefs";
import {
  Field,
DataTable,
  EmptyState,
  ErrorText,
  Loading,
  PageHeader,
  FormOverlay, FilterBuilder, validFilter, matchesWildcard, type FilterCondition, type FilterField,
  UserHandle,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
  useRowClasses,
  useCopy,
  CopyButton,
  ColumnOptions,
  ColumnResizeHandle,
  columnTableStyle,
  visibleColumns,
  nextSort,
  useColumnReorder,
  useRowActionsMenu,
  type RowAction,
  type ColumnLayout,
  type LayoutColumn,
  type ListSort,
  actionColumnWidth,
} from "../components/ui";

function CodeBlock({ code }: { code: string }) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const { state, copy } = useCopy();

  return (
    <div style={{ position: "relative" }}>
      <Button
        size="small"
        appearance="subtle"
        icon={state === "copied" ? <CheckmarkCircleRegular /> : <CopyRegular />}
        onClick={() => void copy(code)}
        aria-label={t("platformApiKeys.copy" as TK)}
        style={{ position: "absolute", top: 6, right: 6, zIndex: 1 }}
      />
      <pre
        style={{
          margin: 0,
          background: tokens.colorNeutralBackground3,
          color: tokens.colorNeutralForeground1,
          padding: 12,
          paddingRight: 44,
          borderRadius: tokens.borderRadiusMedium,
          overflowX: "auto",
          whiteSpace: "pre",
          fontFamily: tokens.fontFamilyMonospace,
          fontSize: tokens.fontSizeBase200,
          lineHeight: tokens.lineHeightBase200,
        }}
      >
        {code}
      </pre>
    </div>
  );
}

/**
 * The scope picker. Only "read" is offered as a broad shorthand; every other
 * grant is an individual action, grouped by category so a whole category can be
 * selected at once. Per-provider key scopes get one row per provider, because a
 * grant must name the provider it applies to.
 */
function ScopePicker({
  catalogue,
  selected,
  onChange,
  notGrantable,
}: {
  catalogue: PlatformAPIKeyScopeCatalogue;
  selected: string[];
  onChange: (next: string[]) => void;
  // Stored scopes that are no longer grantable by the owner's current role
  // (e.g. a demoted owner's key). Shown flagged so an operator sees the drift
  // and can prune them; saving without touching scopes leaves them intact.
  notGrantable?: string[];
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;

  const chosen = useMemo(() => new Set(selected), [selected]);

  function toggle(scope: string, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(scope);
    else next.delete(scope);
    onChange([...next]);
  }

  function toggleMany(scopes: string[], on: boolean) {
    const next = new Set(chosen);
    for (const s of scopes) {
      if (on) next.add(s);
      else next.delete(s);
    }
    onChange([...next]);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, width: "100%", minWidth: 0 }}>
      {notGrantable && notGrantable.length > 0 ? (
        <div>
          <Text weight="semibold" block style={{ marginBottom: 6 }}>
            {t("platformApiKeys.notGrantableTitle" as TK)}
          </Text>
          <Text
            size={200}
            block
            style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
          >
            {t("platformApiKeys.notGrantableHint" as TK)}
          </Text>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {notGrantable.map((s) => (
              <Badge
                key={s}
                size="small"
                appearance="outline"
                color="warning"
                icon={<ProhibitedRegular />}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {s}
                  <Button
                    size="small"
                    appearance="transparent"
                    icon={<DismissRegular />}
                    aria-label={`${t("common.delete" as TK)}: ${s}`}
                    onClick={() => onChange(selected.filter((v) => v !== s))}
                    style={{ minWidth: 0, height: 16, padding: 0 }}
                  />
                </span>
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <Text weight="semibold" block style={{ marginBottom: 6 }}>
          {t("platformApiKeys.wildcards" as TK)}
        </Text>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {catalogue.broad.map((s) => (
            <Checkbox
              key={s.scope}
              checked={chosen.has(s.scope)}
              onChange={(_, d) => toggle(s.scope, d.checked === true)}
              label={s.scope}
            />
          ))}
        </div>
      </div>

      <div>
        <Text weight="semibold" block style={{ marginBottom: 8 }}>
          {t("platformApiKeys.individualActions" as TK)}
        </Text>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            maxHeight: 320,
            overflowY: "auto",
            paddingRight: 4,
          }}
        >
          {catalogue.categories.map((group) => {
            const scopes = group.actions.map((a) => a.scope);
            const all = scopes.every((s) => chosen.has(s));
            return (
              <div key={group.category}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <Checkbox
                    checked={all}
                    onChange={(_, d) => toggleMany(scopes, d.checked === true)}
                    label={group.category}
                  />
                  <Tooltip
                    content={t("platformApiKeys.selectWholeCategory" as TK)}
                    relationship="description"
                  >
                    <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                      {t("platformApiKeys.actionCount" as TK).replace(
                        "{count}",
                        String(scopes.length),
                      )}
                    </Text>
                  </Tooltip>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, paddingLeft: 26 }}>
                  {group.actions.map((a) => (
                    <Checkbox
                      key={a.scope}
                      checked={chosen.has(a.scope)}
                      onChange={(_, d) => toggle(a.scope, d.checked === true)}
                      label={a.scope}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: catalogue.can_manage_provider_keys ? "block" : "none" }}>
        <Text weight="semibold" block style={{ marginBottom: 6 }}>
          {t("platformApiKeys.providerKeys" as TK)}
        </Text>
        <Text
          size={200}
          block
          style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
        >
          {t("platformApiKeys.providerKeysHint" as TK)}
        </Text>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {catalogue.providers.map((p) => {
            const scope = `provider-key:${p.slug}.*`;
            return (
              <Checkbox
                key={p.slug}
                checked={chosen.has(scope)}
                onChange={(_, d) => toggle(scope, d.checked === true)}
                label={`${p.name} (${p.slug})`}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** The one-time secret dialog, with the connect snippets next to it. */
function SecretDialog({
  created,
  onClose,
}: {
  created: PlatformAPIKeyWithSecret | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  // The tab is in the URL, so a link can open the page on either client.
  const [tab, setTab] = useQueryState(
    "tab",
    "mcp",
    queryEnum(["mcp", "curl"] as const, "mcp"),
  );
  const overlayMode = useOverlayMode();

  const key = created?.key ?? "vsapi-...";
  const mcpConfig = `{
  "mcpServers": {
    "voidswitch": {
      "type": "http",
      "url": "${API_BASE}/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}`;
  const curlSnippet = `curl -s ${API_BASE}/api/v1/whoami \\
  -H "Authorization: Bearer ${key}"

curl -s ${API_BASE}/api/v1/models \\
  -H "Authorization: Bearer ${key}"`;

  return (
    <FormOverlay
      open={created !== null}
      onClose={onClose}
      title={t("platformApiKeys.secretTitle" as TK)}
      mode={overlayMode}
      width={720}
      actions={() => (
        <Button appearance="primary" onClick={onClose}>
          {t("platformApiKeys.secretDone" as TK)}
        </Button>
      )}
    >
      <div style={{ width: "100%", minWidth: 0 }}>
            <Text
              block
              style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
            >
              {t("platformApiKeys.secretWarning" as TK)}
            </Text>
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                background: tokens.colorNeutralBackground3,
                padding: 12,
                borderRadius: tokens.borderRadiusMedium,
                wordBreak: "break-all",
                marginBottom: 14,
              }}
            >
              <Text font="monospace" style={{ flex: 1 }}>
                {key}
              </Text>
              <CopyButton text={key} label={t("platformApiKeys.copy" as TK)} />
            </div>

            <TabList
              selectedValue={tab}
              onTabSelect={(_, d) => setTab(String(d.value))}
              style={{ marginBottom: 10 }}
            >
              <Tab value="mcp">{t("platformApiKeys.mcpClient" as TK)}</Tab>
              <Tab value="curl">{t("platformApiKeys.restApi" as TK)}</Tab>
            </TabList>
            {tab === "mcp" ? (
              <>
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
                >
                  {t("platformApiKeys.mcpHint" as TK)}
                </Text>
                <CodeBlock code={mcpConfig} />
              </>
            ) : (
              <>
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
                >
                  {t("platformApiKeys.restHint" as TK)}
                </Text>
                <CodeBlock code={curlSnippet} />
              </>
            )}
      </div>
    </FormOverlay>
  );
}

// Connect snippets, shown the same way the Void-Token page shows them: one
// placeholder key, three clients. The placeholder is spelled out in every snippet
// so a copied block is never runnable by accident.
function connectSnippets() {
  const key = "vsapi-...";
  return {
    mcp: `{
  "mcpServers": {
    "voidswitch": {
      "type": "http",
      "url": "${API_BASE}/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}`,
    rest: `export VOIDSWITCH_BASE_URL=${API_BASE}/api/v1
export VOIDSWITCH_API_KEY=${key}

curl -s "$VOIDSWITCH_BASE_URL/whoami" \
  -H "Authorization: Bearer $VOIDSWITCH_API_KEY"

curl -s "$VOIDSWITCH_BASE_URL/models" \
  -H "Authorization: Bearer $VOIDSWITCH_API_KEY"`,
    python: `from voidswitch import Client

vs = Client("${API_BASE}", api_key="${key}")

print(vs.whoami())            # owner, role and the scopes in effect
for model in vs.models.list():
    print(model["model_id"], model["enabled"])`,
  };
}

// scopeActive reports whether one scope actually works for the key. The effective
// set may contain "*" (an owner's blanket grant) and provider entries name a
// slug, so plain set membership is not enough — this mirrors the backend's
// matcher so a badge never claims a working scope is inactive.
function scopeActive(key: PlatformAPIKey, scope: string): boolean {
  const eff = key.effective_scopes;
  if (eff.includes(scope)) return true;
  // Provider scopes are only ever granted per slug, never by a blanket.
  if (scope.startsWith("provider-key")) return false;
  if (eff.includes("*")) return true;
  const category = scope.split(".")[0];
  return eff.includes(`${category}.*`);
}

export function PlatformAPIKeys() {
  const rowClasses = useRowClasses();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const confirm = useConfirm();
  const { isOwner, user } = useAuth();
  const [revealOpen, setRevealOpen] = useState(false);
  const overlayMode = useOverlayMode();
  // The cross-user view is owner/co-owner only and off by default: a staff
  // member's own keys are the normal case, and revealing everyone's should be a
  // deliberate action rather than the page's opening state.
  const [showAllUsers, setShowAllUsers] = useState(false);
  const adminMode = isOwner && showAllUsers;
  const list = useAsync<PlatformAPIKey[]>(
    () => api.get(adminMode ? "/api/admin/api-keys" : "/api/me/api-keys"),
    [adminMode],
  );
  const catalogue = useAsync<PlatformAPIKeyScopeCatalogue>(() =>
    api.get("/api/me/api-keys/scopes"),
  );

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("default");
  const [scopes, setScopes] = useState<string[]>(["read"]);
  const [created, setCreated] = useState<PlatformAPIKeyWithSecret | null>(null);
  const [client, setClient] = useState("mcp");
  const [editing, setEditing] = useState<PlatformAPIKey | null>(null);
  const [editName, setEditName] = useState("");
  const [editScopes, setEditScopes] = useState<string[]>([]);

  // Cross-user editing (owner only): name, scopes and expiry. Never secret,
  // enable or rotate — those stay with the key's owner.
  const [adminEditing, setAdminEditing] = useState<PlatformAPIKey | null>(null);
  const [adminEditName, setAdminEditName] = useState("");
  const [adminEditScopes, setAdminEditScopes] = useState<string[]>([]);
  const [adminEditExpires, setAdminEditExpires] = useState("");
  // The catalogue capped to the *target owner's* current role, so the picker
  // never offers a scope the save would reject (owner-only scopes for an admin's
  // key). Loaded when the dialog opens; falls back to the caller's catalogue.
  const [adminCatalogue, setAdminCatalogue] = useState<{
    data: PlatformAPIKeyScopeCatalogue | null;
  }>({ data: null });

  const [keyFilters, setKeyFilters] = useQueryState<FilterCondition[]>("keyFilters", [], {
    parse: values => values.flatMap(raw => {try {const f = JSON.parse(raw); return f && typeof f.field === "string" && Array.isArray(f.values) ? [f] : []}catch{return []}}),
    serialize: conditions => conditions.map(c => JSON.stringify(c)),
  });

  function openCreate() {
    setName("default");
    setScopes(["read"]);
    setCreating(true);
  }

  async function create() {
    if (scopes.length === 0) {
      notify(t("platformApiKeys.needScope" as TK), undefined, "error");
      return;
    }
    try {
      const made = await api.post<PlatformAPIKeyWithSecret>("/api/me/api-keys", {
        name,
        scopes,
      });
      setCreated(made);
      setCreating(false);
      list.reload();
    } catch (e) {
      notify(
        t("platformApiKeys.createFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggleEnabled(key: PlatformAPIKey) {
    try {
      await api.patch(`/api/me/api-keys/${key.id}`, { enabled: !key.enabled });
      list.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function rotate(key: PlatformAPIKey) {
    const ok = await confirm({
      title: t("platformApiKeys.rotateTitle" as TK),
      message: t("platformApiKeys.rotateMsg" as TK).replace("{name}", key.name),
      confirmLabel: t("platformApiKeys.rotate" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      const rotated = await api.post<PlatformAPIKeyWithSecret>(
        `/api/me/api-keys/${key.id}/rotate`,
      );
      setCreated(rotated);
      list.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function remove(key: PlatformAPIKey) {
    const ok = await confirm({
      title: t("platformApiKeys.deleteTitle" as TK),
      message: t("platformApiKeys.deleteMsg" as TK).replace("{name}", key.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/api-keys/${key.id}`);
      list.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openEdit(key: PlatformAPIKey) {
    setEditing(key);
    setEditName(key.name);
    setEditScopes(key.scopes);
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await api.patch(`/api/me/api-keys/${editing.id}`, {
        name: editName.trim() || "default",
        ...(JSON.stringify(editScopes) !== JSON.stringify(editing.scopes) ? { scopes: editScopes } : {}),
      });
      setEditing(null);
      list.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openAdminEdit(key: PlatformAPIKey) {
    setAdminEditing(key);
    setAdminEditName(key.name);
    setAdminEditScopes(key.scopes);
    setAdminEditExpires(key.expires_at ? key.expires_at.slice(0, 10) : "");
    setAdminCatalogue({ data: null });
    // Fetch the catalogue capped to the key owner's current role. The stored
    // scopes stay in the selection even when they are no longer grantable, so
    // the picker can flag them rather than silently dropping or offering them.
    void api
      .get<PlatformAPIKeyScopeCatalogue>("/api/me/api-keys/scopes", {
        user_id: key.user_id,
      })
      .then((data) => setAdminCatalogue({ data }))
      .catch(() => setAdminCatalogue({ data: null }));
  }

  async function saveAdminEdit() {
    if (!adminEditing) return;
    // Send expires_at only when it changed, so a rename never rewrites (or
    // accidentally keeps) an expiry the operator did not touch.
    const prev = adminEditing.expires_at ? adminEditing.expires_at.slice(0, 10) : "";
    const body: Record<string, unknown> = {
      name: adminEditName.trim() || "default",
      ...(JSON.stringify(adminEditScopes) !== JSON.stringify(adminEditing.scopes) ? { scopes: adminEditScopes } : {}),
    };
    if (adminEditExpires !== prev) {
      body.expires_at = adminEditExpires ? new Date(adminEditExpires).toISOString() : null;
    }
    try {
      await api.patch(`/api/admin/api-keys/${adminEditing.id}`, body);
      setAdminEditing(null);
      list.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function adminDisable(key: PlatformAPIKey) {
    const ok = await confirm({
      title: t("platformApiKeys.adminDisableTitle" as TK),
      message: t("platformApiKeys.adminDisableMsg" as TK).replace("{name}", key.name),
      confirmLabel: t("platformApiKeys.disable" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.post(`/api/admin/api-keys/${key.id}/disable`);
      list.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function adminRemove(key: PlatformAPIKey) {
    const ok = await confirm({
      title: t("platformApiKeys.adminDeleteTitle" as TK),
      message: t("platformApiKeys.adminDeleteMsg" as TK).replace("{name}", key.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/admin/api-keys/${key.id}`);
      list.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  const fields: FilterField[] = [
    {id:"user", type:"text", label:t("platformApiKeys.user" as TK)},
    {id:"name", type:"text", label:t("platformApiKeys.name" as TK)},
    {id:"key_prefix", type:"text", label:t("platformApiKeys.prefix" as TK)},
    {id:"enabled", type:"boolean", label:t("platformApiKeys.status" as TK)},
    {id:"scopes", type:"set", label:t("platformApiKeys.scopes" as TK), options:[...new Set((list.data ?? []).flatMap(k=>k.scopes))].map(value=>({value,label:value}))},
    {id:"created_at", type:"time", label:t("platformApiKeys.created" as TK)},
    {id:"expires_at", type:"time", allowEmpty:true, label:t("platformApiKeys.expires" as TK)},
    {id:"last_used_at", type:"time", allowEmpty:true, label:t("platformApiKeys.lastUsed" as TK)},
  ];
  const filters = keyFilters.filter(f=>validFilter(fields,f));
  const shownKeys = (list.data ?? []).filter(k=>adminMode ? filters.every(({field,operator:op,values})=>{
    const raw = field === "user" ? `${k.user_name ?? ""} ${k.user_nickname ?? ""} ${k.user_id}` : k[field as keyof PlatformAPIKey];
    const empty = raw == null || raw === "" || (Array.isArray(raw) && !raw.length);
    if(op === "empty" || op === "notEmpty") return op === "empty" ? empty : !empty;
    if(Array.isArray(raw)) return op === "all" ? values.every(v=>raw.includes(v)) : values.some(v=>raw.includes(v)) !== (op === "none");
    const text=String(raw ?? "").toLowerCase(); const value=values[0].toLowerCase();
    switch(op){
      case "eq": return text===value;
      case "ne": return text!==value;
      case "contains": return text.includes(value);
      case "notContains": return !text.includes(value);
      case "prefix": return text.startsWith(value);
      case "wildcard": return matchesWildcard(String(raw ?? ""), values[0]);
      case "in": return values.some(v=>v.toLowerCase()===text);
      case "notIn": return !values.some(v=>v.toLowerCase()===text);
      case "before": return Date.parse(text)<Date.parse(value);
      case "after": return Date.parse(text)>Date.parse(value);
      case "between": return Date.parse(text)>=Date.parse(value)&&Date.parse(text)<=Date.parse(values[1]);
      default: return false;
    }
  }) : k.user_id===user?.id);

  const [layout, setLayout] = usePreference<ColumnLayout>("platformApiKeys.table.layout", {});
  const columns = useMemo<LayoutColumn[]>(() => {
    const all: LayoutColumn[] = [
      { id: "id", label: "ID", width: 64, required: true },
    ];
    if (adminMode) all.push({ id: "user", label: t("platformApiKeys.user" as TK), width: 170 });
    all.push(
      { id: "name", label: t("platformApiKeys.name" as TK), width: 160 },
      { id: "prefix", label: t("platformApiKeys.prefix" as TK), width: 140 },
      { id: "scopes", label: t("platformApiKeys.scopes" as TK), width: 220 },
      { id: "status", label: t("platformApiKeys.status" as TK), width: 120 },
      { id: "created", label: t("platformApiKeys.created" as TK), width: 160 },
      { id: "expires", label: t("platformApiKeys.expires" as TK), width: 140 },
      { id: "last_used", label: t("platformApiKeys.lastUsed" as TK), width: 170 },
      { id: "actions", label: t("platformApiKeys.actions" as TK), width: actionColumnWidth(4), required: true },
    );
    return all;
  }, [t, adminMode]);
  const shownColumns = useMemo(() => visibleColumns(columns, layout), [columns, layout]);
  const reorderColumn = useColumnReorder(columns, layout, setLayout);
  const [sort, setSort] = useState<ListSort | undefined>(undefined);
  const sortedKeys = useMemo(() => {
    if (!sort) return shownKeys;
    const dir = sort.direction === "asc" ? 1 : -1;
    const value = (k: PlatformAPIKey): string | number => {
      switch (sort.id) {
        case "id": return k.id;
        case "user": return `${k.user_name ?? k.user_id}`.toLowerCase();
        case "name": return k.name.toLowerCase();
        case "prefix": return (k.key_prefix ?? "").toLowerCase();
        case "scopes": return k.scopes.join(",");
        case "status": return k.enabled ? 1 : 0;
        case "created": return Date.parse(k.created_at) || 0;
        case "expires": return k.expires_at ? Date.parse(k.expires_at) : 0;
        case "last_used": return k.last_used_at ? Date.parse(k.last_used_at) : 0;
        default: return k.id;
      }
    };
    return [...shownKeys].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.id - b.id;
    });
  }, [shownKeys, sort]);

  return (
    <div>
      <PageHeader
        title={t("platformApiKeys.title" as TK)}
        subtitle={t("platformApiKeys.subtitle" as TK)}
        onRefresh={() => {
          list.reload();
          catalogue.reload();
        }}
      />

      <div
        style={{
          padding: 16,
          marginBottom: 20,
          border: `1px solid ${tokens.colorNeutralStroke1}`,
          borderRadius: tokens.borderRadiusLarge,
          background: tokens.colorNeutralBackground1,
          minWidth: 0,
          overflowWrap: "anywhere",
        }}
      >
        <Text weight="semibold" block style={{ marginBottom: 2 }}>
          {t("platformApiKeys.connect" as TK)}
        </Text>
        <Text
          size={200}
          block
          style={{ color: tokens.colorNeutralForeground3, marginBottom: 10 }}
        >
          {t("platformApiKeys.connectDesc" as TK)}
        </Text>

        <TabList
          selectedValue={client}
          onTabSelect={(_, d) => setClient(d.value as string)}
          style={{ marginBottom: 10 }}
        >
          <Tab value="mcp">{t("platformApiKeys.mcpClient" as TK)}</Tab>
          <Tab value="rest">{t("platformApiKeys.restApi" as TK)}</Tab>
          <Tab value="python">{t("platformApiKeys.pythonSdk" as TK)}</Tab>
        </TabList>

        {client === "mcp" ? (
          <>
            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
            >
              {t("platformApiKeys.mcpHint" as TK)}
            </Text>
            <CodeBlock code={connectSnippets().mcp} />
          </>
        ) : null}
        {client === "rest" ? (
          <>
            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
            >
              {t("platformApiKeys.restHint" as TK)}
            </Text>
            <CodeBlock code={connectSnippets().rest} />
          </>
        ) : null}
        {client === "python" ? (
          <>
            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
            >
              {t("platformApiKeys.pythonHint" as TK)}
            </Text>
            <CodeBlock code={connectSnippets().python} />
          </>
        ) : null}
      </div>

      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 20,
          flexWrap: "wrap",
        }}
      >
        <Button
          appearance="primary"
          icon={<AddRegular />}
          onClick={openCreate}
          data-shortcut="apply"
        >
          {t("platformApiKeys.create" as TK)}
        </Button>
        {isOwner && (
          <Tooltip content={t("reveal.title" as TK)} relationship="label">
            <Button appearance="subtle" icon={<EyeRegular />} aria-label={t("reveal.title" as TK)} onClick={() => setRevealOpen(true)} />
          </Tooltip>
        )}
        {isOwner ? (
          <Tooltip
            content={t("platformApiKeys.ownerOnlyToggle" as TK)}
            relationship="description"
          >
            <Checkbox
              checked={showAllUsers}
              onChange={(_, d) => {
                setShowAllUsers(d.checked === true);
                setKeyFilters([]);
              }}
              label={t("platformApiKeys.showAllUsers" as TK)}
            />
          </Tooltip>
        ) : null}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        {adminMode ? <FilterBuilder fields={fields} value={filters} onChange={setKeyFilters} /> : null}
        <ColumnOptions columns={columns} value={layout} onChange={setLayout} />
      </div>

      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <ErrorText error={list.error} />
      ) : shownKeys.length === 0 ? (
        <EmptyState
          icon={<KeyRegular />}
          title={t(((list.data ?? []).length ? "common.emptyResults" : "platformApiKeys.emptyTitle") as TK)}
          description={t(((list.data ?? []).length ? "common.emptyResultsDesc" : "platformApiKeys.emptyDesc") as TK)}
        />
      ) : (
        <DataTable ariaLabel={t("platformApiKeys.title" as TK)} style={columnTableStyle(shownColumns)}>
          <TableHeader>
            <TableRow>
              {shownColumns.map((column) => (
                <TableHeaderCell
                  key={column.id}
                  {...reorderColumn(column.id)}
                  data-column-id={column.id}
                  style={{
                    width: column.width,
                    position: "relative",
                    paddingInlineEnd: 18,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    textAlign: column.id === "actions" ? "end" : undefined,
                  }}
                >
                  {column.id === "actions" ? (
                    column.label
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSort(nextSort(sort, column.id))}
                      style={{
                        appearance: "none",
                        border: "none",
                        background: "none",
                        padding: 0,
                        maxWidth: "100%",
                        font: "inherit",
                        color: "inherit",
                        cursor: "pointer",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {column.label}
                      {sort?.id === column.id ? (sort.direction === "asc" ? " ↑" : " ↓") : null}
                    </button>
                  )}
                  <ColumnResizeHandle
                    label={column.label}
                    width={column.width}
                    onChange={(width) =>
                      setLayout((current) => {
                        const widths = { ...current.widths };
                        if (width == null) delete widths[column.id];
                        else widths[column.id] = width;
                        return { ...current, widths };
                      })
                    }
                  />
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedKeys.map((key) => {
              const isOtherAdminMode = adminMode && key.user_id !== user?.id;
              const rowActions: RowAction[] = isOtherAdminMode
                ? [
                    { id: "edit", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openAdminEdit(key) },
                    { id: "disable", label: t("platformApiKeys.disable" as TK), icon: <ProhibitedRegular />, disabled: !key.enabled, onRun: () => adminDisable(key) },
                    { id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => adminRemove(key) },
                  ]
                : [
                    { id: "edit", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openEdit(key) },
                    { id: "toggle", label: key.enabled ? t("common.disable" as TK) : t("common.enable" as TK), icon: key.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />, onRun: () => toggleEnabled(key) },
                    { id: "rotate", label: t("platformApiKeys.rotate" as TK), icon: <ArrowSyncRegular />, onRun: () => rotate(key) },
                    { id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => remove(key) },
                  ];
              const cells: Record<string, React.ReactNode> = {
                id: <span style={{ color: tokens.colorNeutralForeground3, fontVariantNumeric: "tabular-nums" }}>{key.id}</span>,
                user: (
                  <UserHandle handle={key.user_name ?? `#${key.user_id}`} nickname={key.user_nickname} />
                ),
                name: <>{key.name}</>,
                prefix: <span style={{ fontFamily: tokens.fontFamilyMonospace }}>{key.key_prefix}</span>,
                scopes: (
                  <Tooltip
                    content={
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, maxWidth: 420 }}>
                        {key.scopes.map((sc) => (
                          <Badge key={sc} size="small" appearance={scopeActive(key, sc) ? "tint" : "outline"} color={scopeActive(key, sc) ? undefined : "subtle"}>{sc}</Badge>
                        ))}
                      </div>
                    }
                    relationship="description"
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {key.scopes.slice(0, 3).map((sc) => (
                        <Badge key={sc} appearance={scopeActive(key, sc) ? "tint" : "outline"} color={scopeActive(key, sc) ? undefined : "subtle"} size="small">{sc}</Badge>
                      ))}
                      {key.scopes.length > 3 ? (
                        <Badge appearance="outline" size="small">+{key.scopes.length - 3}</Badge>
                      ) : null}
                    </div>
                  </Tooltip>
                ),
                status: (
                  <>
                    <Badge color={key.enabled ? "success" : "subtle"} appearance="filled">
                      {key.enabled ? t("common.enabled" as TK) : t("common.disabled" as TK)}
                    </Badge>
                    {key.disabled_reason === "lost_staff" ? (
                      <Text size={100} block style={{ color: tokens.colorPaletteRedForeground1 }}>
                        {t("platformApiKeys.lostStaff" as TK)}
                      </Text>
                    ) : null}
                  </>
                ),
                created: <span style={{ color: tokens.colorNeutralForeground3 }}>{formatDate(key.created_at)}</span>,
                expires: <span style={{ color: tokens.colorNeutralForeground3 }}>{key.expires_at ? formatDate(key.expires_at) : t("platformApiKeys.neverExpires" as TK)}</span>,
                last_used: <span style={{ color: tokens.colorNeutralForeground3 }}>{formatDate(key.last_used_at)}</span>,
                actions: (
                  <div style={{ display: "flex", gap: 2, justifyContent: "flex-end" }}>
                    {isOtherAdminMode ? (
                      <>
                        <Tooltip content={t("common.edit" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={<EditRegular />} onClick={() => openAdminEdit(key)} aria-label={t("common.edit" as TK)} />
                        </Tooltip>
                        <Tooltip content={t("platformApiKeys.disable" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" disabled={!key.enabled} icon={<ProhibitedRegular />} onClick={() => adminDisable(key)} aria-label={t("platformApiKeys.disable" as TK)} />
                        </Tooltip>
                        <Tooltip content={t("common.delete" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={() => adminRemove(key)} aria-label={t("common.delete" as TK)} />
                        </Tooltip>
                      </>
                    ) : (
                      <>
                        <Tooltip content={t("common.edit" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={<EditRegular />} onClick={() => openEdit(key)} aria-label={t("common.edit" as TK)} />
                        </Tooltip>
                        <Tooltip content={key.enabled ? t("common.disable" as TK) : t("common.enable" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={key.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />} onClick={() => toggleEnabled(key)} aria-label={key.enabled ? t("common.disable" as TK) : t("common.enable" as TK)} />
                        </Tooltip>
                        <Tooltip content={t("platformApiKeys.rotate" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={<ArrowSyncRegular />} onClick={() => rotate(key)} aria-label={t("platformApiKeys.rotate" as TK)} />
                        </Tooltip>
                        <Tooltip content={t("common.delete" as TK)} relationship="label">
                          <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={() => remove(key)} aria-label={t("common.delete" as TK)} />
                        </Tooltip>
                      </>
                    )}
                  </div>
                ),
              };
              return (
                <TableRow
                  key={key.id}
                  className={!key.enabled ? rowClasses.disabled : undefined}
                  onContextMenu={(e) => useRowActionsMenu(rowActions).onContextMenu(e)}
                >
                  {shownColumns.map((column) => (
                    <TableCell key={column.id} data-column-id={column.id} style={{ width: column.width, maxWidth: column.width }}>
                      {cells[column.id]}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </DataTable>
      )}

      <SecretDialog created={created} onClose={() => setCreated(null)} />
      {isOwner && revealOpen && <KeyRevealDialog open defaultScope="platform" onClose={() => setRevealOpen(false)} />}

      <FormOverlay
        open={creating}
        onClose={() => setCreating(false)}
        title={t("platformApiKeys.createTitle" as TK)}
        mode={overlayMode}
        dirty={name !== "default" || scopes.length !== 1 || scopes[0] !== "read"}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" icon={<KeyRegular />} onClick={create}>
              {t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ width: "100%", minWidth: 0 }}>
          <Field label={t("platformApiKeys.name" as TK)} style={{ marginBottom: 14 }}>
            <Input value={name} onChange={(_, d) => setName(d.value)} />
          </Field>
          <Divider style={{ marginBottom: 12 }} />
          <Text weight="semibold" block style={{ marginBottom: 8 }}>
            {t("platformApiKeys.pickScopes" as TK)}
          </Text>
          {catalogue.loading ? (
            <Loading />
          ) : catalogue.error ? (
            <ErrorText error={catalogue.error} />
          ) : catalogue.data ? (
            <ScopePicker catalogue={catalogue.data} selected={scopes} onChange={setScopes} />
          ) : null}
          {!isOwner ? (
            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3, marginTop: 10 }}
            >
              {t("platformApiKeys.ownerOnlyHint" as TK)}
            </Text>
          ) : null}
        </div>
      </FormOverlay>

      <FormOverlay
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={t("platformApiKeys.editTitle" as TK)}
        mode={overlayMode}
        dirty={
          editing !== null &&
          (editName !== editing.name ||
            JSON.stringify(editScopes) !== JSON.stringify(editing.scopes))
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={saveEdit}>
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ width: "100%", minWidth: 0 }}>
          <Field label={t("platformApiKeys.name" as TK)} style={{ marginBottom: 14 }}>
            <Input value={editName} onChange={(_, d) => setEditName(d.value)} />
          </Field>
          <Divider style={{ marginBottom: 12 }} />
          {catalogue.data ? (
            <ScopePicker
              catalogue={catalogue.data}
              selected={editScopes}
              onChange={setEditScopes}
            />
          ) : (
            <Textarea
              value={editScopes.join("\n")}
              onChange={(_, d) =>
                setEditScopes(
                  d.value
                    .split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
            />
          )}
        </div>
      </FormOverlay>

      <FormOverlay
        open={adminEditing !== null}
        onClose={() => setAdminEditing(null)}
        title={t("platformApiKeys.adminEditTitle" as TK)}
        mode={overlayMode}
        dirty={
          adminEditing !== null &&
          (adminEditName !== adminEditing.name ||
            JSON.stringify(adminEditScopes) !== JSON.stringify(adminEditing.scopes) ||
            adminEditExpires !== (adminEditing.expires_at ? adminEditing.expires_at.slice(0, 10) : ""))
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={saveAdminEdit}>
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ width: "100%", minWidth: 0 }}>
          <Text
            size={200}
            block
            style={{ color: tokens.colorNeutralForeground3, marginBottom: 10 }}
          >
            {t("platformApiKeys.adminEditHint" as TK)}
          </Text>
          <Field label={t("platformApiKeys.name" as TK)} style={{ marginBottom: 14 }}>
            <Input
              value={adminEditName}
              onChange={(_, d) => setAdminEditName(d.value)}
            />
          </Field>
          <Field
            label={t("platformApiKeys.expires" as TK)}
            hint={t("platformApiKeys.expiresHint" as TK)}
            style={{ marginBottom: 14 }}
          >
            <Input
              type="date"
              value={adminEditExpires}
              onChange={(_, d) => setAdminEditExpires(d.value)}
            />
          </Field>
          {adminEditing?.enabled &&
          adminEditing.expires_at &&
          new Date(adminEditing.expires_at) < new Date() ? (
            <Text
              size={200}
              block
              style={{ color: tokens.colorPaletteDarkOrangeForeground1, marginBottom: 12 }}
            >
              {t("platformApiKeys.renewsHint" as TK)}
            </Text>
          ) : null}
          <Divider style={{ marginBottom: 12 }} />
          {adminCatalogue.data ? (
            <ScopePicker
              catalogue={adminCatalogue.data}
              selected={adminEditScopes}
              onChange={setAdminEditScopes}
              notGrantable={adminEditScopes.filter(
                (s) =>
                  !adminCatalogue.data!.categories.some((g) =>
                    g.actions.some((a) => a.scope === s),
                  ) &&
                  !adminCatalogue.data!.broad.some((b) => b.scope === s) &&
                  !adminCatalogue.data!.providers.some(
                    (p) => s === `provider-key:${p.slug}.*`,
                  ),
              )}
            />
          ) : null}
        </div>
      </FormOverlay>
    </div>
  );
}
