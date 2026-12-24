"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { AlertCircle, ChevronRight, Paperclip, Search } from "lucide-react";
import { ClientBadge } from "@/components/ClientLogo";
import { Collapse } from "@/components/Collapse";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { actorName, bytes, otherFields, panelHref, postAgent, says, URL_PATTERN, writtenText } from "@/lib/agent";
import { dayKey, formatIn, shortAgo } from "@/lib/date";
import { invalidateQuery } from "@/lib/query-cache";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, leading, radii, text } from "@/styles/tokens.stylex";
import type { AgentLogEntry, AgentPayload } from "@/types";

// The same feed as the main panel's Activity page (app/panel/activity): a summary line, a toolbar,
// day headings and one line per thing the agent did. A line opens in place to show what the agent
// wrote and what came back.

const s = stylex.create({
  summary: { margin: 0, marginBottom: 22, fontSize: text.body, lineHeight: leading.prose, color: colors.muted, maxWidth: 760 },
  strong: { color: colors.fg, fontWeight: 500, fontVariantNumeric: "tabular-nums" },
  bad: { color: colors.dangerText, fontWeight: 500 },
  quiet: { color: colors.muted },
  clients: { display: "inline-flex", alignItems: "center", gap: 4, verticalAlign: "-3px", marginLeft: 4 },
  section: { marginBottom: 32 },
  count: { fontSize: text.caption, color: colors.muted, fontWeight: 500, fontVariantNumeric: "tabular-nums" },
  pending: {
    paddingTop: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  pendingLine: { display: "flex", alignItems: "center", gap: 10, minHeight: 28, fontSize: text.body },
  indent: { paddingLeft: 30 },
  ask: { margin: 0, fontSize: text.body, lineHeight: leading.prose, fontWeight: 500, color: colors.fg, maxWidth: 680 },
  term: { margin: 0, fontSize: text.small, lineHeight: leading.prose, color: colors.fg2, maxWidth: 680 },
  quote: {
    marginTop: 8,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  quoteTitle: { fontWeight: 600, fontSize: text.body, lineHeight: leading.body, color: colors.fg },
  quoteBody: { fontSize: text.body, lineHeight: leading.prose, color: colors.fg2, whiteSpace: "pre-wrap", wordBreak: "break-word" },
  file: { display: "flex", alignItems: "center", gap: 6, fontSize: text.small, lineHeight: leading.small, color: colors.fg2 },
  fields: { margin: 0, marginTop: 8, display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", columnGap: 12, rowGap: 2, fontSize: text.small, lineHeight: leading.small },
  fieldKey: { color: colors.muted },
  fieldValue: { margin: 0, color: colors.fg2, wordBreak: "break-word" },
  decide: { display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" },
  outcome: { fontSize: text.small, color: colors.muted },
  toolbar: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 6 },
  filters: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" },
  searchBox: { position: "relative", width: { default: 220, "@media (max-width: 780px)": "100%" } },
  searchIcon: { position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55, pointerEvents: "none" },
  day: {
    marginTop: 22,
    marginBottom: 2,
    paddingBottom: 6,
    fontSize: text.caption,
    lineHeight: leading.caption,
    fontWeight: 500,
    color: colors.muted,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  list: { listStyle: "none", margin: 0, padding: 0 },
  item: { borderBottomWidth: 1, borderBottomStyle: "solid", borderBottomColor: colors.separator },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    minHeight: 40,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontFamily: "inherit",
    fontSize: text.body,
    lineHeight: leading.body,
    color: colors.fg,
    cursor: "pointer",
  },
  rowText: { flex: 1, minWidth: 0 },
  who: { fontWeight: 500 },
  when: { flexShrink: 0, fontSize: text.caption, color: colors.muted, fontVariantNumeric: "tabular-nums", minWidth: 32, textAlign: "right" },
  chevron: { flexShrink: 0, color: colors.faint, transitionProperty: "transform", transitionDuration: "160ms" },
  chevronOpen: { transform: "rotate(90deg)" },
  detail: { paddingLeft: 30, paddingBottom: 14, display: "flex", flexDirection: "column", gap: 6 },
  meta: { fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  label: { fontSize: text.caption, lineHeight: leading.caption, fontWeight: 500, color: colors.muted, marginTop: 6 },
  result: {
    margin: 0,
    maxHeight: 240,
    overflow: "auto",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    fontFamily: fonts.mono,
    fontSize: text.caption,
    lineHeight: leading.small,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    color: colors.fg2,
  },
  link: { color: colors.fg, textDecorationLine: "underline", textDecorationColor: colors.border, textUnderlineOffset: 3 },
  more: { display: "flex", justifyContent: "center", paddingTop: 14 },
});

type Filter = "all" | "act" | "read" | "wake";

function Linkified({ value }: { value: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of value.matchAll(URL_PATTERN)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(value.slice(last, at));
    parts.push(
      <a key={at} href={match[0]} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
        {match[0]}
      </a>,
    );
    last = at + match[0].length;
  }
  parts.push(value.slice(last));
  return <>{parts}</>;
}

function PathLink({ path }: { path: string | null }) {
  if (!path) return null;
  const href = panelHref(path);
  return href ? (
    <Link href={href} {...stylex.props(s.link)}>
      {path}
    </Link>
  ) : (
    <>{path}</>
  );
}

/** What the agent wrote or wants to send: the words first, then files, then the rest. */
function Written({ entry, wordsOnly = false }: { entry: AgentLogEntry; wordsOnly?: boolean }) {
  const written = writtenText(entry);
  const fields = wordsOnly ? [] : otherFields(entry);
  return (
    <>
      {written.title || written.body || written.files.length ? (
        <div {...stylex.props(s.quote)}>
          {written.title ? <div {...stylex.props(s.quoteTitle)}>{written.title}</div> : null}
          {written.body ? <div {...stylex.props(s.quoteBody)}>{written.body}</div> : null}
          {written.files.map((file) => (
            <div key={file.name} {...stylex.props(s.file)}>
              <Paperclip size={13} aria-hidden="true" />
              <span>{file.name}</span>
              {file.bytes ? <span {...stylex.props(s.meta)}>{bytes(file.bytes)}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {fields.length ? (
        <dl {...stylex.props(s.fields)}>
          {fields.map(([key, value]) => (
            <React.Fragment key={key}>
              <dt {...stylex.props(s.fieldKey)}>{key}</dt>
              <dd {...stylex.props(s.fieldValue)}>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function WakeItems({ entry }: { entry: AgentLogEntry }) {
  const items = Array.isArray(entry.args?.items) ? (entry.args.items as Array<{ change?: string; title?: string; course?: string | null; url?: string | null; detail?: string }>) : [];
  if (!items.length) return null;
  return (
    <ul {...stylex.props(s.list)}>
      {items.map((item, index) => (
        <li key={index} {...stylex.props(s.file)} style={{ paddingTop: 2, paddingBottom: 2 }}>
          {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
          {item.url ? (
            <a href={item.url} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
              {item.title}
            </a>
          ) : (
            <span>{item.title}</span>
          )}
          <span {...stylex.props(s.meta)}>
            {item.change}
            {item.detail ? ` · ${item.detail}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The state of a line, after what was done, where it needs saying. */
function Outcome({ entry }: { entry: AgentLogEntry }) {
  switch (entry.status) {
    case "preview":
      return <span {...stylex.props(s.quiet)}> · nothing sent</span>;
    case "approved":
      return <span {...stylex.props(s.quiet)}> · you approved it</span>;
    case "rejected":
      return <span {...stylex.props(s.quiet)}> · you said no</span>;
    case "blocked":
      return <span {...stylex.props(s.bad)}>, and your permissions stopped it</span>;
    case "error":
    case "failed":
      return <span {...stylex.props(s.bad)}>, and it failed</span>;
    default:
      return null;
  }
}

function Pending({ entry, first, csrf, nowMs, onDone }: { entry: AgentLogEntry; first: boolean; csrf: string; nowMs: number; onDone: () => void }) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(decision);
    const res = await postAgent<{ status?: string; text?: string }>("/panel/agent/decide", { csrf, id: entry.id, decision });
    setBusy(null);
    if (!res.ok) {
      setOutcome({ ok: false, text: res.error ?? res.text ?? "That didn't go through. Try again." });
      if (res.status === "failed") onDone();
      return;
    }
    setOutcome({ ok: true, text: decision === "approve" ? "Sent." : "Rejected. Nothing was sent." });
    onDone();
  };
  // What they say yes to, as the question in a chat words it: by when, what they declare, who reads it.
  const [ask, ...terms] = entry.resultText?.split("\n") ?? [];
  const href = panelHref(entry.path);
  return (
    <li {...stylex.props(s.pending)}>
      <div {...stylex.props(s.pendingLine)}>
        <ClientBadge actorId={entry.actorId} name={actorName(entry)} size="sm" />
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.who)}>{actorName(entry)}</span> {ask ? "asks you" : says(entry)}
        </span>
        <span {...stylex.props(s.when)}>{shortAgo(entry.at, nowMs)}</span>
      </div>
      <div {...stylex.props(s.indent)}>
        {ask ? <p {...stylex.props(s.ask)}>{ask}</p> : null}
        {terms.map((term) => (
          <p key={term} {...stylex.props(s.term)}>
            {term}
          </p>
        ))}
        {ask && !href ? null : (
          <div {...stylex.props(s.meta)} style={{ marginTop: ask ? 4 : 0 }}>
            {ask && href ? (
              <Link href={href} {...stylex.props(s.link)}>
                {href.startsWith("/panel/ed/") ? "Open the thread" : `Open ${entry.unit ?? "the unit"}`}
              </Link>
            ) : (
              <PathLink path={entry.path} />
            )}
          </div>
        )}
        <Written entry={entry} wordsOnly={Boolean(ask)} />
        <div {...stylex.props(s.decide)}>
          <button type="button" disabled={Boolean(busy)} onClick={() => decide("approve")} {...stylex.props(ui.btn, ui.btnSm, !first && ui.btnSecondary)}>
            {busy === "approve" ? "Sending…" : "Approve and send"}
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => decide("reject")} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            {busy === "reject" ? "Rejecting…" : "Reject"}
          </button>
          {outcome ? (
            <span role="status" {...stylex.props(s.outcome, !outcome.ok && s.bad)}>
              {outcome.text}
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function Row({ entry, zone, nowMs }: { entry: AgentLogEntry; zone: string; nowMs: number }) {
  const [open, setOpen] = useState(false);
  const id = `agent-${entry.id}`;
  return (
    <li {...stylex.props(s.item)}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={id} {...stylex.props(s.row)}>
        <ClientBadge actorId={entry.actorId} name={actorName(entry)} size="sm" />
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.who)}>{actorName(entry)}</span> {says(entry)}
          <Outcome entry={entry} />
        </span>
        <span {...stylex.props(s.when)} title={formatIn(entry.at, zone, { dateStyle: "medium", timeStyle: "short" })}>
          {shortAgo(entry.at, nowMs)}
        </span>
        <ChevronRight size={14} aria-hidden="true" {...stylex.props(s.chevron, open && s.chevronOpen)} />
      </button>
      <Collapse open={open} id={id}>
        <div {...stylex.props(s.detail)}>
          {entry.path ? (
            <div {...stylex.props(s.meta)}>
              <PathLink path={entry.path} />
            </div>
          ) : null}
          {entry.kind === "wake" ? <WakeItems entry={entry} /> : <Written entry={entry} />}
          {entry.resultText ? (
            <>
              <div {...stylex.props(s.label)}>{entry.kind === "wake" ? "What your agent's app said" : "What came back"}</div>
              <pre {...stylex.props(s.result)}>
                <Linkified value={entry.resultText} />
              </pre>
            </>
          ) : null}
        </div>
      </Collapse>
    </li>
  );
}

export default function AgentPage() {
  const { data } = usePanelData();
  const [filter, setFilter] = useState<Filter>("all");
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [q, setQ] = useState("");
  const [payload, setPayload] = useState<AgentPayload | null>(null);
  const [older, setOlder] = useState<AgentLogEntry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (kind: Filter) => {
    try {
      const res = await fetch(`/panel/api/agent${kind === "all" ? "" : `?kind=${kind}`}`, { credentials: "same-origin", cache: "no-store" });
      const json = (await res.json()) as AgentPayload;
      if (!json.ok) throw new Error();
      setPayload(json);
      setOlder([]);
      setMore(json.more);
      setError(null);
    } catch {
      setError("Couldn't load your agent's activity. Check your connection and try again.");
    }
  }, []);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const loadOlder = async () => {
    const list = [...(payload?.entries ?? []), ...older];
    const before = list[list.length - 1]?.at;
    if (!before) return;
    const res = await fetch(`/panel/api/agent?before=${encodeURIComponent(before)}${filter === "all" ? "" : `&kind=${filter}`}`, { credentials: "same-origin", cache: "no-store" });
    const json = (await res.json().catch(() => null)) as AgentPayload | null;
    if (json?.ok) {
      setOlder((prev) => [...prev, ...json.entries]);
      setMore(json.more);
    }
  };

  const zone = data?.meta.timezone ?? "Australia/Melbourne";
  const nowIso = data?.meta.now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const pending = payload?.pending ?? [];

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // Waiting actions have their own section above.
    const entries = [...(payload?.entries ?? []), ...older].filter((entry) => {
      if (entry.status === "pending") return false;
      if (failuresOnly && !["error", "failed", "blocked"].includes(entry.status)) return false;
      if (needle && !`${actorName(entry)} ${says(entry)} ${entry.path ?? ""} ${entry.unit ?? ""}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    const todayKey = dayKey(nowIso, zone);
    const yesterdayKey = dayKey(new Date(nowMs - 86_400_000).toISOString(), zone);
    const label = (iso: string) => {
      const key = dayKey(iso, zone);
      if (key === todayKey) return "Today";
      if (key === yesterdayKey) return "Yesterday";
      return formatIn(iso, zone, { weekday: "long", day: "numeric", month: "short" });
    };
    const out: Array<{ label: string; entries: AgentLogEntry[] }> = [];
    for (const entry of entries) {
      const l = label(entry.at);
      const last = out[out.length - 1];
      if (last && last.label === l) last.entries.push(entry);
      else out.push({ label: l, entries: [entry] });
    }
    return out;
  }, [payload, older, failuresOnly, q, nowIso, nowMs, zone]);

  const stats = payload?.stats;
  const filtered = failuresOnly || q.trim() || filter !== "all";

  return (
    <PageFrame
      title="Activity"
      subtitle="What your agent read, wrote and handed in, newest first"
      actions={
        <Link href="/panel/agent/rules/" {...stylex.props(ui.btn, ui.btnSecondary)}>
          Permissions
        </Link>
      }
    >
      {stats ? (
        <p {...stylex.props(s.summary)}>
          In the last 24 hours your agent read <span {...stylex.props(s.strong)}>{stats.reads24h}</span> thing{stats.reads24h === 1 ? "" : "s"} and did{" "}
          <span {...stylex.props(s.strong)}>{stats.acts24h}</span>
          {stats.wakes24h ? (
            <>
              , and Unicorn woke it <span {...stylex.props(s.strong)}>{stats.wakes24h}</span> time{stats.wakes24h === 1 ? "" : "s"}
            </>
          ) : null}
          .{" "}
          {stats.failed24h > 0 ? (
            <button type="button" onClick={() => setFailuresOnly(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)} style={{ display: "inline-flex", verticalAlign: "baseline" }}>
              <span {...stylex.props(s.bad)}>{stats.failed24h} failed or stopped. Show them</span>
            </button>
          ) : (
            "Nothing failed."
          )}{" "}
          {stats.agents7d.length ? (
            <span style={{ display: "inline-block" }}>
              This week: <span {...stylex.props(s.strong)}>{stats.agents7d.map((agent) => agent.name).join(", ")}</span>
              <span {...stylex.props(s.clients)} aria-hidden>
                {stats.agents7d.map((agent) => (
                  <ClientBadge key={agent.name} actorId={agent.actorId} name={agent.name} size="sm" />
                ))}
              </span>
            </span>
          ) : (
            <>
              No agent has used Unicorn this week. <Link href="/panel/connect/" {...stylex.props(s.link)}>Connect one</Link>
            </>
          )}
        </p>
      ) : null}

      {pending.length ? (
        <section aria-labelledby="waiting" {...stylex.props(s.section)}>
          <header {...stylex.props(ui.cardHeadRow)}>
            <h2 id="waiting" {...stylex.props(ui.cardTitle)}>
              Waiting for your approval <span {...stylex.props(s.count)}>{pending.length}</span>
            </h2>
          </header>
          <ul {...stylex.props(s.list)}>
            {pending.map((entry, index) => (
              <Pending
                key={entry.id}
                entry={entry}
                first={index === 0}
                csrf={payload?.csrf ?? ""}
                nowMs={nowMs}
                onDone={() => {
                  invalidateQuery("/panel/api/agent/pending");
                  window.setTimeout(() => void load(filter), 900);
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}

      <div {...stylex.props(s.toolbar)}>
        <div {...stylex.props(s.filters)}>
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            ariaLabel="Show"
            options={[
              { value: "all", label: "Everything" },
              { value: "act", label: "Actions" },
              { value: "read", label: "Reads" },
              { value: "wake", label: "Wake-ups" },
            ]}
          />
          <button type="button" aria-pressed={failuresOnly} onClick={() => setFailuresOnly((v) => !v)} {...stylex.props(ui.btn, failuresOnly ? undefined : ui.btnGhost, ui.btnSm)}>
            <AlertCircle size={13} />
            <span>Only failures</span>
          </button>
        </div>
        <div {...stylex.props(s.searchBox)}>
          <Search size={14} {...stylex.props(s.searchIcon)} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter, e.g. FIT2004 or reply"
            aria-label="Filter activity"
            {...stylex.props(ui.input)}
            style={{ paddingLeft: 30, height: 30 }}
          />
        </div>
      </div>

      {error ? <p {...stylex.props(ui.dangerText, ui.small)}>{error}</p> : null}
      {!payload && !error ? <div {...stylex.props(ui.empty)}>Loading…</div> : null}
      {payload && groups.length === 0 ? (
        <div {...stylex.props(ui.empty)}>
          <span>
            {failuresOnly
              ? "Nothing failed."
              : q.trim()
                ? `Nothing matches “${q.trim()}”.`
                : filter === "wake"
                  ? "Unicorn hasn't woken your agent yet. It does when an assessment appears, moves or its spec changes."
                  : "Nothing yet. Once your agent uses Unicorn, every read and action shows up here."}
          </span>
          {filtered ? (
            <button
              type="button"
              onClick={() => {
                setFailuresOnly(false);
                setQ("");
                setFilter("all");
              }}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              Show everything
            </button>
          ) : null}
        </div>
      ) : null}
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h2 {...stylex.props(s.day)}>{group.label}</h2>
          <ul {...stylex.props(s.list)}>
            {group.entries.map((entry) => (
              <Row key={entry.id} entry={entry} zone={zone} nowMs={nowMs} />
            ))}
          </ul>
        </section>
      ))}
      {more ? (
        <div {...stylex.props(s.more)}>
          <button type="button" onClick={() => void loadOlder()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Show older
          </button>
        </div>
      ) : null}
    </PageFrame>
  );
}
