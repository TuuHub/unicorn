// Perception at ingest (ADR-0067). Each forum thread or announcement that has a course is shown to
// the judge once, and the answers are stored as annotations; it is shown again only for a
// question whose answer is out of date (another model, another wording of that question, or
// another input). Bounded: at most `limit` judge calls a run, a few at a time. A failed call
// skips the item until the next run; a refused key or spent quota stops the run. Nothing here
// changes an item.
import { bumpDataEpoch } from "../db-cache";
import { ASSESSMENT_KINDS, bucketSlug } from "../kernel/courses";
import { GeminiDecisionJudge } from "./gemini-decision";
import { JudgeBlockedError, JudgeUnavailableError, type Answer, type Judge, type Question } from "./judge";
import { assessmentOptionId, assessmentQuestion, INSTRUCTS_AI, questionVersion, renderItem, REQUIREMENT_CHANGE, sha16, type PerceptionItem } from "./questions";
import { staffReplyWriteStatements, type StaffReply } from "./staff-replies";

export type { StaffReply } from "./staff-replies";

export type PerceptionMode = "off" | "shadow" | "on";

export interface PerceptionEnv {
  GEMINI_API_KEY?: string;
  PERCEPTION_MODE?: string;
  PERCEPTION_MAX_PER_RUN?: string;
}

export const DEFAULT_LIMIT = 20;
/** Items read per run to find stale ones; unchanged items are only re-stamped. */
const SCAN_LIMIT = 200;
/** The link is used only at or above this probability; below it the thread reads as uncertain. */
export const LINK_THRESHOLD = 0.7;
/** Shadow-mode signal: a confident judge answer that differs from the category rule's bucket. */
export const DISAGREE_THRESHOLD = 0.9;
// Constants, so they are written into the SQL rather than bound next to numbered parameters.
const KIND_LIST = "'thread', 'announcement'";
const CONCURRENCY = 4;

/** No key means off, whatever the mode says; a key with no mode means on. Shadow stores answers and files nothing. */
export function perceptionMode(env: PerceptionEnv): PerceptionMode {
  if (!env.GEMINI_API_KEY) return "off";
  const mode = (env.PERCEPTION_MODE ?? "").trim().toLowerCase();
  return mode === "off" || mode === "shadow" ? mode : "on";
}

export function judgeFor(env: PerceptionEnv): Judge | null {
  return perceptionMode(env) === "off" ? null : new GeminiDecisionJudge(env.GEMINI_API_KEY!);
}

/** Staff posts in a thread's answers and comments, fetched live; null when they can't be read. */
export type StaffReplies = (item: { source: string; itemId: string; kind: string }) => Promise<StaffReply[] | null>;

export interface PerceiveOutcome {
  mode: PerceptionMode;
  judged: number;
  blocked: number;
  failed: number;
  inputTokens: number;
  /** Judged items whose confident link (DISAGREE_THRESHOLD) differs from the category rule's bucket. */
  disagreements: number;
  /** Set when the provider refused the key or the quota was spent, which ends the run. */
  unavailable?: number;
}

interface CandidateRow {
  source: string;
  item_id: string;
  timestamp: string;
  kind: string;
  course: string;
  title: string;
  body: string | null;
  is_staff: number;
  bucket: string | null;
  labeled_by: string | null;
  category: string | null;
  subcategory: string | null;
  replies: number | null;
  answer_status: string | null;
  rows_json: string | null;
}

interface ExistingRow {
  question: string;
  judge: string;
  model: string;
  version: string;
  key: string;
}

const placeholders = (values: readonly unknown[]) => values.map(() => "?").join(", ");

export async function perceive(
  db: D1Database,
  judge: Judge,
  options: { mode: Exclude<PerceptionMode, "off">; limit?: number; now?: () => Date; staffReplies?: StaffReplies },
): Promise<PerceiveOutcome> {
  const limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  const now = options.now ?? (() => new Date());
  const outcome: PerceiveOutcome = { mode: options.mode, judged: 0, blocked: 0, failed: 0, inputTokens: 0, disagreements: 0 };
  if (limit === 0) return outcome;

  // Each question is versioned on its own; the link question differs per unit (its assessments).
  const assessmentRows = await db
    .prepare(`SELECT DISTINCT course, title FROM items WHERE archived_at IS NULL AND course IS NOT NULL AND kind IN (${placeholders([...ASSESSMENT_KINDS])})`)
    .bind(...ASSESSMENT_KINDS)
    .all<{ course: string; title: string }>();
  const titlesByCourse = new Map<string, string[]>();
  for (const row of assessmentRows.results) titlesByCourse.set(row.course, [...(titlesByCourse.get(row.course) ?? []), row.title]);
  const links = new Map<string, { question: Question; titles: string[]; version: string }>();
  for (const [course, titles] of titlesByCourse) {
    const link = assessmentQuestion(course, titles);
    if (link) links.set(course, { ...link, version: await questionVersion(link.question) });
  }
  const fixed = [
    { question: REQUIREMENT_CHANGE, version: await questionVersion(REQUIREMENT_CHANGE) },
    { question: INSTRUCTS_AI, version: await questionVersion(INSTRUCTS_AI) },
  ];

  // A cheap filter first: items with a missing or out-of-date row, or changed since last checked.
  // The exact input comparison happens below, on what the judge would be shown.
  const linkVersions = JSON.stringify(Object.fromEntries([...links].map(([course, entry]) => [course, entry.version])));
  const candidates = await db
    .prepare(
      `SELECT i.source, i.item_id, i.kind, i.course, i.title, i.timestamp, i.body, i.is_staff, i.bucket, i.labeled_by,
              json_extract(f.data_json, '$.category') AS category,
              json_extract(f.data_json, '$.subcategory') AS subcategory,
              json_extract(e.data_json, '$.replies') AS replies,
              json_extract(st.data_json, '$.answerStatus') AS answer_status,
              (SELECT json_group_array(json_object('question', a.question, 'judge', a.judge, 'model', a.model, 'version', a.question_version, 'key', a.input_key))
                 FROM annotations a WHERE a.source = i.source AND a.item_id = i.item_id) AS rows_json
       FROM items i
       LEFT JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'discussion-category'
       LEFT JOIN facets e ON e.source = i.source AND e.item_id = i.item_id AND e.type = 'engagement'
       LEFT JOIN facets st ON st.source = i.source AND st.item_id = i.item_id AND st.type = 'discussion-state'
       LEFT JOIN annotations rc ON rc.source = i.source AND rc.item_id = i.item_id AND rc.question = 'requirement_change'
       LEFT JOIN annotations ai ON ai.source = i.source AND ai.item_id = i.item_id AND ai.question = 'instructs_ai'
       LEFT JOIN annotations asm ON asm.source = i.source AND asm.item_id = i.item_id AND asm.question = 'assessment'
       WHERE i.archived_at IS NULL AND i.course IS NOT NULL AND i.kind IN (${KIND_LIST})
         AND (rc.source IS NULL OR ai.source IS NULL OR i.updated_at > rc.checked_at
              OR (rc.judge != 'student' AND (rc.model != ?1 OR rc.question_version != ?2))
              OR (ai.judge != 'student' AND (ai.model != ?1 OR ai.question_version != ?3))
              OR (asm.source IS NULL AND json_extract(?4, '$."' || i.course || '"') IS NOT NULL)
              OR (asm.judge != 'student' AND (asm.model != ?1 OR asm.question_version IS NOT json_extract(?4, '$."' || i.course || '"'))))
       ORDER BY i.timestamp DESC
       LIMIT ?5`,
    )
    .bind(judge.model, fixed[0]!.version, fixed[1]!.version, linkVersions, SCAN_LIMIT)
    .all<CandidateRow>();

  const at = now().toISOString();
  const upsert = db.prepare(
    `INSERT INTO annotations (source, item_id, question, answer, probability, distribution_json, judge, model, question_version, input_key, input_tokens, observed_at, created_at, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, item_id, question) DO UPDATE SET
       answer = excluded.answer, probability = excluded.probability, distribution_json = excluded.distribution_json,
       judge = excluded.judge, model = excluded.model, question_version = excluded.question_version,
       input_key = excluded.input_key, input_tokens = excluded.input_tokens, observed_at = excluded.observed_at, created_at = excluded.created_at, checked_at = excluded.checked_at
     WHERE annotations.judge != 'student'`,
  );
  const touch = db.prepare(`UPDATE annotations SET checked_at = ? WHERE source = ? AND item_id = ?`);
  const dropLink = db.prepare(`DELETE FROM annotations WHERE source = ? AND item_id = ? AND question = 'assessment' AND judge != 'student'`);
  const statements: D1PreparedStatement[] = [];

  // Decide per item which questions are stale; unchanged items are only re-stamped.
  const work: Array<{ row: CandidateRow; item: PerceptionItem; key: string; questions: Array<{ question: Question; version: string }>; titles: string[] }> = [];
  for (const row of candidates.results) {
    const replies = Number(row.replies ?? 0);
    const key = await sha16(JSON.stringify([row.title, row.body ?? "", row.category, row.subcategory, row.is_staff & 1, replies, row.answer_status]));
    const existing = new Map((JSON.parse(row.rows_json ?? "[]") as ExistingRow[]).filter((r) => r.question).map((r) => [r.question, r]));
    const link = links.get(row.course);
    const asked = [...(link ? [{ question: link.question, version: link.version }] : []), ...fixed];
    const stale = asked.filter(({ question, version }) => {
      const prior = existing.get(question.id);
      return !prior || (prior.judge !== "student" && (prior.model !== judge.model || prior.version !== version || prior.key !== key));
    });
    if (!link && existing.has("assessment")) statements.push(dropLink.bind(row.source, row.item_id));
    if (stale.length === 0) {
      statements.push(touch.bind(at, row.source, row.item_id));
      continue;
    }
    work.push({
      row,
      key,
      questions: stale,
      titles: link?.titles ?? [],
      item: {
        source: row.source,
        itemId: row.item_id,
        kind: row.kind,
        course: row.course,
        title: row.title,
        body: row.body,
        category: row.category,
        subcategory: row.subcategory,
        isStaff: (row.is_staff & 1) === 1 || row.kind === "announcement",
      },
    });
  }

  let next = 0;
  let stop = false;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, work.length, limit) }, async () => {
      while (!stop && next < work.length && next < limit) {
        const entry = work[next++]!;
        const { row, item, key, questions, titles } = entry;
        let observedAt = row.timestamp;
        const bind = (question: string, version: string, answer: Answer, tokens: number | null) =>
          upsert.bind(row.source, row.item_id, question, answer.answer, answer.probability, Object.keys(answer.distribution).length ? JSON.stringify(answer.distribution) : null, judge.name, judge.model, version, key, tokens, observedAt, at, at);
        try {
          // Staff often change a requirement in a reply, so the replies are read when there are any.
          // A failed read fails the item: judged without its replies, it would be stored as current
          // and never retried, since the input key does not say whether the replies were seen.
          let fetchedReplies: StaffReply[] | null = null;
          if (options.staffReplies && Number(row.replies ?? 0) > 0) {
            const replies = await options.staffReplies({ source: row.source, itemId: row.item_id, kind: row.kind });
            if (replies) {
              fetchedReplies = replies;
              item.staffReplies = replies.map((reply) => reply.body);
              for (const reply of replies) if (reply.at > observedAt) observedAt = reply.at;
            }
          }
          const judgment = await judge.judge(renderItem(item), questions.map((q) => q.question));
          outcome.judged += 1;
          outcome.inputTokens += judgment.inputTokens ?? 0;
          let first = true;
          for (const { question, version } of questions) {
            const answer = judgment.answers[question.id];
            if (!answer) continue;
            // Store assessment titles, not option ids: a title outlives a change to the list.
            const named = question.id === "assessment" ? nameOptions(answer, titles) : answer;
            statements.push(bind(question.id, version, named, first ? judgment.inputTokens : null));
            first = false;
            if (question.id === "assessment" && disagrees(row, named)) outcome.disagreements += 1;
          }
          if (fetchedReplies !== null) {
            const { statements: replyStmts } = await staffReplyWriteStatements(db, row.source, row.item_id, fetchedReplies, at);
            statements.push(...replyStmts);
          }
          statements.push(touch.bind(at, row.source, row.item_id));
        } catch (error) {
          if (error instanceof JudgeUnavailableError) {
            outcome.unavailable = error.status;
            stop = true;
          } else if (error instanceof JudgeBlockedError) {
            outcome.blocked += 1;
            for (const { question, version } of questions) statements.push(bind(question.id, version, { answer: "blocked", probability: 0, distribution: {} }, null));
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
  if (outcome.judged + outcome.blocked > 0) bumpDataEpoch(db);
  return outcome;
}

function nameOptions(answer: Answer, titles: string[]): Answer {
  const name = (id: string) => (id === "none" ? "none" : titles[titles.findIndex((_, index) => assessmentOptionId(index) === id)] ?? id);
  return {
    answer: name(answer.answer),
    probability: answer.probability,
    distribution: Object.fromEntries(Object.entries(answer.distribution).map(([id, p]) => [name(id), p])),
  };
}

// The category rule placed this thread (structure, not general) and a confident judge says otherwise.
function disagrees(row: CandidateRow, answer: Answer): boolean {
  if (answer.probability < DISAGREE_THRESHOLD || row.labeled_by !== "structure" || !row.bucket) return false;
  const general = `course/${row.course}/general`;
  if (row.bucket === general) return false;
  return answer.answer === "none" || row.bucket !== `course/${row.course}/${bucketSlug(answer.answer)}`;
}

/** Confident assessment links, keyed by source and item id (ADR-0067 mode "on"). */
export async function perceivedLinks(db: D1Database, threshold = LINK_THRESHOLD): Promise<Map<string, string>> {
  const rows = await db
    .prepare(`SELECT source, item_id, answer FROM annotations WHERE question = 'assessment' AND answer NOT IN ('none', 'blocked') AND probability >= ?`)
    .bind(threshold)
    .all<{ source: string; item_id: string; answer: string }>();
  return new Map(rows.results.map((row) => [`${row.source}\u0000${row.item_id}`, row.answer]));
}
