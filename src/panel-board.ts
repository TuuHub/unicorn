// The overview board: which widgets the overview shows, in what order, at what width.
//
// The layout is one JSON row in `settings` (key "overview_board"). The server renders it; the
// edit mode below only reorders, resizes and hides the widgets already on the page and posts the
// result back as a plain form (the panel's CSP allows no fetch). Every widget is always rendered,
// hidden ones with the `hidden` attribute, so "Add" needs no round trip.

import { bumpDataEpoch } from "./db-cache";
import { icon } from "./marks";
import { escapeHtml } from "./ui";

export type WidgetSize = "xs" | "s" | "m" | "l";
export interface BoardSlot {
  id: WidgetId;
  size: WidgetSize;
}

export const WIDGETS = {
  due: "Due soon",
  changes: "What changed",
  units: "Units",
  briefs: "From your agents",
  plan: "This week's plan",
  grades: "Grades",
  agents: "Agent activity",
  profile: "Your profile",
  calls: "Recent calls",
  clock: "Clock",
  week: "Semester week",
  calendar: "Calendar",
  notes: "Notes",
  classes: "Classes",
  focus: "Focus",
} as const;
export type WidgetId = keyof typeof WIDGETS;

// What is due and what changed first, then a glance row (the time, the week, a focus timer),
// the plan, the day's classes beside the month, and the units beside a note to self.
export const DEFAULT_BOARD: BoardSlot[] = [
  { id: "due", size: "m" },
  { id: "changes", size: "s" },
  { id: "clock", size: "xs" },
  { id: "week", size: "xs" },
  { id: "focus", size: "xs" },
  { id: "plan", size: "l" },
  { id: "classes", size: "m" },
  { id: "calendar", size: "s" },
  { id: "units", size: "m" },
  { id: "notes", size: "s" },
];

const SIZES: WidgetSize[] = ["xs", "s", "m", "l"];
const SIZE_LABELS: Record<WidgetSize, string> = { xs: "Compact", s: "Small", m: "Medium", l: "Full width" };

/** Keeps known widgets with a valid size, once each, in order. Anything else falls back to the default. */
export function parseBoard(value: unknown): BoardSlot[] {
  if (!Array.isArray(value)) return DEFAULT_BOARD;
  const seen = new Set<string>();
  const slots: BoardSlot[] = [];
  for (const entry of value) {
    const id = (entry as { id?: unknown })?.id;
    const size = (entry as { size?: unknown })?.size;
    if (typeof id !== "string" || !(id in WIDGETS) || seen.has(id)) continue;
    seen.add(id);
    slots.push({ id: id as WidgetId, size: SIZES.includes(size as WidgetSize) ? (size as WidgetSize) : "s" });
  }
  return slots;
}

export async function loadBoard(db: D1Database): Promise<BoardSlot[]> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'overview_board'").first<{ value_json: string }>();
    return row ? parseBoard(JSON.parse(row.value_json)) : DEFAULT_BOARD;
  } catch {
    return DEFAULT_BOARD;
  }
}

export async function saveBoard(db: D1Database, slots: BoardSlot[] | null): Promise<void> {
  if (slots === null) {
    await db.prepare("DELETE FROM settings WHERE key = 'overview_board'").run();
    bumpDataEpoch(db);
    return;
  }
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('overview_board', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(slots), new Date().toISOString())
    .run();
  bumpDataEpoch(db);
}

/** POST /panel/board: `reset=1` restores the default, otherwise `layout` is the edited board. */
export async function handleBoardPost(db: D1Database, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  if (form.get("reset")) {
    await saveBoard(db, null);
    if (wantsJson) {
      return Response.json({ ok: true, reset: true, layout: DEFAULT_BOARD }, { headers: { "cache-control": "no-store" } });
    }
  } else {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(String(form.get("layout") ?? ""));
    } catch {
      return wantsJson
        ? Response.json({ ok: false, error: "Invalid layout." }, { status: 400, headers: { "cache-control": "no-store" } })
        : new Response("Invalid layout.", { status: 400 });
    }
    const slots = parseBoard(parsed);
    await saveBoard(db, slots);
    if (wantsJson) {
      return Response.json({ ok: true, reset: false, layout: slots }, { headers: { "cache-control": "no-store" } });
    }
  }
  return new Response(null, { status: 303, headers: { location: new URL("/panel", url).toString() } });
}

export interface WidgetContent {
  title: string;
  more?: { href: string; label: string };
  count?: number;
  body: string;
}

/** The board: every widget, visible ones in layout order first, then the hidden ones. */
export function renderBoard(slots: BoardSlot[], content: Partial<Record<WidgetId, WidgetContent>>, csrf: string): string {
  // The server-rendered board only knows the widgets it has content for; the panel app draws the rest.
  slots = slots.filter((slot) => content[slot.id]);
  const visible = new Set(slots.map((slot) => slot.id));
  const hidden = (Object.keys(WIDGETS) as WidgetId[]).filter((id) => !visible.has(id) && content[id]);
  const widget = (id: WidgetId, size: WidgetSize, isHidden: boolean) => {
    const c = content[id]!;
    const sizeButtons = SIZES.map(
      (value) => `<button type="button" class="xs" data-size="${value}" aria-pressed="${value === size}" title="${SIZE_LABELS[value]}">${value.toUpperCase()}</button>`,
    ).join("");
    return `<section class="card widget" data-widget="${id}" data-size="${size}" aria-labelledby="w-${id}"${isHidden ? " hidden" : ""}>
      <div class="w-edit" aria-label="Arrange ${escapeHtml(c.title)}">
        <span class="w-grip" aria-hidden="true">${icon("grip")}</span>
        <span class="w-sizes" role="group" aria-label="Width">${sizeButtons}</span>
        <span class="w-moves"><button type="button" class="icon-btn" data-move="-1" aria-label="Move ${escapeHtml(c.title)} earlier">${icon("chevron", "i up")}</button><button type="button" class="icon-btn" data-move="1" aria-label="Move ${escapeHtml(c.title)} later">${icon("chevron", "i down")}</button></span>
        <button type="button" class="icon-btn" data-hide aria-label="Hide ${escapeHtml(c.title)}">${icon("close")}</button>
      </div>
      <div class="card-head row"><div class="card-title"><h2 id="w-${id}">${escapeHtml(c.title)}</h2>${c.count ? `<span class="badge tabular">${c.count}</span>` : ""}</div>${c.more ? `<a class="more" href="${c.more.href}">${escapeHtml(c.more.label)}${icon("arrow")}</a>` : ""}</div>
      <div class="card-body">${c.body}</div>
    </section>`;
  };
  const tray = (Object.keys(WIDGETS) as WidgetId[])
    .filter((id) => content[id])
    .map((id) => `<button type="button" class="secondary sm" data-add="${id}"${visible.has(id) ? " hidden" : ""}>${icon("plus")}${escapeHtml(WIDGETS[id])}</button>`)
    .join("");
  return `<div class="board" data-board>
      ${slots.map((slot) => widget(slot.id, slot.size, false)).join("")}
      ${hidden.map((id) => widget(id, "s", true)).join("")}
    </div>
    <form class="board-bar" method="post" action="/panel/board" data-board-bar hidden>
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="layout" value="">
      <div class="board-tray"><span class="muted small">Add a widget</span>${tray}</div>
      <div class="board-actions">
        <button type="submit" name="reset" value="1" class="ghost sm">Reset to default</button>
        <a class="button secondary sm" href="/panel" data-board-cancel>Cancel</a>
        <button type="submit" class="sm" data-save>Save layout</button>
      </div>
    </form>`;
}

export const BOARD_STYLE = "";

export const BOARD_SCRIPT = `<script data-cfasync="false">
(function () {
  function initBoard() {
    var board = document.querySelector("[data-board]");
    var bar = document.querySelector("[data-board-bar]");
    var toggle = document.querySelector("[data-board-edit]");
    if (!board || !bar || !toggle || board.dataset.boardBound) return;
    board.dataset.boardBound = "1";
    var widgets = function () { return Array.prototype.slice.call(board.querySelectorAll(".widget")); };
    var shown = function () { return widgets().filter(function (w) { return !w.hidden; }); };
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var snapshot = null;
    function captureLayout() {
      return shown().map(function (w) { return { id: w.dataset.widget, size: w.dataset.size }; });
    }
    function applyLayout(slots) {
      var visible = {};
      for (var i = 0; i < slots.length; i++) visible[slots[i].id] = slots[i].size;
      for (var j = 0; j < slots.length; j++) {
        var el = board.querySelector('[data-widget="' + slots[j].id + '"]');
        if (!el) continue;
        el.hidden = false;
        el.dataset.size = slots[j].size;
        el.querySelectorAll(".w-sizes button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.size === slots[j].size)); });
        board.appendChild(el);
        var addBtn = bar.querySelector('[data-add="' + slots[j].id + '"]');
        if (addBtn) addBtn.hidden = true;
      }
      widgets().forEach(function (w) {
        if (!visible[w.dataset.widget]) {
          w.hidden = true;
          board.appendChild(w);
          var addBtn = bar.querySelector('[data-add="' + w.dataset.widget + '"]');
          if (addBtn) addBtn.hidden = false;
        }
      });
    }
    function morph(change) {
      if (still || !document.startViewTransition) return change();
      document.documentElement.classList.add("is-board-morph");
      var vt = document.startViewTransition(change);
      if (vt && vt.finished) vt.finished.finally(function () { document.documentElement.classList.remove("is-board-morph"); });
      else document.documentElement.classList.remove("is-board-morph");
    }
    function stop() {
      board.classList.remove("editing"); bar.hidden = true; toggle.hidden = false;
      widgets().forEach(function (w) { w.draggable = false; });
    }
    function start() {
      snapshot = captureLayout();
      board.classList.add("editing"); bar.hidden = false; toggle.hidden = true;
      widgets().forEach(function (w) { w.draggable = true; });
    }
    toggle.addEventListener("click", start);
    var cancelBtn = bar.querySelector("[data-board-cancel]");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", function (event) {
        event.preventDefault();
        if (snapshot && JSON.stringify(captureLayout()) !== JSON.stringify(snapshot)) {
          morph(function () { applyLayout(snapshot); stop(); });
        } else {
          stop();
        }
      });
    }
    board.addEventListener("click", function (event) {
      var button = event.target.closest("button"); if (!button) return;
      var w = button.closest(".widget"); if (!w) return;
      if (button.dataset.size) {
        if (w.dataset.size === button.dataset.size) return;
        morph(function () {
          w.dataset.size = button.dataset.size;
          w.querySelectorAll(".w-sizes button").forEach(function (b) { b.setAttribute("aria-pressed", String(b === button)); });
        });
      } else if (button.dataset.move) {
        var list = shown(); var i = list.indexOf(w); var j = i + Number(button.dataset.move);
        if (j < 0 || j >= list.length) return;
        morph(function () {
          if (j < i) board.insertBefore(w, list[j]); else board.insertBefore(w, list[j].nextSibling);
          button.focus();
        });
      } else if (button.hasAttribute("data-hide")) {
        morph(function () {
          w.hidden = true;
          var add = bar.querySelector('[data-add="' + w.dataset.widget + '"]'); if (add) add.hidden = false;
        });
      }
    });
    bar.addEventListener("click", function (event) {
      var add = event.target.closest("[data-add]"); if (!add) return;
      var w = board.querySelector('[data-widget="' + add.dataset.add + '"]'); if (!w) return;
      var list = shown(); var last = list[list.length - 1];
      morph(function () {
        board.insertBefore(w, last ? last.nextSibling : board.firstChild);
        w.hidden = false; add.hidden = true; w.scrollIntoView({ block: "nearest" });
      });
    });
    bar.addEventListener("submit", function (event) {
      var nextLayout = captureLayout();
      bar.elements.layout.value = JSON.stringify(nextLayout);
      if (typeof fetch !== "function") return;
      event.preventDefault();
      var submitter = event.submitter;
      var isReset = Boolean(submitter && submitter.name === "reset");
      var body = new FormData(bar);
      if (isReset) body.set("reset", "1");
      if (!isReset) {
        stop();
        if (typeof window.__unicornToast === "function") window.__unicornToast("Layout saved.");
        if (typeof window.__unicornSnapshotCache === "function") window.__unicornSnapshotCache();
      }
      fetch("/panel/board", {
        method: "POST",
        credentials: "same-origin",
        headers: { "x-unicorn-ajax": "1", accept: "application/json" },
        body: body
      }).then(function (r) { return r.json(); }).then(function (data) {
        if (!data || !data.ok) throw new Error("save_failed");
        if (isReset && Array.isArray(data.layout)) {
          morph(function () { applyLayout(data.layout); stop(); });
          if (typeof window.__unicornToast === "function") window.__unicornToast("Layout reset to default.");
        }
        if (typeof window.__unicornSnapshotCache === "function") window.__unicornSnapshotCache();
      }).catch(function () {
        if (snapshot) morph(function () { applyLayout(snapshot); });
        if (typeof window.__unicornToast === "function") window.__unicornToast("Couldn't save layout.", { tone: "error" });
      });
    });
    var dragged = null;
    function clearMarks() { widgets().forEach(function (w) { w.classList.remove("drop-before", "drop-after"); }); }
    board.addEventListener("dragstart", function (event) {
      if (!board.classList.contains("editing")) return;
      dragged = event.target.closest(".widget"); if (!dragged) return;
      dragged.classList.add("dragging"); event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", dragged.dataset.widget);
    });
    board.addEventListener("dragover", function (event) {
      var w = event.target.closest(".widget"); if (!dragged || !w || w === dragged) return;
      event.preventDefault(); clearMarks();
      var box = w.getBoundingClientRect();
      w.classList.add(event.clientX < box.left + box.width / 2 ? "drop-before" : "drop-after");
    });
    board.addEventListener("drop", function (event) {
      var w = event.target.closest(".widget"); if (!dragged || !w || w === dragged) return;
      event.preventDefault();
      var moved = dragged; var before = w.classList.contains("drop-before");
      clearMarks();
      morph(function () { board.insertBefore(moved, before ? w : w.nextSibling); });
    });
    board.addEventListener("dragend", function () { if (dragged) dragged.classList.remove("dragging"); dragged = null; clearMarks(); });
  }
  window.__unicornInitBoard = initBoard;
  initBoard();
})();
</script>`;
