// /panel/memory: what every agent session reads first (ADR-0047), shown as entries the user can
// edit one at a time, beside a feed of who changed what with an Undo on each change.

import type { ActivityEntry } from "./activity";
import {
  entryDate,
  MEMORY_TARGETS,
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
import { isExpired, type MemoryHistoryEntry, type MemoryItem, type MemoryItemStore, MemoryConflictError, type ScoredMemory } from "./memory";
import type { PanelRuntime } from "./panel";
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

export async function renderMemoryPage(runtime: PanelRuntime, url: URL): Promise<string> {
  const now = runtime.now ? runtime.now() : new Date();
  const items = itemStore(runtime);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const entryId = url.searchParams.get("entry");
  const [views, changes, csrf, results, history] = await Promise.all([
    readAllMemory(runtime.memory),
    runtime.activity.list({ kind: "memory", limit: 60 }),
    computeCsrfToken(runtime.adminToken),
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
      <div class="mem-stores">${cards}</div>
      ${side}
    </div>
    ${PANEL_STYLE}
    ${MEMORY_STYLE}
    ${PANEL_SCRIPT}
    ${MEMORY_SCRIPT}`;
  return renderPage({
    title: "unicorn — memory",
    active: "/panel/memory",
    heading: "Memory",
    subtitle: "One fact per entry. Agents read the most relevant ones before they answer, keep them current, and you can see and undo every change.",
    body,
    wide: true,
  });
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
  if (editable && item.author !== "agent") chips.push(`<span class="mem-chip">${item.author === "user" ? "You" : "unicorn"}</span>`);
  else if (item.actor) chips.push(`<span class="mem-chip">${escapeHtml(item.actor)}</span>`);
  const stale = item.stale
    ? `<span class="mem-stale" role="note">${icon("alert")}Its source changed ${escapeHtml(shortAgo(item.stale.at, now))}: ${escapeHtml(item.stale.title)} (${escapeHtml(item.stale.type.replace(".", " "))}). Still true?</span>`
    : "";
  return `<span class="mem-chips">${chips.join("")}</span>${stale}`;
}

function renderSearch(query: string, results: ScoredMemory[] | null, total: number, stale: number, expired: number): string {
  const summary = `<span class="muted small tabular">${total} entr${total === 1 ? "y" : "ies"}${stale ? ` · <span class="mem-stale-count">${stale} may be stale</span>` : ""}${expired ? ` · ${expired} expired` : ""}</span>`;
  const form = `<form method="get" action="/panel/memory" class="mem-search" role="search">
    ${icon("search")}<input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search memory the way agents do" aria-label="Search memory" autocomplete="off">
    ${query ? `<a class="ghost sm button" href="/panel/memory">Clear</a>` : ""}
    ${summary}
  </form>`;
  if (results === null) return form;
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
  return `${form}<section class="card mem-results" aria-label="Search results"><div class="card-head"><h2>Results</h2><p class="card-sub">Ranked like agents rank them: 0.72 relevance + 0.14 recency + 0.14 importance. Searching here does not count as use.</p></div><div class="card-body"><ol class="mem-result-list">${rows}</ol></div></section>`;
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
      const who = entry.author === "user" ? "You" : entry.author === "unicorn" ? "unicorn" : entry.actor ?? "An agent";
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
  const relevant = changes.filter((change) => MEMORY_TARGETS[change.name as MemoryTarget] && (lines(change.detail.added).length || lines(change.detail.removed).length));
  const undone = new Set(relevant.map((change) => change.detail.undo).filter((id): id is number => typeof id === "number"));
  const items = relevant.slice(0, 30).map((change) => renderChange(change, csrf, now, undone.has(change.id))).join("");
  const body = items ? `<ol class="mem-feed">${items}</ol>` : `<p class="muted mem-none">When an agent adds, edits or removes an entry, it shows up here.</p>`;
  return `<aside class="card mem-changes" aria-label="Recent memory changes">
    <div class="card-head"><h2>Changes</h2><p class="card-sub">Who changed what. Undo puts it back, and agents won't redo it.</p></div>
    <div class="card-body">${body}</div>
  </aside>`;
}

function renderChange(change: ActivityEntry, csrf: string, now: Date, undone: boolean): string {
  const added = lines(change.detail.added);
  const removed = lines(change.detail.removed);
  const actor = change.actor ?? change.via;
  const mark = clientMark(actor);
  const name = mark.id === "unicorn" ? "You" : mark.id === "scheduler" ? "unicorn" : mark.id === "other" || mark.id === "token" || !actor ? mark.name : actor;
  const store = memoryTitle(change.name);
  const verb = typeof change.detail.undo === "number" ? `undid a change to ${store}` : added.length && removed.length ? `edited ${store}` : added.length ? `added to ${store}` : `removed from ${store}`;
  const strip = (entry: string) => entry.replace(CORRECTION_PREFIX, "");
  const diff = [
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
export async function saveMemoryEntry(runtime: PanelRuntime, target: MemoryTarget, form: FormData, url: URL): Promise<Response> {
  const op = String(form.get("op") ?? "");
  const old = String(form.get("old") ?? "");
  const id = String(form.get("id") ?? "");
  const byId = /^m_[0-9a-f]{8}$/.test(id) ? { id } : { old_text: old };
  const importanceField = Number(form.get("importance"));
  const importance = Number.isInteger(importanceField) && importanceField >= 1 && importanceField <= 5 ? importanceField : undefined;
  let content = String(form.get("content") ?? "").replace(/\r\n/g, "\n").trim();
  let operations: MemoryOperation[];
  let done: string;
  if (op === "add") {
    operations = [{ action: "add", content }];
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
      operations = [{ action: "patch", id, ...(content !== old ? { content } : {}), ...(importance !== undefined ? { importance } : {}) }];
    } else {
      if (content === old) return back(url, "", target);
      operations = [{ action: "patch", old_text: old, content }];
    }
    done = "edited";
  } else {
    return new Response("Unknown memory action.", { status: 400 });
  }
  return applyFromPanel(runtime, target, operations, done, url);
}

/** POST /panel/memory/undo — replays the inverse of one logged change. */
export async function undoMemoryChange(runtime: PanelRuntime, form: FormData, url: URL): Promise<Response> {
  const id = Number(form.get("id"));
  const [change] = Number.isInteger(id) ? await runtime.activity.list({ kind: "memory", before: id + 1, limit: 1 }) : [];
  if (!change || change.id !== id || !WRITABLE.has(change.name)) {
    return back(url, `error=${encodeURIComponent("That change is no longer in the log.")}`);
  }
  const target = change.name as MemoryTarget;
  const operations = undoOperations({ added: lines(change.detail.added), removed: lines(change.detail.removed) });
  // Undoing an agent's change is the user saying it was wrong: agents see it until the row ages out.
  const rejected = change.via !== "panel";
  return applyFromPanel(runtime, target, operations, "undone", url, rejected ? { undo: id, rejected } : { undo: id });
}

async function applyFromPanel(runtime: PanelRuntime, target: MemoryTarget, operations: MemoryOperation[], done: string, url: URL, extra: Record<string, unknown> = {}): Promise<Response> {
  const now = runtime.now ? runtime.now() : new Date();
  try {
    const writer = { author: "user" as const, via: "panel", reason: typeof extra.undo === "number" ? "Undo from the panel" : null };
    await trackMemoryWrite(runtime.memory, runtime.activity, target, { actor: null, via: "panel" }, () => writeMemory(runtime.memory, target, operations, { now, writer }), extra);
    return back(url, `saved=${done}`, target);
  } catch (error) {
    const message =
      error instanceof MemoryOperationError
        ? error.code === "not_found" || error.code === "ambiguous"
          ? "That entry changed since the page loaded, probably by an agent. Nothing was saved. Reload and try again."
          : error.code === "duplicate"
            ? "That's already in memory."
            : error.message
        : error instanceof MemoryConflictError
          ? "An agent saved at the same moment. Nothing was saved. Try again."
          : "Memory could not be saved.";
    return back(url, `error=${encodeURIComponent(message)}&target=${target}`, target);
  }
}

function back(url: URL, query: string, target?: MemoryTarget): Response {
  const anchor = target ? `#mem-${target}` : "";
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/memory?${query}${anchor}`, url).toString() } });
}

function lines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function dayMonth(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
}

const MEMORY_SCRIPT = `
<script>
(function () {
  document.querySelectorAll(".mem-entry details").forEach(function (entry) {
    entry.addEventListener("toggle", function () {
      if (!entry.open) return;
      document.querySelectorAll(".mem-entry details[open]").forEach(function (other) { if (other !== entry) other.removeAttribute("open"); });
      var box = entry.querySelector("textarea");
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    });
  });
  document.querySelectorAll("[data-mem-cancel]").forEach(function (button) {
    button.addEventListener("click", function () {
      var entry = button.closest("details");
      var box = entry.querySelector("textarea");
      box.value = box.defaultValue;
      entry.removeAttribute("open");
    });
  });
  if (!window.__unicornMemKeyBound) {
    window.__unicornMemKeyBound = true;
    document.addEventListener("keydown", function (event) {
      var box = event.target;
      if (!box.matches || !box.matches(".mem-edit textarea")) return;
      if (event.key === "Escape") { box.value = box.defaultValue; box.closest("details").removeAttribute("open"); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); box.form.querySelector('[value="edit"]').click(); }
    });
  }
})();
</script>`;

const MEMORY_STYLE = `<style>
.mem-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,360px);gap:24px;align-items:start}
.mem-stores{display:grid;gap:24px;min-width:0}
.mem-changes{position:sticky;top:24px;max-height:calc(100vh - 48px);display:flex;flex-direction:column}
.mem-changes .card-body{overflow:auto;min-height:0}
@media (max-width:1100px){.mem-layout{grid-template-columns:1fr}.mem-changes{position:static;max-height:none}}
.mem-updated{color:var(--muted);font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.mem-card .card-body>.notice.error{margin:0 0 12px}
.mem-list{list-style:none;margin:0 -12px;padding:0}
.mem-entry+.mem-entry{border-top:1px solid var(--separator)}
.mem-entry summary.mem-row{max-width:none;color:var(--fg);font-size:14px;gap:12px;align-items:flex-start}
.mem-entry summary.mem-row::before{content:none}
.mem-row{display:flex;align-items:flex-start;gap:12px;padding:10px 12px;border-radius:12px}
summary.mem-row{cursor:pointer;transition:background-color .15s ease}
summary.mem-row:hover{background:var(--surface-2)}
.mem-text{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:21px}
.mem-meta{display:inline-flex;align-items:center;gap:4px;color:var(--muted);font-size:12.5px;line-height:21px;white-space:nowrap;font-variant-numeric:tabular-nums}
.mem-meta .i{width:13px;height:13px}
.mem-pen{display:inline-grid;place-items:center;width:21px;height:21px;color:var(--faint);opacity:0;transition:opacity .15s ease}
.mem-pen .i{width:15px;height:15px}
summary.mem-row:hover .mem-pen,summary.mem-row:focus-visible .mem-pen{opacity:1}
@media (hover:none){.mem-pen{opacity:1}}
.mem-entry details[open]>summary{display:none}
.mem-edit{padding:4px 0 10px}
.mem-edit textarea{width:100%;min-height:0;resize:vertical;font:inherit;line-height:21px}
.mem-edit-bar{display:flex;align-items:center;gap:8px;margin-top:8px}
.mem-edit-bar .grow{flex:1}
.mem-delete{color:var(--danger-text)}
.mem-delete:hover{background:var(--danger-soft)}
.mem-add{display:flex;gap:8px;margin-top:12px}
.mem-list+.mem-add{padding-top:12px;border-top:1px solid var(--separator)}
.mem-add input{flex:1;min-width:0;height:32px}
.mem-none{margin:0}
.mem-foot{margin:12px 0 0}
.mem-feed{list-style:none;margin:0;padding:0}
.mem-change{display:grid;gap:8px;padding:14px 0;content-visibility:auto;contain-intrinsic-size:auto 72px}
.mem-change:first-child{padding-top:0}
.mem-change+.mem-change{border-top:1px solid var(--separator)}
.mem-change-head{display:flex;align-items:center;gap:10px}
.mem-change-head p{flex:1;min-width:0;margin:0;font-size:13.5px;line-height:20px}
.mem-diff{list-style:none;margin:0;padding:0 0 0 34px;display:grid;gap:4px;font-size:13.5px;line-height:20px}
.mem-diff li{display:flex;gap:8px;min-width:0}
.mem-diff li>span:last-child{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.mem-diff .sign{flex:none;width:10px;color:var(--faint);font-variant-numeric:tabular-nums}
.mem-diff .del>span:last-child{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--faint)}
.mem-undo,.mem-undone,.mem-reason{margin:0 0 0 34px}
.mem-undo button{margin-left:-10px;height:28px;padding:0 10px;background:none;color:var(--muted);font-size:13px}
.mem-undo button:hover{background:var(--default);color:var(--fg)}
.mem-count{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;margin-left:6px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-size:12px;font-weight:500;vertical-align:2px}
.mem-main{flex:1;min-width:0;display:grid;gap:6px}
.mem-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.mem-id{font-size:11.5px;color:var(--faint);letter-spacing:.01em}
.mem-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-size:11.5px;line-height:20px;white-space:nowrap}
.mem-chip .i{width:12px;height:12px}
.mem-chip .faint{color:var(--separator)}
.mem-chip.warn{color:var(--danger-text);background:var(--danger-soft)}
.mem-chips .badge.course{height:20px;font-size:11.5px}
.mem-stale{display:flex;align-items:flex-start;gap:6px;color:var(--warning-text,#a15c00);font-size:12.5px;line-height:18px}
.mem-stale .i{flex:none;width:14px;height:14px;margin-top:2px}
.mem-entry.is-stale summary.mem-row{box-shadow:inset 3px 0 0 var(--warning,#f5a524)}
.mem-stale-count{color:var(--warning-text,#a15c00)}
.mem-imp{display:inline-flex;align-items:center;gap:6px}
.mem-imp select{height:28px;font-size:13px}
.mem-history{text-decoration:none}
.mem-search{display:flex;align-items:center;gap:10px;margin:0 0 20px;padding:0 12px;height:40px;border-radius:12px;background:var(--surface);box-shadow:var(--shadow)}
.mem-search .i{flex:none;width:16px;height:16px;color:var(--muted)}
.mem-search input{flex:1;min-width:0;height:38px;border:0;background:none;box-shadow:none;padding:0;font-size:14px}
.mem-search input:focus{outline:none}
.mem-results{margin:0 0 24px}
.mem-result-list{list-style:none;margin:0;padding:0}
.mem-result{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;padding:10px 0;align-items:center}
.mem-result+.mem-result{border-top:1px solid var(--separator)}
.mem-result-text{color:var(--fg);font-size:14px;line-height:20px}
.mem-result .mem-chips{grid-column:1}
.mem-score{grid-column:2;grid-row:1 / span 2;display:flex;align-items:center;gap:6px;font-size:13px}
.mem-bar{display:inline-block;width:36px;height:6px;border-radius:3px;background:var(--surface-2);overflow:hidden}
.mem-bar i{display:block;height:100%;background:var(--accent,var(--fg));border-radius:3px}
.mem-score strong{min-width:34px;text-align:right}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
</style>`;
