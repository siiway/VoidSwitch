import { Badge, Button, Spinner, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { BotRegular, CheckmarkRegular, CopyRegular, PersonRegular } from "@fluentui/react-icons";
import { useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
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

export function copyChatText(
  text: string,
  notify: ReturnType<typeof useNotify>,
  tFn: (key: string) => string,
) {
  writeClipboard(text)
    .then(() => notify(tFn("chat.copied"), undefined, "success"))
    .catch(() => notify(tFn("chat.copyFailed"), "Clipboard unavailable", "error"));
}

const useStyles = makeStyles({
  row: {
    display: "flex",
    columnGap: "14px",
    padding: "18px 4px",
    ":hover .vs-copy": {
      opacity: 1,
    },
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
    width: "30px",
    height: "30px",
    borderRadius: tokens.borderRadiusMedium,
    fontSize: "17px",
  },
  avatarUser: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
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
  copyBtn: {
    opacity: 0,
    ":focus": { opacity: 1 },
    "@media (hover: none)": { opacity: 1 },
    transitionProperty: "opacity",
    transitionDuration: tokens.durationFaster,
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

export function ChatMessageRow({
  message,
  pinned = false,
  onCopy,
}: {
  message: ChatMessageItem;
  pinned?: boolean;
  onCopy: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const isUser = message.role === "user";
  const isPlain = isUser || message.role === "tool" || message.role === "system";
  const stateKey = stateLabelKey(message.state);
  const streaming = message.streaming === true;
  return (
    <div
      className={`${styles.row} ${pinned ? styles.rowPinned : ""}`}
      data-message-id={message.id}
    >
      <span className={`${styles.avatar} ${isUser ? styles.avatarUser : styles.avatarBot}`}>
        {isUser ? <PersonRegular /> : <BotRegular />}
      </span>
      <div className={styles.rowMain}>
        <div className={styles.rowHead}>
          <Text size={200} weight="semibold">
            {message.role === "user"
              ? t("chat.you" as TK)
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
          {message.content ? (
            <Tooltip content={t("chat.copy" as TK)} relationship="label">
              <Button
                className={`${styles.copyBtn} vs-copy`}
                appearance="subtle"
                icon={<CopyRegular />}
                onClick={onCopy}
                aria-label={t("chat.copyMessage" as TK)}
              />
            </Tooltip>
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
      </div>
    </div>
  );
}

export function ChatMessages({
  messages,
  pinnedId,
  onCopy,
}: {
  messages: ChatMessageItem[];
  pinnedId?: number | null;
  onCopy: (text: string) => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.list}>
      {messages.map((message) => (
        <ChatMessageRow
          key={message.key}
          message={message}
          pinned={pinnedId != null && message.id === pinnedId}
          onCopy={() => onCopy(message.content)}
        />
      ))}
    </div>
  );
}
