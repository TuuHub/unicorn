"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import * as stylex from "@stylexjs/stylex";
import { invalidateQuery } from "@/lib/query-cache";
import { darkTheme, lightTheme } from "@/styles/themes";
import type {
  AskClient,
  BoardSlot,
  MemoryState,
  Note,
  NotificationPrefs,
  PanelBootstrap,
  PlanTaskStatus,
  SerializedItem,
  Timetable,
  WidgetState,
} from "@/types";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type ThemeMode = "system" | "light" | "dark";

export interface ToastItem {
  id: number;
  message: string;
  tone?: "default" | "success" | "error";
  actionLabel?: string;
  onAction?: () => void;
}

export interface PanelActionsValue {
  setTheme: (next: ThemeMode) => void;
  setCmdOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setShortcutsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  pushToast: (message: string, opts?: Omit<ToastItem, "id" | "message">) => void;
  dismissToast: (id: number) => void;
  refreshBootstrap: (force?: boolean) => Promise<void>;
  markDeadline: (source: string, itemId: string, mark: "done" | "ignored" | "clear") => void;
  decideSuggestion: (id: string, decision: "accept" | "reject" | "reopen") => Promise<boolean>;
  setPlanTaskStatus: (planKey: string, line: number, text: string, status: PlanTaskStatus) => void;
  markBriefRead: (id: string, opts?: { silent?: boolean }) => void;
  markBriefUnread: (id: string) => void;
  markAllBriefsRead: () => void;
  saveBoardLayout: (slots: BoardSlot[]) => Promise<void>;
  resetBoardLayout: () => Promise<void>;
  saveWidgets: (fields: Record<string, string>) => Promise<WidgetState | null>;
  saveTimetable: (fields: Record<string, string>) => Promise<{ ok: true } | { ok: false; error: string }>;
  saveNote: (fields: Record<string, string>) => Promise<{ ok: true; note: Note | null } | { ok: false; error: string }>;
  mutateMemory: (target: "user" | "notes" | "corrections", formFields: Record<string, string>) => Promise<boolean>;
  undoMemoryChange: (changeId: number) => Promise<boolean>;
  saveNotificationPrefs: (prefs: NotificationPrefs) => Promise<boolean>;
  postNotificationChannel: (fields: Record<string, string>) => Promise<{ ok: boolean; error?: string }>;
  syncNow: () => Promise<void>;
  /** Saves the chat app prompts open in; null asks each time. */
  saveAskClient: (client: AskClient | null) => Promise<boolean>;
}

export interface PanelDataState {
  data: PanelBootstrap | null;
  loading: boolean;
  error: string | null;
}

export interface PanelOverlayState {
  cmdOpen: boolean;
  shortcutsOpen: boolean;
}

export interface PanelContextValue extends PanelActionsValue, PanelDataState, PanelOverlayState {
  syncing: boolean;
  theme: ThemeMode;
  toasts: ToastItem[];
}

interface DataStore {
  get: () => PanelDataState;
  subscribe: (fn: () => void) => () => void;
}

const PanelActionsContext = createContext<PanelActionsValue | null>(null);
const PanelDataContext = createContext<PanelDataState | null>(null);
const PanelDataStoreContext = createContext<DataStore | null>(null);
const PanelToastContext = createContext<ToastItem[] | null>(null);
const PanelOverlayContext = createContext<PanelOverlayState | null>(null);
const PanelThemeContext = createContext<ThemeMode | null>(null);
const PanelSyncContext = createContext<boolean | null>(null);

const LIGHT_THEME_CLASSES = (stylex.props(lightTheme).className ?? "").split(/\s+/).filter(Boolean);
const DARK_THEME_CLASSES = (stylex.props(darkTheme).className ?? "").split(/\s+/).filter(Boolean);

function syncDocumentTheme(mode: ThemeMode) {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  for (const cls of LIGHT_THEME_CLASSES) html.classList.remove(cls);
  for (const cls of DARK_THEME_CLASSES) html.classList.remove(cls);
  if (mode === "light") {
    html.setAttribute("data-theme", "light");
    for (const cls of LIGHT_THEME_CLASSES) html.classList.add(cls);
  } else if (mode === "dark") {
    html.setAttribute("data-theme", "dark");
    for (const cls of DARK_THEME_CLASSES) html.classList.add(cls);
  } else {
    html.removeAttribute("data-theme");
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const isDark = mode === "dark" || (mode === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    meta.setAttribute("content", isDark ? "#0a0a0a" : "#ffffff");
  }
}

function readInitialBoot(): PanelBootstrap | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("__unicorn_boot");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as PanelBootstrap;
  } catch {
    return null;
  }
}

function suppressTransitionsBriefly() {
  if (typeof document === "undefined") return;
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.appendChild(style);
  void document.body.offsetHeight;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      style.remove();
    });
  });
}

const STALE_TAB_REFRESH_MS = 5 * 60_000;

export function PanelProvider({ children }: { children: React.ReactNode }) {
  const [dataState, setDataState] = useState<PanelDataState>({ data: null, loading: true, error: null });
  const [syncing, setSyncing] = useState(false);
  const [theme, setThemeState] = useState<ThemeMode>("system");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toastSeq = useRef(0);
  const toastTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const dataRef = useRef<PanelBootstrap | null>(dataState.data);
  const dataStateRef = useRef<PanelDataState>(dataState);
  const storeListeners = useRef(new Set<() => void>());
  const syncingRef = useRef(false);
  const bootstrapReqSeq = useRef(0);
  const bootstrapInFlight = useRef<Promise<void> | null>(null);
  const bootstrapEtag = useRef<string | null>(null);
  const lastFetchedAt = useRef<number>(0);

  dataRef.current = dataState.data;
  dataStateRef.current = dataState;

  const updateData = useCallback((updater: (prev: PanelBootstrap | null) => PanelBootstrap | null) => {
    setDataState((prev) => {
      const nextData = updater(prev.data);
      if (nextData === prev.data) return prev;
      const next: PanelDataState = { data: nextData, loading: false, error: null };
      dataRef.current = nextData;
      dataStateRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    for (const fn of storeListeners.current) fn();
  }, [dataState]);

  const dataStore = useMemo<DataStore>(
    () => ({
      get: () => dataStateRef.current,
      subscribe: (fn) => {
        storeListeners.current.add(fn);
        return () => storeListeners.current.delete(fn);
      },
    }),
    [],
  );

  // Restore saved theme & apply StyleX theme classes onto <html> before paint so Base UI Portals match.
  useIsoLayoutEffect(() => {
    try {
      const saved = localStorage.getItem("unicorn:theme") as ThemeMode | null;
      if (saved === "light" || saved === "dark" || saved === "system") {
        setThemeState(saved);
        syncDocumentTheme(saved);
      } else {
        syncDocumentTheme("system");
      }
    } catch {
      syncDocumentTheme("system");
    }
    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onChange = () => {
      suppressTransitionsBriefly();
      const current = (localStorage.getItem("unicorn:theme") as ThemeMode | null) ?? "system";
      if (current === "system") syncDocumentTheme("system");
    };
    mql?.addEventListener?.("change", onChange);
    return () => mql?.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    suppressTransitionsBriefly();
    setThemeState(next);
    try {
      localStorage.setItem("unicorn:theme", next);
    } catch {}
    syncDocumentTheme(next);
  }, []);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((message: string, opts?: Omit<ToastItem, "id" | "message">) => {
    const id = ++toastSeq.current;
    const item: ToastItem = { id, message, ...opts };
    setToasts((prev) => {
      // Keep recent error toasts and actionable Undo toasts visible instead of dropping them.
      const kept = prev.filter((t) => t.tone === "error" || Boolean(t.actionLabel) || opts?.tone === "error").slice(-2);
      return [...kept, item];
    });
    const ms = opts?.tone === "error" ? 5000 : opts?.actionLabel ? 4500 : 3400;
    const timer = setTimeout(() => {
      toastTimers.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, ms);
    toastTimers.current.set(id, timer);
  }, []);

  const refreshBootstrap = useCallback(async (force = false) => {
    // A read started before a completed mutation cannot confirm its result.
    if (!force && bootstrapInFlight.current) return bootstrapInFlight.current;
    const seq = ++bootstrapReqSeq.current;
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        const headers: Record<string, string> = { accept: "application/json" };
        if (!force && bootstrapEtag.current && dataRef.current) {
          headers["if-none-match"] = bootstrapEtag.current;
        }
        const res = await fetch("/panel/api/bootstrap", {
          credentials: "same-origin",
          cache: "no-cache",
          headers,
        });
        if (seq !== bootstrapReqSeq.current) return;
        if (res.status === 304) {
          lastFetchedAt.current = Date.now();
          setDataState((prev) => (prev.loading || prev.error ? { ...prev, loading: false, error: null } : prev));
          return;
        }
        if (!res.ok) {
          throw new Error(res.status === 401 ? "Session expired. Please sign in again." : `Couldn't load workspace (${res.status}).`);
        }
        const next = (await res.json()) as PanelBootstrap;
        if (seq !== bootstrapReqSeq.current) return;
        bootstrapEtag.current = res.headers.get("etag");
        lastFetchedAt.current = Date.now();
        dataRef.current = next;
        const state: PanelDataState = { data: next, loading: false, error: null };
        dataStateRef.current = state;
        setDataState(state);
      } catch (err) {
        if (seq !== bootstrapReqSeq.current) return;
        const msg = err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't reach Unicorn. Check your connection and try again.";
        setDataState((prev) => ({ data: prev.data, loading: false, error: prev.data ? null : msg }));
      } finally {
        if (bootstrapInFlight.current === run) bootstrapInFlight.current = null;
      }
    })();
    bootstrapInFlight.current = run;
    return run;
  }, []);

  // Hydrate synchronously from Worker-injected __unicorn_boot before first paint (0 waterfall).
  useIsoLayoutEffect(() => {
    const boot = readInitialBoot();
    if (boot) {
      dataRef.current = boot;
      lastFetchedAt.current = Date.now();
      const state: PanelDataState = { data: boot, loading: false, error: null };
      dataStateRef.current = state;
      setDataState(state);
      return;
    }
    void refreshBootstrap();
  }, [refreshBootstrap]);

  // Refresh silently when returning to a tab that has been hidden for more than 5 minutes.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && dataRef.current && Date.now() - lastFetchedAt.current > STALE_TAB_REFRESH_MS) {
        void refreshBootstrap();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [refreshBootstrap]);

  // Per-plan serialization queue, per-task sequence numbers, and last server-confirmed status
  // so rapid clicks stay ordered and consecutive failures roll back to the real server status.
  const planQueues = useRef(new Map<string, Promise<void>>());
  const planTaskSeq = useRef(new Map<string, number>());
  const planTaskConfirmed = useRef(new Map<string, PlanTaskStatus>());

  // Moves one task between Planned, In progress and Completed.
  const setPlanTaskStatus = useCallback(
    (planKey: string, line: number, text: string, status: PlanTaskStatus) => {
      const cur = dataRef.current;
      const plan = cur?.plans.items.find((p) => p.key === planKey);
      if (!cur || !plan) return;
      let prevStatus: PlanTaskStatus = "todo";
      for (const b of plan.blocks) {
        if (b.type !== "tasks") continue;
        const hit = b.items.find((it) => it.line === line);
        if (hit) prevStatus = hit.status ?? (hit.checked ? "done" : "todo");
      }
      if (prevStatus === status) return;
      const taskKey = `${planKey}:${line}`;
      if (!planTaskConfirmed.current.has(taskKey)) {
        planTaskConfirmed.current.set(taskKey, prevStatus);
      }
      const seq = (planTaskSeq.current.get(taskKey) ?? 0) + 1;
      planTaskSeq.current.set(taskKey, seq);

      const apply = (target: PlanTaskStatus, updatedAt?: string) =>
        updateData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            plans: {
              ...prev.plans,
              items: prev.plans.items.map((p) => {
                if (p.key !== planKey) return p;
                let done = 0;
                let total = 0;
                const blocks = p.blocks.map((block) => {
                  if (block.type !== "tasks") return block;
                  return {
                    ...block,
                    items: block.items.map((item) => {
                      const next = item.line === line ? { ...item, status: target, checked: target === "done" } : item;
                      total += 1;
                      if (next.checked) done += 1;
                      return next;
                    }),
                  };
                });
                return { ...p, blocks, done, total, ...(updatedAt ? { updatedAt } : {}) };
              }),
            },
          };
        });
      apply(status);

      const prevQueue = planQueues.current.get(planKey) ?? Promise.resolve();
      const nextQueue = prevQueue
        .catch(() => undefined)
        .then(async () => {
          const latestCsrf = dataRef.current?.meta.csrf ?? cur.meta.csrf ?? "";
          const body = new URLSearchParams({ csrf: latestCsrf, kind: plan.kind, subject: plan.subject, line: String(line), text, status });
          const res = await fetch("/panel/plans/status", {
            method: "POST",
            credentials: "same-origin",
            keepalive: true,
            headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
            body: body.toString(),
          });
          const json = (await res.json().catch(() => null)) as { ok?: boolean; updatedAt?: string } | null;
          if (!res.ok || !json?.ok) throw new Error("refused");
          bootstrapEtag.current = null;
          planTaskConfirmed.current.set(taskKey, status);
          if (planTaskSeq.current.get(taskKey) === seq) planTaskConfirmed.current.delete(taskKey);
          if (json.updatedAt) {
            updateData((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                plans: {
                  ...prev.plans,
                  items: prev.plans.items.map((p) => (p.key === planKey ? { ...p, updatedAt: json.updatedAt! } : p)),
                },
              };
            });
          }
        })
        .catch(() => {
          // Only roll back if no newer edit for this task superseded us, and always roll back to
          // the last server-confirmed status (not an earlier unconfirmed optimistic status).
          if (planTaskSeq.current.get(taskKey) === seq) {
            const confirmed = planTaskConfirmed.current.get(taskKey) ?? prevStatus;
            planTaskConfirmed.current.delete(taskKey);
            apply(confirmed);
            pushToast("The plan changed since you opened it. Reload to see the latest.", { tone: "error" });
          }
        });
      planQueues.current.set(planKey, nextQueue);
      void nextQueue.finally(() => {
        if (planQueues.current.get(planKey) === nextQueue) planQueues.current.delete(planKey);
      });
    },
    [pushToast, updateData],
  );

  const markBriefUnread = useCallback(
    (id: string) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevReadAt = dataRef.current?.briefs.find((b) => b.id === id)?.readAt ?? null;
      updateData((prev) => {
        if (!prev) return prev;
        const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: null } : b));
        return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
      });
      pushToast("Marked unread.");
      const body = new URLSearchParams({ csrf, id });
      fetch("/panel/briefs/unread", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      })
        .then((res) => {
          if (!res.ok) throw new Error("failed");
          bootstrapEtag.current = null;
        })
        .catch(() => {
          updateData((prev) => {
            if (!prev) return prev;
            const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: prevReadAt } : b));
            return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
          });
          pushToast("Couldn't update brief.", { tone: "error" });
        });
    },
    [pushToast, updateData],
  );

  const markDeadlineRef = useRef<((source: string, itemId: string, mark: "done" | "ignored" | "clear") => void) | null>(null);
  const markDeadline = useCallback(
    (source: string, itemId: string, mark: "done" | "ignored" | "clear") => {
      const cur = dataRef.current;
      if (!cur) return;
      const same = (i: SerializedItem) => i.source === source && i.itemId === itemId;
      const title = cur.deadlines.find(same)?.title ?? cur.hiddenDeadlines?.find(same)?.title ?? "Deadline";
      if (mark !== "clear") {
        updateData((prev) => {
          if (!prev) return prev;
          const deadlines =
            mark === "ignored"
              ? prev.deadlines.filter((i) => !same(i))
              : prev.deadlines.map((i) => (same(i) ? { ...i, handedIn: true, markedBy: "done" as const, state: "done" } : i));
          const overdue = prev.overview.overdue.filter((i) => !same(i));
          const ahead = mark === "ignored" ? prev.overview.ahead.filter((i) => !same(i)) : prev.overview.ahead;
          const hiding = mark === "ignored" ? prev.deadlines.find(same) : undefined;
          return {
            ...prev,
            deadlines,
            hiddenDeadlines: hiding ? [...(prev.hiddenDeadlines ?? []), { ...hiding, hiddenBy: "you" as const }] : prev.hiddenDeadlines,
            overview: { ...prev.overview, overdue, ahead },
            meta: { ...prev.meta, overdueCount: overdue.length },
          };
        });
        pushToast(mark === "done" ? `Marked “${title}” done.` : `Hid “${title}”. It stays under Hidden on Deadlines.`, {
          actionLabel: "Undo",
          onAction: () => markDeadlineRef.current?.(source, itemId, "clear"),
        });
      } else {
        // Optimistic clear: restore hidden or marked-done deadline immediately without waiting 2 RTTs.
        updateData((prev) => {
          if (!prev) return prev;
          const hiddenHit = (prev.hiddenDeadlines ?? []).find(same);
          const hiddenDeadlines = (prev.hiddenDeadlines ?? []).filter((i) => !same(i));
          const deadlines = hiddenHit
            ? [...prev.deadlines, { ...hiddenHit, hiddenBy: undefined }]
            : prev.deadlines.map((i) => (same(i) ? { ...i, handedIn: false, markedBy: undefined, state: "open" } : i));
          return { ...prev, deadlines, hiddenDeadlines };
        });
        pushToast(`Restored “${title}”.`);
      }
      const body = new URLSearchParams({ csrf: cur.meta.csrf ?? "", source, itemId, mark });
      fetch("/panel/deadlines/mark", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      })
        .then((res) => {
          if (!res.ok) throw new Error("refused");
          bootstrapEtag.current = null;
          void refreshBootstrap();
        })
        .catch(() => {
          bootstrapEtag.current = null;
          void refreshBootstrap();
          pushToast("Couldn't save that. Try again.", { tone: "error" });
        });
    },
    [pushToast, refreshBootstrap, updateData],
  );
  markDeadlineRef.current = markDeadline;

  const decideRef = useRef<((id: string, decision: "accept" | "reject" | "reopen") => Promise<boolean>) | null>(null);
  const decideSuggestion = useCallback(
    async (id: string, decision: "accept" | "reject" | "reopen") => {
      const cur = dataRef.current;
      if (!cur) return false;
      const suggestion = cur.suggestions?.find((x) => x.id === id);
      updateData((prev) => (prev ? { ...prev, suggestions: (prev.suggestions ?? []).filter((x) => x.id !== id) } : prev));
      try {
        const res = await fetch("/panel/memory/suggestion", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf: cur.meta.csrf ?? "", id, decision }).toString(),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "Couldn't save that. Try again.");
        }
        bootstrapEtag.current = null;
        if (decision === "accept") {
          pushToast(suggestion?.kind.startsWith("deadline.") ? "Saved. Deadlines like these follow it from now on." : "Saved to memory.");
        } else if (decision === "reject") {
          pushToast("Got it. This will not be suggested again.", { actionLabel: "Undo", onAction: () => void decideRef.current?.(id, "reopen") });
        }
        void refreshBootstrap();
        return true;
      } catch (error) {
        bootstrapEtag.current = null;
        void refreshBootstrap();
        pushToast(error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Couldn't save that. Check your connection and try again.", {
          tone: "error",
        });
        return false;
      }
    },
    [pushToast, refreshBootstrap, updateData],
  );
  decideRef.current = decideSuggestion;

  const markBriefRead = useCallback(
    (id: string, opts?: { silent?: boolean }) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const nowIso = new Date().toISOString();
      updateData((prev) => {
        if (!prev) return prev;
        const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: nowIso } : b));
        return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
      });
      if (!opts?.silent) {
        pushToast("Marked read.", {
          actionLabel: "Undo",
          onAction: () => markBriefUnread(id),
        });
      }
      const body = new URLSearchParams({ csrf, id });
      fetch("/panel/briefs/read", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      })
        .then((res) => {
          if (!res.ok) throw new Error("failed");
          bootstrapEtag.current = null;
        })
        .catch(() => {
          updateData((prev) => {
            if (!prev) return prev;
            const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: null } : b));
            return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
          });
          pushToast("Couldn't mark brief read.", { tone: "error" });
        });
    },
    [markBriefUnread, pushToast, updateData],
  );

  const markAllBriefsRead = useCallback(() => {
    const csrf = dataRef.current?.meta.csrf ?? "";
    const prevBriefs = dataRef.current?.briefs ?? [];
    const unreadCount = prevBriefs.filter((b) => !b.readAt).length;
    if (!unreadCount) return;
    const nowIso = new Date().toISOString();
    updateData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        briefs: prev.briefs.map((b) => (b.readAt ? b : { ...b, readAt: nowIso })),
        meta: { ...prev.meta, unreadBriefCount: 0 },
      };
    });
    pushToast(`Marked ${unreadCount} read.`);
    const body = new URLSearchParams({ csrf, all: "1" });
    fetch("/panel/briefs/read", {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
      body: body.toString(),
    })
      .then((res) => {
        if (!res.ok) throw new Error("failed");
        bootstrapEtag.current = null;
      })
      .catch(() => {
        updateData((prev) => (prev ? { ...prev, briefs: prevBriefs, meta: { ...prev.meta, unreadBriefCount: unreadCount } } : prev));
        pushToast("Couldn't mark briefs read.", { tone: "error" });
      });
  }, [pushToast, updateData]);

  const saveBoardLayout = useCallback(
    async (slots: BoardSlot[]) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevSlots = dataRef.current?.overview.boardLayout ?? [];
      updateData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: slots } } : prev));
      pushToast("Layout saved.");
      try {
        const body = new URLSearchParams({ csrf, layout: JSON.stringify(slots) });
        const res = await fetch("/panel/board", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean };
        if (!res.ok || !json.ok) throw new Error("board_failed");
        bootstrapEtag.current = null;
      } catch {
        updateData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: prevSlots } } : prev));
        pushToast("Couldn't save layout.", { tone: "error" });
      }
    },
    [pushToast, updateData],
  );

  const resetBoardLayout = useCallback(async () => {
    const csrf = dataRef.current?.meta.csrf ?? "";
    try {
      const body = new URLSearchParams({ csrf, reset: "1" });
      const res = await fetch("/panel/board", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      });
      const json = (await res.json()) as { ok?: boolean; layout?: BoardSlot[] };
      if (!res.ok || !json.ok || !json.layout) throw new Error("reset_failed");
      bootstrapEtag.current = null;
      updateData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: json.layout! } } : prev));
      pushToast("Layout reset to default.");
    } catch {
      pushToast("Couldn't reset layout.", { tone: "error" });
    }
  }, [pushToast, updateData]);

  const saveWidgets = useCallback(
    async (fields: Record<string, string>): Promise<WidgetState | null> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      try {
        const res = await fetch("/panel/widgets", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf, ...fields }).toString(),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; widgets?: WidgetState } | null;
        if (!res.ok || !json?.ok || !json.widgets) return null;
        bootstrapEtag.current = null;
        const saved = json.widgets;
        updateData((prev) => (prev ? { ...prev, overview: { ...prev.overview, widgets: saved } } : prev));
        return saved;
      } catch {
        return null;
      }
    },
    [updateData],
  );

  const saveTimetable = useCallback(
    async (fields: Record<string, string>): Promise<{ ok: true } | { ok: false; error: string }> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      try {
        const res = await fetch("/panel/timetable", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf, ...fields }).toString(),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; timetable?: Timetable | null } | null;
        if (!json?.ok) return { ok: false, error: json?.error ?? "Couldn't import the timetable. Try again." };
        bootstrapEtag.current = null;
        const timetable = json.timetable ?? null;
        updateData((prev) => (prev ? { ...prev, overview: { ...prev.overview, timetable } } : prev));
        void saveWidgets({});
        return { ok: true };
      } catch {
        return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
      }
    },
    [saveWidgets, updateData],
  );

  const saveNote = useCallback(
    async (fields: Record<string, string>): Promise<{ ok: true; note: Note | null } | { ok: false; error: string }> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      try {
        const res = await fetch("/panel/notes", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf, ...fields }).toString(),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; note?: Omit<Note, "authorId" | "repliedById"> } | null;
        if (!json?.ok) return { ok: false, error: json?.error ?? "Couldn't save the note. Try again." };
        bootstrapEtag.current = null;
        const raw = json.note ?? null;
        updateData((prev) => {
          if (!prev) return prev;
          const book = prev.overview.notebook ?? { notes: [], openForAgent: 0 };
          let notes = book.notes;
          if (fields.action === "delete") notes = notes.filter((n) => n.id !== fields.id);
          else if (raw) {
            const old = notes.find((n) => n.id === raw.id);
            const note: Note = { ...raw, authorId: old?.authorId ?? "unicorn", repliedById: raw.repliedBy ? (old?.repliedById ?? null) : null };
            notes = old ? notes.map((n) => (n.id === raw.id ? note : n)) : [note, ...notes];
          }
          notes = [...notes].sort(
            (a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
          );
          const privateNote = fields.action === "share-private" || fields.action === "delete-private" ? null : book.privateNote;
          return {
            ...prev,
            overview: { ...prev.overview, notebook: { ...book, notes, privateNote, openForAgent: notes.filter((n) => !n.archivedAt && n.forAgent && !n.reply).length } },
          };
        });
        return { ok: true, note: raw ? ({ ...raw, authorId: "unicorn", repliedById: null } as Note) : null };
      } catch {
        return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
      }
    },
    [updateData],
  );

  const mutateMemory = useCallback(
    async (target: "user" | "notes" | "corrections", fields: Record<string, string>): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const body = new URLSearchParams({ csrf, ...fields });
      try {
        const res = await fetch(`/panel/memory/${target}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string; memory?: MemoryState };
        if (!res.ok || !json.ok) {
          pushToast(json.error ?? "Memory could not be saved.", { tone: "error" });
          return false;
        }
        bootstrapEtag.current = null;
        if (json.memory) {
          updateData((prev) => (prev ? { ...prev, memory: json.memory! } : prev));
        }
        pushToast(json.message ?? "Saved.");
        return true;
      } catch {
        pushToast("Memory could not be saved.", { tone: "error" });
        return false;
      }
    },
    [pushToast, updateData],
  );

  const saveAskClient = useCallback(
    async (client: AskClient | null): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const before = dataRef.current?.meta.askClient ?? null;
      updateData((prev) => (prev ? { ...prev, meta: { ...prev.meta, askClient: client } } : prev));
      try {
        const res = await fetch("/settings/ask-client", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf, askClient: client ?? "" }).toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
        if (!res.ok || !json.ok) throw new Error(json.error ?? "Couldn't save that.");
        bootstrapEtag.current = null;
        pushToast(json.message ?? "Saved.");
        return true;
      } catch (err) {
        updateData((prev) => (prev ? { ...prev, meta: { ...prev.meta, askClient: before } } : prev));
        pushToast(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't save that.", { tone: "error" });
        return false;
      }
    },
    [pushToast, updateData],
  );

  const undoMemoryChange = useCallback(
    async (changeId: number): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const body = new URLSearchParams({ csrf, id: String(changeId) });
      try {
        const res = await fetch("/panel/memory/undo", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string; memory?: MemoryState };
        if (!res.ok || !json.ok) {
          pushToast(json.error ?? "Couldn't undo change.", { tone: "error" });
          return false;
        }
        bootstrapEtag.current = null;
        if (json.memory) {
          updateData((prev) => (prev ? { ...prev, memory: json.memory! } : prev));
        }
        pushToast(json.message ?? "Undone.");
        return true;
      } catch {
        pushToast("Couldn't undo change.", { tone: "error" });
        return false;
      }
    },
    [pushToast, updateData],
  );

  const saveNotificationPrefs = useCallback(
    async (prefs: NotificationPrefs): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevPrefs = dataRef.current?.notifications.prefs;
      updateData((prev) => (prev ? { ...prev, notifications: { ...prev.notifications, prefs } } : prev));
      const body = new URLSearchParams({ csrf });
      if (prefs.newDeadline) body.set("newDeadline", "1");
      if (prefs.deadlineChanged) body.set("deadlineChanged", "1");
      if (prefs.grade) body.set("grade", "1");
      if (prefs.notice) body.set("notice", "1");
      if (prefs.syncProblem) body.set("syncProblem", "1");
      if (prefs.agentNote) body.set("agentNote", "1");
      if (prefs.staffChange) body.set("staffChange", "1");
      for (const h of prefs.remindHours) body.append("remindHours", String(h));
      if (prefs.quietStart !== null && prefs.quietEnd !== null) {
        body.set("quiet", "1");
        body.set("quietStart", String(prefs.quietStart));
        body.set("quietEnd", String(prefs.quietEnd));
      }
      try {
        const res = await fetch("/panel/notifications/prefs", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
        if (!res.ok || !json.ok) throw new Error(json.error ?? "Failed");
        bootstrapEtag.current = null;
        pushToast(json.message ?? "Preferences saved.");
        return true;
      } catch (err) {
        if (prevPrefs) updateData((prev) => (prev ? { ...prev, notifications: { ...prev.notifications, prefs: prevPrefs } } : prev));
        pushToast(err instanceof Error ? err.message : "Could not save preferences.", { tone: "error" });
        return false;
      }
    },
    [pushToast, updateData],
  );

  const postNotificationChannel = useCallback(
    async (fields: Record<string, string>): Promise<{ ok: boolean; error?: string }> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const body = new URLSearchParams({ csrf, ...fields });
      try {
        const res = await fetch("/panel/notifications/channel", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
        if (!res.ok || !json.ok) {
          pushToast(json.error ?? "Could not update channel.", { tone: "error" });
          return { ok: false, error: json.error };
        }
        bootstrapEtag.current = null;
        pushToast(json.message ?? "Saved.");
        if (fields.action !== "test") void refreshBootstrap();
        return { ok: true };
      } catch {
        pushToast("Could not update channel.", { tone: "error" });
        return { ok: false, error: "Network error." };
      }
    },
    [pushToast, refreshBootstrap],
  );

  const syncNow = useCallback(async () => {
    if (syncingRef.current) return;
    const csrf = dataRef.current?.meta.csrf ?? "";
    syncingRef.current = true;
    setSyncing(true);
    try {
      const body = new URLSearchParams({ csrf });
      const res = await fetch("/settings/sync-now", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Sync failed.");
      invalidateQuery();
      await refreshBootstrap(true);
      pushToast("Synced.", { tone: "success" });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Sync failed.", { tone: "error" });
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [pushToast, refreshBootstrap]);

  // Permanently stable actions object — consumers that only dispatch actions NEVER re-render!
  const actions = useMemo<PanelActionsValue>(
    () => ({
      setTheme,
      setCmdOpen,
      setShortcutsOpen,
      pushToast,
      dismissToast,
      refreshBootstrap,
      markDeadline,
      decideSuggestion,
      setPlanTaskStatus,
      markBriefRead,
      markBriefUnread,
      markAllBriefsRead,
      saveBoardLayout,
      resetBoardLayout,
      saveWidgets,
      saveTimetable,
      saveNote,
      mutateMemory,
      saveAskClient,
      undoMemoryChange,
      saveNotificationPrefs,
      postNotificationChannel,
      syncNow,
    }),
    [
      setTheme,
      pushToast,
      dismissToast,
      refreshBootstrap,
      markDeadline,
      decideSuggestion,
      setPlanTaskStatus,
      markBriefRead,
      markBriefUnread,
      markAllBriefsRead,
      saveBoardLayout,
      resetBoardLayout,
      saveWidgets,
      saveTimetable,
      saveNote,
      mutateMemory,
      saveAskClient,
      undoMemoryChange,
      saveNotificationPrefs,
      postNotificationChannel,
      syncNow,
    ],
  );

  const overlay = useMemo<PanelOverlayState>(() => ({ cmdOpen, shortcutsOpen }), [cmdOpen, shortcutsOpen]);

  return (
    <PanelActionsContext.Provider value={actions}>
      <PanelDataStoreContext.Provider value={dataStore}>
        <PanelDataContext.Provider value={dataState}>
          <PanelThemeContext.Provider value={theme}>
            <PanelSyncContext.Provider value={syncing}>
              <PanelOverlayContext.Provider value={overlay}>
                <PanelToastContext.Provider value={toasts}>{children}</PanelToastContext.Provider>
              </PanelOverlayContext.Provider>
            </PanelSyncContext.Provider>
          </PanelThemeContext.Provider>
        </PanelDataContext.Provider>
      </PanelDataStoreContext.Provider>
    </PanelActionsContext.Provider>
  );
}

/** Stable action callbacks only — never causes consumer re-renders when state changes. */
export function usePanelActions(): PanelActionsValue {
  const ctx = useContext(PanelActionsContext);
  if (!ctx) throw new Error("usePanelActions must be used inside PanelProvider");
  return ctx;
}

/** Subscribes only to data/loading/error (unaffected by toasts, overlays, theme, or sync state). */
export function usePanelData(): PanelDataState {
  const ctx = useContext(PanelDataContext);
  if (!ctx) throw new Error("usePanelData must be used inside PanelProvider");
  return ctx;
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

/**
 * Subscribes to a derived slice of PanelDataState — caches the last snapshot/result with shallow
 * equality so selectors returning fresh objects/arrays cannot trigger useSyncExternalStore loops.
 */
export function usePanelSelector<T>(selector: (state: PanelDataState) => T): T {
  const store = useContext(PanelDataStoreContext);
  if (!store) throw new Error("usePanelSelector must be used inside PanelProvider");
  const cacheRef = useRef<{ value: T } | null>(null);
  const getSnapshot = () => {
    const next = selector(store.get());
    const cached = cacheRef.current;
    if (cached && shallowEqual(cached.value, next)) return cached.value;
    cacheRef.current = { value: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

export function usePanelToasts(): { toasts: ToastItem[]; dismissToast: (id: number) => void } {
  const toasts = useContext(PanelToastContext);
  const { dismissToast } = usePanelActions();
  if (!toasts) throw new Error("usePanelToasts must be used inside PanelProvider");
  return { toasts, dismissToast };
}

export function usePanelOverlays(): PanelOverlayState & Pick<PanelActionsValue, "setCmdOpen" | "setShortcutsOpen"> {
  const overlay = useContext(PanelOverlayContext);
  const { setCmdOpen, setShortcutsOpen } = usePanelActions();
  if (!overlay) throw new Error("usePanelOverlays must be used inside PanelProvider");
  return { ...overlay, setCmdOpen, setShortcutsOpen };
}

export function usePanelTheme(): { theme: ThemeMode; setTheme: (next: ThemeMode) => void } {
  const theme = useContext(PanelThemeContext);
  const { setTheme } = usePanelActions();
  if (theme === null) throw new Error("usePanelTheme must be used inside PanelProvider");
  return { theme, setTheme };
}

export function usePanelSync(): { syncing: boolean; syncNow: () => Promise<void> } {
  const syncing = useContext(PanelSyncContext);
  const { syncNow } = usePanelActions();
  if (syncing === null) throw new Error("usePanelSync must be used inside PanelProvider");
  return { syncing, syncNow };
}

/**
 * Ergonomic hook returning data + actions + theme + syncing — intentionally does NOT subscribe to
 * toasts or overlays so pages calling usePanel() never re-render when toasts appear/dismiss or
 * when Cmd+K / Shortcuts open!
 */
export function usePanel() {
  const dataState = usePanelData();
  const actions = usePanelActions();
  const theme = useContext(PanelThemeContext);
  const syncing = useContext(PanelSyncContext);
  if (theme === null || syncing === null) throw new Error("usePanel must be used inside PanelProvider");
  return {
    ...dataState,
    ...actions,
    theme,
    syncing,
  };
}
