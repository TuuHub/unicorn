// Marks from the sources, as the Grades page and the Overview show them.

export interface GradeRow {
  itemId: string;
  title: string;
  url: string | null;
  course: string | null;
  updatedAt: string;
  grade: string | null;
  range: string | null;
  status: string | null;
  feedback: string | null;
  order: number;
}

export async function loadGrades(db: D1Database): Promise<GradeRow[]> {
  // Moodle's gradebook gives one `grade` item per activity. A site without one only puts a grade
  // facet on the assessment, so those count too, but only for a source with no gradebook rows, or
  // every Moodle mark would show twice.
  const rows = await db
    .prepare(
      `SELECT i.source, i.kind, i.item_id, i.title, i.url, i.course, i.updated_at, f.data_json
       FROM items i
       JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'grade'
       WHERE i.archived_at IS NULL AND i.kind IN ('grade', 'assessment')`,
    )
    .all<{ source: string; kind: string; item_id: string; title: string; url: string | null; course: string | null; updated_at: string; data_json: string }>();
  const gradebooks = new Set(rows.results.filter((row) => row.kind === "grade").map((row) => row.source));
  const text = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" && value.trim() ? value.trim() : null;
  return rows.results
    .filter((row) => row.kind === "grade" || !gradebooks.has(row.source))
    .map((row) => {
      const data = JSON.parse(row.data_json) as Record<string, unknown>;
      return {
        itemId: row.item_id,
        title: row.title,
        url: row.url,
        course: row.course,
        updatedAt: row.updated_at,
        grade: text(data.grade),
        range: text(data.range),
        status: text(data.status),
        feedback: text(data.feedback),
        order: typeof data.order === "number" ? data.order : 0,
      };
    });
}
