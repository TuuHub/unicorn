"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { BellRing, ChevronRight, Eye, Paperclip, Send } from "lucide-react";
import { Collapse } from "@/components/Collapse";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { bytes, otherFields, panelHref, postAgent, sentence, URL_PATTERN, writtenText } from "@/lib/agent";
import { formatIn, relativeTime } from "@/lib/date";
import { invalidateQuery } from "@/lib/query-cache";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, leading, radii, text } from "@/styles/tokens.stylex";
import type { AgentLogEntry, AgentPayload } from "@/types";

const s = stylex.create({
  section: { marginBottom: 32 },
  pendingItem: {
    paddingTop: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  pendingLast: { borderBottomWidth: 0, paddingBottom: 4 },
  pendingHead: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, flexWrap: "wrap" },
  pendingTitle: { fontSize: text.body, fontWeight: 600, color: colors.fg },
  meta: { fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  written: {
    marginTop: 10,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  writtenTitle: { fontWeight: 600, fontSize: text.body, color: colors.fg },
  writtenBody: { fontSize: text.body, lineHeight: leading.prose, color: colors.fg2, whiteSpace: "pre-wrap", wordBreak: "break-word" },
  fileRow: { display: "flex", alignItems: "center", gap: 6, fontSize: text.small, color: colors.fg2 },
  fields: { margin: 0, marginTop: 8, display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", columnGap: 12, rowGap: 4, fontSize: text.small },
  fieldKey: { color: colors.muted },
  fieldValue: { margin: 0, color: colors.fg2, wordBreak: "break-word" },
  decide: { display: "flex", alignItems: "center", gap: 8, marginTop: 12, flexWrap: "wrap" },
  outcome: { fontSize: text.small, color: colors.muted },
  outcomeError: { color: colors.dangerText },
  toolbar: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", paddingBottom: 12 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    minHeight: 44,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    color: colors.fg,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: text.body,
  },
  rowWrap: { borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: colors.separator },
  rowWrapFirst: { borderTopWidth: 0 },
  glyph: { flexShrink: 0, color: colors.muted, display: "inline-flex" },
  rowText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 },
  rowTitle: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: { default: "nowrap", "@media (max-width: 780px)": "normal" }, fontWeight: 500 },
  chevron: { flexShrink: 0, color: colors.faint, transitionProperty: "transform", transitionDuration: "160ms" },
  chevronOpen: { transform: "rotate(90deg)" },
  detail: { paddingLeft: 26, paddingBottom: 14, display: "flex", flexDirection: "column", gap: 8 },
  resultLabel: { fontSize: text.caption, fontWeight: 500, color: colors.muted, marginTop: 4 },
  result: {
    margin: 0,
    maxHeight: 280,
    overflow: "auto",
    padding: 12,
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
  more: { display: "flex", justifyContent: "center", paddingTop: 12 },
});

type Filter = "all" | "act" | "read" | "wake";

const STATUS_BADGE: Partial<Record<AgentLogEntry["status"], { label: string; tone: "warn" | "ok" | "danger" | null }>> = {
  preview: { label: "Draft", tone: null },
  pending: { label: "Waiting for you", tone: "warn" },
  approved: { label: "You approved", tone: "ok" },
  rejected: { label: "You said no", tone: null },
  blocked: { label: "Blocked", tone: "danger" },
  failed: { label: "Failed", tone: "danger" },
  error: { label: "Failed", tone: "danger" },
};

function StatusBadge({ status }: { status: AgentLogEntry["status"] }) {
  const badge = STATUS_BADGE[status];
  if (!badge) return null;
  return <span {...stylex.props(ui.badge, badge.tone === "warn" && ui.badgeWarn, badge.tone === "ok" && ui.badgeOk, badge.tone === "danger" && ui.badgeDanger)}>{badge.label}</span>;
}

function Linkified({ text: value }: { text: string }) {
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

/** The words, files and fields the agent sent or wants to send. */
function Written({ entry }: { entry: AgentLogEntry }) {
  const written = writtenText(entry);
  const fields = otherFields(entry);
  if (!written.title && !written.body && !written.files.length && !fields.length) return null;
  return (
    <>
      {written.title || written.body || written.files.length ? (
        <div {...stylex.props(s.written)}>
          {written.title ? <div {...stylex.props(s.writtenTitle)}>{written.title}</div> : null}
          {written.body ? <div {...stylex.props(s.writtenBody)}>{written.body}</div> : null}
          {written.files.map((file) => (
            <div key={file.name} {...stylex.props(s.fileRow)}>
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

function who(entry: AgentLogEntry): string {
  if (entry.kind === "wake") return entry.actor ? `Sent to ${entry.actor}` : "No agent set up to wake";
  return entry.actor ?? "Your agent";
}

function Pending({
  entry,
  first,
  last,
  csrf,
  demo,
  nowMs,
  onDone,
}: {
  entry: AgentLogEntry;
  first: boolean;
  last: boolean;
  csrf: string;
  demo: boolean;
  nowMs: number;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const href = panelHref(entry.path);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(decision);
    const res = await postAgent<{ status?: string; text?: string }>("/panel/agent/decide", { csrf, id: entry.id, decision });
    setBusy(null);
    if (!res.ok) {
      setOutcome({ ok: false, text: res.error ?? res.text ?? "That didn't go through." });
      if (res.status === "failed") onDone();
      return;
    }
    setOutcome({ ok: true, text: decision === "approve" ? "Sent." : "Rejected. Nothing was sent." });
    onDone();
  };
  return (
    <div {...stylex.props(s.pendingItem, last && s.pendingLast)}>
      <div {...stylex.props(s.pendingHead)}>
        <span {...stylex.props(s.pendingTitle)}>{sentence(entry)}</span>
        <span {...stylex.props(s.meta)}>
          {who(entry)} · {relativeTime(entry.at, nowMs)}
        </span>
      </div>
      {entry.path ? (
        <div {...stylex.props(s.meta)} style={{ marginTop: 2 }}>
          {href ? (
            <Link href={href} {...stylex.props(s.link)}>
              {entry.path}
            </Link>
          ) : (
            entry.path
          )}
        </div>
      ) : null}
      <Written entry={entry} />
      <div {...stylex.props(s.decide)}>
        <button
          type="button"
          disabled={Boolean(busy) || demo}
          onClick={() => decide("approve")}
          {...stylex.props(ui.btn, !first && ui.btnSecondary)}
        >
          {busy === "approve" ? "Sending…" : "Approve and send"}
        </button>
        <button type="button" disabled={Boolean(busy) || demo} onClick={() => decide("reject")} {...stylex.props(ui.btn, ui.btnGhost)}>
          {busy === "reject" ? "Rejecting…" : "Reject"}
        </button>
        {outcome ? <span {...stylex.props(s.outcome, !outcome.ok && s.outcomeError)} role="status">{outcome.text}</span> : null}
      </div>
    </div>
  );
}

function Row({ entry, first, zone, nowMs }: { entry: AgentLogEntry; first: boolean; zone: string; nowMs: number }) {
  const [open, setOpen] = useState(false);
  const Glyph = entry.kind === "wake" ? BellRing : entry.kind === "act" ? Send : Eye;
  const href = panelHref(entry.path);
  const detailId = `agent-row-${entry.id}`;
  return (
    <div {...stylex.props(s.rowWrap, first && s.rowWrapFirst)}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={detailId} {...stylex.props(s.row)}>
        <span {...stylex.props(s.glyph)}>
          <Glyph size={15} strokeWidth={1.6} aria-hidden="true" />
        </span>
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.rowTitle)}>{sentence(entry)}</span>
          <span {...stylex.props(s.meta)}>
            {who(entry)} ·{" "}
            <time dateTime={entry.at} title={formatIn(entry.at, zone, { dateStyle: "medium", timeStyle: "short" })}>
              {relativeTime(entry.at, nowMs)}
            </time>
          </span>
        </span>
        <StatusBadge status={entry.status} />
        <ChevronRight size={14} aria-hidden="true" {...stylex.props(s.chevron, open && s.chevronOpen)} />
      </button>
      <Collapse open={open} id={detailId}>
        <div {...stylex.props(s.detail)}>
          {entry.path ? (
            <div {...stylex.props(s.meta)}>
              {href ? (
                <Link href={href} {...stylex.props(s.link)}>
                  {entry.path}
                </Link>
              ) : (
                entry.path
              )}
            </div>
          ) : null}
          {entry.kind === "wake" ? <WakeItems entry={entry} /> : <Written entry={entry} />}
          {entry.resultText ? (
            <>
              <div {...stylex.props(s.resultLabel)}>{entry.kind === "wake" ? "What your agent's app said" : "What came back"}</div>
              <pre {...stylex.props(s.result)}>
                <Linkified text={entry.resultText} />
              </pre>
            </>
          ) : null}
        </div>
      </Collapse>
    </div>
  );
}

function WakeItems({ entry }: { entry: AgentLogEntry }) {
  const items = Array.isArray(entry.args?.items) ? (entry.args.items as Array<{ change?: string; title?: string; course?: string | null; url?: string | null; detail?: string }>) : [];
  if (!items.length) return null;
  return (
    <div {...stylex.props(s.written)}>
      {items.map((item, index) => (
        <div key={index} {...stylex.props(s.fileRow)}>
          <span {...stylex.props(s.meta)}>{item.course ?? ""}</span>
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
        </div>
      ))}
    </div>
  );
}

export default function AgentPage() {
  const { data } = usePanelData();
  const [filter, setFilter] = useState<Filter>("all");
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

  const nowMs = data ? Date.parse(data.meta.now) : Date.now();
  const zone = data?.meta.timezone ?? "Australia/Melbourne";
  const pending = payload?.pending ?? [];
  // Waiting actions sit in their own section above, so the feed shows what already happened.
  const entries = [...(payload?.entries ?? []), ...older].filter((entry) => entry.status !== "pending");

  return (
    <PageFrame
      title="Agent activity"
      subtitle="What it read, wrote and handed in on Moodle, Ed and OnTrack, and when Unicorn woke it"
      actions={
        <Link href="/panel/agent/rules/" {...stylex.props(ui.btn, ui.btnSecondary)}>
          Permissions
        </Link>
      }
    >
      {pending.length ? (
        <section {...stylex.props(ui.card, s.section)} aria-labelledby="waiting">
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 id="waiting" {...stylex.props(ui.cardTitle)}>
              Waiting for you
            </h2>
            <span {...stylex.props(s.meta)}>Nothing is sent until you approve</span>
          </div>
          {pending.map((entry, index) => (
            <Pending
              key={entry.id}
              entry={entry}
              first={index === 0}
              last={index === pending.length - 1}
              csrf={payload?.csrf ?? ""}
              demo={Boolean(payload?.demo)}
              nowMs={nowMs}
              onDone={() => {
                invalidateQuery("/panel/api/agent/pending");
                window.setTimeout(() => void load(filter), 900);
              }}
            />
          ))}
        </section>
      ) : null}

      <section {...stylex.props(ui.card)} aria-labelledby="activity">
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 id="activity" {...stylex.props(ui.cardTitle)}>
            Activity
          </h2>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          <div {...stylex.props(s.toolbar)} style={{ paddingTop: 12 }}>
            <SegmentedControl
              value={filter}
              onChange={setFilter}
              ariaLabel="Show"
              options={[
                { value: "all", label: "All" },
                { value: "act", label: "Actions" },
                { value: "read", label: "Reads" },
                { value: "wake", label: "Wake-ups" },
              ]}
            />
          </div>
          {error ? <p {...stylex.props(ui.dangerText, ui.small)}>{error}</p> : null}
          {!payload && !error ? <div {...stylex.props(ui.empty)}>Loading…</div> : null}
          {payload && !entries.length ? (
            <div {...stylex.props(ui.empty)}>
              {filter === "wake"
                ? "Unicorn hasn't woken your agent yet. It does when an assessment appears, moves or its spec changes."
                : "Nothing yet. Once your agent uses Unicorn, every read and action shows up here."}
            </div>
          ) : null}
          {entries.map((entry, index) => (
            <Row key={entry.id} entry={entry} first={index === 0} zone={zone} nowMs={nowMs} />
          ))}
          {more ? (
            <div {...stylex.props(s.more)}>
              <button type="button" onClick={() => void loadOlder()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Show older
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </PageFrame>
  );
}
