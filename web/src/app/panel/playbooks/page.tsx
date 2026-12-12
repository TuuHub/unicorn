"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { AskChip } from "@/components/AskChip";
import { PageFrame } from "@/components/Shell";
import { relativeTime } from "@/lib/date";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";

const MOBILE = "@media (max-width: 860px)";

const s = stylex.create({
  list: {
    listStyle: "none",
    margin: 0,
    paddingTop: 4,
    paddingBottom: 6,
    paddingLeft: 18,
    paddingRight: 18,
  },
  row: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 14rem) minmax(0, 1fr) 10rem",
      [MOBILE]: "minmax(0, 1fr)",
    },
    gap: "8px 28px",
    paddingTop: 16,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    alignItems: "start",
  },
  head: {
    borderTopWidth: 0,
    paddingTop: 12,
    paddingBottom: 10,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    display: {
      default: "grid",
      [MOBILE]: "none",
    },
  },
  when: {
    fontSize: text.small,
    color: colors.muted,
    textAlign: {
      default: "right",
      [MOBILE]: "left",
    },
    lineHeight: 1.6,
  },
});

export default function PlaybooksPage() {
  const { data } = usePanelData();
  if (!data) return null;

  const nowMs = Date.parse(data.meta.now);


  return (
    <PageFrame
      title="Playbooks"
      subtitle="Routines your agent can run. Ask in your own words, or use the line below."
      wide
    >
      <section {...stylex.props(ui.card)}>
        <ul {...stylex.props(s.list)}>
          <li {...stylex.props(s.row, s.head)}>
            <span>Playbook</span>
            <span>What it does</span>
            <span {...stylex.props(s.when)}>Runs</span>
          </li>
          {data.playbooks.map((pb) => (
            <li key={pb.id} {...stylex.props(s.row)}>
              <div>
                <h2 {...stylex.props(ui.cardTitle)}>{pb.title}</h2>
                <p {...stylex.props(ui.cardSub)}>Produces {pb.output}</p>
              </div>
              <div>
                <p style={{ margin: "0 0 10px", fontSize: text.body, maxWidth: "60ch" }}>{pb.does}</p>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span {...stylex.props(ui.muted, ui.small)}>Say</span>
                  <AskChip line={pb.ask} />
                </div>
                {pb.lastRunAt ? (
                  <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "8px 0 0" }}>
                    Last ran {relativeTime(pb.lastRunAt, nowMs)} · {pb.runCount} brief{pb.runCount === 1 ? "" : "s"} so far
                  </p>
                ) : null}
              </div>
              <div {...stylex.props(s.when)}>
                {pb.schedule.length > 0 ? pb.schedule.map((line, i) => <div key={i}>{line.replace(/^./, (c) => c.toUpperCase())}</div>) : "When you ask"}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PageFrame>
  );
}
