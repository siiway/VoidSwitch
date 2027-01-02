// The app's frame. A sidebar with the brand, a search entry, the navigation
// and the account menu; the page beside it. Below 768px the sidebar is a
// drawer that the top bar opens. On a desktop the sidebar can collapse to an
// icon rail, a choice kept across visits.
//
// Every page is wrapped in the toasts, the confirm dialog, and the command
// palette (Ctrl K), which jumps to any page the person can see.

import {
  Avatar,
  Button,
  Popover,
  PopoverTrigger,
  Switch,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowExitRegular,
  BookOpenRegular,
  ChevronLeftRegular,
  ChevronRightRegular,
  NavigationRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import {
  AppShell,
  MenuPanel,
  MenuPanelButton,
  MenuPanelDivider,
  MenuPanelHeader,
  MenuPanelRow,
  SideNav,
  ThemeSwitch,
  Segmented,
  type SideNavGroup,
} from "@siiway/ui-react";
import { useEffect, useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthContext";
import { useFullWidthPreference, useOverlayModePreference } from "../lib/prefs";
import { buildLabel, useSiteConfig } from "../site/SiteConfigContext";
import { LANGUAGES } from "../i18n";
import type { TranslationKey } from "../i18n/keys";
import { useShortcuts } from "../lib/useShortcuts";
import { docsUrl, visibleNav } from "./nav";
import { AnnouncementsPopup } from "./Announcements";
import { CommandPalette, useCommandPalette } from "./CommandPalette";
import { ConfirmProvider, ToastProvider } from "./ui/feedback";
import { RowActionsProvider } from "./ui/RowActionsMenu";
import { useCopy } from "./ui/copy";
import { RequestDetailDialog } from "./RequestDetailDialog";
import { ModelCards } from "./ModelCards";

const COLLAPSE_KEY = "voidswitch.nav.collapsed";
const RAIL_WIDTH = 56;
const FULL_WIDTH = 224;

const useStyles = makeStyles({
  brand: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    height: "52px",
    padding: "0 10px 0 14px",
    flexShrink: 0,
  },
  brandRail: { justifyContent: "center", padding: 0 },
  brandMark: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "26px",
    height: "26px",
    flexShrink: 0,
    borderRadius: tokens.borderRadiusMedium,
    fontSize: "15px",
    color: tokens.colorNeutralForegroundOnBrand,
    background: `linear-gradient(135deg, ${tokens.colorBrandBackground}, ${tokens.colorBrandBackground2})`,
  },
  brandToggle: {
    border: "none",
    padding: 0,
    cursor: "pointer",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "2px" },
    "& > svg": { position: "absolute", opacity: 0 },
    "&:hover > svg, &:focus-visible > svg": { opacity: 1 },
    "&:hover > span, &:focus-visible > span": { opacity: 0 },
  },
  brandText: {
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightSemibold,
    letterSpacing: "-0.01em",
    whiteSpace: "nowrap",
    color: tokens.colorNeutralForeground1,
  },
  nav: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  navScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  navRail: {
    padding: "6px",
    "& a": { justifyContent: "center", padding: "6px", gap: 0 },
  },
  railLabel: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  search: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    height: "32px",
    minHeight: "32px",
    flexShrink: 0,
    margin: "4px 10px 6px",
    padding: "0 8px 0 10px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground3,
    fontSize: "13px",
    textAlign: "start",
    cursor: "pointer",
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
    },
    "&:focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  kbd: {
    marginLeft: "auto",
    padding: "0 5px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusSmall,
    fontSize: "11px",
    lineHeight: "16px",
    color: tokens.colorNeutralForeground3,
    fontFamily: "inherit",
  },
  footer: {
    flexShrink: 0,
    padding: "8px 10px 10px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  footerRail: { alignItems: "center", padding: "8px 6px" },
  searchDivider: {
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    margin: "0 10px 4px",
  },
  version: {
    display: "block",
    maxWidth: "174px",
    padding: 0,
    border: "none",
    background: "transparent",
    font: "inherit",
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    textAlign: "start",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    cursor: "copy",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  iconButton: {
    width: "32px",
    minWidth: "32px",
    height: "32px",
    flexShrink: 0,
  },
  account: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    width: "100%",
    padding: "6px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    textAlign: "start",
    cursor: "pointer",
    "&:hover": { backgroundColor: tokens.colorNeutralBackground3 },
    "&:focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  accountRail: { justifyContent: "center", padding: "4px", width: "auto" },
  accountText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  accountName: {
    fontSize: "13px",
    fontWeight: tokens.fontWeightMedium,
    color: tokens.colorNeutralForeground1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  accountRole: {
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The top bar shows only while the sidebar is a drawer (AppShell's
  // `headerOnlyWithDrawer`): it opens the drawer and carries the brand.
  topbar: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    height: "48px",
    padding: "0 8px 0 4px",
  },
  spacer: { flex: 1 },
  chatTopbar: {
    gap: "2px",
    "@media (max-width: 339px)": { "& .fui-Text": { display: "none" } },
  },
  handle: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
});

function useCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      // Storage blocked: the choice lasts for the visit.
    }
  }, [collapsed]);
  return [collapsed, setCollapsed];
}

export function Layout() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <RowActionsProvider>
          <LayoutContent />
        </RowActionsProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

function LayoutContent() {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { user, isStaff, isOwner, isRoleGroupAdmin, logout } = useAuth();
  const [overlayMode, setOverlayMode] = useOverlayModePreference();
  const [fullWidth, setFullWidth] = useFullWidthPreference();
  const { config } = useSiteConfig();
  const location = useLocation();
  const navigate = useNavigate();
  // The global request-detail dialog: any page can open it via ?request=<id>
  // or ?debug_request=<id>. Parse both here so the Logs page and every other
  // page share one dialog, decoupled from the Logs table.
  const reqParams = new URLSearchParams(location.search);
  const requestParam = reqParams.get("request");
  const debugRequestParam = reqParams.get("debug_request");
  const globalRequestId =
    requestParam != null && /^\d+$/.test(requestParam) ? Number(requestParam)
    : debugRequestParam != null && /^\d+$/.test(debugRequestParam) ? Number(debugRequestParam)
    : null;
  const globalRequestDebug = debugRequestParam != null && /^\d+$/.test(debugRequestParam);
  const closeGlobalRequest = () => {
    const next = new URLSearchParams(location.search);
    next.delete("request");
    next.delete("debug_request");
    const qs = next.toString();
    navigate({ search: qs ? `?${qs}` : "" }, { replace: true });
  };
  const [chatActions, setChatActions] = useState<HTMLDivElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useCollapsed();
  const [brandHover, setBrandHover] = useState(false);
  const [narrow, setNarrow] = useState(
    () => window.matchMedia("(max-width: 768px)").matches,
  );
  const versionCopy = useCopy();
  useEffect(() => {
    const media = window.matchMedia("(max-width: 768px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const palette = useCommandPalette();
  useShortcuts();

  // On a phone a horizontal swipe across the page — anywhere that is not a
  // table / input / dialog — opens the sidebar drawer, and swiping again on
  // the open drawer closes it. The drawer keeps its slide transition.
  useEffect(() => {
    if (!narrow) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) { tracking = false; return; }
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      tracking = true;
    };
    const onEnd = (e: TouchEvent) => {
      if (!tracking || e.changedTouches.length < 1) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const target = e.target as Element | null;
      if (target?.closest("table, input, textarea, select, .fui-DialogSurface, [role='dialog']")) return;
      // Right swipe opens the drawer from the page; a left swipe anywhere
      // while the drawer is open closes it (the open drawer covers the page
      // except for its right edge, so touchstart usually lands on the drawer).
      setDrawerOpen((open) => {
        if (open) return dx < 0 ? false : open;
        return dx > 0;
      });
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchend", onEnd);
    };
  }, [narrow]);

  // Any navigation closes the drawer: a link in it, the palette, back.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname, location.search]);

  const tk = (key: TranslationKey) => t(key);

  const groups: SideNavGroup[] = useMemo(
    () =>
      visibleNav({ isStaff, isOwner, isRoleGroupAdmin }).map((section) => ({
        label: t(section.labelKey),
        items: section.items.map((item) => ({
          label: t(item.labelKey),
          to: item.to,
          icon: item.icon,
        })),
      })),
    // `t` is read through its keys; it changes identity on every render, so
    // it is left out and the language is listed instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isStaff, isOwner, isRoleGroupAdmin, i18n.language],
  );

  const build = buildLabel(config);
  const displayName =
    user?.name || user?.username || user?.email || user?.sub || "User";
  const handle =
    user?.username || user?.sub || user?.email || user?.name
      ? `${user.username || user.sub || user.email || user.name}#${user.id}`
      : "";
  const accountMenu = (rail: boolean) => (
    <Popover positioning={{ position: "above", align: "start", offset: 8 }} withArrow={false}>
      <PopoverTrigger disableButtonEnhancement>
        {rail ? (
          <Tooltip content={displayName} relationship="label">
            <button
              type="button"
              className={mergeClasses(styles.account, styles.accountRail)}
              aria-label={t("nav.accountMenu")}
            >
              <Avatar
                name={displayName}
                image={user?.picture ? { src: user.picture } : undefined}
                size={28}
              />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={styles.account}
            aria-label={t("nav.accountMenu")}
          >
            <Avatar
              name={displayName}
              image={user?.picture ? { src: user.picture } : undefined}
              size={28}
            />
            <span className={styles.accountText}>
              <span className={styles.accountName}>{displayName}</span>
              <span className={styles.accountRole}>{user?.role ?? ""}</span>
            </span>
          </button>
        )}
      </PopoverTrigger>
        <MenuPanel>
          <MenuPanelHeader
            title={displayName}
            subtitle={<span className={styles.handle}>{handle}</span>}
          />
          <MenuPanelDivider />
          <MenuPanelRow label={t("theme.label")}>
            <ThemeSwitch label={t("theme.label")} />
          </MenuPanelRow>
          <MenuPanelRow label={t("nav.formStyle")}>
            <Segmented label={t("nav.formStyle")} value={overlayMode}
              options={[{ value: "popup", label: t("nav.popup") }, { value: "drawer", label: t("nav.drawer") }]}
              onChange={(mode) => setOverlayMode(mode === "drawer" ? "drawer" : "popup")} />
          </MenuPanelRow>
          <MenuPanelRow label={t("nav.fullWidth")}>
            <Switch
              aria-label={t("nav.fullWidth")}
              checked={fullWidth}
              onChange={(_, d) => setFullWidth(d.checked === true)}
            />
          </MenuPanelRow>
          <MenuPanelRow label={t("nav.language")}>
            <Segmented
              label={t("nav.language")}
              value={i18n.resolvedLanguage?.startsWith("zh") ? "zh" : "en"}
              options={LANGUAGES.map((language) => ({ value: language.code, label: language.label }))}
              onChange={(language) => void i18n.changeLanguage(language)}
            />
          </MenuPanelRow>
          <MenuPanelDivider />
          <MenuPanelButton
            icon={<BookOpenRegular />}
            onClick={() =>
              window.open(
                docsUrl(i18n.language, config.docs_url),
                "_blank",
                "noopener,noreferrer",
              )
            }
          >
            {tk("nav.docs")}
          </MenuPanelButton>
          <MenuPanelButton icon={<ArrowExitRegular />} onClick={logout}>
            {tk("nav.signOut")}
          </MenuPanelButton>
        </MenuPanel>
    </Popover>
  );

  const sidebar = (rail: boolean) => (
    <>
      <div className={mergeClasses(styles.brand, rail && styles.brandRail)}>
        <Tooltip content={tk(rail ? "nav.expandSidebar" : "nav.collapseSidebar")} relationship="label">
          <button
            type="button"
            className={mergeClasses(styles.brandMark, styles.brandToggle)}
            aria-label={tk(rail ? "nav.expandSidebar" : "nav.collapseSidebar")}
            onClick={() => narrow ? setDrawerOpen(false) : setCollapsed(!rail)}
          >
            <span aria-hidden>⚡</span>
            {rail ? <ChevronRightRegular /> : <ChevronLeftRegular />}
          </button>
        </Tooltip>
        {rail ? null : (
          <div style={{ minWidth: 0 }}>
            <Text className={styles.brandText}>{tk("nav.brand")}</Text>
            <button
              type="button"
              className={styles.version}
              onMouseEnter={() => setBrandHover(true)}
              onMouseLeave={() => setBrandHover(false)}
              onFocus={() => setBrandHover(true)}
              onBlur={() => setBrandHover(false)}
              onClick={() => build && void versionCopy.copy(build)}
              aria-label={
                build ? `${t("common.copy")} ${build}` : tk("nav.tagline")
              }
              title={build}
            >
              {brandHover && build
                ? versionCopy.state === "copied"
                  ? t("common.copied")
                  : versionCopy.state === "failed"
                    ? t("common.copyFailed")
                    : build
                : tk("nav.tagline")}
            </button>
          </div>
        )}
      </div>

      <div className={styles.nav}>
        {rail ? null : (
          <button
            type="button"
            className={styles.search}
            onClick={() => palette.open()}
          >
            <SearchRegular />
            <span>{t("common.search")}</span>
            <kbd className={styles.kbd}>Ctrl K</kbd>
          </button>
        )}
        {!rail && <div className={styles.searchDivider} />}
        <div className={styles.navScroll}>
        <SideNav
          groups={
            rail
              ? groups.map((group) => ({
                  ...group,
                  label: undefined,
                  items: group.items.map((item) => ({
                    ...item,
                    label: (
                      <span className={styles.railLabel}>{item.label}</span>
                    ),
                    icon: (
                      <Tooltip
                        content={<span>{item.label}</span>}
                        relationship="label"
                      >
                        <span>{item.icon}</span>
                      </Tooltip>
                    ),
                  })),
                }))
              : groups
          }
          className={rail ? styles.navRail : undefined}
          label={t("nav.navigation")}
          onNavigate={() => setDrawerOpen(false)}
        />
        </div>
      </div>

      <div className={mergeClasses(styles.footer, rail && styles.footerRail)}>
        {rail ? (
          <Tooltip content={t("common.search")} relationship="label">
            <Button
              appearance="subtle"
              className={styles.iconButton}
              icon={<SearchRegular />}
              onClick={() => palette.open()}
              aria-label={t("common.search")}
            />
          </Tooltip>
        ) : null}
        {accountMenu(rail)}
      </div>
    </>
  );

  return (
    <>
        <AppShell
          sidebar={sidebar(collapsed && !narrow)}
          sidebarWidth={collapsed && !narrow ? RAIL_WIDTH : FULL_WIDTH}
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          drawerBelow={768}
          headerOnlyWithDrawer
          header={
            <div className={mergeClasses(styles.topbar, location.pathname === "/chat" && styles.chatTopbar)}>
              <Button
                appearance="subtle"
                icon={<NavigationRegular />}
                onClick={() => setDrawerOpen(true)}
                aria-label={tk("nav.openSidebar")}
              />
              <span
                className={styles.brandMark}
                aria-hidden
                style={{ width: 20, height: 20, fontSize: 12 }}
              >
                ⚡
              </span>
              <Text size={300} weight="semibold">
                {tk("nav.brand")}
              </Text>
              <span className={styles.spacer} />
              {narrow && location.pathname === "/chat" && <div ref={setChatActions} />}
              <Tooltip
                content={`${t("common.search")} (Ctrl K)`}
                relationship="label"
              >
                <Button
                  appearance="subtle"
                  icon={<SearchRegular />}
                  onClick={() => palette.open()}
                  aria-label={t("common.search")}
                />
              </Tooltip>
            </div>
          }
        >
          <div className={location.pathname === "/chat" ? "vs-page vs-page-fill" : fullWidth ? "vs-page vs-page-full" : "vs-page"}>
            <Outlet context={chatActions} />
          </div>
        </AppShell>{" "}
        <AnnouncementsPopup />
        <CommandPalette {...palette} />
        <RequestDetailDialog
          requestId={globalRequestId}
          debug={globalRequestDebug}
          onClose={closeGlobalRequest}
        />
        <ModelCards />
    </>
  );
}
