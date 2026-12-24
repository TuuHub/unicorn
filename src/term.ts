// The units the student is in now, from the course identity on every live item (v_courses): one
// row per unit code, with the sites it is on, for the latest term the sources name.

import { normalizeCourseCode, normalizeTerm, parseTerm, termOrder } from "./kernel/courses";

export interface TermCourse {
  code: string;
  title: string | null;
  term: string | null;
  sources: string[];
}

const SOURCE_LABELS: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-ontrack": "OnTrack",
};

export async function loadTermCourses(db: D1Database): Promise<TermCourse[]> {
  const rows = await db
    .prepare(
      `SELECT code, term, title, source FROM v_courses
       WHERE code IS NOT NULL AND code <> ''
       ORDER BY code, term`,
    )
    .all<{ code: string; term: string | null; title: string | null; source: string }>();
  const byCode = new Map<string, TermCourse>();
  for (const row of rows.results) {
    // Moodle's "FIT2004_S2_2026" and Ed's "FIT2004" are one unit: group by the bare code,
    // the same one structural labelling writes to items.course. A Moodle hub or portal
    // ("SOIT Student HUB UG") has no unit code and is not a unit.
    const raw = String(row.code);
    const code = normalizeCourseCode(raw);
    if (!code) continue;
    // Moodle leaves the term column empty and names the offering in the code or title;
    // Ed says "SEMESTER 2 2026" where Moodle says "S2 2026".
    const term = parseTerm(row.term ?? "") ?? parseTerm(raw) ?? parseTerm(row.title ?? "") ?? normalizeTerm(row.term);
    const entry = byCode.get(code) ?? { code, title: null, term: null, sources: [] };
    entry.title ??= cleanTitle(row.title, code);
    // Prefer the latest term when sources disagree (e.g. "S1 2026" vs "S2 2026").
    if (term && (!entry.term || termOrder(term) > termOrder(entry.term))) {
      entry.term = term;
    }
    const label = SOURCE_LABELS[row.source] ?? row.source;
    if (!entry.sources.includes(label)) {
      entry.sources.push(label);
    }
    byCode.set(code, entry);
  }
  const courses = [...byCode.values()];
  // When terms are known, keep only the most recent term's units: an archived-but-not-yet-retained
  // offering from last semester should not read as "enrolled now".
  const terms = courses.map((course) => course.term).filter((term): term is string => Boolean(term));
  if (terms.length > 0) {
    const latest = terms.sort((left, right) => termOrder(left).localeCompare(termOrder(right))).at(-1)!;
    return courses.filter((course) => !course.term || course.term === latest);
  }
  return courses;
}

function cleanTitle(title: string | null, code: string): string | null {
  if (!title) return null;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = title.replace(new RegExp(`^\\s*${escaped}\\s*[-–—:]?\\s*`, "i"), "").trim();
  return stripped || null;
}
