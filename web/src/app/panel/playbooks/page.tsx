"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { PageFrame } from "@/components/Shell";
import { relativeTime } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors } from "@/styles/tokens.stylex";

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
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
    display: {
      default: "grid",
      [MOBILE]: "none",
    },
  },
  when: {
    fontSize: 12.5,
    color: colors.muted,
    textAlign: {
      default: "right",
      [MOBILE]: "left",
    },
    lineHeight: 1.6,
  },
});

export default function PlaybooksPage() {
  const { data } = usePanel();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  if (!data) return null;

  const nowMs = Date.parse(data.meta.now);

  const copyPrompt = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
    });
  };

  return (
    <PageFrame
      title="Playbooks"
      subtitle="Step-by-step procedures your agent follows. Say the line, launch in Claude or ChatGPT, or pick the prompt from your client."
      wide
    >
      <section {...stylex.props(ui.card)}>
        <ul {...stylex.props(s.list)}>
          <li {...stylex.props(s.row, s.head)}>
            <span>Playbook</span>
            <span>What it does · what to say</span>
            <span {...stylex.props(s.when)}>Runs</span>
          </li>
          {data.playbooks.map((pb) => (
            <li key={pb.id} {...stylex.props(s.row)}>
              <div>
                <h2 {...stylex.props(ui.cardTitle)}>{pb.title}</h2>
                <p {...stylex.props(ui.cardSub)}>Produces {pb.output}</p>
              </div>
              <div>
                <p style={{ margin: "0 0 10px", fontSize: 14, maxWidth: "60ch" }}>{pb.does}</p>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <AskChip line={pb.ask} />
                  <button
                    type="button"
                    onClick={() => copyPrompt(pb.id, pb.ask)}
                    {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                  >
                    {copiedId === pb.id ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedId === pb.id ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "8px 0 0" }}>
                  Prompt <code {...stylex.props(ui.mono)}>{pb.id}</code>
                  {pb.lastRunAt ? ` · last brief ${relativeTime(pb.lastRunAt, nowMs)}, ${pb.runCount} filed` : ""}
                </p>
              </div>
              <div {...stylex.props(s.when)}>
                {pb.schedule.length > 0 ? pb.schedule.map((line, i) => <div key={i}>{line}</div>) : "When you ask"}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PageFrame>
  );
}
