// Loading data for a page: the first load shows a spinner, later reloads keep
// the current data on screen while they run, and an error replaces it.
//
//   const users = useAsync(() => api.get("/api/admin/users"));
//   <PageHeader onRefresh={users.reload} refreshing={users.refreshing} />
//
// `fn` runs when `deps` change and on `reload()`. It isn't a dependency
// itself, so a page can pass an inline closure without refetching on every
// render; list what it reads in `deps`.

import { useCallback, useEffect, useState } from "react";

export interface AsyncState<T> {
  data: T | null;
  /** True during the first load, when there is nothing to show yet. */
  loading: boolean;
  /** True during a reload while previous data is still on screen. */
  refreshing: boolean;
  /** The error's message, or null. Cleared when the next load starts. */
  error: string | null;
  reload: () => void;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const hasData = data !== null;

  useEffect(() => {
    let alive = true;
    if (hasData) setRefreshing(true);
    else setLoading(true);
    setError(null);
    fn()
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, refreshing, error, reload };
}

/**
 * A value that settles: fast-changing input (a search box) is echoed after
 * `delay` ms of no further change, so a fetch keyed on it runs once.
 */
export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(handle);
  }, [value, delay]);
  return debounced;
}
