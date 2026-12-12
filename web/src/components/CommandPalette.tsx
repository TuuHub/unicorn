"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  Bell,
  BookOpen,
  Brain,
  Calendar,
  CheckCircle2,
  FileText,
  GraduationCap,
  Keyboard,
  LayoutGrid,
  ListTodo,
  Moon,
  Plug,
  RefreshCw,
  Search,
  Server,
  Sliders,
  Sparkles,
  Sun,
  StickyNote,
} from "lucide-react";
import { EASE_OUT } from "@/lib/motion";
import { formatWeekRange, internalHref, labelForIsoWeek } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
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
    paddingTop: "min(14vh, 116px)",
    paddingLeft: 16,
    paddingRight: 16,
    paddingBottom: 24,
    backgroundColor: colors.backdrop,
    backdropFilter: "blur(6px)",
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
    bottom: 22,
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

const G_ROUTES: Record<string, string> = {
  o: "/panel/",
  c: "/panel/changes/",
  d: "/panel/due/",
  g: "/panel/grades/",
  u: "/panel/units/",
  b: "/panel/briefs/",
  p: "/panel/plans/",
  a: "/panel/activity/",
  m: "/panel/memory/",
  l: "/panel/playbooks/",
  n: "/panel/notifications/",
  k: "/panel/connect/",
  s: "/panel/settings/",
};

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement).isContentEditable;
}

export function CommandPalette() {
  const router = useRouter();
  const { data, cmdOpen, setCmdOpen, shortcutsOpen, setShortcutsOpen, theme, setTheme, syncNow } = usePanel();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteItems, setRemoteItems] = useState<Array<{ title: string; course: string | null; source: string; href: string | null; external?: boolean; due?: string }>>([]);
  const [chordG, setChordG] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const chordTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Global keyboard shortcuts: Cmd/Ctrl+K, ?, /, and G-chord navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setCmdOpen(!cmdOpen);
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
        const dest = G_ROUTES[e.key.toLowerCase()];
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

  // Reset & focus on open
  useEffect(() => {
    if (cmdOpen) {
      setQuery("");
      setActiveIdx(0);
      setRemoteItems([]);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (document.activeElement && inputRef.current === document.activeElement) {
      inputRef.current.blur();
    }
  }, [cmdOpen]);

  // Live remote search when query >= 2 chars
  useEffect(() => {
    if (!cmdOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteItems([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/panel/api/search?limit=6&q=${encodeURIComponent(trimmed)}`, { credentials: "same-origin" })
        .then((r) => r.json())
        .then((json: { items?: typeof remoteItems }) => {
          if (!cancelled) setRemoteItems(json.items ?? []);
        })
        .catch(() => {});
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cmdOpen, query]);

  const go = (href: string, hard = false) => {
    setCmdOpen(false);
    if (hard) window.location.assign(href);
    else router.push(href);
  };

  const entries = useMemo<CmdEntry[]>(() => {
    const needle = query.trim().toLowerCase();
    const match = (hay: string) => {
      if (!needle) return true;
      const lower = hay.toLowerCase();
      return needle.split(/\s+/).every((part) => lower.includes(part));
    };
    const out: CmdEntry[] = [];
    const views: Array<{ label: string; href: string; keys?: string[]; icon: React.ReactNode; hard?: boolean }> = [
      { label: "Overview", href: "/panel/", keys: ["G", "O"], icon: <LayoutGrid size={15} strokeWidth={1.6} /> },
      { label: "Plans", href: "/panel/plans/", keys: ["G", "P"], icon: <ListTodo size={15} strokeWidth={1.6} /> },
      { label: "Notes", href: "/panel/notes/", icon: <StickyNote size={15} strokeWidth={1.6} /> },
      { label: "Deadlines", href: "/panel/due/", keys: ["G", "D"], icon: <Calendar size={15} strokeWidth={1.6} /> },
      { label: "Changes", href: "/panel/changes/", keys: ["G", "C"], icon: <Sparkles size={15} strokeWidth={1.6} /> },
      { label: "Grades", href: "/panel/grades/", keys: ["G", "G"], icon: <CheckCircle2 size={15} strokeWidth={1.6} /> },
      { label: "Units", href: "/panel/units/", keys: ["G", "U"], icon: <GraduationCap size={15} strokeWidth={1.6} /> },
      { label: "Briefs", href: "/panel/briefs/", keys: ["G", "B"], icon: <FileText size={15} strokeWidth={1.6} /> },
      { label: "Activity", href: "/panel/activity/", keys: ["G", "A"], icon: <Activity size={15} strokeWidth={1.6} /> },
      { label: "Memory", href: "/panel/memory/", keys: ["G", "M"], icon: <Brain size={15} strokeWidth={1.6} /> },
      { label: "Playbooks", href: "/panel/playbooks/", keys: ["G", "L"], icon: <BookOpen size={15} strokeWidth={1.6} /> },
      { label: "Notifications", href: "/panel/notifications/", keys: ["G", "N"], icon: <Bell size={15} strokeWidth={1.6} /> },
      { label: "Connect your AI", href: "/panel/connect/", keys: ["G", "K"], icon: <Plug size={15} strokeWidth={1.6} /> },
      { label: "Sources & Settings", href: "/panel/settings/", keys: ["G", "S"], icon: <Sliders size={15} strokeWidth={1.6} /> },
      ...(data?.meta.deployment
        ? [{ label: "Deployment", href: "/panel/deployment/", icon: <Server size={15} strokeWidth={1.6} /> }]
        : []),
    ];
    for (const v of views) {
      if (match(`${v.label} ${v.href}`)) {
        out.push({
          id: `v-${v.href}`,
          group: "Go to",
          label: v.label,
          keys: v.keys,
          icon: v.icon,
          run: () => go(v.href, v.hard),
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
            icon: <GraduationCap size={15} strokeWidth={1.6} />,
            run: () => go(`/panel/units/?code=${encodeURIComponent(u.code)}`),
          });
        }
      }
      for (const p of data.plans.items) {
        const label =
          p.kind === "weekly"
            ? `${labelForIsoWeek(p.subject, data.plans.currentWeek)} · ${formatWeekRange(p.subject)}`
            : `${p.course ? `${p.course} · ` : ""}${p.title}`;
        if (match(`${label} plan`)) {
          const href =
            p.kind === "weekly"
              ? `/panel/plans/?week=${encodeURIComponent(p.subject)}`
              : `/panel/plans/?assignment=${encodeURIComponent(p.subject)}`;
          out.push({
            id: `p-${p.key}`,
            group: "Plans",
            label,
            meta: p.total ? `${p.done}/${p.total}` : undefined,
            icon: <ListTodo size={15} strokeWidth={1.6} />,
            run: () => go(href),
          });
        }
      }
      if (needle) {
        for (const d of data.deadlines.slice(0, 20)) {
          if (match(`${d.course ?? ""} ${d.title}`)) {
            const target = internalHref(d.href);
            out.push({
              id: `d-${d.source}-${d.itemId}`,
              group: "Deadlines",
              label: `${d.course ? `${d.course} · ` : ""}${d.title}`,
              meta: d.sourceName,
              icon: <Calendar size={15} strokeWidth={1.6} />,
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

    for (const r of remoteItems) {
      const target = internalHref(r.href);
      out.push({
        id: `r-${r.title}-${r.source}`,
        group: "Search results",
        label: `${r.course ? `${r.course} · ` : ""}${r.title}`,
        meta: r.due ? `due ${r.due}` : r.source,
        icon: <Search size={15} strokeWidth={1.6} />,
        run: () => {
          setCmdOpen(false);
          if (target && r.external) window.open(target, "_blank", "noopener,noreferrer");
          else if (target) router.push(target);
          else router.push(`/panel/search/?q=${encodeURIComponent(query.trim())}`);
        },
      });
    }

    if (match("sync now refresh data")) {
      out.push({
        id: "act-sync",
        group: "Actions",
        label: "Sync now",
        icon: <RefreshCw size={15} strokeWidth={1.6} />,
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
        icon: nextTheme === "dark" ? <Moon size={15} strokeWidth={1.6} /> : <Sun size={15} strokeWidth={1.6} />,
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
        icon: <Keyboard size={15} strokeWidth={1.6} />,
        run: () => {
          setCmdOpen(false);
          setShortcutsOpen(true);
        },
      });
    }
    if (needle) {
      out.push({
        id: "act-search-all",
        group: "Search",
        label: `Search everything for “${query.trim()}”`,
        icon: <Search size={15} strokeWidth={1.6} />,
        run: () => go(`/panel/search/?q=${encodeURIComponent(query.trim())}`),
      });
    }
    return out.slice(0, 18);
  }, [data, query, remoteItems, router, setCmdOpen, setShortcutsOpen, setTheme, syncNow, theme]);

  useEffect(() => {
    setActiveIdx((idx) => (entries.length ? Math.min(idx, entries.length - 1) : 0));
  }, [entries.length]);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      if (entries.length) setActiveIdx((i) => (i + 1) % entries.length);
    } else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      if (entries.length) setActiveIdx((i) => (i - 1 + entries.length) % entries.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      entries[activeIdx]?.run();
    }
  };

  return (
    <>
      <AnimatePresence>
        {chordG ? (
          <motion.div
            initial={{ opacity: 0, y: 10, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 8, x: "-50%" }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            {...stylex.props(s.chordHud)}
          >
            <kbd {...stylex.props(ui.kbd)}>G</kbd>
            <span {...stylex.props(ui.muted)}>then</span>
            <span>O Overview · P Plans · D Deadlines · M Memory · B Briefs</span>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {cmdOpen ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setCmdOpen(false);
            }}
            {...stylex.props(s.backdrop)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Command palette"
              initial={{ opacity: 0, scale: 0.97, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: -6 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              {...stylex.props(s.dialog)}
            >
              <div {...stylex.props(s.head)}>
                <Search size={17} strokeWidth={1.6} {...stylex.props(s.iconMuted)} />
                <input
                  ref={inputRef}
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIdx(0);
                  }}
                  onKeyDown={onInputKey}
                  placeholder="Jump to a view, unit, plan, or search…"
                  autoComplete="off"
                  {...stylex.props(s.input)}
                />
                <kbd {...stylex.props(ui.kbd)}>Esc</kbd>
              </div>
              <div {...stylex.props(s.list)} role="listbox">
                {entries.length === 0 ? (
                  <div {...stylex.props(ui.empty)}>Nothing matches.</div>
                ) : (
                  entries.map((entry, idx) => {
                    const showGroup = idx === 0 || entries[idx - 1].group !== entry.group;
                    return (
                      <React.Fragment key={entry.id}>
                        {showGroup ? <div {...stylex.props(s.group)}>{entry.group}</div> : null}
                        <button
                          type="button"
                          role="option"
                          aria-selected={idx === activeIdx}
                          onMouseEnter={() => setActiveIdx(idx)}
                          onClick={entry.run}
                          {...stylex.props(s.item, idx === activeIdx && s.itemSelected)}
                        >
                          <span {...stylex.props(s.iconMuted)}>{entry.icon}</span>
                          <span {...stylex.props(s.itemLabel)}>{entry.label}</span>
                          {entry.meta ? <span {...stylex.props(s.itemMeta)}>{entry.meta}</span> : null}
                          {entry.keys ? (
                            <span {...stylex.props(s.keys)}>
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
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {shortcutsOpen ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setShortcutsOpen(false);
            }}
            {...stylex.props(s.backdrop)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Keyboard shortcuts"
              initial={{ opacity: 0, scale: 0.97, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: -6 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              {...stylex.props(s.dialog)}
            >
              <div {...stylex.props(s.head)}>
                <Keyboard size={17} strokeWidth={1.6} {...stylex.props(s.iconMuted)} />
                <strong style={{ flex: 1, fontSize: text.title }}>Keyboard shortcuts</strong>
                <kbd {...stylex.props(ui.kbd)}>Esc</kbd>
              </div>
              <div {...stylex.props(s.kbdGrid)}>
                <div>
                  <h3 {...stylex.props(s.kbdColTitle)}>Navigation</h3>
                  {[
                    ["Command palette", ["⌘", "K"]],
                    ["Overview", ["G", "O"]],
                    ["Plans", ["G", "P"]],
                    ["Deadlines", ["G", "D"]],
                    ["Changes", ["G", "C"]],
                    ["Grades", ["G", "G"]],
                    ["Units", ["G", "U"]],
                    ["Briefs", ["G", "B"]],
                  ].map(([label, keys]) => (
                    <div key={String(label)} {...stylex.props(s.kbdRow)}>
                      <span>{label}</span>
                      <span {...stylex.props(s.keys)}>
                        {(keys as string[]).map((k) => (
                          <kbd key={k} {...stylex.props(ui.kbd)}>
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
                <div>
                  <h3 {...stylex.props(s.kbdColTitle)}>Workspace & Plans</h3>
                  {[
                    ["Activity", ["G", "A"]],
                    ["Memory", ["G", "M"]],
                    ["Playbooks", ["G", "L"]],
                    ["Notifications", ["G", "N"]],
                    ["Previous / next week", ["[", "]"]],
                    ["Jump to this week", ["T"]],
                    ["Move task focus", ["J", "K"]],
                    ["Toggle focused task", ["X"]],
                  ].map(([label, keys]) => (
                    <div key={String(label)} {...stylex.props(s.kbdRow)}>
                      <span>{label}</span>
                      <span {...stylex.props(s.keys)}>
                        {(keys as string[]).map((k) => (
                          <kbd key={k} {...stylex.props(ui.kbd)}>
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
