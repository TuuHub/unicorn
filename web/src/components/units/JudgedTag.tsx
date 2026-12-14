"use client";

import * as stylex from "@stylexjs/stylex";
import { ui } from "@/styles/primitives";
import type { Judged } from "@/types";

/** "gemini-decision-1" → "Gemini". The raw model name stays in the tooltip. */
function judgeName(judge: string): string {
  if (judge === "student") return "You";
  if (judge.startsWith("gemini")) return "Gemini";
  return judge;
}

/**
 * The forum judge's reading of a post, as one quiet tag: shown only when it says staff changed
 * what the student must do. It is a model's reading, never something the forum says, and the tag
 * and its tooltip both say who judged it.
 */
export function JudgedTag({ judged }: { judged?: Judged | null }) {
  const change = judged?.change;
  if (!change || change.answer !== "changed") return null;
  const who = judgeName(change.judge);
  const sure = change.judge === "student" ? "" : ` (${Math.round(change.probability * 100)}% sure)`;
  const tip =
    change.judge === "student"
      ? "You marked this post as changing what you must do."
      : `${who} read this post and judged that staff changed what you must do${sure}. It can be wrong: open the post to check. Judged by ${change.judge}.`;
  return (
    <span {...stylex.props(ui.badge)} title={tip} aria-label={tip}>
      Changes requirements · {who}
    </span>
  );
}

/** One line for a judged change: which assessment it is about, by the same rules as the tag. */
export function judgedAbout(judged?: Judged | null): string | null {
  const link = judged?.assessment;
  if (!link) return null;
  return `${link.uncertain ? "maybe about" : "about"} ${link.title}`;
}

/** Every judgment on one post, in a sentence, for the post's own page. Null when nothing was judged. */
export function judgedSentence(judged?: Judged | null): string | null {
  if (!judged) return null;
  const pct = (p: number) => `${Math.round(p * 100)}% sure`;
  const model: string[] = [];
  const mine: string[] = [];
  let modelName = "";
  if (judged.change) {
    const { answer, probability, judge } = judged.change;
    const what = answer === "changed" ? "staff changed what you must do" : "staff only clarified an existing requirement";
    if (judge === "student") mine.push(what);
    else (model.push(`${what} (${pct(probability)})`), (modelName = judgeName(judge)));
  }
  if (judged.assessment) {
    const { title, probability, uncertain, judge } = judged.assessment;
    if (judge === "student") mine.push(`it is about ${title}`);
    else (model.push(`${uncertain ? "it may be" : "it is"} about ${title} (${pct(probability)})`), (modelName = judgeName(judge)));
  }
  const out: string[] = [];
  if (model.length) out.push(`${modelName} read this thread: ${model.join("; ")}. It can be wrong, so check the staff replies.`);
  if (mine.length) out.push(`You marked that ${mine.join(" and ")}.`);
  return out.length ? out.join(" ") : null;
}
