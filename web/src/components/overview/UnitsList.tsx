"use client";

import React from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { Accordion } from "@base-ui/react/accordion";
import { ArrowRight, ChevronDown } from "lucide-react";
import { StatusRing, dueStatus } from "@/components/StatusIcon";
import { describeChange } from "@/lib/changes";
import { formatIn, relativeTime } from "@/lib/date";
import { prefetchJson } from "@/lib/query-cache";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";
import { widget } from "@/styles/widget";
import { atLeast, useFit } from "@/lib/widget-fit";
import type { PanelBootstrap } from "@/types";

// Narrow is the widget's width, not the screen's: a Wide Units widget beside another drops the
// next-deadline column the same way a phone does.
const NARROW = "@container (max-width: 700px)";
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

const s = stylex.create({
  list: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    paddingTop: 4,
    paddingBottom: 4,
    marginLeft: -10,
    marginRight: -10,
  },
  item: {
    borderRadius: radii.md,
    transitionProperty: "background-color",
    transitionDuration: "150ms",
  },
  itemOpen: {
    backgroundColor: colors.surface2,
  },
  header: { margin: 0, fontSize: text.small, fontWeight: 400 },
  trigger: {
    display: "grid",
    gridTemplateColumns: {
      default: "4.75rem minmax(0, 0.9fr) minmax(0, 1.3fr) 4.5rem 16px",
      [NARROW]: "4.75rem minmax(0, 1fr) 4.5rem",
    },
    alignItems: "center",
    columnGap: 12,
    width: "100%",
    minHeight: 40,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: colors.fg,
    fontFamily: fonts.sans,
    textAlign: "left",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  triggerWide: {
    gridTemplateColumns: "4.75rem minmax(0, 0.8fr) minmax(0, 1.2fr) 4.5rem 16px",
  },
  nextOn: { display: "flex" },
  chevronOn: { display: "block" },
  panelWide: { gridTemplateColumns: "repeat(3, minmax(0, 1fr))" },
  // Compact width: code and average on one line, the unit's name under the code.
  triggerXs: {
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
  },
  gone: { display: "none" },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    minWidth: 0,
  },
  triggerOpen: {
    backgroundColor: { default: "transparent", ":hover": colors.control },
  },
  code: {
    fontFamily: fonts.mono,
    fontSize: text.small,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
  },
  name: {
    fontSize: text.small,
    color: colors.muted,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  next: {
    display: { default: "flex", [NARROW]: "none" },
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    fontSize: text.small,
  },
  nextTitle: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  when: {
    flexShrink: 0,
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  late: { color: colors.dangerText },
  quiet: { color: colors.muted },
  avg: {
    textAlign: "right",
    whiteSpace: "nowrap",
    fontSize: text.small,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  chevron: {
    display: { default: "block", [NARROW]: "none" },
    color: colors.muted,
    transitionProperty: "transform",
    transitionDuration: "200ms",
    transitionTimingFunction: EASE,
  },
  panel: {
    height: "var(--accordion-panel-height)",
    overflow: "hidden",
    transitionProperty: "height",
    transitionDuration: "220ms",
    transitionTimingFunction: EASE,
  },
  panelClosed: { height: 0 },
  panelBody: {
    display: "grid",
    gridTemplateColumns: { default: "repeat(3, minmax(0, 1fr))", [NARROW]: "1fr" },
    gap: 20,
    paddingTop: 4,
    paddingBottom: 14,
    paddingLeft: 10,
    paddingRight: 10,
  },
  section: { display: "flex", flexDirection: "column", minWidth: 0 },
  sectionTitle: {
    marginTop: 0,
    marginBottom: 6,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    fontSize: text.small,
    minWidth: 0,
  },
  block: {
    display: "block",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  sub: { fontSize: text.caption, color: colors.muted },
  text: { margin: 0, fontSize: text.small, color: colors.fg },
  textQuiet: { margin: 0, fontSize: text.small, color: colors.muted },
  num: { fontFamily: fonts.mono, fontVariantNumeric: "tabular-nums" },
  open: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    marginTop: "auto",
    paddingTop: 12,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.fg,
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: 4,
  },
  empty: {
    margin: 0,
    paddingTop: 36,
    paddingBottom: 36,
    textAlign: "center",
    fontSize: text.small,
    color: colors.muted,
  },
});

function dueLabel(dueAt: string, nowMs: number): string {
  const ms = Date.parse(dueAt);
  return ms < nowMs ? `${relativeTime(dueAt, nowMs).replace(/ ago$/, "")} late` : relativeTime(dueAt, nowMs);
}

/**
 * One line per unit: what is due next and how marks stand. Everything else (the next few
 * deadlines, what changed, marks) opens under the row, one unit at a time.
 */
export const UnitsList = React.memo(function UnitsList({ data, editing = false }: { data: PanelBootstrap; editing?: boolean }) {
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const fit = useFit();
  const xs = fit === "xs";
  // The next deadline needs the room of a Wide widget; the container query covers the page
  // outside the Overview, where there is no fit.
  const showNext = atLeast(fit, "m");

  const byCourse = React.useMemo(() => {
    const gradesByCourse = new Map<string, (typeof data.grades)[number][]>();
    for (const g of data.grades) {
      if (!g.course || g.percent === null) continue;
      const list = gradesByCourse.get(g.course);
      if (list) list.push(g);
      else gradesByCourse.set(g.course, [g]);
    }
    const deadlinesByCourse = new Map<string, (typeof data.deadlines)[number][]>();
    for (const d of data.deadlines) {
      if (!d.course || d.handedIn || !d.dueAt) continue;
      const list = deadlinesByCourse.get(d.course);
      if (list) list.push(d);
      else deadlinesByCourse.set(d.course, [d]);
    }
    const changesByCourse = new Map<string, (typeof data.changes)[number][]>();
    for (const c of data.changes) {
      if (!c.course) continue;
      const list = changesByCourse.get(c.course);
      if (list) {
        if (list.length < 3) list.push(c);
      } else {
        changesByCourse.set(c.course, [c]);
      }
    }
    const out = new Map<
      string,
      {
        avg: number | null;
        graded: number;
        latestGrade: (typeof data.grades)[number] | null;
        upcoming: (typeof data.deadlines)[number][];
        changes: (typeof data.changes)[number][];
      }
    >();
    for (const unit of data.units) {
      const grades = gradesByCourse.get(unit.code) ?? [];
      const avg = grades.length ? Math.round(grades.reduce((sum, g) => sum + (g.percent ?? 0), 0) / grades.length) : null;
      let latestGrade: (typeof data.grades)[number] | null = null;
      let latestMs = -Infinity;
      for (const g of grades) {
        const ms = Date.parse(g.updatedAt);
        if (ms > latestMs) {
          latestMs = ms;
          latestGrade = g;
        }
      }
      const upcoming = [...(deadlinesByCourse.get(unit.code) ?? [])]
        .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))
        .slice(0, 4);
      const changes = changesByCourse.get(unit.code) ?? [];
      out.set(unit.code, { avg, graded: grades.length, latestGrade, upcoming, changes });
    }
    return out;
  }, [data]);

  return (
    <div {...stylex.props(widget.root, editing && widget.dim)}>
      <div {...stylex.props(widget.head)}>
        <div {...stylex.props(widget.titleRow)}>
          <h2 {...stylex.props(widget.title)}>Units</h2>
          {data.units[0]?.term ? <span {...stylex.props(widget.meta)}>{data.units[0].term}</span> : null}
        </div>
        <Link href="/panel/units/" {...stylex.props(ui.moreLink)}>
          <span>All units</span>
          <ArrowRight size={12} strokeWidth={1.7} />
        </Link>
      </div>

      <div {...stylex.props(widget.body)}>
      {data.units.length === 0 ? (
        <p {...stylex.props(s.empty)}>Your units appear after the first sync.</p>
      ) : (
        <Accordion.Root {...stylex.props(s.list)}>
          {data.units.map((unit) => {
            const stats = byCourse.get(unit.code);
            const next = unit.nextDue;
            const st = next ? dueStatus(next.dueAt, next.handedIn, nowMs) : "done";
            const upcoming = stats?.upcoming ?? [];
            const changes = stats?.changes ?? [];
            return (
              <Accordion.Item
                key={unit.code}
                value={unit.code}
                className={(state) => stylex.props(s.item, state.open && s.itemOpen).className ?? ""}
              >
                <Accordion.Header {...stylex.props(s.header)}>
                  <Accordion.Trigger
                    className={(state) => stylex.props(s.trigger, showNext && s.triggerWide, xs && s.triggerXs, state.open && s.triggerOpen).className ?? ""}
                  >
                    {xs ? (
                      <span {...stylex.props(s.stack)}>
                        <span {...stylex.props(s.code)}>{unit.code}</span>
                        <span {...stylex.props(s.name)}>{unit.shortName || unit.title}</span>
                      </span>
                    ) : (
                      <>
                        <span {...stylex.props(s.code)}>{unit.code}</span>
                        <span {...stylex.props(s.name)}>{unit.shortName || unit.title}</span>
                      </>
                    )}
                    <span {...stylex.props(s.next, showNext && s.nextOn, xs && s.gone)}>
                      {next ? (
                        <>
                          <StatusRing status={st} size={13} />
                          <span {...stylex.props(s.nextTitle)}>{next.title}</span>
                          <span {...stylex.props(s.when, st === "overdue" && s.late)}>{dueLabel(next.dueAt!, nowMs)}</span>
                        </>
                      ) : (
                        <span {...stylex.props(s.quiet)}>Nothing due soon</span>
                      )}
                    </span>
                    <span {...stylex.props(s.avg)} title="Average of marks released so far">
                      {stats?.avg != null ? `avg ${stats.avg}%` : <span {...stylex.props(s.quiet)}>No marks</span>}
                    </span>
                    <ChevronDown size={15} aria-hidden="true" data-chevron="" {...stylex.props(s.chevron, showNext && s.chevronOn, xs && s.gone)} />
                  </Accordion.Trigger>
                </Accordion.Header>
                <Accordion.Panel
                  className={(state) =>
                    stylex.props(s.panel, (state.transitionStatus === "starting" || state.transitionStatus === "ending") && s.panelClosed)
                      .className ?? ""
                  }
                >
                  <div {...stylex.props(s.panelBody, showNext && s.panelWide)}>
                    <section {...stylex.props(s.section)}>
                      <h3 {...stylex.props(s.sectionTitle)}>Coming up</h3>
                      {upcoming.length === 0 ? (
                        <p {...stylex.props(s.textQuiet)}>Nothing open.</p>
                      ) : (
                        <ul {...stylex.props(s.rows)}>
                          {upcoming.map((d) => (
                            <li key={`${d.source}:${d.itemId}`} {...stylex.props(s.row)}>
                              <span {...stylex.props(s.block)}>{d.title}</span>
                              <span {...stylex.props(s.when)}>{formatIn(d.dueAt!, zone, { weekday: "short", day: "numeric", month: "short" })}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                    <section {...stylex.props(s.section)}>
                      <h3 {...stylex.props(s.sectionTitle)}>Latest</h3>
                      {changes.length === 0 ? (
                        <p {...stylex.props(s.textQuiet)}>No recent changes.</p>
                      ) : (
                        <ul {...stylex.props(s.rows)}>
                          {changes.map((c) => (
                            <li key={c.seq} {...stylex.props(s.text)}>
                              <span {...stylex.props(s.block)}>{c.title}</span>
                              <span {...stylex.props(s.block, s.sub)}>{describeChange(c, zone)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                    <section {...stylex.props(s.section)}>
                      <h3 {...stylex.props(s.sectionTitle)}>Marks</h3>
                      {stats && stats.graded > 0 ? (
                        <p {...stylex.props(s.text)}>
                          <span {...stylex.props(s.num)}>{stats.avg}%</span> average over <span {...stylex.props(s.num)}>{stats.graded}</span> marked
                          {stats.latestGrade ? (
                            <span {...stylex.props(s.block, s.sub)} style={{ marginTop: 4 }}>
                              Latest: {stats.latestGrade.title} · {stats.latestGrade.grade ?? `${stats.latestGrade.percent}%`}
                            </span>
                          ) : null}
                        </p>
                      ) : (
                        <p {...stylex.props(s.textQuiet)}>No marks released yet.</p>
                      )}
                      <Link
                        href={`/panel/units/?code=${encodeURIComponent(unit.code)}`}
                        onPointerEnter={() => prefetchJson(`/panel/api/unit/${encodeURIComponent(unit.code)}`)}
                        onFocus={() => prefetchJson(`/panel/api/unit/${encodeURIComponent(unit.code)}`)}
                        {...stylex.props(s.open)}
                      >
                        Open {unit.code}
                        <ArrowRight size={13} />
                      </Link>
                    </section>
                  </div>
                </Accordion.Panel>
              </Accordion.Item>
            );
          })}
        </Accordion.Root>
      )}
      </div>
    </div>
  );
});
