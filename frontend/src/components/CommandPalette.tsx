// Ctrl K: a palette to jump to any page the person can see, and to a couple
// of things that aren't pages (the docs, switching the theme). The pages are
// the sidebar's, filtered by the same rule; typing filters them by name and
// path.

import {
  CommandPalette as UiCommandPalette,
  useSearchShortcut,
  useUiNavigate,
  useUiThemeMode,
} from "@siiway/ui-react";
import { BookOpenRegular, WeatherMoonRegular } from "@fluentui/react-icons";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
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
  useSearchShortcut(setOpen);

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
  const matches = (text: string) => !q || text.toLowerCase().includes(q);

  const groups = useMemo(
    () => [
      {
        label: t("palette.pages"),
        items: pages.filter((p) => matches(p.title) || matches(p.subtitle)),
      },
      {
        label: t("palette.actions"),
        items: actions.filter((a) => matches(a.title)),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, pages, actions, i18n.language],
  );

  const onSelect = useCallback(
    (item: { id: string }) => {
      setOpen(false);
      const action = actions.find((a) => a.id === item.id);
      if (action) action.run();
      else navigate(item.id);
    },
    [actions, navigate],
  );

  const show = useCallback(() => {
    setQuery("");
    setOpen(true);
  }, []);

  return {
    open: show,
    palette: {
      open,
      onOpenChange: setOpen,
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
