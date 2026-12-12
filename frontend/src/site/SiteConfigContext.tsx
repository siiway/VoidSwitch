// The public site configuration from `/api/auth/config`: the accent colour,
// version, and the operator's UI preferences (page size, card width, …). It is
// public, so it is available before sign-in — the sign-in page is themed too —
// and shared, so every page reads the same values from one request instead of
// each fetching the endpoint again.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { AuthConfig } from "../api/types";

interface SiteConfigState {
  /** The configuration; `DEFAULTS` until the request settles. */
  config: AuthConfig;
  /** True until the first request settles, successfully or not. */
  loading: boolean;
  /** Fetches the configuration again, e.g. after the settings page saves. */
  refresh: () => Promise<AuthConfig>;
}

/** What the site shows before the configuration arrives, or if it can't be fetched. */
export const DEFAULT_CONFIG: AuthConfig = {
  configured: false,
  dev_mode: false,
  issuer: "",
  version: "",
  commit: null,
};

const SiteConfigContext = createContext<SiteConfigState | null>(null);

async function fetchConfig(): Promise<AuthConfig> {
  return { ...DEFAULT_CONFIG, ...(await api.get<AuthConfig>("/api/auth/config")) };
}

export function SiteConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AuthConfig>(DEFAULT_CONFIG);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchConfig()
      .then(setConfig)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const refresh = useCallback(async () => {
    const next = await fetchConfig();
    setConfig(next);
    return next;
  }, []);

  const value = useMemo(() => ({ config, loading, refresh }), [config, loading, refresh]);
  return <SiteConfigContext.Provider value={value}>{children}</SiteConfigContext.Provider>;
}

export function useSiteConfig(): SiteConfigState {
  const ctx = useContext(SiteConfigContext);
  if (!ctx) throw new Error("useSiteConfig must be used within SiteConfigProvider");
  return ctx;
}

/** The accent colour as configured, or null for the library's default blue. */
export function accentOf(config: AuthConfig): string | null {
  const value = config.accent_color?.trim();
  return value ? value : null;
}

/** `v1.2.3 (abc1234)` for the sidebar and the sign-in page's footer. */
export function buildLabel(config: AuthConfig): string {
  if (!config.version) return "";
  return `v${config.version}${config.commit ? ` (${config.commit})` : ""}`;
}
