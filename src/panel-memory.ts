// /panel/memory: what every agent session reads first (ADR-0047), shown as entries the user can
// edit one at a time, beside a feed of who changed what with an Undo on each change.

import type { ActivityEntry } from "./activity";
import {
  entryDate,
  MEMORY_ACTIVITY_NAMES,
  MEMORY_TARGETS,
  metaLines,
  MemoryOperationError,
  type MemoryOperation,
  type MemoryTarget,
  type MemoryView,
  readAllMemory,
  staleEntries,
  trackMemoryWrite,
  undoOperations,
  writeMemory,
} from "./agent-memory";
import { clientMark, clientTile, icon } from "./marks";
import { isExpired, localDay, type MemoryHistoryEntry, type MemoryItem, type MemoryItemStore, MemoryConflictError, type ScoredMemory } from "./memory";
import type { PanelRuntime } from "./panel";
import { buildStructuredMemory } from "./panel-api";
import { emptyAsk, MEMORY_PURPOSE, memoryTitle, PANEL_SCRIPT, PANEL_STYLE, shortAgo } from "./panel-kit";
import { computeCsrfToken } from "./settings";
import { escapeHtml, renderPage } from "./ui";

const WRITABLE = new Set<string>(["user", "notes", "corrections"]);
const CORRECTION_PREFIX = /^- \[\d{4}-\d{2}-\d{2}\] /;
const DONE: Record<string, string> = { added: "Added.", edited: "Saved.", removed: "Deleted.", undone: "Undone.", confirmed: "Marked as still true." };
const EMPTY_ASK: Partial<Record<MemoryTarget, [string, string]>> = {
  user: ["Nothing yet. Your agent writes this as it gets to know you.", "Get to know me."],
  notes: ["No follow-ups or decisions yet.", "What should you keep track of for me this week?"],
  corrections: ["No rules yet. Tell your agent when it gets something wrong.", "Remember that I never want reminders on Sundays."],
};

function itemStore(runtime: PanelRuntime): MemoryItemStore | null {
  const store = runtime.memory as Partial<MemoryItemStore>;
  return typeof store.search === "function" && typeof store.history === "function" ? (store as MemoryItemStore) : null;
}

export async function renderMemoryPage(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { views?: MemoryView[]; changes?: ActivityEntry[]; csrf?: string },
): Promise<string> {
  const now = runtime.now ? runtime.now() : new Date();
  const items = itemStore(runtime);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const entryId = url.searchParams.get("entry");
  const [views, changes, csrf, results, history] = await Promise.all([
    preloaded?.views ? Promise.resolve(preloaded.views) : readAllMemory(runtime.memory),
    preloaded?.changes ? Promise.resolve(preloaded.changes) : runtime.activity.list({ kind: "memory", names: MEMORY_ACTIVITY_NAMES, limit: 60 }),
    preloaded?.csrf ? Promise.resolve(preloaded.csrf) : computeCsrfToken(runtime.adminToken),
    items && query ? items.search(query, { limit: 12, includeExpired: true }) : Promise.resolve(null),
    items && entryId && /^m_[0-9a-f]{8}$/.test(entryId) ? items.history(entryId) : Promise.resolve(null),
  ]);
  const done = DONE[url.searchParams.get("saved") ?? ""];
  const error = url.searchParams.get("error");
  const errorTarget = url.searchParams.get("target");
  // Stores the user can edit first; the read-only term list last.
  const ordered = [...views].sort((a, b) => Number(!WRITABLE.has(a.target)) - Number(!WRITABLE.has(b.target)));
  const cards = ordered.map((view) => renderStore(view, csrf, now, errorTarget === view.target ? error : null)).join("");
  const total = views.reduce((sum, view) => sum + view.items.length, 0);
  const stale = views.reduce((sum, view) => sum + view.items.filter((item) => item.stale).length, 0);
  const expired = views.reduce((sum, view) => sum + view.items.filter((item) => isExpired(item, now)).length, 0);
  const side = history ? renderHistory(entryId!, history, views, now) : renderChanges(changes, csrf, now);
  const body = `
    ${done ? `<p class="notice" role="status">${done}</p>` : ""}
    ${error && !errorTarget ? `<p class="notice error" role="alert">${escapeHtml(error)}</p>` : ""}
    ${items ? renderSearch(query, results, total, stale, expired) : ""}
    <div class="mem-layout">
      <div class="mem-stores" data-mem-stores>${cards}</div>
      ${side}
    </div>
    ${PANEL_STYLE}
    ${MEMORY_STYLE}
    ${PANEL_SCRIPT}
    ${MEMORY_SCRIPT}`;
  return renderPage({
    title: "Unicorn — memory",
    active: "/panel/memory",
    heading: "Memory",
    subtitle: "One fact per entry. Agents read the most relevant ones before they answer, keep them current, and you can see and undo every change.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

export async function renderMemorySearchJson(runtime: PanelRuntime, url: URL): Promise<Response> {
  const items = itemStore(runtime);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  if (!items || !query) {
    return Response.json({ ok: true, query, count: 0, html: "" }, { headers: { "cache-control": "no-store" } });
  }
  const results = await items.search(query, { limit: 12, includeExpired: true });
  return Response.json(
    {
      ok: true,
      query,
      count: results.length,
      html: renderSearchResultsCard(results),
      results: results.map((r) => ({
        score: r.score,
        item: {
          id: r.item.id,
          store: r.item.store,
          storeTitle: memoryTitle(r.item.store),
          content: r.item.content,
          text: r.item.content.replace(/^- /, ""),
          course: r.item.course ?? null,
          importance: r.item.importance,
        },
      })),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

function renderStore(view: MemoryView, csrf: string, now: Date, error: string | null): string {
  const writable = WRITABLE.has(view.target);
  const stale = new Set(staleEntries(view, now));
  const updated = view.updatedAt ? `<span class="mem-updated" title="${escapeHtml(view.updatedAt)}">${escapeHtml(shortAgo(view.updatedAt, now))}</span>` : "";
  const entries = view.items.length
    ? `<ul class="mem-list">${view.items.map((item) => (writable ? editableEntry(view.target, item, csrf, stale.has(item.content), now) : `<li class="mem-entry"><span class="mem-row"><span class="mem-text">${escapeHtml(item.content.replace(/^- /, ""))}</span>${entryMeta(item, now, false)}</span></li>`)).join("")}</ul>`
    : writable && EMPTY_ASK[view.target]
      ? emptyAsk("memory", EMPTY_ASK[view.target]![0], EMPTY_ASK[view.target]![1])
      : `<p class="muted mem-none">Filled after the first sync.</p>`;
  const add = writable
    ? `<form method="post" action="/panel/memory/${view.target}" class="mem-add">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
        <input type="hidden" name="op" value="add">
        <input type="text" name="content" required maxlength="1000" autocomplete="off" aria-label="New ${escapeHtml(memoryTitle(view.target).toLowerCase())} entry" placeholder="${view.target === "corrections" ? "Add a rule" : "Add an entry"}">
        <button type="submit" class="secondary sm">Add</button>
      </form>`
    : view.entries.length
      ? `<p class="muted small mem-foot">Wrong? Tell your agent. It records the fix in Notes.</p>`
      : "";
  const alert = error ? `<p class="notice error" role="alert">${escapeHtml(error)}</p>` : "";
  return `<section class="card mem-card" id="mem-${view.target}">
    <div class="card-head row"><div><h2>${escapeHtml(memoryTitle(view.title))} <span class="mem-count tabular">${view.items.length}</span></h2><p class="card-sub">${escapeHtml(MEMORY_PURPOSE[view.target] ?? view.purpose)}</p></div>${updated}</div>
    <div class="card-body">${alert}${entries}${add}</div>
  </section>`;
}

function editableEntry(target: MemoryTarget, item: MemoryItem, csrf: string, old: boolean, now: Date): string {
  const entry = item.content;
  const prefix = target === "corrections" ? entry.match(CORRECTION_PREFIX)?.[0] ?? "" : "";
  const text = entry.slice(prefix.length);
  const date = prefix ? entryDate(entry) : null;
  const age = old
    ? `<span class="mem-meta" title="Dated more than three weeks ago. Still true?">${icon("clock")}Old</span>`
    : date
      ? `<span class="mem-meta">${escapeHtml(dayMonth(date))}</span>`
      : "";
  const rows = Math.min(8, Math.max(2, Math.ceil(text.length / 70) + (text.match(/\n/g)?.length ?? 0)));
  const importance = [1, 2, 3, 4, 5].map((value) => `<option value="${value}"${value === item.importance ? " selected" : ""}>${IMPORTANCE[value]}</option>`).join("");
  return `<li class="mem-entry${item.stale ? " is-stale" : ""}" id="${escapeHtml(item.id)}"><details>
    <summary class="mem-row"><span class="mem-main"><span class="mem-text">${escapeHtml(text)}</span>${entryMeta(item, now, true)}</span>${age}<span class="mem-pen" aria-hidden="true">${icon("edit")}</span></summary>
    <form method="post" action="/panel/memory/${target}" class="mem-edit">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      <input type="hidden" name="id" value="${escapeHtml(item.id)}">
      <input type="hidden" name="old" value="${escapeHtml(entry)}">
      <textarea name="content" rows="${rows}" maxlength="1000" aria-label="Edit entry">${escapeHtml(text)}</textarea>
      <div class="mem-edit-bar">
        <button type="submit" name="op" value="remove" class="ghost sm mem-delete">Delete</button>
        <a class="ghost sm button mem-history" href="/panel/memory?entry=${encodeURIComponent(item.id)}#mem-side">History</a>
        <span class="grow"></span>
        <label class="mem-imp"><span class="muted small">Importance</span><select name="importance" aria-label="Importance">${importance}</select></label>
        ${item.stale ? `<button type="submit" name="op" value="confirm" class="ghost sm">Still true</button>` : ""}
        <button type="button" class="ghost sm" data-mem-cancel>Cancel</button>
        <button type="submit" name="op" value="edit" class="sm">Save</button>
      </div>
    </form>
  </details></li>`;
}

const IMPORTANCE: Record<number, string> = { 1: "1 · trivia", 2: "2 · low", 3: "3 · normal", 4: "4 · high", 5: "5 · never forget" };

/** The chips under an entry: what retrieval knows about it, and why it may be wrong. */
function entryMeta(item: MemoryItem, now: Date, editable: boolean): string {
  const chips: string[] = [];
  chips.push(`<span class="mem-id mono" title="Entry id, as agents see it">${escapeHtml(item.id)}</span>`);
  if (item.course) chips.push(`<a class="badge course" href="/panel/units/${encodeURIComponent(item.course)}">${escapeHtml(item.course)}</a>`);
  if (item.importance !== 3) chips.push(`<span class="mem-chip" title="Importance ${item.importance} of 5">${"●".repeat(item.importance)}<span class="faint">${"●".repeat(5 - item.importance)}</span></span>`);
  if (item.expiresAt) {
    const past = Date.parse(`${item.expiresAt.slice(0, 10)}T23:59:59Z`) < now.getTime();
    chips.push(`<span class="mem-chip${past ? " warn" : ""}">${icon("clock")}${past ? "Ended" : "Until"} ${escapeHtml(dayMonth(item.expiresAt.slice(0, 10)))}</span>`);
  }
  if (item.tags && item.tags.length > 0) {
    for (const tag of item.tags.slice(0, 4)) chips.push(`<span class="mem-chip">#${escapeHtml(tag)}</span>`);
  }
  if (item.useCount > 0) chips.push(`<span class="mem-chip" title="Times an agent's search surfaced it">Used ${item.useCount}×</span>`);
  if (editable && item.author !== "agent") chips.push(`<span class="mem-chip">${item.author === "user" ? "You" : "Unicorn"}</span>`);
  else if (item.actor) chips.push(`<span class="mem-chip">${escapeHtml(item.actor)}</span>`);
  const stale = item.stale
    ? `<span class="mem-stale" role="note">${icon("alert")}Its source changed ${escapeHtml(shortAgo(item.stale.at, now))}: ${escapeHtml(item.stale.title)} (${escapeHtml(item.stale.type.replace(".", " "))}). Still true?</span>`
    : "";
  return `<span class="mem-chips">${chips.join("")}</span>${stale}`;
}

function renderSearchResultsCard(results: ScoredMemory[]): string {
  const rows = results.length
    ? results
        .map(
          (result) => `<li class="mem-result">
            <a class="plain mem-result-text" href="#${escapeHtml(result.item.id)}">${escapeHtml(result.item.content.replace(/^- /, ""))}</a>
            <span class="mem-chips"><span class="mem-id mono">${escapeHtml(result.item.id)}</span><span class="mem-chip">${escapeHtml(memoryTitle(result.item.store))}</span>${result.item.course ? `<span class="badge course">${escapeHtml(result.item.course)}</span>` : ""}</span>
            <span class="mem-score tabular" title="relevance + recency + importance">${bar("Relevance", result.relevance)}${bar("Recency", result.recency)}${bar("Importance", result.importance)}<strong>${result.score.toFixed(2)}</strong></span>
          </li>`,
        )
        .join("")
    : `<li class="muted mem-none">Nothing matches.</li>`;
  return `<section class="card mem-results" aria-label="Search results"><div class="card-head"><h2>Results</h2><p class="card-sub">Ranked like agents rank them: 0.72 relevance + 0.14 recency + 0.14 importance. Searching here does not count as use.</p></div><div class="card-body"><ol class="mem-result-list">${rows}</ol></div></section>`;
}

function renderSearch(query: string, results: ScoredMemory[] | null, total: number, stale: number, expired = 0): string {
  const summary = `<span class="muted small tabular" data-mem-summary>${total} entr${total === 1 ? "y" : "ies"}${stale ? ` · <span class="mem-stale-count">${stale} may be stale</span>` : ""}${expired ? ` · ${expired} expired` : ""}</span>`;
  const form = `<form method="get" action="/panel/memory" class="mem-search" role="search" data-mem-search>
    ${icon("search")}<input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search memory the way agents do" aria-label="Search memory" autocomplete="off">
    <button type="button" class="ghost sm" data-mem-clear${query ? "" : " hidden"}>Clear</button>
    ${summary}
  </form>`;
  return `${form}<div data-mem-results-slot>${results !== null ? renderSearchResultsCard(results) : ""}</div>`;
}

function bar(label: string, value: number): string {
  return `<span class="mem-bar" title="${label} ${value.toFixed(2)}"><span class="sr-only">${label} ${value.toFixed(2)}</span><i style="width:${Math.round(value * 100)}%"></i></span>`;
}

function renderHistory(id: string, history: MemoryHistoryEntry[], views: MemoryView[], now: Date): string {
  const live = views.flatMap((view) => view.items).find((item) => item.id === id);
  const verbs: Record<MemoryHistoryEntry["op"], string> = { add: "added it", edit: "edited it", delete: "deleted it", restore: "restored it", supersede: "superseded it" };
  const rows = [...history]
    .reverse()
    .map((entry) => {
      const who = entry.author === "user" ? "You" : entry.author === "unicorn" ? "Unicorn" : entry.actor ?? "An agent";
      const before = typeof entry.before?.content === "string" ? entry.before.content : null;
      const after = typeof entry.after?.content === "string" ? entry.after.content : null;
      const diff = [
        before !== null && before !== after ? `<li class="del"><span class="sign" aria-label="before">−</span><span>${escapeHtml(before)}</span></li>` : "",
        after !== null && after !== before ? `<li class="add"><span class="sign" aria-label="after">+</span><span>${escapeHtml(after)}</span></li>` : "",
        after !== null && after === before ? `<li><span class="sign"></span><span class="muted">${escapeHtml(metaChange(entry))}</span></li>` : "",
      ].join("");
      return `<li class="mem-change"><div class="mem-change-head">${clientTile(entry.author === "user" ? "unicorn" : entry.actor, "sm")}<p><strong>${escapeHtml(who)}</strong> <span class="muted">${verbs[entry.op]}</span></p><span class="muted small tabular" title="${escapeHtml(entry.at)}">${escapeHtml(shortAgo(entry.at, now))}</span></div><ul class="mem-diff">${diff}</ul>${entry.reason ? `<p class="muted small mem-reason">${escapeHtml(entry.reason)}</p>` : ""}</li>`;
    })
    .join("");
  return `<aside class="card mem-changes" id="mem-side" aria-label="History of one entry">
    <div class="card-head row"><div><h2>History <span class="mem-id mono">${escapeHtml(id)}</span></h2><p class="card-sub">${live ? escapeHtml(live.content.slice(0, 120)) : "Deleted. Undo its deletion in Changes to bring it back."}</p></div><a class="ghost sm button" href="/panel/memory">All changes</a></div>
    <div class="card-body">${rows ? `<ol class="mem-feed">${rows}</ol>` : `<p class="muted mem-none">No history for this entry.</p>`}</div>
  </aside>`;
}

function metaChange(entry: MemoryHistoryEntry): string {
  const before = entry.before ?? {};
  const after = entry.after ?? {};
  const parts: string[] = [];
  if (before.importance !== after.importance) parts.push(`importance ${before.importance ?? "–"} → ${after.importance ?? "–"}`);
  if (before.course !== after.course) parts.push(`unit ${before.course ?? "none"} → ${after.course ?? "none"}`);
  if (before.expiresAt !== after.expiresAt) parts.push(`until ${after.expiresAt ?? "no date"}`);
  if (before.evidence !== after.evidence) parts.push(`source ${after.evidence ?? "none"}`);
  return parts.length ? parts.join(", ") : "Confirmed it still holds";
}

function renderChanges(changes: ActivityEntry[], csrf: string, now: Date): string {
  const relevant = changes.filter((change) => MEMORY_TARGETS[change.name as MemoryTarget] && (lines(change.detail.added).length || lines(change.detail.removed).length || metaLines(change.detail.meta).length));
  const undone = new Set(relevant.map((change) => change.detail.undo).filter((id): id is number => typeof id === "number"));
  const items = relevant.slice(0, 30).map((change) => renderChange(change, csrf, now, undone.has(change.id))).join("");
  const body = items ? `<ol class="mem-feed">${items}</ol>` : `<p class="muted mem-none">When an agent adds, edits or removes an entry, it shows up here.</p>`;
  return `<aside class="card mem-changes" data-mem-side aria-label="Recent memory changes">
    <div class="card-head"><h2>Changes</h2><p class="card-sub">Who changed what. Undo puts it back, and agents won't redo it.</p></div>
    <div class="card-body">${body}</div>
  </aside>`;
}

function renderChange(change: ActivityEntry, csrf: string, now: Date, undone: boolean): string {
  const added = lines(change.detail.added);
  const removed = lines(change.detail.removed);
  const actor = change.actor ?? change.via;
  const mark = clientMark(actor);
  const name = mark.id === "unicorn" ? "You" : mark.id === "scheduler" ? "Unicorn" : mark.id === "other" || mark.id === "token" || !actor ? mark.name : actor;
  const store = memoryTitle(change.name);
  const verb = typeof change.detail.undo === "number" ? `undid a change to ${store}` : added.length && removed.length ? `edited ${store}` : added.length ? `added to ${store}` : removed.length ? `removed from ${store}` : `changed a setting in ${store}`;
  const strip = (entry: string) => entry.replace(CORRECTION_PREFIX, "");
  const diff = [
    ...metaLines(change.detail.meta).map((line) => `<li><span class="sign"></span><span>${escapeHtml(strip(line.entry))} <span class="muted">(${escapeHtml(line.what)})</span></span></li>`),
    ...removed.map((entry) => `<li class="del"><span class="sign" aria-label="removed">−</span><span>${escapeHtml(strip(entry))}</span></li>`),
    ...added.map((entry) => `<li class="add"><span class="sign" aria-label="added">+</span><span>${escapeHtml(strip(entry))}</span></li>`),
  ].join("");
  const undo =
    WRITABLE.has(change.name) && !undone
      ? `<form method="post" action="/panel/memory/undo" class="mem-undo"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="id" value="${change.id}"><button type="submit" class="ghost sm">Undo</button></form>`
      : undone
        ? `<span class="muted small mem-undone">Undone</span>`
        : "";
  return `<li class="mem-change">
    <div class="mem-change-head">${clientTile(actor, "sm")}<p><strong>${escapeHtml(name)}</strong> <span class="muted">${escapeHtml(verb)}</span></p><span class="muted small tabular" title="${escapeHtml(change.at)}">${escapeHtml(shortAgo(change.at, now))}</span></div>
    <ul class="mem-diff">${diff}</ul>
    ${typeof change.detail.reason === "string" ? `<p class="muted small mem-reason">${escapeHtml(change.detail.reason)}</p>` : ""}
    ${undo}
  </li>`;
}

/** POST /panel/memory/:target — add, edit or remove one entry. */
export async function saveMemoryEntry(runtime: PanelRuntime, target: MemoryTarget, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const op = String(form.get("op") ?? "");
  const old = String(form.get("old") ?? "");
  const id = String(form.get("id") ?? "");
  const byId = /^m_[0-9a-f]{8}$/.test(id) ? { id } : { old_text: old };
  const importanceField = Number(form.get("importance"));
  const importance = Number.isInteger(importanceField) && importanceField >= 1 && importanceField <= 5 ? importanceField : undefined;
  let content = String(form.get("content") ?? "").replace(/\r\n/g, "\n").trim();
  let operations: MemoryOperation[];
  let done: string;
  // The editor sends unit and end date only when the student changed them; "" clears either.
  const meta: Pick<MemoryOperation, "course" | "expires"> = {};
  if (op === "edit" && form.has("course")) {
    const course = String(form.get("course") ?? "").trim().toUpperCase();
    if (course && !/^[A-Z]{2,5}\d{3,5}[A-Z]?$/.test(course)) return refuse(url, target, "A unit is a code like FIT2004. Leave it empty for no unit.", wantsJson);
    meta.course = course || null;
  }
  if (op === "edit" && form.has("expires")) {
    const expires = String(form.get("expires") ?? "").trim();
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) return refuse(url, target, "Pick the last day this holds, or clear the date.", wantsJson);
    meta.expires = expires || null;
  }
  if (op === "add") {
    // Adding under a unit in the panel files the entry under that unit.
    const course = String(form.get("course") ?? "").trim().toUpperCase();
    operations = [{ action: "add", content, ...(/^[A-Z]{2,5}\d{3,5}[A-Z]?$/.test(course) ? { course } : {}) }];
    done = "added";
  } else if (op === "remove" || (op === "edit" && !content)) {
    operations = [{ action: "remove", ...byId }];
    done = "removed";
  } else if (op === "confirm" && "id" in byId) {
    operations = [{ action: "confirm", id }];
    done = "confirmed";
  } else if (op === "edit") {
    // The textarea shows a correction without its date; keep the date it was stated on.
    const prefix = target === "corrections" ? old.match(CORRECTION_PREFIX)?.[0] : undefined;
    if (prefix && !CORRECTION_PREFIX.test(content)) content = `${prefix}${content}`;
    if ("id" in byId) {
      operations = [{ action: "patch", id, ...(content !== old ? { content } : {}), ...(importance !== undefined ? { importance } : {}), ...meta }];
    } else {
      if (content === old) {
        return wantsJson ? Response.json({ ok: true, saved: "edited", message: "No changes.", target }, { headers: { "cache-control": "no-store" } }) : back(url, "", target);
      }
      operations = [{ action: "patch", old_text: old, content }];
    }
    done = "edited";
  } else {
    return wantsJson ? Response.json({ ok: false, error: "Unknown memory action." }, { status: 400 }) : new Response("Unknown memory action.", { status: 400 });
  }
  return applyFromPanel(runtime, target, operations, done, url, {}, wantsJson);
}

/**
 * The inverse of one logged change, by entry id. A deleted entry is restored as itself, with its
 * importance, end date, source and tags, and under its own id, so its history continues and a
 * habit keyed to it switches back on. An edit goes back to every field it had before, not only
 * the text. Returns null for rows logged before ids were recorded; those replay as text.
 */
async function undoOperationsById(runtime: PanelRuntime, target: MemoryTarget, change: ActivityEntry): Promise<MemoryOperation[] | null> {
  const store = itemStore(runtime);
  const touched = lines(change.detail.ids);
  const removedIds = lines(change.detail.removedIds);
  const hasMeta = metaLines(change.detail.meta).length > 0;
  // Rows from before removedIds were logged: a delete cannot be told from an edit by id alone.
  if (!store || (touched.length === 0 && removedIds.length === 0)) return null;
  if (removedIds.length === 0 && lines(change.detail.removed).length > lines(change.detail.added).length && !hasMeta) return null;
  const cutoff = new Date(Date.parse(change.at) + 5_000).toISOString();
  const operations: MemoryOperation[] = [];
  for (const id of touched) {
    const [history, current] = await Promise.all([store.history(id), store.item(id)]);
    if (!current || current.store !== target) continue;
    // The history row this change wrote: the last one at or before the time it was logged.
    const entry = [...history].reverse().find((row) => row.at <= cutoff && row.op !== "delete" && row.op !== "supersede");
    if (!entry) continue;
    if (entry.op === "add" || entry.op === "restore") {
      if (!current.deletedAt) operations.push({ action: "remove", id });
      continue;
    }
    const before = entry.before;
    if (!before || typeof before.content !== "string") continue;
    if (current.deletedAt) {
      operations.push({ action: "restore", id });
      continue;
    }
    const evidences = Array.isArray(before.evidences) ? before.evidences : before.evidence ? [before.evidence] : [];
    operations.push({
      action: "patch",
      id,
      content: before.content,
      course: before.course ?? null,
      ...(typeof before.importance === "number" ? { importance: before.importance } : {}),
      expires: before.expiresAt ? before.expiresAt.slice(0, 10) : null,
      evidences,
      tags: Array.isArray(before.tags) ? before.tags : [],
    });
  }
  for (const id of removedIds) operations.push({ action: "restore", id });
  return operations;
}

function refuse(url: URL, target: MemoryTarget, message: string, wantsJson: boolean): Response {
  return wantsJson
    ? Response.json({ ok: false, error: message, target }, { status: 400, headers: { "cache-control": "no-store" } })
    : back(url, `error=${encodeURIComponent(message)}&target=${target}`, target);
}

/** POST /panel/memory/undo — replays the inverse of one logged change. */
export async function undoMemoryChange(runtime: PanelRuntime, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const id = Number(form.get("id"));
  const [change] = Number.isInteger(id) ? await runtime.activity.list({ kind: "memory", before: id + 1, limit: 1 }) : [];
  if (!change || change.id !== id || !WRITABLE.has(change.name)) {
    const msg = "That change is no longer in the log.";
    return wantsJson
      ? Response.json({ ok: false, error: msg }, { status: 404, headers: { "cache-control": "no-store" } })
      : back(url, `error=${encodeURIComponent(msg)}`);
  }
  const target = change.name as MemoryTarget;
  const operations =
    (await undoOperationsById(runtime, target, change)) ?? undoOperations({ added: lines(change.detail.added), removed: lines(change.detail.removed) });
  if (operations.length === 0) {
    const msg = "There is nothing left to undo: those entries have changed since.";
    return wantsJson ? Response.json({ ok: false, error: msg }, { status: 409, headers: { "cache-control": "no-store" } }) : back(url, `error=${encodeURIComponent(msg)}`);
  }
  // Undoing an agent's change is the user saying it was wrong: agents see it until the row ages out.
  const rejected = change.via !== "panel";
  return applyFromPanel(runtime, target, operations, "undone", url, rejected ? { undo: id, rejected } : { undo: id }, wantsJson);
}

async function applyFromPanel(
  runtime: PanelRuntime,
  target: MemoryTarget,
  operations: MemoryOperation[],
  done: string,
  url: URL,
  extra: Record<string, unknown> = {},
  wantsJson = false,
): Promise<Response> {
  const now = runtime.now ? runtime.now() : new Date();
  try {
    const writer = { author: "user" as const, via: "panel", reason: typeof extra.undo === "number" ? "Undo from the panel" : null };
    // The student's own words in their own panel: dated by their day, and not screened as an attack.
    const options = { now, writer, today: localDay(now, runtime.timezone), trusted: true };
    await trackMemoryWrite(runtime.memory, runtime.activity, target, { actor: null, via: "panel" }, () => writeMemory(runtime.memory, target, operations, options), extra);
    if (wantsJson) {
      const [views, changes, csrf] = await Promise.all([
        readAllMemory(runtime.memory),
        runtime.activity.list({ kind: "memory", names: MEMORY_ACTIVITY_NAMES, limit: 60 }),
        computeCsrfToken(runtime.adminToken),
      ]);
      const ordered = [...views].sort((a, b) => Number(!WRITABLE.has(a.target)) - Number(!WRITABLE.has(b.target)));
      const storesHtml = ordered.map((view) => renderStore(view, csrf, now, null)).join("");
      const sideHtml = renderChanges(changes, csrf, now);
      const total = views.reduce((sum, view) => sum + view.items.length, 0);
      const stale = views.reduce((sum, view) => sum + view.items.filter((item) => item.stale).length, 0);
      const upcoming = await runtime.repo.upcoming({ days: 7, includeOverdue: false, now }).catch(() => []);
      const focus = [...new Set(upcoming.map((item) => item.course).filter((code): code is string => Boolean(code)))];
      const memory = buildStructuredMemory(views, changes, now, focus, runtime.timezone);
      return Response.json(
        { ok: true, saved: done, message: DONE[done] ?? "Saved.", target, storesHtml, sideHtml, total, stale, memory },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return back(url, `saved=${done}`, target);
  } catch (error) {
    const message =
      error instanceof MemoryOperationError
        ? error.code === "not_found" || error.code === "ambiguous"
          ? "That entry changed since the page loaded, probably by an agent. Nothing was saved. Reload and try again."
          : error.code === "duplicate"
            ? "That's already in memory."
            : error.code === "over_limit"
              ? target === "notes"
                ? "Notes is full (200 entries). Delete or merge a few, then add this."
                : `${memoryTitle(MEMORY_TARGETS[target].title)} is full. Delete or shorten an entry there, then try again.`
              : error.code === "blocked_content"
                ? "That text has hidden characters in it. Type it again without pasting."
                : error.code === "invalid"
                  ? "That could not be saved as written. Check the unit code and the date."
                  : "Memory could not be saved."
        : error instanceof MemoryConflictError
          ? "An agent saved at the same moment. Nothing was saved. Try again."
          : "Memory could not be saved.";
    if (wantsJson) {
      return Response.json({ ok: false, error: message, target }, { status: 409, headers: { "cache-control": "no-store" } });
    }
    return back(url, `error=${encodeURIComponent(message)}&target=${target}`, target);
  }
}

function back(url: URL, query: string, target?: MemoryTarget): Response {
  const anchor = target ? `#mem-${target}` : "";
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/memory?${query}${anchor}`, url).toString() } });
}

/** Metadata-only edits on an activity row: what changed besides the text. */
function lines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function dayMonth(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
}

const MEMORY_SCRIPT = "";

const MEMORY_STYLE = "";
