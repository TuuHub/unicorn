// Shared pieces for the panel's pages (ADR-0048): formatting in the user's timezone, empty
// states, copy rows, and the page-level styles and script every panel page appends.

import { clientLogo, icon } from "./marks";
import { escapeHtml } from "./ui";

export const SOURCE_NAMES: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-canvas": "Canvas",
  "campus-ontrack": "OnTrack",
  gmail: "Gmail",
};

export function copyRow(value: string, shell = false, hero = false): string {
  return `<div class="cmd${hero ? " hero" : ""}"><code>${shell ? '<span class="prompt">$ </span>' : ""}${escapeHtml(value)}</code><button type="button" data-copy="${escapeHtml(value)}" aria-label="Copy">${icon("copy")}<span>Copy</span></button></div>`;
}

// --- shared bits --------------------------------------------------------------

// A line to say to the user's agent. unicorn has no brain of its own, so the chip hands the
// line over: opened as a new chat in Claude or ChatGPT (both prefill from ?q=, and the user
// still presses send), or copied for any other client.
export function askChip(line: string): string {
  const q = encodeURIComponent(line);
  return `<details class="ask"><summary>${icon("spark")}<span>${escapeHtml(line)}</span></summary><div class="ask-menu">
      <a class="plain" href="https://claude.ai/new?q=${q}" target="_blank" rel="noopener">${clientLogo("claude")}<span>Open in Claude</span></a>
      <a class="plain" href="https://chatgpt.com/?q=${q}" target="_blank" rel="noopener">${clientLogo("chatgpt")}<span>Open in ChatGPT</span></a>
      <button type="button" data-copy="${escapeHtml(line)}">${icon("copy")}<span>Copy</span></button>
    </div></details>`;
}

export function emptyAsk(iconName: Parameters<typeof icon>[0], text: string, line: string): string {
  return `<div class="empty">${icon(iconName)}<p>${text}</p>${askChip(line)}</div>`;
}

export function empty(iconName: Parameters<typeof icon>[0], text: string): string {
  return `<div class="empty">${icon(iconName)}<p>${text}</p></div>`;
}

// The memory specs' purposes are written for the agent ("the user …"); these are for the person.
export const MEMORY_PURPOSE: Record<string, string> = {
  user: "Who you are: university, degree, year, goals, how you like to work.",
  notes: "Follow-ups, decisions and per-unit conventions your agents track.",
  corrections: "Rules you stated, kept word for word.",
  term: "This term's units, rebuilt from your sources each sync.",
};

export function memoryTitle(value: string): string {
  // The panel names memory by topic, as Claude Code does: user, feedback, project, reference.
  const known: Record<string, string> = { "USER PROFILE": "your profile", NOTES: "Notes", TERM: "Units", CORRECTIONS: "Rules", user: "your profile", notes: "Notes", corrections: "Rules", term: "Units" };
  return known[value] ?? capitalize(value.toLowerCase());
}

export function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

// Submission states that mean "handed in": a past deadline in one of these is not overdue.
const DONE_STATES = new Set(["submitted", "graded", "complete", "completed", "done", "pending_review"]);
export function isHandedIn(state: string | null): boolean {
  return state !== null && DONE_STATES.has(state.toLowerCase());
}

const safeZones = new Set<string>();
const formatCache = new Map<string, Intl.DateTimeFormat>();
const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();
const FORMAT_CACHE_LIMIT = 256;

export function safeZone(zone: string): string {
  if (safeZones.has(zone)) {
    return zone;
  }
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: zone });
    if (safeZones.size < 128) safeZones.add(zone);
    return zone;
  } catch {
    return "UTC";
  }
}

export function formatIn(iso: string, zone: string, options: Intl.DateTimeFormatOptions): string {
  const key = `${zone}|${options.weekday ?? ""}|${options.year ?? ""}|${options.month ?? ""}|${options.day ?? ""}|${options.hour ?? ""}|${options.minute ?? ""}|${options.hour12 ?? ""}|${options.dateStyle ?? ""}|${options.timeStyle ?? ""}`;
  let formatter = formatCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-AU", { ...options, timeZone: zone });
    if (formatCache.size >= FORMAT_CACHE_LIMIT) {
      const oldest = formatCache.keys().next().value;
      if (oldest !== undefined) formatCache.delete(oldest);
    }
    formatCache.set(key, formatter);
  }
  return formatter.format(new Date(iso));
}

export function dayKey(iso: string, zone: string): string {
  let formatter = dayKeyFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: zone });
    if (dayKeyFormatters.size >= 128) {
      const oldest = dayKeyFormatters.keys().next().value;
      if (oldest !== undefined) dayKeyFormatters.delete(oldest);
    }
    dayKeyFormatters.set(zone, formatter);
  }
  return formatter.format(new Date(iso));
}

export function longDate(now: Date, zone: string): string {
  return formatIn(now.toISOString(), zone, { weekday: "long", day: "numeric", month: "long" });
}

/** "12m", "3h", "2d": for stat values and table cells where a sentence won't fit. */
export function shortAgo(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const seconds = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86_400)}d`;
}

export function relative(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const seconds = Math.round((then - now.getTime()) / 1000);
  const abs = Math.abs(seconds);
  const units: Array<[number, string]> = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (abs >= size) {
      const value = Math.round(abs / size);
      const label = `${value} ${name}${value === 1 ? "" : "s"}`;
      return seconds < 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return "just now";
}

// Panel styles live once in <head> (src/panel-styles.ts) so soft-nav fragments carry 0 bytes of CSS.
export const PANEL_STYLE = "";

// Minimal fallback script for pages without PANEL_SHELL_SCRIPT (such as /panel/connect).
// Skips entirely when PANEL_SHELL_SCRIPT is present so listeners never duplicate.
export const PANEL_SCRIPT = `<script data-cfasync="false">
(function () {
  var m = document.querySelector("main.main");
  if (window.__unicornShellBound || window.__unicornPanelBound || (m && m.getAttribute("data-has-shell") === "1")) return;
  window.__unicornPanelBound = true;
  var CHECK_SVG = '${icon("check")}';
  var liveEl = null;
  function announceCopy(msg) {
    if (!document.body) return;
    if (!liveEl) {
      liveEl = document.createElement("span");
      liveEl.className = "sr-only";
      liveEl.setAttribute("role", "status");
      liveEl.setAttribute("aria-live", "polite");
      document.body.appendChild(liveEl);
    }
    liveEl.textContent = "";
    setTimeout(function () { if (liveEl) liveEl.textContent = msg; }, 20);
  }
  function copyText(val) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(val);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement("textarea");
        ta.value = val;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand && document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error("copy_failed"));
      } catch (err) { reject(err); }
    });
  }
  document.querySelectorAll("time[datetime]").forEach(function (node) {
    try { node.textContent = new Date(node.getAttribute("datetime")).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); } catch (_) {}
  });
  document.addEventListener("click", function (event) {
    document.querySelectorAll("details.ask[open]").forEach(function (menu) {
      var item = event.target.closest && event.target.closest(".ask-menu a");
      if (!menu.contains(event.target) || (item && menu.contains(item))) menu.removeAttribute("open");
    });
    var button = event.target && event.target.closest ? event.target.closest("[data-copy]") : null;
    if (button) {
      var value = button.getAttribute("data-copy") || "";
      if (button.__origHtml === undefined) button.__origHtml = button.innerHTML;
      clearTimeout(button.__copyTimer);
      copyText(value).then(function () {
        button.classList.add("is-copied");
        var label = button.querySelector("span");
        if (label) {
          var svg = button.querySelector("svg");
          if (svg) svg.outerHTML = CHECK_SVG;
          label.textContent = "Copied";
        } else {
          button.innerHTML = CHECK_SVG;
        }
        announceCopy("Copied to clipboard.");
        button.__copyTimer = setTimeout(function () {
          button.classList.remove("is-copied");
          button.innerHTML = button.__origHtml;
        }, 1500);
      }).catch(function () {});
    }
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") document.querySelectorAll("details.ask[open]").forEach(function (menu) { menu.removeAttribute("open"); });
  });
})();
</script>`;

type Linkable = { source: string; itemId: string; url: string | null };

/** Where an item opens: an Ed thread in the panel's own reader, anything else at its source. */
export function itemHref(item: Linkable): { href: string; external: boolean } | null {
  const thread = item.source === "campus-ed" ? item.itemId.match(/^thread:(\d+)$/) : null;
  if (thread) return { href: `/panel/ed/${thread[1]}`, external: false };
  const own = panelPath(item.url);
  if (own) return { href: own, external: false };
  return item.url ? { href: item.url, external: true } : null;
}

/**
 * The panel path an item's link points at, when it points into this panel rather than at a
 * campus system: the demo's made-up Moodle items open the panel's own item page (src/demo/seed.ts).
 */
export function panelPath(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, "https://unicorn.invalid");
    return parsed.pathname.startsWith("/panel/") ? `${parsed.pathname}${parsed.search}` : null;
  } catch {
    return null;
  }
}

/** The attributes of a link to an item, or "" when it has nowhere to go. */
export function itemLinkAttrs(item: Linkable): string {
  const target = itemHref(item);
  if (!target) return "";
  return ` href="${escapeHtml(target.href)}"${target.external ? ' target="_blank" rel="noopener"' : ""}`;
}

/** An item's title as a link, or plain text when it has nowhere to go. */
export function itemTitleLink(item: Linkable & { title: string }): string {
  const attrs = itemLinkAttrs(item);
  return attrs ? `<a class="plain"${attrs}>${escapeHtml(item.title)}</a>` : escapeHtml(item.title);
}
