// The heading of a page: its title, a line under it, and its actions. The
// refresh button beside the title is VoidSwitch's own — it spins while the
// page reloads, and is the target of the R shortcut.
//
//   <PageHeader title={t("logs.title")} subtitle={…} onRefresh={logs.reload}
//               refreshing={logs.refreshing} action={<Button>Add…</Button>} />

import { Button, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowSyncRegular } from "@fluentui/react-icons";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader as UiPageHeader } from "@siiway/ui-react";
import { shortcutHint } from "../../lib/useShortcuts";

const useStyles = makeStyles({
  // Refresh sits right after the title, as part of the heading rather than
  // over with the page's actions: it belongs to the title's data.
  titleRow: { display: "flex", alignItems: "center", gap: "4px", minWidth: 0 },
  refresh: { color: tokens.colorNeutralForeground3 },
  spin: {
    animationName: { from: { transform: "rotate(0deg)" }, to: { transform: "rotate(360deg)" } },
    animationDuration: "0.7s",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
});

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** The page's main action, at the end of the row. */
  action?: ReactNode;
  /** Reloads the page's data; shows the refresh button beside the title. */
  onRefresh?: () => void;
  /** Keeps the refresh icon spinning while a reload is in flight. */
  refreshing?: boolean;
  /** More controls beside the title (before the refresh button). */
  extraActions?: ReactNode;
  /** The browser tab's title, when `title` isn't plain text. */
  tabTitle?: string;
}

export function PageHeader({
  title,
  subtitle,
  action,
  onRefresh,
  refreshing,
  extraActions,
  tabTitle,
}: PageHeaderProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  // A click spins for a moment even when the reload is instant.
  const [clicked, setClicked] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const spin = clicked || !!refreshing;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleRefresh = useCallback(() => {
    if (!onRefresh) return;
    setClicked(true);
    onRefresh();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setClicked(false), 700);
  }, [onRefresh]);

  const heading = (
    <div className={styles.titleRow}>
      {title}
      {extraActions}
      {onRefresh ? (
        <Tooltip
          content={shortcutHint(t("common.refresh"), t("common.shortcutRefresh"))}
          relationship="label"
        >
          <Button
            size="small"
            appearance="subtle"
            className={styles.refresh}
            // The same icon throughout, spinning or not, so the button
            // doesn't change width when a reload starts.
            icon={<ArrowSyncRegular className={spin ? styles.spin : undefined} />}
            onClick={handleRefresh}
            aria-label={t("common.refresh")}
            data-shortcut="refresh"
          />
        </Tooltip>
      ) : null}
    </div>
  );

  return (
    <UiPageHeader
      title={heading}
      subtitle={subtitle}
      actions={action}
      tabTitle={tabTitle ?? (typeof title === "string" ? title : undefined)}
      style={{ marginBottom: "16px" }}
    />
  );
}
