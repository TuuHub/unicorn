"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { CheckCircle2, Sparkles } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { SerializedGrade } from "@/types";

const s = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(400px, 100%), 1fr))",
    columnGap: 44,
    rowGap: 28,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 10,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  rowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  unmarked: {
    opacity: 0.65,
  },
  feedback: {
    marginTop: 2,
    fontSize: text.caption,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  scoreCol: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    fontVariantNumeric: "tabular-nums",
  },
});

export default function GradesPage() {
  const { data } = usePanelData();

  const grouped = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, SerializedGrade[]>();
    for (const g of data.grades) {
      const code = g.course ?? "Other";
      const list = map.get(code);
      if (list) list.push(g);
      else map.set(code, [g]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, list]) => {
        const sorted = [...list].sort((a, b) => a.order - b.order);
        const marked = sorted.filter((g) => g.grade);
        const percents = marked.map((g) => g.percent).filter((p): p is number => p !== null);
        const avg = percents.length ? Math.round(percents.reduce((sum, v) => sum + v, 0) / percents.length) : null;
        return { code, list: sorted, markedCount: marked.length, avg };
      });
  }, [data]);

  if (!data) return null;

  return (
    <PageFrame
      title="Grades"
      subtitle={`${data.meta.gradeScaleName} scale`}
      wide
      actions={
        <Link href="/panel/changes/?type=grades" {...stylex.props(ui.btn, ui.btnSecondary)}>
          <Sparkles size={13} strokeWidth={1.7} />
          <span>Grade changes</span>
        </Link>
      }
    >
      {grouped.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <CheckCircle2 size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>No grades yet. Connect Moodle on Sources; they show up after the next sync.</span>
          </div>
        </section>
      ) : (
        <div {...stylex.props(s.grid)}>
          {grouped.map(({ code, list, markedCount, avg }) => (
            <section key={code} {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHeadRow)}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Link href={`/panel/units/?code=${encodeURIComponent(code)}`} {...stylex.props(ui.badge, ui.badgeCourse)}>
                    {code}
                  </Link>
                  {avg !== null ? (
                    <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                      avg {avg}%
                    </span>
                  ) : null}
                </div>
                <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                  {markedCount} of {list.length} marked
                </span>
              </div>
              <div {...stylex.props(ui.cardBody)}>
                {list.map((row, idx) => (
                  <div key={row.itemId} {...stylex.props(s.row, idx === 0 && s.rowFirst, !row.grade && s.unmarked)}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {row.href ? (
                        <Link href={row.href} {...stylex.props(ui.truncate)} style={{ display: "block", fontWeight: 500 }}>
                          {row.title}
                        </Link>
                      ) : row.url ? (
                        <a href={row.url} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.truncate)} style={{ display: "block", fontWeight: 500 }}>
                          {row.title}
                        </a>
                      ) : (
                        <div {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                          {row.title}
                        </div>
                      )}
                      {row.feedback ? <div {...stylex.props(s.feedback)}>{row.feedback}</div> : null}
                    </div>
                    <div {...stylex.props(s.scoreCol)}>
                      {row.grade ? (
                        <>
                          <strong title={row.range ? `${row.grade} of ${row.range}` : row.grade}>
                            {row.percent !== null ? `${row.percent}%` : row.grade}
                          </strong>
                          {row.band ? (
                            <span
                              {...stylex.props(
                                ui.badge,
                                row.band.tier <= 2
                                  ? ui.badgeOk
                                  : row.band.tier === 4
                                    ? ui.badgeWarn
                                    : row.band.tier === 5
                                      ? ui.badgeDanger
                                      : undefined,
                              )}
                            >
                              {row.band.label}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span {...stylex.props(ui.muted, ui.small)}>Not marked</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </PageFrame>
  );
}
