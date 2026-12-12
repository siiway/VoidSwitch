import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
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
  CopyRegular,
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
  UserHandle,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";
import { queryEnum, useQueryState } from "../lib/queryState";
import { EmptyState } from "../components/ui";
import { ModelSelectField } from "../components/ModelSelectField";
import { KeyRevealDialog } from "../components/KeyRevealDialog";

export function Tokens() {
  const { t: tr } = useTranslation();
  const fmt = useFormatNumber();
  type TK = keyof Translations;
  const notify = useNotify();
  const confirm = useConfirm();
  const { isOwner } = useAuth();
  const list = useAsync<VoidToken[]>(() => api.get("/api/admin/tokens"));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("default");
  const [allowed, setAllowed] = useState("");
  const [userId, setUserId] = useState("");
  const [secret, setSecret] = useState<VoidTokenWithSecret | null>(null);
  const [editing, setEditing] = useState<VoidToken | null>(null);
  const [editName, setEditName] = useState("");
  const [editAllowed, setEditAllowed] = useState("");
  const [revealOpen, setRevealOpen] = useState(false);
  // Search and status filter are kept in the URL, so the view can be shared.
  const [tokenSearch, setTokenSearch] = useQueryState("q", "");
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
    const allowed_models = allowed
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const created = await api.post<VoidTokenWithSecret>("/api/admin/tokens", {
        name,
        allowed_models,
        user_id: userId ? Number(userId) : undefined,
      });
      setSecret(created);
      setCreating(false);
      setName("default");
      setAllowed("");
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
    setEditAllowed((t.allowed_models ?? []).join("\n"));
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await api.patch(`/api/admin/tokens/${editing.id}`, {
        name: editName.trim() || "default",
        allowed_models: editAllowed
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean),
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
          action={
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={() => setCreating(true)}
            >
              {tr("tokens.mint" as TK)}
            </Button>
          }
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
              value={tokenSearch}
              onChange={(_, d) => setTokenSearch(d.value)}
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
        <DataTable ariaLabel={tr("tokens.title" as TK)}>
          <TableHeader>
            <TableRow>
              <TableHeaderCell>{tr("tokens.id" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.name" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.fingerprint" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.user" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.requests" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.tokens" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.status" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.created" as TK)}</TableHeaderCell>
              <TableHeaderCell>{tr("tokens.actions" as TK)}</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredTokens.map((t) => (
              <TableRow key={t.id}>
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
                  {formatDate(t.created_at)}
                </TableCell>
                <TableCell>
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
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </DataTable>
        </>
      )}

      <Dialog open={creating} onOpenChange={(_, d) => setCreating(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{tr("tokens.mintTitle" as TK)}</DialogTitle>
            <DialogContent
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
            >
              <Field label={tr("tokens.mintName" as TK)}>
                <Input
                  placeholder={tr("tokens.mintNamePlaceholder" as TK)}
                  value={name}
                  onChange={(_, d) => setName(d.value)}
                />
              </Field>
              <Field label={tr("tokens.userIdHint" as TK)}>
                <Input value={userId} onChange={(_, d) => setUserId(d.value)} />
              </Field>
              <ModelSelectField
                label={tr("tokens.allowedModelsHint" as TK)}
                hint={tr("tokens.allowedModelsNote" as TK)}
                value={allowed}
                onChange={setAllowed}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setCreating(false)}>
                {tr("common.cancel" as TK)}
              </Button>
              <Button appearance="primary" onClick={create} data-shortcut="apply">
                {tr("common.create" as TK)}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(_, d) => !d.open && setEditing(null)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{tr("tokens.renameTitle" as TK)}</DialogTitle>
            <DialogContent>
              <Field label={tr("tokens.name" as TK)}>
                <Input value={editName} onChange={(_, d) => setEditName(d.value)} />
              </Field>
              <ModelSelectField
                label={tr("tokens.allowedModelsHint" as TK)}
                hint={tr("tokens.allowedModelsNote" as TK)}
                value={editAllowed}
                onChange={setEditAllowed}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setEditing(null)}>
                {tr("common.cancel" as TK)}
              </Button>
              <Button appearance="primary" onClick={saveEdit} data-shortcut="save">
                {tr("common.save" as TK)}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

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
  const notify = useNotify();
  return (
    <Dialog
      open={secret !== null}
      onOpenChange={(_, d) => !d.open && onClose()}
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
              <Button
                icon={<CopyRegular />}
                onClick={() => {
                  if (secret) {
                    void navigator.clipboard.writeText(secret.token);
                    notify(tr("tokens.copied" as TK), undefined, "success");
                  }
                }}
              />
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tr("tokens.secretDone" as TK)}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
