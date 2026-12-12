// The app's theme: SiiWay's look (accent-driven brand ramp, flat neutral
// palette, bordered surfaces) with VoidSwitch's density. Spacing, control
// heights and type sizes are tightened here, once, so pages never pass
// `size="small"` themselves — and the admin's accent colour reaches every
// screen, the sign-in page included.
//
// How the density is applied: FluentProvider turns its theme into CSS custom
// properties on its own element (`.fui-FluentProvider { --spacingVerticalM:
// … }`). A second class on that element sets the same properties with a
// higher specificity, so every `tokens.spacing*` read in the app and in
// @siiway/ui-react resolves to the compact value. Static px values inside
// library components (a 56px list row, a 32px nav item) are left alone —
// they are the SiiWay look's own rhythm.

import { makeStyles } from "@fluentui/react-components";
import { THEME_STORAGE_KEY } from "@siiway/ui-core";
import { UiProvider, useUiThemeMode, type UiRouter } from "@siiway/ui-react";
import type { ReactNode } from "react";
import { Link, useMatch, useNavigate } from "react-router-dom";

// ── density ────────────────────────────────────────────────────────────────

/**
 * Fluent spacing steps, each one notch tighter than the SiiWay default. The
 * middle steps carry most of the UI: M (inputs, buttons) goes 12 → 8, S
 * (table cells, badges) 8 → 6, L (card padding) 16 → 12.
 */
const SPACING = {
  // vertical
  spacingVerticalXXS: "2px",
  spacingVerticalXS: "4px",
  spacingVerticalSNudge: "5px",
  spacingVerticalS: "6px",
  spacingVerticalMNudge: "8px",
  spacingVerticalM: "8px",
  spacingVerticalL: "12px",
  spacingVerticalXL: "16px",
  spacingVerticalXXL: "20px",
  spacingVerticalXXXL: "28px",
  // horizontal
  spacingHorizontalXXS: "2px",
  spacingHorizontalXS: "4px",
  spacingHorizontalSNudge: "5px",
  spacingHorizontalS: "6px",
  spacingHorizontalMNudge: "8px",
  spacingHorizontalM: "8px",
  spacingHorizontalL: "12px",
  spacingHorizontalXL: "16px",
  spacingHorizontalXXL: "20px",
  spacingHorizontalXXXL: "28px",
} as const;

const useStyles = makeStyles({
  // Two classes on the provider element: outranks FluentProvider's own rule
  // that sets the theme's variables, whatever order Griffel inserts them in.
  compact: {
    ...SPACING,
    // The base type is 14px/20px in Fluent; the dashboard reads better at
    // 13px/18px with the same optical hierarchy above it.
    fontSizeBase300: "13px",
    lineHeightBase300: "18px",
    fontSizeBase400: "14px",
    lineHeightBase400: "20px",
    // Dialogs and menus float a little closer to their trigger.
    strokeWidthThick: "1.5px",
  },
});

// ── router ─────────────────────────────────────────────────────────────────

// React Router as the library's router: links, navigation, and "am I on this
// page" for SideNav. Defined once, as the provider keeps it in context.
const router: UiRouter = {
  Link,
  useNavigate: () => useNavigate(),
  useMatch: (to, end) => useMatch({ path: to, end }) !== null,
};

// ── legacy preference keys ──────────────────────────────────────────────────

// The previous theme kept the choice under this key. Carry it over before
// the provider's first render reads the new one (it reads storage
// synchronously, so a later effect would be a render too late), so nobody's
// dark-mode setting is lost in the migration.
const LEGACY_THEME_KEY = "voidswitch.theme";

function migrateLegacyThemeMode(): void {
  try {
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === "light" || legacy === "dark") {
      if (localStorage.getItem(THEME_STORAGE_KEY) == null) {
        localStorage.setItem(THEME_STORAGE_KEY, legacy);
      }
    }
    localStorage.removeItem(LEGACY_THEME_KEY);
  } catch {
    // Storage blocked: nothing to migrate.
  }
}

migrateLegacyThemeMode();

// ── provider ────────────────────────────────────────────────────────────────

export interface ThemeProviderProps {
  children: ReactNode;
  /** The site's accent colour from `/api/auth/config`; null while it loads. */
  accent: string | null;
  /** The app's language, for the library's own strings (pagination, "Copy", …). */
  locale: string;
  /** Sets the browser tab's title from each page's header. */
  onPageTitle?: (title: string | null) => void;
}

export function ThemeProvider({ children, accent, locale, onPageTitle }: ThemeProviderProps) {
  const styles = useStyles();

  return (
    <UiProvider
      page
      accent={accent}
      locale={locale}
      router={router}
      onPageTitle={onPageTitle}
      className={styles.compact}
    >
      {children}
    </UiProvider>
  );
}

/** `{ mode, setMode, scheme }`: the person's light/dark choice, kept by the provider. */
export function useThemeModeState() {
  return useUiThemeMode();
}
