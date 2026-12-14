"use client";

import React, { useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { AlertCircle, Search } from "lucide-react";
import { ActivityChart } from "@/components/ActivityChart";
import { SourceDot } from "@/components/BrandMark";
import { ClientBadge } from "@/components/ClientLogo";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { formatIn, dayKey, shortAgo } from "@/lib/date";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, text, leading } from "@/styles/tokens.stylex";
import type { SerializedActivity } from "@/types";

const SPLIT_BREAK = "@media (max-width: 960px)";

// What a tool call did, in the words a student would use. The tool's own name stays one click
// away under Details, for anyone debugging a client.
const TOOL_SAYS: Record<string, string> = {
  // Names before the door was cut to ten tools (#64) stay for older activity rows.
  status: "checked what's due and what's new",
  upcoming: "read your upcoming deadlines",
  changes_since: "read what changed in your units",
  course: "read a unit",
  search_items: "searched your units",
  label_items: "filed unit items",
  get_briefs: "read your briefs",
  ack_briefs: "marked briefs as read",
  write_brief: "wrote you a brief",
  get_plan: "read your plan",
  save_plan: "updated your plan",
  get_memory: "read its memory of you",
  memory_search: "searched its memory",
  memory: "used its memory of you",
  search: "searched your units and its memory",
  plan: "read or updated your plan",
  briefs: "used your briefs",
  notes: "used your notes",
  settings: "checked your settings",
  remember: "saved something to memory",
  run_playbook: "ran a playbook",
  life: "read your timetable",
};

const ACTION_SAYS: Record<string, string> = {
  "deadline.mark": "marked a deadline",
  "suggestion.accept": "kept a suggestion",
  "suggestion.reject": "turned down a suggestion",
};

const STORE_SAYS: Record<string, string> = {
  user: "edited your profile",
  corrections: "edited Rules",
  notes: "edited Notes",
  term: "edited Units",
};

function says(e: SerializedActivity): string {
  if (e.kind === "tool") return TOOL_SAYS[e.name] ?? `used ${e.name.replace(/_/g, " ")}`;
  if (e.kind === "memory") return STORE_SAYS[e.name] ?? "edited memory";
  if (e.kind === "action") return ACTION_SAYS[e.name] ?? e.name.replace(/[._]/g, " ");
  return e.name;
}

/** One line of the feed: a single entry, or a run of syncs folded into one. */
type Line =
  | { type: "one"; entry: SerializedActivity }
  | { type: "syncs"; id: number; at: string; first: string; entries: SerializedActivity[] };

// Hourly syncs are most of the log and say the same thing each time. Fold every run of
// successful syncs into one line, and keep each failed sync on its own so it stays visible.
function fold(entries: SerializedActivity[]): Line[] {
  const out: Line[] = [];
  for (const e of entries) {
    const prev = out[out.length - 1];
    if (e.kind === "sync" && e.status === "ok") {
      if (prev?.type === "syncs") {
        prev.entries.push(e);
        prev.first = e.at;
        continue;
      }
      out.push({ type: "syncs", id: e.id, at: e.at, first: e.at, entries: [e] });
      continue;
    }
    out.push({ type: "one", entry: e });
  }
  return out;
}

const s = stylex.create({
  summary: {
    margin: 0,
    marginBottom: 22,
    fontSize: text.body,
    lineHeight: leading.prose,
    color: colors.muted,
    maxWidth: 760,
  },
  strong: { color: colors.fg, fontWeight: 500, fontVariantNumeric: "tabular-nums" },
  bad: { color: colors.dangerText, fontWeight: 500 },
  clients: { display: "inline-flex", alignItems: "center", gap: 4, verticalAlign: "-3px", marginLeft: 4 },
  weekGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 3fr) minmax(0, 2fr)",
      [SPLIT_BREAK]: "minmax(0, 1fr)",
    },
    columnGap: 48,
    rowGap: 28,
    marginBottom: 36,
  },
  rankList: { listStyle: "none", margin: 0, padding: 0 },
  rankRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    paddingTop: 7,
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    fontSize: text.small,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
    marginBottom: 6,
  },
  day: {
    marginTop: 22,
    marginBottom: 2,
    paddingBottom: 6,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  list: { listStyle: "none", margin: 0, padding: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingTop: 6,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    fontSize: text.body,
  },
  rowText: { flex: 1, minWidth: 0 },
  who: { fontWeight: 500 },
  tech: {
    fontFamily: fonts.mono,
    fontSize: text.caption,
    color: colors.faint,
    whiteSpace: "nowrap",
  },
  err: { display: "block", fontSize: text.caption, color: colors.dangerText, marginTop: 2 },
  when: { flexShrink: 0, fontSize: text.caption, color: colors.muted, fontVariantNumeric: "tabular-nums", minWidth: 40, textAlign: "right" },
  syncIcon: { display: "inline-flex", gap: 4, alignItems: "center", verticalAlign: "top" },
});

export default function ActivityPage() {
  const { data } = usePanelData();
  const [kind, setKind] = useState<"" | "tool" | "sync" | "memory" | "action">("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [details, setDetails] = useState(false);
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.activity.entries.filter((e) => {
      if (kind && e.kind !== kind) return false;
      if (errorsOnly && e.status === "ok") return false;
      if (needle && !`${e.actorName} ${says(e)} ${e.name} ${e.sourceName ?? ""} ${e.status}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [data, errorsOnly, kind, q]);

  const idByName = useMemo(
    () => new Map((data?.activity.entries ?? []).map((e) => [e.actorName.toLowerCase(), e.actorId])),
    [data],
  );

  const tz = data?.meta.timezone ?? "Australia/Melbourne";
  const nowIso = data?.meta.now ?? "";
  const groups = useMemo(() => {
    if (!nowIso) return [];
    const nowMs = Date.parse(nowIso);
    const todayKey = dayKey(nowIso, tz);
    const yesterdayKey = dayKey(new Date(nowMs - 86_400_000).toISOString(), tz);
    const dayLabel = (iso: string) => {
      const k = dayKey(iso, tz);
      if (k === todayKey) return "Today";
      if (k === yesterdayKey) return "Yesterday";
      return formatIn(iso, tz, { weekday: "long", day: "numeric", month: "short" });
    };
    const lines = fold(filtered);
    const out: Array<{ label: string; lines: Line[] }> = [];
    for (const line of lines) {
      const at = line.type === "one" ? line.entry.at : line.at;
      const label = dayLabel(at);
      const g = out[out.length - 1];
      if (g && g.label === label) g.lines.push(line);
      else out.push({ label, lines: [line] });
    }
    return out;
  }, [filtered, nowIso, tz]);

  if (!data) return null;
  const { stats } = data.activity;
  const topTools = stats.topTools7d ?? [];
  const clients7d = stats.clients7d ?? [];
  const nowMs = Date.parse(data.meta.now);

  return (
    <PageFrame title="Activity" subtitle="What your agents and Unicorn did, newest first" wide>
      <p {...stylex.props(s.summary)}>
        In the last 24 hours your agents made <span {...stylex.props(s.strong)}>{stats.toolCalls24h}</span> request
        {stats.toolCalls24h === 1 ? "" : "s"} and Unicorn synced <span {...stylex.props(s.strong)}>{stats.syncs24h}</span> time
        {stats.syncs24h === 1 ? "" : "s"}.{" "}
        {stats.errors24h > 0 ? (
          <button type="button" onClick={() => setErrorsOnly(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)} style={{ display: "inline-flex", verticalAlign: "baseline" }}>
            <span {...stylex.props(s.bad)}>
              {stats.errors24h} failed. Show them
            </span>
          </button>
        ) : (
          "Nothing failed."
        )}{" "}
        {clients7d.length > 0 ? (
          <span style={{ display: "inline-block" }}>
            This week: <span {...stylex.props(s.strong)}>{clients7d.map((c) => c.actor).join(", ")}</span>
            <span {...stylex.props(s.clients)} aria-hidden>
              {clients7d.map((c) => (
                <ClientBadge key={c.actor} actorId={idByName.get(c.actor.toLowerCase()) ?? c.actor} name={c.actor} size="sm" />
              ))}
            </span>
          </span>
        ) : (
          "No agent has connected this week."
        )}
      </p>

      <div {...stylex.props(s.weekGrid)}>
        <section aria-label="Requests in the last 7 days">
          <header {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>Requests, last 7 days</h2>
          </header>
          <div style={{ paddingTop: 12 }}>
            <ActivityChart days={stats.daily7d} />
          </div>
        </section>
        <section aria-label="What agents asked for most">
          <header {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>Asked for most</h2>
          </header>
          {topTools.length === 0 ? (
            <p {...stylex.props(ui.muted, ui.small)}>Nothing yet. Connect an agent and ask it what’s due.</p>
          ) : (
            <ul {...stylex.props(s.rankList)}>
              {topTools.slice(0, 6).map((t) => (
                <li key={t.name} {...stylex.props(s.rankRow)} title={t.name}>
                  <span style={{ flex: 1, minWidth: 0 }} {...stylex.props(ui.truncate)}>
                    {(TOOL_SAYS[t.name] ?? t.name).replace(/^./, (c) => c.toUpperCase())}
                  </span>
                  <span {...stylex.props(ui.muted, ui.tabular)}>{t.calls}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div {...stylex.props(s.toolbar)}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <SegmentedControl
            layoutKey="act-kind"
            value={kind}
            onChange={setKind}
            ariaLabel="Show"
            options={[
              { value: "", label: "Everything" },
              { value: "tool", label: "Agents" },
              { value: "memory", label: "Memory" },
              { value: "action", label: "You" },
              { value: "sync", label: "Syncs" },
            ]}
          />
          <button type="button" aria-pressed={errorsOnly} onClick={() => setErrorsOnly((v) => !v)} {...stylex.props(ui.btn, errorsOnly ? undefined : ui.btnGhost, ui.btnSm)}>
            <AlertCircle size={13} />
            <span>Only failures</span>
          </button>
          <button type="button" aria-pressed={details} onClick={() => setDetails((v) => !v)} {...stylex.props(ui.btn, details ? undefined : ui.btnGhost, ui.btnSm)} title="Show tool names and timings">
            Details
          </button>
        </div>
        <div style={{ position: "relative", width: 220 }}>
          <Search size={14} style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55, pointerEvents: "none" }} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter, e.g. Claude or memory"
            aria-label="Filter activity"
            {...stylex.props(ui.input)}
            style={{ paddingLeft: 30, height: 30 }}
          />
        </div>
      </div>

      {groups.length === 0 ? (
        <div {...stylex.props(ui.empty)}>
          <span>{errorsOnly ? "Nothing failed." : q ? `Nothing matches “${q.trim()}”.` : "Nothing here yet."}</span>
          {errorsOnly || q || kind ? (
            <button
              type="button"
              onClick={() => {
                setErrorsOnly(false);
                setQ("");
                setKind("");
              }}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              Show everything
            </button>
          ) : null}
        </div>
      ) : (
        groups.map((g) => {
          const rowProps = stylex.props(s.row);
          const rowCls = `${rowProps.className ?? ""} unicorn-cv-row`;
          return (
          <section key={g.label} aria-label={g.label}>
            <h2 {...stylex.props(s.day)}>{g.label}</h2>
            <ul {...stylex.props(s.list)}>
              {g.lines.map((line) => {
                if (line.type === "syncs") {
                  const sources = [...new Map(line.entries.map((e) => [e.sourceName ?? e.name, e.sourceHue])).entries()];
                  const runs = Math.ceil(line.entries.length / Math.max(sources.length, 1));
                  return (
                    <li key={`s${line.id}`} {...rowProps} className={rowCls}>
                      <ClientBadge actorId={line.entries[0]!.actorId} name="Unicorn" size="sm" />
                      <span {...stylex.props(s.rowText)}>
                        Synced{" "}
                        {sources.map(([name, hue], i) => (
                          <React.Fragment key={name}>
                            {i > 0 ? (i === sources.length - 1 ? " and " : ", ") : null}
                            <span {...stylex.props(s.syncIcon)}>
                              {hue ? <SourceDot hue={hue} size={6} /> : null}
                              {name}
                            </span>
                          </React.Fragment>
                        ))}
                        {runs > 1 ? <span {...stylex.props(ui.muted)}> · {runs} times since {formatIn(line.first, tz, { hour: "numeric", minute: "2-digit" })}</span> : null}
                      </span>
                      <span {...stylex.props(s.when)}>{shortAgo(line.at, nowMs)}</span>
                    </li>
                  );
                }
                const e = line.entry;
                const failed = e.status !== "ok";
                const message = typeof e.detail?.error === "string" ? e.detail.error : null;
                return (
                  <li key={e.id} {...rowProps} className={rowCls}>
                    <ClientBadge actorId={e.actorId} name={e.actorName} size="sm" />
                    <span {...stylex.props(s.rowText)}>
                      {e.kind === "sync" ? (
                        <>
                          <span {...stylex.props(s.bad)}>{e.sourceName ?? e.name} didn’t sync</span>
                        </>
                      ) : (
                        <>
                          <span {...stylex.props(s.who)}>{e.actorName}</span> {says(e)}
                          {failed ? <span {...stylex.props(s.bad)}>, and it failed</span> : null}
                        </>
                      )}
                      {failed && message ? <span {...stylex.props(s.err)}>{message}</span> : null}
                    </span>
                    {details ? (
                      <span {...stylex.props(s.tech)}>
                        {e.name}
                        {e.durationMs !== null ? ` · ${e.durationMs} ms` : ""}
                      </span>
                    ) : null}
                    <span {...stylex.props(s.when)} title={formatIn(e.at, tz, { dateStyle: "medium", timeStyle: "short" })}>
                      {shortAgo(e.at, nowMs)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
          );
        })
      )}
    </PageFrame>
  );
}
