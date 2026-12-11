"use client";

import React, { useId, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight, Ellipsis, FileUp } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { dayKey, formatIn, relativeTime } from "@/lib/date";
import { addDays, daysBetween } from "@/lib/term-week";
import { useNow } from "@/lib/use-now";
import { usePanel } from "@/store/PanelProvider";
import { glance as g, shortDay } from "@/styles/glance";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { Timetable, TimetableClass } from "@/types";
import { SettingSwitch, WidgetSettings, usePrefs } from "./WidgetSettings";

const MAX_FILE = 2_000_000;

type ClassesPrefs = { skipAhead: boolean; rooms: boolean; ends: boolean };
const CLASS_DEFAULTS: ClassesPrefs = { skipAhead: true, rooms: true, ends: true };

const s = stylex.create({
  body: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    gap: 2,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "52px 3px minmax(0, 1fr) auto",
    alignItems: "stretch",
    columnGap: 10,
    minHeight: 48,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 8,
    borderRadius: radii.md,
  },
  rowNow: {
    backgroundColor: colors.surface2,
  },
  rowPast: {
    opacity: 0.5,
  },
  times: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "flex-end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  from: {
    fontSize: 13,
    lineHeight: "18px",
    fontWeight: 500,
    color: colors.fg,
  },
  to: {
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
  },
  // A rule beside each class; the current one fills from the top as the class goes on.
  rule: {
    position: "relative",
    width: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  ruleFill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
  },
  text: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    minWidth: 0,
  },
  name: {
    fontSize: 14,
    lineHeight: "19px",
    color: colors.fg,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  unit: {
    fontWeight: 500,
  },
  kind: {
    color: colors.fg2,
  },
  where: {
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  status: {
    alignSelf: "center",
    fontSize: 12,
    color: colors.muted,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  statusNow: {
    color: colors.fg,
    fontWeight: 500,
  },
  empty: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: 6,
    minHeight: 96,
    paddingLeft: 8,
    paddingRight: 8,
  },
  foot: {
    marginTop: "auto",
    paddingTop: 6,
    paddingLeft: 8,
    paddingRight: 8,
  },
  importBody: {
    paddingTop: 14,
    paddingBottom: 14,
    gap: 12,
  },
  linkRow: {
    display: "flex",
    gap: 6,
  },
  grow: {
    flex: 1,
    minWidth: 0,
  },
  or: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontSize: 12,
    color: colors.muted,
    "::before": { content: '""', flex: 1, height: 1, backgroundColor: colors.separator },
    "::after": { content: '""', flex: 1, height: 1, backgroundColor: colors.separator },
  },
  fileBtn: {
    alignSelf: "flex-start",
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  hidden: {
    display: "none",
  },
});

function timeOf(iso: string, zone: string): string {
  return formatIn(iso, zone, { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?(am|pm)$/i, "").trim();
}

function halfOf(iso: string, zone: string): string {
  return /pm/i.test(formatIn(iso, zone, { hour: "numeric", hour12: true })) ? "pm" : "am";
}

function minutes(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

function dayName(day: string, today: string): string {
  const d = daysBetween(today, day);
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  if (d === -1) return "Yesterday";
  return shortDay(day);
}

/** "FIT2004 Workshop", or the title as the feed wrote it. */
function ClassName({ c }: { c: TimetableClass }) {
  if (c.unit) {
    return (
      <span {...stylex.props(s.name)} title={c.title}>
        <span {...stylex.props(s.unit)}>{c.unit}</span>
        {c.kind ? <span {...stylex.props(s.kind)}> {c.kind}</span> : null}
      </span>
    );
  }
  return (
    <span {...stylex.props(s.name)} title={c.title}>
      {c.title}
    </span>
  );
}

function ImportForm({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const { saveTimetable, pushToast } = usePanel();
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"link" | "file" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: "link" | "file", fields: Record<string, string>) => {
    setBusy(kind);
    setError(null);
    const result = await saveTimetable(fields);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    pushToast("Timetable imported.");
    onDone();
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) {
      setError("That file is too big to be a timetable.");
      return;
    }
    await run("file", { ics: await f.text(), name: f.name });
    if (file.current) file.current.value = "";
  };

  return (
    <>
      <p {...stylex.props(g.prompt)}>See today’s classes here, and let Unicorn count the semester’s weeks and breaks from them.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim()) void run("link", { url: link.trim() });
        }}
        {...stylex.props(g.field)}
      >
        <label htmlFor={`${id}-link`} {...stylex.props(g.label)}>
          Calendar link
        </label>
        <div {...stylex.props(s.linkRow)}>
          <input
            id={`${id}-link`}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="webcal://…"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            aria-describedby={`${id}-help`}
            {...stylex.props(ui.input, s.grow)}
          />
          <button type="submit" disabled={!link.trim() || busy !== null} {...stylex.props(ui.btn, ui.btnSm)} style={{ height: "auto" }}>
            {busy === "link" ? "Importing…" : "Import"}
          </button>
        </div>
        <span id={`${id}-help`} {...stylex.props(g.meta)}>
          In Allocate+, copy “Subscribe to your timetable” from the bottom of the home page. Unicorn keeps the link private and checks it twice a day.
        </span>
      </form>
      <div {...stylex.props(s.or)}>or</div>
      <input ref={file} type="file" accept=".ics,text/calendar" onChange={(e) => void pick(e.target.files?.[0])} {...stylex.props(s.hidden)} />
      <div {...stylex.props(g.formActions)}>
        <button type="button" disabled={busy !== null} onClick={() => file.current?.click()} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm, s.fileBtn)}>
          <FileUp size={14} strokeWidth={1.8} />
          {busy === "file" ? "Importing…" : "Choose an .ics file"}
        </button>
        {onCancel ? (
          <button type="button" onClick={onCancel} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Cancel
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" {...stylex.props(g.error)}>
          {error}
        </p>
      ) : null}
    </>
  );
}

/** The day's classes from the imported timetable, with the one on now and the next one marked. */
export function ClassesWidget({ timetable, zone, title }: { timetable: Timetable | null; zone: string; title: string }) {
  const { saveTimetable, pushToast } = usePanel();
  const now = useNow(30_000);
  const nowMs = now.getTime();
  const today = dayKey(now.toISOString(), zone);
  const [prefs, setPrefs] = usePrefs("classes", CLASS_DEFAULTS);
  const [picked, setPicked] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);

  const byDay = useMemo(() => {
    const map = new Map<string, TimetableClass[]>();
    for (const c of timetable?.classes ?? []) {
      const key = dayKey(c.start, zone);
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return map;
  }, [timetable, zone]);

  // Today while it has a class left; else the next day that has one.
  const auto = useMemo(() => {
    if (!prefs.skipAhead || (byDay.get(today) ?? []).some((c) => Date.parse(c.end) > nowMs)) return today;
    for (let d = 1; d <= 21; d++) {
      const day = addDays(today, d);
      if (byDay.has(day)) return day;
    }
    return today;
  }, [byDay, today, nowMs, prefs.skipAhead]);
  const day = picked ?? auto;
  const list = byDay.get(day) ?? [];
  const nextClass = timetable?.classes.find((c) => Date.parse(c.start) > nowMs) ?? null;
  const step = (by: number) => setPicked(addDays(day, by));

  const refresh = async () => {
    const result = await saveTimetable({ refresh: "1" });
    pushToast(result.ok ? "Timetable updated." : result.error, result.ok ? undefined : { tone: "error" });
  };
  const remove = async () => {
    const result = await saveTimetable({ clear: "1" });
    pushToast(result.ok ? "Timetable removed." : result.error, result.ok ? undefined : { tone: "error" });
  };

  if (!timetable || replacing) {
    return (
      <>
        <div {...stylex.props(w.head)}>
          <div {...stylex.props(w.titleRow)}>
            <h2 {...stylex.props(w.title)}>{title}</h2>
            {replacing ? <span {...stylex.props(w.meta)}>Replace timetable</span> : null}
          </div>
        </div>
        <div {...stylex.props(w.body, s.importBody)}>
          <ImportForm onDone={() => setReplacing(false)} onCancel={replacing ? () => setReplacing(false) : undefined} />
        </div>
      </>
    );
  }

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>{dayName(day, today)}</span>
        </div>
        <div {...stylex.props(g.headTools)}>
          {day !== auto ? (
            <button type="button" onClick={() => setPicked(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              {auto === today ? "Today" : "Next"}
            </button>
          ) : null}
          <button type="button" aria-label="Previous day" title="Previous day" onClick={() => step(-1)} {...stylex.props(g.iconBtn)}>
            <ChevronLeft size={15} strokeWidth={1.8} />
          </button>
          <button type="button" aria-label="Next day" title="Next day" onClick={() => step(1)} {...stylex.props(g.iconBtn)}>
            <ChevronRight size={15} strokeWidth={1.8} />
          </button>
          <WidgetSettings title="Classes options">
            <SettingSwitch label="Show the next day" hint="Once today’s classes are over" checked={prefs.skipAhead} onChange={(skipAhead) => setPrefs({ skipAhead })} />
            <SettingSwitch label="Rooms" checked={prefs.rooms} onChange={(rooms) => setPrefs({ rooms })} />
            <SettingSwitch label="End times" checked={prefs.ends} onChange={(ends) => setPrefs({ ends })} />
          </WidgetSettings>
          <Menu>
            <MenuTrigger aria-label="Timetable" title="Timetable: check, replace or remove" {...stylex.props(g.iconBtn)}>
              <Ellipsis size={15} />
            </MenuTrigger>
            <MenuPopup align="end">
              {timetable.source.kind === "url" ? <MenuItem onClick={() => void refresh()}>Check for changes now</MenuItem> : null}
              <MenuItem onClick={() => setReplacing(true)}>Replace timetable…</MenuItem>
              <MenuItem onClick={() => void remove()}>Remove timetable</MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      <div {...stylex.props(w.body, s.body)}>
        {list.length === 0 ? (
          <div {...stylex.props(s.empty)}>
            <p {...stylex.props(g.prompt)}>No classes {day === today ? "today" : `on ${shortDay(day)}`}.</p>
            {!nextClass ? (
              <p {...stylex.props(g.meta)}>This timetable has no more classes. Import next semester’s from the menu when it’s out.</p>
            ) : null}
            {nextClass ? (
              <button type="button" onClick={() => setPicked(dayKey(nextClass.start, zone))} {...stylex.props(g.linkBtn)} style={{ alignSelf: "flex-start" }}>
                Next: {dayName(dayKey(nextClass.start, zone), today)}, {timeOf(nextClass.start, zone)} {halfOf(nextClass.start, zone)} · {nextClass.unit ?? nextClass.title}
              </button>
            ) : null}
          </div>
        ) : (
          <ol aria-label={`Classes, ${dayName(day, today)}`} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
            {list.map((c) => {
              const start = Date.parse(c.start);
              const end = Date.parse(c.end);
              const live = start <= nowMs && nowMs < end;
              const past = end <= nowMs;
              const upNext = c.id === nextClass?.id && !live;
              let status = "";
              if (live) status = `${minutes(end - nowMs)} left`;
              else if (upNext && start - nowMs < 12 * 3_600_000) status = `in ${minutes(start - nowMs)}`;
              const progress = live ? (nowMs - start) / (end - start) : past ? 1 : 0;
              return (
                <li key={c.id} aria-current={live ? "true" : undefined} {...stylex.props(s.row, live && s.rowNow, past && day === today && s.rowPast)}>
                  <span {...stylex.props(s.times)}>
                    <span {...stylex.props(s.from)}>{timeOf(c.start, zone)}</span>
                    {prefs.ends ? <span {...stylex.props(s.to)}>{timeOf(c.end, zone)}</span> : null}
                  </span>
                  <span {...stylex.props(s.rule)} aria-hidden="true">
                    {progress > 0 ? <span style={{ height: `${Math.round(progress * 100)}%` }} {...stylex.props(s.ruleFill)} /> : null}
                  </span>
                  <span {...stylex.props(s.text)}>
                    <ClassName c={c} />
                    {c.location && prefs.rooms ? <span {...stylex.props(s.where)}>{c.location}</span> : null}
                  </span>
                  <span {...stylex.props(s.status, live && s.statusNow)}>{status}</span>
                </li>
              );
            })}
          </ol>
        )}
        <p {...stylex.props(g.meta, s.foot)}>
          From {timetable.source.label} · updated {relativeTime(timetable.importedAt, nowMs)}
        </p>
      </div>
    </>
  );
}
