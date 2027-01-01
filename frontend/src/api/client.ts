// Thin fetch wrapper that attaches the dashboard session token and
// centralises error handling.

import { rememberRedirect, setSessionExpired } from "../lib/redirect";

// When VITE_API_BASE is set (local dev points it at :8080), use it. Otherwise
// fall back to the current origin so a single-origin deployment — where a proxy
// serves the dashboard and forwards the API on the same host — just works, and
// the copyable snippets below show the real public URL.
export const API_BASE =
  import.meta.env.VITE_API_BASE?.replace(/\/$/, "") ||
  (typeof window !== "undefined"
    ? window.location.origin
    : "http://localhost:8080");

const TOKEN_KEY = "voidswitch.token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
  setSessionExpired(false);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Options = {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | string[] | undefined>;
};

// errorMessage reads a failed response's body once: the JSON `detail` (or
// `error.message`) when present, otherwise a short text excerpt (an HTML error
// page / proxy message), so the UI never shows only "Request failed (502)" and
// hides what the server actually said.
async function errorMessage(res: Response): Promise<string> {
  const fallback = `Request failed (${res.status})`;
  let text = "";
  try {
    text = await res.text();
  } catch {
    return fallback;
  }
  if (!text) return fallback;
  try {
    const data = JSON.parse(text) as { detail?: string; error?: { message?: string } };
    if (typeof data.detail === "string" && data.detail) return data.detail;
    if (typeof data.error?.message === "string" && data.error.message) return data.error.message;
  } catch {
    /* not JSON */
  }
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return fallback;
  return `${fallback}: ${trimmed.length > 300 ? trimmed.slice(0, 300) + "…" : trimmed}`;
}

async function request<T>(path: string, opts: Options = {}): Promise<T> {
  const url = new URL(API_BASE + path);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (Array.isArray(v)) {
        url.searchParams.delete(k);
        for (const entry of v) url.searchParams.append(k, entry);
      } else if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(url.toString(), {
    method: opts.method || "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    // Always hit the network — never serve a reload from the browser's HTTP
    // cache, otherwise freshly-added rows won't show up after a refetch.
    cache: "no-store",
  });

  if (res.status === 401) {
    clearToken();
    if (token) setSessionExpired(true);
    // The session ran out: remember the page, so sign-in leads back to it.
    // The sign-in page itself, and a request made while already signed out
    // (the provider's first `/api/me`), don't redirect — a redirect loop
    // would keep the person from ever reaching the form.
    if (token && !location.pathname.startsWith("/login")) {
      rememberRedirect();
      location.assign("/login");
    }
    throw new ApiError(401, "Unauthorized");
  }

  if (!res.ok) {
    throw new ApiError(res.status, await errorMessage(res));
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function stream(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const url = new URL(API_BASE + path);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(url.toString(), {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    cache: "no-store",
  });

  if (res.status === 401) {
    clearToken();
    if (token) setSessionExpired(true);
    if (token && !location.pathname.startsWith("/login")) {
      rememberRedirect();
      location.assign("/login");
    }
    throw new ApiError(401, "Unauthorized");
  }

  if (!res.ok) {
    throw new ApiError(res.status, await errorMessage(res));
  }

  return res;
}

export const api = {
  get: <T>(path: string, query?: Options["query"]) =>
    request<T>(path, { query }),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PUT", body }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  stream: (path: string, body?: unknown, signal?: AbortSignal) =>
    stream(path, body, signal),
};
