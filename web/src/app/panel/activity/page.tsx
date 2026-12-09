"use client";

import React, { useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Activity, AlertCircle, Search } from "lucide-react";
import { ActivityChart } from "@/components/ActivityChart";
import { ClientBadge, SourceDot } from "@/components/BrandMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { shortAgo } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";

const SPLIT_BREAK = "@media (max-width: 960px)";

const s = stylex.create({
  statsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(180px, 100%), 1fr))",
    gap: 12,
    marginBottom: 16,
  },
  stat: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    padding: 14,
  },
  statLabel: {
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.muted,
  },
  statVal: {
    marginTop: 6,
    fontSize: 23,
    lineHeight: "30px",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariantNumeric: "tabular-nums",
  },
  weekGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 3fr) minmax(0, 2fr)",
      [SPLIT_BREAK]: "minmax(0, 1fr)",
    },
    gap: 14,
    marginBottom: 16,
  },
  rankList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 5,
  },
  rankRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 10,
    height: 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.md,
    overflow: "hidden",
    fontSize: 12.5,
  },
  rankBar: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.control,
    borderRadius: radii.md,
    zIndex: 0,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
    marginBottom: 14,
  },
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
  td: {
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 14,
    paddingRight: 14,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    verticalAlign: "middle",
  },
});

export default function ActivityPage() {
  const { data } = usePanel();
  const [kind, setKind] = useState<"" | "tool" | "sync" | "memory">("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.activity.entries.filter((e) => {
      if (kind && e.kind !== kind) return false;
      if (errorsOnly && e.status === "ok") return false;
      if (needle && !`${e.actorName} ${e.name} ${e.kind} ${e.status}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [data, errorsOnly, kind, q]);

  if (!data) return null;
  const { stats } = data.activity;
  const topTools = stats.topTools7d ?? [];
  const clients7d = stats.clients7d ?? [];
  const nowMs = Date.parse(data.meta.now);
  const maxTool = Math.max(...topTools.map((t) => t.calls), 1);

  return (
    <PageFrame title="Activity" subtitle="Tool calls, memory edits and syncs" wide>
      <div {...stylex.props(s.statsGrid)}>
        <div {...stylex.props(s.stat)}>
          <div {...stylex.props(s.statLabel)}>Agent calls · 24h</div>
          <div {...stylex.props(s.statVal)}>{stats.toolCalls24h}</div>
        </div>
        <div {...stylex.props(s.stat)}>
          <div {...stylex.props(s.statLabel)}>Syncs · 24h</div>
          <div {...stylex.props(s.statVal)}>{stats.syncs24h}</div>
        </div>
        <div {...stylex.props(s.stat)}>
          <div {...stylex.props(s.statLabel)}>Errors · 24h</div>
          <div {...stylex.props(s.statVal, stats.errors24h > 0 && ui.dangerText)}>
            {stats.errors24h}
          </div>
        </div>
        <div {...stylex.props(s.stat)}>
          <div {...stylex.props(s.statLabel)}>Active clients · 7d</div>
          <div {...stylex.props(s.statVal)}>{clients7d.length}</div>
        </div>
      </div>

      <div {...stylex.props(s.weekGrid)}>
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>Calls · last 7 days</h2>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            <ActivityChart days={stats.daily7d} />
          </div>
        </section>

        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>Top tools</h2>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            {topTools.length === 0 ? (
              <div {...stylex.props(ui.empty)}>No tool calls yet.</div>
            ) : (
              <ul {...stylex.props(s.rankList)}>
                {topTools.slice(0, 6).map((t) => (
                  <li key={t.name} {...stylex.props(s.rankRow)}>
                    <span {...stylex.props(s.rankBar)} style={{ width: `${(t.calls / maxTool) * 100}%` }} />
                    <span {...stylex.props(ui.mono, ui.truncate)} style={{ position: "relative", flex: 1 }}>
                      {t.name}
                    </span>
                    <span {...stylex.props(ui.tabular)} style={{ position: "relative", fontWeight: 550 }}>
                      {t.calls}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <div {...stylex.props(s.toolbar)}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <SegmentedControl
            layoutKey="act-kind"
            value={kind}
            onChange={setKind}
            ariaLabel="Filter activity kind"
            options={[
              { value: "", label: "All" },
              { value: "tool", label: "Tools" },
              { value: "sync", label: "Sync" },
              { value: "memory", label: "Memory" },
            ]}
          />
          <button
            type="button"
            aria-pressed={errorsOnly}
            onClick={() => setErrorsOnly((v) => !v)}
            {...stylex.props(ui.btn, errorsOnly ? undefined : ui.btnSecondary, ui.btnSm)}
          >
            <AlertCircle size={13} />
            <span>Errors only</span>
          </button>
        </div>

        <div style={{ position: "relative", width: 220 }}>
          <Search size={14} style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55, pointerEvents: "none" }} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter activity…"
            aria-label="Filter activity"
            {...stylex.props(ui.input)}
            style={{ paddingLeft: 30, height: 30 }}
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <Activity size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>No matching activity.</span>
          </div>
        </section>
      ) : (
        <div {...stylex.props(s.tableWrap)}>
          <table {...stylex.props(s.table)}>
            <thead>
              <tr>
                <th {...stylex.props(s.th)}>Who</th>
                <th {...stylex.props(s.th)}>Action</th>
                <th {...stylex.props(s.th)}>Status</th>
                <th {...stylex.props(s.th)} style={{ textAlign: "right" }}>Time</th>
                <th {...stylex.props(s.th)} style={{ textAlign: "right" }}>When</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <tr key={entry.id}>
                  <td {...stylex.props(s.td)}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <ClientBadge actorId={entry.actorId} name={entry.actorName} size="sm" />
                      <span>{entry.actorName}</span>
                    </span>
                  </td>
                  <td {...stylex.props(s.td)}>
                    {entry.kind === "sync" && entry.sourceHue ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                        <SourceDot hue={entry.sourceHue} size={7} />
                        <span>{entry.sourceName ?? entry.name}</span>
                      </span>
                    ) : (
                      <code {...stylex.props(ui.mono)} style={{ fontSize: 12.5 }}>
                        {entry.name}
                      </code>
                    )}
                  </td>
                  <td {...stylex.props(s.td)}>
                    {entry.status === "ok" ? (
                      <span {...stylex.props(ui.muted, ui.small)}>ok</span>
                    ) : (
                      <span {...stylex.props(ui.badge, ui.badgeDanger)}>{entry.status}</span>
                    )}
                  </td>
                  <td {...stylex.props(s.td, ui.muted, ui.tabular)} style={{ textAlign: "right" }}>
                    {entry.durationMs !== null ? `${entry.durationMs}ms` : "—"}
                  </td>
                  <td {...stylex.props(s.td, ui.muted, ui.tabular)} style={{ textAlign: "right" }}>
                    {shortAgo(entry.at, nowMs)}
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
