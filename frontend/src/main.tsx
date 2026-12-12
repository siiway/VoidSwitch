import { StrictMode, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./index.css";
import "./i18n";
import i18n from "./i18n";
import { SiteConfigProvider, accentOf, useSiteConfig } from "./site/SiteConfigContext";
import { ThemeProvider } from "./theme/ThemeProvider";
import { AuthProvider } from "./auth/AuthContext";
import { App } from "./App";

// The site's name for the browser tab's title when no page has claimed it.
const SITE_NAME = "VoidSwitch";

/** Sets the tab's title from the page header that mounted (`title`), or back to the site's name (`null`). */
function handlePageTitle(title: string | null) {
  document.title = title ? `${title} · ${SITE_NAME}` : SITE_NAME;
}

// The library's own strings follow the app's language, which the person may
// have switched away from the browser's.
function useI18nLanguage(): string {
  return useSyncExternalStore(
    (onChange) => {
      i18n.on("languageChanged", onChange);
      return () => {
        i18n.off("languageChanged", onChange);
      };
    },
    () => i18n.language,
    () => i18n.language,
  );
}

// The theme needs the accent colour, which comes from the public site config;
// the provider draws the default blue until it arrives.
function ThemedApp({ children }: { children: ReactNode }) {
  const { config } = useSiteConfig();
  const language = useI18nLanguage();
  return (
    <ThemeProvider accent={accentOf(config)} locale={language} onPageTitle={handlePageTitle}>
      {children}
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SiteConfigProvider>
      <ThemedApp>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </ThemedApp>
    </SiteConfigProvider>
  </StrictMode>,
);
