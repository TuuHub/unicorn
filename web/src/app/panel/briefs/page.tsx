"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, FileText } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { formatIn, relativeTime } from "@/lib/date";
import { MarkdownText } from "@/lib/markdown";
import { EASE_OUT } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { SerializedBrief } from "@/types";

const s = stylex.create({
  sectionHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 22,
    marginBottom: 10,
  },
  sectionHeadFirst: {
    marginTop: 0,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 14.5,
    fontWeight: 600,
    color: colors.fg,
  },
  briefCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    boxShadow: colors.shadowCard,
    marginBottom: 12,
    overflow: "hidden",
    transitionProperty: "background-color, box-shadow, opacity",
    transitionDuration: "180ms",
  },
  briefRead: {
    backgroundColor: "transparent",
    boxShadow: `inset 0 0 0 1px ${colors.separator}`,
  },
  briefHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    width: "100%",
    paddingTop: 14,
    paddingBottom: 14,
    paddingLeft: 16,
    paddingRight: 16,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    cursor: "pointer",
  },
  briefTitle: {
    margin: 0,
    fontSize: 15,
    fontWeight: 600,
    color: colors.fg,
  },
  briefTitleRead: {
    color: colors.muted,
    fontWeight: 500,
  },
  briefMeta: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginTop: 5,
    flexWrap: "wrap",
  },
  briefBody: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    marginLeft: 16,
    marginRight: 16,
    paddingTop: 14,
    paddingBottom: 14,
  },
  briefActions: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 10,
    marginTop: 12,
  },
});

function BriefCard({
  brief,
  zone,
  nowMs,
  defaultOpen,
  onMarkRead,
  onMarkUnread,
}: {
  brief: SerializedBrief;
  zone: string;
  nowMs: number;
  defaultOpen: boolean;
  onMarkRead: () => void;
  onMarkUnread: () => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isRead = Boolean(brief.readAt);

  return (
    <motion.article
      layout
      transition={{ duration: 0.2, ease: EASE_OUT }}
      data-brief-id={brief.id}
      {...stylex.props(s.briefCard, isRead && s.briefRead)}
    >
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} {...stylex.props(s.briefHead)}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 {...stylex.props(s.briefTitle, isRead && s.briefTitleRead)}>{brief.title}</h2>
          <div {...stylex.props(s.briefMeta)}>
            <span {...stylex.props(ui.badge)}>{brief.kind}</span>
            <span {...stylex.props(ui.muted, ui.small)}>
              {formatIn(brief.createdAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })} ·{" "}
              {relativeTime(brief.createdAt, nowMs)}
            </span>
          </div>
        </div>
        <ChevronDown
          size={16}
          style={{
            opacity: 0.55,
            flexShrink: 0,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 160ms cubic-bezier(0.23,1,0.32,1)",
          }}
        />
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            style={{ overflow: "hidden" }}
          >
            <div {...stylex.props(s.briefBody)}>
              <MarkdownText markdown={brief.body} />
              <div {...stylex.props(s.briefActions)}>
                {isRead ? (
                  <>
                    <span {...stylex.props(ui.muted, ui.small)}>
                      Read {brief.readAt ? relativeTime(brief.readAt, nowMs) : "just now"}
                    </span>
                    <button type="button" onClick={onMarkUnread} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                      Mark unread
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-mark-read
                    onClick={() => {
                      setOpen(false);
                      onMarkRead();
                    }}
                    {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                  >
                    <Check size={13} strokeWidth={2} />
                    <span>Mark read</span>
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.article>
  );
}

export default function BriefsPage() {
  const { data, markBriefRead, markBriefUnread, markAllBriefsRead } = usePanel();
  if (!data) return null;

  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const unread = data.briefs.filter((b) => !b.readAt);
  const read = data.briefs.filter((b) => b.readAt);

  return (
    <PageFrame
      title="Briefs"
      subtitle="What the daily digest and scheduled playbooks filed. An agent reads unread briefs at the start of a session, then marks them read."
      wide={false}
    >
      {data.briefs.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <FileText size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>No briefs yet. The daily digest and scheduled playbooks file them here.</span>
          </div>
        </section>
      ) : (
        <>
          {unread.length > 0 ? (
            <section data-briefs-unread>
              <div {...stylex.props(s.sectionHead, s.sectionHeadFirst)}>
                <h2 {...stylex.props(s.sectionTitle, ui.tabular)}>
                  Unread · {unread.length}
                </h2>
                <button type="button" onClick={markAllBriefsRead} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                  <Check size={13} strokeWidth={2} />
                  <span>Mark all read</span>
                </button>
              </div>
              {unread.map((b) => (
                <BriefCard
                  key={b.id}
                  brief={b}
                  zone={zone}
                  nowMs={nowMs}
                  defaultOpen
                  onMarkRead={() => markBriefRead(b.id)}
                  onMarkUnread={() => markBriefUnread(b.id)}
                />
              ))}
            </section>
          ) : null}

          {read.length > 0 ? (
            <section data-briefs-read>
              <div {...stylex.props(s.sectionHead, unread.length === 0 && s.sectionHeadFirst)}>
                <h2 {...stylex.props(s.sectionTitle, ui.tabular)}>
                  Read · {read.length}
                </h2>
              </div>
              {read.map((b) => (
                <BriefCard
                  key={b.id}
                  brief={b}
                  zone={zone}
                  nowMs={nowMs}
                  defaultOpen={false}
                  onMarkRead={() => markBriefRead(b.id)}
                  onMarkUnread={() => markBriefUnread(b.id)}
                />
              ))}
            </section>
          ) : null}
        </>
      )}
    </PageFrame>
  );
}
