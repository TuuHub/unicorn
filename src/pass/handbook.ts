// The university's handbook at /<unit>/handbook: what each assessment counts for, the hurdles, the
// learning outcomes and the workload. It is public, but its page is drawn by a script: an agent that
// fetches it gets a title and nothing else, so it guessed that the exam counts 50% and that 45% is
// needed in it. The page's data is in its HTML, and that is what is read here.
//
// Weights change from year to year, so the year matters: the one the student takes the unit in.

import { normalizeCourseCode } from "../kernel/courses";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";

const HOST = "https://handbook.monash.edu";
/** It changes a few times a year. */
const FRESH_DAYS = 7;
const TIMEOUT_MS = 10_000;

export interface Handbook {
  unit: string;
  year: string;
  title: string;
  credits: string;
  assessments: Array<{ name: string; type: string; weight: string; hurdle: string }>;
  rules: string;
  workload: string;
  note: string;
  outcomes: string[];
}

export interface HandbookDeps {
  db: D1Database;
  fetch?: typeof fetch;
  now?: () => Date;
}

export const handbookUrl = (unit: string, year: string) => `${HOST}/${year}/units/${unit}`;

/** A unit in a year, null when the handbook has no such unit. Kept for a week, and longer while the handbook is down. */
export async function readHandbook(unit: string, year: string, deps: HandbookDeps): Promise<Handbook | null> {
  const now = deps.now?.() ?? new Date();
  const args = JSON.stringify({ unit, year });
  const row = await deps.db
    .prepare("SELECT data_json, fresh_until FROM kept_lists WHERE source = 'handbook' AND op = 'unit' AND args = ?")
    .bind(args)
    .first<{ data_json: string; fresh_until: string }>()
    .catch(() => null);
  if (row && row.fresh_until > now.toISOString()) return JSON.parse(row.data_json) as Handbook;
  let book: Handbook | null;
  try {
    const response = await (deps.fetch ?? fetch)(handbookUrl(unit, year), { headers: { accept: "text/html" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`The handbook answered ${response.status}.`);
    book = parseHandbook(await response.text(), unit, year);
  } catch (error) {
    if (row) return JSON.parse(row.data_json) as Handbook;
    throw error;
  }
  const until = new Date(now.getTime() + FRESH_DAYS * 86_400_000).toISOString();
  await deps.db
    .prepare("INSERT OR REPLACE INTO kept_lists (source, op, args, data_json, read_at, fresh_until, used_at) VALUES ('handbook', 'unit', ?1, ?2, ?3, ?4, ?3)")
    .bind(args, JSON.stringify(book), now.toISOString(), until)
    .run()
    .catch(() => undefined);
  return book;
}

type Entry = Record<string, unknown>;

export function parseHandbook(html: string, unit: string, year: string): Handbook {
  const json = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const page = json ? ((JSON.parse(json) as { props?: { pageProps?: { pageContent?: Entry } } }).props?.pageProps?.pageContent ?? null) : null;
  if (!page || String(page.code ?? page.unit_code ?? "").toUpperCase() !== unit) throw new Error("The handbook's page has changed, and unicorn can't read it.");
  const byNumber = (a: Entry, b: Entry) => Number(a.number ?? a.order ?? 0) - Number(b.number ?? b.order ?? 0);
  return {
    unit,
    year: text(page.implementation_year) || year,
    title: text(page.title),
    credits: text(page.credit_points),
    assessments: entries(page.assessments).sort(byNumber).map((one) => ({ name: text(one.name), type: label(one.assessment_type), weight: text(one.weight), hurdle: label(one.hurdle_type) ? text(one.hurdle_supplementary_assessment) || label(one.hurdle_type) : "" })),
    rules: text(page.handbook_assessment_summary),
    workload: text(page.workload_requirements),
    note: text(page.special_note_to_students),
    outcomes: entries(page.unit_learning_outcomes).sort(byNumber).map((one) => text(one.description)).filter(Boolean),
  };
}

/** The assessments with their weights, and the rules for passing. */
export function assessedLines(book: Handbook): string[] {
  const total = book.assessments.reduce((sum, one) => sum + (Number(one.weight) || 0), 0);
  return [
    ...book.assessments.map((one) => `- ${quote(one.name)}${one.type ? ` (${one.type})` : ""}: ${one.weight ? `${one.weight}%` : "no weight given"}${one.hurdle ? `. Hurdle: ${quote(one.hurdle)}` : ""}`),
    ...(book.assessments.length ? [] : ["No assessment is listed."]),
    // Two campuses can assess the same unit in two ways, on one page.
    ...(total > 100 ? [`These add up to ${total}%, usually because the unit is not assessed the same way everywhere it is taught. The unit's Moodle page says which ones apply.`] : []),
    book.rules ? `Rules: ${quoteSourceText(book.rules)}` : book.assessments.some((one) => one.hurdle) ? "" : "No hurdle is listed.",
    "Moodle can have other weights, in an item's name or in a brief, because details change after the handbook is published. Then the unit's own weight counts: say that the two differ.",
  ].filter(Boolean);
}

export function handbookText(book: Handbook): string {
  return [
    `${book.unit} ${book.title}, handbook ${book.year}${book.credits ? `, ${book.credits} credit points` : ""}. ${handbookUrl(book.unit, book.year)}`,
    "## What each assessment counts for",
    ...assessedLines(book),
    ...(book.outcomes.length ? ["## Learning outcomes", ...book.outcomes.map((outcome, index) => `${index + 1}. ${quote(outcome)}`)] : []),
    ...(book.workload ? ["## Workload", quoteSourceText(book.workload)] : []),
    ...(book.note ? ["## Note to students", quoteSourceText(book.note)] : []),
    SOURCE_TEXT_LEGEND,
  ].join("\n");
}

/** The year the student takes a unit in, as the sync last saw its sites: the latest that has begun, else this one. */
export async function unitYear(unit: string, deps: HandbookDeps): Promise<string> {
  const thisYear = String((deps.now?.() ?? new Date()).getUTCFullYear());
  const { results } = await deps.db
    .prepare(
      `SELECT json_extract(f.data_json, '$.code') AS code, json_extract(f.data_json, '$.term') AS term, i.timestamp
       FROM facets f JOIN items i ON i.source = f.source AND i.item_id = f.item_id
       WHERE f.type = 'course-identity' AND i.archived_at IS NULL`,
    )
    .all<{ code: string | null; term: string | null; timestamp: string | null }>();
  const years = results
    .filter((row) => row.code && normalizeCourseCode(row.code) === unit)
    .map((row) => /20\d\d/.exec(row.term ?? "")?.[0] ?? /^20\d\d/.exec(row.timestamp ?? "")?.[0] ?? "")
    .filter((year) => year && year <= thisYear)
    .sort();
  return years.at(-1) ?? thisYear;
}

const quote = (value: string) => quoteSourceText(value, { singleLine: true });
const entries = (value: unknown): Entry[] => (Array.isArray(value) ? value.filter((one): one is Entry => !!one && typeof one === "object") : []);
const label = (value: unknown) => (value && typeof value === "object" ? text((value as Entry).label) : "");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

/** The handbook's fields are small pieces of HTML. */
function text(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>|<\/(?:p|div|ul|ol|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => (name ? (ENTITIES[name.toLowerCase()] ?? whole) : String.fromCodePoint(Number.parseInt(dec ?? hex!, dec ? 10 : 16))))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}
