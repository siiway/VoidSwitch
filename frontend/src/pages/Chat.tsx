import {
  Button,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Text,
  Tooltip,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowSyncRegular,
  ChatAddRegular,
  ChatRegular,
  HistoryRegular,
  MoreHorizontalRegular,
  SettingsRegular,
  SparkleRegular,
} from "@fluentui/react-icons";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { useOutletContext } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ChatConversation, ChatConversationMessage, ChatStorageUsage } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ChatComposer } from "../components/chat/ChatComposer";
import { ChatMessages, copyChatText, type ChatMessageItem } from "../components/chat/ChatMessages";
import { ChatReview } from "../components/chat/ChatReview";
import { ConversationSidebar } from "../components/chat/ConversationSidebar";
import {
  Field,
ErrorText,
  FormOverlay,
  Loading,
  Pager,
  SearchSelect,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";
import type { Translations } from "../i18n/locales/en";
import { generateClientKey } from "../lib/chatClientKey";
import { consumeChatStream, type ChatStreamUsage } from "../lib/chatStream";
import { useOverlayMode } from "../lib/prefs";
import { queryFlag, queryNumber, useQueryPatch, useQueryState } from "../lib/queryState";
import { useSiteConfig } from "../site/SiteConfigContext";
import { ChatGrants } from "./ChatGrants";
import { ChatResources } from "./ChatResources";

interface ModelOption {
  id: string;
  display_name?: string;
  owned_by?: string;
  limit_output?: number | null;
}

interface ActiveRun {
  run_id: number | null;
  state: string;
  content: string;
  message_id: number | null;
  pending: boolean;
}

const PAGE_LIMIT = 50;
const lastPage = (total: number) => Math.floor(Math.max(0, total - 1) / PAGE_LIMIT) * PAGE_LIMIT;
const DEFAULT_MAX_TOKENS = 4096;

const useStyles = makeStyles({
  page: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  layout: {
    display: "flex",
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  main: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: "6px",
    marginBottom: "6px",
    gap: "4px",
    "& button": { minHeight: "40px", minWidth: "40px" },
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2),
  },
  modelPick: {
    display: "flex",
    minWidth: 0,
    maxWidth: "min(360px, 100%)",
    marginRight: "auto",
    "& input": { minWidth: 0, textOverflow: "ellipsis" },
  },
  mobileActions: {
    display: "flex",
    "& button": { minHeight: "40px", minWidth: "40px" },
  },
  headerActions: {
    display: "flex",
    flexShrink: 0,
    columnGap: "4px",
  },
  banner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "12px",
    flexWrap: "wrap",
    overflowWrap: "anywhere",
    ...shorthands.padding("8px", "12px"),
    marginBottom: "8px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorPaletteRedBackground1,
    color: tokens.colorPaletteRedForeground1,
  },
  threadScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    overflowAnchor: "none",
    scrollBehavior: "auto",
  },
  welcome: {
    minHeight: "100%",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    rowGap: "16px",
    maxWidth: "640px",
    margin: "0 auto",
    padding: "12px",
    "@media (max-width: 600px)": { rowGap: "10px", "& > span": { fontSize: tokens.fontSizeBase500 } },
  },
  welcomeMark: {
    display: "grid",
    placeItems: "center",
    width: "52px",
    height: "52px",
    fontSize: "26px",
    borderRadius: tokens.borderRadiusCircular,
    color: tokens.colorNeutralForegroundOnBrand,
    background: `linear-gradient(135deg, ${tokens.colorBrandBackground}, ${tokens.colorBrandBackground2})`,
  },
  examples: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    width: "100%",
    marginTop: "4px",
    "@media (max-width: 480px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  example: {
    minWidth: 0,
    overflowWrap: "anywhere",
    textAlign: "left",
    ...shorthands.padding("12px", "14px"),
    borderRadius: tokens.borderRadiusLarge,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
    cursor: "pointer",
    transitionProperty: "background-color, border-color",
    transitionDuration: tokens.durationFaster,
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      ...shorthands.borderColor(tokens.colorNeutralStroke1),
    },
  },
  thread: {
    maxWidth: "768px",
    margin: "0 auto",
    width: "100%",
  },
  titleInput: { minWidth: 0 },
  archivedFooter: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingHorizontalM,
    paddingBlock: tokens.spacingVerticalM,
    color: tokens.colorNeutralForeground2,
  },
});

export function Chat() {
  const { user } = useAuth();
  const [reviewUser] = useQueryState<number | null>("user_id", null, queryNumber);
  if (reviewUser != null && reviewUser !== user?.id) return <ChatReview userId={reviewUser} />;
  return <ChatPlayground />;
}

function ChatPlayground() {
  const topbar = useOutletContext<HTMLDivElement | null>();
  const { user } = useAuth();
  const styles = useStyles();
  const notify = useNotify();
  const confirm = useConfirm();
  const overlayMode = useOverlayMode();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const patchQuery = useQueryPatch();
  const [selectedId] = useQueryState<number | null>("conversation", null, queryNumber);
  const [archived, setArchived] = useQueryState("archived", false, queryFlag);
  const [messageOffset, setMessageOffset] = useState<number | null>(0);
  const [offset, setOffset] = useState(0);
  const pinnedId = useQueryState<number | null>("message", null, queryNumber)[0];
  const sourceLogId = useQueryState<number | null>("request_log_id", null, queryNumber)[0];

  const [models, setModels] = useState<ModelOption[]>([]);
  const [draftModel, setModel] = useState("");
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancellableId, setCancellableId] = useState<number | null>(null);
  const [checkingRun, setCheckingRun] = useState(selectedId != null);
  const [snapshot, setSnapshot] = useState<ActiveRun | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [usage, setUsage] = useState<ChatStreamUsage | null>(null);
  const [live, setLive] = useState<ChatMessageItem[]>([]);
  const [liveHistory, setLiveHistory] = useState<ChatMessageItem[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [storageUsage, setStorageUsage] = useState<ChatStorageUsage | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [grantsOpen, setGrantsOpen] = useState(false);
  const [renameFor, setRenameFor] = useState<ChatConversation | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [temperature, setTemperature] = useState("");
  const [maxTokens, setMaxTokens] = useState("");
  const [settingsDraft, setSettingsDraft] = useState({ temperature: "", maxTokens: "" });
  const draftTemperature = Number(settingsDraft.temperature);
  const draftTokens = Number(settingsDraft.maxTokens);
  const validTemperature = !settingsDraft.temperature || (draftTemperature >= 0 && draftTemperature <= 2);
  const validTokens = !settingsDraft.maxTokens || (Number.isInteger(draftTokens) && draftTokens >= 1 && draftTokens <= 32768);
  const [draftPersona, setSelectedPersona] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [revision, setRevision] = useState(0);
  const [messageRevision, setMessageRevision] = useState(0);
  const refreshDetail = () => setRevision((value) => value + 1);
  const selectionRef = useRef(selectedId);
  const selectionEpoch = useRef(0);
  const branchRef = useRef<{ id: number; version: number; prompt?: string } | null>(null);
  const createdRef = useRef<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<number | null>(null);
  const reconciledMessage = useRef<number | null>(null);
  const cancelSent = useRef(false);
  const busyRef = useRef(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const atBottomRef = useRef(true);

  const { config } = useSiteConfig();
  const examples = (config.chat_preset_questions ?? []).filter((s) => s.trim());

  useLayoutEffect(() => {
    selectionEpoch.current++;
    selectionRef.current = selectedId;
    if (branchRef.current?.id !== selectedId) branchRef.current = null;
    if (createdRef.current != null && createdRef.current === selectedId) {
      createdRef.current = null;
      return;
    }
    createdRef.current = null;
    reconciledMessage.current = null;
    detach();
    if (selectedId != null) watchRun(selectedId);
    setMessageOffset(branchRef.current ? null : 0);
    setStreamError(null);
    setUsage(null);
    setInput("");
    setGrantsOpen(false);
    atBottomRef.current = true;
  }, [selectedId]);

  useEffect(() => {
    setOffset(0);
  }, [archived]);

  useLayoutEffect(() => {
    selectionEpoch.current++;
  }, [pinnedId, sourceLogId, archived]);

  const loadModels = useCallback(async () => {
    setModelsError(null);
    try {
      const body = await api.get<{ data?: ModelOption[]; models?: ModelOption[] } | ModelOption[]>(
        "/api/me/chat/models",
      );
      const list = Array.isArray(body) ? body : (body.data ?? body.models ?? []);
      setModels(list);
      setModel((cur) => (cur && list.some((m) => m.id === cur) ? cur : (list[0]?.id ?? "")));
    } catch (e) {
      setModels([]);
      setModelsError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  const list = useAsync(async () => {
    const result = await api.get<{ items: ChatConversation[]; total: number }>("/api/me/chat/conversations", {
      archived,
      offset,
      limit: PAGE_LIMIT,
    });
    return { ...result, archived, offset };
  }, [archived, offset]);
  const sidebar = list.data?.archived === archived && list.data.offset === offset ? list.data : null;
  useEffect(() => {
    if (sidebar && offset > lastPage(sidebar.total)) setOffset(lastPage(sidebar.total));
  }, [sidebar, offset]);

  const detail = useAsync(async () => {
    if (selectedId == null) return null;
    const conversation = await api.get<ChatConversation>(`/api/me/chat/conversations/${selectedId}`);
    return { conversation, revision };
  }, [selectedId, revision]);
  const active = detail.data?.conversation.id === selectedId ? detail.data.conversation : null;
  const model = selectedId == null ? draftModel : (active?.model ?? "");
  const selectedModelLimit = models.find((m) => m.id === model)?.limit_output ?? undefined;
  const defaultMaxTokens = selectedModelLimit && selectedModelLimit > 0 ? Math.min(selectedModelLimit, 32768) : DEFAULT_MAX_TOKENS;
  const selectedPersona = selectedId == null ? draftPersona : (active?.persona_revision_id ?? null);

  type MessagePage = {
    items: ChatConversationMessage[];
    total: number;
    offset: number;
  };
  const messages = useAsync(async () => {
    if (selectedId == null) return null;
    const path = `/api/me/chat/conversations/${selectedId}/messages`;
    let page = await api.get<MessagePage>(path, {
      offset: messageOffset ?? 0,
      limit: PAGE_LIMIT,
      ...(pinnedId != null ? { message_id: pinnedId } : {}),
      ...(pinnedId != null && sourceLogId != null ? { request_log_id: sourceLogId } : {}),
    });
    if (messageOffset == null && pinnedId == null && page.total > PAGE_LIMIT) {
      page = await api.get<MessagePage>(path, { offset: lastPage(page.total), limit: PAGE_LIMIT });
    }
    return { ...page, selectedId, pinnedId, sourceLogId, messageOffset, messageRevision };
  }, [selectedId, messageOffset, pinnedId, sourceLogId, messageRevision]);
  const page =
    messages.data?.selectedId === selectedId &&
    messages.data.messageRevision === messageRevision &&
    messages.data.messageOffset === messageOffset &&
    messages.data.pinnedId === pinnedId &&
    messages.data.sourceLogId === sourceLogId
      ? messages.data
      : null;

  const usageRefresh = useCallback(() => {
    api
      .get<ChatStorageUsage>("/api/me/chat/usage")
      .then(setStorageUsage)
      .catch(() => setStorageUsage(null));
  }, []);

  useEffect(() => {
    if (busy || checkingRun || pollError || !page || abortRef.current) return;
    const stale = page.items.find((item) => item.role === "assistant" &&
      (item.state === "running" || item.state === "waiting"));
    if (!stale || reconciledMessage.current === stale.id) return;
    reconciledMessage.current = stale.id;
    messages.reload();
    refreshDetail();
  }, [busy, checkingRun, pollError, page, messages.reload]);

  useEffect(() => {
    usageRefresh();
  }, [usageRefresh, selectedId]);

  useEffect(() => {
    if (pinnedId == null || selectedId == null || messages.loading) return;
    const node = document.querySelector(`[data-message-id="${pinnedId}"]`);
    node?.scrollIntoView({ block: "center" });
  }, [pinnedId, selectedId, messages.loading, messages.data]);

  useEffect(() => {
    if (!atBottomRef.current) return;
    if (busy || live.length > 0 || (page && messageOffset == null && pinnedId == null)) {
      const el = threadRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [live, busy, page, messageOffset, pinnedId, snapshot?.content]);

  useLayoutEffect(() => () => {
    selectionEpoch.current++;
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const serverItems: ChatMessageItem[] = (page?.items ?? []).map((message) => ({
    key: message.id,
    id: message.id,
    role: message.role as ChatMessageItem["role"],
    content: message.content,
    state: message.state,
  }));
  const displayItems = live.length ? [...liveHistory, ...live] : serverItems;
  if (snapshot && !live.length) {
    const index = page?.items.findIndex((item) => item.role === "assistant" && (
      item.id === snapshot.message_id || item.run_id === snapshot.run_id ||
      (item.run_id == null && item.state === "running")
    )) ?? -1;
    const previous = serverItems[index];
    const reply: ChatMessageItem = {
      key: previous?.key ?? snapshot.message_id ?? `run-${snapshot.run_id}`,
      id: previous?.id ?? snapshot.message_id ?? undefined,
      role: "assistant",
      content: previous?.content.startsWith(snapshot.content) ? previous.content : snapshot.content,
      streaming: true,
    };
    if (index < 0) displayItems.push(reply);
    else displayItems[index] = reply;
  }
  const isArchived = active?.archived_at != null;
  const locked =
    checkingRun ||
    saving ||
    isArchived ||
    (selectedId != null &&
      (!active || detail.data?.revision !== revision || detail.refreshing || !!detail.error));
  const regenerating = !!branchRef.current?.prompt && branchRef.current.id === selectedId;
  const readOnly = busy || locked || regenerating;
  const threadError = detail.error || messages.error;
  const canAct = active && active.user_id === user?.id && !readOnly && page && !messages.refreshing && !threadError;

  useEffect(() => {
    const branch = branchRef.current;
    if (!branch?.prompt || branch.id !== selectedId || selectionRef.current !== selectedId) return;
    if (saving || checkingRun || detail.refreshing || messages.refreshing) return;
    if (threadError || busy || isArchived || (active && (active.version !== branch.version || !active.model))) {
      branchRef.current = null;
      setStreamError(t("chatBranch.regenerateFailed" as TK));
      return;
    }
    if (locked || !page || messageOffset !== null || !active) return;
    branchRef.current = null;
    void send(branch.prompt);
  });

  function onThreadScroll() {
    const el = threadRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  function detach() {
    abortRef.current?.abort();
    abortRef.current = null;
    runIdRef.current = null;
    busyRef.current = false;
    setCancellableId(null);
    cancelSent.current = false;
    setBusy(false);
    setCheckingRun(false);
    setPollError(null);
    setSnapshot(null);
    setLive([]);
    setLiveHistory([]);
  }

  function finishRun() {
    detach();
    setMessageOffset(null);
    setMessageRevision((value) => value + 1);
    refreshDetail();
    list.reload();
    usageRefresh();
  }

  function stop() {
    const runId = cancellableId;
    if (runId == null || runIdRef.current !== runId || cancelSent.current) return;
    cancelSent.current = true;
    api.post(`/api/me/chat/runs/${runId}/cancel`).catch((error) => {
      if (runIdRef.current !== runId) return;
      cancelSent.current = false;
      notify(t("chat.requestFailed" as TK), error instanceof Error ? error.message : String(error), "error");
    });
  }

  function watchRun(id: number, partial = "", unconfirmed = false) {
    const controller = new AbortController();
    abortRef.current = controller;
    setCheckingRun(true);
    let timer: number | undefined;
    let delay = 1200;
    let previous: ActiveRun | null = null;
    controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });

    async function poll() {
      timer = window.setTimeout(() => setPollError(t("chat.requestFailed" as TK)), 15000);
      try {
        const run = await api.get<ActiveRun>(`/api/me/chat/conversations/${id}/active-run`);
        if (controller.signal.aborted) return;
        setPollError(null);
        if (run.run_id == null) {
          if (!previous && unconfirmed) {
            setStreamError(t("chat.runIncomplete" as TK));
          }
          if (busyRef.current) finishRun();
          else detach();
          return;
        }
        if (runIdRef.current != null && runIdRef.current !== run.run_id) {
          partial = "";
          cancelSent.current = false;
        }
        if (previous?.run_id !== run.run_id) {
          setMessageOffset(null);
          messages.reload();
          setLive([]);
          setLiveHistory([]);
        }
        if (run.pending && (!previous?.pending || previous.run_id !== run.run_id)) setGrantsOpen(true);
        runIdRef.current = run.run_id;
        setCancellableId(run.run_id);
        busyRef.current = true;
        setBusy(true);
        setCheckingRun(false);
        if (!partial.startsWith(run.content)) partial = run.content;
        const unchanged = previous?.run_id === run.run_id && previous.content === run.content &&
          previous.pending === run.pending && previous.state === run.state;
        delay = unchanged ? Math.min(delay * 2, 4800) : 1200;
        if (!unchanged) setSnapshot({ ...run, content: partial });
        previous = run;
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          detach();
          setPollError(error.message);
          setCheckingRun(true);
          return;
        }
        setPollError(error instanceof Error ? error.message : String(error));
        delay = Math.min(delay * 2, 9600);
      } finally {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(poll, delay);
    }
    void poll();
  }

  function newChat() {
    selectionEpoch.current++;
    branchRef.current = null;
    setHistoryOpen(false);
    detach();
    createdRef.current = null;
    setUsage(null);
    setInput("");
    setStreamError(null);
    setSelectedPersona(null);
    setMessageOffset(0);
    patchQuery({ conversation: null, message: null, request_log_id: null, archived: null });
    composerRef.current?.focus();
  }

  function selectConversation(id: number) {
    setHistoryOpen(false);
    if (selectedId === id) return;
    selectionEpoch.current++;
    branchRef.current = null;
    patchQuery({ conversation: id, message: null, request_log_id: null });
  }

  function useExample(text: string) {
    setInput(text);
    composerRef.current?.focus();
  }

  async function send(prompt?: string) {
    const text = (prompt ?? input).trim();
    if (!text || locked || busyRef.current || savingRef.current || selectionRef.current !== selectedId)
      return;
    if (!model) {
      notify(t("chat.noModel" as TK), t("chat.noModelDesc" as TK), "warning");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const current = () => abortRef.current === controller && !controller.signal.aborted;
    busyRef.current = true;
    setBusy(true);
    setStreamError(null);
    atBottomRef.current = true;
    let conv = active;
    let streamState: string | undefined;
    let partial = "";
    let submitted = false;
    const handshake = window.setTimeout(() => controller.abort(), 15000);
    try {
      if (selectedId == null) {
        const response = await api.stream(
          "/api/me/chat/conversations",
          {
            title: t("chat.defaultTitle" as TK),
            model,
            ...(selectedPersona != null ? { persona_revision_id: selectedPersona } : {}),
          },
          controller.signal,
        );
        conv = (await response.json()) as ChatConversation;
        if (!current()) return;
        createdRef.current = conv.id;
        setOffset(0);
        list.reload();
        patchQuery({ conversation: conv.id, message: null, request_log_id: null, archived: null });
      } else if (pinnedId != null) {
        patchQuery({ message: null, request_log_id: null });
      }
      if (!conv || conv.archived_at) return;

      setInput("");
      setUsage(null);
      setLiveHistory(serverItems);
      setLive([
        { key: "pending-user", role: "user", content: text },
        { key: "pending-assistant", role: "assistant", content: "", streaming: true },
      ]);

      const clientKey = generateClientKey();
      const temperatureValue = temperature.trim() === "" ? undefined : Number(temperature);
      const maxTokensValue = maxTokens.trim() === "" ? undefined : Number(maxTokens);
      const body: Record<string, unknown> = {
        content: text,
        version: conv.version,
        client_key: clientKey,
        model,
      };
      if (temperatureValue != null && Number.isFinite(temperatureValue)) body.temperature = temperatureValue;
      if (maxTokensValue != null && Number.isFinite(maxTokensValue)) body.max_tokens = maxTokensValue;

      submitted = true;
      const res = await api.stream(`/api/me/chat/conversations/${conv.id}/runs`, body, controller.signal);
      if (!res.body) throw new Error("Empty response stream.");
      await consumeChatStream(res.body, controller.signal, {
        onDelta: (delta) => {
          if (!current()) return;
          partial += delta;
          setLive((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === "assistant") {
              next[next.length - 1] = { ...last, content: last.content + delta };
            }
            return next;
          });
        },
        onUsage: (value) => {
          if (current()) setUsage(value);
        },
        onEvent: (event) => {
          if (!current()) return;
          if (event.run_id != null) {
            window.clearTimeout(handshake);
            runIdRef.current = event.run_id;
            setCancellableId(event.run_id);
          }
          if (event.state) streamState = event.state;
          if (event.error) setStreamError(event.error);
          if (event.tool || event.approval_id != null) {
            setGrantsOpen(true);
          }
        },
      });
      if (current() && (streamState === "failed" || streamState === "interrupted")) {
        setStreamError((prev) => prev ?? t("chat.runIncomplete" as TK));
      }
    } catch (e) {
      if (current() && (!submitted || e instanceof ApiError)) {
        if (e instanceof ApiError && e.status < 500) setInput((value) => value || text);
        if (e instanceof ApiError && e.status === 409) {
          notify(t("chat.requestFailed" as TK), e.message, "warning");
        } else {
          notify(t("chat.requestFailed" as TK), e instanceof Error ? e.message : String(e), "error");
        }
      }
    } finally {
      window.clearTimeout(handshake);
      if (abortRef.current === controller) {
        if (!conv || !submitted) {
          if (controller.signal.aborted) setStreamError(t("chat.requestFailed" as TK));
          detach();
        } else if (streamState && ["completed", "cancelled", "failed", "interrupted"].includes(streamState)) finishRun();
        else watchRun(conv.id, partial, runIdRef.current == null);
      }
    }
  }

  async function handleMessageAction(action: "fork" | "regenerate" | "delete", message: ChatMessageItem) {
    if (!canAct || !active || !page || message.id == null || busyRef.current || savingRef.current) return;
    const epoch = selectionEpoch.current;
    const current = () => selectionEpoch.current === epoch && selectionRef.current === active.id;
    const path = `/api/me/chat/conversations/${active.id}/messages/${message.id}`;
    savingRef.current = true;
    setSaving(true);
    try {
      if (action === "delete") {
        const ok = await confirm({
          title: t("chatBranch.deleteTitle" as TK),
          message: t("chatBranch.deleteMsg" as TK),
          confirmLabel: t("common.delete" as TK),
          tone: "danger",
        });
        if (!ok || !current() || busyRef.current) return;
        await api.del(`${path}?version=${active.version}`);
        list.reload();
        usageRefresh();
        if (!current()) return;
        if (pinnedId != null || sourceLogId != null) patchQuery({ message: null, request_log_id: null });
        setMessageOffset(Math.min(page.offset, lastPage(page.total - 1)));
        setMessageRevision((value) => value + 1);
        refreshDetail();
        notify(t("chatBranch.deleted" as TK), undefined, "success");
        return;
      }
      const regenerate = action === "regenerate";
      const { conversation, prompt } = await api.post<{ conversation: ChatConversation; prompt?: string }>(
        `${path}/fork`,
        { version: active.version, ...(regenerate ? { regenerate: true } : {}) },
      );
      list.reload();
      usageRefresh();
      if (!current()) return;
      if (conversation.id === active.id || conversation.user_id !== user?.id) {
        notify(t("chatBranch.failed" as TK), undefined, "error");
        return;
      }
      branchRef.current = {
        id: conversation.id,
        version: conversation.version,
        prompt: regenerate ? prompt?.trim() : undefined,
      };
      if (regenerate && !branchRef.current.prompt) notify(t("chatBranch.regenerateFailed" as TK), undefined, "error");
      setOffset(0);
      setHistoryOpen(false);
      patchQuery({ conversation: conversation.id, message: null, request_log_id: null, archived: null });
    } catch (error) {
      if (!current()) return;
      const conflict = error instanceof ApiError && error.status === 409;
      if (conflict) {
        refreshDetail();
        messages.reload();
        list.reload();
        if (!abortRef.current) watchRun(active.id);
      }
      notify(action === "delete" ? t("common.deleteFailed" as TK) : t("chatBranch.failed" as TK),
        error instanceof Error ? error.message : String(error), conflict ? "warning" : "error");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function renameConversation() {
    if (!renameFor) return;
    const title = renameTitle.trim();
    if (!title) {
      notify(t("chat.titleRequired" as TK), undefined, "warning");
      return;
    }
    try {
      await api.patch(`/api/me/chat/conversations/${renameFor.id}`, {
        version: renameFor.version,
        title,
      });
      setRenameFor(null);
      list.reload();
      refreshDetail();
      notify(t("chat.renamed" as TK), undefined, "success");
    } catch (e) {
      notify(t("common.saveFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  async function setConversationArchived(conversation: ChatConversation, next: boolean) {
    if (busyRef.current || savingRef.current || regenerating) return;
    const epoch = selectionEpoch.current;
    savingRef.current = true;
    setSaving(true);
    try {
      await api.patch(`/api/me/chat/conversations/${conversation.id}`, {
        version: conversation.version,
        archived: next,
      });
      if (epoch === selectionEpoch.current && selectionRef.current === conversation.id) {
        if (next) patchQuery({ conversation: null, message: null, request_log_id: null });
        else {
          setOffset(0);
          setArchived(false);
        }
      }
      list.reload();
      refreshDetail();
      usageRefresh();
      notify(next ? t("chat.archivedDone" as TK) : t("chat.restored" as TK), undefined, "success");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        list.reload();
        refreshDetail();
      }
      notify(t("common.updateFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function deleteConversation(conversation: ChatConversation) {
    if (busy) return;
    const ok = await confirm({
      title: t("chat.deleteTitle" as TK),
      message: t("chat.deleteMsg" as TK).replace("{title}", conversation.title),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/chat/conversations/${conversation.id}?version=${conversation.version}`);
      if (selectionRef.current === conversation.id) {
        setLive([]);
        patchQuery({ conversation: null, message: null, request_log_id: null });
      }
      list.reload();
      usageRefresh();
      notify(t("chat.deleted" as TK), undefined, "success");
    } catch (e) {
      notify(t("common.deleteFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  async function changeSettings(change: { model: string } | { persona_revision_id: number | null }) {
    if (readOnly || busyRef.current || savingRef.current || selectionRef.current !== selectedId) return;
    if (selectedId == null) {
      if ("model" in change) setModel(change.model);
      else setSelectedPersona(change.persona_revision_id);
      return;
    }
    if (!active) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await api.patch(`/api/me/chat/conversations/${selectedId}`, {
        version: active.version,
        ...change,
      });
    } catch (e) {
      notify(t("common.saveFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    } finally {
      if (selectionRef.current === selectedId) refreshDetail();
      list.reload();
      savingRef.current = false;
      setSaving(false);
    }
  }

  const modelPicker = (
    <div className={styles.modelPick}>
      <SearchSelect
        clearable={false}
        width="content"
        maxWidth="min(360px, 100%)"
        label={t("chat.selectModel" as TK)}
        value={model ? [model] : []}
        onChange={([next]) => next && void changeSettings({ model: next })}
        options={models.map((m) => ({
          value: m.id,
          label: m.display_name ? `${m.display_name} · ${m.id}` : m.id,
          keywords: [m.id, m.display_name ?? "", m.owned_by ?? ""].filter(Boolean),
        }))}
        disabled={models.length === 0 || readOnly}
        empty={t("chat.noModelDesc" as TK)}
        noMatch={t("upstream.noMatch" as TK)}
      />
    </div>
  );
  const toolbar = (
    <div className={topbar ? styles.mobileActions : styles.header}>
      <Tooltip content={t("chat.conversations" as TK)} relationship="label">
        <Button
          appearance="subtle"
          icon={<HistoryRegular />}
          aria-label={t("chat.conversations" as TK)}
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(true)}
        />
      </Tooltip>
      {!topbar && modelPicker}
      <div className={styles.headerActions}>
        <Tooltip content={t("chat.newChat" as TK)} relationship="label">
          <Button appearance="subtle" icon={<ChatAddRegular />} onClick={newChat} disabled={saving} aria-label={t("chat.newChat" as TK)} />
        </Tooltip>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content={t("chat.moreActions" as TK)} relationship="label">
              <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label={t("chat.moreActions" as TK)} />
            </Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<SettingsRegular />} onClick={() => {
                setSettingsDraft({ temperature, maxTokens });
                setSettingsOpen(true);
              }}>
                {t("chat.settingsTooltip" as TK)}
              </MenuItem>
              <MenuItem icon={<SparkleRegular />} disabled={isArchived} onClick={() => setResourcesOpen(true)}>
                {t("chat.resources" as TK)}
              </MenuItem>
              <MenuItem icon={<ChatRegular />} disabled={!active || isArchived} onClick={() => setGrantsOpen(true)}>
                {t("chatGrants.title" as TK)}
              </MenuItem>
              <MenuItem icon={<ArrowSyncRegular />} onClick={() => void loadModels()}>
                {t("chat.reloadModels" as TK)}
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
    </div>
  );

  return (
    <div className={styles.page}>
      <div className={styles.layout}>
        <ConversationSidebar
          mobileOpen={historyOpen}
          onMobileClose={() => setHistoryOpen(false)}
          runUsage={usage}
          items={sidebar?.items ?? []}
          total={sidebar?.total ?? 0}
          offset={offset}
          limit={PAGE_LIMIT}
          loading={!sidebar && !list.error}
          error={list.error}
          selectedId={selectedId}
          archived={archived}
          busy={saving || regenerating}
          usage={storageUsage}
          onArchivedChange={(next) => {
            setArchived(next);
            setOffset(0);
          }}
          onSelect={selectConversation}
          onNew={newChat}
          onRefresh={() => {
            if (selectedId != null && !abortRef.current) watchRun(selectedId);
            list.reload();
            refreshDetail();
            messages.reload();
            usageRefresh();
          }}
          onPage={setOffset}
          onRename={busy ? undefined : (conversation) => {
            setRenameFor(conversation);
            setRenameTitle(conversation.title);
          }}
          onArchive={busy ? undefined : (conversation) =>
            void setConversationArchived(conversation, conversation.archived_at == null)
          }
          onDelete={busy ? undefined : (conversation) => void deleteConversation(conversation)}
        />
        <div className={styles.main}>
          {topbar ? createPortal(toolbar, topbar) : toolbar}
          {modelsError ? (
            <div className={styles.banner}>
              <Text size={200}>{modelsError}</Text>
            </div>
          ) : null}
          {streamError || pollError ? (
            <MessageBar intent="warning" style={{ marginBottom: 8 }}>
              <MessageBarBody>
                {pollError || streamError}
                {pollError && selectedId != null && (
                  <Tooltip content={t("common.refresh" as TK)} relationship="label">
                    <Button
                      appearance="subtle"
                      icon={<ArrowSyncRegular />}
                      aria-label={t("common.refresh" as TK)}
                      onClick={() => {
                        abortRef.current?.abort();
                        setPollError(null);
                        watchRun(selectedId, snapshot?.content);
                        refreshDetail();
                        messages.reload();
                      }}
                    />
                  </Tooltip>
                )}
              </MessageBarBody>
            </MessageBar>
          ) : null}
          {selectedId != null && sourceLogId != null ? (
            <MessageBar intent="info" style={{ marginBottom: 8 }}>
              <MessageBarBody>
                {t("chatLink.logSource" as TK).replace("{id}", String(sourceLogId))}
              </MessageBarBody>
            </MessageBar>
          ) : null}
          {active ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              <Text weight="semibold" truncate wrap={false} title={active.title} style={{ minWidth: 0, flex: 1 }}>
                {active.title}
              </Text>
            </div>
          ) : null}
          <div className={styles.threadScroll} ref={threadRef} onScroll={onThreadScroll} role="log">
            {selectedId != null && !live.length && !snapshot && threadError ? (
              <ErrorText error={threadError} />
            ) : selectedId != null && !live.length && !snapshot && !page ? (
              <Loading />
            ) : displayItems.length === 0 ? (
              <div className={styles.welcome}>
                <span className={styles.welcomeMark}>
                  <SparkleRegular />
                </span>
                <Text size={600} weight="semibold" block style={{ textAlign: "center" }}>
                  {t("chat.greeting" as TK)}
                </Text>
                {!isArchived && examples.length > 0 ? (
                  <div className={styles.examples}>
                    {examples.map((ex) => (
                      <button key={ex} className={styles.example} onClick={() => useExample(ex)}>
                        {ex}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className={styles.thread}>
                <ChatMessages
                  messages={displayItems}
                  pinnedId={pinnedId}
                  onAction={canAct ? handleMessageAction : undefined}
                  onCopy={(text) => copyChatText(text, notify, t)}
                />
              </div>
            )}
          </div>
          {!busy && !saving && !regenerating && page && page.total > PAGE_LIMIT ? (
            <Pager
              total={page.total}
              offset={page.offset}
              limit={PAGE_LIMIT}
              onChange={(next) => {
                setMessageOffset(next);
                if (pinnedId != null || sourceLogId != null)
                  patchQuery({ message: null, request_log_id: null });
              }}
            />
          ) : null}
          {isArchived && active ? (
            <div className={styles.archivedFooter}>
              <Text>{t("chatBranch.archived" as TK)}</Text>
              <Button
                disabled={busy || saving || checkingRun || detail.refreshing || detail.data?.revision !== revision}
                onClick={() => void setConversationArchived(active, false)}
              >
                {t("chat.restore" as TK)}
              </Button>
            </div>
          ) : <ChatComposer
            modelPicker={topbar ? modelPicker : null}
            input={input}
            onInputChange={setInput}
            onSend={() => void send()}
            onStop={stop}
            busy={busy && cancellableId != null}
            disabled={busy ? cancellableId == null : locked || regenerating}
            inputRef={composerRef}
          />}
        </div>
      </div>
      <FormOverlay
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={t("chat.settingsTooltip" as TK)}
        mode={overlayMode}
        dirty={settingsDraft.temperature !== temperature || settingsDraft.maxTokens !== maxTokens}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" disabled={!validTemperature || !validTokens} onClick={() => {
              setTemperature(settingsDraft.temperature);
              setMaxTokens(settingsDraft.maxTokens);
              setSettingsOpen(false);
            }}>
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%", minWidth: 0 }}>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {t("chat.personaHint" as TK)}
          </Text>
          <Field label={t("chat.temperature" as TK)} validationMessage={!validTemperature ? t("chat.invalidTemperature" as TK) : undefined}>
            <Input
              value={settingsDraft.temperature}
              type="number"
              min={0}
              max={2}
              step={0.1}
              onChange={(_, d) => setSettingsDraft({ ...settingsDraft, temperature: d.value })}
              placeholder="0 – 2"
            />
          </Field>
          <Field label={t("chat.maxTokens" as TK)} validationMessage={!validTokens ? t("chat.invalidMaxTokens" as TK) : undefined}>
            <Input
              value={settingsDraft.maxTokens}
              type="number"
              min={1}
              max={32768}
              step={1}
              onChange={(_, d) => setSettingsDraft({ ...settingsDraft, maxTokens: d.value })}
              placeholder={String(defaultMaxTokens)}
            />
          </Field>
        </div>
      </FormOverlay>
      <FormOverlay
        open={resourcesOpen}
        onClose={() => setResourcesOpen(false)}
        title={t("chat.resources" as TK)}
        mode={overlayMode}
        width={900}
        showClose
      >
        <ChatResources
          revisionId={selectedPersona}
          onChange={(id) => void changeSettings({ persona_revision_id: id })}
          disabled={readOnly}
        />
      </FormOverlay>
      <FormOverlay
        open={grantsOpen}
        onClose={() => setGrantsOpen(false)}
        title={t("chatGrants.title" as TK)}
        mode={overlayMode}
        width={720}
        showClose
      >
        {selectedId != null && !isArchived ? <ChatGrants conversationId={selectedId} running={busy} /> : null}
      </FormOverlay>
      <FormOverlay
        open={renameFor !== null}
        onClose={() => setRenameFor(null)}
        title={t("chat.rename" as TK)}
        mode={overlayMode}
        dirty={renameFor !== null && renameTitle !== renameFor.title}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button appearance="primary" onClick={() => void renameConversation()}>
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <Field label={t("chat.title" as TK)}>
          <Input value={renameTitle} onChange={(_, d) => setRenameTitle(d.value)} maxLength={200} />
        </Field>
      </FormOverlay>
    </div>
  );
}
