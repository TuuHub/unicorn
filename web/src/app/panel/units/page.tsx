"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, ArrowRight, Calendar, GraduationCap, Search, Sparkles } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { PageFrame } from "@/components/Shell";
import { describeChange } from "@/lib/changes";
import { formatIn, internalHref, relativeTime } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { SerializedItem, UnitDetailPayload } from "@/types";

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

function UnitDetailView({ code }: { code: string }) {
  const { data, pushToast } = usePanel();
  const [detail, setDetail] = useState<UnitDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/panel/api/unit/${encodeURIComponent(code)}`, { credentials: "same-origin" })
      .then((r) => r.json())
      .then((json: UnitDetailPayload) => {
        if (!cancelled && json.ok) setDetail(json);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;

  const moveItem = async (item: SerializedItem, nextBucket: string) => {
    if (!detail || !nextBucket) return;
    const prev = detail;
    const targetLabel = detail.targets.find((t) => t.bucket === nextBucket)?.label ?? nextBucket;

    // 0ms optimistic move between buckets
    setDetail((cur) => {
      if (!cur) return cur;
      const strip = (arr: SerializedItem[]) => arr.filter((x) => !(x.source === item.source && x.itemId === item.itemId));
      const updatedItem = { ...item, bucket: nextBucket };
      let added = false;
      const buckets = cur.buckets
        .map((b) => {
          const cleaned = strip(b.items);
          if (b.bucket === nextBucket) {
            added = true;
            return { ...b, items: [updatedItem, ...cleaned] };
          }
          return { ...b, items: cleaned };
        })
        .filter((b) => b.items.length > 0);
      if (!added && nextBucket !== "life/other") {
        buckets.push({ bucket: nextBucket, label: targetLabel, dueAt: null, state: null, items: [updatedItem] });
      }
      return { ...cur, buckets, unlabeled: strip(cur.unlabeled) };
    });
    pushToast(`Moved to ${targetLabel}.`);

    try {
      const body = new URLSearchParams({
        csrf: data.meta.csrf,
        source: item.source,
        itemId: item.itemId,
        code: detail.unit.code,
        bucket: nextBucket,
      });
      const res = await fetch("/panel/label", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      });
      const json = (await res.json()) as { ok?: boolean };
      if (!res.ok || !json.ok) throw new Error("move_failed");
    } catch {
      setDetail(prev);
      pushToast("Couldn't move that item.", { tone: "error" });
    }
  };

  if (loading && !detail) {
    return (
      <PageFrame title={code} subtitle="Loading unit details…" wide actions={<Link href="/panel/units/" {...stylex.props(ui.btn, ui.btnSecondary)}><ArrowLeft size={13} />All units</Link>}>
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>Loading {code}…</div>
        </section>
      </PageFrame>
    );
  }

  if (!detail) {
    return (
      <PageFrame title={code} subtitle="Unit not found." wide actions={<Link href="/panel/units/" {...stylex.props(ui.btn, ui.btnSecondary)}><ArrowLeft size={13} />All units</Link>}>
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>We couldn’t find {code}.</div>
        </section>
      </PageFrame>
    );
  }

  const renderItemRow = (item: SerializedItem, idx: number) => {
    const href = internalHref(item.href);
    return (
      <div key={`${item.source}:${item.itemId}`} data-unit-row {...stylex.props(s.itemRow, idx === 0 && s.itemRowFirst)}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0, flex: 1 }}>
          {href && item.external ? (
            <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.truncate)} style={{ fontWeight: 480 }}>
              {item.title}
            </a>
          ) : href ? (
            <Link href={href} {...stylex.props(ui.truncate)} style={{ fontWeight: 480 }}>
              {item.title}
            </Link>
          ) : (
            <span {...stylex.props(ui.truncate)}>{item.title}</span>
          )}
          <span {...stylex.props(ui.muted, ui.small)} style={{ whiteSpace: "nowrap" }}>
            {item.sourceName} {item.kind}
          </span>
        </div>
        <select
          data-move
          aria-label={`Group for ${item.title}`}
          value={item.bucket ?? ""}
          onChange={(e) => void moveItem(item, e.target.value)}
          {...stylex.props(s.moveSelect)}
        >
          {!item.bucket ? (
            <option value="" disabled>
              Move to…
            </option>
          ) : null}
          {detail.targets.map((t) => (
            <option key={t.bucket} value={t.bucket}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
    );
  };

  return (
    <PageFrame
      title={
        <>
          {detail.unit.code}{" "}
          {detail.unit.shortName ? <span style={{ opacity: 0.55, fontWeight: 500 }}>{detail.unit.shortName}</span> : null}
        </>
      }
      subtitle={detail.unit.term || undefined}
      wide
      actions={
        <Link href="/panel/units/" {...stylex.props(ui.btn, ui.btnSecondary)}>
          <ArrowLeft size={13} strokeWidth={1.7} />
          <span>All units</span>
        </Link>
      }
    >
      <div {...stylex.props(s.srcRow)}>
        {detail.unit.sources.map((src) => (
          <span key={src.id} {...stylex.props(s.srcChip)}>
            <SourceDot hue={src.hue} size={6} />
            <span>{src.name}</span>
          </span>
        ))}
      </div>

      <div {...stylex.props(s.split)}>
        <div {...stylex.props(s.col)}>
          {detail.buckets.length === 0 && detail.unlabeled.length === 0 ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardBody, ui.empty)}>No items in this unit yet.</div>
            </section>
          ) : null}
          {detail.buckets.map((bucket) => (
            <section key={bucket.bucket} {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHeadRow)}>
                <div>
                  <h2 {...stylex.props(ui.cardTitle)}>{bucket.label}</h2>
                  {bucket.dueAt ? (
                    <p {...stylex.props(ui.cardSub)}>
                      due {formatIn(bucket.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })} ·{" "}
                      {relativeTime(bucket.dueAt, nowMs)}
                    </p>
                  ) : null}
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {bucket.state && bucket.state.toLowerCase() !== "new" ? <span {...stylex.props(ui.badge, /submit|done|complete|graded/i.test(bucket.state) && ui.badgeOk)}>{bucket.state}</span> : null}
                  <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                    {bucket.items.length}
                  </span>
                </div>
              </div>
              <div {...stylex.props(ui.cardBody)}>{bucket.items.slice(0, 12).map(renderItemRow)}</div>
            </section>
          ))}
          {detail.unlabeled.length > 0 ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHeadRow)}>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <Sparkles size={14} style={{ opacity: 0.6 }} />
                  <h2 {...stylex.props(ui.cardTitle)}>Not grouped yet</h2>
                </div>
                <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                  {detail.unlabeled.length}
                </span>
              </div>
              <div {...stylex.props(ui.cardBody)}>{detail.unlabeled.slice(0, 12).map(renderItemRow)}</div>
            </section>
          ) : null}
        </div>

        <div {...stylex.props(s.col)}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHeadRow)}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <Calendar size={14} style={{ opacity: 0.6 }} />
                <h2 {...stylex.props(ui.cardTitle)}>Due</h2>
              </div>
              <Link href={`/panel/due/?course=${encodeURIComponent(detail.unit.code)}`} {...stylex.props(ui.moreLink)}>
                All <ArrowRight size={13} />
              </Link>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              {detail.upcoming.length === 0 ? (
                <div {...stylex.props(ui.empty)}>Nothing due in 60 days.</div>
              ) : (
                detail.upcoming.slice(0, 8).map((item, idx) => (
                  <div key={`${item.source}:${item.itemId}`} {...stylex.props(s.itemRow, idx === 0 && s.itemRowFirst)}>
                    <span {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                      {item.title}
                    </span>
                    <span {...stylex.props(ui.muted, ui.small, ui.tabular)} style={{ whiteSpace: "nowrap" }}>
                      {item.dueAt ? relativeTime(item.dueAt, nowMs) : ""}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHeadRow)}>
              <h2 {...stylex.props(ui.cardTitle)}>Latest changes</h2>
              <Link href={`/panel/changes/?course=${encodeURIComponent(detail.unit.code)}`} {...stylex.props(ui.moreLink)}>
                All <ArrowRight size={13} />
              </Link>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              {detail.changes.length === 0 ? (
                <div {...stylex.props(ui.empty)}>No changes yet.</div>
              ) : (
                detail.changes.slice(0, 8).map((ch, idx) => (
                  <div key={ch.seq} {...stylex.props(s.itemRow, idx === 0 && s.itemRowFirst)}>
                    <span {...stylex.props(ui.truncate)}>{ch.title}</span>
                    <span {...stylex.props(ui.muted, ui.small)} style={{ whiteSpace: "nowrap" }}>
                      {describeChange(ch, zone)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </PageFrame>
  );
}

function UnitsContent() {
  const params = useSearchParams();
  const router = useRouter();
  const { data } = usePanel();
  const [filter, setFilter] = useState("");
  const activeCode = params.get("code");

  if (activeCode) return <UnitDetailView code={activeCode} />;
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
