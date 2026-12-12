// The dashboard: the numbers that matter at a glance, each one a link to
// the page where it comes from, then the site's announcements, the
// background tasks (staff), and the request heatmaps. Staff see the
// platform, a role-group admin their groups, a member their own usage.

import { Badge, Text, makeStyles, tokens } from "@fluentui/react-components";
import { ErrorCircleRegular } from "@fluentui/react-icons";
import {
  Metric,
  MetricGrid,
  MetricSuffix,
  SectionTitle,
} from "@siiway/ui-react";
import { useTranslation } from "react-i18next";
import { useFormatNumber } from "../lib/formatNumber";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type { GroupStats, HeatmapBundle, Stats, SystemInfo } from "../api/types";
import { ErrorText, Loading, PageHeader, formatDate, useAsync } from "../components/ui";
import { AnnouncementsPanel } from "../components/Announcements";
import { Heatmap } from "../components/Heatmap";

const useTaskStyles = makeStyles({
  // The library's Metric is a link and leaves the underline on; a tile
  // isn't underlined text, it's a card that leads somewhere.
  // The library's Metric is a link and leaves the underline on; a tile
  // isn't underlined text, it's a card that leads somewhere.
  page: {
    "& a": { textDecoration: "none" },
    "& a:hover": { textDecoration: "none" },
  },
  list: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))",
    gap: "8px",
  },
  task: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "8px 12px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: tokens.colorNeutralBackground1,
  },
  taskText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "1px" },
  taskMeta: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  taskError: { color: tokens.colorStatusDangerForeground1 },
  section: { marginTop: "20px" },
  footer: {
    marginTop: "24px",
    textAlign: "center",
    color: tokens.colorNeutralForeground4,
    fontSize: tokens.fontSizeBase200,
  },
});

function HeatmapSection() {
  const { t } = useTranslation();
  const bundle = useAsync<HeatmapBundle>(() => api.get("/api/usage/heatmap"));
  const styles = useTaskStyles();

  if (bundle.loading) return <Loading />;
  if (bundle.error) return <ErrorText error={bundle.error} />;
  if (!bundle.data) return null;

  return (
    <div className={styles.section}>
      {bundle.data.site ? (
        <Heatmap data={bundle.data.site} title={t("heatmap.siteTitle")} />
      ) : null}
      <Heatmap data={bundle.data.personal} title={t("heatmap.personalTitle")} />
    </div>
  );
}

interface MyUsage {
  requests: number;
  tokens: number;
  token_count: number;
}

// The number tiles, each linking to its page. A tile is a way in as much as
// a figure: "3 keys with errors" should lead to the keys.

function MyUsageMetrics({ usage }: { usage: MyUsage | null }) {
  const { t } = useTranslation();
  const fmt = useFormatNumber();
  if (!usage) return null;
  return (
    <MetricGrid columns={3}>
      <Metric to="/logs" label={t("dashboard.myRequests")} value={fmt(usage.requests)} />
      <Metric to="/logs" label={t("dashboard.myTokens")} value={fmt(usage.tokens)} />
      <Metric to="/token" label={t("dashboard.myApiKeys")} value={usage.token_count} />
    </MetricGrid>
  );
}

function MemberDashboard() {
  const styles = useTaskStyles();
  const { t } = useTranslation();
  const usage = useAsync<MyUsage>(() => api.get("/api/me/usage"));

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("dashboard.title")}
        subtitle={t("dashboard.subtitleMember")}
        onRefresh={usage.reload}
        refreshing={usage.refreshing}
      />
      <AnnouncementsPanel />
      {usage.loading ? (
        <Loading />
      ) : usage.error ? (
        <ErrorText error={usage.error} />
      ) : (
        <MyUsageMetrics usage={usage.data} />
      )}
      <HeatmapSection />
    </div>
  );
}

function Tasks({ system }: { system: SystemInfo | null }) {
  const { t } = useTranslation();
  const styles = useTaskStyles();
  if (!system || system.tasks.length === 0) return null;
  return (
    <div className={styles.section}>
      <SectionTitle>{t("dashboard.backgroundTasks")}</SectionTitle>
      <div className={styles.list}>
        {system.tasks.map((task) => (
          <div key={task.name} className={styles.task}>
            <div className={styles.taskText}>
              <Text size={300} weight="semibold">
                {task.name}
              </Text>
              <span className={styles.taskMeta}>
                {t("dashboard.taskMeta")
                  .replace("{interval}", String(task.interval_seconds))
                  .replace("{runs}", String(task.runs))
                  .replace("{last}", formatDate(task.last_run))}
                {task.last_error ? (
                  <>
                    {" · "}
                    <span className={styles.taskError}>{task.last_error}</span>
                  </>
                ) : null}
              </span>
            </div>
            <Badge
              size="small"
              appearance="filled"
              color={task.enabled ? "success" : "subtle"}
              icon={task.last_error ? <ErrorCircleRegular /> : undefined}
            >
              {task.enabled ? t("common.enabled") : t("common.disabled")}
            </Badge>
          </div>
        ))}
      </div>
    </div>
  );
}

function StaffDashboard() {
  const { t } = useTranslation();
  const fmt = useFormatNumber();
  const styles = useTaskStyles();
  const stats = useAsync<Stats>(() => api.get("/api/admin/stats"));
  const system = useAsync<SystemInfo>(() => api.get("/api/admin/system"));
  const s = stats.data;

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("dashboard.title")}
        subtitle={t("dashboard.subtitle")}
        onRefresh={() => {
          stats.reload();
          system.reload();
        }}
        refreshing={stats.refreshing || system.refreshing}
      />
      <AnnouncementsPanel />
      {stats.loading ? (
        <Loading />
      ) : stats.error ? (
        <ErrorText error={stats.error} />
      ) : s ? (
        <MetricGrid>
          <Metric to="/providers" label={t("dashboard.providers")} value={s.providers} />
          <Metric
            to="/providers"
            label={t("dashboard.activeKeys")}
            value={
              <>
                {s.active_keys}
                <MetricSuffix>/ {fmt(s.total_keys)}</MetricSuffix>
              </>
            }
          />
          <Metric to="/users" label={t("dashboard.users")} value={s.users} />
          <Metric to="/tokens" label={t("dashboard.voidTokens")} value={fmt(s.tokens)} />
          <Metric to="/stats" label={t("dashboard.successRate24h")} value={<>{s.success_rate_24h}<MetricSuffix>%</MetricSuffix></>} />
          <Metric to="/stats" label={t("dashboard.tokens24h")} value={fmt(s.tokens_24h)} />
          <Metric
            to="/logs"
            label={t("dashboard.avgTtft24h")}
            value={
              s.avg_first_token_ms_24h != null ? (
                <>
                  {Math.round(s.avg_first_token_ms_24h)}
                  <MetricSuffix>ms</MetricSuffix>
                </>
              ) : (
                "—"
              )
            }
          />
          <Metric
            to="/stats"
            label={t("dashboard.avgTokensPerReq24h")}
            value={s.avg_tokens_per_request_24h}
          />
        </MetricGrid>
      ) : null}
      <Tasks system={system.data} />
      <HeatmapSection />
      {system.data ? (
        <div className={styles.footer}>
          {t("nav.brand")} v{system.data.version}
          {system.data.commit ? ` (${system.data.commit})` : ""}
        </div>
      ) : null}
    </div>
  );
}

function GroupAdminDashboard() {
  const styles = useTaskStyles();
  const { t } = useTranslation();
  const fmt = useFormatNumber();
  const { managedGroupNames } = useAuth();
  // No group_ids: the backend uses the caller's managed set, so a role-group
  // admin can't widen the view by tampering with the query.
  const stats = useAsync<GroupStats>(() => api.get("/api/admin/role-groups/stats"));
  const usage = useAsync<MyUsage>(() => api.get("/api/me/usage"));

  return (
    <div className={styles.page}>
      <PageHeader
        title={t("dashboard.title")}
        subtitle={t("dashboard.subtitleGroupAdmin").replace("{groups}", managedGroupNames.join(", "))}
        onRefresh={() => {
          stats.reload();
          usage.reload();
        }}
        refreshing={stats.refreshing}
      />
      <AnnouncementsPanel />
      {stats.loading ? (
        <Loading />
      ) : stats.error ? (
        <ErrorText error={stats.error} />
      ) : stats.data ? (
        <MetricGrid columns={3}>
          <Metric to="/users" label={t("dashboard.groupMembers")} value={fmt(stats.data.users)} />
          <Metric to="/tokens" label={t("dashboard.groupTokens")} value={fmt(stats.data.tokens)} />
          <Metric
            to="/logs"
            label={t("dashboard.requests24h")}
            value={fmt(stats.data.requests_24h)}
          />
          <Metric
            to="/logs"
            label={t("dashboard.tokens24h")}
            value={fmt(stats.data.tokens_24h)}
          />
          <Metric
            to="/stats"
            label={t("dashboard.successRate24h")}
            value={<>{stats.data.success_rate_24h}<MetricSuffix>%</MetricSuffix></>}
          />
        </MetricGrid>
      ) : null}
      {usage.data ? <MyUsageMetrics usage={usage.data} /> : null}
      <HeatmapSection />
    </div>
  );
}

export function Dashboard() {
  const { isStaff, isRoleGroupAdmin } = useAuth();
  if (isStaff) return <StaffDashboard />;
  if (isRoleGroupAdmin) return <GroupAdminDashboard />;
  return <MemberDashboard />;
}
