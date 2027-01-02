// Ctrl K: a palette to jump to any page the person can see, and to a couple
// of things that aren't pages (the docs, switching the theme). The pages are
// the sidebar's, filtered by the same rule; typing filters them by name and
// path. Models, recent chats and requests are second-level entries: picking one
// lists the actions that apply to it (edit / route for a model, details /
// debug / jump for a request).

import {
  CommandPalette as UiCommandPalette,
  useSearchShortcut,
  useUiNavigate,
  useUiThemeMode,
} from "@siiway/ui-react";
import {
  ArrowLeftRegular,
  BookOpenRegular,
  ChatRegular,
  DocumentRegular,
  EditRegular,
  BranchRegular,
  PeopleTeamRegular,
  WeatherMoonRegular,
} from "@fluentui/react-icons";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { docsUrl, visibleNav } from "./nav";
import { useSiteConfig } from "../site/SiteConfigContext";
import type { TranslationKey } from "../i18n/keys";

const PAGE_DESCRIPTIONS: Record<string, TranslationKey> = {
  "/dashboard": "dashboard.subtitle",
  "/providers": "providers.subtitle",
  "/models": "models.subtitle",
  "/nodes": "nodes.subtitle",
  "/tokens": "tokens.subtitle",
  "/api-keys": "platformApiKeys.subtitle",
  "/users": "users.subtitle",
  "/role-groups": "roleGroups.subtitle",
  "/stats": "stats.subtitle",
  "/logs": "logs.subtitleStaff",
  "/audit": "audit.subtitle",
  "/settings": "settings.subtitle",
  "/chat": "chat.onboardingTitle",
  "/token": "myToken.subtitle",
};

interface Action {
  id: string;
  title: string;
  icon: ReactElement;
  run: () => void;
}

interface PaletteModel {
  model_id: string;
  display_name?: string | null;
}

interface PaletteChat {
  id: number;
  title: string;
  model?: string;
  last_activity_at?: string;
}

type Drill =
  | { kind: "model"; id: string; label: string }
  | { kind: "request"; id: number };

/**
 * The palette's state and contents. Call `open()` from a search button;
 * Ctrl K toggles it from anywhere. Spread the result onto `CommandPalette`.
 */
export function useCommandPalette() {
  const { t, i18n } = useTranslation();
  const { isStaff, isOwner, isRoleGroupAdmin } = useAuth();
  const { config } = useSiteConfig();
  const themeMode = useUiThemeMode();
  const navigate = useUiNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [drill, setDrill] = useState<Drill | null>(null);
  const [models, setModels] = useState<PaletteModel[]>([]);
  const [chats, setChats] = useState<PaletteChat[]>([]);
  useSearchShortcut(setOpen);

  const close = useCallback(() => {
    setOpen(false);
    setDrill(null);
    setQuery("");
  }, []);

  // Level-2 candidates: the model card list and recent chats. Loaded when the
  // palette opens (cheap, and keeps the palette current); failures are silent
  // because the page groups must keep working.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .get<PaletteModel[]>("/api/models")
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setModels(list);
      })
      .catch(() => {});
    api
      .get<{ items?: PaletteChat[] }>("/api/me/chat/conversations", { limit: 12, offset: 0, archived: false })
      .then((res) => {
        if (!cancelled && res?.items) setChats(res.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  const pages = useMemo(
    () =>
      visibleNav({ isStaff, isOwner, isRoleGroupAdmin }).flatMap((section) =>
        section.items.map((item) => ({
          id: item.to,
          title: t(item.labelKey),
          subtitle: `${item.to} - ${t(
            item.to === "/dashboard" && !isStaff
              ? "dashboard.subtitleMember"
              : item.to === "/logs" && !isStaff
                ? "logs.subtitleMember"
                : (PAGE_DESCRIPTIONS[item.to] ?? item.labelKey),
          )}`,
          icon: item.icon,
          group: t(section.labelKey),
          to: item.to,
        })),
      ),
    // `t` is read through its keys; it changes identity on every render, so
    // the language is listed in its place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isStaff, isOwner, isRoleGroupAdmin, i18n.language],
  );

  const actions = useMemo<Action[]>(() => {
    const next = themeMode?.scheme === "dark" ? "light" : "dark";
    return [
      {
        id: "__docs",
        title: t("nav.docs"),
        icon: <BookOpenRegular />,
        run: () =>
          window.open(docsUrl(i18n.language, config.docs_url), "_blank", "noopener,noreferrer"),
      },
      {
        id: "__theme",
        title: t(
          next === "dark" ? "theme.switchToDark" : "theme.switchToLight",
        ),
        icon: <WeatherMoonRegular />,
        run: () => themeMode?.setMode(next),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n.language, themeMode?.scheme, config.docs_url]);

  const q = query.trim().toLowerCase();
  // Fuzzy match: every query character must appear in order inside the text
  // ("gdsk" matches "glm-5.3-flash" via g-5-s…), so a partial typing still
  // finds the entry. A contiguous hit also counts.
  const fuzzy = (text: string): boolean => {
    if (!q) return true;
    const t = text.toLowerCase();
    if (t.includes(q)) return true;
    let at = 0;
    for (const ch of q) {
      at = t.indexOf(ch, at);
      if (at < 0) return false;
      at++;
    }
    return true;
  };
  const matches = fuzzy;

  const groups = useMemo(() => {
    if (drill?.kind === "model") {
      const modelId = drill.id;
      const items = [
        {
          id: "model-edit",
          title: t("palette.modelEdit"),
          subtitle: modelId,
          icon: <EditRegular />,
          onRun: () => {
            close();
            navigate(`?edit=${encodeURIComponent(modelId)}`);
          },
        },
        {
          id: "model-route",
          title: t("palette.modelRoute"),
          subtitle: modelId,
          icon: <BranchRegular />,
          onRun: () => {
            close();
            navigate(`?route=${encodeURIComponent(modelId)}`);
          },
        },
        {
          id: "model-detail",
          title: t("palette.modelDetail"),
          subtitle: modelId,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`?model=${encodeURIComponent(modelId)}`);
          },
        },
        {
          id: "model-access",
          title: t("palette.modelAccess"),
          subtitle: modelId,
          icon: <PeopleTeamRegular />,
          onRun: () => {
            close();
            navigate(`?access=${encodeURIComponent(modelId)}`);
          },
        },
        {
          id: "model-back",
          title: t("palette.back"),
          icon: <ArrowLeftRegular />,
          onRun: () => {
            setDrill(null);
            setQuery("");
          },
        },
      ];
      return [
        {
          label: t("palette.openModel").replace("{id}", modelId),
          items: items.filter((item) => matches(item.title) || matches(modelId)),
        },
      ];
    }
    if (drill?.kind === "request") {
      const id = drill.id;
      const items = [
        {
          id: "req-detail",
          title: t("palette.requestDetail"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`?request=${id}`);
          },
        },
        {
          id: "req-debug",
          title: t("palette.requestDebug"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`?debug_request=${id}`);
          },
        },
        {
          id: "req-jump",
          title: t("palette.requestJump"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`/logs?goto=${id}`);
          },
        },
        {
          id: "req-back",
          title: t("palette.back"),
          icon: <ArrowLeftRegular />,
          onRun: () => {
            setDrill(null);
            setQuery("");
          },
        },
      ];
      return [
        {
          label: t("palette.openRequest").replace("{id}", String(id)),
          items: items.filter((item) => matches(item.title)),
        },
      ];
    }

    const modelItems = models
      .filter((m) => matches(m.model_id) || matches(m.display_name ?? ""))
      .slice(0, 20)
      .map((m) => ({
        id: `model:${m.model_id}`,
        title: m.display_name || m.model_id,
        subtitle: m.display_name ? m.model_id : "",
        icon: <BranchRegular />,
        onRun: () => {
          setQuery("");
          setDrill({ kind: "model", id: m.model_id, label: m.model_id });
        },
      }));

    const chatItems = chats
      .filter((c) => matches(c.title) || matches(c.model ?? ""))
      .map((c) => {
        const lastActivity = c.last_activity_at ? new Date(c.last_activity_at) : null;
        const when =
          lastActivity && !Number.isNaN(lastActivity.getTime())
            ? lastActivity.toLocaleString(undefined, {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })
            : "";
        return {
          id: `chat:${c.id}`,
          title: c.title || `#${c.id}`,
          subtitle: [c.model, when].filter(Boolean).join(" · "),
          icon: <ChatRegular />,
          onRun: () => {
            close();
            navigate(`/chat?conversation=${c.id}`);
          },
        };
      });

    const requestItems: {
      id: string;
      title: string;
      subtitle?: string;
      icon: ReactElement;
      onRun: () => void;
    }[] = [];
    // "#123" is unambiguously a request: offer its three actions directly, no
    // second level. A bare number keeps filtering models and also offers an
    // "open request" entry that drills into those three actions.
    const hashMatch = /^#(\d+)$/.exec(query.trim());
    const numMatch = /^(\d+)$/.exec(query.trim());
    if (hashMatch && Number(hashMatch[1]) > 0) {
      const id = Number(hashMatch[1]);
      requestItems.push(
        {
          id: `request:${id}:detail`,
          title: t("palette.requestDetail"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`?request=${id}`);
          },
        },
        {
          id: `request:${id}:debug`,
          title: t("palette.requestDebug"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`?debug_request=${id}`);
          },
        },
        {
          id: `request:${id}:jump`,
          title: t("palette.requestJump"),
          subtitle: `#${id}`,
          icon: <DocumentRegular />,
          onRun: () => {
            close();
            navigate(`/logs?goto=${id}`);
          },
        },
      );
    } else if (numMatch && Number(numMatch[1]) > 0) {
      const id = Number(numMatch[1]);
      requestItems.push({
        id: `request:${id}`,
        title: t("palette.openRequest").replace("{id}", String(id)),
        subtitle: `#${id}`,
        icon: <DocumentRegular />,
        onRun: () => {
          setQuery("");
          setDrill({ kind: "request", id });
        },
      });
    }

    return [
      {
        label: t("palette.pages"),
        items: pages.filter((p) => matches(p.title) || matches(p.subtitle)),
      },
      {
        label: t("palette.actions"),
        items: actions.filter((a) => matches(a.title)),
      },
      { label: t("palette.models"), items: modelItems },
      { label: t("palette.recentChats"), items: chatItems },
      { label: t("palette.request"), items: requestItems },
    ].filter((group) => group.items.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, pages, actions, models, chats, drill, i18n.language, navigate, close, t]);

  const flat = useMemo(
    () =>
      groups.flatMap((group) =>
        group.items.map((item) => {
          const entry = item as { id: string; onRun?: () => void };
          return { id: entry.id, onRun: entry.onRun };
        }),
      ),
    [groups],
  );

  const onSelect = useCallback(
    (item: { id: string }) => {
      const found = flat.find((f) => f.id === item.id);
      if (found?.onRun) {
        found.onRun();
        return;
      }
      close();
      const action = actions.find((a) => a.id === item.id);
      if (action) action.run();
      else navigate(item.id);
    },
    [actions, flat, navigate, close],
  );

  const show = useCallback(() => {
    setQuery("");
    setDrill(null);
    setOpen(true);
  }, []);

  return {
    open: show,
    palette: {
      open,
      onOpenChange: (next: boolean) => {
        if (next) setOpen(true);
        else close();
      },
      query,
      onQueryChange: setQuery,
      groups,
      onSelect,
      placeholder: t("palette.placeholder"),
      empty: t("palette.empty"),
    },
  };
}

/** The palette; give it what `useCommandPalette().palette` returned. */
export function CommandPalette({
  palette,
}: {
  palette: ReturnType<typeof useCommandPalette>["palette"];
}) {
  return <UiCommandPalette {...palette} />;
}
