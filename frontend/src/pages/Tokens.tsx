import {
  Badge,
  Button,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogTitle,
  Dropdown,
  Input,
  Option,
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
  BugRegular,
  CheckmarkCircleRegular,
  DeleteRegular,
  EditRegular,
  EyeRegular,
  KeyRegular,
  ProhibitedRegular,
} from "@fluentui/react-icons";
import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormatNumber } from "../lib/formatNumber";
import type { Translations } from "../i18n/locales/en";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type { VoidToken, VoidTokenWithSecret } from "../api/types";
import {
  DataTable,
  ErrorText,
  Loading,
  PageHeader,
  FormOverlay,
  PreferenceDialog,
  PreferenceSurface as DialogSurface,
  UserHandle,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
  useRowClasses,
  CopyButton,
  useRowActionsMenu,
  type RowAction,
} from "../components/ui";
import { queryEnum, useQuerySearch, useQueryState } from "../lib/queryState";
import { EmptyState } from "../components/ui";
import { TokenForm, liftsRestriction } from "../components/TokenForm";
import { KeyRevealDialog } from "../components/KeyRevealDialog";

export function Tokens() {
  const rowClasses = useRowClasses();
  const { t: tr } = useTranslation();
  const fmt = useFormatNumber();
  type TK = keyof Translations;
  const notify = useNotify();
  const confirm = useConfirm();
  const { isOwner } = useAuth();
  const list = useAsync<VoidToken[]>(() => api.get("/api/admin/tokens"));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("default");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [userId, setUserId] = useState("");
  const [secret, setSecret] = useState<VoidTokenWithSecret | null>(null);
  const [editing, setEditing] = useState<VoidToken | null>(null);
  const [editName, setEditName] = useState("");
  const [editAllowed, setEditAllowed] = useState<string[]>([]);
  const [revealOpen, setRevealOpen] = useState(false);
  // Search and status filter are kept in the URL, so the view can be shared.
  const searchState = useQuerySearch("q");
  const tokenSearch = searchState.search;
  const [tokenFilterStatus, setTokenFilterStatus] = useQueryState(
    "status",
    "",
    queryEnum(["enabled", "disabled"] as const, ""),
  );

  const filteredTokens = useMemo(() => {
    if (!list.data) return [];
    let result = list.data;
    const s = tokenSearch.trim().toLowerCase();
    if (s) {
      result = result.filter(
        (t) =>
          t.name.toLowerCase().includes(s) ||
          (t.token_prefix ?? "").toLowerCase().includes(s) ||
          (t.username ?? "").toLowerCase().includes(s) ||
          String(t.id).includes(s),
      );
    }
    if (tokenFilterStatus === "enabled") {
      result = result.filter((t) => t.enabled);
    } else if (tokenFilterStatus === "disabled") {
      result = result.filter((t) => !t.enabled);
    }
    return result;
  }, [list.data, tokenSearch, tokenFilterStatus]);

  async function create() {
    try {
      const created = await api.post<VoidTokenWithSecret>("/api/admin/tokens", {
        name: name.trim() || "default",
        allowed_models: allowed,
        user_id: userId ? Number(userId) : undefined,
      });
      setSecret(created);
      setCreating(false);
      setName("default");
      setAllowed([]);
      setUserId("");
      list.reload();
    } catch (e) {
      notify(
        tr("tokens.mintFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggle(t: VoidToken) {
    try {
      await api.patch(`/api/admin/tokens/${t.id}`, { enabled: !t.enabled });
      list.reload();
    } catch (e) {
      notify(
        tr("tokens.toggleFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggleDebug(t: VoidToken) {
    try {
      await api.patch(`/api/admin/tokens/${t.id}`, { debug_enabled: !t.debug_enabled });
      list.reload();
    } catch (e) {
      notify(
        tr("tokens.toggleFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function remove(t: VoidToken) {
    const ok = await confirm({
      title: tr("tokens.deleteTitle" as TK),
      message: tr("tokens.deleteMsg" as TK).replace("{name}", t.name),
      confirmLabel: tr("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/admin/tokens/${t.id}`);
      list.reload();
    } catch (e) {
      notify(
        tr("tokens.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openEdit(t: VoidToken) {
    setEditing(t);
    setEditName(t.name);
    setEditAllowed(t.allowed_models ?? []);
  }

  async function saveEdit() {
    if (!editing) return;
    if (liftsRestriction(editing.allowed_models ?? [], editAllowed)) {
      const ok = await confirm({
        title: tr("tokens.liftConfirmTitle" as TK),
        message: tr("tokens.liftConfirmMsg" as TK),
        confirmLabel: tr("common.save" as TK),
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await api.patch(`/api/admin/tokens/${editing.id}`, {
        name: editName.trim() || "default",
        allowed_models: editAllowed,
      });
      setEditing(null);
      list.reload();
    } catch (e) {
      notify(
        tr("tokens.renameFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  return (
    <div>
      <PageHeader
        title={tr("tokens.title" as TK)}
        subtitle={tr("tokens.subtitle" as TK)}
        onRefresh={list.reload}
        action={
          <div style={{ display: "flex", gap: 8 }}>
            {isOwner ? (
              <Tooltip content={tr("reveal.title" as TK)} relationship="label">
                <Button
                  appearance="subtle"
                  icon={<EyeRegular />}
                  onClick={() => setRevealOpen(true)}
                  aria-label={tr("reveal.title" as TK)}
                />
              </Tooltip>
            ) : null}
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={() => setCreating(true)}
            >
              {tr("tokens.mint" as TK)}
            </Button>
          </div>
        }
      />
      <KeyRevealDialog open={revealOpen} defaultScope="token" onClose={() => setRevealOpen(false)} />

      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <ErrorText error={list.error} />
      ) : (list.data ?? []).length === 0 ? (
        <EmptyState
          icon={<KeyRegular />}
          title={tr("tokens.emptyTitle" as TK)}
          description={tr("tokens.emptyDesc" as TK)}
        />
      ) : (
        <>
          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <Input
              placeholder={tr("tokens.tokenFilterSearch" as TK)}
              style={{ flex: "1 1 240px", minWidth: 200 }}
              {...searchState.inputProps}
            />
            <Dropdown
              style={{ minWidth: 150 }}
              placeholder={tr("tokens.tokenFilterAllStatus" as TK)}
              value={
                tokenFilterStatus === "enabled"
                  ? tr("tokens.tokenFilterEnabled" as TK)
                  : tokenFilterStatus === "disabled"
                    ? tr("tokens.tokenFilterDisabled" as TK)
                    : tr("tokens.tokenFilterAllStatus" as TK)
              }
              selectedOptions={tokenFilterStatus ? [tokenFilterStatus] : []}
              onOptionSelect={(_, d) =>
                setTokenFilterStatus(d.optionValue ?? "")
              }
            >
              <Option value="enabled" text={tr("tokens.tokenFilterEnabled" as TK)}>
                {tr("tokens.tokenFilterEnabled" as TK)}
              </Option>
              <Option value="disabled" text={tr("tokens.tokenFilterDisabled" as TK)}>
                {tr("tokens.tokenFilterDisabled" as TK)}
              </Option>
            </Dropdown>
          </div>
        {filteredTokens.length === 0 ? (
          <EmptyState icon={<KeyRegular />} title={tr("common.emptyResults" as TK)} description={tr("common.emptyResultsDesc" as TK)} />
        ) : <DataTable ariaLabel={tr("tokens.title" as TK)} minWidth={1040}>
          <TableHeader>
            <TableRow>
              <TableHeaderCell>{tr("tokens.id" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.name" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.fingerprint" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.user" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.requests" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.tokens" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.status" as TK)}</TableHeaderCell>
              <TableHeaderCell style={{ width: 170 }}>{tr("tokens.lastUsed" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.created" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.actions" as TK)}</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredTokens.map((t) => (
              <TableRow
                key={t.id}
                className={!t.enabled ? rowClasses.disabled : undefined}
                onContextMenu={(e) => {
                  const rowActions: RowAction[] = [
                    { id: "edit", label: tr("common.edit" as TK), icon: <EditRegular />, onRun: () => openEdit(t) },
                    { id: "toggle", label: t.enabled ? tr("common.disable" as TK) : tr("common.enable" as TK), icon: t.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />, onRun: () => void toggle(t) },
                    { id: "debug", label: t.debug_enabled ? tr("tokens.debugDisable" as TK) : tr("tokens.debugEnable" as TK), icon: <BugRegular />, onRun: () => void toggleDebug(t) },
                    { id: "delete", label: tr("common.delete" as TK), icon: <DeleteRegular />, onRun: () => void remove(t) },
                  ];
                  useRowActionsMenu(rowActions).onContextMenu(e);
                }}
              >
                <TableCell
                  style={{
                    color: tokens.colorNeutralForeground3,
                    fontFamily: tokens.fontFamilyMonospace,
                  }}
                >
                  {t.id}
                </TableCell>
                <TableCell>{t.name}</TableCell>
                <TableCell style={{ fontFamily: tokens.fontFamilyMonospace }}>
                  {t.token_prefix}
                </TableCell>
                <TableCell>
                  <UserHandle
                    handle={t.username ?? `#${t.user_id}`}
                    nickname={t.user_nickname}
                  />
                </TableCell>
                <TableCell>{fmt(t.total_requests)}</TableCell>
                <TableCell>{fmt(t.total_tokens)}</TableCell>
                <TableCell>
                  <Badge
                    color={t.enabled ? "success" : "subtle"}
                    appearance="filled"
                  >
                    {t.enabled
                      ? tr("common.enabled" as TK)
                      : tr("common.disabled" as TK)}
                  </Badge>
                </TableCell>
                <TableCell style={{ color: tokens.colorNeutralForeground3 }}>
                  {formatDate(t.last_used_at)}
                </TableCell>
                <TableCell style={{ color: tokens.colorNeutralForeground3 }}>
                  {formatDate(t.created_at)}
                </TableCell>
                <TableCell>
                  <div style={{ display: "flex", gap: 2 }}>
                  <Tooltip content={tr("common.edit" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<EditRegular />}
                      onClick={() => openEdit(t)}
                      aria-label={tr("common.edit" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={t.enabled ? tr("common.disable" as TK) : tr("common.enable" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={t.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />}
                      onClick={() => toggle(t)}
                      aria-label={t.enabled ? tr("common.disable" as TK) : tr("common.enable" as TK)}
                    />
                  </Tooltip>
                  <Tooltip
                    content={t.debug_enabled ? tr("tokens.debugDisable" as TK) : tr("tokens.debugEnable" as TK)}
                    relationship="label"
                  >
                    <Button
                      size="small"
                      appearance={t.debug_enabled ? "primary" : "subtle"}
                      icon={<BugRegular />}
                      onClick={() => toggleDebug(t)}
                    />
                  </Tooltip>
                  <Tooltip content={tr("common.delete" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      onClick={() => remove(t)}
                      aria-label={tr("common.delete" as TK)}
                    />
                  </Tooltip>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </DataTable>}
        </>
      )}

      <FormOverlay
        open={creating}
        onClose={() => setCreating(false)}
        title={tr("tokens.mintTitle" as TK)}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {tr("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={create} data-shortcut="apply">
              {tr("common.create" as TK)}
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
          userIdField
          userId={userId}
          onUserIdChange={setUserId}
        />
      </FormOverlay>

      <FormOverlay
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={tr("tokens.editTitle" as TK)}
        dirty={
          editing !== null &&
          (editName !== editing.name ||
            JSON.stringify(editAllowed) !== JSON.stringify(editing.allowed_models ?? []))
        }
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {tr("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={saveEdit} data-shortcut="save">
              {tr("common.save" as TK)}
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

      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </div>
  );
}

export function SecretDialog({
  secret,
  onClose,
}: {
  secret: VoidTokenWithSecret | null;
  onClose: () => void;
}) {
  const { t: tr } = useTranslation();
  type TK = keyof Translations;
  return (
    <PreferenceDialog
      open={secret !== null}
      onOpenChange={(_: unknown, d: { open: boolean }) => !d.open && onClose()}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{tr("tokens.secretTitle" as TK)}</DialogTitle>
          <DialogContent>
            <Text
              block
              style={{ color: tokens.colorNeutralForeground3, marginBottom: 8 }}
            >
              {tr("tokens.secretWarning" as TK)}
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
              }}
            >
              <Text font="monospace" style={{ flex: 1 }}>
                {secret?.token}
              </Text>
              <CopyButton text={secret?.token ?? ""} disabled={!secret} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tr("tokens.secretDone" as TK)}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </PreferenceDialog>
  );
}
