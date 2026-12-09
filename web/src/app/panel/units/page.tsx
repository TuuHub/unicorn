"use client";

import React, { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { GraduationCap, Search } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { PageFrame } from "@/components/Shell";
import { UnitDetail } from "@/components/units/UnitDetail";
import { relativeTime } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";

const SPLIT_BREAK = "@media (max-width: 1020px)";

const s = stylex.create({
  tableWrap: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    overflowX: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "separate",
    borderSpacing: 0,
    fontSize: 13.5,
  },
  th: {
    textAlign: "left",
    fontWeight: 500,
    color: colors.muted,
    fontSize: 12,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 14,
    paddingRight: 14,
    whiteSpace: "nowrap",
  },
  tr: {
    cursor: "pointer",
  },
  td: {
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 14,
    paddingRight: 14,
    backgroundColor: {
      default: colors.surface,
      ":hover": colors.surface2,
    },
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    verticalAlign: "middle",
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
    fontSize: 12,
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
    fontSize: 11.5,
    fontWeight: 500,
  },
});

function UnitsContent() {
  const params = useSearchParams();
  const router = useRouter();
  const { data } = usePanel();
  const [filter, setFilter] = useState("");
  const activeCode = params.get("code");

  if (activeCode) return <UnitDetail code={activeCode} />;
  if (!data) return null;

  const term = data.units.find((u) => u.term)?.term;
  const q = filter.trim().toLowerCase();
  const rows = data.units.filter((u) => !q || `${u.code} ${u.shortName} ${u.title ?? ""}`.toLowerCase().includes(q));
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
                <th {...stylex.props(s.th)}>Sources</th>
                <th {...stylex.props(s.th)} style={{ textAlign: "right" }}>Items</th>
                <th {...stylex.props(s.th)} style={{ textAlign: "right" }}>Changed · 7d</th>
                <th {...stylex.props(s.th)} style={{ textAlign: "right" }}>Due · 30d</th>
                <th {...stylex.props(s.th)}>Next deadline</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr
                  key={u.code}
                  onClick={() => router.push(`/panel/units/?code=${encodeURIComponent(u.code)}`)}
                  {...stylex.props(s.tr)}
                >
                  <td {...stylex.props(s.td)}>
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      <strong style={{ fontWeight: 600 }}>{u.code}</strong>
                      {u.shortName ? <span {...stylex.props(ui.muted, ui.small)}>{u.shortName}</span> : null}
                    </div>
                  </td>
                  <td {...stylex.props(s.td)}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {u.sources.map((src) => (
                        <span key={src.id} {...stylex.props(ui.badge)}>
                          <SourceDot hue={src.hue} size={6} />
                          {src.name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td {...stylex.props(s.td, ui.muted, ui.tabular)} style={{ textAlign: "right" }}>
                    {u.itemCount}
                  </td>
                  <td {...stylex.props(s.td, ui.muted, ui.tabular)} style={{ textAlign: "right" }}>
                    {u.changed7d}
                  </td>
                  <td {...stylex.props(s.td, ui.muted, ui.tabular)} style={{ textAlign: "right" }}>
                    {u.due30d}
                  </td>
                  <td {...stylex.props(s.td)}>
                    {u.nextDue ? (
                      <div style={{ display: "flex", flexDirection: "column", maxWidth: 260 }}>
                        <span {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                          {u.nextDue.title}
                        </span>
                        <span {...stylex.props(ui.muted, ui.small)}>
                          {u.nextDue.dueAt ? relativeTime(u.nextDue.dueAt, nowMs) : ""}
                        </span>
                      </div>
                    ) : (
                      <span {...stylex.props(ui.muted, ui.small)}>None</span>
                    )}
                  </td>
                </tr>
              ))}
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
