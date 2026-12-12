// Checklist line utilities for the plan widget (ADR-0037, door-contracts.ts
// Plan.content): task lines are GitHub task items, "- [ ] text" / "- [x] text",
// plus "- [/] text" for a task the student has started (the panel's Achieving
// column). "[/]" counts as not done everywhere a plain checkbox is expected.
// Toggling one item rewrites only that line — the rest of the student's plan
// markdown is untouched, including its exact whitespace and line endings.

const TASK_LINE_RE = /^(\s*[-*]\s+\[)( |x|X|\/)(\]\s+)(.*)$/;
const STATUS_MARK = { todo: " ", doing: "/", done: "x" };

function statusOf(mark) {
  if (mark === "x" || mark === "X") return "done";
  return mark === "/" ? "doing" : "todo";
}

function stripCr(line) {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

export function listChecklistItems(markdown) {
  const lines = String(markdown ?? "").split("\n");
  const items = [];
  for (let index = 0; index < lines.length; index++) {
    const match = TASK_LINE_RE.exec(stripCr(lines[index]));
    if (match) {
      const status = statusOf(match[2]);
      items.push({ line: index, checked: status === "done", status, text: match[4] });
    }
  }
  return items;
}

// Flips exactly one task line's [ ]/[x] and returns the whole document with
// only that line changed, preserving exact LF/CRLF line endings on every line.
// Returns the input unchanged if lineIndex is not a task line.
export function toggleChecklistLine(markdown, lineIndex) {
  const original = String(markdown ?? "");
  const lines = original.split("\n");
  const raw = lines[lineIndex];
  if (raw === undefined) return original;
  const hasCr = raw.endsWith("\r");
  const match = TASK_LINE_RE.exec(hasCr ? raw.slice(0, -1) : raw);
  if (!match) return original;
  const [, prefix, mark, suffix, text] = match;
  const next = statusOf(mark) === "done" ? " " : "x";
  lines[lineIndex] = `${prefix}${next}${suffix}${text}${hasCr ? "\r" : ""}`;
  return lines.join("\n");
}

// Sets one task line to todo, doing or done, changing only its marker while
// preserving exact LF/CRLF line endings on every line.
export function setChecklistStatus(markdown, lineIndex, status) {
  const original = String(markdown ?? "");
  const mark = STATUS_MARK[status];
  if (mark === undefined) return original;
  const lines = original.split("\n");
  const raw = lines[lineIndex];
  if (raw === undefined) return original;
  const hasCr = raw.endsWith("\r");
  const match = TASK_LINE_RE.exec(hasCr ? raw.slice(0, -1) : raw);
  if (!match) return original;
  const [, prefix, , suffix, text] = match;
  lines[lineIndex] = `${prefix}${mark}${suffix}${text}${hasCr ? "\r" : ""}`;
  return lines.join("\n");
}

// Single-pass progress count without allocating intermediate line or item arrays.
export function checklistProgress(markdown) {
  const text = String(markdown ?? "");
  let done = 0;
  let total = 0;
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    const lineEnd = end > start && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
    const match = TASK_LINE_RE.exec(text.slice(start, lineEnd));
    if (match) {
      total++;
      if (match[2] === "x" || match[2] === "X") done++;
    }
    start = end + 1;
  }
  return { done, total };
}
