// The panel side of memory onboarding (ADR-0062): hand out the prompts, take the pasted reply,
// and keep or skip what was staged. The parsing, checks and staging live in memory-import.ts and
// are shared with the import_memory tool, so both ways in behave the same.

import { InstructionsError, INSTRUCTIONS_MAX, readInstructions, saveInstructions } from "./agent-instructions";
import { localDay } from "./memory";
import { blockedPreview, decideImports, stageStaff, staffSeen, exportPrompt, IMPORT_MAX_CHARS, IMPORT_QUESTIONS, listImports, questionsPrompt, runImport, serializeImport } from "./memory-import";
import type { PanelRuntime } from "./panel";
import { loadTermCourses } from "./term";

const HEADERS = { "cache-control": "private, no-store" };

async function context(runtime: PanelRuntime) {
  const now = runtime.now ? runtime.now() : new Date();
  const courses = await loadTermCourses(runtime.db)
    .then((rows) => rows.map((row) => row.code))
    .catch((): string[] => []);
  return { now, today: localDay(now, runtime.timezone), courses };
}

/** GET /panel/api/memory-import: the two prompts, tailored to this student, and what waits for review. */
export async function handleImportApi(runtime: PanelRuntime): Promise<Response> {
  const [{ today, courses }, pending, staff] = await Promise.all([
    context(runtime),
    listImports(runtime.db),
    staffSeen(runtime.db),
  ]);
  return Response.json(
    {
      staffSeen: staff.length,
      prompts: {
        questions: questionsPrompt({ courses, today }),
        export: exportPrompt({ courses, today }),
      },
      questions: IMPORT_QUESTIONS.map((q) => q.question),
      maxChars: IMPORT_MAX_CHARS,
      pending: pending.map(serializeImport),
    },
    { headers: HEADERS },
  );
}

/** POST /panel/memory/import: read a pasted reply, check it, and stage what passes. */
export async function handleImportPost(runtime: PanelRuntime, form: FormData): Promise<Response> {
  const text = String(form.get("text") ?? "");
  const { now, today, courses } = await context(runtime);
  try {
    const run = await runImport(runtime.db, runtime.memory, { text: text.slice(0, IMPORT_MAX_CHARS + 1) }, { today, courses, now });
    await runtime.activity
      .record({
        kind: "action",
        name: "import.paste",
        status: run.staged ? "ok" : "error",
        via: "panel",
        detail: { source: run.parsed.source, mode: run.parsed.mode, entries: run.parsed.entries.length, staged: run.staged?.waiting.length ?? 0, blocked: run.staged?.blocked.length ?? 0 },
      })
      .catch(() => undefined);
    const pending = await listImports(runtime.db);
    return Response.json(
      {
        ok: Boolean(run.staged && (run.staged.waiting.length || run.staged.alreadyKept || run.staged.blocked.length)),
        source: run.parsed.source,
        mode: run.parsed.mode,
        problems: run.parsed.problems,
        dropped: run.parsed.dropped,
        batch: run.staged?.batch ?? null,
        staged: run.staged?.waiting.length ?? 0,
        alreadyKept: run.staged?.alreadyKept ?? 0,
        blocked: (run.staged?.blocked ?? []).map((entry) => ({ text: blockedPreview(entry), issues: entry.issues.filter((i) => i.level === "block") })),
        repairPrompt: run.repair,
        pending: pending.map(serializeImport),
      },
      { headers: HEADERS },
    );
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500, headers: HEADERS });
  }
}

/**
 * POST /panel/memory/import/decide: keep or skip entries. `ids` is a comma-separated list;
 * `edits` is JSON {id: {content?, target?}} for entries the student reworded or moved.
 */
export async function handleImportDecide(runtime: PanelRuntime, form: FormData): Promise<Response> {
  const decision = String(form.get("decision") ?? "");
  const ids = String(form.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^c_[0-9a-f]{8}$/.test(id));
  if ((decision !== "accept" && decision !== "reject") || ids.length === 0) {
    return Response.json({ ok: false, error: "Say keep or skip, and which entries." }, { status: 400, headers: HEADERS });
  }
  let edits: Record<string, { content?: string; target?: string }> = {};
  const rawEdits = form.get("edits");
  if (typeof rawEdits === "string" && rawEdits.trim()) {
    try {
      const parsed = JSON.parse(rawEdits) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) edits = parsed as typeof edits;
    } catch {
      return Response.json({ ok: false, error: "The edits could not be read." }, { status: 400, headers: HEADERS });
    }
  }
  const now = runtime.now ? runtime.now() : new Date();
  const results = await decideImports(runtime.db, runtime.memory, runtime.activity, ids, decision, now, edits);
  const pending = await listImports(runtime.db);
  return Response.json({ ok: results.every((r) => r.ok), results, pending: pending.map(serializeImport) }, { headers: HEADERS });
}

/** POST /panel/memory/import/staff: stage the teaching staff seen on Ed for review. */
export async function handleStaffImport(runtime: PanelRuntime): Promise<Response> {
  const { now, today, courses } = await context(runtime);
  const staged = await stageStaff(runtime.db, runtime.memory, { today, courses, now });
  const pending = await listImports(runtime.db);
  return Response.json(
    { ok: true, staged: staged?.waiting.length ?? 0, alreadyKept: staged?.alreadyKept ?? 0, pending: pending.map(serializeImport) },
    { headers: HEADERS },
  );
}

/** GET /panel/api/instructions: the student's own instructions for every agent. */
export async function handleInstructionsApi(runtime: PanelRuntime): Promise<Response> {
  const own = await readInstructions(runtime.db);
  return Response.json({ ok: true, instructions: own, max: INSTRUCTIONS_MAX }, { headers: HEADERS });
}

/** POST /panel/memory/instructions: replace them (an empty text clears them). */
export async function handleInstructionsPost(runtime: PanelRuntime, form: FormData): Promise<Response> {
  const now = runtime.now ? runtime.now() : new Date();
  try {
    const saved = await saveInstructions(runtime.db, String(form.get("text") ?? ""), now);
    await runtime.activity
      .record({ kind: "action", name: "instructions.save", status: "ok", via: "panel", detail: { chars: saved.text.length } })
      .catch(() => undefined);
    return Response.json({ ok: true, instructions: saved, message: saved.text ? "Saved. Your agents read these from their next chat." : "Instructions cleared." }, { headers: HEADERS });
  } catch (error) {
    if (error instanceof InstructionsError) return Response.json({ ok: false, error: error.message }, { status: 400, headers: HEADERS });
    return Response.json({ ok: false, error: "Instructions could not be saved." }, { status: 500, headers: HEADERS });
  }
}
