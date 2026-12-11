"use client";

import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AskClient, BoardSlot, MemoryState, Note, NotificationPrefs, PanelBootstrap, PlanTaskStatus, SerializedItem, SerializedPlan, Timetable, WidgetState } from "@/types";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type ThemeMode = "system" | "light" | "dark";

export interface ToastItem {
  id: number;
  message: string;
  tone?: "default" | "success" | "error";
  actionLabel?: string;
  onAction?: () => void;
}

interface PendingPlanTick {
  kind: "weekly" | "assignment";
  subject: string;
  line: number;
  text: string;
  checked: boolean;
  prevChecked: boolean;
}

interface PanelContextValue {
  data: PanelBootstrap | null;
  loading: boolean;
  syncing: boolean;
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  cmdOpen: boolean;
  setCmdOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  toasts: ToastItem[];
  pushToast: (message: string, opts?: Omit<ToastItem, "id" | "message">) => void;
  dismissToast: (id: number) => void;
  refreshBootstrap: () => Promise<void>;
  togglePlanTask: (planKey: string, line: number, text: string) => void;
  markDeadline: (source: string, itemId: string, mark: "done" | "ignored" | "clear") => void;
  decideSuggestion: (id: string, decision: "accept" | "reject" | "reopen") => Promise<boolean>;
  setPlanTaskStatus: (planKey: string, line: number, text: string, status: PlanTaskStatus) => void;
  markBriefRead: (id: string, opts?: { silent?: boolean }) => void;
  markBriefUnread: (id: string) => void;
  markAllBriefsRead: () => void;
  saveBoardLayout: (slots: BoardSlot[]) => Promise<void>;
  resetBoardLayout: () => Promise<void>;
  /** Saves the Overview's small widgets (notes, term dates). Resolves to the saved state, or null. */
  saveWidgets: (fields: Record<string, string>) => Promise<WidgetState | null>;
  /** Imports, refreshes or removes the class timetable; an error is the message to show. */
  saveTimetable: (fields: Record<string, string>) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Creates, changes or deletes a note (`action` create, update, ask-again, delete). */
  saveNote: (fields: Record<string, string>) => Promise<{ ok: true; note: Note | null } | { ok: false; error: string }>;
  mutateMemory: (target: "user" | "notes" | "corrections", formFields: Record<string, string>) => Promise<boolean>;
  undoMemoryChange: (changeId: number) => Promise<boolean>;
  saveNotificationPrefs: (prefs: NotificationPrefs) => Promise<boolean>;
  postNotificationChannel: (fields: Record<string, string>) => Promise<{ ok: boolean; error?: string }>;
  syncNow: () => Promise<void>;
  /** Saves the chat app prompts open in; null asks each time. */
  saveAskClient: (client: AskClient | null) => Promise<boolean>;
}

const PanelContext = createContext<PanelContextValue | null>(null);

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

function applyPlanTaskFlip(plan: SerializedPlan, line: number, nextChecked: boolean): SerializedPlan {
  let done = 0;
  let total = 0;
  const blocks = plan.blocks.map((block) => {
    if (block.type !== "tasks") return block;
    return {
      ...block,
      items: block.items.map((item) => {
        const checked = item.line === line ? nextChecked : item.checked;
        total += 1;
        if (checked) done += 1;
        return item.line === line ? { ...item, checked } : item;
      }),
    };
  });
  return { ...plan, blocks, done, total };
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

export function PanelProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<PanelBootstrap | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState(false);
  const [theme, setThemeState] = useState<ThemeMode>("system");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toastSeq = useRef(0);
  const dataRef = useRef<PanelBootstrap | null>(data);
  dataRef.current = data;

  // Per-plan coalesced batch toggle queues (0ms UI flip, max 2 RTTs even for 10 rapid clicks!)
  const pendingBatches = useRef(new Map<string, Map<number, PendingPlanTick>>());
  const inFlightPlans = useRef(new Set<string>());
  const planRevs = useRef(new Map<string, string>());

  useEffect(() => {
    if (!data) return;
    for (const p of data.plans.items) {
      if (!planRevs.current.has(p.key)) planRevs.current.set(p.key, p.updatedAt);
    }
  }, [data]);

  // Restore saved theme preference & guard system dark-mode flips
  useEffect(() => {
    try {
      const saved = localStorage.getItem("unicorn:theme") as ThemeMode | null;
      if (saved === "light" || saved === "dark" || saved === "system") {
        setThemeState(saved);
        if (saved === "system") document.documentElement.removeAttribute("data-theme");
        else document.documentElement.setAttribute("data-theme", saved);
      }
    } catch {}
    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onChange = () => suppressTransitionsBriefly();
    mql?.addEventListener?.("change", onChange);
    return () => mql?.removeEventListener?.("change", onChange);
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    suppressTransitionsBriefly();
    setThemeState(next);
    try {
      localStorage.setItem("unicorn:theme", next);
    } catch {}
    if (next === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, opts?: Omit<ToastItem, "id" | "message">) => {
      const id = ++toastSeq.current;
      const item: ToastItem = { id, message, ...opts };
      setToasts((prev) => [...prev.filter((t) => t.tone === "error" || opts?.tone === "error").slice(-2), item]);
      const ms = opts?.tone === "error" ? 5000 : 3600;
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ms);
    },
    [],
  );

  const refreshBootstrap = useCallback(async () => {
    try {
      const res = await fetch("/panel/api/bootstrap", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) return;
      const next = (await res.json()) as PanelBootstrap;
      setData(next);
      for (const p of next.plans.items) planRevs.current.set(p.key, p.updatedAt);
    } finally {
      setLoading(false);
    }
  }, []);

  // Hydrate synchronously from Worker-injected __unicorn_boot before first paint (0 hydration mismatch, 0 waterfall)
  useIsoLayoutEffect(() => {
    const boot = readInitialBoot();
    if (boot) {
      setData(boot);
      setLoading(false);
      for (const p of boot.plans.items) planRevs.current.set(p.key, p.updatedAt);
      return;
    }
    void refreshBootstrap();
  }, [refreshBootstrap]);

  const flushPlanBatch = useCallback(
    async (planKey: string) => {
      if (inFlightPlans.current.has(planKey)) return;
      const batch = pendingBatches.current.get(planKey);
      if (!batch || batch.size === 0) return;
      const items = [...batch.values()];
      batch.clear();
      inFlightPlans.current.add(planKey);

      const first = items[0];
      const csrf = dataRef.current?.meta.csrf ?? "";
      const rev = planRevs.current.get(planKey) ?? "";
      const body = new URLSearchParams();
      body.set("csrf", csrf);
      body.set("kind", first.kind);
      body.set("subject", first.subject);
      if (rev) body.set("expectedUpdatedAt", rev);
      if (items.length === 1) {
        body.set("line", String(first.line));
        body.set("text", first.text);
        body.set("checked", first.checked ? "1" : "0");
      } else {
        body.set("batch", JSON.stringify(items.map((it) => ({ line: it.line, text: it.text, checked: it.checked }))));
      }

      try {
        const res = await fetch("/panel/plans/toggle", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-unicorn-ajax": "1",
            accept: "application/json",
          },
          body: body.toString(),
        });
        const json = (await res.json()) as { ok?: boolean; updatedAt?: string };
        if (json.updatedAt) planRevs.current.set(planKey, json.updatedAt);
        if (!res.ok || !json.ok) throw new Error("plan_toggle_failed");
        if (json.updatedAt) {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  plans: {
                    ...prev.plans,
                    items: prev.plans.items.map((p) => (p.key === planKey ? { ...p, updatedAt: json.updatedAt! } : p)),
                  },
                }
              : prev,
          );
        }
      } catch {
        // Rollback just the failed batch items
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            plans: {
              ...prev.plans,
              items: prev.plans.items.map((p) => {
                if (p.key !== planKey) return p;
                let rolled = p;
                for (const it of items) rolled = applyPlanTaskFlip(rolled, it.line, it.prevChecked);
                return rolled;
              }),
            },
          };
        });
        pushToast("Couldn't save plan change. Try again.", { tone: "error" });
      } finally {
        inFlightPlans.current.delete(planKey);
        const queued = pendingBatches.current.get(planKey);
        if (queued && queued.size > 0) {
          void flushPlanBatch(planKey);
        }
      }
    },
    [pushToast],
  );

  const togglePlanTask = useCallback(
    (planKey: string, line: number, text: string) => {
      const cur = dataRef.current;
      if (!cur) return;
      const plan = cur.plans.items.find((p) => p.key === planKey);
      if (!plan) return;
      let prevChecked = false;
      for (const b of plan.blocks) {
        if (b.type === "tasks") {
          const hit = b.items.find((it) => it.line === line);
          if (hit) prevChecked = hit.checked;
        }
      }
      const nextChecked = !prevChecked;

      // 0ms optimistic update across BOTH Plans & Overview simultaneously!
      let becameAllDone = false;
      let totalCount = 0;
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          plans: {
            ...prev.plans,
            items: prev.plans.items.map((p) => {
              if (p.key !== planKey) return p;
              const updated = applyPlanTaskFlip(p, line, nextChecked);
              if (nextChecked && updated.total > 0 && updated.done === updated.total && p.done < p.total) {
                becameAllDone = true;
                totalCount = updated.total;
              }
              return updated;
            }),
          },
        };
      });
      if (becameAllDone) {
        pushToast(`All ${totalCount} tasks done`, { tone: "success" });
      }

      let batch = pendingBatches.current.get(planKey);
      if (!batch) {
        batch = new Map();
        pendingBatches.current.set(planKey, batch);
      }
      const existing = batch.get(line);
      batch.set(line, {
        kind: plan.kind,
        subject: plan.subject,
        line,
        text,
        checked: nextChecked,
        prevChecked: existing ? existing.prevChecked : prevChecked,
      });
      void flushPlanBatch(planKey);
    },
    [flushPlanBatch, pushToast],
  );

  // Moves one task between Planned, In progress and Completed. Optimistic: the card lands at once,
  // and goes back with a toast if the server refuses (an agent rewrote the line meanwhile).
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
      const apply = (target: PlanTaskStatus) =>
        setData((prev) => {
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
                return { ...p, blocks, done, total };
              }),
            },
          };
        });
      apply(status);
      const body = new URLSearchParams({ csrf: cur.meta.csrf ?? "", kind: plan.kind, subject: plan.subject, line: String(line), text, status });
      fetch("/panel/plans/status", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      })
        .then(async (res) => {
          const json = (await res.json().catch(() => null)) as { ok?: boolean; updatedAt?: string } | null;
          if (!res.ok || !json?.ok) throw new Error("refused");
          if (json.updatedAt) planRevs.current.set(planKey, json.updatedAt);
        })
        .catch(() => {
          apply(prevStatus);
          pushToast("The plan changed since you opened it. Reload to see the latest.", { tone: "error" });
        });
    },
    [pushToast],
  );

  const markBriefUnread = useCallback(
    (id: string) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevReadAt = dataRef.current?.briefs.find((b) => b.id === id)?.readAt ?? null;
      setData((prev) => {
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
      }).catch(() => {
        setData((prev) => {
          if (!prev) return prev;
          const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: prevReadAt } : b));
          return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
        });
        pushToast("Couldn't update brief.", { tone: "error" });
      });
    },
    [pushToast],
  );

  const markDeadline = useCallback(
    (source: string, itemId: string, mark: "done" | "ignored" | "clear") => {
      const cur = dataRef.current;
      if (!cur) return;
      const same = (i: SerializedItem) => i.source === source && i.itemId === itemId;
      const title = cur.deadlines.find(same)?.title ?? cur.hiddenDeadlines?.find(same)?.title ?? "Deadline";
      if (mark !== "clear") {
        setData((prev) => {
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
          onAction: () => markDeadline(source, itemId, "clear"),
        });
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
          // The server is the one place that knows every list a deadline appears in.
          void refreshBootstrap();
        })
        .catch(() => {
          void refreshBootstrap();
          pushToast("Couldn't save that. Try again.", { tone: "error" });
        });
    },
    [pushToast, refreshBootstrap],
  );

  const decideRef = useRef<((id: string, decision: "accept" | "reject" | "reopen") => Promise<boolean>) | null>(null);
  const decideSuggestion = useCallback(
    async (id: string, decision: "accept" | "reject" | "reopen") => {
      const cur = dataRef.current;
      if (!cur) return false;
      const suggestion = cur.suggestions?.find((x) => x.id === id);
      // Answered suggestions leave at once; the server confirms and the refresh brings the rest.
      setData((prev) => (prev ? { ...prev, suggestions: (prev.suggestions ?? []).filter((x) => x.id !== id) } : prev));
      try {
        const res = await fetch("/panel/memory/suggestion", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf: cur.meta.csrf ?? "", id, decision }).toString(),
        });
        if (!res.ok) {
          // The server says why in words (a full profile, already answered); show that, not a shrug.
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "Couldn't save that. Try again.");
        }
        if (decision === "accept") {
          pushToast(suggestion?.kind.startsWith("deadline.") ? "Saved. Deadlines like these follow it from now on." : "Saved to memory.");
        } else if (decision === "reject") {
          // A refusal is remembered for good, so a slip must be one click to take back.
          pushToast("Got it. This will not be suggested again.", { actionLabel: "Undo", onAction: () => void decideRef.current?.(id, "reopen") });
        }
        void refreshBootstrap();
        return true;
      } catch (error) {
        void refreshBootstrap();
        pushToast(error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Couldn't save that. Check your connection and try again.", { tone: "error" });
        return false;
      }
    },
    [pushToast, refreshBootstrap],
  );

  decideRef.current = decideSuggestion;

  const markBriefRead = useCallback(
    (id: string, opts?: { silent?: boolean }) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const nowIso = new Date().toISOString();
      setData((prev) => {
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
      }).catch(() => {
        setData((prev) => {
          if (!prev) return prev;
          const briefs = prev.briefs.map((b) => (b.id === id ? { ...b, readAt: null } : b));
          return { ...prev, briefs, meta: { ...prev.meta, unreadBriefCount: briefs.filter((b) => !b.readAt).length } };
        });
        pushToast("Couldn't mark brief read.", { tone: "error" });
      });
    },
    [markBriefUnread, pushToast],
  );

  const markAllBriefsRead = useCallback(() => {
    const csrf = dataRef.current?.meta.csrf ?? "";
    const prevBriefs = dataRef.current?.briefs ?? [];
    const unreadCount = prevBriefs.filter((b) => !b.readAt).length;
    if (!unreadCount) return;
    const nowIso = new Date().toISOString();
    setData((prev) => {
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
    }).catch(() => {
      setData((prev) => (prev ? { ...prev, briefs: prevBriefs, meta: { ...prev.meta, unreadBriefCount: unreadCount } } : prev));
      pushToast("Couldn't mark briefs read.", { tone: "error" });
    });
  }, [pushToast]);

  const saveBoardLayout = useCallback(
    async (slots: BoardSlot[]) => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevSlots = dataRef.current?.overview.boardLayout ?? [];
      setData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: slots } } : prev));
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
      } catch {
        setData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: prevSlots } } : prev));
        pushToast("Couldn't save layout.", { tone: "error" });
      }
    },
    [pushToast],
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
      setData((prev) => (prev ? { ...prev, overview: { ...prev.overview, boardLayout: json.layout! } } : prev));
      pushToast("Layout reset to default.");
    } catch {
      pushToast("Couldn't reset layout.", { tone: "error" });
    }
  }, [pushToast]);

  const saveWidgets = useCallback(async (fields: Record<string, string>): Promise<WidgetState | null> => {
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
      const saved = json.widgets;
      setData((prev) => (prev ? { ...prev, overview: { ...prev.overview, widgets: saved } } : prev));
      return saved;
    } catch {
      return null;
    }
  }, []);

  const saveTimetable = useCallback(async (fields: Record<string, string>): Promise<{ ok: true } | { ok: false; error: string }> => {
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
      const timetable = json.timetable ?? null;
      setData((prev) => (prev ? { ...prev, overview: { ...prev.overview, timetable } } : prev));
      // The term may now come from the timetable: ask for it again.
      void saveWidgets({});
      return { ok: true };
    } catch {
      return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
    }
  }, [saveWidgets]);

  const saveNote = useCallback(async (fields: Record<string, string>): Promise<{ ok: true; note: Note | null } | { ok: false; error: string }> => {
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
      const raw = json.note ?? null;
      setData((prev) => {
        if (!prev) return prev;
        const book = prev.overview.notebook ?? { notes: [], openForAgent: 0 };
        let notes = book.notes;
        if (fields.action === "delete") notes = notes.filter((n) => n.id !== fields.id);
        else if (raw) {
          const old = notes.find((n) => n.id === raw.id);
          const note: Note = { ...raw, authorId: old?.authorId ?? "unicorn", repliedById: raw.repliedBy ? (old?.repliedById ?? null) : null };
          notes = old ? notes.map((n) => (n.id === raw.id ? note : n)) : [note, ...notes];
        }
        notes = [...notes].sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
        // Keep what the save doesn't change (the wake targets); the private note goes once moved or deleted.
        const privateNote = fields.action === "share-private" || fields.action === "delete-private" ? null : book.privateNote;
        return { ...prev, overview: { ...prev.overview, notebook: { ...book, notes, privateNote, openForAgent: notes.filter((n) => !n.archivedAt && n.forAgent && !n.reply).length } } };
      });
      return { ok: true, note: raw ? ({ ...raw, authorId: "unicorn", repliedById: null } as Note) : null };
    } catch {
      return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
    }
  }, []);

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
        if (json.memory) {
          setData((prev) => (prev ? { ...prev, memory: json.memory! } : prev));
        }
        pushToast(json.message ?? "Saved.");
        return true;
      } catch {
        pushToast("Memory could not be saved.", { tone: "error" });
        return false;
      }
    },
    [pushToast],
  );

  const saveAskClient = useCallback(
    async (client: AskClient | null): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const before = dataRef.current?.meta.askClient ?? null;
      setData((prev) => (prev ? { ...prev, meta: { ...prev.meta, askClient: client } } : prev));
      try {
        const res = await fetch("/settings/ask-client", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
          body: new URLSearchParams({ csrf, askClient: client ?? "" }).toString(),
        });
        const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
        if (!res.ok || !json.ok) throw new Error(json.error ?? "Couldn't save that.");
        pushToast(json.message ?? "Saved.");
        return true;
      } catch (err) {
        setData((prev) => (prev ? { ...prev, meta: { ...prev.meta, askClient: before } } : prev));
        pushToast(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't save that.", { tone: "error" });
        return false;
      }
    },
    [pushToast],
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
        if (json.memory) {
          setData((prev) => (prev ? { ...prev, memory: json.memory! } : prev));
        }
        pushToast(json.message ?? "Undone.");
        return true;
      } catch {
        pushToast("Couldn't undo change.", { tone: "error" });
        return false;
      }
    },
    [pushToast],
  );

  const saveNotificationPrefs = useCallback(
    async (prefs: NotificationPrefs): Promise<boolean> => {
      const csrf = dataRef.current?.meta.csrf ?? "";
      const prevPrefs = dataRef.current?.notifications.prefs;
      setData((prev) => (prev ? { ...prev, notifications: { ...prev.notifications, prefs } } : prev));
      const body = new URLSearchParams({ csrf });
      if (prefs.newDeadline) body.set("newDeadline", "1");
      if (prefs.deadlineChanged) body.set("deadlineChanged", "1");
      if (prefs.grade) body.set("grade", "1");
      if (prefs.notice) body.set("notice", "1");
      if (prefs.syncProblem) body.set("syncProblem", "1");
      if (prefs.agentNote) body.set("agentNote", "1");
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
        pushToast(json.message ?? "Preferences saved.");
        return true;
      } catch (err) {
        if (prevPrefs) setData((prev) => (prev ? { ...prev, notifications: { ...prev.notifications, prefs: prevPrefs } } : prev));
        pushToast(err instanceof Error ? err.message : "Could not save preferences.", { tone: "error" });
        return false;
      }
    },
    [pushToast],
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
    if (syncing) return;
    const csrf = dataRef.current?.meta.csrf ?? "";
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
      await refreshBootstrap();
      pushToast("Synced.", { tone: "success" });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Sync failed.", { tone: "error" });
    } finally {
      setSyncing(false);
    }
  }, [pushToast, refreshBootstrap, syncing]);

  const value = useMemo<PanelContextValue>(
    () => ({
      data,
      loading,
      syncing,
      theme,
      setTheme,
      cmdOpen,
      setCmdOpen,
      shortcutsOpen,
      setShortcutsOpen,
      toasts,
      pushToast,
      dismissToast,
      refreshBootstrap,
      togglePlanTask,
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
      data,
      loading,
      syncing,
      theme,
      setTheme,
      cmdOpen,
      shortcutsOpen,
      toasts,
      pushToast,
      dismissToast,
      refreshBootstrap,
      togglePlanTask,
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

  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}

export function usePanel() {
  const ctx = useContext(PanelContext);
  if (!ctx) throw new Error("usePanel must be used inside PanelProvider");
  return ctx;
}
