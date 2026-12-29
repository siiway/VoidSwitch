import { Badge, Button, Tab, TabList, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import {
  AddRegular,
  ArchiveArrowBackRegular,
  ArchiveRegular,
  ArrowSyncRegular,
  DeleteRegular,
  EditRegular,
} from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import type { ChatConversation, ChatStorageUsage } from "../../api/types";
import type { Translations } from "../../i18n/locales/en";
import { formatBytes } from "../../lib/formatNumber";
import { ErrorText, Loading, Pager } from "../ui";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    width: "260px",
    flexShrink: 0,
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
    "@media (max-width: 900px)": { width: "100%", maxHeight: "240px" },
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    flexWrap: "wrap",
  },
  tabs: { overflowX: "auto" },
  items: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: "4px",
    minWidth: 0,
    padding: "4px 6px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  itemSelected: {
    border: `1px solid ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorBrandBackground2,
  },
  itemMain: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "flex-start",
    height: "auto",
    minHeight: "auto",
    textAlign: "left",
    whiteSpace: "normal",
    padding: "4px 2px",
  },
  title: {
    fontWeight: tokens.fontWeightSemibold,
    overflowWrap: "anywhere",
    maxWidth: "100%",
  },
  meta: {
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
  actions: { display: "flex", flexShrink: 0, gap: 0 },
  empty: {
    color: tokens.colorNeutralForeground3,
    padding: "12px",
  },
  usage: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "8px 2px 0",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
  },
  usageRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    flexWrap: "wrap",
  },
});

export function ConversationSidebar({
  items,
  total,
  offset,
  limit,
  loading,
  error,
  selectedId,
  archived,
  busy,
  usage,
  readOnly,
  onArchivedChange,
  onSelect,
  onNew,
  onRefresh,
  onPage,
  onRename,
  onArchive,
  onDelete,
}: {
  items: ChatConversation[];
  total: number;
  offset: number;
  limit: number;
  loading: boolean;
  error: string | null;
  selectedId: number | null;
  archived: boolean;
  busy?: boolean;
  usage?: ChatStorageUsage | null;
  readOnly?: boolean;
  onArchivedChange: (archived: boolean) => void;
  onSelect: (id: number) => void;
  onNew?: () => void;
  onRefresh?: () => void;
  onPage: (offset: number) => void;
  onRename?: (conversation: ChatConversation) => void;
  onArchive?: (conversation: ChatConversation) => void;
  onDelete?: (conversation: ChatConversation) => void;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  type TK = keyof Translations;
  const lang = i18n.language || "en";

  return (
    <aside className={styles.root}>
      <div className={styles.head}>
        <Text weight="semibold">{t("chat.conversations" as TK)}</Text>
        <div style={{ display: "flex", gap: 2 }}>
          {onRefresh ? (
            <Tooltip content={t("common.refresh" as TK)} relationship="label">
              <Button
                appearance="subtle"
                icon={<ArrowSyncRegular />}
                onClick={onRefresh}
                aria-label={t("common.refresh" as TK)}
              />
            </Tooltip>
          ) : null}
          {!readOnly && onNew ? (
            <Tooltip content={t("chat.newChat" as TK)} relationship="label">
              <Button
                appearance="primary"
                icon={<AddRegular />}
                onClick={onNew}
                disabled={busy}
                aria-label={t("chat.newChat" as TK)}
              />
            </Tooltip>
          ) : null}
        </div>
      </div>
      <TabList
        aria-label={t("chat.conversations" as TK)}
        className={styles.tabs}
        selectedValue={archived ? "archived" : "active"}
        onTabSelect={(_, data) => onArchivedChange(data.value === "archived")}
      >
        <Tab value="active">{t("chat.active" as TK)}</Tab>
        <Tab value="archived">{t("chat.archived" as TK)}</Tab>
      </TabList>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorText error={error} />
      ) : items.length === 0 ? (
        <Text size={200} className={styles.empty}>
          {t("chat.noConversations" as TK)}
        </Text>
      ) : (
        <div className={styles.items}>
          {items.map((conversation) => (
            <div
              key={conversation.id}
              className={`${styles.item} ${selectedId === conversation.id ? styles.itemSelected : ""}`}
            >
              <Button
                appearance="subtle"
                className={styles.itemMain}
                aria-current={selectedId === conversation.id ? "true" : undefined}
                onClick={() => onSelect(conversation.id)}
                disabled={busy && selectedId !== conversation.id}
              >
                <span className={styles.title}>{conversation.title}</span>
                <span className={styles.meta}>
                  {conversation.model} · {new Date(conversation.last_activity_at).toLocaleString()}
                </span>
              </Button>
              {!readOnly ? (
                <div className={styles.actions}>
                  {onRename ? (
                    <Tooltip content={t("chat.rename" as TK)} relationship="label">
                      <Button
                        appearance="subtle"
                        icon={<EditRegular />}
                        onClick={() => onRename(conversation)}
                        disabled={busy}
                        aria-label={t("chat.rename" as TK)}
                      />
                    </Tooltip>
                  ) : null}
                  {onArchive ? (
                    <Tooltip
                      content={
                        conversation.archived_at
                          ? t("chat.restore" as TK)
                          : t("chat.archive" as TK)
                      }
                      relationship="label"
                    >
                      <Button
                        appearance="subtle"
                        icon={
                          conversation.archived_at ? (
                            <ArchiveArrowBackRegular />
                          ) : (
                            <ArchiveRegular />
                          )
                        }
                        onClick={() => onArchive(conversation)}
                        disabled={busy}
                        aria-label={
                          conversation.archived_at
                            ? t("chat.restore" as TK)
                            : t("chat.archive" as TK)
                        }
                      />
                    </Tooltip>
                  ) : null}
                  {onDelete ? (
                    <Tooltip content={t("common.delete" as TK)} relationship="label">
                      <Button
                        appearance="subtle"
                        icon={<DeleteRegular />}
                        onClick={() => onDelete(conversation)}
                        disabled={busy}
                        aria-label={t("common.delete" as TK)}
                      />
                    </Tooltip>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {total > limit ? (
        <Pager total={total} offset={offset} limit={limit} onChange={onPage} />
      ) : null}
      {usage ? (
        <div className={styles.usage}>
          <div className={styles.usageRow}>
            <span>{t("chat.storageConversations" as TK)}</span>
            <span>
              {usage.conversations ?? 0} / {usage.max_conversations}
            </span>
          </div>
          <div className={styles.usageRow}>
            <span>{t("chat.storageBytes" as TK)}</span>
            <span>
              {formatBytes(usage.used_bytes ?? 0, lang)} / {formatBytes(usage.max_bytes, lang)}
            </span>
          </div>
          {(usage.over_limit?.length ?? 0) > 0 ? (
            <Badge appearance="tint" color="warning">
              {t("chat.overLimit" as TK)}
            </Badge>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
