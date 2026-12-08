import { useCallback, useEffect, useRef, useState } from 'react';

/** State mirrored to localStorage, so the chosen customer and the cart survive a reload. */
export function useStoredState<T>(key: string, initial: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue];
}

export interface Loadable<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
}

/**
 * Loads `fetcher` when `deps` change and, while `pollMs(data)` returns a number, again after that many ms.
 * A failed poll keeps the last good data and shows the error, so a network blip does not blank the page.
 */
export function useLoad<T>(
  fetcher: (() => Promise<T>) | null,
  deps: unknown[],
  pollMs?: (data: T | undefined) => number | null,
): Loadable<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const pollRef = useRef(pollMs);
  pollRef.current = pollMs;
  const generation = useRef(0);
  const sent = useRef(0);
  const applied = useRef(0);

  const reload = useCallback(async () => {
    const f = fetcherRef.current;
    if (!f) return;
    const gen = generation.current;
    const seq = ++sent.current;
    // Only the newest answer counts: a slow poll that started before a payment must not
    // overwrite the fresher reload that followed it.
    const current = () => gen === generation.current && seq > applied.current;
    setLoading(true);
    try {
      const d = await f();
      if (!current()) return;
      applied.current = seq;
      setData(d);
      setError(undefined);
    } catch (e) {
      if (!current()) return;
      applied.current = seq;
      setError(e);
    } finally {
      if (gen === generation.current && seq === sent.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    generation.current++;
    setData(undefined);
    setError(undefined);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const interval = pollRef.current?.(data) ?? null;
  useEffect(() => {
    if (interval === null) return;
    const t = setInterval(() => void reload(), interval);
    return () => clearInterval(t);
  }, [interval, reload]);

  return { data, error, loading, reload };
}

/** Re-renders every second; returns Date.now(). */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
