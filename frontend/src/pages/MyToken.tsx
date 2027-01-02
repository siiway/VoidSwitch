import {
  Badge,
  Button,
  Divider,
  Tab,
  TabList,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowSyncRegular,
  BugRegular,
  CheckmarkCircleRegular,
  CheckmarkRegular,
  CopyRegular,
  DeleteRegular,
  EditRegular,
  KeyRegular,
  ProhibitedRegular,
} from "@fluentui/react-icons";
import { useState, useMemo } from "react";
import { useTranslation, Trans } from "react-i18next";
import type { Translations } from "../i18n/locales/en";
import { api, API_BASE } from "../api/client";
import { writeClipboard } from "../lib/clipboard";
import { useSiteConfig } from "../site/SiteConfigContext";
import { docsUrl } from "../components/nav";
import { useFormatNumber } from "../lib/formatNumber";
import type { ModelEntry, VoidToken, VoidTokenWithSecret } from "../api/types";
import {
  ErrorText,
  DataTable,
  EmptyState,
  InfoCard,
  InfoGrid,
  Loading,
  PageHeader,
  FormOverlay,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
  useRowClasses,
  ColumnOptions,
  columnTableStyle,
  visibleColumns,
  useColumnReorder,
  useRowActionsMenu,
  type RowAction,
  type ColumnLayout,
  type LayoutColumn,
  actionColumnWidth,
} from "../components/ui";
import { usePreference } from "../lib/prefs";
import { buildOpencodeConfig, type ModelInfo } from "../lib/opencodeConfig";
import { TokenForm, liftsRestriction } from "../components/TokenForm";
import { SecretDialog } from "./Tokens";

interface Usage {
  requests: number;
  tokens: number;
  token_count: number;
}

// Client snippets — `vs-…` is the placeholder for a token minted below.
const OPENAI_SNIPPET = `export OPENAI_BASE_URL=${API_BASE}/v1
export OPENAI_API_KEY=vs-...`;

const CLAUDE_SNIPPET = `export ANTHROPIC_BASE_URL=${API_BASE}
export ANTHROPIC_AUTH_TOKEN=vs-...`;

/**
 * Install snippets for the two plugin generations. V2 is auto-discovered from
 * OpenCode's plugins directory; V1 has to be referenced from `opencode.json`.
 */
function installSnippets(version: "v2" | "v1") {
  const query = version === "v2" ? "" : "?v=1";
  return {
    sh: `curl -fsSL "${API_BASE}/install.sh${query}" | sh`,
    ps: `irm "${API_BASE}/install.ps1${query}" | iex`,
  };
}

/** A monospace code block with a one-click copy button. */
function CodeBlock({ code }: { code: string }) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await writeClipboard(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      notify(
        t("chat.copyFailed" as TK),
        t("myToken.clipboardUnavailable" as TK),
        "error",
      );
    }
  }

  return (
    <div style={{ position: "relative" }}>
      <Button
        size="small"
        appearance="subtle"
        icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
        onClick={copy}
        aria-label={t("myToken.copyToClipboard" as TK)}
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

export function MyToken() {
  const rowClasses = useRowClasses();
  const notify = useNotify();
  const confirm = useConfirm();
  const { t, i18n } = useTranslation();
  const fmt = useFormatNumber();
  type TK = keyof Translations;
  // Column order, visibility and widths are this browser's own choice.
  const [layout, setLayout] = usePreference<ColumnLayout>("myToken.table.layout", {});
  const columns = useMemo<LayoutColumn[]>(() => [
    { id: "id", label: t("tokens.id" as TK), width: 80, required: true },
    { id: "name", label: t("myToken.name" as TK), width: 200 },
    { id: "fingerprint", label: t("myToken.fingerprint" as TK), width: 180 },
    { id: "requests", label: t("myToken.requests" as TK), width: 110 },
    { id: "tokens", label: t("myToken.tokens" as TK), width: 130 },
    { id: "status", label: t("tokens.status" as TK), width: 110 },
    { id: "last_used", label: t("myToken.lastUsed" as TK), width: 170 },
    { id: "created", label: t("tokens.created" as TK), width: 170 },
    { id: "actions", label: t("myToken.actions" as TK), width: actionColumnWidth(5), required: true },
  ], [t]);
  const shownColumns = useMemo(() => visibleColumns(columns, layout), [columns, layout]);
  const reorderColumn = useColumnReorder(columns, layout, setLayout);
  const tokensList = useAsync<VoidToken[]>(() => api.get("/api/me/tokens"));
  const usage = useAsync<Usage>(() => api.get("/api/me/usage"));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("default");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [secret, setSecret] = useState<VoidTokenWithSecret | null>(null);
  const [client, setClient] = useState("openai");
  const [pluginVersion, setPluginVersion] = useState<"v2" | "v1">("v2");
  const [editing, setEditing] = useState<VoidToken | null>(null);
  const [editName, setEditName] = useState("");
  const [editAllowed, setEditAllowed] = useState<string[]>([]);
  const { config: siteConfig } = useSiteConfig();

  // The manual (no-script) OpenCode config is only built once the user expands
  // that section, and the catalog + defaults are fetched fresh from the API each
  // time it's opened so the snippet always reflects the latest synced models.
  const [manual, setManual] = useState<{
    loading: boolean;
    error?: string;
    config?: string;
  }>({ loading: false });

  async function loadManualConfig() {
    setManual({ loading: true });
    try {
      const [catalog] = await Promise.all([
        api.get<ModelEntry[]>("/api/models"),
      ]);
      const cfg = siteConfig;
      const infos: ModelInfo[] = catalog
        .filter((m) => m.enabled)
        .map((m) => ({
          id: m.model_id,
          display_name: m.display_name ?? undefined,
          description: m.description ?? undefined,
          opencode:
            m.opencode_config && Object.keys(m.opencode_config).length
              ? m.opencode_config
              : undefined,
        }));
      const config = buildOpencodeConfig(
        cfg.opencode_default_model || "claude-opus-4-8",
        cfg.opencode_small_model || "",
        infos,
        API_BASE,
      );
      setManual({ loading: false, config });
    } catch (e) {
      setManual({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function create() {
    try {
      const created = await api.post<VoidTokenWithSecret>("/api/me/tokens", {
        name: name.trim() || "default",
        allowed_models: allowed,
      });
      setSecret(created);
      setCreating(false);
      setName("default");
      setAllowed([]);
      tokensList.reload();
      usage.reload();
    } catch (e) {
      notify(
        t("myToken.createFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function rotate(token: VoidToken) {
    const ok = await confirm({
      title: t("myToken.rotateTitle" as TK),
      message: t("myToken.rotateMsg" as TK).replace("{name}", token.name),
      confirmLabel: t("myToken.rotate" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      const rotated = await api.post<VoidTokenWithSecret>(
        `/api/me/tokens/${token.id}/rotate`,
      );
      setSecret(rotated);
      tokensList.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function remove(token: VoidToken) {
    const ok = await confirm({
      title: t("myToken.deleteTitle" as TK),
      message: t("myToken.deleteMsg" as TK).replace("{name}", token.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/tokens/${token.id}`);
      tokensList.reload();
      usage.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggleDebug(token: VoidToken) {
    try {
      await api.patch(`/api/me/tokens/${token.id}`, { debug_enabled: !token.debug_enabled });
      tokensList.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggleEnabled(token: VoidToken) {
    try {
      await api.patch(`/api/me/tokens/${token.id}`, { enabled: !token.enabled });
      tokensList.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openEdit(token: VoidToken) {
    setEditing(token);
    setEditName(token.name);
    setEditAllowed(token.allowed_models ?? []);
  }

  async function saveEdit() {
    if (!editing) return;
    if (liftsRestriction(editing.allowed_models ?? [], editAllowed)) {
      const ok = await confirm({
        title: t("tokens.liftConfirmTitle" as TK),
        message: t("tokens.liftConfirmMsg" as TK),
        confirmLabel: t("common.save" as TK),
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await api.patch(`/api/me/tokens/${editing.id}`, {
        name: editName.trim() || "default",
        allowed_models: editAllowed,
      });
      setEditing(null);
      tokensList.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  return (
    <div>
      <PageHeader
        title={t("myToken.title" as TK)}
        subtitle={t("myToken.subtitle" as TK)}
        onRefresh={() => {
          tokensList.reload();
          usage.reload();
        }}
      />

      <div style={{ padding: 16, marginBottom: 20, border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: tokens.borderRadiusLarge, background: tokens.colorNeutralBackground1, minWidth: 0, overflowWrap: "anywhere" }}>
        <Text weight="semibold" block style={{ marginBottom: 2 }}>
          {t("myToken.connect" as TK)}
        </Text>
        <Text
          size={200}
          block
          style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
        >
          <Trans
            i18nKey="myToken.connectDesc"
            components={{ code: <code /> }}
          />
        </Text>

        <TabList
          selectedValue={client}
          onTabSelect={(_, d) => setClient(d.value as string)}
          style={{ marginBottom: 12 }}
        >
          <Tab value="openai">{t("myToken.openaiSdk" as TK)}</Tab>
          <Tab value="claude">{t("myToken.claudeCode" as TK)}</Tab>
          <Tab value="opencode">{t("myToken.opencode" as TK)}</Tab>
        </TabList>

        {client === "openai" ? <CodeBlock code={OPENAI_SNIPPET} /> : null}
        {client === "claude" ? <CodeBlock code={CLAUDE_SNIPPET} /> : null}
        {client === "opencode" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3 }}
            >
              <Trans
                i18nKey="myToken.opencodeDesc"
                components={{ code: <code /> }}
              />
            </Text>

            <TabList
              selectedValue={pluginVersion}
              onTabSelect={(_, d) => setPluginVersion(d.value as "v2" | "v1")}
            >
              <Tab value="v2">{t("myToken.pluginV2" as TK)}</Tab>
              <Tab value="v1">{t("myToken.pluginV1" as TK)}</Tab>
            </TabList>

            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3 }}
            >
              <Trans
                i18nKey={
                  pluginVersion === "v2"
                    ? "myToken.pluginV2Desc"
                    : "myToken.pluginV1Desc"
                }
                components={{ code: <code />, strong: <strong /> }}
              />
            </Text>

            <div>
              <Text
                size={200}
                weight="semibold"
                block
                style={{ marginBottom: 4 }}
              >
                {t("myToken.macosLinux" as TK)}
              </Text>
              <CodeBlock code={installSnippets(pluginVersion).sh} />
            </div>
            <div>
              <Text
                size={200}
                weight="semibold"
                block
                style={{ marginBottom: 4 }}
              >
                {t("myToken.windowsPs" as TK)}
              </Text>
              <CodeBlock code={installSnippets(pluginVersion).ps} />
            </div>

            {pluginVersion === "v1" ? (
              <div>
                <Text
                  size={200}
                  weight="semibold"
                  block
                  style={{ marginBottom: 4 }}
                >
                  {t("myToken.pluginV1Config" as TK)}
                </Text>
                <CodeBlock
                  code={`// ~/.config/opencode/opencode.json
{
  "plugin": ["$HOME/.config/opencode/plugins/voidswitch.plugin.ts"]
}`}
                />
              </div>
            ) : null}

            <Text
              size={200}
              block
              style={{ color: tokens.colorNeutralForeground3 }}
            >
              <Trans
                i18nKey="myToken.opencodeAfter"
                components={{
                  code: <code />,
                  strong: <strong />,
                }}
              />
            </Text>

            <Divider />

            <details
              onToggle={(e) => {
                // Fetch + build the config fresh every time it's opened so it
                // always reflects the latest synced models.
                if ((e.currentTarget as HTMLDetailsElement).open) {
                  void loadManualConfig();
                }
              }}
            >
              <summary
                style={{
                  cursor: "pointer",
                  fontSize: tokens.fontSizeBase200,
                  color: tokens.colorNeutralForeground2,
                }}
              >
                {t("myToken.manual" as TK)}
              </summary>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  marginTop: 10,
                }}
              >
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3 }}
                >
                  <Trans
                    i18nKey="myToken.manualIntro"
                    components={{ code: <code /> }}
                  />
                </Text>
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3 }}
                >
                  <Trans
                    i18nKey="myToken.manualV1Only"
                    components={{ code: <code />, strong: <strong /> }}
                  />
                </Text>
                {manual.loading ? (
                  <Loading />
                ) : manual.error ? (
                  <ErrorText error={manual.error} />
                ) : manual.config ? (
                  <CodeBlock code={manual.config} />
                ) : null}
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                >
                  <Text
                    size={200}
                    block
                    style={{ color: tokens.colorNeutralForeground3 }}
                  >
                    <Trans i18nKey="myToken.manualStep1" components={{ code: <code /> }} />
                  </Text>
                  <Text
                    size={200}
                    block
                    style={{ color: tokens.colorNeutralForeground3 }}
                  >
                    <Trans
                      i18nKey="myToken.manualStep2"
                      components={{ code: <code />, strong: <strong /> }}
                    />
                  </Text>
                  <Text
                    size={200}
                    block
                    style={{ color: tokens.colorNeutralForeground3 }}
                  >
                    <Trans
                      i18nKey="myToken.manualStep3"
                      components={{ code: <code />, em: <em /> }}
                    />
                  </Text>
                </div>

                <Divider />

                <Text size={200} weight="semibold" block>
                  {t("myToken.pluginTitle" as TK)}
                </Text>
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3 }}
                >
                  <Trans
                    i18nKey="myToken.pluginIntro"
                    components={{ code: <code />, strong: <strong /> }}
                  />
                </Text>
                <Text
                  size={200}
                  block
                  style={{ color: tokens.colorNeutralForeground3 }}
                >
                  <Trans
                    i18nKey="myToken.pluginNote"
                    components={{
                      code: <code />,
                      strong: <strong />,
                      docs: <a href={`${docsUrl(i18n.language, siteConfig.docs_url)}guide/opencode`} target="_blank" rel="noreferrer" />,
                    }}
                  />
                </Text>
              </div>
            </details>
          </div>
        ) : null}
      </div>

      {usage.data ? (
        <div style={{ marginBottom: 20 }}>
          <InfoGrid>
            <InfoCard
              label={t("myToken.tokenCount" as TK)}
              value={fmt(usage.data.token_count ?? (tokensList.data ?? []).length)}
            />
            <InfoCard
              label={t("stats.totalRequests" as TK)}
              value={fmt(usage.data.requests)}
            />
            <InfoCard
              label={t("myToken.totalTokens" as TK)}
              value={fmt(usage.data.tokens)}
            />
          </InfoGrid>
        </div>
      ) : null}

      <div style={{ marginBottom: 20, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Button
          appearance="primary"
          icon={<AddRegular />}
          onClick={() => {
            setName("default");
            setAllowed([]);
            setCreating(true);
          }}
          data-shortcut="apply"
        >
          {t("myToken.createToken" as TK)}
        </Button>
        <ColumnOptions columns={columns} value={layout} onChange={setLayout} />
      </div>

      <FormOverlay
        open={creating}
        onClose={() => setCreating(false)}
        title={t("myToken.createTitle" as TK)}
        dirty={creating && (name !== "default" || allowed.length > 0)}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={create} data-shortcut="save">
              {t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <TokenForm
          name={name}
          allowedModels={allowed}
          onChange={(d) => {
            setName(d.name);
            setAllowed(d.allowedModels);
          }}
        />
      </FormOverlay>

      {tokensList.loading ? (
        <Loading />
      ) : tokensList.error ? (
        <ErrorText error={tokensList.error} />
      ) : !tokensList.data?.length ? (
        <EmptyState icon={<KeyRegular />} title={t("tokens.emptyTitle" as TK)} description={t("tokens.emptyDesc" as TK)} />
      ) : (
        <DataTable ariaLabel={t("myToken.title" as TK)} style={columnTableStyle(shownColumns)}>
          <TableHeader>
            <TableRow>
              {shownColumns.map((column) => (
                <TableHeaderCell
                  key={column.id}
                  {...reorderColumn(column.id)}
                  data-column-id={column.id}
                  title={column.label}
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
                  {column.label}
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(tokensList.data ?? []).map((token) => {
              const cells: Record<string, React.ReactNode> = {
                id: <span style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace }}>{token.id}</span>,
                name: <Tooltip content={token.name} relationship="description"><span>{token.name}</span></Tooltip>,
                fingerprint: <span style={{ fontFamily: tokens.fontFamilyMonospace }}>{token.token_prefix}</span>,
                requests: fmt(token.total_requests),
                tokens: fmt(token.total_tokens),
                status: <Badge
                  color={token.enabled ? "success" : "subtle"}
                  appearance="filled"
                >
                  {token.enabled
                    ? t("common.enabled" as TK)
                    : t("common.disabled" as TK)}
                </Badge>,
                last_used: <span style={{ color: tokens.colorNeutralForeground3 }}>{formatDate(token.last_used_at)}</span>,
                created: <span style={{ color: tokens.colorNeutralForeground3 }}>{formatDate(token.created_at)}</span>,
                actions: <>
                  <div style={{ display: "flex", gap: 2 }}>
                  <Tooltip content={t("common.edit" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<EditRegular />}
                      onClick={() => openEdit(token)}
                      aria-label={t("common.edit" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={token.enabled ? t("common.disable" as TK) : t("common.enable" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={token.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />}
                      onClick={() => toggleEnabled(token)}
                      aria-label={token.enabled ? t("common.disable" as TK) : t("common.enable" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={t("myToken.rotate" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<ArrowSyncRegular />}
                      onClick={() => rotate(token)}
                      aria-label={t("myToken.rotate" as TK)}
                    />
                  </Tooltip>
                  <Tooltip
                    content={token.debug_enabled ? t("tokens.debugDisable" as TK) : t("tokens.debugEnable" as TK)}
                    relationship="label"
                  >
                    <Button
                      size="small"
                      appearance={token.debug_enabled ? "primary" : "subtle"}
                      icon={<BugRegular />}
                      onClick={() => toggleDebug(token)}
                      aria-label={t("tokens.debugEnable" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={t("common.delete" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      onClick={() => remove(token)}
                      aria-label={t("common.delete" as TK)}
                    />
                  </Tooltip>
                  </div>
                </>,
              };
              return (
                <TableRow
                  key={token.id}
                  className={!token.enabled ? rowClasses.disabled : undefined}
                  onContextMenu={(e) => {
                    const rowActions: RowAction[] = [
                      { id: "edit", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openEdit(token) },
                      { id: "toggle", label: token.enabled ? t("common.disable" as TK) : t("common.enable" as TK), icon: token.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />, onRun: () => toggleEnabled(token) },
                      { id: "rotate", label: t("myToken.rotate" as TK), icon: <ArrowSyncRegular />, onRun: () => rotate(token) },
                      { id: "debug", label: token.debug_enabled ? t("tokens.debugDisable" as TK) : t("tokens.debugEnable" as TK), icon: <BugRegular />, onRun: () => toggleDebug(token) },
                      { id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => remove(token) },
                    ];
                    useRowActionsMenu(rowActions).onContextMenu(e);
                  }}
                >
                  {shownColumns.map((column) => (
                    <TableCell
                      key={column.id}
                      data-column-id={column.id}
                      style={{ width: column.width, maxWidth: column.width }}
                    >
                      {cells[column.id]}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </DataTable>
      )}

      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
      <FormOverlay
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={t("tokens.editTitle" as TK)}
        dirty={
          editing !== null &&
          (editName !== editing.name ||
            JSON.stringify(editAllowed) !== JSON.stringify(editing.allowed_models ?? []))
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={saveEdit} data-shortcut="save">
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <TokenForm
          name={editName}
          allowedModels={editAllowed}
          onChange={(d) => {
            setEditName(d.name);
            setEditAllowed(d.allowedModels);
          }}
        />
      </FormOverlay>
    </div>
  );
}
