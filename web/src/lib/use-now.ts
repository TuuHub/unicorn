"use client";

import { useCallback, useSyncExternalStore } from "react";

// One shared clock per cadence (`step` ms): zero duplicate timers across widgets, zero double
// mount renders, and automatic suspension when the browser tab is hidden.
interface ClockBucket {
  now: Date;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  onVis: (() => void) | null;
}

const BUCKETS = new Map<number, ClockBucket>();
const SSR_FALLBACK = new Date(0);

function getBucket(step: number): ClockBucket {
  let bucket = BUCKETS.get(step);
  if (!bucket) {
    bucket = { now: new Date(), listeners: new Set(), timer: null, onVis: null };
    BUCKETS.set(step, bucket);
  }
  return bucket;
}

function scheduleBucket(step: number, bucket: ClockBucket) {
  if (bucket.timer !== null) {
    clearTimeout(bucket.timer);
    bucket.timer = null;
  }
  if (bucket.listeners.size === 0) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const delay = step - (Date.now() % step) + 20;
  bucket.timer = setTimeout(() => {
    bucket.timer = null;
    if (bucket.listeners.size === 0) return;
    bucket.now = new Date();
    for (const fn of bucket.listeners) fn();
    scheduleBucket(step, bucket);
  }, delay);
}

function startBucket(step: number, bucket: ClockBucket) {
  bucket.now = new Date();
  scheduleBucket(step, bucket);
  if (!bucket.onVis && typeof document !== "undefined") {
    bucket.onVis = () => {
      if (document.hidden) {
        if (bucket.timer !== null) {
          clearTimeout(bucket.timer);
          bucket.timer = null;
        }
      } else {
        bucket.now = new Date();
        for (const fn of bucket.listeners) fn();
        scheduleBucket(step, bucket);
      }
    };
    document.addEventListener("visibilitychange", bucket.onVis);
  }
}

function stopBucket(step: number, bucket: ClockBucket) {
  if (bucket.timer !== null) {
    clearTimeout(bucket.timer);
    bucket.timer = null;
  }
  if (bucket.onVis && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", bucket.onVis);
    bucket.onVis = null;
  }
  BUCKETS.delete(step);
}

/**
 * The current time, ticking on the `step` ms boundary (one minute by default). Shared across all
 * widgets on the same cadence and paused while the tab is hidden.
 */
export function useNow(step = 60_000): Date {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const bucket = getBucket(step);
      const first = bucket.listeners.size === 0;
      bucket.listeners.add(onStoreChange);
      if (first) startBucket(step, bucket);
      return () => {
        bucket.listeners.delete(onStoreChange);
        if (bucket.listeners.size === 0) stopBucket(step, bucket);
      };
    },
    [step],
  );
  const getSnapshot = useCallback(() => getBucket(step).now, [step]);
  return useSyncExternalStore(subscribe, getSnapshot, () => SSR_FALLBACK);
}
