import {
  Badge,
  Button,
  Checkbox,
  Text,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ShieldRegular, WarningRegular } from "@fluentui/react-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type { Translations } from "../i18n/locales/en";
import {
  CopyableCode,
  ErrorText,
  Loading,
  formatDate,
  useNotify,
} from "../components/ui";

interface ChatGrantsProps {
  conversationId: number;
  running: boolean;
}

interface ConversationOwner {
  id: number;
  user_id: number;
  archived_at?: string | null;
}

interface PendingApproval {
  id: number;
  action: string;
  resource: string;
  reason: string;
  arguments: string;
  expires_at: string;
  high_impact: boolean;
}

interface GrantsResponse {
  available: string[];
  granted: string[];
  pending: PendingApproval[];
}

type Decision = "once" | "grant" | "deny";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const onceOnly = new Set(["self.history", "self.token-disable"]);

function categoryOf(scope: string): string {
  const dot = scope.indexOf(".");
  if (dot > 0) return scope.slice(0, dot);
  if (scope.startsWith("mcp_")) return "mcp";
  return scope;
}

export function ChatGrants(props: ChatGrantsProps) {
  const { user } = useAuth();
  if (!user) return null;
  return <ConversationGrants key={`${user.id}:${props.conversationId}`} {...props} userId={user.id} />;
}

function ConversationGrants({ conversationId, running, userId }: ChatGrantsProps & { userId: number }) {
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const [visible, setVisible] = useState(false);
  const [grants, setGrants] = useState<GrantsResponse | null>(null);
  const [draft, setDraft] = useState<Map<string, boolean>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [decidingId, setDecidingId] = useState<number | null>(null);
  const aliveRef = useRef(true);
  const requestSeq = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .get<ConversationOwner>(`/api/me/chat/conversations/${conversationId}`)
      .then((conv) => {
        if (cancelled) return;
        setVisible(conv.user_id === userId && !conv.archived_at);
      })
      .catch(() => {
        if (!cancelled) setVisible(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, userId]);

  const loadGrants = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const data = await api.get<GrantsResponse>(
        `/api/me/chat/conversations/${conversationId}/grants`,
      );
      if (!aliveRef.current || seq !== requestSeq.current) return;
      setGrants(data);
      setDraft((current) => new Map([...current].filter(([scope, on]) =>
        data.available.includes(scope) && data.granted.includes(scope) !== on,
      )));
      setError(null);
    } catch (caught) {
      if (!aliveRef.current || seq !== requestSeq.current) return;
      if (caught instanceof ApiError && (caught.status === 403 || caught.status === 404)) {
        setVisible(false);
        return;
      }
      setError(messageOf(caught));
    } finally {
      if (aliveRef.current && seq === requestSeq.current) setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    if (!visible || saving || decidingId !== null) return;
    let active = true;
    let fetching = false;
    let timer: number;
    const poll = async () => {
      if (fetching) return;
      window.clearTimeout(timer);
      fetching = true;
      await loadGrants();
      fetching = false;
      if (active) timer = window.setTimeout(poll, running ? 1500 : 4000);
    };
    void poll();
    window.addEventListener("focus", poll);
    return () => {
      active = false;
      requestSeq.current++;
      window.clearTimeout(timer);
      window.removeEventListener("focus", poll);
    };
  }, [visible, running, saving, decidingId, loadGrants]);

  const available = useMemo(() => (grants?.available ?? []).filter((scope) => !onceOnly.has(scope)), [grants]);
  const granted = grants?.granted ?? [];
  const pending = grants?.pending ?? [];
  const selected = available.filter((scope) => draft.get(scope) ?? granted.includes(scope));
  const chosen = new Set(selected);

  const grouped = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const scope of available) {
      const category = categoryOf(scope);
      const list = map.get(category) ?? [];
      list.push(scope);
      map.set(category, list);
    }
    return [...map.entries()];
  }, [available]);

  const dirty = draft.size > 0;
  const busy = saving || decidingId !== null;
  const canSave = dirty && !busy && !error && !running && pending.length === 0;

  function toggleCategory(scopes: string[], on: boolean) {
    const next = new Map(draft);
    for (const scope of scopes) {
      if (on !== granted.includes(scope)) next.set(scope, on);
      else next.delete(scope);
    }
    setDraft(next);
  }

  async function saveScopes() {
    if (!canSave) return;
    setSaving(true);
    try {
      const saved = await api.put<GrantsResponse>(`/api/me/chat/conversations/${conversationId}/grants`, {
        scopes: selected,
      });
      setGrants(saved);
      setDraft(new Map());
      notify(t("chatGrants.scopesSaved" as TK), undefined, "success");
    } catch (caught) {
      notify(t("common.saveFailed" as TK), messageOf(caught), "error");
    } finally {
      setSaving(false);
    }
  }

  async function decide(approval: PendingApproval, decision: Decision) {
    if (busy || (decision === "grant" && approval.high_impact)) return;
    setDecidingId(approval.id);
    try {
      await api.post(`/api/me/chat/approvals/${approval.id}/decision`, {
        decision,
      });
      setGrants((current) => current && ({
        ...current,
        pending: current.pending.filter((item) => item.id !== approval.id),
        granted: decision === "grant" ? [...current.granted, approval.action] : current.granted,
      }));
      notify(t("chatGrants.decided" as TK), undefined, "success");
    } catch (caught) {
      notify(t("chatGrants.decisionFailed" as TK), messageOf(caught), "error");
    } finally {
      setDecidingId(null);
    }
  }

  if (!visible) return null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        padding: 12,
        border: `1px solid ${tokens.colorNeutralStroke2}`,
        borderRadius: tokens.borderRadiusMedium,
        background: tokens.colorNeutralBackground1,
        minWidth: 0,
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
        <ShieldRegular style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ minWidth: 0 }}>
          <Text weight="semibold" block>
            {t("chatGrants.title" as TK)}
          </Text>
          <Text size={200} block style={{ color: tokens.colorNeutralForeground3 }}>
            {t("chatGrants.subtitle" as TK)}
          </Text>
        </div>
      </div>

      {pending.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text weight="semibold">
              {t("chatGrants.pendingTitle" as TK)}
            </Text>
            <Badge appearance="filled" color="warning">
              {pending.length}
            </Badge>
          </div>
          {pending.map((approval) => {
            const thisBusy = decidingId === approval.id;
            return (
              <div
                key={approval.id}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: 10,
                  border: `1px solid ${approval.high_impact ? tokens.colorStatusWarningBorder1 : tokens.colorNeutralStroke2}`,
                  borderRadius: tokens.borderRadiusMedium,
                  background: approval.high_impact
                    ? tokens.colorStatusWarningBackground1
                    : tokens.colorNeutralBackground2,
                  minWidth: 0,
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <Text font="monospace" weight="semibold">
                    {approval.action}
                  </Text>
                  {approval.resource && approval.resource !== approval.action ? (
                    <Badge appearance="outline">
                      {approval.resource}
                    </Badge>
                  ) : null}
                  {approval.high_impact ? (
                    <Badge
                      appearance="tint"
                      color="warning"
                      icon={<WarningRegular />}
                    >
                      {t("chatGrants.highImpact" as TK)}
                    </Badge>
                  ) : null}
                </div>
                {approval.reason ? (
                  <Text size={200} style={{ whiteSpace: "pre-wrap" }}>
                    {approval.reason}
                  </Text>
                ) : null}
                <div>
                  <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("chatGrants.arguments" as TK)}
                  </Text>
                  <CopyableCode
                    text={approval.arguments}
                    language="JSON"
                    maxHeight={180}
                  />
                </div>
                <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("chatGrants.expires" as TK).replace(
                    "{time}",
                    formatDate(approval.expires_at),
                  )}
                </Text>
                {approval.high_impact ? (
                  <Text size={100} style={{ color: tokens.colorStatusWarningForeground1 }}>
                    {t("chatGrants.highImpactOnceOnly" as TK)}
                  </Text>
                ) : null}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    appearance="primary"
                    disabled={busy || !!error}
                    onClick={() => void decide(approval, "once")}
                  >
                    {t("chatGrants.approveOnce" as TK)}
                  </Button>
                  <Tooltip
                    content={
                      approval.high_impact
                        ? t("chatGrants.highImpactOnceOnly" as TK)
                        : t("chatGrants.grantHint" as TK)
                    }
                    relationship="description"
                  >
                    <Button
                      appearance="secondary"
                      disabled={busy || !!error || approval.high_impact}
                      onClick={() => void decide(approval, "grant")}
                    >
                      {t("chatGrants.grant" as TK)}
                    </Button>
                  </Tooltip>
                  <Button
                    appearance="secondary"
                    disabled={busy}
                    onClick={() => void decide(approval, "deny")}
                  >
                    {t("chatGrants.deny" as TK)}
                  </Button>
                  {thisBusy ? (
                    <Text size={100} style={{ alignSelf: "center", color: tokens.colorNeutralForeground3 }}>
                      {t("chatGrants.deciding" as TK)}
                    </Text>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : grants && !error ? (
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
          {t("chatGrants.pendingEmpty" as TK)}
        </Text>
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
        <Text weight="semibold" block>
          {t("chatGrants.scopesTitle" as TK)}
        </Text>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
          {t("chatGrants.scopesHint" as TK)}
        </Text>
        {loading && !grants ? (
          <Loading />
        ) : error ? (
          <ErrorText error={error} />
        ) : available.length === 0 ? (
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {t("chatGrants.noScopes" as TK)}
          </Text>
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              maxHeight: 300,
              overflowY: "auto",
              paddingRight: 4,
            }}
          >
            {grouped.map(([category, scopes]) => {
              const all = scopes.every((scope) => chosen.has(scope));
              return (
                <div key={category}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      marginBottom: 4,
                    }}
                  >
                    <Checkbox
                       checked={all ? true : scopes.some((scope) => chosen.has(scope)) ? "mixed" : false}
                       disabled={busy}
                      onChange={(_, data) => toggleCategory(scopes, data.checked === true)}
                      label={category}
                    />
                    <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                      {t("chatGrants.categoryCount" as TK).replace(
                        "{count}",
                        String(scopes.length),
                      )}
                    </Text>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 10,
                      paddingLeft: 26,
                    }}
                  >
                    {scopes.map((scope) => (
                      <Checkbox
                        key={scope}
                        checked={chosen.has(scope)}
                        disabled={busy}
                        onChange={(_, data) => toggleCategory([scope], data.checked === true)}
                        label={scope}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Button
            appearance="primary"
            disabled={!canSave}
            onClick={() => void saveScopes()}
          >
            {t("chatGrants.saveScopes" as TK)}
          </Button>
            <Button
              style={{ display: dirty ? "inline-flex" : "none" }}
              appearance="secondary"
              disabled={busy}
              onClick={() => setDraft(new Map())}
            >
              {t("common.cancel" as TK)}
            </Button>
        </div>
      </div>
    </div>
  );
}
