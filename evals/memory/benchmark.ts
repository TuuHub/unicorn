// Memory retrieval benchmark: v2 (no search, baseline) vs the shipped memory store ("current") vs
// the v3.5 reference ranker in metrics.ts (never shipped), plus a held-out set nobody tuned against.
//
// Runs all 7 evaluation dimensions against the real SQLite/D1 schema and MCP Door:
//   1. Retrieval Quality (Recall@1, Recall@3, Recall@5, MRR, NDCG@5, Abstention) across 7 query strata
//   2. Snapshot Tiering & Budget Accuracy (critical survival, focus recall, actual vs budgeted chars)
//   3. Write-Time Dedup (`similarTo`) & Sleep-Time Clustering (`consolidate`) Precision/Recall/F1
//   4. Evidence-Driven Staleness Accuracy (TP / FP / FN including flap & metadata-edit edge cases)
//   5. `touch` Feedback-Loop Stability (30-day Hebbian runaway simulation)
//   6. Token Footprint across N = 10, 50, 100, 200 entries, and whether memory survives clients
//      that cut server instructions short
//   7. SQL Query Count & Wall-Clock Latency Scaling (N = 10, 50, 100, 200)

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  MEMORY_TARGETS,
  memoryNudge,
  rankNotes,
  readAllMemory,
  renderMemorySnapshot,
  writeMemory,
} from "../../src/agent-memory";
import { D1MemoryStore, estimateTokens, recencyOf, type MemoryItem } from "../../src/memory";
import { createTestDb } from "../../tests/support/sqlite-d1";
import {
  CORPUS_ENTRIES,
  DAY_MS,
  DEDUP_PAIRS,
  FOCUS_COURSES,
  MEMORY_EVAL_NOW,
  HELDOUT_CASES,
  RETRIEVAL_CASES,
  type QueryStratum,
} from "../cases/memory";
import { textOf } from "../support/door";
import {
  contentSimilarityV35,
  f1Score,
  hitAtK,
  mrr,
  ndcgAtK,
  rankNotesV35,
  recallAtK,
  searchV35,
  tokenizeV35,
  wrapCountingD1,
} from "./metrics";
import { seedMemoryWorld } from "./seed";

// The pre-v6 NOTES snapshot budget in characters, kept to compare the older rankers against.
const LEGACY_NOTES_CHARS = 2200;

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function fmt(value: number, digits = 3): string {
  return value.toFixed(digits);
}

// --- Benchmark 1: Retrieval Quality (v2 Snapshot vs v3 PR#14 vs v3.5 Fixed) ------------------

async function benchRetrieval() {
  const world = await seedMemoryWorld();
  const allItems = await world.memory.items();
  const views = await readAllMemory(world.memory);

  // Memory v2 baseline: no `memory_search`; chronological insertion hits the 2,200-char hard wall
  // mid-semester, blocking newer notes unless manually consolidated (we measure oldest-first fit).
  const v2Notes = [...views.find((v) => v.target === "notes")!.items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const v2InContext = new Set<string>();
  for (const v of views) {
    if (v.target !== "notes") v.items.forEach((item) => v2InContext.add(item.id));
  }
  let v2Chars = 0;
  for (const item of v2Notes) {
    if (v2Chars + item.content.length + 3 > LEGACY_NOTES_CHARS) break;
    v2InContext.add(item.id);
    v2Chars += item.content.length + 3;
  }

  // PR #14 v3 snapshot coverage (before calling memory_search)
  const v3Snapshot = rankNotes(v2Notes, MEMORY_EVAL_NOW, MEMORY_TARGETS.notes.snapshotTokens!, { focus: [...FOCUS_COURSES] });
  const v3InSnapshot = new Set<string>([...v2InContext]);
  for (const item of v2Notes) v3InSnapshot.delete(item.id);
  for (const item of v3Snapshot.shown) v3InSnapshot.add(item.id);

  type Row = {
    id: string;
    stratum: QueryStratum;
    query: string;
    v2Available: number;
    v3: { hit1: number; hit3: number; hit5: number; recall5: number; mrr: number; ndcg5: number; hits: number; topKey: string | null };
    v35: { hit1: number; hit3: number; hit5: number; recall5: number; mrr: number; ndcg5: number; hits: number; topKey: string | null };
  };

  const rows: Row[] = [];
  for (const tc of RETRIEVAL_CASES) {
    const relIds = new Set(tc.expectedKeys.map((k) => world.keyToId.get(k)!).filter(Boolean));
    const v2Avail = relIds.size === 0 ? 1 : [...relIds].some((id) => v2InContext.has(id)) ? 1 : 0;

    const r3 = await world.memory.search(tc.query, { course: tc.course, store: tc.target, limit: 8 });
    const ids3 = r3.map((r) => r.item.id);
    const r35 = searchV35(allItems, tc.query, MEMORY_EVAL_NOW, { course: tc.course, store: tc.target, limit: 8 });
    const ids35 = r35.map((r) => r.item.id);

    rows.push({
      id: tc.id,
      stratum: tc.stratum,
      query: tc.query + (tc.course ? ` [course=${tc.course}]` : ""),
      v2Available: v2Avail,
      v3: {
        hit1: hitAtK(ids3, relIds, 1),
        hit3: hitAtK(ids3, relIds, 3),
        hit5: hitAtK(ids3, relIds, 5),
        recall5: recallAtK(ids3, relIds, 5),
        mrr: mrr(ids3, relIds),
        ndcg5: ndcgAtK(ids3, relIds, 5),
        hits: ids3.length,
        topKey: ids3[0] ? world.idToKey.get(ids3[0]) ?? ids3[0] : null,
      },
      v35: {
        hit1: hitAtK(ids35, relIds, 1),
        hit3: hitAtK(ids35, relIds, 3),
        hit5: hitAtK(ids35, relIds, 5),
        recall5: recallAtK(ids35, relIds, 5),
        mrr: mrr(ids35, relIds),
        ndcg5: ndcgAtK(ids35, relIds, 5),
        hits: ids35.length,
        topKey: ids35[0] ? world.idToKey.get(ids35[0]) ?? ids35[0] : null,
      },
    });
  }

  const strata: QueryStratum[] = ["exact-en", "natural-en", "course-scoped", "zh-phrase", "semantic-paraphrase", "temporal-old", "abstention"];
  const byStratum = strata.map((stratum) => {
    const subset = rows.filter((r) => r.stratum === stratum);
    const avg = (fn: (r: Row) => number) => subset.reduce((s, r) => s + fn(r), 0) / subset.length;
    return {
      stratum,
      n: subset.length,
      v3Hit1: avg((r) => r.v3.hit1),
      v3Hit5: avg((r) => r.v3.hit5),
      v3Mrr: avg((r) => r.v3.mrr),
      v3Ndcg5: avg((r) => r.v3.ndcg5),
      v35Hit1: avg((r) => r.v35.hit1),
      v35Hit5: avg((r) => r.v35.hit5),
      v35Mrr: avg((r) => r.v35.mrr),
      v35Ndcg5: avg((r) => r.v35.ndcg5),
    };
  });

  const nonSemantic = rows.filter((r) => r.stratum !== "semantic-paraphrase");
  const avgOf = (list: Row[], fn: (r: Row) => number) => list.reduce((s, r) => s + fn(r), 0) / list.length;

  return {
    overall: {
      totalQueries: rows.length,
      v2ContextCoverage: avgOf(rows, (r) => r.v2Available),
      v3: {
        hit1: avgOf(rows, (r) => r.v3.hit1),
        hit3: avgOf(rows, (r) => r.v3.hit3),
        hit5: avgOf(rows, (r) => r.v3.hit5),
        mrr: avgOf(rows, (r) => r.v3.mrr),
        ndcg5: avgOf(rows, (r) => r.v3.ndcg5),
      },
      v35: {
        hit1: avgOf(rows, (r) => r.v35.hit1),
        hit3: avgOf(rows, (r) => r.v35.hit3),
        hit5: avgOf(rows, (r) => r.v35.hit5),
        mrr: avgOf(rows, (r) => r.v35.mrr),
        ndcg5: avgOf(rows, (r) => r.v35.ndcg5),
      },
      lexicalOnly: {
        v3Mrr: avgOf(nonSemantic, (r) => r.v3.mrr),
        v3Hit1: avgOf(nonSemantic, (r) => r.v3.hit1),
        v35Mrr: avgOf(nonSemantic, (r) => r.v35.mrr),
        v35Hit1: avgOf(nonSemantic, (r) => r.v35.hit1),
      },
    },
    byStratum,
    failuresV3: rows.filter((r) => r.v3.hit1 === 0).map((r) => ({ id: r.id, stratum: r.stratum, query: r.query, topKeyV3: r.v3.topKey, hitsV3: r.v3.hits, v35Hit1: r.v35.hit1 })),
  };
}

// --- Benchmark 2: Snapshot Budget, Critical Survival, Focus Recall ---------------------------

async function benchSnapshot() {
  const results = [];
  for (const extraNotes of [0, 50, 140]) {
    const world = await seedMemoryWorld({ extraNotes });
    const views = await readAllMemory(world.memory);
    const notesView = views.find((v) => v.target === "notes")!;
    const liveNotes = notesView.items.filter((i) => !i.expiresAt || i.expiresAt >= "2026-11-06");
    const totalNotes = notesView.items.length;

    // v2 capacity check: how many entries fit before hard 2,200 char wall?
    let v2Fit = 0;
    let v2Acc = 0;
    for (const item of notesView.items) {
      if (v2Acc + item.content.length + 3 > LEGACY_NOTES_CHARS) break;
      v2Fit += 1;
      v2Acc += item.content.length + 3;
    }

    // PR #14 v3 snapshot
    const v3Ranked = rankNotes(notesView.items, MEMORY_EVAL_NOW, MEMORY_TARGETS.notes.snapshotTokens!, { focus: [...FOCUS_COURSES] });
    const v3FullSnapshot = renderMemorySnapshot(views, MEMORY_EVAL_NOW, [], { focus: [...FOCUS_COURSES] });
    const v3NotesBlock = v3FullSnapshot.split("\n\n").find((b) => b.startsWith("NOTES"))!;

    const shownIdsV3 = new Set(v3Ranked.shown.map((i) => i.id));
    const criticalIds = liveNotes.filter((i) => i.importance === 5).map((i) => i.id);
    const v3CritSurvived = criticalIds.filter((id) => shownIdsV3.has(id)).length;
    const dssSurvivedV3 = shownIdsV3.has(world.keyToId.get("n_dss_reminder")!);
    const v2MigratedFocusV3 = shownIdsV3.has(world.keyToId.get("n_v2_migrated_fit3171")!);
    const clashFocusV3 = shownIdsV3.has(world.keyToId.get("n_lab_clash")!);

    // Proposed v3.5 snapshot
    const v35Ranked = rankNotesV35(notesView.items, MEMORY_EVAL_NOW, LEGACY_NOTES_CHARS, { focus: [...FOCUS_COURSES] });
    const shownIdsV35 = new Set(v35Ranked.shown.map((i) => i.id));
    const v35CritSurvived = criticalIds.filter((id) => shownIdsV35.has(id)).length;
    const dssSurvivedV35 = shownIdsV35.has(world.keyToId.get("n_dss_reminder")!);
    const v2MigratedFocusV35 = shownIdsV35.has(world.keyToId.get("n_v2_migrated_fit3171")!);
    const clashFocusV35 = shownIdsV35.has(world.keyToId.get("n_lab_clash")!);

    results.push({
      totalNotes,
      v2FitBeforeHardCap: v2Fit,
      v2Blocked: totalNotes - v2Fit,
      v3: {
        shown: v3Ranked.shown.length,
        hidden: v3Ranked.hidden,
        expiredListed: v3Ranked.expired.length,
        notesBlockChars: v3NotesBlock.length,
        budgetOverflowPct: ((estimateTokens(v3NotesBlock) - MEMORY_TARGETS.notes.snapshotTokens!) / MEMORY_TARGETS.notes.snapshotTokens!) * 100,
        notesBlockTokens: estimateTokens(v3NotesBlock),
        fullSnapshotTokens: estimateTokens(v3FullSnapshot),
        criticalSurvival: `${v3CritSurvived}/${criticalIds.length}`,
        dssNoteSurvived: dssSurvivedV3,
        migratedFocusSurvived: v2MigratedFocusV3,
        multiCourseFocusSurvived: clashFocusV3,
      },
      v35: {
        shown: v35Ranked.shown.length,
        renderedChars: v35Ranked.renderedChars,
        budgetOverflowPct: ((v35Ranked.renderedChars - LEGACY_NOTES_CHARS) / LEGACY_NOTES_CHARS) * 100,
        renderedTokens: v35Ranked.renderedTokens,
        criticalSurvival: `${v35CritSurvived}/${criticalIds.length}`,
        dssNoteSurvived: dssSurvivedV35,
        migratedFocusSurvived: v2MigratedFocusV35,
        multiCourseFocusSurvived: clashFocusV35,
      },
    });
  }
  return results;
}

// --- Benchmark 3: Write-Time Dedup (`similarTo`) & Consolidate Clustering --------------------

async function benchDedup() {
  let v3Tp = 0, v3Fp = 0, v3Fn = 0, v3Tn = 0;
  let v35Tp = 0, v35Fp = 0, v35Fn = 0, v35Tn = 0;
  const details: Array<{ id: string; label: string; v3Flagged: boolean; v35Flagged: boolean; v35Sim: number; note: string }> = [];

  for (const pair of DEDUP_PAIRS) {
    const db = await createTestDb();
    const existingDate = new Date(MEMORY_EVAL_NOW.getTime() - pair.existing.daysAgo * DAY_MS);
    const oldStore = new D1MemoryStore(db, () => existingDate);
    const { items: [existingItem] } = await oldStore.commit(
      "notes",
      [{ content: pair.existing.content, course: pair.existing.course, importance: pair.existing.importance }],
      { writer: { author: "agent" } },
    );

    if (pair.withFreshDistractors) {
      const freshStore = new D1MemoryStore(db, () => new Date(MEMORY_EVAL_NOW.getTime() - DAY_MS));
      const existingAll = await freshStore.items("notes");
      await freshStore.commit(
        "notes",
        [
          ...existingAll.map((i) => ({ id: i.id, content: i.content, course: i.course, importance: i.importance })),
          { content: "FIT2004 Week 10 graph lecture covers Bellman-Ford", importance: 5 },
          { content: "FIT2004 consultation hours moved to Thursday 11am", importance: 5 },
          { content: "FIT2004 practice exam released Monday morning", importance: 5 },
          { content: "FIT2004 code runner requires Python 3.11", importance: 5 },
          { content: "FIT2004 mock interview sign-up closes Friday", importance: 5 },
        ],
        { writer: { author: "agent" } },
      );
    }

    const nowStore = new D1MemoryStore(db, () => MEMORY_EVAL_NOW);
    let v3Flagged = false;
    try {
      const res = await writeMemory(nowStore, "notes", [{ action: "add", content: pair.incoming.content }], { now: MEMORY_EVAL_NOW });
      v3Flagged = (res.similar ?? []).some((s) => s.existing.id === existingItem!.id);
    } catch {
      // Exact duplicate error also counts as flagged!
      v3Flagged = true;
    }

    // Compute v3.5 content similarity against corpus df
    const df = new Map<string, number>();
    for (const e of CORPUS_ENTRIES) {
      for (const t of tokenizeV35(e.content)) df.set(t, (df.get(t) ?? 0) + 1);
    }
    const sim35 = contentSimilarityV35(pair.existing.content, pair.incoming.content, df, CORPUS_ENTRIES.length);
    const v35Flagged = sim35 >= 0.42;

    if (pair.label === "duplicate_or_update") {
      if (v3Flagged) v3Tp += 1; else v3Fn += 1;
      if (v35Flagged) v35Tp += 1; else v35Fn += 1;
    } else {
      if (v3Flagged) v3Fp += 1; else v3Tn += 1;
      if (v35Flagged) v35Fp += 1; else v35Tn += 1;
    }
    details.push({ id: pair.id, label: pair.label, v3Flagged, v35Flagged, v35Sim: Number(sim35.toFixed(3)), note: pair.note });
  }

  // Also test `consolidate` clustering on the full corpus (checking false chaining)
  const world = await seedMemoryWorld();
  const door = await world.connectDoor();
  const run = await door.client.callTool({ name: "run_playbook", arguments: { name: "consolidate" } });
  const runText = textOf(run);
  const data = JSON.parse(runText.split("```json\n")[1]!.split("\n```")[0]!) as { clusters: string[][]; stale: unknown[]; expired: unknown[]; entries: unknown[] };
  await door.close();

  const clusterKeys = data.clusters.map((group) => group.map((id) => world.idToKey.get(id) ?? id));

  // Proposed v3.5 in-memory clustering (O(1) DB reads: 1 items() query, IDF-cosine >= 0.55)
  const editableV35 = (await world.memory.items()).filter((i) => i.store === "user" || i.store === "notes");
  const dfAll = new Map<string, number>();
  for (const e of editableV35) {
    for (const t of tokenizeV35(e.content)) dfAll.set(t, (dfAll.get(t) ?? 0) + 1);
  }
  const p35 = new Map(editableV35.map((i) => [i.id, i.id]));
  const root35 = (id: string): string => (p35.get(id) === id ? id : root35(p35.get(id)!));
  for (let i = 0; i < editableV35.length; i += 1) {
    for (let j = i + 1; j < editableV35.length; j += 1) {
      if (editableV35[i]!.store !== editableV35[j]!.store) continue;
      if (contentSimilarityV35(editableV35[i]!.content, editableV35[j]!.content, dfAll, editableV35.length) >= 0.55) {
        p35.set(root35(editableV35[j]!.id), root35(editableV35[i]!.id));
      }
    }
  }
  const g35 = new Map<string, string[]>();
  for (const item of editableV35) g35.set(root35(item.id), [...(g35.get(root35(item.id)) ?? []), world.idToKey.get(item.id) ?? item.id]);
  const v35Clusters = [...g35.values()].filter((g) => g.length > 1);

  return {
    v3: { tp: v3Tp, fp: v3Fp, fn: v3Fn, tn: v3Tn, ...f1Score(v3Tp, v3Fp, v3Fn) },
    v35: { tp: v35Tp, fp: v35Fp, fn: v35Fn, tn: v35Tn, ...f1Score(v35Tp, v35Fp, v35Fn) },
    details,
    consolidateClustersOnCorpus: clusterKeys,
    v35ClustersOnCorpus: v35Clusters,
  };
}

// --- Benchmark 4: Evidence-Driven Staleness Edge Cases ---------------------------------------

async function benchStaleness() {
  const world = await seedMemoryWorld();
  const items = await world.memory.items("notes");
  const byKey = (key: string) => items.find((i) => i.id === world.keyToId.get(key))!;

  const trueStaleDeadline = byKey("n_fit3171_a3_stale").stale !== null;
  const trueStaleGrade = byKey("n_fit2004_a1_remark").stale !== null;
  const unchangedNotStale = byKey("n_fit3171_surrogate").stale === null;
  const flapFalsePositive = byKey("n_fit2086_flap").stale !== null; // BUG: archived then restored 1h later still flagged!

  // Test metadata-only edit wiping staleness
  const staleId = world.keyToId.get("n_fit3171_a3_stale")!;
  await writeMemory(world.memory, "notes", [{ action: "patch", id: staleId, importance: 4 }], { now: MEMORY_EVAL_NOW });
  const afterMetaPatch = await world.memory.item(staleId);
  const metadataEditWipedStale = afterMetaPatch?.stale === null; // BUG: changing importance silently cleared MAY BE STALE!

  // Test unvalidated evidence reference
  let invalidEvidenceAccepted = false;
  try {
    await writeMemory(world.memory, "notes", [{ action: "add", content: "Ghost item note", evidence: "campus-moodle:assessment:999999" }], { now: MEMORY_EVAL_NOW });
    invalidEvidenceAccepted = true;
  } catch {
    invalidEvidenceAccepted = false;
  }

  // Test memoryNudge awareness of MAY BE STALE, expired, and NOTES > 40
  const views = await readAllMemory(world.memory);
  const nudge = memoryNudge(views, MEMORY_EVAL_NOW);

  return {
    trueStaleDeadlineDetected: trueStaleDeadline,
    trueStaleGradeDetected: trueStaleGrade,
    unchangedCorrectlyClean: unchangedNotStale,
    flapArchiveRestoreFalsePositive: flapFalsePositive,
    metadataOnlyPatchSilentlyClearedStale: metadataEditWipedStale,
    nonExistentEvidenceSilentlyAccepted: invalidEvidenceAccepted,
    nudgeMentionsStaleOrExpiredOrConsolidate: /stale|expired|consolidate/i.test(nudge),
    actualNudge: nudge,
  };
}

// --- Benchmark 5: 30-Day `touch` Hebbian Feedback Loop Simulation ----------------------------

async function benchTouchFeedbackLoop() {
  const world = await seedMemoryWorld();
  let clock = new Date(MEMORY_EVAL_NOW.getTime());
  const queries = [
    "FIT2004",
    "FIT3171",
    "FIT2004 exam",
    "FIT3171 lab",
    "FIT2004 A2",
    "FIT3171 assignment",
  ];

  // Simulate 30 days, 2 searches/day through PR #14's memory_search (which calls touch() on ALL limit=8 results)
  for (let day = 1; day <= 30; day += 1) {
    clock = new Date(MEMORY_EVAL_NOW.getTime() + day * DAY_MS);
    const store = new D1MemoryStore(world.db, () => clock);
    for (let s = 0; s < 2; s += 1) {
      const q = queries[(day * 2 + s) % queries.length]!;
      const res = await store.search(q, { limit: 8 });
      await store.touch(res.map((r) => r.item.id));
    }
  }

  const finalStore = new D1MemoryStore(world.db, () => clock);
  const finalNotes = await finalStore.items("notes");
  const topUsed = [...finalNotes]
    .sort((a, b) => b.useCount - a.useCount)
    .slice(0, 6)
    .map((i) => ({ key: world.idToKey.get(i.id), importance: i.importance, useCount: i.useCount, recency: Number(recencyOf(i, clock).toFixed(3)) }));

  // Check if trivial note `n_fresh_3171_5` ("tutor likes blue pens", imp=1) or distractors got reinforced
  const bluePens = finalNotes.find((i) => i.id === world.keyToId.get("n_fresh_3171_5"))!;
  const dssNote = finalNotes.find((i) => i.id === world.keyToId.get("n_dss_reminder"))!;
  const rankedAfter30d = rankNotes(finalNotes, clock, MEMORY_TARGETS.notes.snapshotTokens!, { focus: [...FOCUS_COURSES] });
  const shownAfter30d = new Set(rankedAfter30d.shown.map((i) => i.id));

  return {
    daysSimulated: 30,
    totalSearches: 60,
    topUsedEntries: topUsed,
    bluePensUseCount: bluePens.useCount,
    bluePensInSnapshotAfter30d: shownAfter30d.has(bluePens.id),
    dssReminderUseCount: dssNote.useCount,
    dssReminderInSnapshotAfter30d: shownAfter30d.has(dssNote.id),
    entriesReinforcedAboveZero: finalNotes.filter((i) => i.useCount > 0).length,
  };
}

// --- Benchmark 6 & 7: Token Economy, KV-Cache Stability, SQL Query Count & Latency Scaling ---

async function benchScalingAndTokens() {
  const sizes = [
    { label: "N~10", entries: CORPUS_ENTRIES.slice(0, 15), extra: 0 },
    { label: "N~50", entries: CORPUS_ENTRIES, extra: 0 },
    { label: "N~100", entries: CORPUS_ENTRIES, extra: 50 },
    { label: "N~190", entries: CORPUS_ENTRIES, extra: 140 },
  ];

  const rows = [];
  for (const cfg of sizes) {
    let counter!: ReturnType<typeof wrapCountingD1>;
    const world = await seedMemoryWorld({
      entries: cfg.entries,
      extraNotes: cfg.extra,
      wrapDb: (db) => {
        counter = wrapCountingD1(db);
        return counter.db;
      },
    });
    const noteCount = (await world.memory.items("notes")).length;

    // 1. initialize / createDoorMcpServer
    counter.reset();
    const tInit = performance.now();
    const door1 = await world.connectDoor(() => MEMORY_EVAL_NOW);
    const initMs = performance.now() - tInit;
    const initQueries = counter.stats();

    // Claude Code keeps the first 2,048 characters of server instructions and OpenAI asks for the
    // key points in 512: the pointer to get_memory({snapshot:true}) must sit inside that.
    const instructionsChars = door1.instructions.length;
    const memoryReachableWhenCut = door1.instructions.slice(0, 512).includes("get_memory({snapshot:true})");

    // 2. get_memory
    counter.reset();
    const tGet = performance.now();
    const getMemRes = await door1.client.callTool({ name: "get_memory", arguments: {} });
    const getMemMs = performance.now() - tGet;
    const getMemQueries = counter.stats();
    const getMemText = textOf(getMemRes);

    // 3. memory add (single note)
    counter.reset();
    const tAdd = performance.now();
    const addRes = await door1.client.callTool({
      name: "memory",
      arguments: { target: "notes", operations: [{ action: "add", content: "FIT2004 A3 uses Rust instead of Python this semester", importance: 4 }] },
    });
    const addMs = performance.now() - tAdd;
    const addQueries = counter.stats();
    const addText = textOf(addRes);

    // 4. memory_search
    counter.reset();
    const tSearch = performance.now();
    const searchRes = await door1.client.callTool({
      name: "memory_search",
      arguments: { query: "closed book", limit: 8 },
    });
    const searchMs = performance.now() - tSearch;
    const searchQueries = counter.stats();
    const searchText = textOf(searchRes);

    // 5. run_playbook("consolidate")
    counter.reset();
    const tCons = performance.now();
    const consRes = await door1.client.callTool({
      name: "run_playbook",
      arguments: { name: "consolidate" },
    });
    const consMs = performance.now() - tCons;
    const consQueries = counter.stats();
    const consText = textOf(consRes);

    await door1.close();

    rows.push({
      label: cfg.label,
      notes: noteCount,
      instructionsChars,
      memoryReachableWhenCut,
      init: { ms: Number(initMs.toFixed(2)), sqlReads: initQueries.reads, tokens: estimateTokens(door1.instructions) },
      getMemory: { ms: Number(getMemMs.toFixed(2)), sqlReads: getMemQueries.reads, chars: getMemText.length, tokens: estimateTokens(getMemText) },
      memoryAdd: { ms: Number(addMs.toFixed(2)), sqlTotal: addQueries.statements, chars: addText.length, tokens: estimateTokens(addText) },
      memorySearch: { ms: Number(searchMs.toFixed(2)), sqlTotal: searchQueries.statements, chars: searchText.length, tokens: estimateTokens(searchText) },
      consolidate: { ms: Number(consMs.toFixed(2)), sqlReads: consQueries.reads, chars: consText.length, tokens: estimateTokens(consText) },
    });
  }
  return rows;
}

// --- Benchmark 1b: Held-out retrieval (never used to tune the glossary or the scorer) ---------

export async function benchHeldOut() {
  const world = await seedMemoryWorld();
  const score = async (withPhrasings: boolean) => {
    const rows: Array<{ id: string; query: string; hit1: number; hit5: number; mrr: number; top: string | null }> = [];
    for (const tc of HELDOUT_CASES) {
      const relIds = new Set(tc.expectedKeys.map((k) => world.keyToId.get(k)!).filter(Boolean));
      const hits = await world.memory.search(tc.query, { limit: 8, ...(withPhrasings ? { queries: tc.phrasings } : {}) });
      const ids = hits.map((hit) => hit.item.id);
      rows.push({ id: tc.id, query: tc.query, hit1: hitAtK(ids, relIds, 1), hit5: hitAtK(ids, relIds, 5), mrr: mrr(ids, relIds), top: ids[0] ? world.idToKey.get(ids[0]) ?? ids[0] : null });
    }
    const avg = (fn: (row: (typeof rows)[number]) => number) => rows.reduce((sum, row) => sum + fn(row), 0) / rows.length;
    return { rows, hit1: avg((row) => row.hit1), hit5: avg((row) => row.hit5), mrr: avg((row) => row.mrr) };
  };
  return { n: HELDOUT_CASES.length, queryOnly: await score(false), withAgentPhrasings: await score(true) };
}

// --- Main Runner & Report Generator ----------------------------------------------------------

async function main() {
  const retrieval = await benchRetrieval();
  const heldOut = await benchHeldOut();
  const snapshot = await benchSnapshot();
  const dedup = await benchDedup();
  const staleness = await benchStaleness();
  const touchLoop = await benchTouchFeedbackLoop();
  const scaling = await benchScalingAndTokens();

  const report = {
    generatedAt: new Date().toISOString(),
    retrieval,
    heldOut,
    snapshot,
    dedup,
    staleness,
    touchLoop,
    scaling,
  };

  const md: string[] = [
    "# Memory retrieval benchmark (current store vs v2 and the v3.5 reference ranker)",
    "",
    "## 1. Retrieval Quality (32 Bilingual Queries across 7 Strata)",
    "",
    `| Metric | Memory v2 (No Search) | Current (shipped) | v3.5 reference (not shipped) | Delta (v3.5 vs current) |`,
    `| --- | ---: | ---: | ---: | ---: |`,
    `| Overall Hit@1 | – | ${pct(retrieval.overall.v3.hit1)} | **${pct(retrieval.overall.v35.hit1)}** | +${((retrieval.overall.v35.hit1 - retrieval.overall.v3.hit1) * 100).toFixed(1)}pp |`,
    `| Overall Hit@3 | – | ${pct(retrieval.overall.v3.hit3)} | **${pct(retrieval.overall.v35.hit3)}** | +${((retrieval.overall.v35.hit3 - retrieval.overall.v3.hit3) * 100).toFixed(1)}pp |`,
    `| Overall Hit@5 | – | ${pct(retrieval.overall.v3.hit5)} | **${pct(retrieval.overall.v35.hit5)}** | +${((retrieval.overall.v35.hit5 - retrieval.overall.v3.hit5) * 100).toFixed(1)}pp |`,
    `| Overall MRR | – | ${fmt(retrieval.overall.v3.mrr)} | **${fmt(retrieval.overall.v35.mrr)}** | +${fmt(retrieval.overall.v35.mrr - retrieval.overall.v3.mrr)} |`,
    `| Overall NDCG@5 | – | ${fmt(retrieval.overall.v3.ndcg5)} | **${fmt(retrieval.overall.v35.ndcg5)}** | +${fmt(retrieval.overall.v35.ndcg5 - retrieval.overall.v3.ndcg5)} |`,
    `| Lexical-Only MRR (excl. paraphrases) | – | ${fmt(retrieval.overall.lexicalOnly.v3Mrr)} | **${fmt(retrieval.overall.lexicalOnly.v35Mrr)}** | +${fmt(retrieval.overall.lexicalOnly.v35Mrr - retrieval.overall.lexicalOnly.v3Mrr)} |`,
    `| Context Availability (v2 2200-char cap) | ${pct(retrieval.overall.v2ContextCoverage)} | 100.0% (searchable) | 100.0% (searchable) | – |`,
    "",
    "### Per-Stratum Breakdown",
    "",
    "| Stratum | N | current Hit@1 | current Hit@5 | current MRR | v3.5 Hit@1 | v3.5 Hit@5 | v3.5 MRR |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...retrieval.byStratum.map(
      (s) =>
        `| ${s.stratum} | ${s.n} | ${pct(s.v3Hit1)} | ${pct(s.v3Hit5)} | ${fmt(s.v3Mrr)} | **${pct(s.v35Hit1)}** | **${pct(s.v35Hit5)}** | **${fmt(s.v35Mrr)}** |`,
    ),
    "",
    "## 1b. Held-out retrieval (16 queries written after the glossary was frozen; never tuned against)",
    "",
    "Section 1's cases were written alongside src/cross-lingual.ts, so its scores are an upper bound. These are the honest number for a phrasing nobody anticipated, with the user's words alone and with the English keywords a connected agent adds through `queries`.",
    "",
    "| Mode | Hit@1 | Hit@5 | MRR |",
    "| --- | ---: | ---: | ---: |",
    `| query only | ${pct(heldOut.queryOnly.hit1)} | ${pct(heldOut.queryOnly.hit5)} | ${fmt(heldOut.queryOnly.mrr)} |`,
    `| query + agent phrasings | ${pct(heldOut.withAgentPhrasings.hit1)} | ${pct(heldOut.withAgentPhrasings.hit5)} | ${fmt(heldOut.withAgentPhrasings.mrr)} |`,
    "",
    "| Case | Query | query only: top / Hit@5 | + phrasings: top / Hit@5 |",
    "| --- | --- | --- | --- |",
    ...heldOut.queryOnly.rows.map((row, index) => {
      const withP = heldOut.withAgentPhrasings.rows[index]!;
      return `| ${row.id} | ${row.query} | ${row.top ?? "–"} / ${row.hit5 ? "yes" : "**no**"} | ${withP.top ?? "–"} / ${withP.hit5 ? "yes" : "**no**"} |`;
    }),
    "",
    "## 2. Snapshot Tiering, Budget Accuracy & Critical Fact Survival",
    "",
    "| Total Notes | v2 Hard-Cap Fit | v3 Shown / Hidden | v3 Notes Chars (vs 2200 budget) | v3 Critical (imp=5) | v3 DSS Note | v3 Migrated Focus | v3.5 Notes Chars | v3.5 Critical (imp=5) | v3.5 DSS Note |",
    "| ---: | ---: | --- | ---: | --- | --- | --- | ---: | --- | --- |",
    ...snapshot.map(
      (s) =>
        `| ${s.totalNotes} | ${s.v2FitBeforeHardCap} (${s.v2Blocked} blocked) | ${s.v3.shown} / ${s.v3.hidden} | ${s.v3.notesBlockChars} (+${s.v3.budgetOverflowPct.toFixed(0)}%) | ${s.v3.criticalSurvival} | ${s.v3.dssNoteSurvived ? "YES" : "**EVICTED**"} | ${s.v3.migratedFocusSurvived ? "YES" : "**MISSED**"} | ${s.v35.renderedChars} (${s.v35.budgetOverflowPct.toFixed(0)}%) | **${s.v35.criticalSurvival}** | **${s.v35.dssNoteSurvived ? "YES" : "NO"}** |`,
    ),
    "",
    "## 3. Write-Time Deduplication (`similarTo`) & Clustering (10 TP / 10 TN Pairs)",
    "",
    "| System | TP | FP | FN | TN | Precision | Recall | F1 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| Current (shipped) | ${dedup.v3.tp} | ${dedup.v3.fp} | ${dedup.v3.fn} | ${dedup.v3.tn} | ${pct(dedup.v3.precision)} | ${pct(dedup.v3.recall)} | ${fmt(dedup.v3.f1)} |`,
    `| v3.5 reference | ${dedup.v35.tp} | ${dedup.v35.fp} | ${dedup.v35.fn} | ${dedup.v35.tn} | **${pct(dedup.v35.precision)}** | **${pct(dedup.v35.recall)}** | **${fmt(dedup.v35.f1)}** |`,
    "",
    `Current \`consolidate\` clusters on 56-note corpus: \`${JSON.stringify(dedup.consolidateClustersOnCorpus)}\` vs v3.5 reference (1 SQL read): \`${JSON.stringify(dedup.v35ClustersOnCorpus)}\``,
    "",
    "## 4. Evidence-Driven Staleness Audit",
    "",
    `- True stale (deadline.changed): **${staleness.trueStaleDeadlineDetected ? "PASS" : "FAIL"}**`,
    `- True stale (grade.changed): **${staleness.trueStaleGradeDetected ? "PASS" : "FAIL"}**`,
    `- Unchanged evidence stays clean: **${staleness.unchangedCorrectlyClean ? "PASS" : "FAIL"}**`,
    `- Archive+Restore flap (1h apart) false-positive stale: **${staleness.flapArchiveRestoreFalsePositive ? "BUG CONFIRMED (falsely marked STALE)" : "CLEAN"}**`,
    `- Metadata-only patch (importance) wipes MAY BE STALE: **${staleness.metadataOnlyPatchSilentlyClearedStale ? "BUG CONFIRMED (silently cleared STALE)" : "CLEAN"}**`,
    `- Non-existent evidence ref accepted: **${staleness.nonExistentEvidenceSilentlyAccepted ? "BUG CONFIRMED (accepted silently)" : "REJECTED"}**`,
    `- \`memoryNudge()\` surfaces STALE / expired / >40 consolidate: **${staleness.nudgeMentionsStaleOrExpiredOrConsolidate ? "YES" : "NO (missing)"}**`,
    "",
    "## 5. 30-Day `touch()` Feedback Loop Simulation (60 searches, limit=8)",
    "",
    `- Entries reinforced (\`use_count > 0\`): **${touchLoop.entriesReinforcedAboveZero}**`,
    `- Trivial imp=1 note ("tutor likes blue pens") use count: **${touchLoop.bluePensUseCount}**, still in snapshot after 30d: **${touchLoop.bluePensInSnapshotAfter30d}**`,
    `- Critical imp=5 DSS accommodation note use count: **${touchLoop.dssReminderUseCount}**, in snapshot after 30d: **${touchLoop.dssReminderInSnapshotAfter30d}**`,
    "",
    "## 6. Token Footprint & SQL Scaling (current)",
    "",
    "| Scale | instructions chars / memory reachable if cut at 512 | init SQL reads / tok | get_memory tok | memory(add) tok | memory_search tok | consolidate SQL reads / ms / tok |",
    "| --- | --- | --- | ---: | ---: | ---: | --- |",
    ...scaling.map(
      (r) =>
        `| ${r.label} (${r.notes} notes) | ${r.instructionsChars} / ${r.memoryReachableWhenCut ? "YES" : "**NO**"} | ${r.init.sqlReads} reads / ${r.init.tokens} tok | ${r.getMemory.tokens} tok | **${r.memoryAdd.tokens} tok** | ${r.memorySearch.tokens} tok | **${r.consolidate.sqlReads} reads** / ${r.consolidate.ms}ms / **${r.consolidate.tokens} tok** |`,
    ),
  ];

  const outDir = path.join("evals", "results", "memory-bench");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(path.join(outDir, "report.md"), md.join("\n") + "\n");
  console.log(md.join("\n"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
