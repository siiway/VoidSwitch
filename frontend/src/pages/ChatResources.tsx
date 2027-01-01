import {
  Badge,
  Button,
  Input,
  Tab,
  TabList,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowSyncRegular,
  BotRegular,
  CheckmarkCircleRegular,
  DeleteRegular,
  DocumentTextRegular,
  EditRegular,
  KeyRegular,
  PlugConnectedRegular,
  ProhibitedRegular,
  WrenchRegular,
} from "@fluentui/react-icons";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type { Translations } from "../i18n/locales/en";
import { queryEnum, useQueryState } from "../lib/queryState";
import { useOverlayMode } from "../lib/prefs";
import { normalizeSkillFiles, readZipTextFiles } from "../lib/zip";
import {
  Field,
CheckboxField,
  DataTable,
  EmptyState,
  ErrorText,
  FormOverlay,
  Loading,
  PasswordInput,
  SearchSelect,
  Select,
  type SearchChoice,
  useAsync,
  useConfirm,
  useNotify,
} from "../components/ui";

interface ChatResourcesProps {
  revisionId: number | null;
  onChange: (id: number | null) => void;
  disabled: boolean;
}

interface Persona {
  id: number;
  revision_id: number;
  name: string;
  prompt: string;
  skill_ids: number[];
  mcp_ids: number[];
}

interface Skill {
  id: number;
  name: string;
  files: Record<string, string>;
  enabled: boolean;
}

interface MCPService {
  id: number;
  name: string;
  configured: boolean;
}

interface CatalogService {
  id: number;
  name: string;
  url: string;
  transport: "http" | "sse";
  enabled: boolean;
  group_ids: number[] | null;
}

interface RoleGroup {
  id: number;
  name: string;
}

interface PersonaDraft {
  id: number | null;
  name: string;
  prompt: string;
  skillIds: string[];
  mcpIds: string[];
}

interface SkillReference {
  path: string;
  body: string;
}

interface SkillDraft {
  id: number | null;
  name: string;
  enabled: boolean;
  main: string;
  refs: SkillReference[];
}

interface CatalogDraft {
  id: number | null;
  name: string;
  url: string;
  transport: "http" | "sse";
  enabled: boolean;
  scope: "all" | "groups";
  groupIds: string[];
}

const SKILL_REF_SLOTS = 15;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validReferencePath(path: string): boolean {
  if (
    !path.startsWith("references/") ||
    new TextEncoder().encode(path).length > 180 ||
    path.includes("\\") ||
    path.includes(":") ||
    /\p{Cc}/u.test(path)
  ) {
    return false;
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".txt");
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
    minWidth: 0,
  },
  dim: {
    color: tokens.colorNeutralForeground3,
  },
  warn: {
    color: tokens.colorStatusWarningForeground1,
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "10px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    background: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  scopeBox: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "10px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    background: tokens.colorNeutralBackground1,
    minWidth: 0,
  },
  promptPreview: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: "120px",
    overflowY: "auto",
    padding: "8px",
    borderRadius: tokens.borderRadiusMedium,
    background: tokens.colorNeutralBackground2,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground1,
    userSelect: "text",
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
    marginTop: "4px",
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    marginTop: "10px",
    marginBottom: "8px",
  },
  ellipsis: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    maxWidth: "100%",
  },
  refRow: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "8px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    minWidth: 0,
  },
  refHead: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
  },
});

export function ChatResources({ revisionId, onChange, disabled }: ChatResourcesProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  type TK = keyof Translations;
  const notify = useNotify();
  const confirm = useConfirm();
  const overlayMode = useOverlayMode();
  const { isOwner } = useAuth();
  const [tab, setTab] = useQueryState(
    "chatResourcesTab",
    "personas",
    queryEnum(["personas", "skills", "mcp", "catalog"] as const, "personas"),
  );
  const activeTab = !isOwner && tab === "catalog" ? "personas" : tab;

  const personas = useAsync<{ items: Persona[] }>(
    () => api.get("/api/me/chat/personas"),
    [],
  );
  const skills = useAsync<{ items: Skill[] }>(
    () => api.get("/api/me/chat/skills"),
    [],
  );
  const mcp = useAsync<{ items: MCPService[] }>(
    () => api.get("/api/me/chat/mcp"),
    [],
  );
  const catalog = useAsync<{ items: CatalogService[] }>(
    () =>
      isOwner
        ? api.get<{ items: CatalogService[] }>("/api/me/chat/mcp/catalog")
        : Promise.resolve({ items: [] as CatalogService[] }),
    [isOwner],
  );
  const roleGroups = useAsync<RoleGroup[]>(
    () =>
      isOwner
        ? api.get<RoleGroup[]>("/api/admin/role-groups")
        : Promise.resolve([] as RoleGroup[]),
    [isOwner],
  );

  const personaItems = (personas.data?.items ?? []).map((persona) => ({
    ...persona,
    skill_ids: persona.skill_ids ?? [],
    mcp_ids: persona.mcp_ids ?? [],
  }));
  const skillItems = skills.data?.items ?? [];
  const mcpItems = mcp.data?.items ?? [];
  const catalogItems = catalog.data?.items ?? [];
  const groupItems = roleGroups.data ?? [];
  const selectedPersona =
    revisionId == null
      ? null
      : (personaItems.find((persona) => persona.revision_id === revisionId) ?? null);

  const [personaDraft, setPersonaDraft] = useState<PersonaDraft | null>(null);
  const [personaBase, setPersonaBase] = useState("");
  const [skillDraft, setSkillDraft] = useState<SkillDraft | null>(null);
  const [skillBase, setSkillBase] = useState("");
  const [credentialFor, setCredentialFor] = useState<MCPService | null>(null);
  const [credentialValue, setCredentialValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [catalogDraft, setCatalogDraft] = useState<CatalogDraft | null>(null);
  const [catalogBase, setCatalogBase] = useState("");

  const refreshing =
    personas.refreshing ||
    skills.refreshing ||
    mcp.refreshing ||
    (isOwner && (catalog.refreshing || roleGroups.refreshing));

  function refreshAll() {
    personas.reload();
    skills.reload();
    mcp.reload();
    if (isOwner) {
      catalog.reload();
      roleGroups.reload();
    }
  }

  const personaOptions: SearchChoice[] = personaItems.map((persona) => ({
    value: String(persona.revision_id),
    label: persona.name,
    keywords: [persona.name, persona.prompt.slice(0, 200)],
  }));
  if (
    !personas.loading &&
    revisionId != null &&
    !personaItems.some((persona) => persona.revision_id === revisionId)
  ) {
    personaOptions.push({
      value: String(revisionId),
      label: t("chatResources.personaHistoricalOption" as TK).replace(
        "{id}",
        String(revisionId),
      ),
      disabled: true,
    });
  }

  function selectPersona(values: string[]) {
    if (disabled) return;
    const raw = values[0];
    if (!raw) {
      onChange(null);
      return;
    }
    const next = Number(raw);
    if (Number.isInteger(next) && next > 0) onChange(next);
  }

  function skillLabel(id: number): string {
    const skill = skillItems.find((item) => item.id === id);
    if (!skill) {
      return t("chatResources.personaUnavailableOption" as TK).replace("{id}", String(id));
    }
    return skill.enabled
      ? skill.name
      : t("chatResources.personaDisabledOption" as TK).replace("{name}", skill.name);
  }

  function mcpLabel(id: number): string {
    const service = mcpItems.find((item) => item.id === id);
    return service
      ? service.name
      : t("chatResources.personaUnavailableOption" as TK).replace("{id}", String(id));
  }

  function openPersonaCreate() {
    const draft: PersonaDraft = {
      id: null,
      name: "",
      prompt: "",
      skillIds: [],
      mcpIds: [],
    };
    setPersonaDraft(draft);
    setPersonaBase(JSON.stringify(draft));
  }

  function openPersonaEdit(persona: Persona) {
    const draft: PersonaDraft = {
      id: persona.id,
      name: persona.name,
      prompt: persona.prompt,
      skillIds: persona.skill_ids.map(String),
      mcpIds: persona.mcp_ids.map(String),
    };
    setPersonaDraft(draft);
    setPersonaBase(JSON.stringify(draft));
  }

  const currentSkillIds = personaDraft?.skillIds ?? [];
  const currentMcpIds = personaDraft?.mcpIds ?? [];
  const skillOptions: SearchChoice[] = skillItems.map((skill) => {
    const value = String(skill.id);
    const selected = currentSkillIds.includes(value);
    return {
      value,
      label: skill.enabled
        ? skill.name
        : t("chatResources.personaDisabledOption" as TK).replace("{name}", skill.name),
      keywords: [skill.name],
      disabled: !selected && (!skill.enabled || currentSkillIds.length >= 8),
    };
  });
  for (const id of currentSkillIds) {
    if (!skillItems.some((skill) => String(skill.id) === id)) {
      skillOptions.push({
        value: id,
        label: t("chatResources.personaUnavailableOption" as TK).replace("{id}", id),
      });
    }
  }
  const mcpOptions: SearchChoice[] = mcpItems.map((service) => {
    const value = String(service.id);
    const selected = currentMcpIds.includes(value);
    return {
      value,
      label: service.name,
      keywords: [service.name],
      disabled: !selected && currentMcpIds.length >= 4,
    };
  });
  for (const id of currentMcpIds) {
    if (!mcpItems.some((service) => String(service.id) === id)) {
      mcpOptions.push({
        value: id,
        label: t("chatResources.personaUnavailableOption" as TK).replace("{id}", id),
      });
    }
  }

  async function savePersona() {
    if (!personaDraft || disabled || saving) return;
    const name = personaDraft.name.trim();
    if (!name) {
      notify(t("chatResources.personaNameRequired" as TK), undefined, "error");
      return;
    }
    if (personaDraft.skillIds.length > 8 || personaDraft.mcpIds.length > 4) {
      notify(
        t("chatResources.personaLimit" as TK).replace(
          "{count}",
          personaDraft.skillIds.length > 8 ? "8" : "4",
        ),
        undefined,
        "error",
      );
      return;
    }
    const body = {
      name,
      prompt: personaDraft.prompt,
      skill_ids: personaDraft.skillIds
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0),
      mcp_ids: personaDraft.mcpIds
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0),
    };
    try {
      setSaving(true);
      if (personaDraft.id == null) {
        await api.post("/api/me/chat/personas", body);
      } else {
        await api.patch(`/api/me/chat/personas/${personaDraft.id}`, body);
      }
      setPersonaDraft(null);
      personas.reload();
      notify(t("chatResources.personaSaved" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.saveFailed" as TK), messageOf(error), "error");
    } finally {
      setSaving(false);
    }
  }

  async function removePersona(persona: Persona) {
    if (disabled) return;
    const ok = await confirm({
      title: t("chatResources.personaDeleteTitle" as TK),
      message: t("chatResources.personaDeleteMsg" as TK).replace("{name}", persona.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/chat/personas/${persona.id}`);
      personas.reload();
      notify(t("chatResources.personaDeleted" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.deleteFailed" as TK), messageOf(error), "error");
    }
  }

  function openSkillCreate() {
    const draft: SkillDraft = {
      id: null,
      name: "",
      enabled: true,
      main: "",
      refs: [],
    };
    setSkillDraft(draft);
    setSkillBase(JSON.stringify(draft));
  }

  function openSkillEdit(skill: Skill) {
    const refs = Object.entries(skill.files)
      .filter(([path]) => path !== "SKILL.md")
      .map(([path, body]) => ({ path, body }));
    const draft: SkillDraft = {
      id: skill.id,
      name: skill.name,
      enabled: skill.enabled,
      main: skill.files["SKILL.md"] ?? "",
      refs,
    };
    setSkillDraft(draft);
    setSkillBase(JSON.stringify(draft));
  }

  const skillZipRef = useRef<HTMLInputElement>(null);
  const skillFolderRef = useRef<HTMLInputElement>(null);

  function applyUploadedSkillFiles(raw: Record<string, string>, fallbackName: string) {
    const files = normalizeSkillFiles(raw);
    const main = files["SKILL.md"];
    if (main === undefined) {
      notify(t("chatResources.skillUploadNoMain" as TK), undefined, "error");
      return;
    }
    const refs = Object.entries(files)
      .filter(([path]) => path !== "SKILL.md")
      .slice(0, SKILL_REF_SLOTS)
      .map(([path, body]) => ({ path, body }));
    setSkillDraft((draft) =>
      draft
        ? {
            ...draft,
            name: draft.name.trim() || fallbackName,
            main,
            refs,
          }
        : draft,
    );
  }

  async function onSkillZipPicked(file: File) {
    try {
      const files = await readZipTextFiles(file);
      const name = file.name.replace(/\.zip$/i, "");
      applyUploadedSkillFiles(files, name);
    } catch (e) {
      notify(t("chatResources.skillUploadFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  async function onSkillFolderPicked(list: FileList | null) {
    if (!list || list.length === 0) return;
    try {
      const files: Record<string, string> = {};
      let root = "";
      for (const file of Array.from(list)) {
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        if (!root) root = rel.split("/")[0] ?? "";
        files[rel] = await file.text();
      }
      applyUploadedSkillFiles(files, root);
    } catch (e) {
      notify(t("chatResources.skillUploadFailed" as TK), e instanceof Error ? e.message : String(e), "error");
    }
  }

  function addSkillRef() {
    setSkillDraft((draft) =>
      draft && draft.refs.length < SKILL_REF_SLOTS
        ? { ...draft, refs: [...draft.refs, { path: "references/", body: "" }] }
        : draft,
    );
  }

  function updateSkillRef(index: number, field: "path" | "body", value: string) {
    setSkillDraft((draft) => {
      if (!draft || index >= draft.refs.length) return draft;
      const refs = draft.refs.map((ref, current) =>
        current === index
          ? field === "path"
            ? { ...ref, path: value }
            : { ...ref, body: value }
          : ref,
      );
      return { ...draft, refs };
    });
  }

  function removeSkillRef(index: number) {
    setSkillDraft((draft) =>
      draft ? { ...draft, refs: draft.refs.filter((_, current) => current !== index) } : draft,
    );
  }

  async function saveSkill() {
    if (!skillDraft || disabled || saving) return;
    const name = skillDraft.name.trim();
    if (!name) {
      notify(t("chatResources.skillNameRequired" as TK), undefined, "error");
      return;
    }
    if (!skillDraft.main.trim()) {
      notify(t("chatResources.skillMainRequired" as TK), undefined, "error");
      return;
    }
    if (skillDraft.refs.length + 1 > 16) {
      notify(t("chatResources.skillTooManyFiles" as TK), undefined, "error");
      return;
    }
    if (skillDraft.main.trimStart().startsWith("#!")) {
      notify(t("chatResources.skillScriptRejected" as TK), "SKILL.md", "error");
      return;
    }
    const files: Record<string, string> = { "SKILL.md": skillDraft.main };
    const seen = new Set(["skill.md"]);
    for (const ref of skillDraft.refs) {
      const path = ref.path.trim();
      if (!validReferencePath(path)) {
        notify(t("chatResources.skillRefInvalid" as TK), path || undefined, "error");
        return;
      }
      const lower = path.toLowerCase();
      if (seen.has(lower)) {
        notify(
          t("chatResources.skillRefDuplicate" as TK).replace("{path}", path),
          undefined,
          "error",
        );
        return;
      }
      seen.add(lower);
      if (ref.body.trimStart().startsWith("#!")) {
        notify(t("chatResources.skillScriptRejected" as TK), path, "error");
        return;
      }
      files[path] = ref.body;
    }
    const body = {
      name,
      files,
      enabled: skillDraft.enabled,
    };
    try {
      setSaving(true);
      if (skillDraft.id == null) {
        await api.post("/api/me/chat/skills", body);
      } else {
        await api.patch(`/api/me/chat/skills/${skillDraft.id}`, body);
      }
      setSkillDraft(null);
      skills.reload();
      notify(t("chatResources.skillSaved" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.saveFailed" as TK), messageOf(error), "error");
    } finally {
      setSaving(false);
    }
  }

  async function toggleSkill(skill: Skill) {
    if (disabled) return;
    try {
      await api.patch(`/api/me/chat/skills/${skill.id}`, { enabled: !skill.enabled });
      skills.reload();
    } catch (error) {
      notify(t("chatResources.skillToggleFailed" as TK), messageOf(error), "error");
    }
  }

  async function removeSkill(skill: Skill) {
    if (disabled) return;
    const ok = await confirm({
      title: t("chatResources.skillDeleteTitle" as TK),
      message: t("chatResources.skillDeleteMsg" as TK).replace("{name}", skill.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/chat/skills/${skill.id}`);
      skills.reload();
      notify(t("chatResources.skillDeleted" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.deleteFailed" as TK), messageOf(error), "error");
    }
  }

  function openCredential(service: MCPService) {
    setCredentialFor(service);
    setCredentialValue("");
  }

  function closeCredential() {
    setCredentialFor(null);
    setCredentialValue("");
  }

  async function saveCredential() {
    if (!credentialFor || disabled || saving) return;
    if (!credentialValue) {
      notify(t("chatResources.mcpCredentialRequired" as TK), undefined, "error");
      return;
    }
    if (/[\p{White_Space}\p{Cc}]/u.test(credentialValue) || new TextEncoder().encode(credentialValue).length > 4096) {
      notify(t("chatResources.mcpCredentialInvalid" as TK), undefined, "error");
      return;
    }
    try {
      setSaving(true);
      await api.put(`/api/me/chat/mcp/${credentialFor.id}`, {
        credential: credentialValue,
      });
      closeCredential();
      mcp.reload();
      notify(t("chatResources.mcpCredentialSaved" as TK), undefined, "success");
    } catch {
      notify(t("common.saveFailed" as TK), undefined, "error");
    } finally {
      setSaving(false);
    }
  }

  async function clearCredential(service: MCPService) {
    if (disabled) return;
    const ok = await confirm({
      title: t("chatResources.mcpCredentialTitleClear" as TK),
      message: t("chatResources.mcpCredentialClearMsg" as TK).replace("{name}", service.name),
      confirmLabel: t("common.confirm" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/chat/mcp/${service.id}`);
      mcp.reload();
      notify(t("chatResources.mcpCredentialCleared" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.deleteFailed" as TK), messageOf(error), "error");
    }
  }

  function openCatalogCreate() {
    const draft: CatalogDraft = {
      id: null,
      name: "",
      url: "",
      transport: "http",
      enabled: false,
      scope: "all",
      groupIds: [],
    };
    setCatalogDraft(draft);
    setCatalogBase(JSON.stringify(draft));
  }

  function openCatalogEdit(service: CatalogService) {
    const draft: CatalogDraft = {
      id: service.id,
      name: service.name,
      url: service.url,
      transport: service.transport,
      enabled: service.enabled,
      scope: service.group_ids === null ? "all" : "groups",
      groupIds: (service.group_ids ?? []).map(String),
    };
    setCatalogDraft(draft);
    setCatalogBase(JSON.stringify(draft));
  }

  async function saveCatalog() {
    if (!catalogDraft || disabled || saving || !isOwner) return;
    const name = catalogDraft.name.trim();
    const url = catalogDraft.url.trim();
    if (!name) {
      notify(t("chatResources.catalogNameRequired" as TK), undefined, "error");
      return;
    }
    if (!/^https:\/\/[^\s@/?#]+(?:\/[^\s?#]*)?$/i.test(url) || !URL.canParse(url) || new TextEncoder().encode(url).length > 2048) {
      notify(t("chatResources.catalogUrlInvalid" as TK), undefined, "error");
      return;
    }
    const body = {
      name,
      url,
      transport: catalogDraft.transport,
      enabled: catalogDraft.enabled,
      group_ids:
        catalogDraft.scope === "all"
          ? null
          : catalogDraft.groupIds
              .map(Number)
              .filter((id) => Number.isInteger(id) && id > 0),
    };
    try {
      setSaving(true);
      if (catalogDraft.id == null) {
        await api.post("/api/me/chat/mcp/catalog", body);
      } else {
        await api.patch(`/api/me/chat/mcp/catalog/${catalogDraft.id}`, body);
      }
      setCatalogDraft(null);
      catalog.reload();
      mcp.reload();
      notify(t("chatResources.catalogSaved" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.saveFailed" as TK), messageOf(error), "error");
    } finally {
      setSaving(false);
    }
  }

  async function toggleCatalog(service: CatalogService) {
    if (disabled) return;
    try {
      await api.patch(`/api/me/chat/mcp/catalog/${service.id}`, {
        enabled: !service.enabled,
      });
      catalog.reload();
      mcp.reload();
    } catch (error) {
      notify(t("chatResources.catalogToggleFailed" as TK), messageOf(error), "error");
    }
  }

  async function removeCatalog(service: CatalogService) {
    if (disabled) return;
    const ok = await confirm({
      title: t("chatResources.catalogDeleteTitle" as TK),
      message: t("chatResources.catalogDeleteMsg" as TK).replace("{name}", service.name),
      confirmLabel: t("common.delete" as TK),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`/api/me/chat/mcp/catalog/${service.id}`);
      catalog.reload();
      mcp.reload();
      notify(t("chatResources.catalogDeleted" as TK), undefined, "success");
    } catch (error) {
      notify(t("common.deleteFailed" as TK), messageOf(error), "error");
    }
  }

  function catalogAccess(service: CatalogService): string {
    if (service.group_ids === null) return t("chatResources.catalogScopeAll" as TK);
    if (service.group_ids.length === 0) return t("chatResources.catalogScopeNone" as TK);
    return service.group_ids
      .map((id) => groupItems.find((group) => group.id === id)?.name ?? `#${id}`)
      .join(", ");
  }

  return (
    <div className={styles.root}>
      <div className={styles.head}>
        <div style={{ minWidth: 0 }}>
          <Text weight="semibold" block>
            {t("chatResources.title" as TK)}
          </Text>
          <Text size={200} className={styles.dim} block>
            {t("chatResources.subtitle" as TK)}
          </Text>
        </div>
        <Tooltip content={t("common.refresh" as TK)} relationship="label">
          <Button
            appearance="subtle"
            icon={<ArrowSyncRegular />}
            onClick={refreshAll}
            disabled={refreshing}
            aria-label={t("common.refresh" as TK)}
          />
        </Tooltip>
      </div>

      <div className={styles.section}>
        <Text weight="semibold" size={300} block>
          {t("chatResources.personaSectionTitle" as TK)}
        </Text>
        <Field label={t("chatResources.personaSelectLabel" as TK)}>
          <SearchSelect
            label={t("chatResources.personaSelectLabel" as TK)}
            value={revisionId != null ? [String(revisionId)] : []}
            onChange={selectPersona}
            options={personaOptions}
            disabled={disabled || personas.loading}
            loading={personas.loading}
            empty={t("chatResources.personaEmptyTitle" as TK)}
            noMatch={t("common.noMatch" as TK)}
          />
        </Field>
        {personas.error ? <ErrorText error={personas.error} /> : null}
        {!personas.loading && !personas.error && revisionId != null && !selectedPersona ? (
          <Text size={200} className={styles.warn} block>
            {t("chatResources.personaCurrentMissing" as TK)}
          </Text>
        ) : null}
        {selectedPersona ? (
          <div className={styles.scopeBox}>
            <Text weight="semibold" size={200} block>
              {t("chatResources.personaScopeTitle" as TK)}
            </Text>
            <Text size={100} className={styles.dim} block>
              {t("chatResources.personaScopeHint" as TK)}
            </Text>
            <div>
              <Text weight="semibold" size={200} block>
                {t("chatResources.personaPromptPreview" as TK)}
              </Text>
              <div className={styles.promptPreview}>{selectedPersona.prompt || "—"}</div>
            </div>
            <div>
              <Text weight="semibold" size={200} block>
                {t("chatResources.personaSkillsLabel" as TK)}
              </Text>
              <div className={styles.chips}>
                {selectedPersona.skill_ids.length === 0 ? (
                  <Text size={200} className={styles.dim}>
                    {t("chatResources.personaNoSkills" as TK)}
                  </Text>
                ) : (
                  selectedPersona.skill_ids.map((id) => (
                    <Badge key={id} appearance="tint">
                      {skillLabel(id)}
                    </Badge>
                  ))
                )}
              </div>
            </div>
            <div>
              <Text weight="semibold" size={200} block>
                {t("chatResources.personaMcpLabel" as TK)}
              </Text>
              <div className={styles.chips}>
                {selectedPersona.mcp_ids.length === 0 ? (
                  <Text size={200} className={styles.dim}>
                    {t("chatResources.personaNoMcp" as TK)}
                  </Text>
                ) : (
                  selectedPersona.mcp_ids.map((id) => (
                    <Badge key={id} appearance="tint">
                      {mcpLabel(id)}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <TabList
        selectedValue={activeTab}
        onTabSelect={(_, data) => setTab(String(data.value))}
        style={{ overflowX: "auto" }}
      >
        <Tab value="personas">{t("chatResources.tabPersonas" as TK)}</Tab>
        <Tab value="skills">{t("chatResources.tabSkills" as TK)}</Tab>
        <Tab value="mcp">{t("chatResources.tabMcp" as TK)}</Tab>
        {isOwner ? <Tab value="catalog">{t("chatResources.tabCatalog" as TK)}</Tab> : null}
      </TabList>

      {activeTab === "personas" ? (
        <div>
          <div className={styles.toolbar}>
            <Text size={200} className={styles.dim}>
              {t("chatResources.personaManageHint" as TK)}
            </Text>
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={openPersonaCreate}
              disabled={disabled}
            >
              {t("chatResources.personaAdd" as TK)}
            </Button>
          </div>
          {personas.loading ? (
            <Loading />
          ) : personas.error ? (
            <ErrorText error={personas.error} />
          ) : personaItems.length === 0 ? (
            <EmptyState
              icon={<BotRegular />}
              title={t("chatResources.personaEmptyTitle" as TK)}
              description={t("chatResources.personaEmptyDesc" as TK)}
            />
          ) : (
            <DataTable ariaLabel={t("chatResources.tabPersonas" as TK)} minWidth={640}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>{t("chatResources.personaName" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.personaPrompt" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.personaBindings" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("common.actions" as TK)}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {personaItems.map((persona) => (
                  <TableRow key={persona.id}>
                    <TableCell>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text weight="semibold">{persona.name}</Text>
                        {persona.revision_id === revisionId ? (
                          <Badge appearance="tint" color="brand">
                            {t("chatResources.personaInUse" as TK)}
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell style={{ maxWidth: 280 }}>
                      <span className={styles.ellipsis} title={persona.prompt}>
                        {persona.prompt || "—"}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Text size={200} className={styles.dim}>
                        {persona.skill_ids.length} / {persona.mcp_ids.length}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <Tooltip content={t("common.edit" as TK)} relationship="label">
                        <Button
                          appearance="subtle"
                          icon={<EditRegular />}
                          onClick={() => openPersonaEdit(persona)}
                          disabled={disabled}
                          aria-label={t("common.edit" as TK)}
                        />
                      </Tooltip>
                      <Tooltip content={t("common.delete" as TK)} relationship="label">
                        <Button
                          appearance="subtle"
                          icon={<DeleteRegular />}
                          onClick={() => void removePersona(persona)}
                          disabled={disabled}
                          aria-label={t("common.delete" as TK)}
                        />
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </DataTable>
          )}
        </div>
      ) : null}

      {activeTab === "skills" ? (
        <div>
          <div className={styles.toolbar}>
            <Text size={200} className={styles.dim}>
              {t("chatResources.skillFilesHint" as TK)}
            </Text>
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={openSkillCreate}
              disabled={disabled}
            >
              {t("chatResources.skillsAdd" as TK)}
            </Button>
          </div>
          {skills.loading ? (
            <Loading />
          ) : skills.error ? (
            <ErrorText error={skills.error} />
          ) : skillItems.length === 0 ? (
            <EmptyState
              icon={<DocumentTextRegular />}
              title={t("chatResources.skillEmptyTitle" as TK)}
              description={t("chatResources.skillEmptyDesc" as TK)}
            />
          ) : (
            <DataTable ariaLabel={t("chatResources.tabSkills" as TK)} minWidth={640}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>{t("chatResources.skillName" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.skillFiles" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.skillStatus" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("common.actions" as TK)}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {skillItems.map((skill) => {
                  const paths = Object.keys(skill.files);
                  return (
                    <TableRow key={skill.id}>
                      <TableCell>
                        <Text weight="semibold">{skill.name}</Text>
                      </TableCell>
                      <TableCell style={{ maxWidth: 320 }}>
                        <Text size={200} block>
                          {t("chatResources.skillFilesCount" as TK).replace(
                            "{count}",
                            String(paths.length),
                          )}
                        </Text>
                        <span className={styles.ellipsis} title={paths.join(", ")}>
                          <Text size={100} className={styles.dim}>
                            {paths.join(", ")}
                          </Text>
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          appearance="filled"
                          color={skill.enabled ? "success" : "subtle"}
                        >
                          {skill.enabled
                            ? t("common.enabled" as TK)
                            : t("common.disabled" as TK)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Tooltip
                          content={
                            skill.enabled
                              ? t("common.disable" as TK)
                              : t("common.enable" as TK)
                          }
                          relationship="label"
                        >
                          <Button
                            appearance="subtle"
                            icon={
                              skill.enabled ? (
                                <ProhibitedRegular />
                              ) : (
                                <CheckmarkCircleRegular />
                              )
                            }
                            onClick={() => void toggleSkill(skill)}
                            disabled={disabled}
                            aria-label={
                              skill.enabled
                                ? t("common.disable" as TK)
                                : t("common.enable" as TK)
                            }
                          />
                        </Tooltip>
                        <Tooltip content={t("common.edit" as TK)} relationship="label">
                          <Button
                            appearance="subtle"
                            icon={<EditRegular />}
                            onClick={() => openSkillEdit(skill)}
                            disabled={disabled}
                            aria-label={t("common.edit" as TK)}
                          />
                        </Tooltip>
                        <Tooltip content={t("common.delete" as TK)} relationship="label">
                          <Button
                            appearance="subtle"
                            icon={<DeleteRegular />}
                            onClick={() => void removeSkill(skill)}
                            disabled={disabled}
                            aria-label={t("common.delete" as TK)}
                          />
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </DataTable>
          )}
        </div>
      ) : null}

      {activeTab === "mcp" ? (
        <div>
          {mcp.loading ? (
            <Loading />
          ) : mcp.error ? (
            <ErrorText error={mcp.error} />
          ) : mcpItems.length === 0 ? (
            <EmptyState
              icon={<WrenchRegular />}
              title={t("chatResources.mcpEmptyTitle" as TK)}
              description={t("chatResources.mcpEmptyDesc" as TK)}
            />
          ) : (
            <DataTable ariaLabel={t("chatResources.tabMcp" as TK)} minWidth={520}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>{t("chatResources.mcpName" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.mcpStatus" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("common.actions" as TK)}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mcpItems.map((service) => (
                  <TableRow key={service.id}>
                    <TableCell>
                      <Text weight="semibold">{service.name}</Text>
                    </TableCell>
                    <TableCell>
                      <Badge
                        appearance="filled"
                        color={service.configured ? "success" : "subtle"}
                      >
                        {service.configured
                          ? t("chatResources.mcpConfigured" as TK)
                          : t("chatResources.mcpNotConfigured" as TK)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Tooltip
                        content={
                          service.configured
                            ? t("chatResources.mcpReplaceCredential" as TK)
                            : t("chatResources.mcpAddCredential" as TK)
                        }
                        relationship="label"
                      >
                        <Button
                          appearance="subtle"
                          icon={<KeyRegular />}
                          onClick={() => openCredential(service)}
                          disabled={disabled}
                          aria-label={
                            service.configured
                              ? t("chatResources.mcpReplaceCredential" as TK)
                              : t("chatResources.mcpAddCredential" as TK)
                          }
                        />
                      </Tooltip>
                      {service.configured ? (
                        <Tooltip
                          content={t("chatResources.mcpClearCredential" as TK)}
                          relationship="label"
                        >
                          <Button
                            appearance="subtle"
                            icon={<ProhibitedRegular />}
                            onClick={() => void clearCredential(service)}
                            disabled={disabled}
                            aria-label={t("chatResources.mcpClearCredential" as TK)}
                          />
                        </Tooltip>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </DataTable>
          )}
        </div>
      ) : null}

      {isOwner && activeTab === "catalog" ? (
        <div>
          <div className={styles.toolbar}>
            <Text size={200} className={styles.dim}>
              {t("chatResources.catalogScopeHintAll" as TK)}
            </Text>
            <Button
              appearance="primary"
              icon={<AddRegular />}
              onClick={openCatalogCreate}
              disabled={disabled}
            >
              {t("chatResources.catalogAdd" as TK)}
            </Button>
          </div>
          {catalog.loading ? (
            <Loading />
          ) : catalog.error ? (
            <ErrorText error={catalog.error} />
          ) : catalogItems.length === 0 ? (
            <EmptyState
              icon={<PlugConnectedRegular />}
              title={t("chatResources.catalogEmptyTitle" as TK)}
              description={t("chatResources.catalogEmptyDesc" as TK)}
            />
          ) : (
            <DataTable ariaLabel={t("chatResources.tabCatalog" as TK)} minWidth={760}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>{t("chatResources.catalogName" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.catalogUrl" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.catalogTransport" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.catalogStatus" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("chatResources.catalogScope" as TK)}</TableHeaderCell>
                  <TableHeaderCell>{t("common.actions" as TK)}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {catalogItems.map((service) => (
                  <TableRow key={service.id}>
                    <TableCell>
                      <Text weight="semibold">{service.name}</Text>
                    </TableCell>
                    <TableCell style={{ maxWidth: 280 }}>
                      <span className={styles.ellipsis} title={service.url}>
                        <Text font="monospace" size={200}>
                          {service.url}
                        </Text>
                      </span>
                    </TableCell>
                    <TableCell>{service.transport}</TableCell>
                    <TableCell>
                      <Badge
                        appearance="filled"
                        color={service.enabled ? "success" : "subtle"}
                      >
                        {service.enabled
                          ? t("common.enabled" as TK)
                          : t("common.disabled" as TK)}
                      </Badge>
                    </TableCell>
                    <TableCell style={{ maxWidth: 240 }}>
                      <span className={styles.ellipsis} title={catalogAccess(service)}>
                        {catalogAccess(service)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Tooltip
                        content={
                          service.enabled
                            ? t("common.disable" as TK)
                            : t("common.enable" as TK)
                        }
                        relationship="label"
                      >
                        <Button
                          appearance="subtle"
                          icon={
                            service.enabled ? (
                              <ProhibitedRegular />
                            ) : (
                              <CheckmarkCircleRegular />
                            )
                          }
                          onClick={() => void toggleCatalog(service)}
                          disabled={disabled}
                          aria-label={
                            service.enabled
                              ? t("common.disable" as TK)
                              : t("common.enable" as TK)
                          }
                        />
                      </Tooltip>
                      <Tooltip content={t("common.edit" as TK)} relationship="label">
                        <Button
                          appearance="subtle"
                          icon={<EditRegular />}
                          onClick={() => openCatalogEdit(service)}
                          disabled={disabled}
                          aria-label={t("common.edit" as TK)}
                        />
                      </Tooltip>
                      <Tooltip content={t("common.delete" as TK)} relationship="label">
                        <Button
                          appearance="subtle"
                          icon={<DeleteRegular />}
                          onClick={() => void removeCatalog(service)}
                          disabled={disabled}
                          aria-label={t("common.delete" as TK)}
                        />
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </DataTable>
          )}
        </div>
      ) : null}

      <FormOverlay
        open={personaDraft !== null}
        onClose={() => !saving && setPersonaDraft(null)}
        title={
          personaDraft?.id == null
            ? t("chatResources.personaAdd" as TK)
            : t("chatResources.personaEdit" as TK)
        }
        mode={overlayMode}
        dirty={personaDraft !== null && JSON.stringify(personaDraft) !== personaBase}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={disabled || saving || JSON.stringify(personaDraft) === personaBase}
              onClick={() => void savePersona()}
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div inert={saving} style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%", minWidth: 0 }}>
          <Text size={200} className={styles.dim}>
            {t("chatResources.personaManageHint" as TK)}
          </Text>
          <Field label={t("chatResources.personaName" as TK)}>
            <Input
              value={personaDraft?.name ?? ""}
              onChange={(_, data) =>
                setPersonaDraft((draft) =>
                  draft ? { ...draft, name: data.value } : draft,
                )
              }
              placeholder={t("chatResources.personaNamePlaceholder" as TK)}
            />
          </Field>
          <Field label={t("chatResources.personaPrompt" as TK)}>
            <Textarea
              value={personaDraft?.prompt ?? ""}
              onChange={(_, data) =>
                setPersonaDraft((draft) =>
                  draft ? { ...draft, prompt: data.value } : draft,
                )
              }
              placeholder={t("chatResources.personaPromptPlaceholder" as TK)}
              resize="vertical"
              textarea={{ style: { minHeight: 140 } }}
            />
          </Field>
          <Field
            label={t("chatResources.personaSkills" as TK)}
            hint={t("chatResources.personaSkillsHint" as TK)}
          >
            <SearchSelect
              label={t("chatResources.personaSkills" as TK)}
              multiple
              value={currentSkillIds}
              onChange={(next) =>
                setPersonaDraft((draft) =>
                  draft ? { ...draft, skillIds: next } : draft,
                )
              }
              options={skillOptions}
              loading={skills.loading}
              empty={t("chatResources.personaSkillsEmpty" as TK)}
              noMatch={t("common.noMatch" as TK)}
            />
          </Field>
          <Text size={100} className={styles.dim}>
            {t("chatResources.personaLimitHint" as TK)}
          </Text>
          <Field
            label={t("chatResources.personaMcp" as TK)}
            hint={t("chatResources.personaMcpHint" as TK)}
          >
            <SearchSelect
              label={t("chatResources.personaMcp" as TK)}
              multiple
              value={currentMcpIds}
              onChange={(next) =>
                setPersonaDraft((draft) =>
                  draft ? { ...draft, mcpIds: next } : draft,
                )
              }
              options={mcpOptions}
              loading={mcp.loading}
              empty={t("chatResources.personaMcpEmpty" as TK)}
              noMatch={t("common.noMatch" as TK)}
            />
          </Field>
        </div>
      </FormOverlay>

      <FormOverlay
        open={skillDraft !== null}
        onClose={() => !saving && setSkillDraft(null)}
        title={
          skillDraft?.id == null
            ? t("chatResources.skillsAdd" as TK)
            : t("chatResources.skillEdit" as TK)
        }
        mode={overlayMode}
        dirty={skillDraft !== null && JSON.stringify(skillDraft) !== skillBase}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={disabled || saving || JSON.stringify(skillDraft) === skillBase}
              onClick={() => void saveSkill()}
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div inert={saving} style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%", minWidth: 0 }}>
          <Field label={t("chatResources.skillName" as TK)}>
            <Input
              value={skillDraft?.name ?? ""}
              onChange={(_, data) =>
                setSkillDraft((draft) =>
                  draft ? { ...draft, name: data.value } : draft,
                )
              }
              placeholder={t("chatResources.skillNamePlaceholder" as TK)}
            />
          </Field>
          <CheckboxField
            label={t("chatResources.skillEnabled" as TK)}
            hint={t("chatResources.skillEnabledHint" as TK)}
            checked={skillDraft?.enabled ?? false}
            disabled={disabled}
            onChange={(checked) =>
              setSkillDraft((draft) =>
                draft ? { ...draft, enabled: checked } : draft,
              )
            }
          />
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <input
              ref={skillZipRef}
              type="file"
              accept=".zip,application/zip"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void onSkillZipPicked(f);
              }}
            />
            <input
              ref={skillFolderRef}
              type="file"
              multiple
              style={{ display: "none" }}
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              onChange={(e) => {
                void onSkillFolderPicked(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              appearance="secondary"
              disabled={disabled || saving}
              onClick={() => skillZipRef.current?.click()}
            >
              {t("chatResources.skillUploadZip" as TK)}
            </Button>
            <Button
              appearance="secondary"
              disabled={disabled || saving}
              onClick={() => skillFolderRef.current?.click()}
            >
              {t("chatResources.skillUploadFolder" as TK)}
            </Button>
          </div>
          <Text size={200} className={styles.dim}>
            {t("chatResources.skillFilesHint" as TK)}
          </Text>
          <Field label={t("chatResources.skillMainFile" as TK)}>
            <Textarea
              value={skillDraft?.main ?? ""}
              onChange={(_, data) =>
                setSkillDraft((draft) =>
                  draft ? { ...draft, main: data.value } : draft,
                )
              }
              placeholder={t("chatResources.skillMainPlaceholder" as TK)}
              resize="vertical"
              textarea={{ style: { minHeight: 140 } }}
            />
          </Field>
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text weight="semibold" size={200}>
                {t("chatResources.skillReferences" as TK)}
              </Text>
              <Button
                appearance="secondary"
                icon={<AddRegular />}
                disabled={disabled || (skillDraft?.refs.length ?? 0) >= SKILL_REF_SLOTS}
                onClick={addSkillRef}
              >
                {t("chatResources.skillAddReference" as TK)}
              </Button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
              {Array.from({ length: SKILL_REF_SLOTS }, (_, index) => {
                const ref = skillDraft?.refs[index];
                return (
                  <div
                    key={index}
                    className={styles.refRow}
                    style={{ display: ref ? "flex" : "none" }}
                  >
                    <div className={styles.refHead}>
                      <Input
                        style={{ flex: 1, minWidth: 0 }}
                        aria-label={t("chatResources.skillReferencePath" as TK)}
                        placeholder={t("chatResources.skillReferencePathPlaceholder" as TK)}
                        value={ref?.path ?? ""}
                        onChange={(_, data) => updateSkillRef(index, "path", data.value)}
                      />
                      <Tooltip
                        content={t("chatResources.skillRemoveReference" as TK)}
                        relationship="label"
                      >
                        <Button
                          appearance="subtle"
                          icon={<DeleteRegular />}
                          aria-label={t("chatResources.skillRemoveReference" as TK)}
                          onClick={() => removeSkillRef(index)}
                        />
                      </Tooltip>
                    </div>
                    <Textarea
                      aria-label={t("chatResources.skillReferenceBody" as TK)}
                      placeholder={t("chatResources.skillReferenceBody" as TK)}
                      value={ref?.body ?? ""}
                      onChange={(_, data) => updateSkillRef(index, "body", data.value)}
                      resize="vertical"
                      textarea={{ style: { minHeight: 80 } }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </FormOverlay>

      <FormOverlay
        open={credentialFor !== null}
        onClose={() => !saving && closeCredential()}
        title={t("chatResources.mcpCredentialTitleSet" as TK)}
        mode={overlayMode}
        dirty={credentialValue !== ""}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={disabled || saving || !credentialValue}
              onClick={() => void saveCredential()}
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%", minWidth: 0 }}>
          <Text weight="semibold" block>
            {credentialFor?.name ?? ""}
          </Text>
          <Text size={200} className={styles.dim}>
            {t("chatResources.mcpCredentialHint" as TK)}
          </Text>
          <Field label={t("chatResources.mcpCredential" as TK)}>
            <PasswordInput
              disabled={saving}
              value={credentialValue}
              onChange={(_, data) => setCredentialValue(data.value)}
              autoComplete="off"
            />
          </Field>
        </div>
      </FormOverlay>

      <FormOverlay
        open={isOwner && catalogDraft !== null}
        onClose={() => !saving && setCatalogDraft(null)}
        title={
          catalogDraft?.id == null
            ? t("chatResources.catalogAdd" as TK)
            : t("chatResources.catalogEdit" as TK)
        }
        mode={overlayMode}
        dirty={catalogDraft !== null && JSON.stringify(catalogDraft) !== catalogBase}
        actions={(cancel) => (
          <>
            <Button appearance="secondary" onClick={cancel}>
              {t("common.cancel" as TK)}
            </Button>
            <Button
              appearance="primary"
              disabled={disabled || saving || JSON.stringify(catalogDraft) === catalogBase}
              onClick={() => void saveCatalog()}
            >
              {t("common.save" as TK)}
            </Button>
          </>
        )}
      >
        <div inert={saving} style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%", minWidth: 0 }}>
          <Field label={t("chatResources.catalogName" as TK)}>
            <Input
              value={catalogDraft?.name ?? ""}
              onChange={(_, data) =>
                setCatalogDraft((draft) =>
                  draft ? { ...draft, name: data.value } : draft,
                )
              }
              placeholder={t("chatResources.catalogNamePlaceholder" as TK)}
            />
          </Field>
          <Field
            label={t("chatResources.catalogUrl" as TK)}
            hint={t("chatResources.catalogUrlHint" as TK)}
          >
            <Input
              value={catalogDraft?.url ?? ""}
              onChange={(_, data) =>
                setCatalogDraft((draft) =>
                  draft ? { ...draft, url: data.value } : draft,
                )
              }
              placeholder="https://example.com/mcp"
            />
          </Field>
          <Field label={t("chatResources.catalogTransport" as TK)}>
            <Select
              value={catalogDraft?.transport ?? "http"}
              onChange={(_, data) =>
                setCatalogDraft((draft) =>
                  draft
                    ? {
                        ...draft,
                        transport: data.value === "sse" ? "sse" : "http",
                      }
                    : draft,
                )
              }
            >
              <option value="http">http</option>
              <option value="sse">sse</option>
            </Select>
          </Field>
          <CheckboxField
            label={t("chatResources.catalogEnabled" as TK)}
            hint={t("chatResources.catalogEnabledHint" as TK)}
            checked={catalogDraft?.enabled ?? false}
            disabled={disabled}
            onChange={(checked) =>
              setCatalogDraft((draft) =>
                draft ? { ...draft, enabled: checked } : draft,
              )
            }
          />
          <Field label={t("chatResources.catalogScope" as TK)}>
            <Select
              value={catalogDraft?.scope ?? "all"}
              onChange={(_, data) =>
                setCatalogDraft((draft) =>
                  draft
                    ? {
                        ...draft,
                        scope: data.value === "groups" ? "groups" : "all",
                      }
                    : draft,
                )
              }
            >
              <option value="all">{t("chatResources.catalogScopeAll" as TK)}</option>
              <option value="groups">{t("chatResources.catalogScopeGroups" as TK)}</option>
            </Select>
          </Field>
          <Text
            size={200}
            className={styles.dim}
            style={{ display: catalogDraft?.scope === "all" ? "block" : "none" }}
          >
            {t("chatResources.catalogScopeHintAll" as TK)}
          </Text>
          <Text
            size={200}
            className={styles.dim}
            style={{ display: catalogDraft?.scope === "groups" ? "block" : "none" }}
          >
            {t("chatResources.catalogScopeHintGroups" as TK)}
          </Text>
          <div style={{ display: catalogDraft?.scope === "groups" ? "block" : "none" }}>
            <Field label={t("chatResources.catalogGroupsLabel" as TK)}>
              <SearchSelect
                label={t("chatResources.catalogGroupsLabel" as TK)}
                multiple
                value={catalogDraft?.groupIds ?? []}
                onChange={(next) =>
                  setCatalogDraft((draft) =>
                    draft ? { ...draft, groupIds: next } : draft,
                  )
                }
                options={groupItems.map((group) => ({
                  value: String(group.id),
                  label: group.name,
                  keywords: [group.name],
                }))}
                loading={roleGroups.loading}
                error={roleGroups.error ?? undefined}
                empty={t("chatResources.catalogGroupsEmpty" as TK)}
                noMatch={t("common.noMatch" as TK)}
              />
            </Field>
          </div>
          <Text size={200} className={styles.dim}>
            {t("chatResources.catalogCredentialResetHint" as TK)}
          </Text>
        </div>
      </FormOverlay>
    </div>
  );
}
