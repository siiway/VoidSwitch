// Renders the app's shell in a DOM and fails on any error thrown while
// rendering — the class of bug a type check can't see (a hook called
// conditionally, a property read off undefined, a module that resolves at
// build time but throws at runtime). No browser: happy-dom, with `fetch`
// stubbed to the public site config.
//
//   bun test scripts/

// The DOM React, react-router and Griffel need: a happy-dom window whose
// properties are also the globals, so `document`, `navigator` and
// `localStorage` resolve as they do in a browser.
import { GlobalWindow } from "happy-dom";

const window = new GlobalWindow({ url: "http://localhost/" });
declare const globalThis: GlobalWindow & typeof globalThis;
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
  // React's `act`: this environment flushes effects itself.
  IS_REACT_ACT_ENVIRONMENT: true,
});

import { StrictMode, act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../src/i18n";
import { ThemeProvider } from "../src/theme/ThemeProvider";
import { SiteConfigProvider } from "../src/site/SiteConfigContext";
import { Layout } from "../src/components/Layout";
import { Login } from "../src/pages/Login";
import { AuthContext } from "../src/auth/AuthContext";
import type { AuthState } from "../src/auth/AuthContext";
import type { User } from "../src/api/types";
import { clearRedirect, rememberRedirect, setSessionExpired } from "../src/lib/redirect";

const SITE = {
  version: "0.3.0-test",
  commit: "abc1234",
  dev_mode: true,
  accent_color: "#0078d4",
  logs_page_size: 50,
};

// The one request the shell makes on its own: the public site config.
globalThis.fetch = (async () =>
  new Response(JSON.stringify(SITE), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

const OWNER: AuthState = {
  user: {
    id: 1,
    sub: "owner",
    username: "owner",
    name: "Owner",
    role: "owner",
    managed_group_ids: [],
    managed_group_names: [],
  } as User,
  loading: false,
  isStaff: true,
  isOwner: true,
  isRoleGroupAdmin: false,
  managedGroupIds: [],
  managedGroupNames: [],
  login: () => {},
  tokenLogin: async () => {},
  devLogin: async () => {},
  logout: () => {},
  reload: async () => {},
};

async function render(ui: ReactNode, path = "/") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <StrictMode>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </StrictMode>,
    );
  });
  // Let effects and the config fetch settle.
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  console.error = original;
  // Read the DOM before unmounting, which empties it.
  const navHrefs = Array.from(host.querySelectorAll<HTMLAnchorElement>('nav a[href]')).map((a) =>
    a.getAttribute("href"),
  );
  const result = { text: host.textContent ?? "", html: host.innerHTML, navHrefs, errors };
  await act(async () => root.unmount());
  return result;
}

const shell = (children: ReactNode) => (
  <SiteConfigProvider>
    <Inner>{children}</Inner>
  </SiteConfigProvider>
);

// The theme provider, as main.tsx stacks it (it is the Fluent provider too).
function Inner({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider accent="#0078d4" locale="en">
      {children}
    </ThemeProvider>
  );
}

describe("the shell renders without errors", () => {
  test("a remembered first-visit target does not imply an expired session", async () => {
    clearRedirect();
    rememberRedirect("/models?filter=enabled");
    const { text, errors } = await render(
      shell(<AuthContext.Provider value={{ ...OWNER, user: null }}><Login /></AuthContext.Provider>),
      "/login",
    );
    expect(errors).toEqual([]);
    expect(text).not.toContain("Your session has expired");
    clearRedirect();
  });

  test("an explicit expired-session flag shows the sign-in notice", async () => {
    setSessionExpired(true);
    const { text } = await render(
      shell(<AuthContext.Provider value={{ ...OWNER, user: null }}><Login /></AuthContext.Provider>),
      "/login",
    );
    expect(text).toContain("Your session has expired");
    clearRedirect();
  });

  test("the sign-in page", async () => {
    const { text, errors } = await render(
      shell(
        <AuthContext.Provider value={{ ...OWNER, user: null }}>
          <Login />
        </AuthContext.Provider>,
      ),
      "/login",
    );
    expect(errors).toEqual([]);
    expect(text).toContain("VoidSwitch");
    // Development sign-in shows in dev mode, from the public config.
    expect(text).toContain("Sign in");
  });

  test("the layout, for an owner", async () => {
    const { text, navHrefs, errors } = await render(
      shell(
        <AuthContext.Provider value={OWNER}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/dashboard" element={<h1>Dashboard</h1>} />
            </Route>
          </Routes>
        </AuthContext.Provider>,
      ),
      "/dashboard",
    );
    expect(errors).toEqual([]);
    // Every page an owner reaches has a link in the sidebar.
    expect(navHrefs).toEqual([
      "/dashboard",
      "/providers",
      "/models",
      "/nodes",
      "/tokens",
      "/api-keys",
      "/users",
      "/role-groups",
      "/stats",
      "/logs",
      "/audit",
      "/settings",
      "/chat",
      "/token",
    ]);
    // The page is rendered inside the shell.
    expect(text).toContain("Dashboard");
  });

  test("the layout hides staff pages from a member", async () => {
    const member: AuthState = {
      ...OWNER,
      user: { ...OWNER.user, role: "member" } as User,
      isStaff: false,
      isOwner: false,
    };
    const { navHrefs, errors } = await render(
      shell(
        <AuthContext.Provider value={member}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/dashboard" element={<h1>Dashboard</h1>} />
            </Route>
          </Routes>
        </AuthContext.Provider>,
      ),
      "/dashboard",
    );
    expect(errors).toEqual([]);
    // A member sees the pages for everyone, and none of the staff ones.
    // (Their "My Tokens" is /token; the owner's "Tokens" is /tokens.)
    expect(navHrefs).toEqual(["/dashboard", "/models", "/stats", "/logs", "/chat", "/token"]);
  });
});
