// Moodle's gradebook has a mark and the marker's comment. Whether the marker also returned a file or
// filled in a rubric is only on the assignment's own page. Asked for "the feedback file", an agent
// read the marks, stopped there, and never said that there is none. So the marks bring it along.

type Entry = Record<string, unknown>;

/** Assignments looked up for one list, and at once. */
const AT_MOST = 12;
const AT_ONCE = 4;

/** Adds `marker` (comments, files, criteria) to the marked assignments of a grades answer. One that can't be read stays without. */
export async function withMarkers(grades: unknown, readItem: (id: number) => Promise<unknown>): Promise<unknown> {
  const units = (grades as { grades?: Array<{ items?: Entry[] }> } | null)?.grades;
  if (!Array.isArray(units)) return grades;
  const marked = units.flatMap((unit) => unit.items ?? []).filter((item) => item.type === "assign" && typeof item.id === "number" && hasMark(item.grade)).slice(0, AT_MOST);
  const found = new Map<Entry, Entry>();
  const waiting = [...marked];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let item = waiting.shift(); item; item = waiting.shift()) {
        const page = (await readItem(item.id as number).catch(() => null)) as { item?: { feedback?: Entry } } | null;
        if (page?.item) found.set(item, page.item.feedback ?? {});
      }
    }),
  );
  return { ...(grades as Entry), grades: units.map((unit) => ({ ...unit, ...(unit.items ? { items: unit.items.map((item) => (found.has(item) ? { ...item, marker: found.get(item) } : item)) } : {}) })) };
}

const hasMark = (grade: unknown) => grade !== null && grade !== undefined && !["", "-"].includes(String(grade).trim());
