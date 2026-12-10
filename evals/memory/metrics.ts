// Standard IR & memory-system evaluation metrics, plus a query-counting D1 proxy and
// an improved zero-LLM reference retriever/ranker (v3.5) for controlled A/B/C comparison
// against Memory v2 and PR #14 Memory v3.

import { estimateTokens, isExpired, recencyOf, type MemoryItem, type MemorySearchOptions, type MemoryStoreName, type ScoredMemory } from "../../src/memory";
import { renderEntry, type RankedNotes, type SnapshotOptions } from "../../src/agent-memory";

// --- Standard IR Metrics ---------------------------------------------------------------------

export function recallAtK(retrievedIds: string[], relevantIds: Set<string>, k: number): number {
  if (relevantIds.size === 0) return retrievedIds.length === 0 ? 1 : 0;
  const top = retrievedIds.slice(0, k);
  const hit = top.filter((id) => relevantIds.has(id)).length;
  return hit / relevantIds.size;
}

export function hitAtK(retrievedIds: string[], relevantIds: Set<string>, k: number): number {
  if (relevantIds.size === 0) return retrievedIds.length === 0 ? 1 : 0;
  return retrievedIds.slice(0, k).some((id) => relevantIds.has(id)) ? 1 : 0;
}

export function mrr(retrievedIds: string[], relevantIds: Set<string>): number {
  if (relevantIds.size === 0) return retrievedIds.length === 0 ? 1 : 0;
  const idx = retrievedIds.findIndex((id) => relevantIds.has(id));
  return idx === -1 ? 0 : 1 / (idx + 1);
}

export function ndcgAtK(retrievedIds: string[], relevantIds: Set<string>, k: number): number {
  if (relevantIds.size === 0) return retrievedIds.length === 0 ? 1 : 0;
  const top = retrievedIds.slice(0, k);
  let dcg = 0;
  for (let i = 0; i < top.length; i += 1) {
    if (relevantIds.has(top[i]!)) dcg += 1 / Math.log2(i + 2);
  }
  const idealCount = Math.min(k, relevantIds.size);
  let idcg = 0;
  for (let i = 0; i < idealCount; i += 1) {
    idcg += 1 / Math.log2(i + 2);
  }
  return idcg === 0 ? 0 : dcg / idcg;
}

export function f1Score(tp: number, fp: number, fn: number): { precision: number; recall: number; f1: number } {
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1 };
}

// --- Query-Counting D1 Spy -------------------------------------------------------------------

export interface QueryCounter {
  db: D1Database;
  reset: () => void;
  stats: () => { statements: number; batches: number; reads: number; writes: number };
}

export function wrapCountingD1(db: D1Database): QueryCounter {
  let statements = 0;
  let batches = 0;
  let reads = 0;
  let writes = 0;

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const isRead = /^\s*(SELECT|WITH|EXPLAIN)/i.test(sql);
    const bump = () => {
      statements += 1;
      if (isRead) reads += 1;
      else writes += 1;
    };
    return {
      bind(...values: unknown[]) {
        return wrapStmt(stmt.bind(...values), sql);
      },
      first<T = unknown>(colName?: string) {
        bump();
        return colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>();
      },
      run<T = Record<string, unknown>>() {
        bump();
        return stmt.run<T>();
      },
      all<T = Record<string, unknown>>() {
        bump();
        return stmt.all<T>();
      },
      raw<T = unknown[]>(options?: { columnNames?: boolean }) {
        bump();
        return stmt.raw<T>(options as never);
      },
    } as D1PreparedStatement;
  };

  const proxy: D1Database = {
    prepare(sql: string) {
      return wrapStmt(db.prepare(sql), sql);
    },
    async batch<T = unknown>(stmts: D1PreparedStatement[]) {
      batches += 1;
      statements += stmts.length;
      writes += stmts.length;
      return db.batch<T>(stmts);
    },
    exec(sql: string) {
      statements += 1;
      return db.exec(sql);
    },
    dump() {
      return db.dump();
    },
    withSession: db.withSession?.bind(db),
  } as D1Database;

  return {
    db: proxy,
    reset() {
      statements = 0;
      batches = 0;
      reads = 0;
      writes = 0;
    },
    stats() {
      return { statements, batches, reads, writes };
    },
  };
}

// --- Proposed v3.5 Zero-LLM Reference Implementation (for A/B/C comparison) ------------------
// Demonstrates how much recall/precision/latency is recovered purely by fixing PR #14's
// tokenization, weighting, scoping, similarity, and ranking math — with ZERO LLM/embedding calls.

const EN_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "for", "with", "that", "this", "these", "those",
  "are", "was", "were", "is", "am", "be", "been", "being", "has", "have", "had", "do", "does", "did",
  "not", "no", "they", "their", "them", "we", "our", "us", "you", "your", "i", "me", "my", "he", "she", "it", "its",
  "from", "about", "into", "on", "in", "at", "to", "of", "by", "as", "up", "out", "over",
  "what", "when", "where", "which", "who", "whom", "why", "how", "can", "could", "should", "would", "will",
  "all", "any", "some", "there", "here", "just", "very", "also", "then", "than", "so", "if",
]);

const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff]/;

/** Extracts normalized lexical units: English words (word-bounded, stopword-filtered) + CJK bigrams/trigrams. */
export function tokenizeV35(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  // Latin/alphanumeric words (preserves unit codes like fit2004, a2, 3nf)
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    const word = match[0]!;
    if (word.length === 1 && !/\d/.test(word)) continue;
    if (EN_STOPWORDS.has(word)) continue;
    tokens.push(word);
    // Light suffix stemming for English plurals / -ed / -ing
    if (word.length > 4 && word.endsWith("ing")) tokens.push(word.slice(0, -3));
    else if (word.length > 4 && word.endsWith("ed")) tokens.push(word.slice(0, -2));
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) tokens.push(word.slice(0, -1));
  }
  // CJK contiguous spans -> bigrams + trigrams (so non-contiguous 2-char Chinese words always match!)
  for (const match of lower.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    const chars = [...match[0]!];
    if (chars.length === 1) {
      tokens.push(chars[0]!);
    } else {
      for (let i = 0; i + 2 <= chars.length; i += 1) tokens.push(chars.slice(i, i + 2).join(""));
      for (let i = 0; i + 3 <= chars.length; i += 1) tokens.push(chars.slice(i, i + 3).join(""));
    }
  }
  return [...new Set(tokens)];
}

/** BM25-inspired IDF-weighted lexical match in memory (pure zero-LLM, O(N) over <=200 entries). */
export function searchV35(items: MemoryItem[], query: string, now: Date, options: MemorySearchOptions = {}): ScoredMemory[] {
  const course = options.course ? options.course.toUpperCase() : null;
  const pool = items.filter((item) => (!options.store || item.store === options.store) && (options.includeExpired || !isExpired(item, now)));
  const qTokens = tokenizeV35(query);

  // Compute corpus DF over pool for IDF weighting (always positive with +1 smoothing!)
  const docTokens = new Map<string, Set<string>>();
  const df = new Map<string, number>();
  for (const item of pool) {
    const set = new Set(tokenizeV35(`${item.content} ${item.course ?? ""}`));
    docTokens.set(item.id, set);
    for (const tok of set) df.set(tok, (df.get(tok) ?? 0) + 1);
  }
  const N = Math.max(1, pool.length);
  const idf = (tok: string) => Math.log(1 + (N - (df.get(tok) ?? 0) + 0.5) / ((df.get(tok) ?? 0) + 0.5));

  // Query-side max possible IDF sum (gives calibrated [0,1] relevance instead of distorted raw/maxRaw!)
  const qMaxIdf = qTokens.reduce((sum, tok) => sum + idf(tok), 0);

  const scored: ScoredMemory[] = [];
  for (const item of pool) {
    const dSet = docTokens.get(item.id)!;
    const courseMatch = Boolean(course && (item.course === course || item.content.toUpperCase().includes(course)));

    let lexical = 0;
    if (qTokens.length > 0) {
      let matchedIdf = 0;
      for (const tok of qTokens) {
        if (dSet.has(tok)) {
          matchedIdf += idf(tok);
        } else if (!CJK_CHAR.test(tok) && tok.length >= 4) {
          // Prefix match fallback for word variations (e.g. "recurr" -> "recurrence")
          for (const dTok of dSet) {
            if (dTok.startsWith(tok) || (dTok.length >= 4 && tok.startsWith(dTok))) {
              matchedIdf += idf(tok) * 0.7;
              break;
            }
          }
        }
      }
      lexical = qMaxIdf > 0 ? matchedIdf / qMaxIdf : 0;
      // Strict lexical gate: course filter MUST NOT resurrect zero-relevance entries when a query is present!
      if (lexical === 0) continue;
    } else if (course && !courseMatch) {
      continue;
    }

    // Course boosts already-matched items (or selects when query is empty)
    const relevance = qTokens.length === 0 ? (courseMatch ? 1 : 0.5) : Math.min(1, lexical + (courseMatch ? 0.15 : 0));
    const recency = recencyOf(item, now);
    const importance = item.importance / 5;
    // Relevance-dominant weighting (0.72 / 0.14 / 0.14) — prevents recency+importance from drowning exact matches
    const score = 0.72 * relevance + 0.14 * recency + 0.14 * importance;
    scored.push({
      item,
      relevance: Math.round(relevance * 1000) / 1000,
      recency: Math.round(recency * 1000) / 1000,
      importance: Math.round(importance * 1000) / 1000,
      score: Math.round(score * 1000) / 1000,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || b.relevance - a.relevance || b.item.updatedAt.localeCompare(a.item.updatedAt))
    .slice(0, options.limit ?? 10);
}

/** Pure content-similarity dedup (IDF-weighted cosine over lexical tokens, stripping course-code-only false positives). */
const UNIT_CODE_RE = /^[a-z]{2,4}\d{3,4}[a-z]?$/;

export function contentSimilarityV35(a: string, b: string, dfMap?: Map<string, number>, corpusSize = 50): number {
  // Remove bare unit codes from similarity overlap so two unrelated notes in FIT2004 don't collide
  const tokA = new Set(tokenizeV35(a).filter((t) => !UNIT_CODE_RE.test(t)));
  const tokB = new Set(tokenizeV35(b).filter((t) => !UNIT_CODE_RE.test(t)));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  const weight = (t: string) => {
    const df = dfMap?.get(t) ?? 1;
    return Math.log(1 + corpusSize / (df + 1));
  };
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const t of tokA) {
    const w = weight(t);
    normA += w * w;
    if (tokB.has(t)) dot += w * w;
  }
  for (const t of tokB) {
    const w = weight(t);
    normB += w * w;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Fixed snapshot ranker: pins importance=5, checks content for focus courses, budgets actual rendered length. */
export function rankNotesV35(items: MemoryItem[], now: Date, charBudget: number, options: SnapshotOptions = {}): RankedNotes & { renderedChars: number; renderedTokens: number } {
  const focus = (options.focus ?? []).map((code) => code.toUpperCase());
  const expired = items.filter((item) => isExpired(item, now));
  const live = items.filter((item) => !isExpired(item, now));

  const isFocused = (item: MemoryItem) =>
    focus.some((code) => item.course === code || item.content.toUpperCase().includes(code));

  const ranked = live
    .map((item) => ({
      item,
      pinned: item.importance === 5,
      score: (item.importance === 5 ? 10 : 0) + (isFocused(item) ? 1.0 : 0) + 0.5 * recencyOf(item, now) + 0.8 * (item.importance / 5),
    }))
    .sort((a, b) => b.score - a.score || a.item.position - b.item.position);

  const shown: MemoryItem[] = [];
  let used = 0;
  for (const { item } of ranked) {
    const rendered = renderEntry(item);
    const cost = rendered.length + 1; // exact rendered line length + newline!
    if (shown.length > 0 && used + cost > charBudget) continue;
    shown.push(item);
    used += cost;
  }
  shown.sort((a, b) => a.position - b.position);
  const fullText = shown.map((item) => renderEntry(item)).join("\n");
  return {
    shown,
    hidden: live.length - shown.length,
    expired,
    renderedChars: fullText.length,
    renderedTokens: estimateTokens(fullText),
  };
}
