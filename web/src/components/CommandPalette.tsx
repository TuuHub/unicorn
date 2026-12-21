"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import {
  Bell,
  Bot,
  Calendar,
  CheckCircle2,
  GraduationCap,
  Keyboard,
  LayoutGrid,
  Moon,
  NotebookPen,
  Plug,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sliders,
  Sun,
  X,
} from "lucide-react";
import { usePanelActions, usePanelData, usePanelOverlays, usePanelTheme } from "@/store/PanelProvider";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import { ui } from "@/styles/primitives";

const s = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: 110,
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "center",
    paddingTop: "max(min(14vh, 116px), env(safe-area-inset-top))",
    paddingLeft: "max(16px, env(safe-area-inset-left))",
    paddingRight: "max(16px, env(safe-area-inset-right))",
    paddingBottom: "max(24px, env(safe-area-inset-bottom))",
    backgroundColor: colors.backdrop,
    backdropFilter: "blur(6px)",
    animationName: "unicorn-fade-in",
    animationDuration: "120ms",
    animationFillMode: "both",
  },
  dialog: {
    width: "min(580px, 100%)",
    maxHeight: "min(72vh, 520px)",
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.xl,
    backgroundColor: colors.float,
    color: colors.fg,
    boxShadow: colors.shadowFloat,
    overflow: "hidden",
    outline: "none",
    animationName: "unicorn-modal-in",
    animationDuration: "150ms",
    animationTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    animationFillMode: "both",
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 14,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: text.title,
    lineHeight: leading.title,
    height: 28,
    padding: 0,
    outline: "none",
  },
  closeBtn: {
    display: "grid",
    placeItems: "center",
    width: 28,
    height: 28,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    cursor: "pointer",
  },
  list: {
    overflowY: "auto",
    padding: 6,
    flex: 1,
    minHeight: 0,
    overscrollBehavior: "contain",
  },
  group: {
    paddingTop: 8,
    paddingBottom: 4,
    paddingLeft: 10,
    paddingRight: 10,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    height: 36,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: text.body,
    textAlign: "left",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "80ms",
  },
  itemSelected: {
    backgroundColor: colors.control,
  },
  itemLabel: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  itemMeta: {
    fontSize: text.caption,
    color: colors.muted,
    whiteSpace: "nowrap",
    flexShrink: 0,
    fontVariantNumeric: "tabular-nums",
  },
  keys: {
    display: "inline-flex",
    gap: 3,
    flexShrink: 0,
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 14,
    paddingRight: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    backgroundColor: colors.surface2,
    color: colors.muted,
    fontSize: text.caption,
  },
  footPair: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
  },
  kbdGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: 18,
    padding: 16,
    overflowY: "auto",
    overscrollBehavior: "contain",
  },
  kbdColTitle: {
    marginTop: 0,
    marginBottom: 8,
    fontSize: text.caption,
    fontWeight: 600,
    color: colors.muted,
  },
  kbdRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 5,
    paddingBottom: 5,
    fontSize: text.small,
  },
  chordHud: {
    position: "fixed",
    left: "50%",
    bottom: "max(22px, env(safe-area-inset-bottom))",
    transform: "translateX(-50%)",
    zIndex: 105,
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: radii.pill,
    backgroundColor: colors.float,
    color: colors.fg,
    boxShadow: colors.shadowFloat,
    fontSize: text.small,
    fontWeight: 500,
    maxWidth: "calc(100vw - 24px)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  iconMuted: {
    color: colors.muted,
    flexShrink: 0,
  },
});

interface CmdEntry {
  id: string;
  group: string;
  label: string;
  meta?: string;
  keys?: string[];
  icon: React.ReactNode;
  run: () => void;
}

const icon = (Icon: typeof Search) => <Icon size={15} strokeWidth={1.6} aria-hidden="true" />;

/** Every page, in the sidebar's order; G then `key` goes there. */
const VIEWS: Array<{ label: string; href: string; key?: string; icon: React.ReactNode }> = [
  { label: "Overview", href: "/panel/", key: "o", icon: icon(LayoutGrid) },
  { label: "Deadlines", href: "/panel/due/", key: "d", icon: icon(Calendar) },
  { label: "Your page", href: "/panel/me/", key: "p", icon: icon(NotebookPen) },
  { label: "Units", href: "/panel/units/", key: "u", icon: icon(GraduationCap) },
  { label: "Grades", href: "/panel/grades/", key: "g", icon: icon(CheckCircle2) },
  { label: "Activity", href: "/panel/agent/", key: "a", icon: icon(Bot) },
  { label: "Permissions", href: "/panel/agent/rules/", key: "r", icon: icon(ShieldCheck) },
  { label: "Connect", href: "/panel/connect/", key: "k", icon: icon(Plug) },
  { label: "Settings", href: "/panel/settings/", key: "s", icon: icon(Sliders) },
  { label: "Notifications", href: "/panel/notifications/", key: "n", icon: icon(Bell) },
  { label: "Deployment", href: "/panel/deployment/", icon: icon(Server) },
];

const chord = (key: string) => ["G", key.toUpperCase()];

const SHORTCUTS: Array<{ title: string; rows: Array<[string, string[]]> }> = [
  { title: "Go to", rows: VIEWS.flatMap((view) => (view.key ? [[view.label, chord(view.key)] as [string, string[]]] : [])) },
  {
    title: "Anywhere",
    rows: [
      ["Search", ["⌘", "K"]],
      ["Search", ["/"]],
      ["This list", ["?"]],
    ],
  },
];

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement).isContentEditable;
}

function trapTabFocus(container: HTMLElement | null, e: React.KeyboardEvent) {
  if (e.key !== "Tab" || !container) return;
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
  if (!focusables.length) {
    e.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey && (!active || active === first || active === container || !container.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (!active || active === last || active === container || !container.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

export function CommandPalette() {
  const router = useRouter();
  const { data } = usePanelData();
  const { cmdOpen, setCmdOpen, shortcutsOpen, setShortcutsOpen } = usePanelOverlays();
  const { theme, setTheme } = usePanelTheme();
  const { syncNow } = usePanelActions();

  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteItems, setRemoteItems] = useState<Array<{ title: string; course: string | null; source: string; href: string | null; external?: boolean; due?: string }>>([]);
  const [chordG, setChordG] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const cmdDialogRef = useRef<HTMLDivElement>(null);
  const shortcutsDialogRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const chordTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (chordTimer.current) clearTimeout(chordTimer.current);
    };
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+K, ?, /, and G-chord navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setCmdOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        if (cmdOpen) {
          e.preventDefault();
          setCmdOpen(false);
          return;
        }
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
      }
      if (cmdOpen || shortcutsOpen || e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(document.activeElement)) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        setCmdOpen(true);
        return;
      }
      if (chordG) {
        setChordG(false);
        if (chordTimer.current) clearTimeout(chordTimer.current);
        const dest = VIEWS.find((view) => view.key === e.key.toLowerCase())?.href;
        if (dest) {
          e.preventDefault();
          router.push(dest);
          return;
        }
      }
      if (e.key.toLowerCase() === "g") {
        setChordG(true);
        if (chordTimer.current) clearTimeout(chordTimer.current);
        chordTimer.current = setTimeout(() => setChordG(false), 850);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chordG, cmdOpen, router, setCmdOpen, setShortcutsOpen, shortcutsOpen]);

  // Capture & restore focus cleanly across modal open/close transitions.
  useEffect(() => {
    if (cmdOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery("");
      setActiveIdx(0);
      setRemoteItems([]);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    if (shortcutsOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => shortcutsDialogRef.current?.focus());
      return;
    }
    if (prevFocusRef.current && prevFocusRef.current.isConnected) {
      prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [cmdOpen, shortcutsOpen]);

  // Live remote search with AbortController when query >= 2 chars
  useEffect(() => {
    if (!cmdOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteItems([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/panel/api/search?q=${encodeURIComponent(trimmed)}`, {
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { items?: typeof remoteItems } | null) => {
          if (json) setRemoteItems(json.items ?? []);
        })
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [cmdOpen, query]);

  const go = useCallback(
    (href: string) => {
      setCmdOpen(false);
      router.push(href);
    },
    [router, setCmdOpen],
  );

  const entries = useMemo<CmdEntry[]>(() => {
    const needle = query.trim().toLowerCase();
    const parts = needle ? needle.split(/\s+/) : [];
    const match = (hay: string) => {
      if (!parts.length) return true;
      const lower = hay.toLowerCase();
      return parts.every((part) => lower.includes(part));
    };
    const out: CmdEntry[] = [];
    for (const v of VIEWS) {
      if (match(`${v.label} ${v.href}`)) {
        out.push({
          id: `v-${v.href}`,
          group: "Go to",
          label: v.label,
          keys: v.key ? chord(v.key) : undefined,
          icon: v.icon,
          run: () => go(v.href),
        });
      }
    }

    if (data) {
      for (const u of data.units) {
        const txt = `${u.code} ${u.shortName} ${u.title ?? ""}`;
        if (match(txt)) {
          out.push({
            id: `u-${u.code}`,
            group: "Units",
            label: `${u.code}${u.shortName ? ` — ${u.shortName}` : ""}`,
            meta: `${u.due30d} due`,
            icon: icon(GraduationCap),
            run: () => go(`/panel/units/?code=${encodeURIComponent(u.code)}`),
          });
        }
      }
      if (needle) {
        for (const d of data.deadlines.slice(0, 20)) {
          if (match(`${d.course ?? ""} ${d.title}`)) {
            const target = d.href;
            out.push({
              id: `d-${d.source}-${d.itemId}`,
              group: "Deadlines",
              label: `${d.course ? `${d.course} · ` : ""}${d.title}`,
              meta: d.sourceName,
              icon: icon(Calendar),
              run: () => {
                setCmdOpen(false);
                if (target && d.external) window.open(target, "_blank", "noopener,noreferrer");
                else if (target) router.push(target);
                else router.push("/panel/due/");
              },
            });
          }
        }
      }
    }

    for (const [idx, r] of remoteItems.entries()) {
      const target = r.href;
      out.push({
        id: `r-${idx}`,
        group: "Search results",
        label: `${r.course ? `${r.course} · ` : ""}${r.title}`,
        meta: r.due ? `due ${r.due}` : r.source,
        icon: icon(Search),
        run: () => {
          setCmdOpen(false);
          if (target && r.external) window.open(target, "_blank", "noopener,noreferrer");
          else if (target) router.push(target);
          else if (r.course) router.push(`/panel/units/?code=${encodeURIComponent(r.course)}`);
        },
      });
    }

    if (match("sync now refresh data")) {
      out.push({
        id: "act-sync",
        group: "Actions",
        label: "Sync now",
        icon: icon(RefreshCw),
        run: () => {
          setCmdOpen(false);
          void syncNow();
        },
      });
    }
    if (match("theme dark light appearance mode")) {
      const nextTheme = theme === "dark" ? "light" : "dark";
      out.push({
        id: "act-theme",
        group: "Actions",
        label: `Switch to ${nextTheme} mode`,
        icon: icon(nextTheme === "dark" ? Moon : Sun),
        run: () => {
          setCmdOpen(false);
          setTheme(nextTheme);
        },
      });
    }
    if (match("keyboard shortcuts help")) {
      out.push({
        id: "act-kbd",
        group: "Actions",
        label: "Keyboard shortcuts",
        keys: ["?"],
        icon: icon(Keyboard),
        run: () => {
          setCmdOpen(false);
          setShortcutsOpen(true);
        },
      });
    }
    return out.slice(0, 24);
  }, [data, go, query, remoteItems, router, setCmdOpen, setShortcutsOpen, setTheme, syncNow, theme]);

  useEffect(() => {
    setActiveIdx((idx) => (entries.length ? Math.min(idx, entries.length - 1) : 0));
  }, [entries.length]);

  // Keep keyboard-highlighted option scrolled cleanly into view.
  useEffect(() => {
    if (!cmdOpen) return;
    optionRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, cmdOpen]);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      if (entries.length) setActiveIdx((i) => (i + 1) % entries.length);
    } else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      if (entries.length) setActiveIdx((i) => (i - 1 + entries.length) % entries.length);
    } else if (e.key === "Home") {
      if (entries.length) {
        e.preventDefault();
        setActiveIdx(0);
      }
    } else if (e.key === "End") {
      if (entries.length) {
        e.preventDefault();
        setActiveIdx(entries.length - 1);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      entries[activeIdx]?.run();
    }
  };

  const activeOptionId = entries[activeIdx] ? `cmd-opt-${entries[activeIdx].id}` : undefined;

  return (
    <>
      {chordG ? (
        <div role="status" aria-live="polite" {...stylex.props(s.chordHud)}>
          <kbd {...stylex.props(ui.kbd)}>G</kbd>
          <span {...stylex.props(ui.muted)}>then</span>
          <span>O Overview · D Deadlines · P Your page · U Units · A Activity · K Connect</span>
        </div>
      ) : null}

      {cmdOpen ? (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setCmdOpen(false);
          }}
          {...stylex.props(s.backdrop)}
        >
          <div
            ref={cmdDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            onKeyDown={(e) => trapTabFocus(cmdDialogRef.current, e)}
            {...stylex.props(s.dialog)}
          >
            <div {...stylex.props(s.head)}>
              <Search size={17} strokeWidth={1.6} aria-hidden="true" {...stylex.props(s.iconMuted)} />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-label="Search, or jump to a page or unit"
                aria-expanded="true"
                aria-controls="cmd-listbox"
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                onKeyDown={onInputKey}
                placeholder="Search, or jump to a page or unit…"
                autoComplete="off"
                spellCheck={false}
                {...stylex.props(s.input)}
              />
              <button type="button" onClick={() => setCmdOpen(false)} aria-label="Close command palette" {...stylex.props(s.closeBtn)}>
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <div id="cmd-listbox" {...stylex.props(s.list)} role="listbox" aria-label="Commands">
              {entries.length === 0 ? (
                <div {...stylex.props(ui.empty)}>Nothing matches.</div>
              ) : (
                entries.map((entry, idx) => {
                  const showGroup = idx === 0 || entries[idx - 1].group !== entry.group;
                  const selected = idx === activeIdx;
                  return (
                    <React.Fragment key={entry.id}>
                      {showGroup ? (
                        <div role="presentation" {...stylex.props(s.group)}>
                          {entry.group}
                        </div>
                      ) : null}
                      <button
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        id={`cmd-opt-${entry.id}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={-1}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={entry.run}
                        {...stylex.props(s.item, selected && s.itemSelected)}
                      >
                        <span {...stylex.props(s.iconMuted)}>{entry.icon}</span>
                        <span {...stylex.props(s.itemLabel)}>{entry.label}</span>
                        {entry.meta ? <span {...stylex.props(s.itemMeta)}>{entry.meta}</span> : null}
                        {entry.keys ? (
                          <span {...stylex.props(s.keys)} aria-hidden="true">
                            {entry.keys.map((k) => (
                              <kbd key={k} {...stylex.props(ui.kbd)}>
                                {k}
                              </kbd>
                            ))}
                          </span>
                        ) : null}
                      </button>
                    </React.Fragment>
                  );
                })
              )}
            </div>
            <div {...stylex.props(s.foot)}>
              <span {...stylex.props(s.footPair)}>
                <kbd {...stylex.props(ui.kbd)}>↑</kbd>
                <kbd {...stylex.props(ui.kbd)}>↓</kbd> navigate
              </span>
              <span {...stylex.props(s.footPair)}>
                <kbd {...stylex.props(ui.kbd)}>↵</kbd> open
              </span>
              <span {...stylex.props(s.footPair)}>
                <kbd {...stylex.props(ui.kbd)}>?</kbd> shortcuts
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {shortcutsOpen ? (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShortcutsOpen(false);
          }}
          {...stylex.props(s.backdrop)}
        >
          <div
            ref={shortcutsDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="kbd-dialog-title"
            onKeyDown={(e) => trapTabFocus(shortcutsDialogRef.current, e)}
            {...stylex.props(s.dialog)}
          >
            <div {...stylex.props(s.head)}>
              <Keyboard size={17} strokeWidth={1.6} aria-hidden="true" {...stylex.props(s.iconMuted)} />
              <h2 id="kbd-dialog-title" style={{ flex: 1, margin: 0, fontSize: text.title, fontWeight: 600 }}>
                Keyboard shortcuts
              </h2>
              <button type="button" onClick={() => setShortcutsOpen(false)} aria-label="Close keyboard shortcuts" {...stylex.props(s.closeBtn)}>
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <div {...stylex.props(s.kbdGrid)}>
              {SHORTCUTS.map((column) => (
                <div key={column.title}>
                  <h3 {...stylex.props(s.kbdColTitle)}>{column.title}</h3>
                  {column.rows.map(([label, keys]) => (
                    <div key={label} {...stylex.props(s.kbdRow)}>
                      <span>{label}</span>
                      <span {...stylex.props(s.keys)}>
                        {keys.map((k) => (
                          <kbd key={k} {...stylex.props(ui.kbd)}>
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
