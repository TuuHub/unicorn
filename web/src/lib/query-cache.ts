"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Lightweight stale-while-revalidate JSON cache with in-flight deduplication,
// invalidation, and hover prefetching for secondary panel API routes.

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const subscribers = new Set<(prefix?: string) => void>();
const CACHE = new Map<string, CacheEntry<unknown>>();
const IN_FLIGHT = new Map<string, { promise: Promise<unknown>; gen: number }>();
const KEY_GEN = new Map<string, number>();
const PREFIX_GEN = new Map<string, number>();
let globalGen = 0;
let seqCounter = 0;
const DEFAULT_STALE_MS = 30_000;
const MAX_ENTRIES = 64;

function currentGen(url: string): number {
  let gen = Math.max(globalGen, KEY_GEN.get(url) ?? 0);
  for (const [prefix, pGen] of PREFIX_GEN) {
    if (pGen > gen && (url === prefix || url.startsWith(prefix))) gen = pGen;
  }
  return gen;
}

function putCache<T>(url: string, data: T) {
  if (CACHE.size >= MAX_ENTRIES && !CACHE.has(url)) {
    const oldest = CACHE.keys().next().value;
    if (oldest !== undefined) CACHE.delete(oldest);
  }
  CACHE.set(url, { data, fetchedAt: Date.now() });
}

export function invalidateQuery(urlOrPrefix?: string) {
  const nextGen = ++seqCounter;
  if (!urlOrPrefix) {
    globalGen = nextGen;
    CACHE.clear();
    IN_FLIGHT.clear();
    KEY_GEN.clear();
    PREFIX_GEN.clear();
    for (const notify of subscribers) notify();
    return;
  }
  PREFIX_GEN.set(urlOrPrefix, nextGen);
  KEY_GEN.set(urlOrPrefix, nextGen);
  for (const key of CACHE.keys()) {
    if (key === urlOrPrefix || key.startsWith(urlOrPrefix)) {
      CACHE.delete(key);
      KEY_GEN.set(key, nextGen);
    }
  }
  for (const key of IN_FLIGHT.keys()) {
    if (key === urlOrPrefix || key.startsWith(urlOrPrefix)) {
      KEY_GEN.set(key, nextGen);
      IN_FLIGHT.delete(key);
    }
  }
  for (const notify of subscribers) notify(urlOrPrefix);
}

export function getCachedQuery<T>(url: string): T | null {
  const hit = CACHE.get(url);
  return hit ? (hit.data as T) : null;
}

export function fetchCachedJson<T>(url: string, opts?: { force?: boolean; staleMs?: number }): Promise<T> {
  const staleMs = opts?.staleMs ?? DEFAULT_STALE_MS;
  const hit = CACHE.get(url);
  if (!opts?.force && hit && Date.now() - hit.fetchedAt < staleMs) {
    return Promise.resolve(hit.data as T);
  }
  const gen = currentGen(url);
  const existing = IN_FLIGHT.get(url);
  if (existing && !opts?.force && existing.gen === gen) return existing.promise as Promise<T>;

  const startGen = opts?.force ? ++seqCounter : gen;
  if (opts?.force) KEY_GEN.set(url, startGen);

  const promise = fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const json = (await res.json()) as T;
      // Never allow an older in-flight response to resurrect data invalidated while it was pending.
      if (currentGen(url) === startGen) {
        putCache(url, json);
      }
      return json;
    })
    .finally(() => {
      if (IN_FLIGHT.get(url)?.promise === promise) IN_FLIGHT.delete(url);
    });
  IN_FLIGHT.set(url, { promise, gen: startGen });
  return promise;
}

/** Fire-and-forget hover/focus prefetch — populates cache so navigation opens instantaneously. */
export function prefetchJson(url: string, staleMs = DEFAULT_STALE_MS) {
  if (typeof window === "undefined") return;
  const hit = CACHE.get(url);
  if (hit && Date.now() - hit.fetchedAt < staleMs) return;
  void fetchCachedJson(url, { staleMs }).catch(() => undefined);
}

export function useCachedJson<T>(
  url: string | null,
  opts?: { staleMs?: number },
): {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: (force?: boolean) => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
} {
  const staleMs = opts?.staleMs ?? DEFAULT_STALE_MS;
  const [data, setData] = useState<T | null>(() => (url ? getCachedQuery<T>(url) : null));
  const [loading, setLoading] = useState<boolean>(() => Boolean(url && !getCachedQuery<T>(url)));
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const reload = useCallback(
    async (force = true) => {
      if (!url) return;
      const seq = ++requestSeq.current;
      setError(null);
      if (!getCachedQuery<T>(url)) setLoading(true);
      try {
        const next = await fetchCachedJson<T>(url, { force, staleMs });
        if (requestSeq.current === seq) setData(next);
      } catch (err) {
        if (requestSeq.current === seq) {
          setError(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't load data. Check your connection and try again.");
        }
      } finally {
        if (requestSeq.current === seq) setLoading(false);
      }
    },
    [url, staleMs],
  );

  useEffect(() => {
    if (!url) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const cached = getCachedQuery<T>(url);
    // Never leave stale data from a previous URL (e.g. previous unit or Ed thread) on screen.
    setData(cached);
    setError(null);
    setLoading(!cached);

    // Revalidate mounted consumers too. Superseded reads must not overwrite local state.
    const onInvalidate = (prefix?: string) => {
      if (!prefix || url.startsWith(prefix)) void reload(false);
    };
    subscribers.add(onInvalidate);
    void reload(false);
    return () => {
      subscribers.delete(onInvalidate);
      requestSeq.current++;
    };
  }, [url, reload]);

  return { data, loading, error, reload, setData };
}
