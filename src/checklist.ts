// Task lines in Markdown: "- [ ] text", "- [x] text", and "- [/] text" for one that is under way.
// Setting one changes only its marker; everything else keeps its exact text and line endings.

export type TaskStatus = "todo" | "doing" | "done";

export interface Task {
  /** Zero-based line in the text it came from. */
  line: number;
  status: TaskStatus;
  text: string;
}

const TASK_LINE = /^(\s*[-*]\s+\[)( |x|X|\/)(\]\s+)(.*?)(\r?)$/;
const MARK: Record<TaskStatus, string> = { todo: " ", doing: "/", done: "x" };

function statusOf(mark: string): TaskStatus {
  return mark === "/" ? "doing" : mark === " " ? "todo" : "done";
}

export function listTasks(markdown: string): Task[] {
  return markdown.split("\n").flatMap((raw, line) => {
    const match = TASK_LINE.exec(raw);
    return match ? [{ line, status: statusOf(match[2]!), text: match[4]! }] : [];
  });
}

export function setTaskStatus(markdown: string, line: number, status: TaskStatus): string {
  const lines = markdown.split("\n");
  const match = TASK_LINE.exec(lines[line] ?? "");
  if (!match) return markdown;
  lines[line] = `${match[1]}${MARK[status]}${match[3]}${match[4]}${match[5]}`;
  return lines.join("\n");
}
