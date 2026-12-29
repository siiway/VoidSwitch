// Smaller building blocks shared by pages: the loading and error states, a
// status badge, pagination, date formatting, a multi-select filter, info
// cards, and a user's handle.

import {
  Badge,
  Checkbox,
  Divider,
  Dropdown,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Option,
  Spinner,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pagination, UiLink } from "@siiway/ui-react";

// ── loading and errors ──────────────────────────────────────────────────────

export function Loading({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: "grid", placeItems: "center", padding: "48px 16px" }}>
      <Spinner size="small" label={label ?? t("common.loading")} />
    </div>
  );
}

/** A page-level error: a message bar whose text can be selected to be reported. */
export function ErrorText({ error }: { error: string }) {
  const { t } = useTranslation();
  return (
    <MessageBar intent="error">
      <MessageBarBody>
        <MessageBarTitle>{t("common.requestFailed")}</MessageBarTitle>
        <span style={{ userSelect: "text", overflowWrap: "anywhere" }}>{error}</span>
      </MessageBarBody>
    </MessageBar>
  );
}

// ── status badge ────────────────────────────────────────────────────────────

const STATUS_COLORS: Record<
  string,
  "success" | "danger" | "warning" | "subtle" | "informative"
> = {
  active: "success",
  healthy: "success",
  enabled: "success",
  valid: "success",
  ok: "success",
  invalid: "danger",
  revoked: "danger",
  error: "danger",
  failed: "danger",
  disabled: "subtle",
  expired: "subtle",
  deleted: "subtle",
  rate_limited: "warning",
  insufficient_balance: "warning",
  warning: "warning",
  degraded: "warning",
};

const useBadgeStyles = makeStyles({
  // Fluent's Badge is a fixed-height pill with `white-space: nowrap`, so a
  // long status overflows. Let it grow and wrap inside its cell instead.
  wrap: {
    height: "auto",
    minHeight: "20px",
    whiteSpace: "normal",
    textAlign: "center",
    overflowWrap: "anywhere",
    paddingTop: "1px",
    paddingBottom: "1px",
    lineHeight: "1.2",
  },
});

/** A key's, token's or node's status as a coloured pill. Unknown values are neutral. */
export function StatusBadge({ status }: { status: string }) {
  const styles = useBadgeStyles();
  const color = STATUS_COLORS[status.toLowerCase()] ?? "informative";
  return (
    <Badge
      appearance="filled"
      color={color}
      shape="rounded"
      size="small"
      className={styles.wrap}
    >
      {status.replace(/_/g, " ")}
    </Badge>
  );
}

// ── pagination ──────────────────────────────────────────────────────────────

/**
 * Previous / next, the row range, and a jump-to-page box. `offset` and
 * `limit` are in rows; pages are derived. Hidden while everything fits on
 * one page.
 */
export function Pager({
  total,
  offset,
  limit,
  onChange,
  onLimitChange,
}: {
  total: number;
  offset: number;
  limit: number;
  onChange: (offset: number) => void;
  onLimitChange?: (limit: number) => void;
}) {
  const page = Math.floor(offset / limit) + 1;
  return (
    <Pagination
      page={page}
      total={total}
      pageSize={limit}
      onPageSizeChange={onLimitChange}
      onChange={(next) => onChange((next - 1) * limit)}
    />
  );
}

// ── dates ───────────────────────────────────────────────────────────────────

/**
 * Parses a backend timestamp. SQLite may give a naive ISO string (UTC, with
 * no suffix), which `new Date` would read as local time: those are treated
 * as UTC, so the browser shows the viewer's timezone.
 */
export function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  const hasTz = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const d = new Date(hasTz ? trimmed : `${trimmed}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDate(value?: string | null): string {
  const d = parseDate(value);
  return d ? d.toLocaleString() : "—";
}

/** A timestamp with milliseconds, for request logs where rows share a second. */
export function formatDateMs(value?: string | null): string {
  const d = parseDate(value);
  return d ? `${d.toLocaleString()}.${d.toISOString().slice(20, 23)}` : "—";
}

// ── multi-select filter ─────────────────────────────────────────────────────

// A Dropdown-shaped filter whose options carry checkboxes. It keeps Fluent's
// Dropdown chrome so it sits beside the single-select filters and looks like
// one of them; only the popup and the collapsed summary differ.

const MULTISELECT_CLEAR = "__clear__";

export function MultiSelectFilter<T extends string>({
  ariaLabel,
  placeholder,
  clearLabel,
  options,
  selected,
  onChange,
  minWidth = 150,
}: {
  ariaLabel: string;
  placeholder: string;
  clearLabel: string;
  options: { value: T; label: string }[];
  selected: Set<T>;
  onChange: (next: Set<T>) => void;
  minWidth?: number;
}) {
  const { t } = useTranslation();
  const summary =
    selected.size === 0
      ? placeholder
      : `${ariaLabel} · ${t("common.selectedCount").replace("{count}", String(selected.size))}`;

  return (
    <Dropdown
      aria-label={ariaLabel}
      style={{ minWidth }}
      multiselect
      value={summary}
      selectedOptions={[...selected]}
      onOptionSelect={(_, d) => {
        // The clear row is a sentinel, not a filter value.
        if (d.optionValue === MULTISELECT_CLEAR) {
          onChange(new Set<T>());
          return;
        }
        onChange(new Set((d.selectedOptions ?? []) as T[]));
      }}
    >
      {options.map((o) => (
        <Option key={o.value} value={o.value} text={o.label} checkIcon={null}>
          <Checkbox
            checked={selected.has(o.value)}
            onChange={() => undefined}
            label={o.label}
            style={{ pointerEvents: "none" }}
          />
        </Option>
      ))}
      {selected.size > 0 && (
        <>
          <Divider />
          <Option value={MULTISELECT_CLEAR} text={clearLabel} checkIcon={null}>
            {clearLabel}
          </Option>
        </>
      )}
    </Dropdown>
  );
}

// ── info cards ──────────────────────────────────────────────────────────────

const useInfoStyles = makeStyles({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(160px, 100%), 1fr))",
    gap: "12px",
    minWidth: 0,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "14px 16px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    background: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    minWidth: 0,
    boxSizing: "border-box",
    overflowWrap: "anywhere",
  },
  link: {
    textDecoration: "none",
    ":hover": {
      textDecoration: "none",
      borderTopColor: tokens.colorNeutralStroke1Pressed,
      borderRightColor: tokens.colorNeutralStroke1Pressed,
      borderBottomColor: tokens.colorNeutralStroke1Pressed,
      borderLeftColor: tokens.colorNeutralStroke1Pressed,
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
  },
  label: {
    fontSize: tokens.fontSizeBase100,
    lineHeight: tokens.lineHeightBase100,
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
  value: {
    fontSize: tokens.fontSizeBase600,
    lineHeight: tokens.lineHeightBase600,
    fontWeight: tokens.fontWeightSemibold,
    fontVariantNumeric: "tabular-nums",
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  suffix: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground3,
    marginInlineStart: "4px",
  },
  caption: {
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
});

export interface InfoCardProps {
  /** What the number counts. */
  label: string;
  /** The number (or node), large. */
  value: ReactNode;
  /** A smaller unit shown after the value, e.g. `%` or `ms`. */
  suffix?: ReactNode;
  /** A muted line under the value. */
  caption?: ReactNode;
  /** Colour of the value, e.g. a status foreground. */
  accent?: string;
  /** Where the card leads; makes it a link. */
  to?: string;
}

/** The one info/metric card used across the app: a label above a large number. */
export function InfoCard({ label, value, suffix, caption, accent, to }: InfoCardProps) {
  const styles = useInfoStyles();
  const content = (
    <>
      <Text className={styles.label}>{label}</Text>
      <Text className={styles.value} style={accent ? { color: accent } : undefined}>
        {value}
        {suffix != null ? <span className={styles.suffix}>{suffix}</span> : null}
      </Text>
      {caption != null ? <Text className={styles.caption}>{caption}</Text> : null}
    </>
  );
  if (to) {
    return (
      <UiLink to={to} className={`${styles.card} ${styles.link}`}>
        {content}
      </UiLink>
    );
  }
  return <div className={styles.card}>{content}</div>;
}

/** A responsive grid of `InfoCard`s. */
export function InfoGrid({ children }: { children: ReactNode }) {
  const styles = useInfoStyles();
  return <div className={styles.grid}>{children}</div>;
}

// ── user handle ─────────────────────────────────────────────────────────────

/** A user's handle, with their nickname in a tooltip when they have one. */
export function UserHandle({
  handle,
  nickname,
  className,
  style,
}: {
  handle: string;
  nickname?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  if (nickname) {
    return (
      <Tooltip content={nickname} relationship="label">
        <span className={className} style={style}>
          {handle}
        </span>
      </Tooltip>
    );
  }
  return (
    <span className={className} style={style}>
      {handle}
    </span>
  );
}
