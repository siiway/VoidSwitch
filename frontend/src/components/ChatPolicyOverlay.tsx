import {
  Button,
  Checkbox,
  MessageBar,
  MessageBarBody,
  SpinButton,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import type { ChatPolicyResponse } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { formatBytes, useFormatNumber } from "../lib/formatNumber";
import { useOverlayMode } from "../lib/prefs";
import {
  CHAT_MAX_BYTES,
  CHAT_MAX_CONVERSATIONS,
  clampChatLimit,
} from "../lib/chatPolicy";
import {
  Field,
ErrorText, FormOverlay, Loading, useNotify,
} from "./ui";

const MIB = 1024 * 1024;

interface Draft {
  overrideConversations: boolean;
  maxConversations: number;
  overrideBytes: boolean;
  maxBytes: number;
  overrideCleanup: boolean;
  autoCleanup: boolean;
}

function draftFrom(response: ChatPolicyResponse): Draft {
  const usage = response.usage;
  return {
    overrideConversations: response.max_conversations != null,
    maxConversations:
      response.max_conversations ?? usage.max_conversations ?? 1000,
    overrideBytes: response.max_bytes != null,
    maxBytes: response.max_bytes ?? usage.max_bytes ?? 100 * MIB,
    overrideCleanup: response.auto_cleanup != null,
    autoCleanup: response.auto_cleanup ?? usage.auto_cleanup ?? false,
  };
}

export function ChatPolicyOverlay({
  open,
  kind,
  id,
  title,
  readOnly = false,
  onClose,
  onSaved,
}: {
  open: boolean;
  kind: "users" | "groups";
  id: number;
  title: string;
  readOnly?: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { t, i18n } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const overlayMode = useOverlayMode();
  const fmt = useFormatNumber();
  const lang = i18n.language || "en";

  const [response, setResponse] = useState<ChatPolicyResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestRef = useRef(0);
  const targetRef = useRef("");

  const target = `${kind}/${id}`;
  const path = `/api/me/chat/policies/${target}`;
  const session = open && id >= 1 ? target : "";

  useEffect(() => {
    targetRef.current = session;
    if (!session) return;
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    setResponse(null);
    setDraft(null);
    setSaving(false);
    api
      .get<ChatPolicyResponse>(path)
      .then((data) => {
        if (requestRef.current !== request || targetRef.current !== session) return;
        const next = draftFrom(data);
        setResponse(data);
        setDraft(next);
        setBase(JSON.stringify(next));
      })
      .catch((e) => {
        if (requestRef.current !== request || targetRef.current !== session) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (requestRef.current === request && targetRef.current === session) setLoading(false);
      });
  }, [session, path]);

  useEffect(() => {
    if (open) return;
    requestRef.current++;
    targetRef.current = "";
    setResponse(null);
    setDraft(null);
    setError(null);
    setLoading(false);
    setSaving(false);
  }, [open]);

  const usage = response?.usage;
  const sources = usage?.sources ?? {};
  const sourceLabel = (key: string) => {
    const value = sources[key] ?? "site";
    if (value === "user") return t("chatPolicy.sourceUser" as TK);
    if (value === "group") return t("chatPolicy.sourceGroup" as TK);
    return t("chatPolicy.sourceSite" as TK);
  };
  const dirty = draft !== null && JSON.stringify(draft) !== base;

  const effectiveCleanup =
    draft?.overrideCleanup
      ? draft.autoCleanup
      : response?.inherited?.auto_cleanup ?? usage?.auto_cleanup ?? false;
  const cleanupCandidates = usage?.cleanup_candidates ?? 0;
  const overLimit = usage?.over_limit ?? [];
  const isUser = kind === "users";

  const byteHint = useMemo(() => {
    if (!draft) return undefined;
    const bytes = draft.maxBytes;
    const human = formatBytes(bytes, lang);
    return t("chatPolicy.bytesHint" as TK)
      .replace("{bytes}", fmt(bytes))
      .replace("{human}", human);
  }, [draft, fmt, lang, t]);

  function patch(next: Partial<Draft>) {
    setDraft((current) => (current ? { ...current, ...next } : current));
  }

  async function save() {
    if (!draft || readOnly) return;
    const targetAtSave = target;
    const payload = {
      max_conversations: draft.overrideConversations
        ? clampChatLimit("chat_max_conversations", draft.maxConversations)
        : null,
      max_bytes: draft.overrideBytes
        ? clampChatLimit("chat_max_bytes", draft.maxBytes)
        : null,
      auto_cleanup: draft.overrideCleanup ? draft.autoCleanup : null,
    };
    setSaving(true);
    try {
      const saved = await api.put<ChatPolicyResponse>(path, payload);
      if (targetRef.current !== targetAtSave) return;
      const next = draftFrom(saved);
      setResponse(saved);
      setDraft(next);
      setBase(JSON.stringify(next));
      notify(t("chatPolicy.saved" as TK), title, "success");
      onSaved?.();
    } catch (e) {
      if (targetRef.current !== targetAtSave) return;
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      if (targetRef.current === targetAtSave) setSaving(false);
    }
  }

  const inherited = response?.inherited;
  const inheritedConversations =
    inherited?.max_conversations ?? usage?.max_conversations ?? 1000;
  const inheritedBytes = inherited?.max_bytes ?? usage?.max_bytes ?? 100 * MIB;
  const inheritedCleanup = inherited?.auto_cleanup ?? usage?.auto_cleanup ?? false;

  return (
    <FormOverlay
      open={open}
      onClose={onClose}
      title={title}
      mode={overlayMode}
      dirty={dirty}
      width={720}
      actions={(cancel) => (
        <>
          <Button appearance="secondary" onClick={cancel}>
            {t("common.cancel" as TK)}
          </Button>
          <Button
            appearance="primary"
            disabled={saving || !dirty || readOnly}
            onClick={() => void save()}
            data-shortcut="save"
          >
            {t("common.save" as TK)}
          </Button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorText error={error} />
        ) : draft && response && usage ? (
          <>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {isUser
                ? t("chatPolicy.userIntro" as TK)
                : t("chatPolicy.groupUsageNote" as TK)}
            </Text>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 10,
              }}
            >
              <div>
                <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("chatPolicy.maxConversations" as TK)}
                </Text>
                <Text weight="semibold" block>
                  {fmt(usage.max_conversations)}
                </Text>
                <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                  {sourceLabel("max_conversations")}
                </Text>
              </div>
              <div>
                <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("chatPolicy.maxBytes" as TK)}
                </Text>
                <Text weight="semibold" block>
                  {formatBytes(usage.max_bytes, lang)}
                </Text>
                <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                  {sourceLabel("max_bytes")}
                </Text>
              </div>
              <div>
                <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("chatPolicy.autoCleanup" as TK)}
                </Text>
                <Text weight="semibold" block>
                  {usage.auto_cleanup
                    ? t("chatPolicy.enabled" as TK)
                    : t("chatPolicy.disabled" as TK)}
                </Text>
                <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                  {sourceLabel("auto_cleanup")}
                </Text>
              </div>
            </div>

            {isUser ? (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  gap: 10,
                }}
              >
                <div>
                  <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("chatPolicy.conversations" as TK)}
                  </Text>
                  <Text weight="semibold" block>
                    {fmt(usage.conversations ?? 0)} / {fmt(usage.max_conversations)}
                  </Text>
                </div>
                <div>
                  <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("chatPolicy.used" as TK)}
                  </Text>
                  <Text weight="semibold" block>
                    {formatBytes(usage.used_bytes ?? 0, lang)} /{" "}
                    {formatBytes(usage.max_bytes, lang)}
                  </Text>
                  {(usage.reserved_bytes ?? 0) > 0 ? (
                    <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                      {t("chatPolicy.reservedValue" as TK).replace(
                        "{value}",
                        formatBytes(usage.reserved_bytes ?? 0, lang),
                      )}
                    </Text>
                  ) : null}
                </div>
                <div>
                  <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                    {t("chatPolicy.available" as TK)}
                  </Text>
                  <Text weight="semibold" block>
                    {formatBytes(usage.available_bytes ?? 0, lang)}
                  </Text>
                  {overLimit.length > 0 ? (
                    <Text
                      size={100}
                      style={{ color: tokens.colorPaletteRedForeground1 }}
                    >
                      {t("chatPolicy.overLimit" as TK)}
                    </Text>
                  ) : null}
                </div>
                {usage.auto_cleanup ? (
                  <div>
                    <Text size={100} block style={{ color: tokens.colorNeutralForeground3 }}>
                      {t("chatPolicy.cleanupCandidates" as TK)}
                    </Text>
                    <Text weight="semibold" block>
                      {fmt(cleanupCandidates)}
                    </Text>
                  </div>
                ) : null}
              </div>
            ) : null}

            {readOnly ? (
              <MessageBar intent="info">
                <MessageBarBody>{t("chatPolicy.readOnlyOwner" as TK)}</MessageBarBody>
              </MessageBar>
            ) : null}
            <MessageBar intent={effectiveCleanup ? "warning" : "info"}>
              <MessageBarBody>{t("chatPolicy.archivedWarning" as TK)}</MessageBarBody>
            </MessageBar>

            <Field
              label={t("chatPolicy.maxConversations" as TK)}
              hint={
                draft.overrideConversations
                  ? undefined
                  : t("chatPolicy.inheritedValue" as TK).replace(
                      "{value}",
                      fmt(inheritedConversations),
                    )
              }
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Checkbox
                  checked={draft.overrideConversations}
                  disabled={readOnly}
                  onChange={(_, d) => patch({ overrideConversations: d.checked === true })}
                  label={t("chatPolicy.override" as TK)}
                />
                <SpinButton
                  aria-label={t("chatPolicy.maxConversations" as TK)}
                  value={draft.maxConversations}
                  min={1}
                  max={CHAT_MAX_CONVERSATIONS}
                  step={100}
                  disabled={readOnly || !draft.overrideConversations}
                  onChange={(_, d) => {
                    const next =
                      d.value ??
                      (d.displayValue ? Number(d.displayValue) : draft.maxConversations);
                    if (Number.isFinite(next)) {
                      patch({
                        maxConversations: clampChatLimit(
                          "chat_max_conversations",
                          next,
                        ),
                      });
                    }
                  }}
                />
              </div>
            </Field>

            <Field
              label={t("chatPolicy.maxBytes" as TK)}
              hint={
                draft.overrideBytes
                  ? byteHint
                  : t("chatPolicy.inheritedValue" as TK).replace(
                      "{value}",
                      formatBytes(inheritedBytes, lang),
                    )
              }
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Checkbox
                  checked={draft.overrideBytes}
                  disabled={readOnly}
                  onChange={(_, d) => patch({ overrideBytes: d.checked === true })}
                  label={t("chatPolicy.override" as TK)}
                />
                <SpinButton
                  aria-label={t("chatPolicy.maxBytes" as TK)}
                  value={draft.maxBytes}
                  min={1}
                  max={CHAT_MAX_BYTES}
                  step={MIB}
                  disabled={readOnly || !draft.overrideBytes}
                  onChange={(_, d) => {
                    const next =
                      d.value ??
                      (d.displayValue ? Number(d.displayValue) : draft.maxBytes);
                    if (Number.isFinite(next)) {
                      patch({
                        maxBytes: clampChatLimit("chat_max_bytes", next),
                      });
                    }
                  }}
                />
              </div>
            </Field>

            <Field
              label={t("chatPolicy.autoCleanup" as TK)}
              hint={
                draft.overrideCleanup
                  ? t("chatPolicy.autoCleanupHint" as TK)
                  : t("chatPolicy.inheritedValue" as TK).replace(
                      "{value}",
                      inheritedCleanup
                        ? t("chatPolicy.enabled" as TK)
                        : t("chatPolicy.disabled" as TK),
                    )
              }
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Checkbox
                  checked={draft.overrideCleanup}
                  disabled={readOnly}
                  onChange={(_, d) => patch({ overrideCleanup: d.checked === true })}
                  label={t("chatPolicy.override" as TK)}
                />
                <Switch
                  checked={draft.autoCleanup}
                  disabled={readOnly || !draft.overrideCleanup}
                  onChange={(_, d) => patch({ autoCleanup: d.checked })}
                  label={
                    draft.autoCleanup
                      ? t("chatPolicy.enabled" as TK)
                      : t("chatPolicy.disabled" as TK)
                  }
                />
              </div>
            </Field>

          </>
        ) : null}
      </div>
    </FormOverlay>
  );
}
