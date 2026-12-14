"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { Accordion } from "@base-ui/react/accordion";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, Ellipsis } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { JudgedTag, judgedAbout } from "@/components/units/JudgedTag";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { PageFrame } from "@/components/Shell";
import { StatusRing, dueStatus } from "@/components/StatusIcon";
import { describeChange } from "@/lib/changes";
import { formatIn, internalHref, relativeTime } from "@/lib/date";
import { invalidateQuery, useCachedJson } from "@/lib/query-cache";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, tracking } from "@/styles/tokens.stylex";
import type { SerializedGrade, SerializedItem, UnitDetailPayload } from "@/types";

const SPLIT = "@media (max-width: 1080px)";
const NARROW = "@media (max-width: 680px)";
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

const s = stylex.create({
  split: {
    display: "grid",
    gridTemplateColumns: { default: "minmax(0, 1fr) 320px", [SPLIT]: "minmax(0, 1fr)" },
    gap: 16,
    alignItems: "start",
  },
  col: { display: "flex", flexDirection: "column", gap: 16, minWidth: 0 },
  srcRow: { display: "flex", alignItems: "center", gap: 14, marginBottom: 14, fontSize: text.caption, color: colors.muted },
  src: { display: "inline-flex", alignItems: "center", gap: 6 },
  sectionHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 12,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  colHeads: {
    display: { default: "grid", [NARROW]: "none" },
    gridTemplateColumns: "minmax(0, 1fr) 128px 120px 64px 16px",
    columnGap: 14,
    paddingTop: 8,
    paddingBottom: 6,
    paddingLeft: 16,
    paddingRight: 16,
    fontSize: text.caption,
    color: colors.muted,
  },
  right: { textAlign: "right" },
  list: { display: "flex", flexDirection: "column", paddingBottom: 6 },
  item: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  itemOpen: { backgroundColor: colors.surface2 },
  header: { margin: 0, fontSize: text.small, fontWeight: 400 },
  trigger: {
    display: "grid",
    gridTemplateColumns: { default: "minmax(0, 1fr) 128px 120px 64px 16px", [NARROW]: "minmax(0, 1fr) auto" },
    alignItems: "center",
    columnGap: 14,
    width: "100%",
    minHeight: 44,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 16,
    paddingRight: 16,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.surface2 },
    color: colors.fg,
    fontFamily: fonts.sans,
    textAlign: "left",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: -2,
  },
  name: { display: "flex", alignItems: "center", gap: 9, minWidth: 0, fontSize: text.body, fontWeight: 500 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  due: { fontSize: text.small, color: colors.fg2, display: { default: "block", [NARROW]: "none" } },
  dueSub: { display: "block", fontSize: text.caption, color: colors.muted },
  state: { fontSize: text.small, color: colors.muted, display: { default: "block", [NARROW]: "none" } },
  stateOk: { color: colors.successText },
  stateLate: { color: colors.dangerText },
  stateSoon: { color: colors.warningText },
  mark: { textAlign: "right", fontFamily: fonts.mono, fontSize: text.small, fontVariantNumeric: "tabular-nums" },
  quiet: { color: colors.faint },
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
  panelBody: { paddingTop: 0, paddingBottom: 10, paddingLeft: 40, paddingRight: 10 },
  panelLabel: { margin: 0, paddingTop: 2, paddingBottom: 4, fontSize: text.caption, color: colors.muted },
  linkRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    paddingLeft: 6,
    paddingRight: 4,
    marginLeft: -6,
    borderRadius: radii.sm,
    fontSize: text.small,
    backgroundColor: { default: "transparent", ":hover": colors.control },
  },
  linkTitle: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: colors.fg },
  linkKind: { flexShrink: 0, fontSize: text.caption, color: colors.muted },
  judgedAbout: { flexShrink: 1, minWidth: 0, maxWidth: "45%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: text.caption, color: colors.muted },
  iconBtn: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 26,
    height: 26,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.surface3 },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
  },
  menuLabel: { paddingTop: 6, paddingBottom: 4, paddingLeft: 8, paddingRight: 8, fontSize: text.caption, color: colors.muted },
  discRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingLeft: 16,
    paddingRight: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    fontSize: text.small,
  },
  discFirst: { borderTopWidth: 0 },
  time: { flexShrink: 0, fontSize: text.caption, color: colors.muted, fontVariantNumeric: "tabular-nums", minWidth: 56, textAlign: "right" },
  sideRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 8,
    paddingBottom: 8,
    fontSize: text.small,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  sideFirst: { borderTopWidth: 0, paddingTop: 2 },
  // Rows share the heading's leading edge.
  sideBody: { paddingLeft: 16, paddingRight: 14 },
  sideSub: { flexShrink: 0, fontSize: text.caption, color: colors.muted, fontVariantNumeric: "tabular-nums" },
  avg: { display: "flex", alignItems: "baseline", gap: 8, paddingBottom: 10 },
  avgNum: { fontFamily: fonts.mono, fontSize: text.heading, fontWeight: 500, letterSpacing: tracking.title, color: colors.fg },
  empty: { margin: 0, paddingTop: 20, paddingBottom: 20, paddingLeft: 16, paddingRight: 16, fontSize: text.small, color: colors.muted },
});

type Bucket = UnitDetailPayload["buckets"][number];

function assessmentState(b: Bucket, grade: SerializedGrade | null, nowMs: number): { text: string; tone: "ok" | "late" | "soon" | null } {
  // Only the assessment item itself says whether it is in; a submitted earlier assignment matched
  // to the same group must not mark this one as done.
  const own = b.items.filter((i) => i.dueAt === b.dueAt);
  const handedIn = own.some((i) => i.handedIn) || /submit|complete|done/i.test(b.state ?? "");
  if (grade) return { text: "Marked", tone: "ok" };
  if (handedIn) return { text: "Submitted", tone: "ok" };
  if (!b.dueAt) return { text: "", tone: null };
  const ms = Date.parse(b.dueAt);
  if (ms < nowMs) return { text: "Not submitted", tone: "late" };
  if (ms - nowMs < 3 * 86_400_000) return { text: "Due soon", tone: "soon" };
  return { text: "Open", tone: null };
}

/** The item's own menu: put a wrongly matched item under the right assessment. Named, not iconic. */
function MoveMenu({ item, targets, onMove }: { item: SerializedItem; targets: UnitDetailPayload["targets"]; onMove: (item: SerializedItem, bucket: string) => void }) {
  return (
    <Menu>
      <MenuTrigger aria-label={`Change where "${item.title}" belongs`} title="Belongs to another assessment?" data-reveal="" {...stylex.props(s.iconBtn)}>
        <Ellipsis size={15} />
      </MenuTrigger>
      <MenuPopup align="end">
        <div {...stylex.props(s.menuLabel)}>Belongs to</div>
        {targets
          .filter((t) => t.bucket !== item.bucket)
          .map((t) => (
            <MenuItem key={t.bucket} onClick={() => onMove(item, t.bucket)}>
              {t.label}
            </MenuItem>
          ))}
      </MenuPopup>
    </Menu>
  );
}

function ItemLink({ item }: { item: SerializedItem }) {
  const href = internalHref(item.href);
  if (href && item.external)
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.linkTitle)}>
        {item.title}
      </a>
    );
  if (href)
    return (
      <Link href={href} {...stylex.props(s.linkTitle)}>
        {item.title}
      </Link>
    );
  return <span {...stylex.props(s.linkTitle)}>{item.title}</span>;
}

/**
 * One unit, read the way a student reads it: each assessment on one line (when, whether it is
 * in, what it got), what people are saying, and marks so far. The pages and threads matched to
 * an assessment open under its row.
 */
export function UnitDetail({ code }: { code: string }) {
  const { data } = usePanelData();
  const { pushToast } = usePanelActions();
  const unitUrl = `/panel/api/unit/${encodeURIComponent(code)}`;
  const {
    data: rawDetail,
    loading,
    error,
    reload,
    setData: setDetail,
  } = useCachedJson<UnitDetailPayload>(unitUrl, { staleMs: 30_000 });
  const detail = rawDetail?.ok ? rawDetail : null;

  const grades = useMemo(() => (data ? data.grades.filter((g) => g.course === code) : []), [data, code]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;

  const back = (
    <Link href="/panel/units/" {...stylex.props(ui.btn, ui.btnSecondary)}>
      <ArrowLeft size={13} strokeWidth={1.7} />
      <span>All units</span>
    </Link>
  );

  if (!detail) {
    return (
      <PageFrame title={code} wide actions={back}>
        <section {...stylex.props(ui.card)}>
          {error ? (
            <div {...stylex.props(ui.empty)} role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => void reload(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                Retry
              </button>
            </div>
          ) : (
            <p {...stylex.props(s.empty)}>{loading ? `Loading ${code}…` : `We couldn’t find ${code}.`}</p>
          )}
        </section>
      </PageFrame>
    );
  }

  const moveItem = async (item: SerializedItem, nextBucket: string) => {
    const prev = detail;
    const targetLabel = detail.targets.find((t) => t.bucket === nextBucket)?.label ?? nextBucket;
    setDetail((cur) => {
      if (!cur) return cur;
      const strip = (arr: SerializedItem[]) => arr.filter((x) => !(x.source === item.source && x.itemId === item.itemId));
      const moved = { ...item, bucket: nextBucket };
      let added = false;
      const buckets = cur.buckets
        .map((b) => {
          const cleaned = strip(b.items);
          if (b.bucket === nextBucket) {
            added = true;
            return { ...b, items: [moved, ...cleaned] };
          }
          return { ...b, items: cleaned };
        })
        .filter((b) => b.items.length > 0);
      if (!added && nextBucket !== "life/other") buckets.push({ bucket: nextBucket, label: targetLabel, dueAt: null, state: null, items: [moved] });
      return { ...cur, buckets, unlabeled: strip(cur.unlabeled) };
    });
    pushToast(`Moved to ${targetLabel}.`);
    try {
      const body = new URLSearchParams({ csrf: data.meta.csrf, source: item.source, itemId: item.itemId, code: detail.unit.code, bucket: nextBucket });
      const res = await fetch("/panel/label", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: body.toString(),
      });
      const json = (await res.json()) as { ok?: boolean };
      if (!res.ok || !json.ok) throw new Error("move_failed");
      invalidateQuery(unitUrl);
    } catch {
      setDetail(prev);
      pushToast("Couldn't move that item.", { tone: "error" });
    }
  };

  const gradeFor = (label: string) => grades.find((g) => g.title.trim().toLowerCase() === label.trim().toLowerCase()) ?? null;
  const assessments = detail.buckets.filter((b) => b.dueAt).sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!));
  const discussion = [...detail.buckets.filter((b) => !b.dueAt).flatMap((b) => b.items), ...detail.unlabeled].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  );
  const marked = grades.filter((g) => g.percent !== null);
  const avg = marked.length ? Math.round(marked.reduce((n, g) => n + (g.percent ?? 0), 0) / marked.length) : null;

  return (
    <PageFrame
      title={
        <>
          {detail.unit.code} <span {...stylex.props(ui.muted)} style={{ fontWeight: 500 }}>
            {detail.unit.shortName}
          </span>
        </>
      }
      subtitle={detail.unit.term || undefined}
      wide
      actions={back}
    >
      <div {...stylex.props(s.srcRow)}>
        <span>From</span>
        {detail.unit.sources.map((src) => (
          <span key={src.id} {...stylex.props(s.src)}>
            <SourceDot hue={src.hue} size={6} />
            {src.name}
          </span>
        ))}
      </div>

      <div {...stylex.props(s.split)}>
        <div {...stylex.props(s.col)}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(s.sectionHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Assessments</h2>
              <span {...stylex.props(ui.muted, ui.small)}>Open one to see its pages and threads</span>
            </div>
            {assessments.length === 0 ? (
              <p {...stylex.props(s.empty)}>No assessments found yet.</p>
            ) : (
              <>
                <div {...stylex.props(s.colHeads)} aria-hidden="true">
                  <span>Assessment</span>
                  <span>Due</span>
                  <span>Status</span>
                  <span {...stylex.props(s.right)}>Mark</span>
                  <span />
                </div>
                <Accordion.Root {...stylex.props(s.list)}>
                  {assessments.map((b) => {
                    const grade = gradeFor(b.label);
                    const st = assessmentState(b, grade, nowMs);
                    const ring = dueStatus(b.dueAt, st.tone === "ok", nowMs);
                    return (
                      <Accordion.Item key={b.bucket} value={b.bucket} className={(state) => stylex.props(s.item, state.open && s.itemOpen).className ?? ""}>
                        <Accordion.Header {...stylex.props(s.header)}>
                          <Accordion.Trigger {...stylex.props(s.trigger)}>
                            <span {...stylex.props(s.name)}>
                              <StatusRing status={ring} size={14} />
                              <span {...stylex.props(s.ellipsis)}>{b.label}</span>
                            </span>
                            <span {...stylex.props(s.due)}>
                              {formatIn(b.dueAt!, zone, { weekday: "short", day: "numeric", month: "short" })}
                              <span {...stylex.props(s.dueSub)}>{relativeTime(b.dueAt!, nowMs)}</span>
                            </span>
                            <span {...stylex.props(s.state, st.tone === "ok" && s.stateOk, st.tone === "late" && s.stateLate, st.tone === "soon" && s.stateSoon)}>
                              {st.text}
                            </span>
                            <span {...stylex.props(s.mark)}>
                              {grade ? (grade.percent !== null ? `${Math.round(grade.percent)}%` : grade.grade) : <span {...stylex.props(s.quiet)}>—</span>}
                            </span>
                            <ChevronDown size={15} aria-hidden="true" data-chevron="" {...stylex.props(s.chevron)} />
                          </Accordion.Trigger>
                        </Accordion.Header>
                        <Accordion.Panel
                          className={(state) =>
                            stylex.props(s.panel, (state.transitionStatus === "starting" || state.transitionStatus === "ending") && s.panelClosed).className ?? ""
                          }
                        >
                          <div {...stylex.props(s.panelBody)}>
                            <p {...stylex.props(s.panelLabel)}>Matched to this assessment</p>
                            {b.items.map((item) => (
                              <div key={`${item.source}:${item.itemId}`} data-task-card="" {...stylex.props(s.linkRow)}>
                                <SourceDot hue={item.sourceHue} size={6} />
                                <ItemLink item={item} />
                                <JudgedTag judged={item.judged} />
                                <span {...stylex.props(s.linkKind)}>
                                  {item.sourceName} {item.kind}
                                </span>
                                <MoveMenu item={item} targets={detail.targets} onMove={(i, t) => void moveItem(i, t)} />
                              </div>
                            ))}
                          </div>
                        </Accordion.Panel>
                      </Accordion.Item>
                    );
                  })}
                </Accordion.Root>
              </>
            )}
          </section>

          {detail.judgedChanges && detail.judgedChanges.length > 0 ? (
            <section {...stylex.props(ui.card)} aria-label="Staff changes, judged by Gemini">
              <div {...stylex.props(s.sectionHead)}>
                <h2 {...stylex.props(ui.cardTitle)}>Staff changes</h2>
                <span {...stylex.props(ui.muted, ui.small)} title="Gemini reads new forum posts and staff replies and judges whether staff changed what you must do. Shown for the last 30 days. Open a post to check.">
                  Judged by Gemini · can be wrong
                </span>
              </div>
              {detail.judgedChanges.map((item, i) => (
                <div key={`${item.source}:${item.itemId}`} data-task-card="" {...stylex.props(s.discRow, i === 0 && s.discFirst)}>
                  <SourceDot hue={item.sourceHue} size={6} />
                  <ItemLink item={item} />
                  <span {...stylex.props(s.judgedAbout)} title={judgedAbout(item.judged) ?? undefined}>{judgedAbout(item.judged) ?? `${item.sourceName} ${item.kind}`}</span>
                </div>
              ))}
            </section>
          ) : null}

          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(s.sectionHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Threads and pages</h2>
              <span {...stylex.props(ui.muted, ui.small)}>Not tied to one assessment</span>
            </div>
            {discussion.length === 0 ? (
              <p {...stylex.props(s.empty)}>Nothing else yet.</p>
            ) : (
              discussion.slice(0, 20).map((item, i) => (
                <div key={`${item.source}:${item.itemId}`} data-task-card="" {...stylex.props(s.discRow, i === 0 && s.discFirst)}>
                  <SourceDot hue={item.sourceHue} size={6} />
                  <ItemLink item={item} />
                  <JudgedTag judged={item.judged} />
                  <span {...stylex.props(s.linkKind)}>
                    {item.sourceName} {item.kind}
                  </span>
                  <span {...stylex.props(s.time)}>{relativeTime(item.timestamp, nowMs)}</span>
                  <MoveMenu item={item} targets={detail.targets} onMove={(i2, t) => void moveItem(i2, t)} />
                </div>
              ))
            )}
          </section>
        </div>

        <div {...stylex.props(s.col)}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(s.sectionHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Marks</h2>
              <Link href="/panel/grades/" {...stylex.props(ui.moreLink)}>
                Grades <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(ui.cardBody, s.sideBody)}>
              {marked.length === 0 ? (
                <p {...stylex.props(ui.muted)} style={{ margin: 0, fontSize: text.small }}>
                  No marks released yet.
                </p>
              ) : (
                <>
                  <div {...stylex.props(s.avg)}>
                    <span {...stylex.props(s.avgNum)}>{avg}%</span>
                    <span {...stylex.props(ui.muted, ui.small)}>average of {marked.length} marked</span>
                  </div>
                  {marked.map((g, i) => (
                    <div key={g.itemId} {...stylex.props(s.sideRow, i === 0 && s.sideFirst)}>
                      <span {...stylex.props(s.ellipsis)}>{g.title}</span>
                      <span {...stylex.props(s.sideSub)}>{g.grade ?? `${g.percent}%`}</span>
                    </div>
                  ))}
                </>
              )}
            </div>
          </section>

          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(s.sectionHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Latest changes</h2>
              <Link href={`/panel/changes/?course=${encodeURIComponent(detail.unit.code)}`} {...stylex.props(ui.moreLink)}>
                All <ArrowRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(ui.cardBody, s.sideBody)}>
              {detail.changes.length === 0 ? (
                <p {...stylex.props(ui.muted)} style={{ margin: 0, fontSize: text.small }}>
                  No changes yet.
                </p>
              ) : (
                detail.changes
                  .filter((ch, i, all) => all.findIndex((x) => x.source === ch.source && x.itemId === ch.itemId) === i)
                  .slice(0, 8)
                  .map((ch, i) => (
                  <div key={ch.seq} {...stylex.props(s.sideRow, i === 0 && s.sideFirst)}>
                    <span {...stylex.props(s.ellipsis)}>{ch.title}</span>
                    <span {...stylex.props(s.sideSub)}>{describeChange(ch, zone)}</span>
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
