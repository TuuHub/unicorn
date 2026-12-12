"use client";

import React, { useId, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Plus, X } from "lucide-react";
import { addDays, daysBetween, mondayOf, schedule, slotStart, termDates, termWeek, type Slot, type TermBreak, type TermDates } from "@/lib/term-week";
import { usePanel } from "@/store/PanelProvider";
import { glance as g, shortDay } from "@/styles/glance";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import { atLeast, useFit } from "@/lib/widget-fit";
import type { TermSetting } from "@/types";

const s = stylex.create({
  week: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 16,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 3,
    height: 10,
  },
  segment: {
    position: "relative",
    flex: 1,
    minWidth: 3,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  // Exams: drawn as an outline so they read as "not teaching" without a colour.
  segmentExam: {
    backgroundColor: "transparent",
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
  },
  fill: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
  },
  fillExam: {
    backgroundColor: colors.muted,
  },
  // A break or SWOT vac: a gap in the bar with one dot per week.
  gap: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: 3,
    paddingLeft: 2,
    paddingRight: 2,
  },
  gapDot: {
    width: 4,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.faint,
  },
  gapDotPast: {
    backgroundColor: colors.fg2,
  },
  gapDotNow: {
    width: 6,
    height: 6,
    backgroundColor: colors.fg,
    boxShadow: `0 0 0 2px ${colors.inset}, 0 0 0 3px ${colors.fg}`,
  },
  // Wide: where today is on the left, what comes next on the right.
  split: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    alignItems: "start",
    gap: 24,
  },
  splitL: {
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.4fr)",
  },
  ahead: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    display: "flex",
    flexDirection: "column",
  },
  aheadRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "baseline",
    columnGap: 10,
    paddingTop: 7,
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  aheadWhat: {
    fontSize: text.small,
    lineHeight: leading.small,
    color: colors.fg,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  aheadWhen: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  aheadIn: {
    color: colors.fg2,
    fontWeight: 500,
  },
  // Numbered bar: each teaching week carries its number under it.
  barNumbered: {
    alignItems: "flex-start",
    height: "auto",
  },
  cell: {
    flex: 1,
    minWidth: 3,
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 6,
  },
  segmentInCell: {
    flex: "none",
  },
  cellGap: {
    flex: "none",
  },
  num: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    textAlign: "center",
    color: colors.faint,
    fontVariantNumeric: "tabular-nums",
  },
  numNow: {
    color: colors.fg,
    fontWeight: 600,
  },
  breaks: {
    gridColumn: "1 / -1",
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  breakRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) 26px",
    alignItems: "center",
    gap: 6,
  },
  inline: {
    gridColumn: "1 / -1",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    alignItems: "center",
    gap: 10,
  },
  addBtn: {
    alignSelf: "flex-start",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
  },
  note: {
    gridColumn: "1 / -1",
    margin: 0,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    textWrap: "pretty",
  },
});

const SOURCE: Record<NonNullable<TermSetting["source"]>, string> = {
  you: "set by you",
  timetable: "from your timetable",
  moodle: "from Moodle",
};

function weeksLabel(n: number): string {
  return n === 1 ? "1 week" : `${n} weeks`;
}

/** Where today is, phrased for the widget: a headline, a line under it, and a hint. */
function describe(today: string, dates: TermDates): { headline: React.ReactNode; aria: string; line: string; hint: string } {
  const state = termWeek(today, dates);
  const examsFrom = slotStart(dates, (x) => x.kind === "exams");
  const slots = schedule(dates);
  const lastDay = addDays(mondayOf(dates.start), slots.length * 7 - 1);
  const unit = (text: string) => <span {...stylex.props(g.bigUnit)}>{text}</span>;

  if (state.phase === "before") {
    const d = state.daysUntil;
    return {
      headline: (
        <>
          {d}
          {unit(`day${d === 1 ? "" : "s"} to week 1`)}
        </>
      ),
      aria: `${d} days to week 1`,
      line: `Week 1 starts ${shortDay(mondayOf(dates.start))}`,
      hint: `${dates.weeks} teaching weeks`,
    };
  }
  if (state.phase === "after") {
    return {
      headline: "Semester over",
      aria: "Semester over",
      line: `${dates.examWeeks ? "Exams" : "Teaching"} ended ${shortDay(lastDay)}`,
      hint: "Edit the dates when the next one is set",
    };
  }
  const range = `${shortDay(state.monday)} – ${shortDay(addDays(state.monday, 6))}`;
  const slot = state.slot;
  if (slot.kind === "teaching") {
    const left = dates.weeks - slot.week;
    const nextBreak = dates.breaks.find((b) => b.after >= slot.week);
    let hint = left === 0 ? "Last teaching week" : `${left} teaching week${left === 1 ? "" : "s"} left`;
    if (nextBreak && nextBreak.after === slot.week) hint += " · break next week";
    else if (nextBreak) hint += ` · break after week ${nextBreak.after}`;
    else if (examsFrom) hint += ` · exams from ${shortDay(examsFrom)}`;
    return {
      headline: (
        <>
          Week {slot.week}
          {unit(`of ${dates.weeks}`)}
        </>
      ),
      aria: `Week ${slot.week} of ${dates.weeks}`,
      line: range,
      hint,
    };
  }
  if (slot.kind === "break") {
    const back = slotStart(dates, (x) => x.kind === "teaching" && x.week === slot.after + 1);
    return {
      headline: (
        <>
          Break
          {slot.length > 1 ? unit(`week ${slot.index} of ${slot.length}`) : null}
        </>
      ),
      aria: "Mid-semester break",
      line: range,
      hint: back ? `Week ${slot.after + 1} starts ${shortDay(back)}` : "",
    };
  }
  if (slot.kind === "swot") {
    return {
      headline: "SWOT vac",
      aria: "SWOT vac",
      line: range,
      hint: examsFrom ? `Exams start ${shortDay(examsFrom)}` : "Study week",
    };
  }
  return {
    headline: (
      <>
        Exams
        {slot.length > 1 ? unit(`week ${slot.index} of ${slot.length}`) : null}
      </>
    ),
    aria: `Exams, week ${slot.index} of ${slot.length}`,
    line: range,
    hint: `Exams end ${shortDay(lastDay)}`,
  };
}

function slotTitle(slot: Slot, monday: string): string {
  const when = shortDay(monday);
  if (slot.kind === "teaching") return `Week ${slot.week} · ${when}`;
  if (slot.kind === "break") return `Break · ${when}`;
  if (slot.kind === "swot") return `SWOT vac · ${when}`;
  return `Exams · ${when}`;
}

/** What is still ahead this semester: breaks, the last teaching week, SWOT vac, exams, the end. */
function milestones(today: string, dates: TermDates): { what: string; day: string; days: number }[] {
  const out: { what: string; day: string; days: number }[] = [];
  const add = (what: string, day: string | null) => {
    if (!day) return;
    const days = daysBetween(today, day);
    if (days > 0) out.push({ what, day, days });
  };
  for (const b of dates.breaks) {
    add(b.weeks > 1 ? `Break, ${b.weeks} weeks` : "Mid-semester break", slotStart(dates, (x) => x.kind === "break" && x.after === b.after && x.index === 1));
  }
  add("Last teaching week", slotStart(dates, (x) => x.kind === "teaching" && x.week === dates.weeks));
  if (dates.swotWeeks) add("SWOT vac", slotStart(dates, (x) => x.kind === "swot" && x.index === 1));
  if (dates.examWeeks) add("Exams", slotStart(dates, (x) => x.kind === "exams" && x.index === 1));
  return out.sort((a, b) => a.days - b.days);
}

function inDays(days: number): string {
  if (days === 1) return "tomorrow";
  if (days < 14) return `in ${days} days`;
  return `in ${Math.round(days / 7)} weeks`;
}

/** Every week of the semester: teaching weeks as segments, breaks and SWOT vac as dots, exams as outlines. */
function TermBar({ dates, today, aria, numbered = false }: { dates: TermDates; today: string; aria: string; numbered?: boolean }) {
  const slots = schedule(dates);
  const start = mondayOf(dates.start);
  const elapsed = daysBetween(start, today);
  const index = Math.floor(elapsed / 7);
  const fillOf = (i: number) => (elapsed < 0 ? 0 : i < index ? 1 : i === index ? ((elapsed % 7) + 1) / 7 : 0);

  const parts: React.ReactNode[] = [];
  for (let i = 0; i < slots.length; ) {
    const slot = slots[i]!;
    if (slot.kind === "teaching" || slot.kind === "exams") {
      const fill = fillOf(i);
      const exam = slot.kind === "exams";
      const seg = (
        <span key={i} title={slotTitle(slot, addDays(start, i * 7))} {...stylex.props(s.segment, exam && s.segmentExam, numbered && s.segmentInCell)}>
          {fill > 0 ? <span style={{ width: `${Math.round(fill * 100)}%` }} {...stylex.props(s.fill, exam && s.fillExam)} /> : null}
        </span>
      );
      parts.push(
        numbered ? (
          <span key={i} {...stylex.props(s.cell)}>
            {seg}
            <span {...stylex.props(s.num, i === index && s.numNow)} aria-hidden="true">
              {slot.kind === "teaching" ? slot.week : "E"}
            </span>
          </span>
        ) : (
          seg
        ),
      );
      i++;
      continue;
    }
    // A run of break or SWOT weeks becomes one gap.
    const from = i;
    while (i < slots.length && slots[i]!.kind === slot.kind && (slot.kind !== "break" || (slots[i] as { after: number }).after === slot.after)) i++;
    const dots = (
      <span key={from} {...stylex.props(s.gap)}>
        {Array.from({ length: i - from }, (_, k) => {
          const at = from + k;
          return (
            <span
              key={at}
              title={slotTitle(slots[at]!, addDays(start, at * 7))}
              {...stylex.props(s.gapDot, at < index && s.gapDotPast, at === index && s.gapDotNow)}
            />
          );
        })}
      </span>
    );
    parts.push(
      numbered ? (
        <span key={from} {...stylex.props(s.cell, s.cellGap)} style={{ height: 24 }}>
          <span style={{ height: 6, display: "flex", alignItems: "center" }}>{dots}</span>
          <span {...stylex.props(s.num)} aria-hidden="true">
            {slot.kind === "swot" ? "S" : ""}
          </span>
        </span>
      ) : (
        dots
      ),
    );
  }
  return (
    <div {...stylex.props(s.bar, numbered && s.barNumbered)} role="img" aria-label={aria}>
      {parts}
    </div>
  );
}

function TermForm({ term, onDone }: { term: TermSetting; onDone: () => void }) {
  const { saveWidgets, pushToast } = usePanel();
  const id = useId();
  const [start, setStart] = useState(term.start ?? "");
  const [weeks, setWeeks] = useState(String(term.weeks));
  const [breaks, setBreaks] = useState<TermBreak[]>(term.breaks);
  const [swot, setSwot] = useState(String(term.swotWeeks));
  const [exams, setExams] = useState(String(term.examWeeks));
  const [saving, setSaving] = useState(false);
  const n = Math.min(26, Math.max(1, Math.round(Number(weeks)) || 12));
  const kept = breaks.filter((b) => b.after < n);
  const anySet = Object.values(term.set).some(Boolean);

  const save = async (fields: Record<string, string>) => {
    setSaving(true);
    const saved = await saveWidgets(fields);
    setSaving(false);
    if (saved) onDone();
    else pushToast("Couldn't save the semester dates.", { tone: "error" });
  };

  const submit = () => {
    // Only what changed: the rest stays worked out from the timetable or Moodle.
    const fields: Record<string, string> = {};
    if (start !== (term.start ?? "")) fields.termStart = start;
    if (n !== term.weeks) fields.termWeeks = String(n);
    const sorted = [...kept].sort((a, b) => a.after - b.after);
    if (JSON.stringify(sorted) !== JSON.stringify(term.breaks)) fields.termBreaks = JSON.stringify(sorted);
    if (swot !== String(term.swotWeeks)) fields.termSwot = swot;
    if (exams !== String(term.examWeeks)) fields.termExams = exams;
    if (Object.keys(fields).length === 0) onDone();
    else void save(fields);
  };

  const setBreak = (i: number, patch: Partial<TermBreak>) => setBreaks((list) => list.map((b, k) => (k === i ? { ...b, ...patch } : b)));
  const used = new Set(kept.map((b) => b.after));
  const freeWeek = () => {
    const prefer = Math.min(n - 1, Math.max(1, Math.round(n * 0.75)));
    for (let d = 0; d < n; d++) {
      for (const c of [prefer - d, prefer + d]) if (c >= 1 && c < n && !used.has(c)) return c;
    }
    return null;
  };

  return (
    <form
      {...stylex.props(g.form)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {term.source && term.source !== "you" ? (
        <p {...stylex.props(s.note)}>
          Worked out {SOURCE[term.source]}. Change anything that’s off; the rest keeps following {term.source === "timetable" ? "the timetable" : "Moodle"}.
        </p>
      ) : null}
      <label htmlFor={`${id}-start`} {...stylex.props(g.field, g.fieldWide)}>
        <span {...stylex.props(g.label)}>Week 1 starts on</span>
        <input id={`${id}-start`} type="date" required value={start} onChange={(e) => setStart(e.target.value)} {...stylex.props(ui.input)} />
      </label>
      <label htmlFor={`${id}-weeks`} {...stylex.props(g.field)}>
        <span {...stylex.props(g.label)}>Teaching weeks</span>
        <input
          id={`${id}-weeks`}
          type="number"
          inputMode="numeric"
          min={1}
          max={26}
          value={weeks}
          onChange={(e) => setWeeks(e.target.value)}
          {...stylex.props(ui.input)}
        />
      </label>
      <label htmlFor={`${id}-exams`} {...stylex.props(g.field)}>
        <span {...stylex.props(g.label)}>Exams</span>
        <select id={`${id}-exams`} value={exams} onChange={(e) => setExams(e.target.value)} {...stylex.props(ui.input, g.select)}>
          <option value="0">None</option>
          {[1, 2, 3, 4].map((k) => (
            <option key={k} value={String(k)}>
              {weeksLabel(k)}
            </option>
          ))}
        </select>
      </label>

      <div {...stylex.props(s.breaks)} role="group" aria-labelledby={`${id}-breaks`}>
        <span id={`${id}-breaks`} {...stylex.props(g.label)}>
          Breaks
          {kept.length === 0 ? <span {...stylex.props(g.hint)}>None</span> : null}
        </span>
        {breaks.map((b, i) =>
          b.after < n ? (
            <div key={i} {...stylex.props(s.breakRow)}>
              <select
                aria-label={`Break ${i + 1} starts after`}
                value={String(b.after)}
                onChange={(e) => setBreak(i, { after: Number(e.target.value) })}
                {...stylex.props(ui.input, g.select)}
              >
                {Array.from({ length: n - 1 }, (_, k) => k + 1).map((k) => (
                  <option key={k} value={String(k)} disabled={k !== b.after && used.has(k)}>
                    After week {k}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Break ${i + 1} length`}
                value={String(b.weeks)}
                onChange={(e) => setBreak(i, { weeks: Number(e.target.value) })}
                {...stylex.props(ui.input, g.select)}
              >
                <option value="1">1 week</option>
                <option value="2">2 weeks</option>
              </select>
              <button
                type="button"
                aria-label={`Remove break ${i + 1}`}
                title="Remove this break"
                onClick={() => setBreaks((list) => list.filter((_, k) => k !== i))}
                {...stylex.props(g.iconBtn)}
              >
                <X size={14} strokeWidth={1.8} />
              </button>
            </div>
          ) : null,
        )}
        {kept.length < 2 && n > 1 ? (
          <button
            type="button"
            onClick={() => {
              const after = freeWeek();
              if (after) setBreaks((list) => [...list.filter((b) => b.after < n), { after, weeks: 1 }]);
            }}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, s.addBtn)}
          >
            <Plus size={13} strokeWidth={2} />
            Add a break
          </button>
        ) : null}
      </div>

      <label htmlFor={`${id}-swot`} {...stylex.props(s.inline)}>
        <span {...stylex.props(g.label)}>SWOT vac before exams</span>
        <select id={`${id}-swot`} value={swot} onChange={(e) => setSwot(e.target.value)} {...stylex.props(ui.input, g.select)}>
          <option value="0">None</option>
          {[1, 2, 3].map((k) => (
            <option key={k} value={String(k)}>
              {weeksLabel(k)}
            </option>
          ))}
        </select>
      </label>

      <div {...stylex.props(g.formActions)}>
        <button type="submit" disabled={saving || !start} {...stylex.props(ui.btn, ui.btnSm)}>
          {saving ? "Saving…" : "Save"}
        </button>
        {term.start ? (
          <button type="button" onClick={onDone} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Cancel
          </button>
        ) : null}
        {anySet ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save({ termReset: "1" })}
            title="Forget what you set and follow your timetable or Moodle again"
            {...stylex.props(g.linkBtn, g.push)}
          >
            Use automatic dates
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Which week of the semester it is, what comes next, and where the dates came from. */
/** The week, laid out for the room it has: a readout and bar, or beside them what is still ahead. */
function TermView({ dates, today, view }: { dates: TermDates; today: string; view: ReturnType<typeof describe> }) {
  const fit = useFit();
  const wide = atLeast(fit, "m");
  const ahead = wide ? milestones(today, dates).slice(0, fit === "l" ? 4 : 3) : [];
  const readout = (
    <div {...stylex.props(g.readout)}>
      <p {...stylex.props(g.big)}>{view.headline}</p>
      <p {...stylex.props(g.line)}>{view.line}</p>
      {view.hint && !(wide && ahead.length) ? <p {...stylex.props(g.meta)}>{view.hint}</p> : null}
    </div>
  );
  if (!wide || ahead.length === 0) {
    return (
      <div {...stylex.props(s.week)}>
        {readout}
        <TermBar dates={dates} today={today} aria={view.aria} numbered={fit === "l"} />
      </div>
    );
  }
  const list = (
    <ul {...stylex.props(s.ahead)}>
      {ahead.map((m) => (
        <li key={m.what} {...stylex.props(s.aheadRow)}>
          <span {...stylex.props(s.aheadWhat)}>{m.what}</span>
          <span {...stylex.props(s.aheadWhen)}>
            {shortDay(m.day)} · <span {...stylex.props(s.aheadIn)}>{inDays(m.days)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <div {...stylex.props(s.week)}>
      <div {...stylex.props(s.split, fit === "l" && s.splitL)}>
        {readout}
        {list}
      </div>
      <TermBar dates={dates} today={today} aria={view.aria} numbered={fit === "l"} />
    </div>
  );
}

export function WeekWidget({ term, today, title }: { term: TermSetting; today: string; title: string }) {
  const [editing, setEditing] = useState(false);
  const dates = termDates(term);
  const showForm = editing || !dates;
  const view = dates ? describe(today, dates) : null;

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          {term.name ? <span {...stylex.props(w.meta)}>{term.name}</span> : null}
        </div>
        {dates && !editing ? (
          <button type="button" onClick={() => setEditing(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Edit
          </button>
        ) : null}
      </div>
      <div {...stylex.props(w.body, g.body)}>
        {showForm ? (
          <>
            {!dates ? (
              <p {...stylex.props(g.prompt)} style={{ marginBottom: 12 }}>
                Tell Unicorn when week 1 starts, or import your timetable, and it counts the weeks for you.
              </p>
            ) : null}
            <TermForm term={term} onDone={() => setEditing(false)} />
          </>
        ) : (
          <TermView dates={dates!} today={today} view={view!} />
        )}
      </div>
    </>
  );
}
