import {
  Avatar,
  Badge,
  Button,
  Spinner,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowSyncRegular,
  BotRegular,
  BranchRegular,
  CheckmarkRegular,
  CopyRegular,
  DeleteRegular,
  DocumentCopyRegular,
  DocumentTextRegular,
} from "@fluentui/react-icons";
import { useContext, useRef, useState } from "react";
import Markdown from "react-markdown";
import type { Nodes } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
import { AuthContext } from "../../auth/AuthContext";
import { writeClipboard } from "../../lib/clipboard";
import type { Translations } from "../../i18n/locales/en";
import { useNotify } from "../ui";

export interface ChatMessageItem {
  key: string | number;
  id?: number;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  state?: string;
  streaming?: boolean;
}

export interface ChatMessageUser {
  id?: number;
  name?: string | null;
  username?: string | null;
  email?: string | null;
  sub?: string;
  picture?: string | null;
}

export type ChatMessageAction = "fork" | "regenerate" | "delete";

export function copyChatText(
  text: string,
  notify: ReturnType<typeof useNotify>,
  tFn: (key: string) => string,
) {
  writeClipboard(text)
    .then(() => notify(tFn("chat.copied"), undefined, "success"))
    .catch(() => notify(tFn("chat.copyFailed"), "Clipboard unavailable", "error"));
}

const markdownParser = unified().use(remarkParse).use(remarkGfm);

function nodeText(node: Nodes): string {
  switch (node.type) {
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "break":
      return "\n";
    case "list":
      return node.children.map((item, index) => {
        const marker = node.ordered ? `${(node.start ?? 1) + index}.` : "-";
        const task = item.checked == null ? "" : item.checked ? "[x] " : "[ ] ";
        return `${marker} ${task}${nodeText(item).replace(/\n/g, "\n  ")}`;
      }).join("\n");
    case "table":
      return node.children.map(nodeText).join("\n");
    case "tableRow":
      return node.children.map(nodeText).join("  ");
    case "root":
    case "blockquote":
    case "listItem": {
      let previousEnd = 0;
      return node.children.map((child) => {
        if (child.type === "definition" || child.type === "thematicBreak") return "";
        const gap = (child.position?.start.line ?? 0) - previousEnd;
        const separator = previousEnd === 0 ? "" : gap > 1 ? "\n\n" : "\n";
        previousEnd = child.position?.end.line ?? 0;
        return separator + nodeText(child);
      }).join("");
    }
    default:
      if ("value" in node) return node.value;
      return "children" in node ? node.children.map(nodeText).join("") : "";
  }
}

export function markdownToPlainText(markdown: string): string {
  return nodeText(markdownParser.parse(markdown.replace(/\r\n?/g, "\n")));
}

const useStyles = makeStyles({
  row: {
    display: "flex",
    columnGap: "14px",
    padding: "18px 4px",
  },
  rowPinned: {
    backgroundColor: tokens.colorBrandBackground2,
    boxShadow: `inset 4px 0 0 0 ${tokens.colorBrandStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  avatar: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: "32px",
    height: "32px",
    borderRadius: tokens.borderRadiusMedium,
    fontSize: "18px",
  },
  avatarBot: {
    color: tokens.colorNeutralForegroundOnBrand,
    background: `linear-gradient(135deg, ${tokens.colorBrandBackground}, ${tokens.colorBrandBackground2})`,
  },
  rowMain: { flex: 1, minWidth: 0 },
  rowHead: {
    display: "flex",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "24px",
    marginBottom: "2px",
    flexWrap: "wrap",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: "2px",
    marginTop: "2px",
    minHeight: "28px",
  },
  actionButton: {
    minWidth: "32px",
    minHeight: "32px",
    "@media (pointer: coarse)": { minWidth: "40px", minHeight: "40px" },
    padding: 0,
    color: tokens.colorNeutralForeground3,
    ":hover": { color: tokens.colorNeutralForeground1 },
  },
  userText: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    color: tokens.colorNeutralForeground1,
  },
  caret: {
    display: "inline-block",
    width: "8px",
    height: "1.05em",
    marginLeft: "2px",
    verticalAlign: "text-bottom",
    backgroundColor: tokens.colorBrandForeground1,
    borderRadius: "1px",
    animationName: {
      "0%, 45%": { opacity: 1 },
      "50%, 100%": { opacity: 0 },
    },
    animationDuration: "1s",
    animationIterationCount: "infinite",
  },
  markdown: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    "& p": { margin: "0 0 12px" },
    "& > *:last-child": { marginBottom: 0 },
    "& h1, & h2, & h3, & h4": {
      margin: "18px 0 8px",
      lineHeight: tokens.lineHeightBase500,
      fontWeight: tokens.fontWeightSemibold,
    },
    "& h1": { fontSize: tokens.fontSizeBase600 },
    "& h2": { fontSize: tokens.fontSizeBase500 },
    "& h3": { fontSize: tokens.fontSizeBase400 },
    "& ul, & ol": { margin: "0 0 12px", paddingLeft: "22px" },
    "& li": { margin: "3px 0" },
    "& a": { color: tokens.colorBrandForegroundLink, textDecoration: "none" },
    "& a:hover": { textDecoration: "underline" },
    "& blockquote": {
      margin: "0 0 12px",
      paddingLeft: "12px",
      color: tokens.colorNeutralForeground2,
      borderLeft: `3px solid ${tokens.colorNeutralStroke2}`,
    },
    "& hr": {
      border: "none",
      borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
      margin: "16px 0",
    },
    "& table": {
      borderCollapse: "collapse",
      margin: "0 0 12px",
      display: "block",
      overflowX: "auto",
    },
    "& th, & td": {
      border: `1px solid ${tokens.colorNeutralStroke2}`,
      padding: "6px 10px",
      textAlign: "left",
    },
    "& th": { backgroundColor: tokens.colorNeutralBackground2 },
    "& :not(pre) > code": {
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: "0.875em",
      padding: "1px 5px",
      borderRadius: tokens.borderRadiusSmall,
      backgroundColor: tokens.colorNeutralBackground3,
    },
  },
  codeWrap: {
    position: "relative",
    margin: "0 0 12px",
    "& pre": {
      margin: 0,
      padding: "12px 14px",
      paddingRight: "40px",
      borderRadius: tokens.borderRadiusMedium,
      backgroundColor: tokens.colorNeutralBackground3,
      overflowX: "auto",
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: tokens.fontSizeBase200,
      lineHeight: tokens.lineHeightBase300,
    },
    "& code": { fontFamily: tokens.fontFamilyMonospace },
    ":hover .vs-codecopy": { opacity: 1 },
  },
  codeCopy: {
    ":focus": { opacity: 1 },
    "@media (hover: none)": { opacity: 1 },
    position: "absolute",
    top: "6px",
    right: "6px",
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationFaster,
  },
  list: {
    maxWidth: "768px",
    margin: "0 auto",
    width: "100%",
    padding: "12px 0 24px",
  },
});

function CodeBlock({ children }: { children?: React.ReactNode }) {
  const styles = useStyles();
  const notify = useNotify();
  const { t } = useTranslation();
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    const text = ref.current?.innerText ?? "";
    try {
      await writeClipboard(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      notify(t("chat.copyFailed"), "Clipboard unavailable", "error");
    }
  }

  return (
    <div className={styles.codeWrap}>
      <Button
        className={`${styles.codeCopy} vs-codecopy`}
        appearance="subtle"
        icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
        onClick={() => void copy()}
        aria-label={t("chat.copyCode")}
      />
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

const MD_COMPONENTS = {
  pre: (props: { children?: React.ReactNode }) => <CodeBlock>{props.children}</CodeBlock>,
};

function stateLabelKey(state: string | undefined) {
  if (state === "failed" || state === "error") return "chat.stateFailed";
  if (state === "cancelled") return "chat.stateCancelled";
  if (state === "interrupted") return "chat.stateInterrupted";
  return null;
}

function isGenerating(message: ChatMessageItem): boolean {
  return (
    message.streaming === true ||
    message.state === "running" ||
    message.state === "waiting"
  );
}

export function chatMessageMenu(
  message: ChatMessageItem,
  hasAction: boolean,
): { copyPlain: boolean; copyMarkdown: boolean; fork: boolean; regenerate: boolean; delete: boolean } {
  const copy = message.content !== "";
  const write =
    hasAction &&
    message.id != null && message.id > 0 &&
    !isGenerating(message) &&
    (message.role === "user" || message.role === "assistant");
  return {
    copyPlain: copy,
    copyMarkdown: copy,
    regenerate: write && message.role === "assistant",
    fork: write,
    delete: write,
  };
}

export function ChatMessageRow({
  message,
  pinned = false,
  user,
  onCopy,
  onAction,
}: {
  message: ChatMessageItem;
  pinned?: boolean;
  user?: ChatMessageUser | null;
  onCopy: (text: string) => void;
  onAction?: (action: ChatMessageAction, message: ChatMessageItem) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const auth = useContext(AuthContext);
  const author = user !== undefined ? user : (auth?.user ?? null);
  const isUser = message.role === "user";
  const isPlain = isUser || message.role === "tool" || message.role === "system";
  const stateKey = stateLabelKey(message.state);
  const streaming = message.streaming === true;
  const menu = chatMessageMenu(message, onAction != null);
  const actions = [
    { key: "copyPlain", icon: <DocumentTextRegular />, run: () => onCopy(markdownToPlainText(message.content)) },
    { key: "copyMarkdown", icon: <DocumentCopyRegular />, run: () => onCopy(message.content) },
    { key: "regenerate", icon: <ArrowSyncRegular />, run: () => onAction?.("regenerate", message) },
    { key: "fork", icon: <BranchRegular />, run: () => onAction?.("fork", message) },
    { key: "delete", icon: <DeleteRegular />, run: () => onAction?.("delete", message) },
  ] as const;
  const userLabel =
    author?.name ||
    author?.username ||
    author?.email ||
    author?.sub ||
    (author?.id != null
      ? t("chatActions.userFallback" as TK).replace("{id}", String(author.id))
      : t("chat.you" as TK));
  return (
    <div
      className={`${styles.row} ${pinned ? styles.rowPinned : ""}`}
      data-message-id={message.id}
    >
      {isUser ? (
        <span className={styles.avatar}>
          <Avatar
            name={userLabel}
            image={author?.picture ? { src: author.picture } : undefined}
            size={32}
          />
        </span>
      ) : (
        <span className={`${styles.avatar} ${styles.avatarBot}`}>
          <BotRegular />
        </span>
      )}
      <div className={styles.rowMain}>
        <div className={styles.rowHead}>
          <Text size={200} weight="semibold">
            {isUser
              ? userLabel
              : message.role === "assistant"
                ? t("chat.assistant" as TK)
                : message.role === "tool"
                  ? t("chat.roleTool" as TK)
                  : t("chat.roleSystem" as TK)}
          </Text>
          {stateKey ? (
            <Badge appearance="tint" color="warning">
              {t(stateKey)}
            </Badge>
          ) : null}
        </div>
        {isPlain ? (
          <div className={styles.userText}>{message.content}</div>
        ) : message.content ? (
          <div className={styles.markdown}>
            <Markdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>
              {message.content}
            </Markdown>
            {streaming ? <span className={styles.caret} /> : null}
          </div>
        ) : streaming ? (
          <Spinner size="tiny" />
        ) : (
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {t("chat.emptyMessage" as TK)}
          </Text>
        )}
        {actions.some(({ key }) => menu[key]) ? (
          <div className={styles.actions} role="group" aria-label={t("chatActions.menu" as TK)}>
            {actions.map(({ key, icon, run }) => {
              if (!menu[key]) return null;
              const label = t(`chatActions.${key}` as TK);
              return (
                <Tooltip key={key} content={label} relationship="label">
                  <Button className={styles.actionButton} appearance="subtle" icon={icon} onClick={run} aria-label={label} />
                </Tooltip>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ChatMessages({
  messages,
  pinnedId,
  onCopy,
  onAction,
  user,
}: {
  messages: ChatMessageItem[];
  pinnedId?: number | null;
  onCopy: (text: string) => void;
  onAction?: (action: ChatMessageAction, message: ChatMessageItem) => void;
  user?: ChatMessageUser | null;
}) {
  const styles = useStyles();
  return (
    <div className={styles.list}>
      {messages.map((message) => (
        <ChatMessageRow
          key={message.key}
          message={message}
          pinned={pinnedId != null && message.id === pinnedId}
          user={user}
          onCopy={onCopy}
          onAction={onAction}
        />
      ))}
    </div>
  );
}
