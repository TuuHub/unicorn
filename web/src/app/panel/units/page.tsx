"use client";

import React, { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight, GraduationCap, Search } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { PageFrame } from "@/components/Shell";
import { UnitDetail } from "@/components/units/UnitDetail";
import { relativeTime } from "@/lib/date";
import { prefetchJson } from "@/lib/query-cache";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text } from "@/styles/tokens.stylex";

const SPLIT_BREAK = "@media (max-width: 1020px)";

const s = stylex.create({
  // Open table: rows sit on the page with hairlines, like every other list in the panel.
  tableWrap: {
    overflowX: "auto",
    marginInline: -8,
  },
  table: {
    width: "100%",
    borderCollapse: "separate",
    borderSpacing: 0,
    fontSize: text.body,
  },
  th: {
    textAlign: "left",
    fontWeight: 500,
    color: colors.muted,
    fontSize: text.caption,
    paddingTop: 0,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    whiteSpace: "nowrap",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  tr: {
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
      ":focus-within": colors.control,
    },
  },
  td: {
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 8,
    paddingRight: 8,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    verticalAlign: "middle",
  },
  // The chevron is the signifier that a row opens the unit.
  open: {
    width: 24,
    paddingLeft: 0,
    color: colors.faint,
    textAlign: "right",
  },
  // A phone keeps the two columns a student reads; counts and sources are on the unit's page.
  wideOnly: {
    display: {
      default: "table-cell",
      "@media (max-width: 680px)": "none",
    },
  },
  unitLink: {
    display: "flex",
    flexDirection: "column",
    color: "inherit",
    textDecoration: "none",
    borderRadius: radii.xs,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: 2,
  },
  split: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1.55fr) minmax(280px, 1fr)",
      [SPLIT_BREAK]: "minmax(0, 1fr)",
    },
    gap: 16,
    alignItems: "start",
  },
  col: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    minWidth: 0,
  },
  itemRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 9,
    paddingBottom: 9,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  itemRowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  moveSelect: {
    height: 26,
    maxWidth: 150,
    paddingLeft: 6,
    paddingRight: 6,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radii.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: colors.muted,
    fontSize: text.caption,
    cursor: "pointer",
  },
  srcRow: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    marginBottom: 14,
  },
  srcChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 22,
    paddingLeft: 7,
    paddingRight: 7,
    borderRadius: radii.xs,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    fontSize: text.caption,
    fontWeight: 500,
  },
});

function UnitsContent() {
  const params = useSearchParams();
  const router = useRouter();
  const { data } = usePanelData();
  const [filter, setFilter] = useState("");
  const activeCode = params.get("code");

  const rows = useMemo(() => {
    if (!data) return [];
    const q = filter.trim().toLowerCase();
    return data.units.filter((u) => !q || `${u.code} ${u.shortName} ${u.title ?? ""}`.toLowerCase().includes(q));
  }, [data, filter]);

  if (activeCode) return <UnitDetail key={activeCode} code={activeCode} />;
  if (!data) return null;

  const term = data.units.find((u) => u.term)?.term;
  const nowMs = Date.parse(data.meta.now);

  return (
    <PageFrame
      title="Units"
      subtitle={term || undefined}
      wide
      actions={
        <div style={{ position: "relative", width: 220 }}>
          <Search size={14} style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55, pointerEvents: "none" }} />
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter units…"
            aria-label="Filter units"
            {...stylex.props(ui.input)}
            style={{ paddingLeft: 30, height: 30 }}
          />
        </div>
      }
    >
      {rows.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <GraduationCap size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>{data.units.length === 0 ? "Units appear after the first sync." : "No matching units."}</span>
          </div>
        </section>
      ) : (
        <div {...stylex.props(s.tableWrap)}>
          <table {...stylex.props(s.table)}>
            <thead>
              <tr>
                <th {...stylex.props(s.th)}>Unit</th>
                <th {...stylex.props(s.th)}>Next deadline</th>
                <th {...stylex.props(s.th, s.wideOnly)} style={{ textAlign: "right" }}>Due in 30 days</th>
                <th {...stylex.props(s.th, s.wideOnly)} style={{ textAlign: "right" }}>New this week</th>
                <th {...stylex.props(s.th, s.wideOnly)}>From</th>
                <th {...stylex.props(s.th)} aria-hidden />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => {
                const href = `/panel/units/?code=${encodeURIComponent(u.code)}`;
                const prefetchUnit = () => prefetchJson(`/panel/api/unit/${encodeURIComponent(u.code)}`);
                return (
                  <tr key={u.code} onClick={() => router.push(href)} onPointerEnter={prefetchUnit} {...stylex.props(s.tr)}>
                    <td {...stylex.props(s.td)}>
                      <Link href={href} onFocus={prefetchUnit} onClick={(e) => e.stopPropagation()} {...stylex.props(s.unitLink)}>
                        <strong style={{ fontWeight: 600 }}>{u.code}</strong>
                        {u.shortName ? <span {...stylex.props(ui.muted, ui.small)}>{u.shortName}</span> : null}
                      </Link>
                    </td>
                    <td {...stylex.props(s.td)}>
                      {u.nextDue ? (
                        <div style={{ display: "flex", flexDirection: "column", maxWidth: 300 }}>
                          <span {...stylex.props(ui.truncate)} title={u.nextDue.title}>
                            {u.nextDue.title}
                          </span>
                          {u.nextDue.dueAt && Date.parse(u.nextDue.dueAt) < nowMs ? (
                            <span {...stylex.props(ui.small, ui.dangerText)}>Overdue by {relativeTime(u.nextDue.dueAt, nowMs).replace(/ ago$/, "")}</span>
                          ) : (
                            <span {...stylex.props(ui.muted, ui.small)}>{u.nextDue.dueAt ? relativeTime(u.nextDue.dueAt, nowMs) : ""}</span>
                          )}
                        </div>
                      ) : (
                        <span {...stylex.props(ui.muted, ui.small)}>Nothing due</span>
                      )}
                    </td>
                    <td {...stylex.props(s.td, ui.muted, ui.tabular, s.wideOnly)} style={{ textAlign: "right" }}>
                      {u.due30d}
                    </td>
                    <td {...stylex.props(s.td, ui.muted, ui.tabular, s.wideOnly)} style={{ textAlign: "right" }} title={`${u.itemCount} items in this unit`}>
                      {u.changed7d}
                    </td>
                    <td {...stylex.props(s.td, ui.muted, ui.small, s.wideOnly)}>
                      <span style={{ display: "inline-flex", gap: 10, flexWrap: "wrap" }}>
                        {u.sources.map((src) => (
                          <span key={src.id} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <SourceDot hue={src.hue} size={6} />
                            {src.name}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td {...stylex.props(s.td, s.open)} aria-hidden>
                      <ChevronRight size={15} strokeWidth={1.7} style={{ display: "block", marginLeft: "auto" }} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </PageFrame>
  );
}

export default function UnitsPage() {
  return (
    <Suspense fallback={null}>
      <UnitsContent />
    </Suspense>
  );
}
