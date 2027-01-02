import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "../auth/AuthContext";

export type OverTimeMode = "A" | "B" | "C";
export type OverlayMode = "popup" | "drawer";
export const LIVE_LOG_CAP_DEFAULT = 300;
const event = "vs-prefs-changed";
const memory = new Map<string, string | null>();

function subscribe(sync: () => void) {
  window.addEventListener(event, sync);
  window.addEventListener("storage", sync);
  return () => {
    window.removeEventListener(event, sync);
    window.removeEventListener("storage", sync);
  };
}

function usePrefix() {
  const { user } = useAuth();
  return user ? `vs.v1.${encodeURIComponent(location.origin)}.${user.id}.${encodeURIComponent(user.sub)}:` : "";
}

function read(key: string) {
  if (!key) return null;
  if (memory.has(key)) return memory.get(key) ?? null;
  try { return localStorage.getItem(key); } catch { return null; }
}

export function usePreference<T>(scope: string, fallback: T, parse?: (raw:string)=>T|undefined, serialize?: (value:T)=>string|null): [T, (value: T | ((current:T)=>T)) => void] {
  const prefix = usePrefix();
  const key = prefix && prefix + scope;
  const raw = useSyncExternalStore(subscribe, () => read(key), () => null);
  const value = useMemo(() => {
    if (raw === null) return fallback;
    try {
      // A value kept as JSON reads back as stored; anything else is text.
      const parsed: unknown = parse ? parse(raw) : JSON.parse(raw);
      if (parsed == null || (fallback != null && (typeof parsed !== typeof fallback || Array.isArray(parsed) !== Array.isArray(fallback)))) return fallback;
      return parsed as T;
    } catch { return fallback; }
  }, [raw, fallback, parse]);
  const update = useCallback((next: T | ((current: T) => T)) => {
    if (!key) return;
    const resolved = typeof next === "function" ? (next as (current: T) => T)(value) : next;
    const encoded = resolved == null ? null : serialize ? serialize(resolved) : JSON.stringify(resolved);
    try {
      if (encoded === null) localStorage.removeItem(key);
      else localStorage.setItem(key, encoded);
      memory.delete(key);
    } catch { memory.set(key, encoded); }
    window.dispatchEvent(new Event(event));
  }, [key, serialize, value]);
  return [value, update];
}

export function useResetPreferences() {
  const prefix = usePrefix();
  return useCallback(() => {
    if (!prefix) return;
    for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key);
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
    } catch { return; } finally { window.dispatchEvent(new Event(event)); }
  }, [prefix]);
}

export function useOverTimeMode(): [OverTimeMode, (mode: OverTimeMode) => void] {
  const [value, set] = usePreference<OverTimeMode>("stats.overTimeMode", "A");
  return [value === "B" || value === "C" ? value : "A", set];
}

export function useLiveLogCap(): [number, (cap: number) => void] {
  const [value, set] = usePreference("logs.liveLogCap", LIVE_LOG_CAP_DEFAULT);
  return [Number.isSafeInteger(value) && value > 0 ? value : LIVE_LOG_CAP_DEFAULT, set];
}

export function usePageSize(key: string): [number | null, (limit: number | null) => void] {
  const [value, set] = usePreference<number | null>(key, null);
  return [value && Number.isSafeInteger(value) && value > 0 ? value : null, set];
}

export function useOverlayModePreference(): [OverlayMode, (mode: OverlayMode) => void] {
  const [value, set] = usePreference<OverlayMode>("ui.overlayMode", "popup");
  return [value === "drawer" ? value : "popup", set];
}

export function useOverlayMode(): OverlayMode {
  return useOverlayModePreference()[0];
}

export function useFullWidthPreference(): [boolean, (value: boolean) => void] {
  const [value, set] = usePreference<boolean>("ui.fullWidth", false);
  return [value === true, set];
}
