"use client";

import React, { Suspense, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Search, Sparkles } from "lucide-react";
import { EventGlyph } from "@/components/StatusIcon";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { describeChange } from "@/lib/changes";
import { dayKey, formatIn, internalHref } from "@/lib/date";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { SerializedChange } from "@/types";

const s = stylex.create({
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
    marginBottom: 16,
  },
  filterWrap: {
    position: "relative",
    minWidth: 190,
    flex: "0 1 240px",
  },
  filterIcon: {
    position: "absolute",
    left: 11,
    top: "50%",
    transform: "translateY(-50%)",
    color: colors.muted,
    pointerEvents: "none",
  },
  filterInput: {
    paddingLeft: 30,
    height: 30,
  },
  dayHeading: {
    marginTop: 24,
    marginBottom: 2,
    paddingBottom: 6,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  dayHeadingFirst: {
    marginTop: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingTop: 8,
    paddingBottom: 8,
  },
  rowFirst: {
    borderTopWidth: 0,
  },
  body: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    minWidth: 0,
    flex: 1,
  },
  title: {
    fontWeight: 500,
    color: colors.fg,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  // What happened leads the row in its own column, so the eye can run down it.
  what: {
    width: 132,
    flexShrink: 0,
    fontSize: text.small,
    color: colors.fg2,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontVariantNumeric: "tabular-nums",
    display: { default: "block", "@media (max-width: 640px)": "none" },
  },
  earlier: {
    fontSize: text.caption,
    color: colors.muted,
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  course: {
    fontSize: text.caption,
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontVariantNumeric: "tabular-nums",
    flexShrink: 0,
  },
  time: {
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
});

type FilterType = "" | "deadlines" | "grades" | "notices" | "new";

const TYPE_MAP: Record<Exclude<FilterType, "">, string[]> = {
  deadlines: ["deadline.changed"],
  grades: ["grade.changed"],
  notices: ["notice.posted"],
  new: ["item.added"],
};

function ChangesContent() {
  const params = useSearchParams();
  const { data } = usePanelData();
  const [typeFilter, setTypeFilterState] = useState<FilterType>(() => {
    const t = params.get("type");
    return t === "deadlines" || t === "grades" || t === "notices" || t === "new" ? t : "";
  });
  const [course, setCourseState] = useState<string>(() => params.get("course") ?? "");
  const [text, setText] = useState("");

  const syncUrl = useCallback((nextType: FilterType, nextCourse: string) => {
    const q = new URLSearchParams();
    if (nextType) q.set("type", nextType);
    if (nextCourse) q.set("course", nextCourse);
    const qs = q.toString();
    window.history.replaceState(null, "", qs ? `/panel/changes/?${qs}` : "/panel/changes/");
  }, []);

  const setTypeFilter = useCallback(
    (next: FilterType) => {
      setTypeFilterState(next);
      syncUrl(next, course);
    },
    [course, syncUrl],
  );

  const setCourse = useCallback(
    (next: string) => {
      setCourseState(next);
      syncUrl(typeFilter, next);
    },
    [syncUrl, typeFilter],
  );

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = text.trim().toLowerCase();
    return data.changes.filter((ch) => {
      if (typeFilter && !TYPE_MAP[typeFilter].includes(ch.type)) return false;
      if (course && ch.course !== course) return false;
      if (q && !`${ch.title} ${ch.course ?? ""} ${ch.sourceName} ${ch.type}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [course, data, text, typeFilter]);

  const zone = data?.meta.timezone ?? "Australia/Melbourne";

  // One row per item: a thread that was posted and then answered shows once, at its latest change.
  const { seen, dayGroups } = useMemo(() => {
    const seenMap = new Map<string, number>();
    const folded: SerializedChange[] = [];
    for (const ch of [...filtered].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
      const key = `${ch.source}:${ch.itemId}`;
      const prev = seenMap.get(key);
      if (prev !== undefined) {
        seenMap.set(key, prev + 1);
        continue;
      }
      seenMap.set(key, 0);
      folded.push(ch);
    }
    const byDay = new Map<string, SerializedChange[]>();
    for (const ch of folded) {
      const dk = dayKey(ch.createdAt, zone);
      const list = byDay.get(dk);
      if (list) list.push(ch);
      else byDay.set(dk, [ch]);
    }
    return { seen: seenMap, dayGroups: [...byDay.entries()] };
  }, [filtered, zone]);

  if (!data) return null;
  const todayDk = dayKey(data.meta.now, zone);
  const yesterdayDk = dayKey(new Date(Date.parse(data.meta.now) - 86_400_000).toISOString(), zone);

  return (
    <PageFrame title="Changes" subtitle="New posts, moved deadlines and grades from your units." wide={false}>
      <div {...stylex.props(s.toolbar)}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <SegmentedControl
            layoutKey="changes-type"
            value={typeFilter}
            onChange={setTypeFilter}
            ariaLabel="Filter change type"
            options={[
              { value: "", label: "All" },
              { value: "deadlines", label: "Deadlines" },
              { value: "grades", label: "Grades" },
              { value: "notices", label: "Notices" },
              { value: "new", label: "New" },
            ]}
          />
          {data.courses.length > 0 ? (
            <SegmentedControl
              layoutKey="changes-course"
              value={course}
              onChange={setCourse}
              ariaLabel="Filter by unit"
              options={[{ value: "", label: "All units" }, ...data.courses.map((c) => ({ value: c, label: c }))]}
            />
          ) : null}
        </div>
        <div {...stylex.props(s.filterWrap)}>
          <Search size={14} {...stylex.props(s.filterIcon)} />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Filter changes…"
            aria-label="Filter changes"
            {...stylex.props(ui.input, s.filterInput)}
          />
        </div>
      </div>

      {dayGroups.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <Sparkles size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>No changes match those filters.</span>
          </div>
        </section>
      ) : (
        <section>
          <div>
            {dayGroups.map(([dk, items], gi) => {
              const heading =
                dk === todayDk
                  ? "Today"
                  : dk === yesterdayDk
                    ? "Yesterday"
                    : formatIn(items[0].createdAt, zone, { weekday: "long", day: "numeric", month: "short" });
              return (
                <div key={dk}>
                  <h2 {...stylex.props(s.dayHeading, gi === 0 && s.dayHeadingFirst)}>{heading}</h2>
                  {items.map((ch, idx) => {
                    const href = internalHref(ch.href);
                    const note = describeChange(ch, zone);
                    const title = href && ch.external ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.title)}>
                        {ch.title}
                      </a>
                    ) : href ? (
                      <Link href={href} {...stylex.props(s.title)}>
                        {ch.title}
                      </Link>
                    ) : (
                      <span {...stylex.props(s.title)}>{ch.title}</span>
                    );
                    const rowProps = stylex.props(s.row, idx === 0 && s.rowFirst);
                    return (
                      <div key={ch.seq} {...rowProps} className={`${rowProps.className ?? ""} unicorn-cv-row`}>
                        <EventGlyph type={ch.type} size={14} />
                        <span {...stylex.props(s.what)}>{note ?? "Updated"}</span>
                        <div {...stylex.props(s.body)}>
                          {title}
                          {seen.get(`${ch.source}:${ch.itemId}`) ? (
                            <span {...stylex.props(s.earlier)}>
                              +{seen.get(`${ch.source}:${ch.itemId}`)} earlier
                            </span>
                          ) : null}
                        </div>
                        {ch.course ? (
                          <Link href={`/panel/units/?code=${encodeURIComponent(ch.course)}`} {...stylex.props(s.course)}>
                            {ch.course}
                          </Link>
                        ) : null}
                        <span {...stylex.props(s.time)}>
                          {formatIn(ch.createdAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </PageFrame>
  );
}

export default function ChangesPage() {
  return (
    <Suspense fallback={null}>
      <ChangesContent />
    </Suspense>
  );
}
