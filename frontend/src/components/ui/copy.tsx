// Click-to-copy. The library's `CopyButton` (an icon or a text button) and
// `CopyIdText` (an ID in monospace with a copy icon) cover most cases; their
// tooltips say "Copied" in the provider's language. `CopyField` is for a
// detail view: a label, a value that can be long, and a button to copy it.

import {
  Button,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular, CopyRegular } from "@fluentui/react-icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CopyButtonProps } from "@siiway/ui-react";
import { writeClipboard } from "../../lib/clipboard";
import { useNotify } from "./feedback";

export function useCopy(resetMs = 1500) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(0);
  const notify = useNotify();
  const { t } = useTranslation();
  useEffect(() => () => {
    clearTimeout(timer.current);
    latest.current++;
  }, []);

  async function copy(text: string | (() => string)): Promise<"copied" | "failed"> {
    const id = ++latest.current;
    clearTimeout(timer.current);
    setState("idle");
    let outcome: "copied" | "failed";
    try {
      await writeClipboard(typeof text === "function" ? text() : text);
      outcome = "copied";
    } catch {
      outcome = "failed";
    }
    if (id === latest.current) {
      setState(outcome);
      if (outcome === "failed") notify(t("common.copyFailed"), undefined, "error");
      timer.current = setTimeout(() => setState("idle"), resetMs);
    }
    return outcome;
  }

  return { state, copy };
}

export function CopyButton({
  text, label, children, icon, appearance = "subtle", size, disabled, className,
}: CopyButtonProps) {
  const { t } = useTranslation();
  const { state, copy } = useCopy();
  const outcome = state === "copied" ? t("common.copied") : state === "failed" ? t("common.copyFailed") : null;
  const withText = children != null && typeof children !== "boolean" && children !== "";
  const button = (
    <Button
      appearance={appearance}
      size={size}
      className={className}
      disabledFocusable={disabled}
      aria-label={withText ? undefined : outcome ?? label ?? t("common.copy")}
      icon={state === "copied" ? <CheckmarkRegular /> : icon ?? <CopyRegular />}
      onClick={() => { if (!disabled) void copy(text); }}
    >
      {withText ? outcome ?? children : undefined}
    </Button>
  );
  return withText ? button : (
    <Tooltip content={outcome ?? label ?? t("common.copy")} relationship="label">{button}</Tooltip>
  );
}

export function CopyIdTrigger({ id, label, copiedLabel, className, children }: {
  id: string;
  label: string;
  copiedLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { state, copy } = useCopy();
  return (
    <Tooltip content={state === "copied" ? copiedLabel ?? t("common.copied") : state === "failed" ? t("common.copyFailed") : label} relationship="label">
      <span
        role="button"
        tabIndex={0}
        aria-label={label}
        className={className}
        style={{ cursor: "copy", display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0 }}
        onClick={(event) => { event.stopPropagation(); void copy(id); }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            void copy(id);
          }
        }}
      >
        {children}
      </span>
    </Tooltip>
  );
}

export function CopyIdText({ id, label, copiedLabel }: { id: string; label: string; copiedLabel?: string }) {
  return (
    <CopyIdTrigger id={id} label={label} copiedLabel={copiedLabel}>
      <span style={{ fontFamily: tokens.fontFamilyMonospace, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{id}</span>
      <CopyRegular />
    </CopyIdTrigger>
  );
}

const useStyles = makeStyles({
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(96px, 32%) minmax(0, 1fr) auto",
    alignItems: "start",
    gap: "4px 12px",
    paddingBlock: "4px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    "&:last-child": { borderBottomStyle: "none" },
    // The button appears when the row is hovered or focused — and always on
    // a touch screen, where there is no hover to reveal it. The last cell
    // is the button's; the two before it are the label and the value.
    "&:hover > :last-child, &:focus-within > :last-child": { opacity: 1 },
    "@media (hover: none)": { "& > :last-child": { opacity: 1 } },
  },
  label: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    overflowWrap: "anywhere",
  },
  value: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    userSelect: "text",
    minWidth: 0,
  },
  buttonCell: { opacity: 0, transitionProperty: "opacity", transitionDuration: "100ms" },
});

export interface CopyFieldProps {
  /** What the value is, e.g. "Request ID". */
  label: ReactNode;
  /** The value. Selectable, and copied by the button. */
  value: ReactNode;
  /** The text to copy, when it differs from what is shown. */
  copyValue?: string;
}

/** A labelled value in a detail view, with a copy button at the end of its row. */
export function CopyField({ label, value, copyValue }: CopyFieldProps) {
  const styles = useStyles();
  const text =
    copyValue ?? (typeof value === "string" || typeof value === "number" ? String(value) : "");
  return (
    <div className={styles.row}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value}>{value}</span>
      {text ? (
        <div className={styles.buttonCell}>
          <CopyButton text={text} appearance="subtle" size="small" />
        </div>
      ) : null}
    </div>
  );
}

const useCodeStyles = makeStyles({
  frame: {
    position: "relative",
    margin: 0,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    // The scrollbar belongs at the block's right edge, not 44px in where the
    // copy button's gutter would otherwise leave it: the gutter is padding on
    // the pre itself (below), so the pre spans the frame and the scrollbar
    // sits against the frame's border.
    overflow: "hidden",
  },
  pre: {
    margin: 0,
    padding: "10px 44px 10px 12px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
  },
  // Pinned to the frame's top right corner while the content scrolls.
  corner: { position: "absolute", top: 0, right: 0 },
  hint: { fontSize: "11px", color: tokens.colorNeutralForeground3, userSelect: "none" },
});

/**
 * A block of text — a request body, a response, a config — in a scrollable
 * frame with a Copy button in its corner. The text stays selectable for
 * copying part of it by hand.
 */
export function CopyableCode({
  text,
  language,
  maxHeight = 360,
  className,
}: {
  text: string;
  /** A hint beside the button, e.g. "JSON". */
  language?: string;
  maxHeight?: number;
  className?: string;
}) {
  const styles = useCodeStyles();
  const { t } = useTranslation();
  const { state, copy } = useCopy();

  return (
    <div className={className ? `${styles.frame} ${className}` : styles.frame}>
      <pre className={styles.pre} style={{ maxHeight, overflow: "auto" }}>
        {text}
      </pre>
      <div className={styles.corner}>
        <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "2px 4px" }}>
          {language ? <span className={styles.hint}>{language}</span> : null}
          <Tooltip
            content={state === "copied" ? t("common.copied") : t("common.copy")}
            relationship="label"
          >
            <Button
              appearance="subtle"
              size="small"
              icon={state === "copied" ? <CheckmarkRegular /> : <CopyRegular />}
              onClick={() => void copy(text)}
              aria-label={t("common.copy")}
            />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

/**
 * Copies on a click anywhere on its children — a cell with an ID, a token
 * prefix — and flashes a check. The click doesn't reach a clickable row
 * around it. For anything that already looks clickable, use `CopyIdText`.
 */
export function ClickToCopy({
  text,
  label,
  children,
  className,
}: {
  text: string;
  /** The tooltip and accessible name: what a click copies. */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const { state, copy } = useCopy();

  return (
    <Tooltip
      content={
        state === "copied" ? t("common.copied") : state === "failed" ? t("common.copyFailed") : label
      }
      relationship="label"
    >
      <span
        role="button"
        tabIndex={0}
        aria-label={label}
        className={className}
        style={{
          cursor: "copy",
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          minWidth: 0,
        }}
        onClick={(e) => {
          e.stopPropagation();
          void copy(text);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            void copy(text);
          }
        }}
      >
        {children}
        {state === "copied" ? (
          <CheckmarkRegular
            aria-hidden
            style={{ fontSize: 12, flexShrink: 0, color: tokens.colorStatusSuccessForeground1 }}
          />
        ) : (
          <CopyRegular aria-hidden style={{ fontSize: 12, flexShrink: 0, opacity: 0.45 }} />
        )}
      </span>
    </Tooltip>
  );
}
