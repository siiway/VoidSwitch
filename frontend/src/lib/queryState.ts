// Page state in the query string. A page's filters, its tab, the dialog it has
// open: kept in the URL, so the page can be reloaded, bookmarked, shared and
// reached with the browser's back button in the state it was left in.
//
//   const [tab, setTab] = useQueryState("tab", "requests");
//   const [detail, setDetail] = useQueryState("detail", null, queryNumber);
//   const [levels, setLevels] = useQueryState("level", [], queryStrings);
//
// One `URLSearchParams` is shared by every hook on the page: each reads and
// writes only its own key, and writes with `history.replaceState`, so typing
// in a filter doesn't fill the history with every keystroke.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
} from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom";

/**
 * Reads one key's values from the query; writes them back. `null` removes
 * the key. `serialize` takes a wider type than `parse` gives, so a setter
 * can take what a dropdown hands it (`string`) while the state stays a
 * literal union: what isn't a known value reads back as the default.
 */
export interface QueryCodec<T, W = T> {
  parse: (values: string[]) => T;
  /** The values to write, or `null` for none. Write the default as `null`. */
  serialize: (value: W) => string[] | null;
}

/** A single string. An empty string is the default, and removes the key. */
export const queryString: QueryCodec<string> = {
  parse: (values) => values[0] ?? "",
  serialize: (value) => (value ? [value] : null),
};

/** A single number. `null` is the default. Invalid input reads as the default. */
export const queryNumber: QueryCodec<number | null> = {
  parse: (values) => {
    const n = Number(values[0]);
    return values.length > 0 && values[0] !== "" && Number.isFinite(n) ? n : null;
  },
  serialize: (value) => (value === null ? null : [String(value)]),
};

/**
 * A single string from a fixed set (a tab, a mode). Anything else — a stale
 * bookmark, a hand-edited URL — reads as the default instead of a value the
 * page doesn't know how to draw.
 */
export function queryEnum<T extends string>(
  allowed: readonly T[],
  fallback: T,
): QueryCodec<T, string> {
  return {
    parse: (values) => (allowed.includes(values[0] as T) ? (values[0] as T) : fallback),
    // Anything but a known value clears the key, so it reads back as the default.
    serialize: (value) => (allowed.includes(value as T) && value !== fallback ? [value] : null),
  };
}

/** Whether the key is present at all (`?live`), whatever its value. */
export const queryFlag: QueryCodec<boolean> = {
  parse: (values) => values.length > 0 && values[0] !== "0" && values[0] !== "false",
  serialize: (value) => (value ? [""] : null),
};

/** Every value of a repeated key (`?level=error&level=warn`). */
export const queryStrings: QueryCodec<string[]> = {
  parse: (values) => values.filter(Boolean),
  serialize: (values) => (values.length ? values : null),
};

export type QueryState<T, W = T> = [T, (next: W | ((current: T) => W)) => void];

const isUpdater = <T, W,>(next: unknown): next is (current: T) => W => typeof next === "function";

const pendingParams = new WeakMap<object, URLSearchParams>();

function useQueryParams() {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const update = useCallback((apply: (current: URLSearchParams) => URLSearchParams) => {
    const current = pendingParams.get(location) ?? new URLSearchParams(location.search);
    const next = apply(new URLSearchParams(current));
    if (next.toString() === current.toString()) return;
    pendingParams.set(location, next);
    setParams(next, { replace: true, preventScrollReset: true });
  }, [location, setParams]);
  return [params, update] as const;
}

/**
 * One piece of page state, kept in the query string under `key`.
 *
 * @param key The query parameter's name.
 * @param fallback What the state is when the key is absent or unreadable.
 * @param codec How the value is read from and written to the URL.
 */
export function useQueryState<T, W = T>(
  key: string,
  fallback: T,
  codec: QueryCodec<T, W> = queryString as unknown as QueryCodec<T, W>,
): QueryState<T, W> {
  const [params, update] = useQueryParams();
  const value = useMemo(() => {
    const values = params.getAll(key);
    return values.length === 0 ? fallback : codec.parse(values);
    // `params` is a new object on every search change; the codec is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, key]);

  const set = useCallback(
    (next: W | ((current: T) => W)) => {
      update(
        (prev) => {
          const updated = new URLSearchParams(prev);
          const had = prev.getAll(key).length > 0;
          const current: T = had ? codec.parse(prev.getAll(key)) : fallback;
          const resolved: W = isUpdater<T, W>(next) ? next(current) : next;
          const serialized = codec.serialize(resolved);
          updated.delete(key);
          for (const v of serialized ?? []) updated.append(key, v);
          return updated;
        },
      );
    },
    [update, key, codec, fallback],
  );

  return [value, set];
}

export interface QuerySearchState {
  value: string;
  search: string;
  setValue: (next: string) => void;
  clear: () => void;
  inputProps: {
    value: string;
    onChange: (_event: unknown, data: { value: string }) => void;
    onCompositionStart: () => void;
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  };
}

export function useQuerySearch(key = "q", delay = 300): QuerySearchState {
  const location = useLocation();
  const navigationType = useNavigationType();
  const [urlValue, setUrlValue] = useQueryState(key, "");
  const [value, setValueState] = useState(urlValue);
  const [search, setSearch] = useState(urlValue);
  const valueRef = useRef(urlValue);
  const setUrlRef = useRef(setUrlValue);
  const writtenRef = useRef(new Set<string>());
  const lastSeenRef = useRef(urlValue);
  const lastPathRef = useRef(location.pathname);
  const lastKeyRef = useRef(location.key);
  const timerRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  setUrlRef.current = setUrlValue;

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const pushUrl = useCallback(
    (next: string) => {
      cancelTimer();
      if (next === lastSeenRef.current) return;
      writtenRef.current.add(next);
      setUrlRef.current(next);
    },
    [cancelTimer],
  );

  const commit = useCallback(
    (next: string) => {
      setSearch(next);
      pushUrl(next);
    },
    [pushUrl],
  );

  const scheduleCommit = useCallback(() => {
    cancelTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commit(valueRef.current);
    }, delay);
  }, [cancelTimer, commit, delay]);

  const setValue = useCallback(
    (next: string) => {
      valueRef.current = next;
      setValueState(next);
      if (next === "") {
        commit("");
        return;
      }
      if (composingRef.current) {
        cancelTimer();
        return;
      }
      scheduleCommit();
    },
    [cancelTimer, commit, scheduleCommit],
  );

  const clear = useCallback(() => setValue(""), [setValue]);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
    cancelTimer();
  }, [cancelTimer]);

  const onCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLInputElement>) => {
      composingRef.current = false;
      const next = event.currentTarget.value;
      valueRef.current = next;
      setValueState(next);
      if (next === "") {
        commit("");
        return;
      }
      scheduleCommit();
    },
    [commit, scheduleCommit],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter") return;
      if (event.nativeEvent.isComposing || composingRef.current) return;
      commit(valueRef.current);
    },
    [commit],
  );

  useEffect(() => {
    if (lastKeyRef.current === location.key) return;
    lastKeyRef.current = location.key;
    const pathChanged = lastPathRef.current !== location.pathname;
    lastPathRef.current = location.pathname;
    if (
      pathChanged ||
      navigationType === "POP" ||
      navigationType === "PUSH"
    ) {
      lastSeenRef.current = urlValue;
      writtenRef.current.clear();
      cancelTimer();
      composingRef.current = false;
      valueRef.current = urlValue;
      setValueState(urlValue);
      setSearch(urlValue);
      return;
    }
    if (urlValue === lastSeenRef.current) return;
    lastSeenRef.current = urlValue;
    if (writtenRef.current.delete(urlValue)) return;
    writtenRef.current.clear();
    cancelTimer();
    composingRef.current = false;
    valueRef.current = urlValue;
    setValueState(urlValue);
    setSearch(urlValue);
  }, [location.key, location.pathname, urlValue, navigationType, cancelTimer]);

  useEffect(() => cancelTimer, [cancelTimer]);

  return {
    value,
    search,
    setValue,
    clear,
    inputProps: {
      value,
      onChange: (_event, data) => setValue(data.value),
      onCompositionStart,
      onCompositionEnd,
      onKeyDown,
    },
  };
}

/**
 * A filter set kept in the query string, for a page whose filters are flat
 * strings. Reads them on every render from the URL (so a link, the back
 * button and a reload all work), and writes one back with `set`.
 *
 *   const url = useUrlFilters({ model: "", user_sub: "" });
 *   url.set("model", "gpt-4");
 *
 * `names` maps a filter to its parameter when they differ; a filter mapped
 * to `""` is derived from others and not stored.
 */
export function useUrlFilters<F extends object>(
  defaults: F,
  names: Partial<Record<keyof F, string>> = {},
): UrlFilters<F> {
  const [params, update] = useQueryParams();
  const filters = useMemo(() => {
    const result: Record<string, string> = { ...(defaults as Record<string, string>) };
    for (const key of Object.keys(defaults)) {
      const name = names[key as keyof F] ?? key;
      if (!name) continue;
      const value = params.get(name);
      if (value != null) result[key] = value;
    }
    return result as F;
    // `params` is a new object on every search change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // Writes the given filters to the URL; an empty value removes the key.
  const write = useCallback(
    (patch: Record<string, string>) => {
      update((next) => {
        for (const key of Object.keys(patch)) {
          const name = names[key as keyof F] ?? key;
          if (!name) continue;
          const value = patch[key];
          if (value) next.set(name, value);
          else next.delete(name);
        }
        return next;
      });
    },
    [update, names],
  );

  const set = useCallback((key: keyof F, value: string) => write({ [key]: value }), [write]);
  const setMany = useCallback(
    (patch: Partial<Record<keyof F, string>>) => write({ ...patch } as Record<string, string>),
    [write],
  );
  // Clearing writes every default (all empty), which removes every key.
  const clear = useCallback(
    () => write({ ...defaults } as Record<string, string>),
    [write, defaults],
  );
  const any = Object.keys(defaults).some((key) => {
    const name = names[key as keyof F] ?? key;
    return !!name && filters[key as keyof F] !== "";
  });

  return { filters, set, setMany, clear, any };
}

export interface UrlFilters<F> {
  /** The filters, as read from the URL over the defaults. */
  filters: F;
  /** Sets one filter; an empty value removes it. */
  set: <K extends keyof F>(key: K, value: string) => void;
  /** Sets several at once, as a time range does. */
  setMany: (patch: Partial<Record<keyof F, string>>) => void;
  /** Removes every filter's parameter. */
  clear: () => void;
  /** Whether any filter has a value. */
  any: boolean;
}

/**
 * Replaces several keys at once — a preset that sets a whole filter set, or
 * a link that opens a page with a dialog up. Keys mapped to `null` are
 * removed; keys not mentioned are left as they are.
 */
export function useQueryPatch() {
  const [, update] = useQueryParams();
  return useCallback(
    (patch: Record<string, string | string[] | number | null>) => {
      update(
        (prev) => {
          const updated = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) continue;
            updated.delete(key);
            if (value === null) continue;
            for (const v of Array.isArray(value) ? value : [String(value)]) {
              updated.append(key, v);
            }
          }
          return updated;
        },
      );
    },
    [update],
  );
}

/**
 * The query string that carries a page's state elsewhere: a link from the
 * dashboard to the logs with a filter applied, or the address to copy.
 */
export function buildQuery(values: Record<string, string | number | boolean | string[] | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === false || value === "") continue;
    for (const v of Array.isArray(value) ? value : [String(value)]) params.append(key, v);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}
