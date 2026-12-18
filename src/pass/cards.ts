// Course cards (ADR-0070): one short card per unit that an agent reads before it works on that
// unit, and a small profile that follows the student across agents.
//
// A card is assembled on read from three places, each fact marked with where it came from:
// - detected: what the synced items show (which sources carry the unit, where grades appear);
// - handbook: the unit's public Monash handbook entry (assessments and weights, outcomes,
//   requisites, offerings, workload), fetched once a year;
// - agent and student: card_facts rows. An agent proposes a fact with the source's own words and a
//   link; the student confirms or rejects it on the panel. A confirmed fact wins over a detected
//   one, and an unconfirmed fact is always returned as unconfirmed.
//
// The AI-use policy is such a fact. Until the student confirms one, the card says AI use is not
// allowed: unicorn cannot stop an agent from drafting, so this is the rule the skill gives it, not
// a technical guarantee.

import { findCopiedSource } from "../provenance";

export const PROFILE_SCOPE = "profile";

export type FactStatus = "detected" | "proposed" | "confirmed" | "rejected";

export interface CardFact {
  id?: string;
  field: string;
  value: string;
  status: FactStatus;
  origin: "detected" | "handbook" | "agent" | "student";
  quote?: string | null;
  sourceUrl?: string | null;
  author?: string | null;
  at?: string | null;
}

export interface HandbookAssessment {
  name: string;
  type: string | null;
  weight: number | null;
  hurdle: string | null;
}

export interface HandbookUnit {
  code: string;
  year: number;
  url: string;
  title: string;
  creditPoints: number | null;
  synopsis: string;
  assessments: HandbookAssessment[];
  outcomes: Array<{ code: string; text: string }>;
  requisites: string[];
  offerings: string[];
  workload: string;
}

export interface CourseCard {
  unit: string;
  title: string | null;
  sources: string[];
  facts: CardFact[];
  handbook: HandbookUnit | null;
  handbookError: string | null;
}

// --- handbook ---------------------------------------------------------------------------------

export function handbookUrl(code: string, year: number): string {
  return `https://handbook.monash.edu/${year}/units/${encodeURIComponent(code.toUpperCase())}`;
}

const HANDBOOK_TIMEOUT_MS = 8_000;
// A failed fetch waits a day before the next try; a good one is kept for the year.
const HANDBOOK_RETRY_MS = 24 * 3_600_000;

/** The unit's handbook entry from the page's embedded JSON. Throws when the page has none. */
export function parseHandbookPage(html: string, code: string, year: number): HandbookUnit {
  const match = /<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("The handbook page has no embedded data.");
  const page = JSON.parse(match[1]!) as { props?: { pageProps?: { pageContent?: Record<string, unknown> } } };
  const content = page.props?.pageProps?.pageContent;
  if (!content || typeof content !== "object" || !content.code) throw new Error("The handbook page has no unit.");
  const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []);
  const label = (value: unknown): string | null => {
    if (value && typeof value === "object") {
      const record = value as { label?: unknown; value?: unknown };
      if (typeof record.label === "string" && record.label) return record.label;
      if (typeof record.value === "string" && record.value) return record.value;
    }
    return typeof value === "string" && value ? value : null;
  };
  const offerings = list(content.unit_offering)
    .filter((offering) => offering.publish !== "false" && offering.offered !== "false")
    .map((offering) => [label(offering.teaching_period), label(offering.location), label(offering.attendance_mode)].filter(Boolean).join(", "))
    .filter(Boolean);
  return {
    code: String(content.code),
    year,
    url: handbookUrl(code, year),
    title: typeof content.title === "string" ? content.title : String(content.code),
    creditPoints: Number(content.credit_points) || null,
    synopsis: htmlToText(String(content.handbook_synopsis ?? "")),
    assessments: list(content.assessments)
      .map((entry) => ({
        name: String(entry.name ?? entry.assessment_name ?? "").trim(),
        type: label(entry.assessment_type),
        weight: entry.weight === undefined || entry.weight === "" ? null : Number(entry.weight),
        hurdle: htmlToText(String(entry.hurdle_supplementary_assessment ?? "")) || null,
      }))
      .filter((entry) => entry.name),
    outcomes: list(content.unit_learning_outcomes)
      .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
      .map((entry) => ({ code: String(entry.code ?? `ULO${entry.number ?? ""}`), text: htmlToText(String(entry.description ?? "")) })),
    requisites: list(content.requisites).map((entry) => {
      const kind = label(entry.requisite_type) ?? "Requisite";
      const rule = list(entry.container).map(renderRequisite).filter(Boolean).join(" and ");
      const description = htmlToText(String(entry.description ?? ""));
      return `${kind}: ${rule || description || "see the handbook"}`;
    }),
    offerings: [...new Set(offerings)],
    workload: htmlToText(String(content.workload_requirements ?? "")),
  };
}

// A requisite is a tree of containers; each joins its units and sub-containers with its connector.
function renderRequisite(container: Record<string, unknown>): string {
  const connector = String((container.parent_connector as { value?: unknown } | undefined)?.value ?? "AND").toLowerCase() === "or" ? " or " : " and ";
  const parts = [
    ...(Array.isArray(container.relationships) ? (container.relationships as Array<Record<string, unknown>>) : [])
      .map((relationship) => String(relationship.academic_item_code ?? relationship.text_value ?? "").trim())
      .filter(Boolean),
    ...(Array.isArray(container.containers) ? (container.containers as Array<Record<string, unknown>>) : []).map(renderRequisite).filter(Boolean),
  ];
  if (parts.length <= 1) return parts[0] ?? "";
  return `(${parts.join(connector)})`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|li|div|h\d)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

interface HandbookRow {
  ok: number;
  data_json: string | null;
  error: string | null;
  fetched_at: string;
}

/** The cached entry, fetching it when there is none (or the last try failed a day ago). */
export async function loadHandbook(
  db: D1Database,
  code: string,
  year: number,
  options: { fetch?: typeof fetch; now?: Date; allowFetch?: boolean } = {},
): Promise<{ unit: HandbookUnit | null; error: string | null }> {
  const now = options.now ?? new Date();
  const row = await db
    .prepare("SELECT ok, data_json, error, fetched_at FROM handbook_units WHERE code = ? AND year = ?")
    .bind(code, year)
    .first<HandbookRow>();
  if (row?.ok && row.data_json) return { unit: JSON.parse(row.data_json) as HandbookUnit, error: null };
  const stale = !row || now.getTime() - Date.parse(row.fetched_at) > HANDBOOK_RETRY_MS;
  if (!stale || options.allowFetch === false) return { unit: null, error: row?.error ?? null };
  const url = handbookUrl(code, year);
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  let unit: HandbookUnit | null = null;
  let error: string | null = null;
  try {
    const response = await fetcher(url, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(HANDBOOK_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`The handbook answered HTTP ${response.status}.`);
    unit = parseHandbookPage(await response.text(), code, year);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  await db
    .prepare(
      `INSERT INTO handbook_units (code, year, url, ok, data_json, error, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (code, year) DO UPDATE SET url = excluded.url, ok = excluded.ok, data_json = excluded.data_json,
         error = excluded.error, fetched_at = excluded.fetched_at`,
    )
    .bind(code, year, url, unit ? 1 : 0, unit ? JSON.stringify(unit) : null, error, now.toISOString())
    .run();
  return { unit, error };
}

// --- detection --------------------------------------------------------------------------------

const SOURCE_NAMES: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-ontrack": "OnTrack",
  "campus-canvas": "Canvas",
  gmail: "Email",
};

export function sourceName(plugin: string): string {
  return SOURCE_NAMES[plugin] ?? plugin;
}

interface UnitSourceRow {
  course: string;
  source: string;
  items: number;
  grades: number;
  title: string | null;
}

/** The units the synced items show, with which sources carry each and where marks appeared. */
export async function detectUnits(db: D1Database): Promise<Map<string, { title: string | null; sources: Map<string, { items: number; grades: number }> }>> {
  const { results } = await db
    .prepare(
      `SELECT i.course AS course, i.source AS source, COUNT(*) AS items,
              SUM(CASE WHEN i.kind = 'grade' OR EXISTS (
                SELECT 1 FROM facets f WHERE f.source = i.source AND f.item_id = i.item_id AND f.type = 'grade'
                  AND json_extract(f.data_json, '$.grade') IS NOT NULL AND json_extract(f.data_json, '$.grade') != ''
              ) THEN 1 ELSE 0 END) AS grades,
              MAX(CASE WHEN i.kind = 'course' THEN i.title END) AS title
       FROM items i
       WHERE i.course IS NOT NULL AND i.archived_at IS NULL
       GROUP BY i.course, i.source
       ORDER BY i.course`,
    )
    .all<UnitSourceRow>();
  const units = new Map<string, { title: string | null; sources: Map<string, { items: number; grades: number }> }>();
  for (const row of results ?? []) {
    const unit = units.get(row.course) ?? { title: null, sources: new Map() };
    unit.title ??= row.title;
    unit.sources.set(row.source, { items: Number(row.items), grades: Number(row.grades) });
    units.set(row.course, unit);
  }
  return units;
}

/** Where the marks of a unit are published: seen, or inferred until marks appear. */
export function detectGradesIn(sources: Map<string, { items: number; grades: number }>, handbook: HandbookUnit | null): CardFact {
  const withGrades = [...sources.entries()].filter(([, counts]) => counts.grades > 0).map(([source]) => sourceName(source));
  if (withGrades.length) {
    return { field: "grades_in", value: withGrades.join(" and "), status: "detected", origin: "detected", quote: `Marks have appeared in ${withGrades.join(" and ")}.` };
  }
  const portfolio = handbook?.assessments.some((entry) => /portfolio/i.test(`${entry.type ?? ""} ${entry.name}`));
  if (sources.has("campus-ontrack") || portfolio) {
    return {
      field: "grades_in",
      value: "OnTrack (inferred)",
      status: "detected",
      origin: "detected",
      quote: sources.has("campus-ontrack")
        ? "No marks published yet. The unit has an OnTrack project, where portfolio units publish task grades."
        : "No marks published yet. The handbook assesses it by portfolio, which Monash units run on OnTrack.",
    };
  }
  return { field: "grades_in", value: "Moodle (inferred)", status: "detected", origin: "detected", quote: "No marks published yet. Moodle's gradebook is the default." };
}

// --- stored facts -----------------------------------------------------------------------------

interface FactRow {
  id: string;
  scope: string;
  field: string;
  value: string;
  quote: string | null;
  source_url: string | null;
  origin: "agent" | "student";
  status: "proposed" | "confirmed" | "rejected";
  author: string | null;
  created_at: string;
  decided_at: string | null;
}

function rowToFact(row: FactRow): CardFact {
  return {
    id: row.id,
    field: row.field,
    value: row.value,
    status: row.status,
    origin: row.origin,
    quote: row.quote,
    sourceUrl: row.source_url,
    author: row.author,
    at: row.decided_at ?? row.created_at,
  };
}

/** The facts the agent should see per scope: the latest confirmed, and any newer open proposal. */
export async function storedFacts(db: D1Database, scopes?: string[]): Promise<Map<string, CardFact[]>> {
  const filter = scopes?.length ? `AND scope IN (${scopes.map(() => "?").join(", ")})` : "";
  const { results } = await db
    .prepare(`SELECT * FROM card_facts WHERE status != 'rejected' ${filter} ORDER BY created_at ASC`)
    .bind(...(scopes ?? []))
    .all<FactRow>();
  const latest = new Map<string, { confirmed?: FactRow; proposed?: FactRow }>();
  for (const row of results ?? []) {
    const key = `${row.scope}\u0000${row.field}`;
    const entry = latest.get(key) ?? {};
    if (row.status === "confirmed") {
      entry.confirmed = row;
      // A decision supersedes the proposals before it.
      if (entry.proposed && entry.proposed.created_at <= (row.decided_at ?? row.created_at)) delete entry.proposed;
    } else {
      entry.proposed = row;
    }
    latest.set(key, entry);
  }
  const byScope = new Map<string, CardFact[]>();
  for (const [key, entry] of latest) {
    const scope = key.split("\u0000")[0]!;
    const facts = byScope.get(scope) ?? [];
    if (entry.confirmed) facts.push(rowToFact(entry.confirmed));
    if (entry.proposed) facts.push(rowToFact(entry.proposed));
    byScope.set(scope, facts);
  }
  return byScope;
}

export async function pendingFacts(db: D1Database): Promise<Array<CardFact & { scope: string }>> {
  const { results } = await db
    .prepare("SELECT * FROM card_facts WHERE status = 'proposed' ORDER BY created_at DESC LIMIT 200")
    .all<FactRow>();
  return (results ?? []).map((row) => ({ ...rowToFact(row), scope: row.scope }));
}

export async function decidedFacts(db: D1Database, limit = 100): Promise<Array<CardFact & { scope: string }>> {
  const { results } = await db
    .prepare("SELECT * FROM card_facts WHERE status != 'proposed' ORDER BY COALESCE(decided_at, created_at) DESC LIMIT ?")
    .bind(limit)
    .all<FactRow>();
  return (results ?? []).map((row) => ({ ...rowToFact(row), scope: row.scope }));
}

export interface ProposeInput {
  scope: string;
  field: string;
  value: string;
  quote?: string;
  sourceUrl?: string;
  author?: string | null;
}

export type ProposeResult = { ok: true; fact: CardFact & { scope: string } } | { ok: false; code: string; message: string };

const FIELD = /^[a-z][a-z0-9_]*(?::[^\n]{1,80})?$/;

/** An agent's proposal. It waits for the student, and text copied from a classmate's post is refused. */
export async function proposeFact(db: D1Database, input: ProposeInput, now = new Date()): Promise<ProposeResult> {
  const scope = normalizeScope(input.scope);
  if (!scope) return { ok: false, code: "bad_scope", message: 'scope is a unit code such as FIT2004, or "profile".' };
  const field = input.field.trim();
  if (!FIELD.test(field)) return { ok: false, code: "bad_field", message: "field is snake_case, optionally with :<assessment name> (ai_policy:Assignment 2)." };
  const value = input.value.trim();
  if (!value || value.length > 500) return { ok: false, code: "bad_value", message: "value is one to 500 characters." };
  if (scope !== PROFILE_SCOPE && !input.quote?.trim()) {
    return { ok: false, code: "quote_required", message: "A course fact needs the source's own words in quote, and a source_url if it has one." };
  }
  // ADR-0066: a card is read by every agent before it works, so it must not carry what a
  // classmate's post said as if it were a fact. Staff posts are what a card is for.
  const copied = await findCopiedSource(db, value, now);
  if (copied && !copied.staff) {
    return {
      ok: false,
      code: "copied_from_source",
      message: `This repeats a post that was not written by staff (${copied.title}). A card holds what staff or the unit's official pages say.`,
    };
  }
  const row: FactRow = {
    id: crypto.randomUUID(),
    scope,
    field,
    value,
    quote: input.quote?.trim().slice(0, 1_000) || null,
    source_url: input.sourceUrl?.trim() || null,
    origin: "agent",
    status: "proposed",
    author: input.author ?? null,
    created_at: now.toISOString(),
    decided_at: null,
  };
  await db
    .prepare(
      `INSERT INTO card_facts (id, scope, field, value, quote, source_url, origin, status, author, created_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.scope, row.field, row.value, row.quote, row.source_url, row.origin, row.status, row.author, row.created_at, null)
    .run();
  return { ok: true, fact: { ...rowToFact(row), scope } };
}

/** The student's decision on the panel: confirm (optionally with their own wording) or reject. */
export async function decideFact(
  db: D1Database,
  id: string,
  decision: "confirm" | "reject",
  edited?: string,
  now = new Date(),
): Promise<boolean> {
  const row = await db.prepare("SELECT * FROM card_facts WHERE id = ?").bind(id).first<FactRow>();
  if (!row) return false;
  const value = edited?.trim() || row.value;
  const origin = value !== row.value ? "student" : row.origin;
  await db
    .prepare("UPDATE card_facts SET status = ?, value = ?, origin = ?, decided_at = ? WHERE id = ?")
    .bind(decision === "confirm" ? "confirmed" : "rejected", value, origin, now.toISOString(), id)
    .run();
  return true;
}

/** A fact the student states themselves on the panel, confirmed from the start. */
export async function studentFact(db: D1Database, scope: string, field: string, value: string, now = new Date()): Promise<string | null> {
  const normalized = normalizeScope(scope);
  if (!normalized || !FIELD.test(field.trim()) || !value.trim()) return null;
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO card_facts (id, scope, field, value, quote, source_url, origin, status, author, created_at, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL, 'student', 'confirmed', NULL, ?, ?)`,
    )
    .bind(id, normalized, field.trim(), value.trim().slice(0, 500), now.toISOString(), now.toISOString())
    .run();
  return id;
}

export function normalizeScope(scope: string): string | null {
  const trimmed = scope.trim();
  if (trimmed.toLowerCase() === PROFILE_SCOPE) return PROFILE_SCOPE;
  const code = /^([A-Za-z]{3,4}\d{4})$/.exec(trimmed.replace(/[\s_-]/g, ""));
  return code ? code[1]!.toUpperCase() : null;
}

// --- assembly ---------------------------------------------------------------------------------

export interface CardOptions {
  unit?: string;
  year: number;
  fetch?: typeof fetch;
  now?: Date;
  /** Handbook pages fetched in this call at most (a Worker request has a subrequest budget). */
  maxHandbookFetches?: number;
}

/** Every current unit's card (or one unit's), plus the profile. */
export async function buildCards(db: D1Database, options: CardOptions): Promise<{ cards: CourseCard[]; profile: CardFact[] }> {
  const [units, facts] = await Promise.all([detectUnits(db), storedFacts(db)]);
  let codes = [...units.keys()];
  // A unit the student or an agent wrote about but that no source carries yet still has a card.
  for (const scope of facts.keys()) if (scope !== PROFILE_SCOPE && !units.has(scope)) codes.push(scope);
  if (options.unit) {
    const wanted = normalizeScope(options.unit);
    codes = codes.filter((code) => code === wanted);
    if (!codes.length && wanted && wanted !== PROFILE_SCOPE) codes = [wanted];
  }
  let budget = options.maxHandbookFetches ?? 4;
  const cards: CourseCard[] = [];
  for (const code of codes.sort()) {
    const detected = units.get(code);
    const sources = detected ? [...detected.sources.keys()] : [];
    const handbook = await loadHandbook(db, code, options.year, {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
      allowFetch: budget > 0,
    });
    if (!handbook.unit && !handbook.error) budget -= 1;
    else if (handbook.error) budget -= 1;
    const stored = facts.get(code) ?? [];
    const cardFacts: CardFact[] = [];
    const confirmed = (field: string) => stored.find((fact) => fact.field === field && fact.status === "confirmed");
    if (!confirmed("sources")) {
      cardFacts.push({
        field: "sources",
        value: sources.map(sourceName).join(", ") || "none synced yet",
        status: "detected",
        origin: "detected",
        quote: sources.length ? `Synced items for ${code} come from ${sources.map(sourceName).join(", ")}.` : null,
      });
    }
    if (!confirmed("grades_in")) cardFacts.push(detectGradesIn(detected?.sources ?? new Map(), handbook.unit));
    if (!stored.some((fact) => fact.field === "ai_policy" || fact.field.startsWith("ai_policy:"))) {
      cardFacts.push({
        field: "ai_policy",
        value: "not stated: treat AI use as not allowed",
        status: "detected",
        origin: "detected",
        quote: "No AI-use rule has been confirmed for this unit. Until the student confirms one, do not draft work to hand in.",
      });
    }
    cardFacts.push(...stored);
    cards.push({
      unit: code,
      title: handbook.unit?.title ?? detected?.title ?? null,
      sources: sources.map(sourceName),
      facts: cardFacts,
      handbook: handbook.unit,
      handbookError: handbook.error,
    });
  }
  return { cards, profile: facts.get(PROFILE_SCOPE) ?? [] };
}

/** One card as a few lines an agent reads first. Unconfirmed facts say so. */
export function renderCard(card: CourseCard): string {
  const lines = [`## ${card.unit}${card.title ? ` ${card.title}` : ""}`];
  for (const fact of card.facts) {
    const mark = fact.status === "confirmed" ? "confirmed by the student" : fact.status === "proposed" ? `proposed by ${fact.author ?? "an agent"}, not confirmed` : "detected, not confirmed";
    lines.push(`- ${fact.field}: ${fact.value} (${mark})${fact.sourceUrl ? ` ${fact.sourceUrl}` : ""}`);
  }
  if (card.handbook) {
    const hb = card.handbook;
    const assessments = hb.assessments.map((entry) => `${entry.name}${entry.weight !== null ? ` ${entry.weight}%` : ""}${entry.hurdle ? " (hurdle)" : ""}`);
    lines.push(`- handbook ${hb.year}: ${assessments.join("; ") || "no assessments listed"}. ${hb.url}`);
    if (hb.requisites.length) lines.push(`- requisites: ${hb.requisites.join("; ")}`);
  } else if (card.handbookError) {
    lines.push(`- handbook: not available (${card.handbookError})`);
  }
  return lines.join("\n");
}
