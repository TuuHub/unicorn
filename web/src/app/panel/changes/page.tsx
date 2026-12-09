"use client";

import React, { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Search, Sparkles } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { dayKey, formatIn, internalHref } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors } from "@/styles/tokens.stylex";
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
    paddingLeft: 32,
    borderRadius: 999,
    height: 32,
  },
  dayHeading: {
    marginTop: 18,
    marginBottom: 8,
    fontSize: 12,
    fontWeight: 600,
    color: colors.muted,
  },
  dayHeadingFirst: {
    marginTop: 0,
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 11,
    paddingBottom: 11,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  rowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    marginTop: 4,
    fontSize: 12.5,
    color: colors.muted,
  },
  time: {
    fontSize: 12,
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

function describeDelta(ch: SerializedChange): React.ReactNode {
  if (ch.before == null && ch.after == null) return null;
  const fmt = (v: unknown) => {
    if (v == null) return "none";
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
    if (typeof v === "object") {
      const obj = v as Record<string, unknown>;
      return String(obj.grade ?? obj.dueAt ?? obj.state ?? JSON.stringify(v));
    }
    return String(v);
  };
  return (
    <span>
      <s style={{ opacity: 0.6 }}>{fmt(ch.before)}</s> → <strong>{fmt(ch.after)}</strong>
    </span>
  );
}

function ChangesContent() {
  const params = useSearchParams();
  const { data } = usePanel();
  const [typeFilter, setTypeFilter] = useState<FilterType>(() => {
    const t = params.get("type");
    return t === "deadlines" || t === "grades" || t === "notices" || t === "new" ? t : "";
  });
  const [course, setCourse] = useState<string>(() => params.get("course") ?? "");
  const [text, setText] = useState("");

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

  if (!data) return null;
  const zone = data.meta.timezone;
  const todayDk = dayKey(data.meta.now, zone);
  const yesterdayDk = dayKey(new Date(Date.parse(data.meta.now) - 86_400_000).toISOString(), zone);

  const byDay = new Map<string, SerializedChange[]>();
  for (const ch of filtered) {
    const dk = dayKey(ch.createdAt, zone);
    byDay.set(dk, [...(byDay.get(dk) ?? []), ch]);
  }
  const dayGroups = [...byDay.entries()];

  return (
    <PageFrame title="Changes" subtitle="Every new post, moved deadline, grade release and edit across your connected sources." wide>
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
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody)}>
            {dayGroups.map(([dk, items], gi) => {
              const heading =
                dk === todayDk
                  ? "Today"
                  : dk === yesterdayDk
                    ? "Yesterday"
                    : formatIn(items[0].createdAt, zone, { weekday: "long", day: "numeric", month: "short" });
              return (
                <div key={dk}>
                  <h3 {...stylex.props(s.dayHeading, gi === 0 && s.dayHeadingFirst)}>{heading}</h3>
                  {items.map((ch, idx) => {
                    const href = internalHref(ch.href);
                    const tone =
                      ch.type === "deadline.changed"
                        ? ui.badgeWarn
                        : ch.type === "grade.changed"
                          ? ui.badgeOk
                          : ch.type === "notice.posted"
                            ? ui.badgeOpal
                            : ch.type === "item.archived"
                              ? ui.badgeDanger
                              : undefined;
                    const label = ch.type.replace(".", " ");
                    const delta = describeDelta(ch);
                    return (
                      <div key={ch.seq} {...stylex.props(s.row, idx === 0 && s.rowFirst)}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            {ch.course ? (
                              <Link href={`/panel/units/?code=${encodeURIComponent(ch.course)}`} {...stylex.props(ui.badge, ui.badgeCourse)}>
                                {ch.course}
                              </Link>
                            ) : null}
                            {href && ch.external ? (
                              <a href={href} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
                                {ch.title}
                              </a>
                            ) : href ? (
                              <Link href={href} style={{ fontWeight: 500 }}>
                                {ch.title}
                              </Link>
                            ) : (
                              <span style={{ fontWeight: 500 }}>{ch.title}</span>
                            )}
                          </div>
                          <div {...stylex.props(s.meta)}>
                            <span {...stylex.props(ui.badge, tone)}>{label}</span>
                            <SourceDot hue={ch.sourceHue} size={6} />
                            <span>{ch.sourceName}</span>
                            <span>·</span>
                            <span>{ch.kind}</span>
                            {delta ? (
                              <>
                                <span>·</span>
                                {delta}
                              </>
                            ) : null}
                          </div>
                        </div>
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
