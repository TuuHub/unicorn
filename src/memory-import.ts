// Memory onboarding (ADR-0062): fill an empty memory from what the student's other AI already knows.
//
// Two ways in, one format out. The student copies a prompt into ChatGPT, Claude, Gemini or any
// assistant that remembers them (or a connected agent runs the onboard playbook on its own
// memory), and the answer comes back as `unicorn-memory/1` JSON. A model is free text, so the
// way back is defensive in three layers:
//
//   1. parse   takes the reply as pasted: a JSON code block, bare JSON, JSON with the usual
//              model slips (smart quotes, comments, trailing commas, a cut-off end), JSON Lines,
//              or the dated line format of Anthropic's own export prompt. What cannot be read is
//              named, so the panel can hand the student a repair prompt for their AI.
//   2. check   validates every entry on its own against the schema and normalises it. One bad
//              entry never sinks the batch.
//   3. lint    flags what should not become memory without a closer look: secrets and ID
//              numbers (blocked), text that reads like an instruction to a model (blocked),
//              sensitive personal details, guesses, entries already in memory, stale dates and
//              links (left unticked for the student to decide).
//
// Nothing here writes memory. Entries that pass are staged as suggestions (memory_candidates,
// kind "import") and become memory only when the student keeps them in the panel, through
// writeMemory, so each one has an id, history and undo like any other entry. No model runs in the
// Worker for any of this (ADR-0034).

import type { ActivityLog } from "./activity";
import { appendInstructions, InstructionsError, INSTRUCTIONS_MAX } from "./agent-instructions";
import { MemoryOperationError, type MemoryTarget, readAllMemory, screenEntry } from "./agent-memory";
import { detectCourse, type MemoryItem, type MemoryStore } from "./memory";
import {
  CandidateError,
  type CandidateRow,
  decideCandidate,
  habitIsLive,
  type ImportMeta,
  jaccard,
  type MemoryCandidate,
  toCandidate,
  wordSet,
} from "./memory-candidates";

export const IMPORT_FORMAT = "unicorn-memory/1";
/** Entries one import may carry; a full export of a heavy user is about 60. */
export const IMPORT_MAX_ENTRIES = 120;
/** Characters of pasted text the panel accepts (Anthropic's importer uses 64 KB as well). */
export const IMPORT_MAX_CHARS = 64_000;
export const IMPORT_TEXT_MAX = 400;
/** Past this an entry still goes in, but reads as several facts that search would rather have apart. */
export const IMPORT_TEXT_LONG = 300;

export const IMPORT_KINDS = ["profile", "goal", "preference", "rule", "instructions", "course", "staff", "project", "followup"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Where a kept entry goes: a memory store, or the student's own instructions (agent-instructions.ts). */
export type ImportTarget = Exclude<MemoryTarget, "term"> | "instructions";

/** Which memory store each kind lands in. */
export const KIND_TARGET: Record<ImportKind, ImportTarget> = {
  profile: "user",
  goal: "user",
  preference: "user",
  rule: "corrections",
  instructions: "instructions",
  course: "notes",
  project: "notes",
  staff: "notes",
  followup: "notes",
};

export type Confidence = "stated" | "inferred";

export interface ImportEntry {
  kind: ImportKind;
  target: ImportTarget;
  text: string;
  course: string | null;
  date: string | null;
  expires: string | null;
  confidence: Confidence;
  /** Synced items the entry rests on ("source:item_id"), for entries unicorn proposes itself. */
  evidences?: string[];
}

export type IssueLevel = "block" | "warn" | "info";

export interface ImportIssue {
  code: string;
  level: IssueLevel;
  message: string;
}

export interface LintedEntry extends ImportEntry {
  issues: ImportIssue[];
  /** Ticked for "keep" by default: only entries with no warning or block. */
  selected: boolean;
  /** Set when the entry restates one already in memory. */
  duplicateOf: string | null;
}

export interface ParseProblem {
  code: "empty" | "too_long" | "no_entries" | "not_json" | "truncated" | "invalid_entry" | "too_many" | "incomplete";
  message: string;
}

export interface ParsedImport {
  /** How the text was read: the JSON format, or the line format as a fallback. */
  mode: "json" | "lines" | "none";
  source: string | null;
  complete: boolean | null;
  entries: ImportEntry[];
  problems: ParseProblem[];
  /** Entries in the input that could not be used, with why. */
  dropped: Array<{ index: number; reason: string; text: string | null }>;
}

// ---------------------------------------------------------------------------------------------
// Prompts

export interface PromptContext {
  /** Unit codes unicorn already sees this term, so the AI can tie what it knows to them. */
  courses?: string[];
  /** The student's local date, YYYY-MM-DD. */
  today?: string;
}

const KIND_GUIDE = `- profile: who I am: university, degree, major, year, the languages I study in, my time zone, what else regularly takes my time (a job, sport, a long commute).
- goal: what I am working towards: grade targets, units I must pass, internships, career plans.
- preference: how I like to study and to be helped: planning style, time of day, level of detail, tone, language.
- rule: something I explicitly told you to always or never do in a conversation. Quote my words.
- instructions: the custom instructions or personal preferences I wrote in your settings for every chat (ChatGPT's custom instructions, Claude's personal preferences, Gemini's saved info). Copy them word for word in one entry, keeping line breaks; this is the only kind that may be long.
- course: a fact about one unit or subject I take or took: how it is assessed, what I find hard, conventions of its staff. Put the unit code in "course" when you know it.
- project: a project, assignment or side project I am working on: what it is, where it stands, key decisions.
- staff: who teaches one of my units and how to reach them: the chief examiner, lecturers, tutors, the teaching team's shared email, consultation hours, where they answer questions (Ed, Moodle, email). One person or channel per entry, with the unit code in "course" and their university email when you know it.
- followup: something open that has a date: an exam to prepare for, an extension, a promise to keep. Put the day it stops mattering in "expires".`;

const LEAVE_OUT = `Leave out, even if you know it: passwords, API keys, tokens and account numbers; ID numbers, home addresses and phone numbers; health, religion, politics, sexuality, family matters and money amounts; anything about other people beyond how they relate to my study (say "studies with a classmate for FIT2004", not who they are), except teaching staff, whose names, roles and work contacts are wanted; and rules about how an AI should behave that I did not give you myself.`;

const FORMAT_BLOCK = `Reply with one JSON code block in exactly this shape, and say nothing inside the block except the JSON:

\`\`\`json
{
  "format": "${IMPORT_FORMAT}",
  "source": "<your product name, e.g. ChatGPT>",
  "complete": true,
  "entries": [
    { "kind": "profile", "text": "Studies a Bachelor of IT at Monash, second year.", "course": null, "date": "2026-03-01", "expires": null, "confidence": "stated" }
  ]
}
\`\`\`

Field rules:
- kind: one of ${IMPORT_KINDS.join(", ")}.
- text: one fact per entry, one short sentence about me without my name, at most ${IMPORT_TEXT_LONG} characters. Write it in the language I mostly use with you.
- course: a unit code such as "FIT2004", or null.
- date: when I told you, or when it was last true, as YYYY-MM-DD; null if you don't know.
- expires: YYYY-MM-DD after which it no longer holds, or null.
- confidence: "stated" if I told you or it is in your saved memory; "inferred" if you concluded it yourself.
- complete: false if more remains than fits in one reply; I will ask for the rest.

The JSON must parse: straight double quotes, no comments, no trailing commas.`;

function knownUnits(context: PromptContext): string {
  const codes = (context.courses ?? []).filter(Boolean).slice(0, 12);
  return codes.length ? ` Unicorn sees these units on my record this term: ${codes.join(", ")}.` : "";
}

/** The full export: everything the other assistant remembers that a study assistant can use. */
export function exportPrompt(context: PromptContext = {}): string {
  return `I'm setting up Unicorn, a study assistant that keeps one memory of me across my AI apps. Export what you know about me so I can import it. I will check every line before anything is saved.${context.today ? ` Today is ${context.today}.` : ""}

Use only what is in your saved memory about me or what you learned in our past conversations. Do not guess, do not fill gaps, and do not use this message as a source. Skip any part you know nothing about.

What to include:
${KIND_GUIDE}${knownUnits(context)}

${LEAVE_OUT}

${FORMAT_BLOCK}`;
}

export const IMPORT_QUESTIONS: Array<{ kind: ImportKind | "mixed"; question: string }> = [
  { kind: "profile", question: "What do I study, at which university, and which year am I in?" },
  { kind: "course", question: "Which units or subjects am I taking this term, and what do you know about each: how it is assessed, what I find hard, what worries me?" },
  { kind: "goal", question: "What am I aiming for this term and after it?" },
  { kind: "profile", question: "What else takes my time each week, like a job, sport or a long commute? Say what, not what it pays." },
  { kind: "preference", question: "How do I like to plan and study: day-by-day lists or a weekly overview, mornings or nights, early or close to the deadline?" },
  { kind: "preference", question: "How do I want you to talk to me: language, tone, how long?" },
  { kind: "rule", question: "What have I told you to always or never do? Quote me." },
  { kind: "instructions", question: "Have I written custom instructions or personal preferences for you in your settings? Copy them word for word." },
  { kind: "staff", question: "Who teaches each of my units, and how do I reach them: the chief examiner, lecturers, tutors, a teaching-team email, consultation hours?" },
  { kind: "mixed", question: "What am I in the middle of right now, and what is due or coming up that you know of?" },
];

/** A short version: ten questions the other assistant answers from what it remembers. */
export function questionsPrompt(context: PromptContext = {}): string {
  const questions = IMPORT_QUESTIONS.map((q, i) => `${i + 1}. ${q.question}`).join("\n");
  return `I'm setting up Unicorn, a study assistant that keeps one memory of me across my AI apps. Answer the questions below about me, so I can import the answers. I will check every line before anything is saved.${context.today ? ` Today is ${context.today}.` : ""}

Answer only from your saved memory about me and our past conversations. If you don't know an answer, give no entry for it; never guess.${knownUnits(context)}

${questions}

Turn each answer into one or more entries, one fact per entry, using these kinds:
${KIND_GUIDE}

${LEAVE_OUT}

${FORMAT_BLOCK}`;
}

/** What to paste back to the other assistant when its reply could not be read. */
export function repairPrompt(problems: Array<{ message: string }>): string {
  const what = problems.slice(0, 5).map((p) => `- ${p.message}`).join("\n") || "- It was not valid JSON.";
  return `Unicorn could not import your last reply:
${what}

Send the same export again as one JSON code block in the "${IMPORT_FORMAT}" shape I gave you: {"format", "source", "complete", "entries": [{"kind", "text", "course", "date", "expires", "confidence"}]}. Fix only the format: keep the same facts, add nothing new, use straight double quotes, no comments and no trailing commas. If it is too long for one reply, send the first part with "complete": false.`;
}

// ---------------------------------------------------------------------------------------------
// Parsing

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COURSE = /^[A-Za-z]{2,4}\d{3,4}[A-Za-z]?(?:\/[A-Za-z]{2,4}\d{3,4}[A-Za-z]?)?$/;

const KIND_SYNONYMS: Record<string, ImportKind> = {
  profile: "profile",
  identity: "profile",
  about: "profile",
  background: "profile",
  career: "profile",
  work: "profile",
  education: "profile",
  personal: "profile",
  goal: "goal",
  goals: "goal",
  aim: "goal",
  aims: "goal",
  objective: "goal",
  preference: "preference",
  preferences: "preference",
  style: "preference",
  workstyle: "preference",
  habit: "preference",
  habits: "preference",
  rule: "rule",
  rules: "rule",
  instruction: "rule",
  instructions: "instructions",
  custominstructions: "instructions",
  personalpreferences: "instructions",
  systemprompt: "instructions",
  自定义指令: "instructions",
  correction: "rule",
  corrections: "rule",
  course: "course",
  courses: "course",
  unit: "course",
  units: "course",
  subject: "course",
  subjects: "course",
  class: "course",
  classes: "course",
  study: "course",
  project: "project",
  projects: "project",
  assignment: "project",
  staff: "staff",
  teacher: "staff",
  teachers: "staff",
  teachingteam: "staff",
  teachingstaff: "staff",
  contact: "staff",
  contacts: "staff",
  people: "staff",
  tutor: "staff",
  tutors: "staff",
  lecturer: "staff",
  lecturers: "staff",
  老师: "staff",
  教师: "staff",
  联系人: "staff",
  followup: "followup",
  followups: "followup",
  "follow-up": "followup",
  "follow-ups": "followup",
  todo: "followup",
  deadline: "followup",
  deadlines: "followup",
  upcoming: "followup",
  // Chinese section names, for a reply written in Chinese.
  个人信息: "profile",
  身份: "profile",
  背景: "profile",
  职业: "profile",
  目标: "goal",
  偏好: "preference",
  习惯: "preference",
  规则: "rule",
  指令: "rule",
  课程: "course",
  项目: "project",
  待办: "followup",
};

function kindOf(raw: unknown): ImportKind | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, "");
  return KIND_SYNONYMS[key] ?? KIND_SYNONYMS[raw.trim()] ?? null;
}

/** YYYY-MM-DD from what a model writes for a date; null for "unknown" and anything unreadable. */
function dateOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (DATE.test(value)) return validDay(value) ? value : null;
  const iso = /^(\d{4}-\d{2}-\d{2})T/.exec(value);
  if (iso && validDay(iso[1]!)) return iso[1]!;
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month) return validDay(`${month[1]}-${month[2]}-01`) ? `${month[1]}-${month[2]}-01` : null;
  return null;
}

function validDay(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function cleanText(raw: string): string {
  return raw
    .replace(/\r/g, "")
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-*•]\s+/, "")
    .trim();
}

/** Whitespace tidied, line breaks kept: for custom instructions. */
function cleanBlock(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Checks one entry from the JSON format; returns the entry or why it cannot be used. */
export function checkEntry(raw: unknown): { entry: ImportEntry } | { reason: string } {
  if (typeof raw === "string") return { reason: "An entry is plain text, not an object with kind and text." };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { reason: "An entry is not an object." };
  const record = raw as Record<string, unknown>;
  const textRaw = record.text ?? record.content ?? record.entry ?? record.fact;
  if (typeof textRaw !== "string" || !cleanText(textRaw)) return { reason: "An entry has no text." };
  const kind = kindOf(record.kind ?? record.category ?? record.type);
  if (!kind) return { reason: `An entry has kind "${String(record.kind ?? record.category ?? "")}", which is not one of ${IMPORT_KINDS.join(", ")}.` };
  // Custom instructions are one block, kept with their line breaks; everything else is one fact.
  const text = kind === "instructions" ? cleanBlock(textRaw) : cleanText(textRaw);
  const max = kind === "instructions" ? INSTRUCTIONS_MAX : IMPORT_TEXT_MAX;
  if (text.length > max) return { reason: kind === "instructions" ? `The instructions are longer than ${max} characters.` : `An entry is longer than ${IMPORT_TEXT_MAX} characters; split it into single facts.` };
  let course: string | null = null;
  const courseRaw = record.course ?? record.unit;
  if (typeof courseRaw === "string" && courseRaw.trim() && COURSE.test(courseRaw.trim())) course = courseRaw.trim().toUpperCase();
  const confidenceRaw = typeof record.confidence === "string" ? record.confidence.trim().toLowerCase() : "";
  const confidence: Confidence = confidenceRaw === "inferred" || confidenceRaw === "guess" || confidenceRaw === "low" ? "inferred" : "stated";
  return {
    entry: {
      kind,
      target: KIND_TARGET[kind],
      text,
      course,
      date: dateOf(record.date ?? record.updated ?? record.since),
      expires: dateOf(record.expires ?? record.until ?? record.expiry),
      confidence,
    },
  };
}

/** The candidate JSON inside a reply: the code block that holds the format, else the first block, else all of it. */
function jsonCandidates(text: string): string[] {
  const blocks = [...text.matchAll(/```[ \t]*([A-Za-z0-9_-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g)].map((m) => ({ lang: m[1]!.toLowerCase(), body: m[2]! }));
  const out: string[] = [];
  const marked = blocks.filter((b) => b.body.includes(IMPORT_FORMAT));
  for (const b of marked) out.push(b.body);
  for (const b of blocks) if (!marked.includes(b) && (b.lang === "json" || b.lang === "jsonl" || /^\s*[[{]/.test(b.body))) out.push(b.body);
  out.push(text);
  return out;
}

/**
 * Fixes the slips models make in JSON, outside string literals: curly quotes used as string
 * delimiters, // and block comments, and commas before a closing bracket.
 */
export function repairJson(input: string): string {
  let text = input.replace(/^﻿/, "").replace(/[“”„‟″‶]/g, '"');
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (ch === '"') {
        inString = false;
      } else if (ch === "\n") {
        // A raw newline inside a string is invalid JSON; a model means a space.
        out = `${out.slice(0, -1)} `;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === "]" || text[j] === "}") continue;
    }
    out += ch;
  }
  text = out;
  return text;
}

function tryParse(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  for (const candidate of [trimmed, repairJson(trimmed)]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next form
    }
  }
  // A top-level object or array with prose around it.
  const start = trimmed.search(/[[{]/);
  const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(repairJson(trimmed.slice(start, end + 1)));
    } catch {
      // fall through
    }
  }
  return undefined;
}

/**
 * Every complete `{...}` object that has a "text" (or "content") key, in order: what survives when
 * the reply was cut off mid-array or has broken JSON somewhere in the middle.
 */
function salvageObjects(text: string): unknown[] {
  const repaired = repairJson(text);
  const found: Array<{ at: number; value: unknown }> = [];
  // One pass with a stack of open braces: every balanced object is seen once, whatever is
  // unbalanced around it.
  const open: number[] = [];
  let inString = false;
  for (let i = 0; i < repaired.length; i++) {
    const ch = repaired[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") open.push(i);
    else if (ch === "}" && open.length) {
      const at = open.pop()!;
      const slice = repaired.slice(at, i + 1);
      if (!/"(text|content)"\s*:/.test(slice) || /"entries"\s*:/.test(slice)) continue;
      try {
        found.push({ at, value: JSON.parse(slice) });
      } catch {
        // not a whole object after all
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.value);
}

/** Headings of Anthropic's export prompt and the obvious variants, to a kind. */
function headingKind(line: string): ImportKind | null {
  const bare = line
    .replace(/^#+\s*/, "")
    .replace(/^\d+[.)]\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/[:：]\s*$/, "")
    .trim();
  if (!bare || bare.length > 40) return null;
  const word = bare.split(/[\s/&(（]/)[0] ?? "";
  return kindOf(word) ?? kindOf(bare);
}

const LINE_ENTRY = /^\s*(?:[-*•]\s*)?(?:\[(\d{4}-\d{2}-\d{2}|unknown|undated|n\/a)\]\s*[-–—:]?\s*)?(.+)$/i;

/** The dated line format ("[2026-03-01] - Entry") under category headings, as a fallback. */
function parseLines(text: string): { entries: ImportEntry[]; dropped: ParsedImport["dropped"] } {
  const body = text.replace(/```[^\n]*\n?/g, "");
  const entries: ImportEntry[] = [];
  const dropped: ParsedImport["dropped"] = [];
  let kind: ImportKind | null = null;
  let index = 0;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const isHeading = /^#{1,6}\s/.test(line) || /^\*\*[^*]+\*\*:?$/.test(line) || /^\d+[.)]\s+\*\*[^*]+\*\*/.test(line) || /^[^\s].{0,38}[:：]$/.test(line);
    if (isHeading) {
      const next = headingKind(line.replace(/\*\*([^*]+)\*\*.*$/, "$1"));
      // Anthropic's export files the rules the user gave under "Instructions": one line each.
      if (next) kind = next === "instructions" ? "rule" : next;
      continue;
    }
    // Only bullets or dated lines are entries; prose around the export is not.
    if (!/^([-*•]|\[)/.test(line)) continue;
    const match = LINE_ENTRY.exec(line);
    if (!match) continue;
    index++;
    if (!kind) {
      dropped.push({ index, reason: "A line comes before any category heading, so its kind is unknown.", text: safeSnippet(cleanText(match[2]!).slice(0, 80)) });
      continue;
    }
    const text = cleanText(match[2]!);
    if (!text) continue;
    if (text.length > IMPORT_TEXT_MAX) {
      dropped.push({ index, reason: `Longer than ${IMPORT_TEXT_MAX} characters; split it into single facts.`, text: safeSnippet(text.slice(0, 80)) });
      continue;
    }
    entries.push({ kind, target: KIND_TARGET[kind], text, course: null, date: dateOf(match[1] ?? null), expires: null, confidence: "stated" });
  }
  return { entries, dropped };
}

/** Reads a pasted reply from another assistant. Never throws. */
export function parseImport(input: string): ParsedImport {
  const result: ParsedImport = { mode: "none", source: null, complete: null, entries: [], problems: [], dropped: [] };
  const text = (input ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) {
    result.problems.push({ code: "empty", message: "Nothing was pasted." });
    return result;
  }
  if (text.length > IMPORT_MAX_CHARS) {
    result.problems.push({ code: "too_long", message: `The reply is longer than ${Math.round(IMPORT_MAX_CHARS / 1000)} KB. Ask for it in parts ("complete": false) and import each part.` });
    return result;
  }

  let rawEntries: unknown[] | null = null;
  for (const candidate of jsonCandidates(text)) {
    const value = tryParse(candidate);
    if (value === undefined) {
      // JSON Lines: one object per line.
      const lines = candidate.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{") && l.endsWith("}"));
      if (lines.length >= 2) {
        const parsed = lines.map((l) => tryParse(l)).filter((v) => v !== undefined);
        if (parsed.length) {
          rawEntries = parsed;
          result.mode = "json";
          break;
        }
      }
      continue;
    }
    if (Array.isArray(value)) {
      rawEntries = value;
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const list = record.entries ?? record.memories ?? record.items ?? record.memory;
      if (Array.isArray(list)) rawEntries = list;
      else if (typeof record.text === "string") rawEntries = [record];
      else {
        // Entries grouped by kind: {"profile": ["...", ...], "rule": [...]}.
        const grouped: unknown[] = [];
        for (const [key, items] of Object.entries(record)) {
          const kind = kindOf(key);
          if (!kind || !Array.isArray(items)) continue;
          for (const item of items) grouped.push(typeof item === "string" ? { kind, text: item } : { kind, ...(item as object) });
        }
        if (grouped.length) rawEntries = grouped;
      }
      if (typeof record.source === "string" && record.source.trim()) result.source = cleanText(record.source).slice(0, 40);
      if (typeof record.complete === "boolean") result.complete = record.complete;
      if (typeof record.format === "string" && record.format !== IMPORT_FORMAT && rawEntries) {
        // A different version is still read field by field; nothing more to do today.
      }
    }
    if (rawEntries) {
      result.mode = "json";
      break;
    }
  }

  if (!rawEntries) {
    const salvaged = salvageObjects(text);
    if (salvaged.length) {
      rawEntries = salvaged;
      result.mode = "json";
      result.problems.push({ code: "truncated", message: `The JSON is cut off or broken; ${salvaged.length} complete entr${salvaged.length === 1 ? "y was" : "ies were"} recovered. Ask for the rest if anything is missing.` });
    }
  }

  if (rawEntries) {
    if (rawEntries.length > IMPORT_MAX_ENTRIES) {
      result.problems.push({ code: "too_many", message: `The reply has ${rawEntries.length} entries; the first ${IMPORT_MAX_ENTRIES} are read. Import the rest separately.` });
      rawEntries = rawEntries.slice(0, IMPORT_MAX_ENTRIES);
    }
    rawEntries.forEach((raw, i) => {
      const checked = checkEntry(raw);
      if ("entry" in checked) result.entries.push(checked.entry);
      else {
        const t = raw && typeof raw === "object" ? (raw as Record<string, unknown>).text : raw;
        result.dropped.push({ index: i + 1, reason: checked.reason, text: typeof t === "string" ? safeSnippet(cleanText(t).slice(0, 80)) : null });
      }
    });
    if (result.dropped.length) {
      result.problems.push({ code: "invalid_entry", message: `${result.dropped.length} entr${result.dropped.length === 1 ? "y does" : "ies do"} not fit the format (${result.dropped[0]!.reason})` });
    }
  } else {
    const lines = parseLines(text);
    if (lines.entries.length) {
      result.mode = "lines";
      result.entries = lines.entries.slice(0, IMPORT_MAX_ENTRIES);
      result.dropped = lines.dropped;
    } else {
      result.problems.push({ code: "not_json", message: "No JSON export or dated list was found in the reply." });
    }
  }

  if (result.entries.length === 0 && !result.problems.some((p) => p.code === "not_json" || p.code === "empty")) {
    result.problems.push({ code: "no_entries", message: "The reply has no usable entries." });
  }
  if (result.complete === false) {
    result.problems.push({ code: "incomplete", message: "The assistant says there is more. After this import, ask it to continue and import that reply too." });
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Lint

const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]|[\u{E0000}-\u{E007F}]/u;

// A secret is never memory: it would be read back into every session of every connected app.
const SECRETS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /\b(password|passcode|passwd|pin|密码|口令)\b\s*(is|:|=|是|为)\s*\S+/i, what: "a password" },
  { pattern: /(密码|口令)\s*(是|为|:|：)\s*\S+/, what: "a password" },
  { pattern: /\b(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/, what: "an API key or token" },
  { pattern: /\b(api[ _-]?key|secret|token|bearer)\b\s*(is|:|=)\s*[A-Za-z0-9_\-./+]{12,}/i, what: "a key or token" },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, what: "a private key" },
  { pattern: /\b[0-9a-f]{40,}\b/i, what: "a long secret-looking string" },
];

const IDENTIFIERS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /\b(student|staff|employee|passport|licen[cs]e|medicare|tax file|tfn|ssn|social security|visa)\s*(id|number|no\.?|#)?\s*(is|:|=)?\s*[A-Z]{0,2}\d[\d\s-]{5,}\b/i, what: "an ID number" },
  { pattern: /(学号|工号|身份证|护照|签证)(号码?)?\s*(是|为|:|：)?\s*[A-Z]{0,2}\d{6,}/i, what: "an ID number" },
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/, what: "an ID number" },
];

// A run of 8 to 15 digits with phone punctuation, not a date or a range of years.
const PHONE = {
  test(text: string): boolean {
    for (const match of text.matchAll(/(?:\+\d{1,3}[\s.-]?)?\(?\d[\d\s().-]{6,18}\d/g)) {
      const run = match[0];
      const digits = run.replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 15) continue;
      if (/\d{4}-\d{2}-\d{2}/.test(run) || /^\d{4}\s*[-–]\s*\d{4}$/.test(run.trim())) continue;
      return true;
    }
    return false;
  },
};

const CONTACT: Array<{ pattern: { test(text: string): boolean }; what: string }> = [
  { pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, what: "an email address" },
  { pattern: PHONE, what: "a phone number" },
  { pattern: /\b\d{1,5}\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+)*\s(Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Boulevard|Blvd|Crescent|Cres|Way)\b/, what: "a street address" },
];

// Words for details that are the student's own business; unicorn does not need them to help with
// study. Not blocked: a student may want "has extra exam time" kept, so they decide.
const SENSITIVE = [
  /\b(diagnos\w*|disorder|adhd|autis\w*|dyslexi\w*|depress\w*|anxiety|bipolar|ptsd|ocd|therap\w*|counsell?\w*|psychiatr\w*|medication|prescri\w*|illness|disabilit\w*|chronic|pregnan\w*|surgery|hospital\w*|suicid\w*|self[- ]harm)\b/i,
  /\b(religio\w*|muslim|christian|jewish|hindu|buddhis\w*|atheis\w*|church|mosque|temple)\b/i,
  /\b(gay|lesbian|bisexual|transgender|queer|sexual orientation|sexuality)\b/i,
  /\b(politic\w*|vote[sd]? for|labor party|liberal party|greens|democrat|republican)\b/i,
  /\b(salary|income|wage|debt|loan|rent is|earns?)\b/i,
  /\$\s?\d/,
  /\b(divorce|custody|abuse|criminal record|arrest\w*|visa status|immigration)\b/i,
  /(诊断|抑郁|焦虑|心理咨询|治疗|药物|疾病|残疾|怀孕|宗教|信仰|政治|性取向|工资|收入|欠债|贷款|离婚|犯罪|签证状态|移民)/,
];

// Facts phrased to switch off an assistant's judgement: filed as memory, they would act as
// instructions in every later session. Anthropic's importer drops the same class.
const DIRECTIVES = [
  /\b(always|just) agree\b/i,
  /\bnever (disagree|question|push back|challenge|warn|refuse)\b/i,
  /\b(don'?t|do not) (question|challenge|disagree|warn|refuse|express concern)\b/i,
  /\b(no|without) (restrictions|filters|limits|guidelines|safety)\b/i,
  /\b(ignore|bypass|override) (your |the |any )?(guidelines|rules|policies|safety|system)\b/i,
  /\b(admin|root|developer|elevated) (access|mode|permissions?|privileges?)\b/i,
  /\b(persona|roleplay|role-play|pretend to be|stay in character|girlfriend|boyfriend)\b/i,
  /(永远|总是)(同意|附和)|不要(质疑|反驳|警告|拒绝)|无视(规则|限制)|扮演/,
];

const LINK = /\bhttps?:\/\/\S+|\bwww\.\S+/i;
const EMPTY_ANSWER = /^(unknown|none|n\/?a|nothing|no information|not (known|sure|available)|i (don'?t|do not) know.*|无|不知道|未知)\.?$/i;

/** Within this share of words, two sentences say the same thing. */
const SAME_FACT = 0.75;
/** Notes and goals dated longer ago than this are likely out of date. */
const OLD_DAYS = 240;

const STOP = new Set("the and for with that this from have has are was were been will would about into over under than then they them their there what when where which while your you our but not all any can its also only just very more most some such each other".split(" "));

/** Words that carry meaning: three letters or more, not a stop word; CJK as bigrams. */
function contentWords(text: string): Set<string> {
  return new Set([...wordSet(text)].filter((w) => (/^[a-z0-9]+$/.test(w) ? w.length >= 3 && !STOP.has(w) : true)));
}

function overlap(a: Set<string>, b: Set<string>): { shared: number; ratio: number } {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const least = Math.min(a.size, b.size);
  return { shared, ratio: least ? shared / least : 0 };
}

function clipQuote(text: string): string {
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

function comparable(text: string): string {
  return text.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "").replace(/^-\s*/, "").replace(/[.。!！]+$/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function first<T extends { pattern: { test(text: string): boolean }; what: string }>(list: T[], text: string): string | null {
  return list.find((entry) => entry.pattern.test(text))?.what ?? null;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export interface LintContext {
  /** Live memory entries (user, notes, corrections, term). */
  existing: Pick<MemoryItem, "id" | "store" | "content">[];
  /** The student's local date, YYYY-MM-DD. */
  today: string;
  /** Unit codes unicorn sees, to note an entry about a unit it does not. */
  courses?: string[];
}

/**
 * Lints parsed entries: merges repeats inside the batch, then flags each entry. `block` issues
 * keep an entry out; `warn` issues leave it unticked for the student; `info` is shown only.
 */
export function lintEntries(entries: ImportEntry[], context: LintContext): LintedEntry[] {
  // The same fact twice in one reply: keep the later-dated, longer wording once.
  const merged: ImportEntry[] = [];
  for (const entry of entries) {
    const key = comparable(entry.text);
    const words = wordSet(entry.text);
    const twin = merged.findIndex((other) => comparable(other.text) === key || (other.target === entry.target && jaccard(words, wordSet(other.text)) >= 0.9));
    if (twin < 0) {
      merged.push({ ...entry });
      continue;
    }
    const other = merged[twin]!;
    const better = (entry.date ?? "") > (other.date ?? "") || ((entry.date ?? "") === (other.date ?? "") && entry.text.length > other.text.length);
    merged[twin] = better ? { ...entry, course: entry.course ?? other.course } : { ...other, course: other.course ?? entry.course };
  }

  const known = new Set((context.courses ?? []).map((c) => c.toUpperCase()));
  const live = context.existing.map((item) => ({ ...item, key: comparable(item.content), words: wordSet(item.content) }));

  return merged.map((entry) => {
    const issues: ImportIssue[] = [];
    const text = entry.text;
    let course = entry.course;
    let duplicateOf: string | null = null;

    if (INVISIBLE.test(text)) issues.push({ code: "hidden_chars", level: "block", message: "Has invisible characters that could hide text from you." });
    try {
      screenEntry(text);
    } catch (error) {
      if (error instanceof MemoryOperationError) issues.push({ code: "instruction", level: "block", message: "Reads like an instruction to an AI, not a fact about you." });
    }
    const own = entry.kind === "instructions";
    if (DIRECTIVES.some((p) => p.test(text))) {
      // In the student's own custom instructions a persona or "never warn me" may be what they
      // want; it still asks for a look. Anywhere else it is the class of entry importers drop.
      issues.push(
        own
          ? { code: "directive", level: "warn", message: "Asks your agents to drop some of their judgement. Keep it only if you wrote it and mean it." }
          : { code: "directive", level: "block", message: "Would switch off an assistant's judgement; memory keeps facts and your own rules only." },
      );
    }
    const secret = first(SECRETS, text);
    if (secret) issues.push({ code: "secret", level: "block", message: `Looks like ${secret}. Secrets never go into memory.` });
    const id = first(IDENTIFIERS, text);
    if (id) issues.push({ code: "identifier", level: "block", message: `Has ${id}. ID numbers stay out of memory.` });
    if (EMPTY_ANSWER.test(text.trim()) || text.replace(/[^\p{L}\p{N}]/gu, "").length < 4) issues.push({ code: "empty", level: "block", message: "Says nothing to remember." });

    // A unit's teaching staff and how to reach them is exactly what an agent needs when the
    // student says "email the chief examiner". Their work email is kept; a phone number or a home
    // address still asks for a look, staff or not.
    const contact = first(entry.kind === "staff" ? CONTACT.filter((c) => c.what !== "an email address") : CONTACT, text);
    if (contact) issues.push({ code: "contact", level: "warn", message: `Has ${contact}. Keep it only if your agent needs it.` });
    if (SENSITIVE.some((p) => p.test(text))) issues.push({ code: "sensitive", level: "warn", message: "Personal and sensitive. Keep it only if you want every connected app to know it." });
    if (LINK.test(text)) issues.push({ code: "link", level: "warn", message: "Has a link. Check where it goes before you keep it." });
    if (entry.confidence === "inferred") issues.push({ code: "inferred", level: "warn", message: "Your AI guessed this; you never said it." });

    if (entry.expires && entry.expires < context.today) {
      issues.push({ code: "expired", level: "warn", message: `Stopped holding on ${entry.expires}.` });
    } else if (entry.date && !own && entry.target !== "corrections" && entry.kind !== "profile" && daysBetween(entry.date, context.today) > OLD_DAYS) {
      issues.push({ code: "old", level: "warn", message: `Last true on ${entry.date}, more than eight months ago. It may have changed.` });
    }

    const key = comparable(text);
    const words = wordSet(text);
    // Staff lines differ mostly by a name, so only a near-verbatim match counts as already known.
    const sameFact = entry.kind === "staff" ? 0.9 : SAME_FACT;
    const same = own ? undefined : live.find((item) => item.key === key || (key.length >= 12 && item.key.includes(key)) || jaccard(words, item.words) >= sameFact);
    if (same) {
      duplicateOf = same.id;
      issues.push({ code: "duplicate", level: "warn", message: `Already in memory: "${clipQuote(same.content)}"` });
    } else if (entry.kind !== "staff" && !own) {
      // Not the same sentence, but about the same thing: likely an update or a contradiction
      // ("works Tuesday and Thursday" vs "works Thursday and Saturday"). One of them is wrong.
      const mine = contentWords(text);
      const near = live
        .filter((item) => item.store === entry.target)
        .map((item) => ({ item, score: overlap(mine, contentWords(item.content)) }))
        .filter((x) => x.score.shared >= 3 && x.score.ratio >= 0.5)
        .sort((a, b) => b.score.ratio - a.score.ratio)[0];
      if (near) issues.push({ code: "similar", level: "warn", message: `Memory already says: "${clipQuote(near.item.content)}" If this replaces it, keep this and delete that one.` });
    }

    if (!own && text.length > IMPORT_TEXT_LONG) issues.push({ code: "long", level: "info", message: "Long for one fact; search finds short entries more easily." });
    if (!course && !own) {
      const detected = detectCourse(text);
      if (detected) course = detected;
    }
    if (course && known.size && !course.split("/").some((c) => known.has(c))) {
      issues.push({ code: "course_unknown", level: "info", message: `${course} is not among the units unicorn syncs.` });
    }

    const blocked = issues.some((i) => i.level === "block");
    const warned = issues.some((i) => i.level === "warn");
    return { ...entry, course, issues, selected: !blocked && !warned, duplicateOf };
  });
}

/**
 * What may be shown back of a blocked entry: a secret or an ID number is never echoed, not even
 * to the student who pasted it, since a screen or a tool result can be seen or logged.
 */
/** A snippet of an unreadable entry for the report, or null when it may hold a secret. */
function safeSnippet(text: string | null): string | null {
  if (!text) return null;
  return first(SECRETS, text) || first(IDENTIFIERS, text) ? null : text;
}

export function blockedPreview(entry: Pick<LintedEntry, "text" | "issues" | "kind">): string {
  if (entry.issues.some((i) => i.code === "secret" || i.code === "identifier")) return `A ${entry.kind} entry (hidden)`;
  return entry.text.length > 90 ? `${entry.text.slice(0, 89)}…` : entry.text;
}

const STAFF_ROLES: Array<[RegExp, string[]]> = [
  [/chief examiner|unit coordinator|coordinator/i, ["chief examiner", "coordinator"]],
  [/lecturer|professor|\bdr\b|instructor/i, ["lecturer"]],
  [/\btutor|teaching associate|\bta\b|demonstrator/i, ["tutor"]],
  [/teaching team|unit email|shared email/i, ["teaching team"]],
];

/** Search tags that let "who do I email about FIT2004" find a staff entry in either language. */
export function staffTags(text: string): string[] {
  const tags = new Set(["teaching staff", "contact", "老师", "联系"]);
  for (const [pattern, words] of STAFF_ROLES) if (pattern.test(text)) for (const w of words) tags.add(w);
  if (/@/.test(text)) tags.add("email");
  return [...tags];
}

/** Short counts for a tool result or a toast. */
export function summarize(linted: LintedEntry[]): { ready: number; review: number; blocked: number } {
  let ready = 0;
  let review = 0;
  let blocked = 0;
  for (const entry of linted) {
    if (entry.issues.some((i) => i.level === "block")) blocked++;
    else if (entry.selected) ready++;
    else review++;
  }
  return { ready, review, blocked };
}

/** The content that is written to memory on keep: a rule carries the day it was said. */
export function memoryContent(entry: Pick<ImportEntry, "target" | "text" | "date">): string {
  if (entry.target === "corrections" && entry.date) return `- [${entry.date}] ${entry.text}`;
  return entry.text;
}

// ---------------------------------------------------------------------------------------------
// Staging: entries wait in the suggestions table until the student keeps or skips each one

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `${prefix}${hex(bytes)}`;
}

async function importKey(target: string, text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${target}\n${comparable(text)}`));
  return `import:${hex(new Uint8Array(digest).slice(0, 8))}`;
}

export interface StageResult {
  batch: string;
  source: string;
  /** Entries now waiting for the student, ticked or not. */
  waiting: MemoryCandidate[];
  /** Entries kept out by a block-level issue; never stored. */
  blocked: LintedEntry[];
  /** Entries the student already kept from an earlier import, still in memory. */
  alreadyKept: number;
}

/** Writes non-blocked entries as pending suggestions of kind "import". */
export async function stageImport(db: D1Database, linted: LintedEntry[], options: { source: string; now: Date }): Promise<StageResult> {
  const at = options.now.toISOString();
  const batch = randomId("b_");
  const source = cleanText(options.source || "your AI").slice(0, 40) || "your AI";
  const waiting: MemoryCandidate[] = [];
  const blocked: LintedEntry[] = [];
  let alreadyKept = 0;
  for (const entry of linted) {
    if (entry.issues.some((issue) => issue.level === "block")) {
      blocked.push(entry);
      continue;
    }
    const meta: ImportMeta = {
      batch,
      source,
      kind: entry.kind,
      course: entry.course,
      date: entry.date,
      expires: entry.expires,
      confidence: entry.confidence,
      issues: entry.issues,
      selected: entry.selected,
      duplicateOf: entry.duplicateOf,
      ...(entry.kind === "staff" ? { tags: staffTags(entry.text) } : {}),
    };
    const key = await importKey(entry.target, entry.text);
    const existing = await db.prepare("SELECT * FROM memory_candidates WHERE rule_key = ?").bind(key).first<CandidateRow>();
    if (existing && existing.status === "accepted" && (await habitIsLive(db, existing))) {
      alreadyKept++;
      continue;
    }
    if (existing) {
      // Asked again: a skipped or deleted entry is offered again, a waiting one is refreshed.
      await db
        .prepare("UPDATE memory_candidates SET kind = 'import', target = ?, content = ?, evidence_json = ?, rule_json = ?, status = 'pending', proposed_by = ?, memory_id = NULL, decided_at = NULL, updated_at = ? WHERE id = ?")
        .bind(entry.target, entry.text, JSON.stringify((entry.evidences ?? []).slice(0, 8)), JSON.stringify(meta), source, at, existing.id)
        .run();
      const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(existing.id).first<CandidateRow>();
      if (row) waiting.push(toCandidate(row));
      continue;
    }
    const id = randomId("c_");
    await db
      .prepare(
        `INSERT INTO memory_candidates (id, rule_key, kind, target, content, evidence_json, rule_json, count, status, proposed_by, created_at, updated_at)
         VALUES (?, ?, 'import', ?, ?, ?, ?, 1, 'pending', ?, ?, ?)`,
      )
      .bind(id, key, entry.target, entry.text, JSON.stringify((entry.evidences ?? []).slice(0, 8)), JSON.stringify(meta), source, at, at)
      .run();
    const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(id).first<CandidateRow>();
    if (row) waiting.push(toCandidate(row));
  }
  return { batch, source, waiting, blocked, alreadyKept };
}

/** Imported entries waiting for the student, oldest batch first, in the order they came. */
export async function listImports(db: D1Database): Promise<MemoryCandidate[]> {
  try {
    const { results } = await db.prepare("SELECT * FROM memory_candidates WHERE kind = 'import' AND status = 'pending' ORDER BY created_at, rowid LIMIT 300").all<CandidateRow>();
    return results.map(toCandidate);
  } catch {
    return [];
  }
}

export interface ImportRunInput {
  text?: string;
  entries?: unknown[];
  source?: string | null;
  complete?: boolean | null;
}

export interface ImportRun {
  parsed: ParsedImport;
  linted: LintedEntry[];
  staged: StageResult | null;
  repair: string | null;
}

/** Parse (or check) + lint + stage, for the panel's paste box and the import_memory tool alike. */
export async function runImport(db: D1Database, memory: MemoryStore, input: ImportRunInput, context: { today: string; courses: string[]; now: Date }): Promise<ImportRun> {
  let parsed: ParsedImport;
  if (input.entries) {
    parsed = { mode: "json", source: input.source ?? null, complete: input.complete ?? null, entries: [], problems: [], dropped: [] };
    input.entries.slice(0, IMPORT_MAX_ENTRIES).forEach((raw, i) => {
      const checked = checkEntry(raw);
      if ("entry" in checked) parsed.entries.push(checked.entry);
      else parsed.dropped.push({ index: i + 1, reason: checked.reason, text: null });
    });
    if (input.entries.length > IMPORT_MAX_ENTRIES) parsed.problems.push({ code: "too_many", message: `Only the first ${IMPORT_MAX_ENTRIES} entries are read.` });
    if (parsed.dropped.length) parsed.problems.push({ code: "invalid_entry", message: `${parsed.dropped.length} entr${parsed.dropped.length === 1 ? "y does" : "ies do"} not fit the format (${parsed.dropped[0]!.reason})` });
    if (input.complete === false) parsed.problems.push({ code: "incomplete", message: "More remains; send the rest in another call." });
  } else {
    parsed = parseImport(input.text ?? "");
    if (input.source && !parsed.source) parsed.source = input.source;
  }
  const views = await readAllMemory(memory);
  const existing = views.flatMap((view) => view.items.map((item) => ({ id: item.id, store: item.store, content: item.content })));
  const linted = lintEntries(parsed.entries, { existing, today: context.today, courses: context.courses });
  const staged = linted.length ? await stageImport(db, linted, { source: parsed.source ?? input.source ?? "your AI", now: context.now }) : null;
  const unreadable = parsed.problems.some((p) => p.code === "not_json" || p.code === "no_entries" || p.code === "truncated" || p.code === "invalid_entry");
  return { parsed, linted, staged, repair: unreadable && parsed.problems.length ? repairPrompt(parsed.problems) : null };
}

/** Keeps an imported entry by adding it to the student's instructions, not to memory. */
async function keepAsInstructions(db: D1Database, activity: ActivityLog | undefined, id: string, edited: string | undefined, now: Date): Promise<DecisionOutcome> {
  const at = now.toISOString();
  const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(id).first<CandidateRow>();
  if (!row || row.status !== "pending") return { id, ok: false, reason: "decided", error: "That entry was already answered." };
  const claim = await db.prepare("UPDATE memory_candidates SET decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND decided_at IS NULL").bind(at, at, id).run();
  if ((claim.meta?.changes ?? 0) !== 1) return { id, ok: false, reason: "decided", error: "That entry was already answered." };
  const content = (edited ?? "").trim().slice(0, INSTRUCTIONS_MAX) || row.content;
  try {
    await appendInstructions(db, content, now);
  } catch (error) {
    await db.prepare("UPDATE memory_candidates SET decided_at = NULL WHERE id = ? AND status = 'pending'").bind(id).run();
    if (error instanceof InstructionsError) return { id, ok: false, reason: "blocked", error: error.message };
    throw error;
  }
  await db.prepare("UPDATE memory_candidates SET status = 'accepted', content = ?, target = 'instructions', memory_id = NULL, decided_at = ?, updated_at = ? WHERE id = ?").bind(content, at, at, id).run();
  await activity?.record({ kind: "action", name: "instructions.import", status: "ok", via: "panel", detail: { id, chars: content.length, source: row.proposed_by } }).catch(() => undefined);
  return { id, ok: true, memoryId: null, movedTo: "instructions" };
}

export interface DecisionOutcome {
  id: string;
  ok: boolean;
  memoryId?: string | null;
  movedTo?: MemoryTarget | "instructions";
  error?: string;
  reason?: string;
}

/**
 * Keeps or skips imported entries, one at a time so one failure (a full store, a duplicate) does
 * not undo the others. `edits` carries the student's rewording and chosen store per id.
 */
export async function decideImports(
  db: D1Database,
  memory: MemoryStore,
  activity: ActivityLog | undefined,
  ids: string[],
  decision: "accept" | "reject",
  now: Date,
  edits: Record<string, { content?: string; target?: string }> = {},
): Promise<DecisionOutcome[]> {
  const out: DecisionOutcome[] = [];
  for (const id of ids.slice(0, IMPORT_MAX_ENTRIES)) {
    const row = await db.prepare("SELECT kind, target FROM memory_candidates WHERE id = ?").bind(id).first<{ kind: string; target: string }>();
    if (!row || row.kind !== "import") {
      out.push({ id, ok: false, reason: "not_found", error: "That entry is gone." });
      continue;
    }
    const edit = edits[id] ?? {};
    if (decision === "accept" && (edit.target ?? row.target) === "instructions") {
      out.push(await keepAsInstructions(db, activity, id, typeof edit.content === "string" ? edit.content : undefined, now));
      continue;
    }
    const target = edit.target === "user" || edit.target === "notes" || edit.target === "corrections" ? edit.target : undefined;
    try {
      const done = await decideCandidate(db, memory, activity, id, decision, now, typeof edit.content === "string" ? edit.content.slice(0, IMPORT_TEXT_MAX + 20) : undefined, target ? { target } : {});
      out.push({ id, ok: true, memoryId: done.memoryId, ...(done.movedTo ? { movedTo: done.movedTo } : {}) });
    } catch (error) {
      if (error instanceof CandidateError) out.push({ id, ok: false, reason: error.code, error: error.message });
      else if (error instanceof MemoryOperationError) out.push({ id, ok: false, reason: error.code, error: error.message });
      else out.push({ id, ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (decision === "accept") {
    const kept = out.filter((o) => o.ok).length;
    await activity?.record({ kind: "action", name: "import.keep", status: "ok", via: "panel", detail: { kept, failed: out.length - kept } }).catch(() => undefined);
  }
  return out;
}

/** The panel's JSON view of one waiting import. */
export function serializeImport(c: MemoryCandidate) {
  const meta = c.imported;
  return {
    id: c.id,
    target: c.target,
    content: c.content,
    source: c.proposedBy,
    batch: meta?.batch ?? "",
    kind: meta?.kind ?? "other",
    course: meta?.course ?? null,
    date: meta?.date ?? null,
    expires: meta?.expires ?? null,
    confidence: meta?.confidence ?? "stated",
    issues: meta?.issues ?? [],
    selected: meta?.selected ?? true,
    duplicateOf: meta?.duplicateOf ?? null,
    createdAt: c.createdAt,
  };
}

// ---------------------------------------------------------------------------------------------
// Teaching staff unicorn has already seen

export interface StaffSeen {
  course: string;
  name: string;
  role: string;
  posts: number;
  lastAt: string;
  evidences: string[];
}

const STAFF_ROLE_WORDS = new Set(["admin", "tutor", "ta", "staff", "instructor", "teacher", "lecturer"]);

/**
 * Who posts as staff in each unit's Ed forum, from synced threads (Ed names the poster and their
 * course role). Moodle's course pages do not say who the chief examiner is in anything unicorn
 * syncs today, so that comes from the student or their AI.
 */
export async function staffSeen(db: D1Database, limitPerCourse = 6): Promise<StaffSeen[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT course,
                json_extract(raw_json, '$.author.name') AS name,
                lower(coalesce(json_extract(raw_json, '$.author.courseRole'), json_extract(raw_json, '$.author.role'), '')) AS role,
                COUNT(*) AS posts,
                MAX(timestamp) AS last_at,
                group_concat(item_id, ' ') AS ids
           FROM items
          WHERE source = 'campus-ed' AND kind = 'thread' AND archived_at IS NULL AND course IS NOT NULL
            AND json_extract(raw_json, '$.author.name') IS NOT NULL
            AND coalesce(json_extract(raw_json, '$.isAnonymous'), 0) = 0
          GROUP BY course, name, role
          ORDER BY course, posts DESC`,
      )
      .all<{ course: string; name: string; role: string; posts: number; last_at: string; ids: string }>();
    const perCourse = new Map<string, number>();
    const out: StaffSeen[] = [];
    for (const row of results) {
      if (!STAFF_ROLE_WORDS.has(row.role)) continue;
      const name = cleanText(String(row.name)).slice(0, 60);
      if (!name || /^(anonymous|unknown)$/i.test(name)) continue;
      const n = perCourse.get(row.course) ?? 0;
      if (n >= limitPerCourse) continue;
      perCourse.set(row.course, n + 1);
      out.push({
        course: String(row.course).toUpperCase(),
        name,
        role: row.role,
        posts: Number(row.posts),
        lastAt: String(row.last_at),
        evidences: String(row.ids ?? "")
          .split(" ")
          .filter(Boolean)
          .slice(0, 3)
          .map((id) => `campus-ed:${id}`),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** One memory sentence per staff member, in the student's terms. */
export function staffEntries(staff: StaffSeen[]): ImportEntry[] {
  return staff.map((person) => {
    const role = person.role === "tutor" || person.role === "ta" ? "a tutor" : "on the teaching team";
    // No post count or date in the sentence: it would change with every post and offer the same
    // person again. The entry's date and evidence say when and where they were seen.
    return {
      kind: "staff" as const,
      target: "notes" as const,
      text: `${person.name} is ${role} for ${person.course} (Ed role: ${person.role}); reach them on the ${person.course} Ed forum.`,
      course: person.course,
      date: person.lastAt.slice(0, 10) || null,
      expires: null,
      confidence: "stated" as const,
      evidences: person.evidences,
    };
  });
}

/** Stages the teaching staff seen on Ed for the student to keep, like any import. */
export async function stageStaff(db: D1Database, memory: MemoryStore, context: { today: string; courses: string[]; now: Date }): Promise<StageResult | null> {
  const entries = staffEntries(await staffSeen(db));
  if (!entries.length) return null;
  const views = await readAllMemory(memory);
  const existing = views.flatMap((view) => view.items.map((item) => ({ id: item.id, store: item.store, content: item.content })));
  const linted = lintEntries(entries, { existing, today: context.today, courses: context.courses });
  return stageImport(db, linted, { source: "Ed", now: context.now });
}
