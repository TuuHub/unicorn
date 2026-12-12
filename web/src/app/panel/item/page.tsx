"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, ExternalLink, Info } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { describeChange } from "@/lib/changes";
import { formatIn, relativeTime } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { SerializedChange } from "@/types";

const s = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: 14 },
  facts: {
    display: "grid",
    gridTemplateColumns: "minmax(90px, max-content) 1fr",
    columnGap: 20,
    rowGap: 12,
    margin: 0,
    fontSize: text.body,
  },
  term: { color: colors.muted, margin: 0 },
  value: { margin: 0, color: colors.fg, overflowWrap: "anywhere" },
  feedback: { whiteSpace: "pre-wrap", lineHeight: 1.6, margin: 0 },
  note: { display: "flex", gap: 10, alignItems: "flex-start", fontSize: text.body, lineHeight: 1.5, color: colors.muted },
  noteIcon: { flexShrink: 0, marginTop: 2 },
  history: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10, fontSize: text.body },
  historyRow: { display: "flex", justifyContent: "space-between", gap: 12 },
});

interface ItemPayload {
  ok: boolean;
  error?: string;
  demo: boolean;
  item: {
    source: string;
    sourceName: string;
    itemId: string;
    kind: string;
    title: string;
    course: string | null;
    timestamp: string;
    body: string | null;
    archived: boolean;
    externalUrl: string | null;
    dueAt: string | null;
    submission: string | null;
    grade: { grade: string; range: string | null; percentage: string | null; feedback: string | null } | null;
    related: { itemId: string; kind: string; title: string; href: string | null } | null;
  };
  changes: Array<{ seq: number; type: string; field: string | null; before: unknown; after: unknown; createdAt: string }>;
}

const SUBMISSION: Record<string, string> = {
  new: "Not handed in",
  submitted: "Handed in",
  graded: "Marked",
  draft: "Draft",
  unknown: "Unknown",
};

const KIND: Record<string, string> = { assessment: "activity", grade: "gradebook entry", course: "unit" };

function ItemContent() {
  const params = useSearchParams();
  const key = params.get("key") ?? "";
  const { data } = usePanel();
  const [payload, setPayload] = useState<ItemPayload | null>(null);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    fetch(`/panel/api/item?key=${encodeURIComponent(key)}`, { credentials: "same-origin" })
      .then((r) => r.json())
      .then((json: ItemPayload) => {
        if (!cancelled) setPayload(json);
      })
      .catch(() => {
        if (!cancelled) setPayload({ ok: false, error: "Couldn't load this item. Try again in a moment." } as ItemPayload);
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const zone = data?.meta.timezone ?? "Australia/Melbourne";
  const nowMs = data ? Date.parse(data.meta.now) : Date.now();
  const item = payload?.ok ? payload.item : null;
  const when = (iso: string) => formatIn(iso, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const handedIn = item?.submission === "submitted" || item?.submission === "graded";
  const overdue = Boolean(item?.dueAt && !handedIn && Date.parse(item.dueAt) < nowMs);

  return (
    <PageFrame
      title={item?.title ?? "Item"}
      subtitle={item ? `${item.course ? `${item.course} · ` : ""}${item.sourceName} ${KIND[item.kind] ?? item.kind}` : undefined}
      wide={false}
      actions={
        <>
          <Link href="/panel/due/" {...stylex.props(ui.btn, ui.btnSecondary)}>
            <ArrowLeft size={13} />
            Back
          </Link>
          {item?.course ? (
            <Link href={`/panel/units/?code=${encodeURIComponent(item.course)}`} {...stylex.props(ui.btn, ui.btnSecondary)}>
              {item.course}
            </Link>
          ) : null}
          {item?.externalUrl ? (
            <a href={item.externalUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.btn, ui.btnSecondary)}>
              <span>Open in {item.sourceName}</span>
              <ExternalLink size={13} />
            </a>
          ) : null}
        </>
      }
    >
      {!payload ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>Loading…</div>
        </section>
      ) : !item ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.dangerText)}>{payload.error ?? "No such item."}</div>
        </section>
      ) : (
        <div {...stylex.props(s.stack)}>
          {payload.demo ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardBody, s.note)}>
                <Info size={15} {...stylex.props(s.noteIcon)} />
                <span>
                  Demo data. On your own unicorn this opens the activity on {item.sourceName}. Here you see what unicorn keeps about it: the
                  deadline, whether it is handed in, the mark and every change it noticed.
                </span>
              </div>
            </section>
          ) : null}
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardBody)}>
              <dl {...stylex.props(s.facts)}>
                {item.dueAt ? (
                  <>
                    <dt {...stylex.props(s.term)}>Due</dt>
                    <dd {...stylex.props(s.value, overdue && ui.dangerText)}>
                      {when(item.dueAt)} <span {...stylex.props(ui.muted)}>· {relativeTime(item.dueAt, nowMs)}</span>
                    </dd>
                  </>
                ) : null}
                {item.submission && item.kind === "assessment" ? (
                  <>
                    <dt {...stylex.props(s.term)}>Status</dt>
                    <dd {...stylex.props(s.value)}>{overdue ? "Overdue" : SUBMISSION[item.submission] ?? item.submission}</dd>
                  </>
                ) : null}
                {item.grade ? (
                  <>
                    <dt {...stylex.props(s.term)}>Mark</dt>
                    <dd {...stylex.props(s.value, ui.tabular)}>
                      {item.grade.grade}
                      {item.grade.range ? <span {...stylex.props(ui.muted)}> · out of {item.grade.range}</span> : null}
                      {item.grade.percentage ? <span {...stylex.props(ui.muted)}> · {item.grade.percentage}</span> : null}
                    </dd>
                  </>
                ) : item.kind === "grade" ? (
                  <>
                    <dt {...stylex.props(s.term)}>Mark</dt>
                    <dd {...stylex.props(s.value, ui.muted)}>Not released yet</dd>
                  </>
                ) : null}
                {item.grade?.feedback ? (
                  <>
                    <dt {...stylex.props(s.term)}>Feedback</dt>
                    <dd {...stylex.props(s.value)}>
                      <p {...stylex.props(s.feedback)}>{item.grade.feedback}</p>
                    </dd>
                  </>
                ) : null}
                {item.related?.href ? (
                  <>
                    <dt {...stylex.props(s.term)}>{item.related.kind === "grade" ? "Gradebook" : "Activity"}</dt>
                    <dd {...stylex.props(s.value)}>
                      <Link href={item.related.href}>{item.related.title}</Link>
                    </dd>
                  </>
                ) : null}
                {item.body ? (
                  <>
                    <dt {...stylex.props(s.term)}>Details</dt>
                    <dd {...stylex.props(s.value)}>
                      <p {...stylex.props(s.feedback)}>{item.body}</p>
                    </dd>
                  </>
                ) : null}
              </dl>
            </div>
          </section>
          {payload.changes.length > 0 ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHead)}>
                <h2 {...stylex.props(ui.cardTitle)}>What changed</h2>
              </div>
              <div {...stylex.props(ui.cardBody)}>
                <ol {...stylex.props(s.history)}>
                  {payload.changes.map((change) => (
                    <li key={change.seq} {...stylex.props(s.historyRow)}>
                      <span>
                        {describeChange(
                          { ...change, source: item.source, sourceName: item.sourceName, sourceId: "", sourceHue: "", itemId: item.itemId, kind: item.kind, title: item.title, course: item.course, href: null, external: false } as SerializedChange,
                          zone,
                        ) ?? "Updated"}
                      </span>
                      <span {...stylex.props(ui.muted, ui.small)}>{relativeTime(change.createdAt, nowMs)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </section>
          ) : null}
        </div>
      )}
    </PageFrame>
  );
}

export default function ItemPage() {
  return (
    <Suspense fallback={null}>
      <ItemContent />
    </Suspense>
  );
}
