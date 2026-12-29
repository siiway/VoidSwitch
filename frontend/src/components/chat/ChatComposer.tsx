import { Button, Text, Textarea, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { DismissRegular, SendRegular } from "@fluentui/react-icons";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Translations } from "../../i18n/locales/en";
import type { ChatStreamUsage } from "../../lib/chatStream";

const useStyles = makeStyles({
  wrap: {
    flexShrink: 0,
    maxWidth: "768px",
    width: "100%",
    margin: "0 auto",
    paddingTop: "8px",
  },
  composer: {
    position: "relative",
    display: "flex",
    alignItems: "flex-end",
    padding: "8px",
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    ":focus-within": {
      border: `1px solid ${tokens.colorBrandStroke1}`,
    },
  },
  input: {
    flex: 1,
    minWidth: 0,
    backgroundColor: "transparent",
    "&::after": { display: "none" },
    "&::before": { display: "none" },
  },
  sendBtn: {
    flexShrink: 0,
    marginLeft: "6px",
  },
  hint: {
    display: "flex",
    justifyContent: "space-between",
    columnGap: "12px",
    flexWrap: "wrap",
    overflowWrap: "anywhere",
    "& > span": { minWidth: 0 },
    padding: "6px 8px 0",
    color: tokens.colorNeutralForeground3,
  },
});

export function ChatComposer({
  input,
  onInputChange,
  onSend,
  onStop,
  busy,
  disabled,
  model,
  usage,
  inputRef,
}: {
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  disabled?: boolean;
  model: string;
  usage: ChatStreamUsage | null;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  type TK = keyof Translations;

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey) return;
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    e.preventDefault();
    if (!disabled && !busy) onSend();
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.composer}>
        <Textarea
          appearance="filled-lighter"
          className={styles.input}
          value={input}
          onChange={(_, data) => onInputChange(data.value)}
          onKeyDown={onKeyDown}
          aria-label={t("chat.messagePlaceholder" as TK)}
          placeholder={t("chat.messagePlaceholder" as TK)}
          resize="none"
          disabled={disabled}
          textarea={{ ref: inputRef, style: { maxHeight: 200 } }}
        />
        {busy ? (
          <Tooltip content={t("chat.stop" as TK)} relationship="label">
            <Button
              className={styles.sendBtn}
              shape="circular"
              appearance="secondary"
              icon={<DismissRegular />}
              onClick={onStop}
              aria-label={t("chat.stop" as TK)}
            />
          </Tooltip>
        ) : (
          <Tooltip content={t("chat.send" as TK)} relationship="label">
            <Button
              className={styles.sendBtn}
              shape="circular"
              appearance="primary"
              icon={<SendRegular />}
              onClick={onSend}
              disabled={disabled || !input.trim()}
              aria-label={t("chat.send" as TK)}
            />
          </Tooltip>
        )}
      </div>
      <div className={styles.hint}>
        <Text size={100}>
          {model || t("chat.noModel" as TK)} · {t("chat.enterToSend" as TK)}
        </Text>
        {usage ? (
          <Text size={100}>
            {usage.prompt_tokens} in · {usage.completion_tokens} out · {usage.total_tokens} tokens
          </Text>
        ) : null}
      </div>
    </div>
  );
}
