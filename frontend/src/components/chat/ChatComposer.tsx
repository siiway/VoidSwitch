import { Button, Text, Textarea, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { DismissRegular, SendRegular } from "@fluentui/react-icons";
import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Translations } from "../../i18n/locales/en";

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
  mobile: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    padding: "4px 8px 6px",
    "& .fui-Textarea": { gridColumn: "1 / -1" },
    "& textarea": { minHeight: "38px", height: "38px", fontSize: "16px" },
    "& .fui-Combobox": { backgroundColor: "transparent", border: "1px solid transparent", maxWidth: "100%" },
  },
  sendBtn: {
    flexShrink: 0,
    marginLeft: "6px",
    minHeight: "40px",
    minWidth: "40px",
  },
  hint: {
    textAlign: "center",
    "@media (max-width: 768px), (pointer: coarse)": { display: "none" },
    padding: "6px 8px 0",
    color: tokens.colorNeutralForeground3,
  },
});

export function ChatComposer({
  modelPicker,
  input,
  onInputChange,
  onSend,
  onStop,
  busy,
  disabled,
  inputRef,
}: {
  modelPicker?: ReactNode;
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  disabled?: boolean;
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
      <div className={mergeClasses(styles.composer, !!modelPicker && styles.mobile)}>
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
        {modelPicker}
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
        <Text size={100}>{t("chat.enterToSend" as TK)}</Text>
      </div>
    </div>
  );
}
