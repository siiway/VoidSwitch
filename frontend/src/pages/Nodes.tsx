import {
  Badge,
  Button,
  Dropdown,
  Input,
  Option,
  SpinButton,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Textarea,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  CheckmarkCircleRegular,
  CloudOffRegular,
  CloudRegular,
  DeleteRegular,
  EditRegular,
  PinRegular,
  PinOffRegular,
  ProhibitedRegular,
  PulseRegular,
} from "@fluentui/react-icons";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { Translations } from "../i18n/locales/en";
import { api } from "../api/client";
import { useSiteConfig } from "../site/SiteConfigContext";
import { useAuth } from "../auth/AuthContext";
import type { Node, NodeGroup, NodeGroupMember, NodeHealth, NodeHealthSample, NodeProbe } from "../api/types";
import {
  Field,
DataTable,
  ErrorText,
  FormOverlay,
  Loading,
  PageHeader,
  SearchSelect,
  ColumnOptions,
  ColumnResizeHandle,
  columnTableStyle,
  visibleColumns,
  nextSort,
  useColumnReorder,
  useRowActionsMenu,
  type RowAction,
  type ColumnLayout,
  type LayoutColumn,
  type ListSort,
  StatusBadge,
  formatDate,
  useAsync,
  useConfirm,
  useNotify,
  useRowClasses,
  actionColumnWidth,
} from "../components/ui";
import { EmptyState } from "../components/ui";
import { queryEnum, useQuerySearch, useQueryState } from "../lib/queryState";
import { useOverlayMode, usePreference } from "../lib/prefs";

type TK = keyof Translations;

function redactUrl(url: string): string {
  if (!url) return "(direct)";
  // Hide userinfo (user:pass@) and agent tokens (?token=… / #token=…) so the
  // table, tooltips and confirmations never display a credential.
  return url
    .replace(/\/\/[^\/@]+@/, "//***:***@")
    .replace(/([?&#](?:token|key|password|pass|secret|auth)=)[^&#]+/gi, "$1***");
}

const COLLAPSED_KEY = "voidswitch.nodes.collapsedGroups";

type HealthWindow = "30m" | "1h" | "3h" | "12h" | "1d" | "3d" | "7d";
const HEALTH_WINDOWS: HealthWindow[] = ["30m", "1h", "3h", "12h", "1d", "3d", "7d"];

function loadCollapsed(): Set<number> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (raw == null) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is number => typeof x === "number"));
  } catch {
    return new Set();
  }
}

function persistCollapsed(set: Set<number>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

// NodeTrend is the tiny latency sparkline the Health page used to render: one
// bar per sample, green for success and red for failure. It lives on the Nodes
// row now that the Health page is gone.
function NodeTrend({ samples }: { samples: NodeHealthSample[] }) {
  const recent = samples.slice(-24);
  if (recent.length === 0) {
    return <span style={{ color: tokens.colorNeutralForeground3 }}>—</span>;
  }
  const max = Math.max(1, ...recent.map((s) => s.latency_ms ?? 0));
  return (
    <div style={{ display: "flex", height: 22, alignItems: "flex-end", gap: 2 }}>
      {recent.map((sample, index) => (
        <span
          key={`${sample.ts}-${index}`}
          title={`${sample.latency_ms ?? 0} ms`}
          style={{
            width: 4,
            minHeight: 2,
            height: `${Math.max(8, ((sample.latency_ms ?? 0) / max) * 100)}%`,
            background: sample.success
              ? tokens.colorPaletteGreenBackground3
              : tokens.colorPaletteRedBackground3,
            borderRadius: 1,
          }}
        />
      ))}
    </div>
  );
}

export function Nodes() {
  const rowClasses = useRowClasses();
  const { t } = useTranslation();
  const notify = useNotify();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { isOwner } = useAuth();
  const { config } = useSiteConfig();
  const nodes = useAsync<Node[]>(() => api.get("/api/admin/nodes"));
  const groups = useAsync<NodeGroup[]>(() => api.get("/api/admin/node-groups"));

  // Node health moved here from the retired Health page: score, EWMA latency and
  // the probe history trend, over a selectable window.
  const [healthWindow, setHealthWindow] = useState<HealthWindow>("1d");
  const health = useAsync<{ tab: string; nodes?: NodeHealth[] }>(
    () => api.get("/api/health", { tab: "nodes", window: healthWindow }),
    [healthWindow],
  );
  const healthById = useMemo(() => {
    const map = new Map<number, NodeHealth>();
    for (const h of health.data?.nodes ?? []) map.set(h.id, h);
    return map;
  }, [health.data]);

  // ---- Add nodes ----
  const [bulk, setBulk] = useState("");
  const [adding, setAdding] = useState(false);

  // ---- Edit node ----
  const [editing, setEditing] = useState<Node | null>(null);
  const [editNote, setEditNote] = useState("");
  const [savingNode, setSavingNode] = useState(false);

  // ---- Node group create/edit ----
  const [groupForm, setGroupForm] = useState<{
    id?: number;
    name: string;
    description: string;
    probe_url: string;
    probe_interval_seconds: number;
  } | null>(null);
  const [savingGroup, setSavingGroup] = useState(false);
  // The values the group overlay opened with, as JSON: the discard prompt only
  // fires when the draft actually differs from what was loaded.
  const [groupBase, setGroupBase] = useState("");

  // ---- Inline members editor ----
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(loadCollapsed);
  const [savingGroupId, setSavingGroupId] = useState<number | null>(null);
  const overlayMode = useOverlayMode();

  // Table filters, kept in the URL so a narrowed node list can be shared. The
  // group list is filtered by the same search text (group name / probe URL).
  const searchState = useQuerySearch("q");
  const nodeSearch = searchState.search;
  const [nodeStatus, setNodeStatus] = useQueryState(
    "status",
    "",
    queryEnum(["enabled", "disabled"] as const, ""),
  );
  // Column layout (order, visibility, widths) is the viewer's own choice,
  // kept per browser like the other table pages.
  const [nodeLayout, setNodeLayout] = usePreference<ColumnLayout>("nodes.table.layout", {});
  const nodeColumns = useMemo<LayoutColumn[]>(() => [
    { id: "id", label: "ID", width: 64, required: true },
    { id: "note", label: t("nodes.note" as TK), width: 180 },
    { id: "url", label: t("nodes.url" as TK), width: 280 },
    { id: "type", label: t("nodes.type" as TK), width: 110 },
    { id: "status", label: t("nodes.status" as TK), width: 120 },
    { id: "fails", label: t("nodes.fails" as TK), width: 80 },
    { id: "latency", label: t("nodes.latency" as TK), width: 110 },
    { id: "health_score", label: t("nodes.healthScore" as TK), width: 110 },
    { id: "health_trend", label: t("nodes.healthTrend" as TK), width: 130 },
    { id: "checked", label: t("nodes.checked" as TK), width: 170 },
    { id: "actions", label: t("nodes.actions" as TK), width: actionColumnWidth(4), required: true },
  ], [t]);
  const shownNodeColumns = useMemo(
    () => visibleColumns(nodeColumns, nodeLayout),
    [nodeColumns, nodeLayout],
  );
  const reorderNodeColumn = useColumnReorder(nodeColumns, nodeLayout, setNodeLayout);
  const [nodeSort, setNodeSort] = useState<ListSort | undefined>(undefined);
  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return (nodes.data ?? []).filter((n) => {
      if (nodeStatus === "enabled" && !n.enabled) return false;
      if (nodeStatus === "disabled" && n.enabled) return false;
      if (!q) return true;
      return [n.note ?? "", n.url, n.type, n.status]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [nodes.data, nodeSearch, nodeStatus]);
  const sortedNodes = useMemo(() => {
    if (!nodeSort) return filteredNodes;
    const dir = nodeSort.direction === "asc" ? 1 : -1;
    const value = (n: Node): string | number => {
      switch (nodeSort.id) {
        case "id":
          return n.id;
        case "note":
          return (n.note ?? "").toLowerCase();
        case "url":
          return n.url.toLowerCase();
        case "type":
          return n.type;
        case "status":
          return n.enabled ? n.status : "disabled";
        case "fails":
          return n.failed_count;
        case "latency":
          return n.latency_ms ?? -1;
        case "health_score":
          return healthById.get(n.id)?.score ?? -1;
        case "checked":
          return n.last_checked_at ? new Date(n.last_checked_at).getTime() : 0;
        default:
          return n.id;
      }
    };
    return [...filteredNodes].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.id - b.id;
    });
  }, [filteredNodes, nodeSort, healthById]);

  const filteredGroups = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return groups.data ?? [];
    return (groups.data ?? []).filter((g) =>
      [g.name, g.description ?? "", g.probe_url ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [groups.data, nodeSearch]);

  function reload() {
    nodes.reload();
    groups.reload();
  }

  async function add() {
    const urls = bulk
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!urls.length) return;
    setAdding(true);
    try {
      const created = await api.post<Node[]>("/api/admin/nodes", {
        urls,
      });
      notify(t("nodes.added" as TK), `${created.length} new`, "success");
      setBulk("");
      nodes.reload();
    } catch (e) {
      notify(
        t("nodes.addFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setAdding(false);
    }
  }

  async function toggle(n: Node) {
    try {
      await api.patch(`/api/admin/nodes/${n.id}`, { enabled: !n.enabled });
      notify(t("nodes.toggled" as TK), undefined, "success");
      reload();
    } catch (e) {
      notify(
        t("nodes.toggleFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  async function probe(n: Node) {
    try {
      const { probe: p } = await api.post<Node & { probe: NodeProbe }>(
        `/api/admin/nodes/${n.id}/probe`,
      );
      const detail = [
        p.status_code != null ? `HTTP ${p.status_code}` : null,
        p.latency_ms != null ? `${Math.round(p.latency_ms)} ms` : null,
        p.error,
      ]
        .filter(Boolean)
        .join(" · ");
      notify(
        p.ok ? t("nodes.probed" as TK) : t("nodes.probeFailed" as TK),
        `${redactUrl(n.url)} → ${redactUrl(p.url)}${detail ? `\n${detail}` : ""}`,
        p.ok ? "success" : "error",
      );
      reload();
    } catch (e) {
      notify(
        t("nodes.probeFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openRename(n: Node) {
    setEditing(n);
    setEditNote(n.note ?? "");
  }

  async function saveNode() {
    if (!editing) return;
    setSavingNode(true);
    try {
      await api.patch(`/api/admin/nodes/${editing.id}`, {
        note: editNote.trim() || null,
      });
      notify(t("nodes.renamed" as TK), editNote.trim() || redactUrl(editing.url), "success");
      setEditing(null);
      reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSavingNode(false);
    }
  }

  async function removeNode(n: Node) {
    const ok = await confirm({
      title: t("nodes.deleteTitle" as TK),
      message: t("nodes.deleteMsg" as TK).replace("{url}", redactUrl(n.url)),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/admin/nodes/${n.id}`);
      notify(t("nodes.deleted" as TK), redactUrl(n.url), "success");
      reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  function openGroupCreate() {
    const draft = {
      name: "",
      description: "",
      probe_url: "",
      probe_interval_seconds: 0,
    };
    setGroupForm(draft);
    setGroupBase(JSON.stringify(draft));
  }

  function openGroupEdit(g: NodeGroup) {
    const draft = {
      id: g.id,
      name: g.name,
      description: g.description ?? "",
      probe_url: g.probe_url ?? "",
      probe_interval_seconds: g.probe_interval_seconds ?? 0,
    };
    setGroupForm(draft);
    setGroupBase(JSON.stringify(draft));
  }

  async function saveGroup() {
    if (!groupForm) return;
    setSavingGroup(true);
    try {
      const body = {
        name: groupForm.name.trim(),
        description: groupForm.description.trim() || null,
        probe_url: groupForm.probe_url.trim() || null,
        probe_interval_seconds: Math.max(0, groupForm.probe_interval_seconds),
      };
      if (groupForm.id) {
        await api.patch(`/api/admin/node-groups/${groupForm.id}`, body);
        notify(t("nodes.groupUpdated" as TK), groupForm.name, "success");
      } else {
        await api.post("/api/admin/node-groups", body);
        notify(t("nodes.groupCreated" as TK), groupForm.name, "success");
      }
      setGroupForm(null);
      groups.reload();
    } catch (e) {
      notify(
        t("common.saveFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSavingGroup(false);
    }
  }

  async function removeGroup(g: NodeGroup) {
    const ok = await confirm({
      title: t("nodes.groupDeleteTitle" as TK),
      message: t("nodes.groupDeleteMsg" as TK).replace("{name}", g.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/admin/node-groups/${g.id}`);
      notify(t("nodes.groupDeleted" as TK), g.name, "success");
      groups.reload();
    } catch (e) {
      notify(
        t("common.deleteFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    }
  }

  // ---- Inline members (immediate-edit) ----

  function setCollapsed(next: Set<number>) {
    setCollapsedIds(next);
    persistCollapsed(next);
  }

  function expandGroup(g: NodeGroup) {
    const next = new Set(collapsedIds);
    next.delete(g.id);
    setCollapsed(next);
  }

  function collapseGroup(g: NodeGroup) {
    const next = new Set(collapsedIds);
    next.add(g.id);
    setCollapsed(next);
  }

  function toggleGroup(g: NodeGroup) {
    if (collapsedIds.has(g.id)) {
      expandGroup(g);
    } else {
      collapseGroup(g);
    }
  }

  function canEditMembers(g: NodeGroup): boolean {
    if (g.is_system) return isOwner;
    return true;
  }

  // The member list is edited directly against the group's live members: every
  // add / remove / pin persists immediately (no draft + save flow).
  function memberBody(m: NodeGroupMember): Record<string, unknown> {
    return { node_id: m.node_id, weight: m.weight, pinned: !!m.pinned };
  }

  async function persistMembers(g: NodeGroup, members: NodeGroupMember[]) {
    if (!canEditMembers(g)) return;
    setSavingGroupId(g.id);
    try {
      await api.put(`/api/admin/node-groups/${g.id}/members`, members.map(memberBody));
      notify(t("nodes.membersSaved" as TK), g.name, "success");
      groups.reload();
    } catch (e) {
      notify(
        t("common.updateFailed" as TK),
        e instanceof Error ? e.message : String(e),
        "error",
      );
    } finally {
      setSavingGroupId(null);
    }
  }

  function nodeInfoOf(m: NodeGroupMember): Node | undefined {
    return (nodes.data ?? []).find((n) => n.id === m.node_id);
  }

  function addNodeMembers(g: NodeGroup, refs: number[]) {
    const members = [...g.members];
    const existing = new Set(g.members.map((m) => m.node_id));
    for (const ref of refs) {
      if (existing.has(ref)) continue;
      members.push({ node_id: ref, pinned: false, weight: 1 });
      existing.add(ref);
    }
    if (members.length !== g.members.length) void persistMembers(g, members);
  }

  function removeMember(g: NodeGroup, m: NodeGroupMember) {
    void persistMembers(g, g.members.filter((x) => x.node_id !== m.node_id));
  }

  function togglePin(g: NodeGroup, m: NodeGroupMember) {
    const members = g.members.map((x) =>
      x.node_id === m.node_id ? { ...x, pinned: !x.pinned } : x,
    );
    void persistMembers(g, members);
  }

  // ---- Combobox helpers ----

  function handleAddNodes(gId: number, selected: string[]) {
    const group = (groups.data ?? []).find((g) => g.id === gId);
    if (!group) return;
    const refs = selected.map(Number).filter((n) => Number.isFinite(n));
    addNodeMembers(group, refs);
  }

  // Proxy switching disabled
  if (config.proxy_switching_enabled === false) {
    return (
      <div>
        <PageHeader
          title={t("nodes.title" as TK)}
          subtitle={t("nodes.subtitle" as TK)}
        />
        <EmptyState
          icon={<CloudOffRegular />}
          title={t("nodes.disabledTitle" as TK)}
          description={t("nodes.disabledDesc" as TK)}
          action={
            <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
              {isOwner ? (
                <Button
                  appearance="primary"
                  onClick={() => navigate("/settings")}
                >
                  {t("nodes.goToSettings" as TK)}
                </Button>
              ) : null}
              <Button onClick={() => navigate("/")}>
                {t("nodes.goHome" as TK)}
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={t("nodes.title" as TK)}
        subtitle={t("nodes.subtitle" as TK)}
        onRefresh={reload}
        action={
          <Button
            appearance="primary"
            icon={<AddRegular />}
            onClick={openGroupCreate}
          >
            {t("nodes.addGroup" as TK)}
          </Button>
        }
      />

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          margin: "8px 0 12px",
        }}
      >
        <Text size={500} weight="semibold">
          {t("nodes.nodesSection" as TK)}
        </Text>
        <Dropdown
          aria-label={t("nodes.healthWindow" as TK)}
          style={{ minWidth: 96 }}
          value={healthWindow}
          selectedOptions={[healthWindow]}
          onOptionSelect={(_, d) =>
            setHealthWindow((d.optionValue as HealthWindow) ?? "1d")
          }
        >
          {HEALTH_WINDOWS.map((w) => (
            <Option key={w} value={w}>
              {w}
            </Option>
          ))}
        </Dropdown>
      </div>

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
          placeholder={t("nodes.filterSearch" as TK)}
          style={{ flex: "1 1 240px", minWidth: 200 }}
          {...searchState.inputProps}
        />
        <Dropdown
          aria-label={t("nodes.statusFilter" as TK)}
          style={{ minWidth: 140 }}
          clearable
          placeholder={t("nodes.statusFilterAll" as TK)}
          value={
            nodeStatus === "enabled"
              ? t("nodes.statusFilterEnabled" as TK)
              : nodeStatus === "disabled"
                ? t("nodes.statusFilterDisabled" as TK)
                : t("nodes.statusFilterAll" as TK)
          }
          selectedOptions={nodeStatus ? [nodeStatus] : []}
          onOptionSelect={(_, d) =>
            setNodeStatus(d.optionValue === "all" ? "" : (d.optionValue ?? ""))
          }
        >
          <Option value="all" text={t("nodes.statusFilterAll" as TK)}>
            {t("nodes.statusFilterAll" as TK)}
          </Option>
          <Option value="enabled" text={t("nodes.statusFilterEnabled" as TK)}>
            {t("nodes.statusFilterEnabled" as TK)}
          </Option>
          <Option value="disabled" text={t("nodes.statusFilterDisabled" as TK)}>
            {t("nodes.statusFilterDisabled" as TK)}
          </Option>
        </Dropdown>
        <ColumnOptions columns={nodeColumns} value={nodeLayout} onChange={setNodeLayout} />
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 8,
          marginBottom: 16,
        }}
      >
        <Field label={t("nodes.urlsHint" as TK)}>
          <Textarea
            value={bulk}
            rows={5}
            placeholder={
              "http://user:pass@host:port\nsocks5://host:port # comment\nhttp+agent://host:port?token-here\ndirect"
            }
            onChange={(_, d) => setBulk(d.value)}
          />
        </Field>
        <div>
          <Button
            appearance="primary"
            disabled={adding || !bulk.trim()}
            onClick={add}
          >
            {adding ? t("nodes.adding" as TK) : t("nodes.add" as TK)}
          </Button>
        </div>
      </div>

      {nodes.loading ? (
        <Loading />
      ) : nodes.error ? (
        <ErrorText error={nodes.error} />
      ) : (nodes.data ?? []).length === 0 ? (
        <EmptyState
          icon={<CloudRegular />}
          title={t("nodes.emptyTitle" as TK)}
          description={t("nodes.emptyDesc" as TK)}
        />
      ) : filteredNodes.length === 0 ? (
        <EmptyState
          icon={<CloudRegular />}
          title={t("common.emptyResults" as TK)}
          description={t("nodes.filterHint" as TK)}
        />
      ) : (
        <DataTable ariaLabel={t("nodes.nodesSection" as TK)} style={columnTableStyle(shownNodeColumns)}>
          <TableHeader>
            <TableRow>
              {shownNodeColumns.map((column) => (
                <TableHeaderCell
                  key={column.id}
                  {...reorderNodeColumn(column.id)}
                  data-column-id={column.id}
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
                      onClick={() => setNodeSort(nextSort(nodeSort, column.id))}
                      style={{
                        appearance: "none",
                        border: "none",
                        background: "none",
                        padding: 0,
                        font: "inherit",
                        color: "inherit",
                        cursor: "pointer",
                        maxWidth: "100%",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {column.label}
                      {nodeSort?.id === column.id ? (nodeSort.direction === "asc" ? " ↑" : " ↓") : null}
                    </button>
                  )}
                  <ColumnResizeHandle
                    label={column.label}
                    width={column.width}
                    onChange={(width) =>
                      setNodeLayout((current) => {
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
            {sortedNodes.map((n) => {
              const cells: Record<string, React.ReactNode> = {
                id: (
                  <span style={{ color: tokens.colorNeutralForeground3, fontVariantNumeric: "tabular-nums" }}>
                    {n.id}
                  </span>
                ),
                note: (
                  <span
                    style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    title={n.note ?? ""}
                  >
                    {n.note || <span style={{ color: tokens.colorNeutralForeground3 }}>—</span>}
                  </span>
                ),
                url: (
                  <span
                    style={{ fontFamily: tokens.fontFamilyMonospace }}
                    title={redactUrl(n.url)}
                  >
                    {redactUrl(n.url)}
                  </span>
                ),
                type: <>{n.type}</>,
                status: <StatusBadge status={n.enabled ? n.status : "disabled"} />,
                fails: <>{n.failed_count}</>,
                latency: (
                  <span style={{ color: tokens.colorNeutralForeground3 }}>
                    {n.latency_ms != null ? `${Math.round(n.latency_ms)} ms` : "—"}
                  </span>
                ),
                health_score: (
                  <span style={{ color: tokens.colorNeutralForeground3 }}>
                    {healthById.get(n.id)?.score != null ? healthById.get(n.id)!.score.toFixed(1) : "—"}
                  </span>
                ),
                health_trend: <NodeTrend samples={healthById.get(n.id)?.samples ?? []} />,
                checked: (
                  <span style={{ color: tokens.colorNeutralForeground3 }}>
                    {formatDate(n.last_checked_at)}
                  </span>
                ),
                actions: (
                  <div style={{ display: "flex", gap: 2, justifyContent: "flex-end" }}>
                  <Tooltip content={t("nodes.probe" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<PulseRegular />}
                      onClick={() => probe(n)}
                      aria-label={t("nodes.probe" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={t("common.edit" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<EditRegular />}
                      aria-label={t("common.edit" as TK)}
                      onClick={() => openRename(n)}
                    />
                  </Tooltip>
                  <Tooltip
                    content={n.enabled ? t("common.disable" as TK) : t("common.enable" as TK)}
                    relationship="label"
                  >
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={n.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />}
                      onClick={() => toggle(n)}
                      aria-label={n.enabled ? t("common.disable" as TK) : t("common.enable" as TK)}
                    />
                  </Tooltip>
                  <Tooltip content={t("common.delete" as TK)} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      onClick={() => removeNode(n)}
                      aria-label={t("common.delete" as TK)}
                    />
                  </Tooltip>
                  </div>
                ),
              };
              return (
                <TableRow
                  key={n.id}
                  className={!n.enabled ? rowClasses.disabled : undefined}
                  onContextMenu={(e) => {
                    const rowActions: RowAction[] = [
                      { id: "probe", label: t("nodes.probe" as TK), icon: <PulseRegular />, onRun: () => void probe(n) },
                      { id: "rename", label: t("common.edit" as TK), icon: <EditRegular />, onRun: () => openRename(n) },
                      { id: "toggle", label: n.enabled ? t("common.disable" as TK) : t("common.enable" as TK), icon: n.enabled ? <ProhibitedRegular /> : <CheckmarkCircleRegular />, onRun: () => void toggle(n) },
                      { id: "delete", label: t("common.delete" as TK), icon: <DeleteRegular />, onRun: () => void removeNode(n) },
                    ];
                    useRowActionsMenu(rowActions).onContextMenu(e);
                  }}
                >
                  {shownNodeColumns.map((column) => (
                    <TableCell key={column.id} data-column-id={column.id} style={{ width: column.width, maxWidth: column.width }}>
                      {cells[column.id]}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </DataTable>
      )}

      <Text size={500} weight="semibold" block style={{ margin: "24px 0 12px" }}>
        {t("nodes.groupsSection" as TK)}
      </Text>

      {groups.loading ? (
        <Loading />
      ) : groups.error ? (
        <ErrorText error={groups.error} />
      ) : (groups.data ?? []).length === 0 ? (
        <EmptyState
          icon={<AddRegular />}
          title={t("nodes.groupsEmptyTitle" as TK)}
          description={t("nodes.groupsEmptyDesc" as TK)}
        />
      ) : filteredGroups.length === 0 ? (
        <EmptyState
          icon={<AddRegular />}
          title={t("common.emptyResults" as TK)}
          description={t("nodes.filterHint" as TK)}
        />
      ) : (
        <DataTable ariaLabel={t("nodes.groupsSection" as TK)} minWidth={700}>
          <TableHeader>
            <TableRow>
              <TableHeaderCell>ID</TableHeaderCell>
              <TableHeaderCell>{t("nodes.groupName" as TK)}</TableHeaderCell>
              <TableHeaderCell>{t("nodes.groupProbeUrl" as TK)}</TableHeaderCell>
              <TableHeaderCell>{t("nodes.groupMembers" as TK)}</TableHeaderCell>
              <TableHeaderCell>{t("nodes.actions" as TK)}</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredGroups.map((g) => {
              const isExpanded = !collapsedIds.has(g.id);
              const canEdit = canEditMembers(g);
              const addedNodeIds = new Set(g.members.map((m) => m.node_id));
              const availableNodes = (nodes.data ?? []).filter(
                (n) => !addedNodeIds.has(n.id),
              );
              return (
                <Fragment key={g.id}>
                  <TableRow>
                    <TableCell style={{ color: tokens.colorNeutralForeground3, fontVariantNumeric: "tabular-nums" }}>
                      {g.id}
                    </TableCell>
                    <TableCell>
                      <Button
                        size="small"
                        appearance="transparent"
                        icon={
                          isExpanded ? (
                            <ChevronDownRegular />
                          ) : (
                            <ChevronRightRegular />
                          )
                        }
                        onClick={() => toggleGroup(g)}
                        style={{ fontWeight: 600, padding: 0 }}
                      >
                        {g.name}
                      </Button>
                      {g.is_system && (
                        <Badge
                          appearance="filled"
                          color="brand"
                          style={{ marginLeft: 8 }}
                        >
                          {t("nodes.systemBadge" as TK)}
                        </Badge>
                      )}
                      {!g.is_system && g.slug === "default" && (
                        <Badge
                          appearance="tint"
                          color="informative"
                          style={{ marginLeft: 8 }}
                        >
                          {t("nodes.defaultBadge" as TK)}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell style={{ color: tokens.colorNeutralForeground3 }}>
                      {g.probe_url || "—"}
                    </TableCell>
                    <TableCell>{g.member_count}</TableCell>
                    <TableCell>
                      <Tooltip content={t("common.edit" as TK)} relationship="label">
                        <Button
                          size="small"
                          appearance="subtle"
                          icon={<EditRegular />}
                          onClick={() => openGroupEdit(g)}
                          aria-label={t("common.edit" as TK)}
                        />
                      </Tooltip>
                      {isOwner && !g.is_system && g.slug !== "default" && (
                        <Tooltip content={t("common.delete" as TK)} relationship="label">
                          <Button
                            size="small"
                            appearance="subtle"
                            icon={<DeleteRegular />}
                            onClick={() => removeGroup(g)}
                            aria-label={t("common.delete" as TK)}
                          />
                        </Tooltip>
                      )}
                    </TableCell>
                  </TableRow>
                  {isExpanded && (
                    <TableRow key={`${g.id}-expanded`}>
                      <TableCell
                        colSpan={5}
                        style={{
                          backgroundColor: tokens.colorNeutralBackground1Pressed,
                          padding: "12px 16px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 12,
                          }}
                        >
                          {/* Node list (ranked automatically; pinned first) */}
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 0,
                            }}
                          >
                            {g.members.length === 0 && (
                              <Text
                                size={200}
                                style={{ color: tokens.colorNeutralForeground3 }}
                              >
                                {t("nodes.membersEmpty" as TK)}
                              </Text>
                            )}
                            {g.members.map((m) => {
                              const nodeInfo = nodeInfoOf(m);
                              const paused = savingGroupId === g.id;
                              return (
                                <div
                                  key={`n-${m.node_id}`}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 8,
                                    padding: "6px 0",
                                    opacity: paused ? 0.5 : 1,
                                    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
                                  }}
                                >
                                  {nodeInfo ? (
                                    <>
                                      <span
                                        style={{
                                          fontSize: 12,
                                          color: tokens.colorNeutralForeground3,
                                          minWidth: 24,
                                          textAlign: "center",
                                          fontWeight: 600,
                                        }}
                                      >
                                        {m.rank != null ? m.rank + 1 : "—"}
                                      </span>
                                      <span
                                        style={{
                                          flex: 1,
                                          fontSize: 13,
                                          minWidth: 0,
                                          overflow: "hidden",
                                          textOverflow: "ellipsis",
                                          whiteSpace: "nowrap",
                                        }}
                                        title={nodeInfo.note || redactUrl(nodeInfo.url)}
                                      >
                                        {nodeInfo.note || redactUrl(nodeInfo.url)}
                                      </span>
                                      <StatusBadge
                                        status={
                                          nodeInfo.enabled
                                            ? nodeInfo.status
                                            : "disabled"
                                        }
                                      />
                                      <span
                                        style={{
                                          fontSize: 13,
                                          color: tokens.colorNeutralForeground3,
                                          minWidth: 70,
                                          textAlign: "right",
                                        }}
                                      >
                                        {nodeInfo.latency_ms != null
                                          ? `${Math.round(nodeInfo.latency_ms)} ms`
                                          : "—"}
                                      </span>
                                      {canEdit && (
                                        <>
                                          <Tooltip
                                            content={t("nodes.pinHint" as TK)}
                                            relationship="label"
                                          >
                                            <Button
                                              size="small"
                                              appearance={
                                                m.pinned ? "primary" : "subtle"
                                              }
                                              icon={
                                                m.pinned ? (
                                                  <PinRegular />
                                                ) : (
                                                  <PinOffRegular />
                                                )
                                              }
                                              aria-label={
                                                m.pinned
                                                  ? t("nodes.unpin" as TK)
                                                  : t("nodes.pin" as TK)
                                              }
                                              onClick={() => togglePin(g, m)}
                                            />
                                          </Tooltip>
                                          <Tooltip
                                            content={t("nodes.removeMember" as TK)}
                                            relationship="label"
                                          >
                                            <Button
                                              size="small"
                                              appearance="subtle"
                                              icon={<DeleteRegular />}
                                              aria-label={t(
                                                "nodes.removeMember" as TK,
                                              )}
                                              onClick={() => removeMember(g, m)}
                                            />
                                          </Tooltip>
                                        </>
                                      )}
                                    </>
                                  ) : (
                                    <Text
                                      size={200}
                                      style={{
                                        color: tokens.colorNeutralForegroundDisabled,
                                      }}
                                    >
                                      (removed)
                                    </Text>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* Add controls */}
                          {canEdit && (
                            <div
                              style={{
                                display: "flex",
                                gap: 12,
                                flexWrap: "wrap",
                                alignItems: "flex-end",
                              }}
                            >
                              <Field
                                label={t("nodes.addNode" as TK)}
                                style={{ minWidth: 260 }}
                              >
                                <SearchSelect
                                  multiple
                                  label={t("nodes.addNodePlaceholder" as TK)}
                                  value={[]}
                                  onChange={(next) =>
                                    handleAddNodes(g.id, next)
                                  }
                                  options={availableNodes.map((n) => ({
                                    value: String(n.id),
                                    label: `${n.note || redactUrl(n.url)}${
                                      n.status !== "active" ? ` (${n.status})` : ""
                                    }`,
                                  }))}
                                  empty={t("nodes.nodesEmptyPick" as TK)}
                                  noMatch={t("common.noMatch" as TK)}
                                />
                              </Field>
                            </div>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </DataTable>
      )}

      {/* ---- Add / edit node group ---- */}
      <FormOverlay
        open={groupForm !== null}
        onClose={() => setGroupForm(null)}
        title={
          groupForm?.id
            ? t("nodes.editGroupTitle" as TK)
            : t("nodes.addGroupTitle" as TK)
        }
        mode={overlayMode}
        dirty={groupForm !== null && JSON.stringify(groupForm) !== groupBase}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={savingGroup || !groupForm?.name.trim()}
              onClick={saveGroup}
              data-shortcut={groupForm?.id ? "save" : "apply"}
            >
              {groupForm?.id ? t("common.save" as TK) : t("common.create" as TK)}
            </Button>
          </>
        )}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            width: "100%",
            minWidth: 0,
          }}
        >
          <Field label={t("nodes.groupName" as TK)} required>
            <Input
              value={groupForm?.name ?? ""}
              onChange={(_, d) =>
                setGroupForm((f) => (f ? { ...f, name: d.value } : f))
              }
            />
          </Field>
          <Field label={t("nodes.groupDescription" as TK)}>
            <Textarea
              value={groupForm?.description ?? ""}
              rows={2}
              onChange={(_, d) =>
                setGroupForm((f) => (f ? { ...f, description: d.value } : f))
              }
            />
          </Field>
          <Field label={t("nodes.groupProbeUrl" as TK)}>
            <Input
              value={groupForm?.probe_url ?? ""}
              placeholder="https://api.openai.com/v1/models"
              onChange={(_, d) =>
                setGroupForm((f) => (f ? { ...f, probe_url: d.value } : f))
              }
            />
          </Field>
          <Field label={t("nodes.groupProbeInterval" as TK)}>
            <SpinButton
              value={groupForm?.probe_interval_seconds ?? 0}
              min={0}
              onChange={(_, d) => {
                const next =
                  d.value ??
                  (d.displayValue ? Number(d.displayValue) : undefined);
                if (next != null && !Number.isNaN(next))
                  setGroupForm((f) =>
                    f ? { ...f, probe_interval_seconds: Math.max(0, next) } : f,
                  );
              }}
            />
          </Field>
        </div>
      </FormOverlay>

      {/* ---- Rename / edit node note ---- */}
      <FormOverlay
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={t("nodes.editNameTitle" as TK)}
        mode={overlayMode}
        dirty={editing !== null && editNote !== (editing.note ?? "")}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" disabled={savingNode} onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={savingNode}
              onClick={saveNode}
              data-shortcut="save"
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ width: "100%", minWidth: 0 }}>
          <Text
            block
            style={{
              color: tokens.colorNeutralForeground3,
              fontFamily: tokens.fontFamilyMonospace,
              marginBottom: 8,
            }}
          >
            {redactUrl(editing?.url ?? "")}
          </Text>
          <Field label={t("nodes.nameLabel" as TK)}>
            <Input
              value={editNote}
              placeholder={t("nodes.notePlaceholder" as TK)}
              onChange={(_, d) => setEditNote(d.value)}
            />
          </Field>
        </div>
      </FormOverlay>
    </div>
  );
}
