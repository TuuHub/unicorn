// Perception at ingest (ADR-0067). After labelStructure, each forum thread or announcement that has
// a course and no current annotation is shown to the judge once, and the answers are stored as
// annotations. Bounded: at most `limit` items a cycle (Cloudflare's free plan allows 50
// subrequests per invocation, and the sync already uses some), a few at a time, and a failed call
// skips the item until the next cycle. Nothing here fails the cycle or changes an item.
import { bumpDataEpoch } from "../db-cache";
import { ASSESSMENT_KINDS } from "../kernel/courses";
import { GeminiDecisionJudge } from "./gemini-decision";
import { JudgeBlockedError, type Judge } from "./judge";
import { assessmentOptionId, questionsFor, questionVersion, renderItem, type PerceptionItem } from "./questions";

export type PerceptionMode = "off" | "shadow" | "on";

export interface PerceptionEnv {
  GEMINI_API_KEY?: string;
  PERCEPTION_MODE?: string;
  PERCEPTION_MAX_PER_CYCLE?: string;
}

export const DEFAULT_LIMIT = 20;
/** The link is used only at or above this probability; below it the thread reads as uncertain. */
export const LINK_THRESHOLD = 0.7;
const KINDS = ["thread", "announcement"];
const CONCURRENCY = 4;

/** No key means off, whatever the mode says; a key with no mode means shadow. */
export function perceptionMode(env: PerceptionEnv): PerceptionMode {
  if (!env.GEMINI_API_KEY) return "off";
  const mode = (env.PERCEPTION_MODE ?? "").trim().toLowerCase();
  return mode === "off" || mode === "on" ? mode : "shadow";
}

export function judgeFor(env: PerceptionEnv): Judge | null {
  return perceptionMode(env) === "off" ? null : new GeminiDecisionJudge(env.GEMINI_API_KEY!);
}

export interface PerceiveOutcome {
  mode: PerceptionMode;
  judged: number;
  blocked: number;
  failed: number;
  inputTokens: number;
}

interface CandidateRow {
  source: string;
  item_id: string;
  kind: string;
  course: string;
  title: string;
  body: string | null;
  is_staff: number;
  hash: string;
  category: string | null;
  subcategory: string | null;
}

export async function perceive(
  db: D1Database,
  judge: Judge,
  options: { mode: Exclude<PerceptionMode, "off">; limit?: number; now?: () => Date },
): Promise<PerceiveOutcome> {
  const limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  const now = options.now ?? (() => new Date());
  const outcome: PerceiveOutcome = { mode: options.mode, judged: 0, blocked: 0, failed: 0, inputTokens: 0 };
  if (limit === 0) return outcome;

  // The question set differs per course (its assessment titles), so its version does too.
  const assessmentRows = await db
    .prepare(
      `SELECT course, title FROM items
       WHERE archived_at IS NULL AND course IS NOT NULL AND kind IN (${[...ASSESSMENT_KINDS].map(() => "?").join(", ")})
       ORDER BY course, COALESCE(due_at, timestamp), title`,
    )
    .bind(...ASSESSMENT_KINDS)
    .all<{ course: string; title: string }>();
  const titlesByCourse = new Map<string, string[]>();
  for (const row of assessmentRows.results) {
    const titles = titlesByCourse.get(row.course) ?? [];
    if (!titles.includes(row.title)) titles.push(row.title);
    titlesByCourse.set(row.course, titles);
  }
  const courseRows = await db
    .prepare(`SELECT DISTINCT course FROM items WHERE archived_at IS NULL AND course IS NOT NULL AND kind IN (${KINDS.map(() => "?").join(", ")})`)
    .bind(...KINDS)
    .all<{ course: string }>();
  const plan = new Map<string, { questions: ReturnType<typeof questionsFor>; version: string; titles: string[] }>();
  for (const { course } of courseRows.results) {
    const titles = titlesByCourse.get(course) ?? [];
    const questions = questionsFor(course, titles);
    plan.set(course, { questions, version: await questionVersion(questions), titles });
  }
  if (plan.size === 0) return outcome;

  // An item needs judging when its requirement_change row (always asked) is missing, or was made
  // by another model, for another question set, or for other content.
  const versions = JSON.stringify(Object.fromEntries([...plan].map(([course, entry]) => [course, entry.version])));
  const candidates = await db
    .prepare(
      `SELECT i.source, i.item_id, i.kind, i.course, i.title, i.body, i.is_staff,
              COALESCE(i.content_hash, i.updated_at) AS hash,
              json_extract(f.data_json, '$.category') AS category,
              json_extract(f.data_json, '$.subcategory') AS subcategory
       FROM items i
       LEFT JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'discussion-category'
       LEFT JOIN annotations a ON a.source = i.source AND a.item_id = i.item_id AND a.question = 'requirement_change'
       WHERE i.archived_at IS NULL AND i.course IS NOT NULL AND i.kind IN (${KINDS.map(() => "?").join(", ")})
         AND (a.source IS NULL OR a.model != ? OR a.content_hash != COALESCE(i.content_hash, i.updated_at)
              OR a.question_version != json_extract(?, '$."' || i.course || '"'))
       ORDER BY i.timestamp DESC
       LIMIT ?`,
    )
    .bind(...KINDS, judge.model, versions, limit)
    .all<CandidateRow>();

  const insert = db.prepare(
    `INSERT INTO annotations (source, item_id, question, answer, probability, distribution_json, judge, model, question_version, content_hash, input_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, item_id, question) DO UPDATE SET
       answer = excluded.answer, probability = excluded.probability, distribution_json = excluded.distribution_json,
       judge = excluded.judge, model = excluded.model, question_version = excluded.question_version,
       content_hash = excluded.content_hash, input_tokens = excluded.input_tokens, created_at = excluded.created_at`,
  );

  const clearLink = db.prepare(`DELETE FROM annotations WHERE source = ? AND item_id = ? AND question = 'assessment'`);
  const rows = candidates.results;
  let next = 0;
  const statements: D1PreparedStatement[] = [];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, rows.length) }, async () => {
      while (next < rows.length) {
        const row = rows[next++]!;
        const entry = plan.get(row.course);
        if (!entry) continue;
        const item: PerceptionItem = {
          source: row.source,
          itemId: row.item_id,
          kind: row.kind,
          course: row.course,
          title: row.title,
          body: row.body,
          category: row.category,
          subcategory: row.subcategory,
          isStaff: (row.is_staff & 1) === 1 || row.kind === "announcement",
        };
        const at = now().toISOString();
        const bind = (question: string, answer: string, probability: number, distribution: Record<string, number> | null, tokens: number | null) =>
          insert.bind(row.source, row.item_id, question, answer, probability, distribution ? JSON.stringify(distribution) : null, judge.name, judge.model, entry.version, row.hash, tokens, at);
        try {
          const judgment = await judge.judge(renderItem(item), entry.questions);
          if (!judgment.answers.requirement_change) throw new Error("judge left requirement_change unanswered");
          outcome.judged += 1;
          outcome.inputTokens += judgment.inputTokens ?? 0;
          if (!entry.questions.some((question) => question.id === "assessment")) statements.push(clearLink.bind(row.source, row.item_id));
          for (const question of entry.questions) {
            const answer = judgment.answers[question.id];
            if (!answer) continue;
            // Store assessment titles, not option ids: a title outlives a reorder of the list.
            const named = question.id === "assessment" ? nameOptions(answer, entry.titles) : answer;
            statements.push(bind(question.id, named.answer, named.probability, named.distribution, question.id === "requirement_change" ? judgment.inputTokens : null));
          }
        } catch (error) {
          if (error instanceof JudgeBlockedError) {
            outcome.blocked += 1;
            for (const question of entry.questions) statements.push(bind(question.id, "blocked", 0, null, null));
          } else {
            outcome.failed += 1;
          }
        }
      }
    }),
  );
  for (let offset = 0; offset < statements.length; offset += 100) {
    await db.batch(statements.slice(offset, offset + 100));
  }
  if (statements.length > 0) bumpDataEpoch(db);
  return outcome;
}

function nameOptions(answer: { answer: string; probability: number; distribution: Record<string, number> }, titles: string[]) {
  const name = (id: string) => (id === "none" ? "none" : titles[titles.findIndex((_, index) => assessmentOptionId(index) === id)] ?? id);
  return {
    answer: name(answer.answer),
    probability: answer.probability,
    distribution: Object.fromEntries(Object.entries(answer.distribution).map(([id, p]) => [name(id), p])),
  };
}

/** Confident assessment links from perception, keyed by source and item id (ADR-0067 mode "on"). */
export async function perceivedLinks(db: D1Database, threshold = LINK_THRESHOLD): Promise<Map<string, string>> {
  const rows = await db
    .prepare(`SELECT source, item_id, answer FROM annotations WHERE question = 'assessment' AND answer NOT IN ('none', 'blocked') AND probability >= ?`)
    .bind(threshold)
    .all<{ source: string; item_id: string; answer: string }>();
  return new Map(rows.results.map((row) => [`${row.source}\u0000${row.item_id}`, row.answer]));
}
