// Where to go after signing in. A session that expires mid-page sends the
// person to the sign-in page; this remembers the page they were on, so they
// land back on it instead of the dashboard — including the query string,
// which is where a page keeps its filters, tab and open dialog.
//
// The path is kept in `sessionStorage`, not in the URL alone: with OAuth the
// browser leaves for the identity provider and comes back, and only the
// backend can carry a value across that round trip (it signs the path into
// the OAuth state). `sessionStorage` covers the token and dev sign-ins, which
// never leave the app, and survives the reload the OAuth callback does.

const KEY = "voidswitch.redirect";
const SESSION_EXPIRED_KEY = "voidswitch.sessionExpired";

export function setSessionExpired(expired: boolean): void {
  try {
    if (expired) sessionStorage.setItem(SESSION_EXPIRED_KEY, "1");
    else sessionStorage.removeItem(SESSION_EXPIRED_KEY);
  } catch {
    return;
  }
}

export function isSessionExpired(): boolean {
  try {
    return sessionStorage.getItem(SESSION_EXPIRED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Whether a path is safe to redirect to: a path inside this app. Rejects
 * anything that could send the browser elsewhere (`//host`, `https://…`,
 * backslashes, which some browsers treat as slashes) and the sign-in pages
 * themselves, which would loop.
 */
export function isSafeRedirect(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return false;
  if (/[\\\r\n]/.test(path)) return false;
  if (path === "/login" || path.startsWith("/login/") || path === "/login/callback") return false;
  return true;
}

/** The current location as a redirect target, if it is one. */
export function currentPath(): string {
  return window.location.pathname + window.location.search;
}

/** Remembers where to return to. Call just before leaving for the sign-in page. */
export function rememberRedirect(path: string = currentPath()): void {
  try {
    if (isSafeRedirect(path)) sessionStorage.setItem(KEY, path);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the person returns to the dashboard instead.
  }
}

/** The remembered path, and forgets it. Null when there is none, or it isn't safe. */
export function takeRedirect(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return path && isSafeRedirect(path) ? path : null;
  } catch {
    return null;
  }
}

/** The remembered path, keeping it: the sign-in page says where it leads. */
export function peekRedirect(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    return path && isSafeRedirect(path) ? path : null;
  } catch {
    return null;
  }
}

/** Forgets the remembered path, e.g. when the person signs out on purpose. */
export function clearRedirect(): void {
  setSessionExpired(false);
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing stored.
  }
}
