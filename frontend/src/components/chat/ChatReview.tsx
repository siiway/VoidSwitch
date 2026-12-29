import { Badge, MessageBar, MessageBarBody, Text, makeStyles, tokens } from "@fluentui/react-components";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import type { ChatConversation, ChatConversationMessage } from "../../api/types";
import type { Translations } from "../../i18n/locales/en";
import { queryFlag, queryNumber, useQueryState } from "../../lib/queryState";
import { formatBytes } from "../../lib/formatNumber";
import { ErrorText, Loading, Pager, formatDate, useAsync, useNotify } from "../ui";
import { ChatMessages, copyChatText, type ChatMessageItem } from "./ChatMessages";
import { ConversationSidebar } from "./ConversationSidebar";

const useStyles = makeStyles({
  page: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  body: {
    display: "flex",
    flex: 1,
    minHeight: 0,
    gap: "12px",
    "@media (max-width: 900px)": { flexDirection: "column" },
  },
  thread: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
    paddingBottom: "8px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  welcome: {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    rowGap: "12px",
    padding: "24px",
    color: tokens.colorNeutralForeground3,
  },
});

export function ChatReview({ userId }: { userId: number }) {
  const { isOwner, user } = useAuth();
  const { t } = useTranslation();
  const [selectedId] = useQueryState<number | null>("conversation", null, queryNumber);
  const [pinnedId] = useQueryState<number | null>("message", null, queryNumber);
  const [sourceLogId] = useQueryState<number | null>("request_log_id", null, queryNumber);
  const [offset, setOffset] = useState(0);
  const [archived, setArchived] = useQueryState("archived", false, queryFlag);
  useEffect(() => {
    setOffset(0);
  }, [archived, userId]);
  if (!isOwner && user?.id !== userId) return <ErrorText error={t("chat.reviewOwnerOnly")} />;
  return (
    <ReviewContent
      key={`${userId}:${selectedId}:${pinnedId}:${sourceLogId}`}
      userId={userId}
      offset={offset}
      setOffset={setOffset}
      archived={archived}
      setArchived={setArchived}
    />
  );
}

function ReviewContent({ userId, offset, setOffset, archived, setArchived }: {
  userId: number;
  offset: number;
  setOffset: (value: number) => void;
  archived: boolean;
  setArchived: (value: boolean) => void;
}) {
  const styles = useStyles();
  const notify = useNotify();
  const { t, i18n } = useTranslation();
  type TK = keyof Translations;
  const { user } = useAuth();
  const [selectedId, setSelectedId] = useQueryState<number | null>("conversation", null, queryNumber);
  const [pinnedId, setPinnedId] = useQueryState<number | null>("message", null, queryNumber);
  const [sourceLogId, setSourceLogId] = useQueryState<number | null>("request_log_id", null, queryNumber);
  const [messageOffset, setMessageOffset] = useState<number | null>(null);
  const thread = useRef<HTMLElement>(null);
  const limit = 50;
  const scope = { user_id: userId };

  const list = useAsync<{ items: ChatConversation[]; total: number }>(
    () => api.get("/api/me/chat/conversations", {
            ...scope,
            archived,
            offset,
            limit,
          }),
    [userId, archived, offset],
  );
  const detail = useAsync<ChatConversation | null>(
    () =>
      selectedId != null
        ? api.get(`/api/me/chat/conversations/${selectedId}`, scope)
        : Promise.resolve(null),
    [userId, selectedId],
  );
  const messages = useAsync<{
    items: ChatConversationMessage[];
    total: number;
    offset?: number;
  } | null>(
    () =>
      selectedId != null
        ? api.get(`/api/me/chat/conversations/${selectedId}/messages`, {
            ...scope,
            offset: messageOffset ?? 0,
            limit,
            ...(messageOffset == null && pinnedId != null ? { message_id: pinnedId } : {}),
            ...(messageOffset == null && pinnedId != null && sourceLogId != null
              ? { request_log_id: sourceLogId }
              : {}),
          })
        : Promise.resolve(null),
    [userId, selectedId, messageOffset, pinnedId, sourceLogId],
  );

  useEffect(() => {
    if (pinnedId == null || messageOffset != null || detail.loading || messages.loading) return;
    const node = thread.current?.querySelector(`[data-message-id="${pinnedId}"]`);
    node?.scrollIntoView({ block: "center" });
  }, [pinnedId, messageOffset, detail.loading, messages.loading, messages.data]);

  const items: ChatMessageItem[] = (messages.data?.items ?? []).map((message) => ({
    key: message.id,
    id: message.id,
    role: message.role as ChatMessageItem["role"],
    content: message.content,
    state: message.state,
  }));

  return (
    <div className={styles.page}>
      {userId !== user?.id && <MessageBar intent="warning" style={{ marginBottom: 8 }}>
        <MessageBarBody>
          {t("chat.reviewBanner" as TK).replace("{id}", String(userId))}
        </MessageBarBody>
      </MessageBar>}
      {sourceLogId != null && pinnedId != null && messages.data && !messages.error ? (
        <MessageBar intent="info" style={{ marginBottom: 8 }}>
          <MessageBarBody>
            {t("chatLink.logSource" as TK).replace("{id}", String(sourceLogId))}
          </MessageBarBody>
        </MessageBar>
      ) : null}
      <div className={styles.body}>
        <ConversationSidebar
          items={list.data?.items ?? []}
          total={list.data?.total ?? 0}
          offset={offset}
          limit={limit}
          loading={list.loading}
          error={list.error}
          selectedId={selectedId}
          archived={archived}
          readOnly
          onArchivedChange={setArchived}
          onSelect={(id) => {
            if (id === selectedId) return;
            setPinnedId(null);
            setSourceLogId(null);
            setSelectedId(id);
          }}
          onRefresh={list.reload}
          onPage={setOffset}
        />
        <section className={styles.thread} ref={thread}>
          {selectedId == null ? (
            <div className={styles.welcome}>
              <Text size={400}>{t("chat.selectConversation" as TK)}</Text>
            </div>
          ) : detail.loading || messages.loading ? (
            <Loading />
          ) : detail.error ? (
            <ErrorText error={detail.error} />
          ) : messages.error ? (
            <ErrorText error={messages.error} />
          ) : (
            <>
              <div className={styles.head}>
                <div style={{ minWidth: 0 }}>
                  <Text weight="semibold" block>
                    {detail.data?.title ?? `#${selectedId}`}
                  </Text>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {detail.data?.model ?? ""} · {formatDate(detail.data?.last_activity_at)} ·{" "}
                    {formatBytes(detail.data?.bytes ?? 0, i18n.language || "en")}
                  </Text>
                </div>
                {detail.data?.archived_at ? (
                  <Badge appearance="tint" color="informative">
                    {t("chat.archived" as TK)}
                  </Badge>
                ) : null}
              </div>
              {items.length === 0 ? (
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                  {t("chat.noMessages" as TK)}
                </Text>
              ) : (
                <ChatMessages
                  messages={items}
                  pinnedId={pinnedId}
                  onCopy={(text) => copyChatText(text, notify, t)}
                />
              )}
              {messages.data && messages.data.total > limit ? (
                <Pager
                  total={messages.data.total}
                  offset={messages.data.offset ?? messageOffset ?? 0}
                  limit={limit}
                  onChange={setMessageOffset}
                />
              ) : null}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
