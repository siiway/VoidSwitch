import {
  Badge,
  Button,
  Dropdown,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ChatRegular,
  CheckmarkCircleRegular,
  DataUsageRegular,
  DocumentBulletListRegular,
  ShieldTaskRegular,
  PeopleListRegular,
  SignOutRegular,
  ProhibitedRegular,
} from "@fluentui/react-icons";
import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { OWNER_ROLES } from "../auth/constants";
import type { Role, User } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import {
  DataTable,
  EmptyState,
  ErrorText,
  Loading,
  MultiSelectFilter,
  PageHeader,
  SearchSelect,
  formatDate,
  useAsync,
  useNotify,
  useRowClasses,
  ColumnOptions,
  ColumnResizeHandle,
  useRowActionsMenu,
  type RowAction,
  columnTableStyle,
  nextSort,
  visibleColumns,
  useColumnReorder,
  type ColumnLayout,
  type LayoutColumn,
  type ListSort,
  actionColumnWidth,
} from "../components/ui";
import { queryEnum, queryStrings, useQuerySearch, useQueryState } from "../lib/queryState";
import { ChatPolicyOverlay } from "../components/ChatPolicyOverlay";
import { usePreference } from "../lib/prefs";

const useStyles = makeStyles({
  sortHeader: {
    appearance: "none",
    border: "none",
    background: "none",
    padding: 0,
    maxWidth: "100%",
    font: "inherit",
    color: "inherit",
    cursor: "pointer",
    textAlign: "left",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    ":hover": { color: tokens.colorBrandForegroundLink },
  },
});

const ASSIGNABLE_ROLES: Role[] = ["admin", "member"];
// Owner tier reused from the shared role constants (see src/auth/constants.ts).
const OWNER_TIER = OWNER_ROLES;
const ROLE_RANK: Record<Role, number> = { member: 1, admin: 2, "co-owner": 3, owner: 3 };

export function Users() {
  const styles = useStyles();
  const rowClasses = useRowClasses();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const navigate = useNavigate();
  const [policyFor, setPolicyFor] = useState<User | null>(null);
  const {
    user: me,
    isOwner,
    isStaff,
    isRoleGroupAdmin,
    managedGroupIds,
    managedGroupNames,
  } = useAuth();
  const users = useAsync<User[]>(() => api.get("/api/admin/users"));
  // The filters are in the URL, so a filtered view can be reloaded and shared.
  const searchState = useQuerySearch("q");
  const userSearch = searchState.search;
  const [userFilterRolesList, setUserFilterRolesList] = useQueryState("role", [], queryStrings);
  const userFilterRoles = useMemo(() => new Set(userFilterRolesList), [userFilterRolesList]);
  const [userFilterStatus, setUserFilterStatus] = useQueryState(
    "status",
    "",
    queryEnum(["enabled", "disabled"] as const, ""),
  );
  // Group filter for the role-group-admin view. Ignored when the caller is
  // staff (they see everyone, no group scoping happens on the frontend). See
  // CONTEXT.md § "Role groups" for the model.
  const [groupFiltersList, setGroupFiltersList] = useQueryState("group", [], queryStrings);
  const groupFilters = useMemo(() => new Set(groupFiltersList), [groupFiltersList]);

  const setUserFilterRoles = (next: Set<string>) => setUserFilterRolesList([...next]);

  const filteredUsers = useMemo(() => {
    if (!users.data) return [];
    let result = users.data;
    const s = userSearch.trim().toLowerCase();
    if (s) {
      result = result.filter(
        (u) =>
          (u.name ?? "").toLowerCase().includes(s) ||
          (u.username ?? "").toLowerCase().includes(s) ||
          (u.email ?? "").toLowerCase().includes(s) ||
          (u.sub ?? "").toLowerCase().includes(s) ||
          String(u.id).includes(s),
      );
    }
    if (userFilterRoles.size > 0) {
      result = result.filter((u) => userFilterRoles.has(u.role));
    }
    if (userFilterStatus) {
      result = result.filter((u) =>
        userFilterStatus === "enabled" ? u.enabled : !u.enabled,
      );
    }
    // Client-side "narrow to one of my groups" filter for role-group admins.
    // The backend already scopes to the union of managed groups; the dropdown
    // simply lets an admin zoom into one group at a time.
    if (isRoleGroupAdmin && groupFilters.size > 0) {
      const ids = [...groupFilters].map(Number).filter((n) => !Number.isNaN(n));
      result = result.filter((u) =>
        (u.visible_via_group_ids ?? []).some((gid) => ids.includes(gid)),
      );
    }
    return result;
  }, [
    users.data,
    userSearch,
    userFilterRoles,
    userFilterStatus,
    isRoleGroupAdmin,
    groupFilters,
  ]);

  // Client-side column sort: the list endpoint returns every visible user
  // ordered by id, so ordering by any column is a plain in-memory sort.
  const [sort, setSort] = useState<ListSort | undefined>(undefined);
  const sortedUsers = useMemo(() => {
    if (!sort) return filteredUsers;
    const dir = sort.direction === "asc" ? 1 : -1;
    const byId = (u: User) => u.id;
    const value = (u: User): string | number => {
      switch (sort.id) {
        case "user":
          return `${u.username || u.sub || u.name}#${u.id}`.toLowerCase();
        case "nickname":
          return (u.name ?? "").toLowerCase();
        case "email":
          return (u.email ?? "").toLowerCase();
        case "role":
          return u.role;
        case "prism_role":
          return u.prism_role ?? "";
        case "status":
          return u.enabled ? 1 : 0;
        case "last_login":
          return u.last_login_at ? new Date(u.last_login_at).getTime() : 0;
        default:
          return byId(u);
      }
    };
    return [...filteredUsers].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.id - b.id;
    });
  }, [filteredUsers, sort]);

  const allRoles = useMemo(() => {
    const roles = new Set<string>();
    (users.data ?? []).forEach((u) => roles.add(u.role));
    return [...roles].sort();
  }, [users.data]);

  async function setRole(u: User, role: Role) {
    try {
      await api.patch(`/api/admin/users/${u.id}`, { role });
      notify(t("users.roleUpdated" as TK), `${u.username ?? u.sub}#${u.id} → ${role}`, "success");
      users.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function toggle(u: User) {
    try {
      await api.patch(`/api/admin/users/${u.id}`, { enabled: !u.enabled });
      users.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function forceLogout(u: User) {
    try {
      await api.post(`/api/admin/users/${u.id}/force-logout`);
      users.reload();
      notify(t("users.forceLogoutDone" as TK), `${u.username ?? u.sub}#${u.id}`, "success");
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  // Role-group-admin specific view knobs: hide the platform role column
  // (they may not see it per spec, "无法查看角色，但能查看团队角色"), hide the
  // enable/disable action (owner-only anyway), keep force-logout with extra
  // disable rules the backend also enforces.
  const showRoleColumn = !isRoleGroupAdmin || isStaff;
  const showEnableAction = isOwner || isStaff;

  // Columns are the viewer's own choice (order, visibility, widths), kept for
  // this browser: an operator watching one field can hide the rest, and a
  // role-group admin never sees the platform role column at all.
  const [layout, setLayout] = usePreference<ColumnLayout>("users.table.layout", {});
  const columns = useMemo<LayoutColumn[]>(() => {
    const all: LayoutColumn[] = [
      { id: "user", label: t("users.user" as TK), width: 220, required: true },
      { id: "nickname", label: t("users.nickname" as TK), width: 180 },
      { id: "email", label: t("users.email" as TK), width: 220 },
      ...(showRoleColumn
        ? [{ id: "role", label: t("users.role" as TK), width: 140 }]
        : []),
      { id: "prism_role", label: t("users.prismRole" as TK), width: 180 },
      { id: "status", label: t("users.status" as TK), width: 110 },
      { id: "last_login", label: t("users.lastLogin" as TK), width: 170 },
      { id: "actions", label: t("users.actions" as TK), width: actionColumnWidth(6), required: true },
    ];
    return all;
  }, [t, showRoleColumn]);
  const shownColumns = useMemo(() => visibleColumns(columns, layout), [columns, layout]);
  const reorderColumn = useColumnReorder(columns, layout, setLayout);

  return (
    <div>
      <PageHeader
        title={t("users.title" as TK)}
        subtitle={t("users.subtitle" as TK)}
        onRefresh={users.reload}
      />
      {/* Hint bar: only shown to a *pure* role-group admin (isRoleGroupAdmin
          is already gated on !isStaff), so a staff user with adminship on the
          side never sees the "you administer …" bar — their view is the full
          platform view. */}
      {isRoleGroupAdmin && managedGroupNames.length > 0 && (
        <MessageBar intent="info" style={{ marginBottom: 12 }}>
          <MessageBarBody>
            {t("users.roleGroupAdminHint" as TK).replace(
              "{groups}",
              managedGroupNames.join(", "),
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      {users.loading ? (
        <Loading />
      ) : users.error ? (
        <ErrorText error={users.error} />
      ) : (
        <>
          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <Input
              placeholder={t("users.userFilterSearch" as TK)}
              style={{ flex: "1 1 240px", minWidth: 200 }}
              {...searchState.inputProps}
            />
            {showRoleColumn && (
              <MultiSelectFilter
                ariaLabel={t("users.userFilterAllRoles" as TK)}
                placeholder={t("users.userFilterAllRoles" as TK)}
                clearLabel={t("common.clearSelection" as TK)}
                options={allRoles.map((role) => ({
                  value: role,
                  label: role,
                }))}
                selected={userFilterRoles}
                onChange={setUserFilterRoles}
                minWidth={130}
              />
            )}
            <Dropdown
              aria-label={t("users.userFilterAllStatus" as TK)}
              style={{ minWidth: 130 }}
              clearable
              placeholder={t("users.userFilterAllStatus" as TK)}
              value={
                userFilterStatus === "enabled"
                  ? t("users.userFilterEnabled" as TK)
                  : userFilterStatus === "disabled"
                    ? t("users.userFilterDisabled" as TK)
                    : t("users.userFilterAllStatus" as TK)
              }
              selectedOptions={userFilterStatus ? [userFilterStatus] : []}
              onOptionSelect={(_, d) =>
                setUserFilterStatus(d.optionValue === "all" ? "" : (d.optionValue ?? ""))
              }
            >
              <Option value="all" text={t("users.userFilterAllStatus" as TK)}>
                {t("users.userFilterAllStatus" as TK)}
              </Option>
              <Option value="enabled" text={t("users.userFilterEnabled" as TK)}>
                {t("users.userFilterEnabled" as TK)}
              </Option>
              <Option value="disabled" text={t("users.userFilterDisabled" as TK)}>
                {t("users.userFilterDisabled" as TK)}
              </Option>
            </Dropdown>
            {isRoleGroupAdmin && managedGroupIds.length > 1 && (
              // Only surface the "narrow to one group" picker when there's more
              // than one group to choose from — a single-group admin's view is
              // already unambiguous. Groups are user-generated and can grow, so
              // this is a searchable multi-select.
              <div style={{ minWidth: 180 }}>
                <SearchSelect
                  multiple
                  label={t("users.groupFilterAll" as TK)}
                  value={groupFiltersList}
                  onChange={setGroupFiltersList}
                  options={managedGroupIds.map((gid, idx) => ({
                    value: String(gid),
                    label: managedGroupNames[idx] ?? String(gid),
                  }))}
                  empty={t("users.groupFilterAll" as TK)}
                  noMatch={t("common.noMatch" as TK)}
                />
              </div>
            )}
            {(userSearch ||
              userFilterRolesList.length > 0 ||
              userFilterStatus ||
              groupFiltersList.length > 0) && (
              <Button
                size="small"
                appearance="subtle"
                onClick={() => {
                  searchState.clear();
                  setUserFilterRolesList([]);
                  setUserFilterStatus("");
                  setGroupFiltersList([]);
                }}
              >
                {t("common.clearFilters" as TK)}
              </Button>
            )}
            <ColumnOptions columns={columns} value={layout} onChange={setLayout} />
          </div>
          {filteredUsers.length === 0 ? (
            <EmptyState icon={<PeopleListRegular />} title={t(((users.data ?? []).length ? "common.emptyResults" : "users.emptyTitle") as TK)} description={t(((users.data ?? []).length ? "common.emptyResultsDesc" : "users.emptyDesc") as TK)} />
          ) : <DataTable ariaLabel={t("users.title" as TK)} style={columnTableStyle(shownColumns)}>
          <TableHeader>
            <TableRow>
              {shownColumns.map((column) => (
                <TableHeaderCell
                  key={column.id}
                  {...reorderColumn(column.id)}
                  data-column-id={column.id}
                  title={column.label}
                  style={{
                    width: column.width,
                    position: "relative",
                    paddingInlineEnd: 18,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    textAlign: column.id === "actions" ? "end" : undefined,
                  }}
                >
                  {column.id === "actions" ? (
                    column.label
                  ) : (
                    <button
                      type="button"
                      className={styles.sortHeader}
                      style={{ maxWidth: "100%" }}
                      onClick={() => setSort(nextSort(sort, column.id))}
                    >
                      {column.label}
                      {sort?.id === column.id ? (sort.direction === "asc" ? " ↑" : " ↓") : null}
                    </button>
                  )}
                  <ColumnResizeHandle
                    label={column.label}
                    width={column.width}
                    onChange={(width) =>
                      setLayout((current) => {
                        const widths = { ...current.widths };
                        if (width == null) delete widths[column.id];
                        else widths[column.id] = width;
                        return { ...current, widths };
                      })
                    }
                  />
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedUsers.map((u) => {
              // Right-click on the row offers the same actions as the 操作
              // column, without hunting for the icon buttons.
              const rowActions: RowAction[] = [
                { id: "logs", label: t("users.requestLogs" as TK), icon: <DocumentBulletListRegular />, onRun: () => navigate(`/logs?user_sub=${encodeURIComponent(u.sub)}`) },
                { id: "audit", label: t("users.auditLogs" as TK), icon: <ShieldTaskRegular />, disabled: !isStaff, onRun: () => navigate(`/audit?actor=${encodeURIComponent(u.sub)}`) },
                ...(isOwner ? [{ id: "chat", label: t("users.reviewChat" as TK), icon: <ChatRegular />, onRun: () => navigate(`/chat?user_id=${u.id}`) }] : []),
                ...(isStaff ? [{ id: "policy", label: t("chatPolicy.open" as TK), icon: <DataUsageRegular />, onRun: () => setPolicyFor(u) }] : []),
                {
                  id: "logout",
                  label: t("users.forceLogout" as TK),
                  icon: <SignOutRegular />,
                  disabled:
                    u.id === me?.id ||
                    !me ||
                    (isStaff && ROLE_RANK[me.role] <= ROLE_RANK[u.role]) ||
                    (isRoleGroupAdmin && OWNER_TIER.has(u.role)) ||
                    (isRoleGroupAdmin && u.role === "admin"),
                  onRun: () => void forceLogout(u),
                },
                {
                  id: "toggle",
                  label: u.enabled ? t("common.disable" as TK) : t("common.enable" as TK),
                  icon: u.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />,
                  disabled: u.id === me?.id || !isOwner || (u.enabled && OWNER_TIER.has(u.role)),
                  onRun: () => void toggle(u),
                },
              ];
              const { onContextMenu } = useRowActionsMenu(rowActions);
              const cells: Record<string, React.ReactNode> = {
                user: <Tooltip content={u.name ?? u.username ?? u.sub ?? ""} relationship="description">
                  <span style={{ whiteSpace: "nowrap" }}>
                    <span>{u.username || u.sub || u.name}</span>
                    <span style={{ color: tokens.colorNeutralForeground3 }}>
                      #{u.id}
                    </span>
                  </span>
                </Tooltip>,
                nickname: <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {u.name ?? "—"}
                </span>,
                email: <span style={{ color: tokens.colorNeutralForeground3 }}>
                  {u.email ?? "—"}
                </span>,
                role: isOwner && !OWNER_TIER.has(u.role) && u.id !== me?.id ? (
                  <Dropdown
                    value={u.role}
                    selectedOptions={[u.role]}
                    onOptionSelect={(_, d) =>
                      d.optionValue && setRole(u, d.optionValue as Role)
                    }
                    style={{ minWidth: 120 }}
                  >
                    {ASSIGNABLE_ROLES.map((r) => (
                      <Option key={r} value={r}>
                        {r}
                      </Option>
                    ))}
                  </Dropdown>
                ) : (
                  <Badge
                    appearance="tint"
                    color={OWNER_TIER.has(u.role) ? "brand" : undefined}
                  >
                    {u.role}
                  </Badge>
                ),
                prism_role: <span style={{ color: tokens.colorNeutralForeground3 }}>
                  {u.prism_role ? (
                    <>
                      {u.prism_role}
                      {u.role === "admin" && u.prism_role !== "admin" ? (
                        <Badge
                          appearance="outline"
                          size="small"
                          style={{ marginLeft: 6 }}
                        >
                          {t("common.localOverride" as TK)}
                        </Badge>
                      ) : null}
                    </>
                  ) : u.role_group_names && u.role_group_names.length > 0 ? (
                    // Not in the main team: show the role group(s) that grant
                    // access. For a role-group-admin viewer the backend has
                    // already filtered ``role_group_names`` to the caller's
                    // managed intersection, so we render them as inline chips
                    // (the "visible via X, Y" hint requested in Q4). Staff
                    // callers see the full list, still rendered as chips for
                    // visual parity.
                    <span
                      style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}
                      aria-label={t("users.visibleVia" as TK)}
                    >
                      {u.role_group_names.map((name) => (
                        <Tooltip
                          key={name}
                          content={
                            u.team_ids && u.team_ids.length > 0
                              ? t("users.teamsTooltip" as TK).replace(
                                  "{ids}",
                                  u.team_ids.join(", "),
                                )
                              : t("users.noTeamInfo" as TK)
                          }
                          relationship="label"
                        >
                          <Badge appearance="outline" size="small">
                            {name}
                          </Badge>
                        </Tooltip>
                      ))}
                    </span>
                  ) : (
                    "—"
                  )}
                </span>,
                status: <Badge
                  color={u.enabled ? "success" : "danger"}
                  appearance="filled"
                >
                  {u.enabled ? t("common.active" as TK) : t("common.disabled" as TK)}
                </Badge>,
                last_login: <span style={{ color: tokens.colorNeutralForeground3 }}>
                  {formatDate(u.last_login_at)}
                </span>,
                actions: <div style={{ display: "flex", gap: 2, justifyContent: "flex-end" }}>
                  <Tooltip content={t("users.requestLogs" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DocumentBulletListRegular />}
                      onClick={() => navigate(`/logs?user_sub=${encodeURIComponent(u.sub)}`)}
                      aria-label={t("users.requestLogs" as TK)}
                    />
                  </Tooltip>
                  {/* Audit page reads the same actor param through its legacy
                      filter path; only staff can see the audit trail. */}
                  <Tooltip content={t("users.auditLogs" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<ShieldTaskRegular />}
                      disabled={!isStaff}
                      onClick={() => navigate(`/audit?actor=${encodeURIComponent(u.sub)}`)}
                      aria-label={t("users.auditLogs" as TK)}
                    />
                  </Tooltip>
                  {isOwner && (
                    <Tooltip content={t("users.reviewChat" as TK)} relationship="label">
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<ChatRegular />}
                        onClick={() => navigate(`/chat?user_id=${u.id}`)}
                        aria-label={t("users.reviewChat" as TK)}
                      />
                    </Tooltip>
                  )}
                  {isStaff && (
                    <Tooltip content={t("chatPolicy.open" as TK)} relationship="label">
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<DataUsageRegular />}
                        onClick={() => setPolicyFor(u)}
                        aria-label={t("chatPolicy.open" as TK)}
                      />
                    </Tooltip>
                  )}
                  <Tooltip content={t("users.forceLogout" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<SignOutRegular />}
                      // Staff must rank strictly above target. Role-group
                      // admin (non-staff) can bounce a member of their group
                      // as long as the target isn't staff / another admin of
                      // a shared group — the backend enforces the "shared
                      // admin" case; the frontend catches the easy ones.
                      disabled={
                        u.id === me?.id ||
                        !me ||
                        (isStaff && ROLE_RANK[me.role] <= ROLE_RANK[u.role]) ||
                        (isRoleGroupAdmin && OWNER_TIER.has(u.role)) ||
                        (isRoleGroupAdmin && u.role === "admin")
                      }
                      onClick={() => forceLogout(u)}
                      aria-label={t("users.forceLogout" as TK)}
                    />
                  </Tooltip>
                  {showEnableAction && (
                    <Tooltip
                      content={
                        u.enabled
                          ? t("common.disable" as TK)
                          : t("common.enable" as TK)
                      }
                      relationship="label"
                    >
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={
                          u.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />
                        }
                        disabled={
                          u.id === me?.id ||
                          !isOwner ||
                          // Same-tier peers (owner/co-owner) can't disable each other.
                          (u.enabled && OWNER_TIER.has(u.role))
                        }
                        onClick={() => toggle(u)}
                        aria-label={
                          u.enabled
                            ? t("common.disable" as TK)
                            : t("common.enable" as TK)
                        }
                      />
                    </Tooltip>
                  )}
                </div>,
              };
              return (
                <TableRow
                  key={u.id}
                  className={!u.enabled ? rowClasses.disabled : undefined}
                  onContextMenu={(e: ReactMouseEvent) => onContextMenu(e)}
                >
                  {shownColumns.map((column) => (
                    <TableCell
                      key={column.id}
                      data-column-id={column.id}
                      style={{ width: column.width, maxWidth: column.width }}
                    >
                      {cells[column.id]}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
          </DataTable>}
        </>
      )}
      <ChatPolicyOverlay
        open={policyFor !== null}
        kind="users"
        id={policyFor?.id ?? 0}
        title={t("chatPolicy.userTitle" as TK).replace(
          "{name}",
          policyFor?.username || policyFor?.sub || String(policyFor?.id ?? ""),
        )}
        readOnly={!isOwner && policyFor !== null && OWNER_TIER.has(policyFor.role)}
        onClose={() => setPolicyFor(null)}
        onSaved={() => users.reload()}
      />
    </div>
  );
}
