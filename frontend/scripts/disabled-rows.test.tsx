import { afterEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { RendererProvider, createDOMRenderer, TableBody, TableCell, TableRow } from "@fluentui/react-components";
import "../src/i18n";
import i18n from "../src/i18n";
import { AuthContext, type AuthState } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeProvider";
import { ConfirmProvider, DataTable, ToastProvider, useRowClasses } from "../src/components/ui";
import { Providers } from "../src/pages/Providers";
import { ProviderKeys } from "../src/pages/ProviderKeys";
import type { User } from "../src/api/types";

const window = new GlobalWindow({ url: "http://localhost/" });
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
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

function auth(role: "owner" | "admin" | "member"): AuthState {
  return {
    user: { id: 1, role, username: role } as User,
    loading: false,
    isOwner: role === "owner",
    isStaff: role !== "member",
    isRoleGroupAdmin: false,
    managedGroupIds: [],
    managedGroupNames: [],
    login: () => {},
    tokenLogin: async () => {},
    devLogin: async () => {},
    logout: () => {},
    reload: async () => {},
  };
}

async function render(ui: ReactNode, role: "owner" | "admin" | "member" = "owner") {
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/providers/1/keys"]}>
        <RendererProvider renderer={createDOMRenderer(document)}>
        <ThemeProvider accent="#0078d4" locale="en">
          <AuthContext.Provider value={auth(role)}>
            <ToastProvider><ConfirmProvider>{ui}</ConfirmProvider></ToastProvider>
          </AuthContext.Provider>
        </ThemeProvider>
        </RendererProvider>
      </MemoryRouter>,
    );
  });
  for (let index = 0; index < 6; index++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  return host;
}

function mockApi(addedBy = 2) {
  const mutations: { path: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "PATCH") {
      mutations.push({ path, body: JSON.parse(String(init.body)) });
    }
    const data = path === "/api/admin/providers"
      ? [true, false].map((enabled, index) => ({
          id: index + 1, name: `provider-${index}`, type: "openai", enabled,
          added_by: addedBy, active_key_count: 0, key_count: 0,
        }))
      : path === "/api/admin/providers/1/keys"
        ? ["active", "disabled", "rate_limited", "invalid", "deleted"].map((status, index) => ({
            id: index + 1, status, key_preview: status, balance: {}, total_requests: 0,
            failed_count: 0, pool: "", added_by: 2,
          }))
        : [];
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return mutations;
}

describe("disabled table records", () => {
  test("the shared row class dims without italicizing or disabling interaction", async () => {
    function Rows() {
      const styles = useRowClasses();
      return <DataTable ariaLabel="records"><TableBody><TableRow className={styles.disabled}>
        <TableCell><button>Enable</button></TableCell>
      </TableRow></TableBody></DataTable>;
    }
    const host = await render(<Rows />);
    const row = host.querySelector("tbody tr")!;
    expect(window.getComputedStyle(row).opacity).toBe("0.55");
    expect(window.getComputedStyle(row).fontStyle).not.toBe("italic");
    expect(host.querySelector("button")!.disabled).toBe(false);
  });

  for (const role of ["owner", "admin", "member"] as const) {
    test(`providers show passive status and preserve ${role} action permissions`, async () => {
      const mutations = mockApi();
      const host = await render(<Providers />, role);
      const rows = Array.from(host.querySelectorAll("tbody tr"));
      expect(rows).toHaveLength(2);
      expect(rows[1].className).not.toBe(rows[0].className);
      // Columns are addressable by heading rather than by position: the table
      // lets a viewer hide and reorder its own columns.
      const columnIndex = (heading: string) =>
        Array.from(host.querySelectorAll("thead th")).findIndex((th) =>
          th.textContent?.trim() === heading,
        );
      const statusColumn = columnIndex(i18n.t("providers.status"));
      expect(statusColumn).toBeGreaterThanOrEqual(0);
      for (const [index, row] of rows.entries()) {
        const status = row.querySelectorAll("td")[statusColumn];
        expect(status.textContent).toBe(i18n.t(index === 0 ? "common.enabled" : "common.disabled"));
        expect(status.querySelector("button")).toBeNull();
        await act(async () => { (status as HTMLElement).click(); });
        expect(mutations).toHaveLength(0);
        const actions = row.querySelectorAll("td")[statusColumn + 1];
        expect(actions.querySelector(`[aria-label="${i18n.t("common.delete")}"]`) !== null).toBe(role === "owner");
      }
      const toggle = rows[1].querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("common.enable")}"]`);
      expect(toggle !== null).toBe(role !== "member");
      if (toggle) {
        expect(toggle.textContent).toBe("");
        await act(async () => { toggle.click(); });
        expect(mutations).toEqual([{ path: "/api/admin/providers/2", body: { enabled: true } }]);
      }
    });
  }

  test("members retain toggle permission for their own providers", async () => {
    const mutations = mockApi(1);
    const host = await render(<Providers />, "member");
    const row = host.querySelectorAll("tbody tr")[0];
    const toggle = row.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("common.disable")}"]`)!;
    expect(toggle).not.toBeNull();
    expect(row.querySelector(`button[aria-label="${i18n.t("common.delete")}"]`)).toBeNull();
    await act(async () => { toggle.click(); });
    expect(mutations).toEqual([{ path: "/api/admin/providers/1", body: { enabled: false } }]);
  });

  test("provider keys dim disabled status, not rate-limited, invalid or deleted status", async () => {
    mockApi();
    const host = await render(<Routes><Route path="/providers/:id/keys" element={<ProviderKeys />} /></Routes>);
    const rows = Array.from(host.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.className !== rows[0].className)).toEqual([false, true, false, false, false]);
  });
});
