// The app's navigation, defined once: the sidebar draws it, the command
// palette searches it, and both filter by the same visibility rule.
//
// An item's `scope` is the lowest role that sees it; anyone above that sees
// it too:
//   member < role_group_admin < staff < owner
// See CONTEXT.md § "Platform roles".

import {
  BoardRegular,
  ChartMultipleRegular,
  ChatRegular,
  CloudRegular,
  CubeRegular,
  DocumentBulletListRegular,
  KeyRegular,
  KeyMultipleRegular,
  PeopleRegular,
  PeopleTeamRegular,
  PlugConnectedRegular,
  SettingsRegular,
  ShieldTaskRegular,
} from "@fluentui/react-icons";
import type { TranslationKey } from "../i18n/keys";
import type { ReactElement } from "react";

export type NavScope = "member" | "role_group_admin" | "staff" | "owner";

export interface NavItem {
  to: string;
  labelKey: TranslationKey;
  icon: ReactElement;
  scope: NavScope;
}

export interface NavSection {
  labelKey: TranslationKey;
  items: NavItem[];
}

export const DOCS_URL = "https://voidswitch.siiway.page/";

export const NAV_SECTIONS: NavSection[] = [
  {
    labelKey: "nav.overview",
    items: [{ to: "/dashboard", labelKey: "nav.dashboard", icon: <BoardRegular />, scope: "member" }],
  },
  {
    labelKey: "nav.routing",
    items: [
      { to: "/providers", labelKey: "nav.providers", icon: <PlugConnectedRegular />, scope: "staff" },
      { to: "/models", labelKey: "nav.models", icon: <CubeRegular />, scope: "member" },
      { to: "/nodes", labelKey: "nav.nodes", icon: <CloudRegular />, scope: "staff" },
      { to: "/tokens", labelKey: "nav.tokens", icon: <KeyRegular />, scope: "owner" },
      {
        to: "/api-keys",
        labelKey: "nav.platformApiKeys",
        icon: <KeyMultipleRegular />,
        scope: "staff",
      },
    ],
  },
  {
    labelKey: "nav.operations",
    items: [
      { to: "/users", labelKey: "nav.users", icon: <PeopleRegular />, scope: "role_group_admin" },
      {
        to: "/role-groups",
        labelKey: "nav.roleGroups",
        icon: <PeopleTeamRegular />,
        scope: "staff",
      },
      { to: "/stats", labelKey: "nav.statistics", icon: <ChartMultipleRegular />, scope: "member" },
      {
        to: "/logs",
        labelKey: "nav.logs",
        icon: <DocumentBulletListRegular />,
        scope: "member",
      },
      { to: "/audit", labelKey: "nav.audit", icon: <ShieldTaskRegular />, scope: "role_group_admin" },
      { to: "/settings", labelKey: "nav.settings", icon: <SettingsRegular />, scope: "staff" },
    ],
  },
  {
    labelKey: "nav.account",
    items: [
      { to: "/chat", labelKey: "nav.chat", icon: <ChatRegular />, scope: "member" },
      { to: "/token", labelKey: "nav.myApiKey", icon: <KeyRegular />, scope: "member" },
    ],
  },
];

export interface NavAccess {
  isStaff: boolean;
  isOwner: boolean;
  isRoleGroupAdmin: boolean;
}

/** Whether someone with these roles sees an item of `scope`. */
export function canSee(scope: NavScope, access: NavAccess): boolean {
  if (scope === "member") return true;
  if (scope === "owner") return access.isOwner;
  if (scope === "staff") return access.isStaff || access.isOwner;
  // role_group_admin: pure role-group admins, and staff (who see everything).
  return access.isRoleGroupAdmin || access.isStaff || access.isOwner;
}

/** The sections someone can see, each with its visible items; empty sections are left out. */
export function visibleNav(access: NavAccess): NavSection[] {
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => canSee(item.scope, access)),
  })).filter((section) => section.items.length > 0);
}

/** The documentation's URL in the reader's language. */
export function docsUrl(lang: string, configured?: string): string {
  let base = DOCS_URL;
  if (configured && URL.canParse(configured)) {
    const url = new URL(configured);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      base = url.href.replace(/\/+$/, "") + "/";
    }
  }
  return lang.toLowerCase().startsWith("en") ? `${base}en/` : base;
}

