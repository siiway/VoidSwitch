import { afterEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { RendererProvider, createDOMRenderer } from "@fluentui/react-components";
import i18n from "../src/i18n";
import { AuthContext, type AuthState } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeProvider";
import { SiteConfigProvider } from "../src/site/SiteConfigContext";
import { ConfirmProvider, ToastProvider } from "../src/components/ui";
import { Audit } from "../src/pages/Logs";

const window = new GlobalWindow({ url: "http://localhost/audit" });
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  location: window.location,
  history: window.history,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  matchMedia: window.matchMedia.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  globalThis.fetch = originalFetch;
});

test("audit actors show key metadata only for platform credentials", async () => {
  await i18n.changeLanguage("en");
  const fingerprint = "vsapi-ab12cd…wxyz";
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    const data = path.endsWith("/filters")
      ? { actions: [], scopes: [], target_types: [], actors: [], credentials: [] }
      : path === "/api/auth/config"
        ? { logs_page_size: 50 }
        : { items: [
            { id: 1, ts: "2026-12-12T00:00:00Z", actor_sub: "browser", actor_name: "Browser User", scope: "admin", action: "test", detail: {} },
            { id: 2, ts: "2026-12-12T00:00:00Z", actor_sub: "automation", actor_name: "Automation User", scope: "admin", action: "test", detail: {}, credential: fingerprint, credential_key: { id: 7, name: "Deploy", fingerprint } },
          ], total: 2, limit: 50, offset: 0 };
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const auth: AuthState = {
    user: null, loading: false, isOwner: true, isStaff: true, isRoleGroupAdmin: false,
    managedGroupIds: [], managedGroupNames: [], login: () => {}, tokenLogin: async () => {},
    devLogin: async () => {}, logout: () => {}, reload: async () => {},
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/audit"]}>
        <RendererProvider renderer={createDOMRenderer(document)}>
          <ThemeProvider accent="#0078d4" locale="en">
            <AuthContext.Provider value={auth}>
              <SiteConfigProvider><ToastProvider><ConfirmProvider><Audit /></ConfirmProvider></ToastProvider></SiteConfigProvider>
            </AuthContext.Provider>
          </ThemeProvider>
        </RendererProvider>
      </MemoryRouter>,
    );
  });
  const rows = host.querySelectorAll("[data-log-row]");
  expect(rows.length).toBe(2);
  const browser = rows[0].querySelectorAll("td")[2];
  const platform = rows[1].querySelectorAll("td")[2];
  expect(browser.textContent).toBe("Browser User");
  expect(browser.querySelectorAll("button").length).toBe(1);
  expect(platform.textContent).toBe("Automation UserDeploy#7");
  expect(platform.querySelectorAll("button").length).toBe(2);
  expect(Array.from(host.querySelectorAll("th")).some((cell) => cell.textContent === "Credential")).toBe(false);
  expect(i18n.t("logs.platformCredential", { fingerprint })).toBe(`Platform API Key ${fingerprint}`);
  await act(async () => { await i18n.changeLanguage("zh"); });
  expect(i18n.t("logs.platformCredential", { fingerprint })).toBe(`平台 API Key ${fingerprint}`);
});
