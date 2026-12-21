"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { InlineMarkdown, MarkdownText } from "@/lib/markdown";
import { StatusGlyph } from "@/lib/plan-tasks";
import { usePanelActions } from "@/store/PanelProvider";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import type { MeBlock } from "@/types";

const s = stylex.create({
  heading: {
    marginTop: { default: 14, ":first-child": 0 },
    marginBottom: 4,
    fontSize: text.small,
    lineHeight: leading.small,
    fontWeight: 600,
    color: colors.fg,
  },
  tasks: { margin: 0, marginBottom: 8, padding: 0, listStyle: "none" },
  task: { display: "flex", alignItems: "flex-start", gap: 6, paddingTop: 3, paddingBottom: 3 },
  tick: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 24,
    height: 24,
    marginTop: -2,
    marginLeft: -4,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  label: { minWidth: 0, fontSize: text.body, lineHeight: leading.body, color: colors.fg, overflowWrap: "anywhere" },
  labelDone: { color: colors.muted, textDecorationLine: "line-through", textDecorationColor: colors.faint },
});

/** One section of the student's page as they read it: its prose, day headings, and tasks they can tick. */
export const MeBlocks = React.memo(function MeBlocks({ blocks }: { blocks: MeBlock[] }) {
  const { setTask } = usePanelActions();
  return (
    <div>
      {blocks.map((block, index) => {
        if (block.type === "prose") return <MarkdownText key={index} markdown={block.markdown} />;
        if (block.type === "heading")
          return (
            <h3 key={index} {...stylex.props(s.heading)}>
              <InlineMarkdown text={block.text} />
            </h3>
          );
        return (
          <ul key={index} {...stylex.props(s.tasks)}>
            {block.items.map(({ line, status, text: label }) => {
              const done = status === "done";
              return (
                <li key={line} {...stylex.props(s.task)}>
                  <button type="button" role="checkbox" aria-checked={done} aria-label={label} onClick={() => setTask(line, label, done ? "todo" : "done")} {...stylex.props(s.tick)}>
                    <StatusGlyph status={status} />
                  </button>
                  <span {...stylex.props(s.label, done && s.labelDone)}>
                    <InlineMarkdown text={label} />
                  </span>
                </li>
              );
            })}
          </ul>
        );
      })}
    </div>
  );
});
