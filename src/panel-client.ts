// Unified Linear-grade client interaction runtime for the unicorn panel.
// Emitted once in <script data-shell> on authenticated /panel/* pages:
//   - Single-tenant idle preload (/panel/api/preload) + 0ms SWR fragment navigation
//   - Hosted multi-tenant live session-scope revalidation (zero cross-account leaks)
//   - 0ms Plans week/assignment switching & rapid-fire optimistic checkbox queue
//   - 0ms optimistic mutations across Briefs, Units, Memory, Overview Board, Notifications & Sync
//   - 0ms client-side filtering on Deadlines, Changes, Activity & live Search
//   - Linear-style Cmd/Ctrl+K Command Palette, G-chord navigation & ? shortcuts overlay
//   - Sliding segmented controls, contextual copy icon swap, springy checkmarks, toast queue & theme guard

import { icon } from "./marks";

const CHECK_ICON = icon("check");
const SEARCH_ICON = icon("search");
const CALENDAR_ICON = icon("calendar");
const PLAN_ICON = icon("plan");
const BRIEF_ICON = icon("brief");
const UNITS_ICON = icon("units");
const SPARK_ICON = icon("spark");
const SYNC_ICON = icon("sync");
const CHANGES_ICON = icon("changes");
const OVERVIEW_ICON = icon("overview");
const ACTIVITY_ICON = icon("activity");
const MEMORY_ICON = icon("memory");
const PLAYBOOK_ICON = icon("playbook");
const BELL_ICON = icon("bell");
const SOURCES_ICON = icon("sources");
const SERVER_ICON = icon("server");
const CONNECT_ICON = icon("connect");

function jsStr(value: string): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function compactJs(code: string): string {
  return code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"))
    .join("\n");
}

export const PANEL_SHELL_SCRIPT = `<script data-cfasync="false" data-shell>${compactJs(`
(function () {
  if (window.__unicornShellBound) return;
  window.__unicornShellBound = true;

  var ICONS = {
    check: ${jsStr(CHECK_ICON)},
    search: ${jsStr(SEARCH_ICON)},
    calendar: ${jsStr(CALENDAR_ICON)},
    plan: ${jsStr(PLAN_ICON)},
    brief: ${jsStr(BRIEF_ICON)},
    units: ${jsStr(UNITS_ICON)},
    spark: ${jsStr(SPARK_ICON)},
    sync: ${jsStr(SYNC_ICON)},
    changes: ${jsStr(CHANGES_ICON)},
    overview: ${jsStr(OVERVIEW_ICON)},
    activity: ${jsStr(ACTIVITY_ICON)},
    memory: ${jsStr(MEMORY_ICON)},
    playbook: ${jsStr(PLAYBOOK_ICON)},
    bell: ${jsStr(BELL_ICON)},
    sources: ${jsStr(SOURCES_ICON)},
    server: ${jsStr(SERVER_ICON)},
    connect: ${jsStr(CONNECT_ICON)}
  };

  function hasDom() {
    return typeof document !== "undefined" && Boolean(document.body) && typeof document.createElement === "function";
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function isEditable(el) {
    if (!el) return false;
    var tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  // --- Theme switch transition guard (better-ui) ------------------------------------
  if (hasDom() && window.matchMedia) {
    try {
      var darkMql = window.matchMedia("(prefers-color-scheme: dark)");
      var snapTheme = function () {
        if (!document.head || !document.body) return;
        var s = document.createElement("style");
        s.textContent = "*,*::before,*::after{transition:none!important}";
        document.head.appendChild(s);
        void document.body.offsetHeight;
        var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
        raf(function () { raf(function () { if (s.parentNode) s.parentNode.removeChild(s); }); });
      };
      if (darkMql.addEventListener) darkMql.addEventListener("change", snapTheme);
    } catch (_) {}
  }

  // --- Flash query cleanup ----------------------------------------------------------
  function cleanFlash(href) {
    try {
      var u = new URL(href, location.href);
      var flags = ["saved", "synced", "schedulerStarted", "signedIn", "disconnected", "removed", "revoked", "marked", "moved", "unread", "error"];
      var hit = flags.filter(function (f) { return u.searchParams.has(f); });
      if (!hit.length) return;
      hit.forEach(function (f) { u.searchParams.delete(f); });
      history.replaceState(null, "", u.pathname + u.search + u.hash);
    } catch (_) {}
  }
  cleanFlash(location.href);

  // --- Top progress bar (only appears if a cold network fetch > 100ms) --------------
  var progressEl = null;
  var progressTimer = null;
  var progressDoneTimer = null;
  function progressStart() {
    if (!hasDom()) return;
    if (!progressEl) {
      progressEl = document.createElement("div");
      progressEl.className = "u-progress";
      progressEl.setAttribute("aria-hidden", "true");
      document.body.appendChild(progressEl);
    }
    clearTimeout(progressTimer);
    clearTimeout(progressDoneTimer);
    progressTimer = setTimeout(function () {
      if (!progressEl) return;
      progressEl.classList.remove("is-done");
      progressEl.style.transform = "scaleX(0.28)";
      progressEl.classList.add("is-active");
      setTimeout(function () {
        if (progressEl && progressEl.classList.contains("is-active")) {
          progressEl.style.transform = "scaleX(0.76)";
        }
      }, 180);
    }, 100);
  }
  function progressDone() {
    clearTimeout(progressTimer);
    if (!progressEl || !progressEl.classList.contains("is-active")) return;
    progressEl.classList.remove("is-active");
    progressEl.classList.add("is-done");
    progressEl.style.transform = "";
    clearTimeout(progressDoneTimer);
    progressDoneTimer = setTimeout(function () {
      if (progressEl) {
        progressEl.classList.remove("is-done");
        progressEl.style.transform = "scaleX(0)";
      }
    }, 260);
  }

  // --- Interactive toast stack ------------------------------------------------------
  var toastHost = null;
  function showToast(message, opts) {
    if (!hasDom() || !message) return;
    opts = opts || {};
    if (!toastHost) {
      toastHost = document.createElement("div");
      toastHost.className = "u-toast-host";
      toastHost.setAttribute("aria-live", "polite");
      toastHost.setAttribute("role", "status");
      document.body.appendChild(toastHost);
    }
    if (opts.tone !== "error") {
      toastHost.querySelectorAll(".u-toast:not(.is-error)").forEach(function (prev) { prev.remove(); });
    }
    var toast = document.createElement("div");
    toast.className = "u-toast" + (opts.tone ? " is-" + opts.tone : "");
    var dot = document.createElement("span");
    dot.className = "u-toast-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.innerHTML = opts.tone === "error" ? "!" : ICONS.check;
    var text = document.createElement("span");
    text.textContent = message;
    toast.appendChild(dot);
    toast.appendChild(text);
    if (opts.actionLabel && typeof opts.onAction === "function") {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "u-toast-action";
      btn.textContent = opts.actionLabel;
      btn.addEventListener("click", function () {
        dismiss();
        opts.onAction();
      });
      toast.appendChild(btn);
    }
    toastHost.appendChild(toast);
    var ms = opts.duration || (opts.tone === "error" ? 5200 : 3600);
    var timer = null;
    var dismiss = function () {
      clearTimeout(timer);
      if (!toast.parentNode) return;
      toast.classList.add("is-leaving");
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 200);
    };
    timer = setTimeout(dismiss, ms);
    toast.addEventListener("mouseenter", function () { clearTimeout(timer); });
    toast.addEventListener("mouseleave", function () { timer = setTimeout(dismiss, 1600); });
  }
  window.__unicornToast = showToast;

  // --- Sliding segmented controls (.filters) ----------------------------------------
  function syncSegmentedGroup(group, animate) {
    if (!hasDom() || !group) return;
    var active = group.querySelector('a[aria-current="true"]');
    var thumb = group.querySelector(".seg-thumb");
    if (!active) {
      if (thumb) thumb.style.opacity = "0";
      return;
    }
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "seg-thumb";
      thumb.setAttribute("aria-hidden", "true");
      group.insertBefore(thumb, group.firstChild);
    }
    if (!animate) thumb.style.transition = "none";
    var gRect = group.getBoundingClientRect();
    var aRect = active.getBoundingClientRect();
    if (aRect.width > 0 && gRect.width > 0) {
      group.classList.add("has-thumb");
      thumb.style.opacity = "1";
      thumb.style.width = aRect.width + "px";
      thumb.style.transform = "translateX(" + (aRect.left - gRect.left) + "px)";
    }
    if (!animate) {
      void thumb.offsetWidth;
      thumb.style.transition = "";
    }
  }
  function initSegmentedControls(root) {
    if (!hasDom()) return;
    (root || document).querySelectorAll(".filters").forEach(function (g) { syncSegmentedGroup(g, false); });
  }
  if (hasDom()) {
    window.addEventListener("resize", function () { initSegmentedControls(document); });
  }

  // --- Route helpers ----------------------------------------------------------------
  function isSoftPath(p) {
    if (p !== "/panel" && !p.startsWith("/panel/")) return false;
    return p !== "/panel/connect" && p !== "/panel/export" && p !== "/panel/due.ics";
  }
  function isPrefetchablePath(p) {
    return isSoftPath(p) && p !== "/panel/plans" && p !== "/panel/notifications" && !p.startsWith("/panel/ed/");
  }

  function isPreloadMode() {
    var m = document.querySelector("main.main");
    return Boolean(m && m.getAttribute && m.getAttribute("data-preload") === "1");
  }

  function currentScope() {
    var m = document.querySelector("main.main");
    return (m && m.getAttribute && m.getAttribute("data-session-scope")) || "";
  }

  // --- Instant "/" search shortcut when not typing in a field -----------------------
  document.addEventListener("keydown", function (event) {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    var el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
    var input = document.querySelector(".search-big input[type=search], .side-search input[type=search]");
    if (!input) return;
    event.preventDefault();
    input.focus();
    if (input.select) input.select();
  });

  // --- Zero-latency client-side text quick filter -----------------------------------
  function applyQuickFilter(input) {
    var selector = input.getAttribute("data-filter-target");
    if (!selector) return;
    var q = (input.value || "").trim().toLowerCase();
    var rows = document.querySelectorAll(selector);
    var shown = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (row.__ft === undefined) row.__ft = (row.textContent || "").toLowerCase();
      var hiddenByFacet = row.getAttribute("data-facet-hidden") === "1";
      var match = !hiddenByFacet && (!q || row.__ft.indexOf(q) !== -1);
      row.hidden = !match;
      if (match) shown++;
    }
    var groupSel = input.getAttribute("data-filter-group");
    if (groupSel) {
      var groups = document.querySelectorAll(groupSel);
      for (var g = 0; g < groups.length; g++) {
        var grp = groups[g];
        grp.hidden = !grp.querySelector(selector + ":not([hidden])");
      }
    }
    var wrap = input.closest(".quick-filter-wrap");
    var badge = wrap && wrap.querySelector(".quick-filter-count");
    if (badge) badge.textContent = q ? shown + "/" + rows.length : "";
  }
  document.addEventListener("input", function (event) {
    var el = event.target;
    if (el && el.matches && el.matches("input.quick-filter[data-filter-target]")) applyQuickFilter(el);
  });
  document.addEventListener("keydown", function (event) {
    var el = event.target;
    if (event.key === "Escape" && el && el.matches && el.matches("input.quick-filter[data-filter-target]") && el.value) {
      el.value = "";
      applyQuickFilter(el);
    }
  });

  // --- Fragment SWR cache & preload state -------------------------------------------
  var warmedAt = new Map();
  var fragmentCache = new Map();
  var paletteData = null;
  var preloadPromise = null;
  var authEpoch = 0;
  var AUTH_KEY = "unicorn:auth-epoch";
  var WARM_COOLDOWN = 5000;
  var WARM_MAX = 16;
  var FRAG_STALE_MS = 25000;
  var saveData = navigator.connection && navigator.connection.saveData;
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function clearWarm() {
    authEpoch++;
    warmedAt.clear();
    if (!isPreloadMode()) fragmentCache.clear();
  }
  function clearAllCaches() {
    authEpoch++;
    warmedAt.clear();
    fragmentCache.clear();
    preloadPromise = null;
  }
  function markRoutesStale(routes) {
    for (var i = 0; i < routes.length; i++) {
      var entry = fragmentCache.get(routes[i]);
      if (entry) entry.stale = true;
    }
  }
  function snapshotCurrentIntoCache() {
    if (!isPreloadMode()) return;
    var curMain = document.querySelector("main.main");
    if (!curMain) return;
    var key = location.pathname + location.search;
    if (!isSoftPath(location.pathname)) return;
    var entry = {
      title: document.title,
      active: curMain.getAttribute("data-active") || location.pathname,
      mainClass: curMain.className.replace(/\\bis-soft-nav\\b/g, "").trim(),
      sessionScope: curMain.getAttribute("data-session-scope") || "",
      innerHtml: curMain.innerHTML,
      fetchedAt: Date.now(),
      stale: false
    };
    fragmentCache.set(key, entry);
    if (location.pathname === "/panel/plans" && key !== "/panel/plans") {
      fragmentCache.set("/panel/plans", entry);
    }
  }
  window.__unicornSnapshotCache = snapshotCurrentIntoCache;

  function refreshRouteQuietly(route) {
    if (!isPreloadMode() || typeof fetch !== "function") return;
    var scopeAtStart = currentScope();
    fetchPage(route, route).then(function (page) {
      var target = new URL(route, location.href);
      var resolved = resolvePagePayload(page, target);
      if (!resolved) return;
      if (scopeAtStart && resolved.scope && resolved.scope !== scopeAtStart) return;
      fragmentCache.set(route, {
        title: resolved.title,
        active: resolved.active,
        mainClass: resolved.mainClass,
        sessionScope: resolved.scope,
        innerHtml: resolved.innerHtml,
        fetchedAt: Date.now(),
        stale: false
      });
    }).catch(function () {});
  }
  function broadcastAuthChange() {
    try { localStorage.setItem(AUTH_KEY, String(Date.now()) + ":" + Math.random().toString(36).slice(2)); } catch (_) {}
  }

  document.addEventListener("submit", function (event) {
    var form = event.target && event.target.closest ? event.target.closest("form") : null;
    if (form) {
      try {
        var ap = new URL(form.getAttribute("action") || location.href, location.href).pathname;
        if (ap === "/logout" || ap === "/login" || ap === "/signup" || ap === "/account/delete") {
          clearAllCaches();
          broadcastAuthChange();
          return;
        }
      } catch (_) {}
    }
    if (!event.defaultPrevented) clearWarm();
  }, true);
  document.addEventListener("visibilitychange", clearWarm);
  window.addEventListener("focus", clearWarm);
  window.addEventListener("blur", clearWarm);
  window.addEventListener("pageshow", clearWarm);
  window.addEventListener("storage", function (event) {
    if (!event || !event.key || event.key === AUTH_KEY) clearAllCaches();
  });

  function startPreload(force) {
    if (!isPreloadMode() || saveData || typeof fetch !== "function") return Promise.resolve();
    if (preloadPromise && !force) return preloadPromise;
    var scopeAtStart = currentScope();
    preloadPromise = fetch("/panel/api/preload", { credentials: "same-origin", cache: "no-store" })
      .then(function (res) {
        if (!res.ok) return null;
        var ct = res.headers.get("content-type") || "";
        if (ct.indexOf("application/json") === -1) return null;
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.fragments) return;
        if (scopeAtStart && data.sessionScope && data.sessionScope !== scopeAtStart) {
          clearAllCaches();
          return;
        }
        var nowMs = Date.now();
        var keys = Object.keys(data.fragments);
        for (var i = 0; i < keys.length; i++) {
          var route = keys[i];
          var frag = data.fragments[route];
          if (!frag || !frag.innerHtml) continue;
          // Don't overwrite the currently active page if the user already mutated it locally.
          var existing = fragmentCache.get(route);
          if (!force && existing && existing.locallyMutated) continue;
          fragmentCache.set(route, {
            title: frag.title || document.title,
            active: frag.active || route,
            mainClass: frag.mainClass || "main",
            sessionScope: frag.sessionScope || data.sessionScope || "",
            innerHtml: frag.innerHtml,
            fetchedAt: nowMs,
            stale: false
          });
        }
        if (data.palette) paletteData = data.palette;
      })
      .catch(function () { preloadPromise = null; });
    return preloadPromise;
  }

  function warmPage(key, pathname) {
    if (!isPrefetchablePath(pathname)) return;
    if (isPreloadMode()) {
      var cached = fragmentCache.get(key);
      if (cached && !cached.stale && Date.now() - cached.fetchedAt < FRAG_STALE_MS) return;
    }
    var prev = warmedAt.get(key);
    if (prev && Date.now() - prev < WARM_COOLDOWN) return;
    if (warmedAt.size >= WARM_MAX) {
      var oldest = warmedAt.keys().next().value;
      if (oldest !== undefined) warmedAt.delete(oldest);
    }
    warmedAt.set(key, Date.now());
    var headers = isPreloadMode() ? { "x-unicorn-fragment": "1" } : undefined;
    fetch(key, headers ? { credentials: "same-origin", headers: headers } : { credentials: "same-origin" })
      .then(function (res) {
        if (!res.ok) return "";
        var ct = res.headers.get("content-type") || "";
        if (isPreloadMode() && ct.indexOf("application/json") !== -1) {
          var scope = res.headers.get("x-unicorn-session-scope") || "";
          return res.json().then(function (frag) {
            if (frag && frag.innerHtml && (!currentScope() || !scope || scope === currentScope())) {
              fragmentCache.set(key, {
                title: frag.title || document.title,
                active: frag.active || pathname,
                mainClass: frag.mainClass || "main",
                sessionScope: frag.sessionScope || scope,
                innerHtml: frag.innerHtml,
                fetchedAt: Date.now(),
                stale: false
              });
            }
          });
        }
        return res.text();
      })
      .catch(function () { warmedAt.delete(key); });
  }

  function fetchPage(key, pathname) {
    var allowConditional = !pathname || isPrefetchablePath(pathname);
    var opts = allowConditional
      ? { credentials: "same-origin", headers: { "x-unicorn-fragment": "1" } }
      : { credentials: "same-origin", cache: "no-store", headers: { "x-unicorn-fragment": "1" } };
    return fetch(key, opts).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      var ct = res.headers.get("content-type") || "";
      var scope = res.headers.get("x-unicorn-session-scope") || "";
      if (ct.indexOf("application/json") !== -1) {
        return res.json().then(function (frag) {
          if (!frag || typeof frag.innerHtml !== "string") throw new Error("bad-fragment");
          return {
            url: res.url || key,
            kind: "fragment",
            title: frag.title || "",
            active: frag.active || pathname || "",
            mainClass: frag.mainClass || "main",
            innerHtml: frag.innerHtml,
            scope: frag.sessionScope || scope
          };
        });
      }
      if (ct.indexOf("text/html") === -1) throw new Error("non-html");
      return res.text().then(function (html) {
        return { url: res.url || key, kind: "html", html: html, scope: scope };
      });
    });
  }

  if (!saveData && typeof fetch === "function") {
    var warm = function (event) {
      var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (!link || link.target || link.hasAttribute("download") || link.hasAttribute("data-no-soft")) return;
      if (link.hasAttribute("data-plan-switch") || link.hasAttribute("data-plan-week") || (link.closest && link.closest(".toolbar[data-client-filter]"))) return;
      var target;
      try { target = new URL(link.href, location.href); } catch (_) { return; }
      if (target.origin !== location.origin || !isPrefetchablePath(target.pathname)) return;
      var key = target.pathname + target.search;
      if (key === location.pathname + location.search) return;
      warmPage(key, target.pathname);
    };
    document.addEventListener("pointerenter", warm, true);
    document.addEventListener("focusin", warm, true);
  }

  function syncNav(pathname, pending) {
    var normalized = pathname || "/panel";
    while (normalized.length > 1 && normalized.endsWith("/")) normalized = normalized.slice(0, -1);
    var match = normalized.startsWith("/panel/units/") ? "/panel/units" : normalized;
    document.querySelectorAll(".nav a").forEach(function (a) {
      var hit = a.getAttribute("href") === match;
      if (pending) {
        a.classList.toggle("is-nav-pending", hit);
        return;
      }
      a.classList.remove("is-nav-pending");
      if (hit) {
        a.setAttribute("aria-current", "page");
        if (window.innerWidth && window.innerWidth <= 640 && a.scrollIntoView) {
          a.scrollIntoView({ block: "nearest", inline: "center" });
        }
      } else {
        a.removeAttribute("aria-current");
      }
    });
  }

  function localizeTimes(root) {
    (root || document).querySelectorAll("time[datetime]").forEach(function (node) {
      try {
        node.textContent = new Date(node.getAttribute("datetime")).toLocaleString(undefined, {
          weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
        });
      } catch (_) {}
    });
  }

  // --- Plans zero-latency state & serialized per-plan toggle queue ------------------
  var plansState = null;
  var plansByKey = new Map();
  var planPendingBatches = new Map();
  var planInFlight = new Set();
  var planRevisions = new Map();
  var kbdTaskIdx = -1;

  function loadPlansStateFromDom() {
    plansState = null;
    plansByKey.clear();
    kbdTaskIdx = -1;
    var el = document.querySelector("[data-plans-state]");
    if (!el) return;
    try {
      plansState = JSON.parse(el.textContent || "{}");
      var list = (plansState && plansState.plans) || [];
      for (var i = 0; i < list.length; i++) {
        plansByKey.set(list[i].key, list[i]);
        if (list[i].updatedAt) planRevisions.set(list[i].key, list[i].updatedAt);
      }
    } catch (_) {
      plansState = null;
    }
  }

  function syncPlansStateDom() {
    if (!plansState) return;
    var el = document.querySelector("[data-plans-state]");
    if (el) {
      try { el.textContent = JSON.stringify(plansState); } catch (_) {}
    }
  }

  function isoWeekFromDate(date) {
    var d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    var day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    var yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
    var wk = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
    return d.getUTCFullYear() + "-W" + String(wk).padStart(2, "0");
  }
  function mondayOfWeek(week) {
    var parts = String(week).split("-W");
    var y = Number(parts[0]);
    var w = Number(parts[1]);
    var jan4 = new Date(Date.UTC(y, 0, 4));
    var mon = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86400000);
    return new Date(mon.getTime() + (w - 1) * 7 * 86400000);
  }
  function shiftIsoWeek(week, delta) {
    return isoWeekFromDate(new Date(mondayOfWeek(week).getTime() + delta * 7 * 86400000 + 12 * 3600000));
  }
  function formatWeekRange(week) {
    var mon = mondayOfWeek(week);
    var sun = new Date(mon.getTime() + 6 * 86400000);
    var fmt = function (dt) {
      try { return new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }).format(dt); }
      catch (_) { return dt.toISOString().slice(5, 10); }
    };
    return fmt(mon) + " \u2013 " + fmt(sun);
  }
  function labelForIsoWeek(week, current) {
    if (week === current) return "This week";
    if (week === shiftIsoWeek(current, 1)) return "Next week";
    if (week === shiftIsoWeek(current, -1)) return "Last week";
    return week;
  }

  function saveCurrentPlanStageBackToState() {
    if (!plansState) return;
    var card = document.querySelector("[data-plan-stage] [data-plan-card][data-plan-key]");
    if (!card) return;
    var key = card.getAttribute("data-plan-key");
    var entry = key && plansByKey.get(key);
    if (entry) {
      entry.cardHtml = card.outerHTML;
      syncPlansStateDom();
    }
  }

  function switchPlanView(kind, subject, dir, push) {
    if (!plansState) return false;
    saveCurrentPlanStageBackToState();
    var key = kind + ":" + subject;
    var entry = plansByKey.get(key);
    var stage = document.querySelector("[data-plan-stage]");
    var h1 = document.querySelector(".page-head h1");
    var sub = document.querySelector(".page-head .sub");
    var actions = document.querySelector(".page-head .page-actions");
    if (!stage) return false;

    var cur = plansState.currentWeek;
    var href = kind === "assignment" ? "/panel/plans?assignment=" + encodeURIComponent(subject) : "/panel/plans?week=" + encodeURIComponent(subject);
    if (entry) {
      stage.innerHTML = entry.cardHtml;
      if (h1) h1.innerHTML = entry.headingHtml;
      if (sub) sub.textContent = entry.subtitle;
    } else if (kind === "weekly") {
      var range = formatWeekRange(subject);
      var askLine = subject === cur ? "Plan my week." : "Plan the week of " + range + ".";
      var tpl = plansState.emptyCardTemplate || '<section class="card" data-plan-card><div class="card-body"><p class="muted">No plan yet.</p></div></section>';
      stage.innerHTML = tpl.replace(/__ASK_ENC__/g, encodeURIComponent(askLine)).replace(/__ASK__/g, escHtml(askLine));
      if (h1) h1.innerHTML = escHtml(labelForIsoWeek(subject, cur)) + ' <span class="muted-h">' + escHtml(range) + "</span>";
      if (sub) sub.textContent = "Written by your agent from your deadlines. Tick items here or in any app.";
    } else {
      return false;
    }

    if (actions) {
      if (kind === "assignment") {
        actions.innerHTML = '<a class="button secondary" href="/panel/plans" data-plan-week="' + escHtml(cur) + '">' + ICONS.calendar + "This week</a>";
      } else {
        var prev = shiftIsoWeek(subject, -1);
        var next = shiftIsoWeek(subject, 1);
        actions.innerHTML =
          '<a class="button secondary" href="/panel/plans?week=' + escHtml(prev) + '" data-plan-week="' + escHtml(prev) + '" data-plan-dir="-1" aria-label="Previous week" title="Previous week ([)">\u2190</a>' +
          '<a class="button secondary" href="/panel/plans?week=' + escHtml(cur) + '" data-plan-week="' + escHtml(cur) + '" title="This week (T)">This week</a>' +
          '<a class="button secondary" href="/panel/plans?week=' + escHtml(next) + '" data-plan-week="' + escHtml(next) + '" data-plan-dir="1" aria-label="Next week" title="Next week (])">\u2192</a>';
      }
    }

    plansState.activeKind = kind;
    plansState.activeSubject = subject;
    kbdTaskIdx = -1;

    document.querySelectorAll(".plans li[data-plan-item]").forEach(function (li) {
      li.classList.toggle("active", li.getAttribute("data-plan-item") === key);
    });

    var card = stage.querySelector("[data-plan-card]");
    if (card && !reducedMotion) {
      var animClass = dir > 0 ? "u-slide-next" : dir < 0 ? "u-slide-prev" : "u-enter";
      card.classList.remove("u-enter", "u-slide-next", "u-slide-prev");
      void card.offsetWidth;
      card.classList.add(animClass);
    }

    if (push) history.pushState({ soft: 1, planKey: key }, "", href);
    syncPlansStateDom();
    snapshotCurrentIntoCache();
    return true;
  }

  function applyPlanCardProgress(card, planKey, done, total, celebrate) {
    if (card) {
      var h2 = card.querySelector("[data-plan-progress-title], .card-head h2");
      var prog = card.querySelector(".card-head .progress");
      var bar = prog && prog.querySelector("span");
      if (h2 && total > 0) h2.textContent = done + " of " + total + " done";
      if (prog) prog.setAttribute("aria-valuenow", String(done));
      if (bar && total > 0) bar.style.width = ((done / total) * 100) + "%";
      var complete = total > 0 && done === total;
      card.classList.toggle("plan-complete", complete);
      if (celebrate && complete) showToast("All " + total + " tasks done", { tone: "success" });
    }
    if (planKey) {
      var ratioEl = document.querySelector('[data-plan-ratio="' + planKey.replace(/"/g, '\\\\"') + '"]');
      if (ratioEl && total > 0) ratioEl.textContent = done + "/" + total;
      var entry = plansByKey.get(planKey);
      if (entry) {
        entry.done = done;
        entry.total = total;
        if (card) entry.cardHtml = card.outerHTML;
        syncPlansStateDom();
      }
    }
  }

  function handlePlanToggleOptimistic(form) {
    var li = form.closest("li");
    var tick = form.querySelector("button.tick");
    if (!li || !tick) return;

    var kindInput = form.querySelector('input[name="kind"]');
    var subjectInput = form.querySelector('input[name="subject"]');
    var lineInput = form.querySelector('input[name="line"]');
    var textInput = form.querySelector('input[name="text"]');
    var checkedInput = form.querySelector('input[name="checked"]');
    var revInput = form.querySelector('input[name="expectedUpdatedAt"]');
    var kind = kindInput ? kindInput.value : "weekly";
    var subject = subjectInput ? subjectInput.value : "";
    var planKey = kind + ":" + subject;

    var prevDone = li.classList.contains("done");
    var nextDone = !prevDone;

    // 0ms visual flip + tactile spring pop
    li.classList.toggle("done", nextDone);
    if (nextDone && !reducedMotion) {
      li.classList.remove("just-checked");
      void li.offsetWidth;
      li.classList.add("just-checked");
      setTimeout(function () { li.classList.remove("just-checked"); }, 280);
    }
    tick.setAttribute("aria-pressed", String(nextDone));
    if (textInput) tick.setAttribute("aria-label", (nextDone ? "Untick" : "Tick") + ": " + textInput.value);
    if (checkedInput) checkedInput.value = nextDone ? "0" : "1";

    // Update either full Plans card or Overview plan widget immediately
    var overviewBox = form.closest("[data-overview-plan]");
    var planCard = form.closest("[data-plan-card]");
    if (overviewBox) {
      var oTotal = Number(overviewBox.getAttribute("data-total") || "0");
      var oDone = Math.max(0, Math.min(oTotal, Number(overviewBox.getAttribute("data-done") || "0") + (nextDone ? 1 : -1)));
      overviewBox.setAttribute("data-done", String(oDone));
      var meterText = overviewBox.querySelector("[data-plan-meter-ratio]");
      var meterBar = overviewBox.querySelector(".plan-meter .progress > span");
      if (meterText) meterText.textContent = oDone + "/" + oTotal;
      if (meterBar && oTotal > 0) meterBar.style.width = ((oDone / oTotal) * 100) + "%";
    } else if (planCard) {
      var total = planCard.querySelectorAll(".tasks li").length;
      var done = planCard.querySelectorAll(".tasks li.done").length;
      applyPlanCardProgress(planCard, planKey, done, total, nextDone);
    }

    // Coalesce rapid-fire clicks on the same plan into minimal keepalive POSTs (1 RTT for 1 click, 2 RTTs max for 10 rapid clicks!)
    var batchMap = planPendingBatches.get(planKey);
    if (!batchMap) {
      batchMap = new Map();
      planPendingBatches.set(planKey, batchMap);
    }
    var lineNum = Number(lineInput ? lineInput.value : "-1");
    var existingReq = batchMap.get(lineNum);
    var csrfInput = form.querySelector('input[name="csrf"]');
    batchMap.set(lineNum, {
      csrf: csrfInput ? csrfInput.value : "",
      kind: kind,
      subject: subject,
      line: lineNum,
      text: textInput ? textInput.value : "",
      checked: nextDone,
      expectedUpdatedAt: revInput ? revInput.value : "",
      prevDone: existingReq ? existingReq.prevDone : prevDone,
      li: li,
      tick: tick,
      checkedInput: checkedInput,
      planCard: planCard,
      overviewBox: overviewBox
    });

    // Mark overview & plans cache dirty so navigating between them reflects fresh state
    markRoutesStale(["/panel", "/panel/plans"]);
    var currentCache = fragmentCache.get(location.pathname + location.search);
    if (currentCache) currentCache.locallyMutated = true;
    snapshotCurrentIntoCache();

    flushPlanBatch(planKey);
  }

  function flushPlanBatch(planKey) {
    if (planInFlight.has(planKey)) return;
    var batchMap = planPendingBatches.get(planKey);
    if (!batchMap || batchMap.size === 0) return;
    var items = [];
    batchMap.forEach(function (v) { items.push(v); });
    batchMap.clear();
    planInFlight.add(planKey);

    var first = items[0];
    var payload = new FormData();
    payload.set("csrf", first.csrf);
    payload.set("kind", first.kind);
    payload.set("subject", first.subject);
    var latestRev = planRevisions.get(planKey) || first.expectedUpdatedAt;
    if (latestRev) payload.set("expectedUpdatedAt", latestRev);
    if (items.length === 1) {
      payload.set("line", String(first.line));
      payload.set("text", first.text);
      payload.set("checked", first.checked ? "1" : "0");
    } else {
      payload.set("batch", JSON.stringify(items.map(function (it) {
        return { line: it.line, text: it.text, checked: it.checked };
      })));
    }

    fetch("/panel/plans/toggle", {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) {
        return res.json().then(function (data) { return { status: res.status, data: data }; });
      })
      .then(function (res) {
        var data = res.data;
        if (data && data.updatedAt) {
          planRevisions.set(planKey, data.updatedAt);
          document.querySelectorAll('[data-plan-key="' + planKey.replace(/"/g, '\\\\"') + '"] input[name="expectedUpdatedAt"], [data-overview-plan][data-plan-key="' + planKey.replace(/"/g, '\\\\"') + '"] input[name="expectedUpdatedAt"]').forEach(function (inp) {
            inp.value = data.updatedAt;
          });
          var entry = plansByKey.get(planKey);
          if (entry) entry.updatedAt = data.updatedAt;
        }
        if (!data || !data.ok) throw new Error((data && data.reason) || "save_failed");
        planInFlight.delete(planKey);
        var queued = planPendingBatches.get(planKey);
        if (queued && queued.size > 0) {
          flushPlanBatch(planKey);
          return;
        }
        if (first.planCard && typeof data.done === "number" && typeof data.total === "number") {
          applyPlanCardProgress(first.planCard, planKey, data.done, data.total, false);
        }
        snapshotCurrentIntoCache();
        refreshRouteQuietly(first.overviewBox ? "/panel/plans" : "/panel");
      })
      .catch(function () {
        planInFlight.delete(planKey);
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          it.li.classList.toggle("done", it.prevDone);
          it.tick.setAttribute("aria-pressed", String(it.prevDone));
          if (it.checkedInput) it.checkedInput.value = it.prevDone ? "0" : "1";
        }
        if (first.planCard) {
          applyPlanCardProgress(first.planCard, planKey, first.planCard.querySelectorAll(".tasks li.done").length, first.planCard.querySelectorAll(".tasks li").length, false);
        } else if (first.overviewBox) {
          var rt = Number(first.overviewBox.getAttribute("data-total") || "0");
          var rd = Number(first.overviewBox.getAttribute("data-done") || "0");
          for (var j = 0; j < items.length; j++) rd += items[j].prevDone ? 1 : -1;
          rd = Math.max(0, Math.min(rt, rd));
          first.overviewBox.setAttribute("data-done", String(rd));
          var mt = first.overviewBox.querySelector("[data-plan-meter-ratio]");
          var mb = first.overviewBox.querySelector(".plan-meter .progress > span");
          if (mt) mt.textContent = rd + "/" + rt;
          if (mb && rt > 0) mb.style.width = ((rd / rt) * 100) + "%";
        }
        showToast("Couldn't save plan change. Try again.", { tone: "error" });
        var queued = planPendingBatches.get(planKey);
        if (queued && queued.size > 0) flushPlanBatch(planKey);
      });
  }

  // --- Optimistic Briefs read/unread/all --------------------------------------------
  function setBriefCardState(card, isRead) {
    var id = card.getAttribute("data-brief-id") || "";
    var csrf = card.getAttribute("data-csrf") || "";
    card.classList.toggle("is-read", isRead);
    var details = card.querySelector("details");
    if (details) {
      if (isRead) details.removeAttribute("open");
      else details.setAttribute("open", "");
    }
    var actions = card.querySelector(".brief-actions");
    if (actions) {
      actions.innerHTML = isRead
        ? '<span class="muted small">Read just now</span><form method="post" action="/panel/briefs/unread" style="margin:0"><input type="hidden" name="csrf" value="' + escHtml(csrf) + '"><input type="hidden" name="id" value="' + escHtml(id) + '"><button type="submit" class="secondary sm">Mark unread</button></form>'
        : '<form method="post" action="/panel/briefs/read" style="margin:0"><input type="hidden" name="csrf" value="' + escHtml(csrf) + '"><input type="hidden" name="id" value="' + escHtml(id) + '"><button type="submit" class="secondary sm">' + ICONS.check + "Mark read</button></form>";
    }
    var targetList = document.querySelector(isRead ? "[data-briefs-read-list]" : "[data-briefs-unread-list]");
    if (targetList) targetList.insertBefore(card, targetList.firstChild);
    syncBriefSectionCounts();
  }

  function syncBriefSectionCounts() {
    var unreadWrap = document.querySelector("[data-briefs-unread]");
    var readWrap = document.querySelector("[data-briefs-read]");
    var unreadList = document.querySelector("[data-briefs-unread-list]");
    var readList = document.querySelector("[data-briefs-read-list]");
    var unreadCountEl = document.querySelector("[data-briefs-unread-count]");
    var uCount = unreadList ? unreadList.querySelectorAll("article.brief").length : 0;
    var rCount = readList ? readList.querySelectorAll("article.brief").length : 0;
    if (unreadCountEl) unreadCountEl.textContent = String(uCount);
    if (unreadWrap) unreadWrap.hidden = uCount === 0;
    if (readWrap) readWrap.hidden = rCount === 0;
  }

  function handleBriefSubmitOptimistic(form, action) {
    var markRead = action === "/panel/briefs/read";
    var isAll = Boolean(form.querySelector('input[name="all"]'));
    var payload = new FormData(form);
    var movedCards = [];

    if (isAll && markRead) {
      var list = document.querySelectorAll("[data-briefs-unread-list] article.brief");
      list.forEach(function (c) { movedCards.push(c); setBriefCardState(c, true); });
      showToast(movedCards.length ? "Marked " + movedCards.length + " read." : "All caught up.");
    } else {
      var card = form.closest("article.brief");
      if (card) {
        movedCards.push(card);
        setBriefCardState(card, markRead);
        showToast(markRead ? "Marked read." : "Marked unread.", markRead ? {
          actionLabel: "Undo",
          onAction: function () {
            var undoBtn = card.querySelector('form[action="/panel/briefs/unread"] button[type="submit"]');
            if (undoBtn && undoBtn.form) handleBriefSubmitOptimistic(undoBtn.form, "/panel/briefs/unread");
          }
        } : undefined);
      }
    }

    markRoutesStale(["/panel", "/panel/briefs"]);
    snapshotCurrentIntoCache();

    fetch(action, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
      .then(function () { refreshRouteQuietly("/panel"); })
      .catch(function () {
        movedCards.forEach(function (c) { setBriefCardState(c, !markRead); });
        showToast("Couldn't update brief. Try again.", { tone: "error" });
      });
  }

  // --- Optimistic Unit item move (/panel/label) -------------------------------------
  function handleUnitMoveOptimistic(select) {
    var form = select.form;
    var li = select.closest("li");
    if (!form || !li) return;
    var bucket = select.value;
    var label = (select.options[select.selectedIndex] && select.options[select.selectedIndex].textContent) || bucket;
    var fromCard = li.closest("[data-bucket-card]");
    var fromList = li.parentNode;
    var nextSibling = li.nextSibling;
    var targetCard = document.querySelector('[data-bucket-card="' + bucket.replace(/"/g, '\\\\"') + '"]');
    var payload = new FormData(form);

    var adjustCount = function (card, delta) {
      if (!card) return;
      var cnt = card.querySelector("[data-bucket-count]");
      if (cnt) {
        var nextVal = Math.max(0, Number(cnt.textContent || "0") + delta);
        cnt.textContent = String(nextVal);
        if (card.getAttribute("data-bucket-card") === "__unlabeled" && nextVal === 0) card.hidden = true;
      }
    };

    if (targetCard && targetCard !== fromCard) {
      var targetUl = targetCard.querySelector("ul.list");
      if (targetUl) {
        targetUl.insertBefore(li, targetUl.firstChild);
        adjustCount(fromCard, -1);
        adjustCount(targetCard, 1);
      }
    } else if (!targetCard) {
      li.hidden = true;
      adjustCount(fromCard, -1);
    }

    showToast("Moved to " + label + ".");
    markRoutesStale(["/panel", "/panel/units", location.pathname]);
    snapshotCurrentIntoCache();

    fetch("/panel/label", {
      method: "POST",
      credentials: "same-origin",
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || !data.ok) throw new Error("move_failed");
      })
      .catch(function () {
        li.hidden = false;
        if (fromList) fromList.insertBefore(li, nextSibling);
        if (fromCard) { fromCard.hidden = false; adjustCount(fromCard, 1); }
        if (targetCard && targetCard !== fromCard) adjustCount(targetCard, -1);
        showToast("Couldn't move that item.", { tone: "error" });
      });
  }

  // --- Optimistic Memory mutations + live ranked search -----------------------------
  function reconcileMemoryDom(data) {
    if (!data) return;
    var stores = document.querySelector("[data-mem-stores]");
    if (stores && typeof data.storesHtml === "string") stores.innerHTML = data.storesHtml;
    var side = document.querySelector("[data-mem-side], aside.mem-changes");
    if (side && typeof data.sideHtml === "string") side.outerHTML = data.sideHtml;
    var summary = document.querySelector("[data-mem-summary]");
    if (summary && typeof data.total === "number") {
      summary.innerHTML = data.total + " entr" + (data.total === 1 ? "y" : "ies") +
        (data.stale ? ' \u00b7 <span class="mem-stale-count">' + data.stale + " may be stale</span>" : "");
    }
    markRoutesStale(["/panel", "/panel/memory", "/panel/activity"]);
    snapshotCurrentIntoCache();
  }

  function handleMemorySubmitOptimistic(form, action, submitter) {
    var payload = new FormData(form);
    if (submitter && submitter.name) payload.set(submitter.name, submitter.value);
    var op = String(payload.get("op") || "");

    // 0ms optimistic visual updates
    var undoRow = null;
    if (action === "/panel/memory/undo") {
      undoRow = form.closest(".mem-change");
      if (undoRow) undoRow.classList.add("is-pending");
      if (submitter) submitter.textContent = "Undoing\u2026";
    } else if (op === "add") {
      var input = form.querySelector('input[name="content"]');
      var text = input ? input.value.trim() : "";
      if (!text) return;
      var card = form.closest(".mem-card");
      if (card) {
        var ul = card.querySelector("ul.mem-list");
        if (!ul) {
          ul = document.createElement("ul");
          ul.className = "mem-list";
          var emptyEl = card.querySelector(".empty, .mem-none");
          if (emptyEl) emptyEl.replaceWith(ul);
          else form.parentNode.insertBefore(ul, form);
        }
        var tmpLi = document.createElement("li");
        tmpLi.className = "mem-entry u-enter";
        tmpLi.innerHTML = '<span class="mem-row"><span class="mem-main"><span class="mem-text">' + escHtml(text) + '</span><span class="mem-chips"><span class="mem-chip">Saving\u2026</span></span></span></span>';
        ul.appendChild(tmpLi);
        var cnt = card.querySelector(".mem-count");
        if (cnt) cnt.textContent = String(Number(cnt.textContent || "0") + 1);
      }
      if (input) { input.value = ""; input.focus(); }
    } else if (op === "remove") {
      var entryLi = form.closest("li.mem-entry");
      var cardR = form.closest(".mem-card");
      if (entryLi) entryLi.hidden = true;
      if (cardR) {
        var cntR = cardR.querySelector(".mem-count");
        if (cntR) cntR.textContent = String(Math.max(0, Number(cntR.textContent || "0") - 1));
      }
    } else if (op === "edit") {
      var detailsE = form.closest("details");
      var ta = form.querySelector("textarea");
      var txt = detailsE && detailsE.querySelector(".mem-text");
      if (txt && ta) txt.textContent = ta.value.trim();
      if (detailsE) detailsE.removeAttribute("open");
    } else if (op === "confirm") {
      var entryC = form.closest("li.mem-entry");
      var detailsC = form.closest("details");
      if (entryC) {
        entryC.classList.remove("is-stale");
        var staleNote = entryC.querySelector(".mem-stale");
        if (staleNote) staleNote.remove();
      }
      if (detailsC) detailsC.removeAttribute("open");
    }

    fetch(action, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
      .then(function (res) {
        if (!res.data || !res.data.ok) {
          throw new Error((res.data && res.data.error) || "Memory could not be saved.");
        }
        reconcileMemoryDom(res.data);
        showToast(res.data.message || "Saved.");
        refreshRouteQuietly("/panel");
      })
      .catch(function (err) {
        if (undoRow) undoRow.classList.remove("is-pending");
        showToast((err && err.message) || "Memory could not be saved.", { tone: "error" });
        // Re-fetch authoritative memory page on conflict/failure
        softNavigate("/panel/memory", false, { force: true });
      });
  }

  // --- Optimistic Notifications & Sync Now ------------------------------------------
  function handleNotifySubmitOptimistic(form, action, submitter) {
    var payload = new FormData(form);
    var origLabel = submitter ? submitter.textContent : "";
    if (submitter) {
      submitter.setAttribute("aria-busy", "true");
      submitter.disabled = true;
      var act = payload.get("action");
      if (act === "test") submitter.textContent = "Sending\u2026";
      else if (act === "remove") submitter.textContent = "Removing\u2026";
      else submitter.textContent = "Saving\u2026";
    }
    fetch(action, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
      .then(function (res) {
        if (submitter) { submitter.disabled = false; submitter.removeAttribute("aria-busy"); submitter.textContent = origLabel; }
        if (!res.data || !res.data.ok) throw new Error((res.data && res.data.error) || "Could not save.");
        showToast(res.data.message || "Saved.");
        markRoutesStale(["/panel/notifications"]);
        if (action !== "/panel/notifications/prefs" && payload.get("action") !== "test") {
          softNavigate("/panel/notifications", false, { force: true });
        }
      })
      .catch(function (err) {
        if (submitter) { submitter.disabled = false; submitter.removeAttribute("aria-busy"); submitter.textContent = origLabel; }
        showToast((err && err.message) || "Something went wrong.", { tone: "error" });
      });
  }

  function handleSyncNowOptimistic(form, submitter) {
    var payload = new FormData(form);
    if (submitter) {
      submitter.classList.add("is-spinning");
      submitter.disabled = true;
      submitter.setAttribute("aria-busy", "true");
    }
    fetch("/settings/sync-now", {
      method: "POST",
      credentials: "same-origin",
      headers: { "x-unicorn-ajax": "1", accept: "application/json" },
      body: payload
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (submitter) { submitter.classList.remove("is-spinning"); submitter.disabled = false; submitter.removeAttribute("aria-busy"); }
        if (!data || !data.ok) throw new Error((data && data.error) || "Sync failed.");
        showToast("Synced.", { tone: "success" });
        clearWarm();
        if (isPreloadMode()) {
          startPreload(true).then(function () {
            if (isSoftPath(location.pathname)) softNavigate(location.href, false, { silent: true });
          });
        } else if (isSoftPath(location.pathname)) {
          softNavigate(location.href, false, { force: true });
        }
      })
      .catch(function (err) {
        if (submitter) { submitter.classList.remove("is-spinning"); submitter.disabled = false; submitter.removeAttribute("aria-busy"); }
        showToast((err && err.message) || "Sync failed.", { tone: "error" });
      });
  }

  // --- Instant client-side filters on Deadlines, Changes & Activity -----------------
  function applyDueClientFilter(toolbar) {
    var days = Number(toolbar.getAttribute("data-active-days") || "30");
    var course = toolbar.getAttribute("data-active-course") || "";
    var board = document.querySelector("[data-due-board]");
    var emptyCard = document.querySelector("[data-due-empty]");
    if (!board) return;
    var totalShown = 0;
    board.querySelectorAll(".lane").forEach(function (lane) {
      var laneShown = 0;
      lane.querySelectorAll(".task-card").forEach(function (card) {
        var cCourse = card.getAttribute("data-course") || "";
        var hDays = Number(card.getAttribute("data-horizon-days") || "0");
        var show = (!course || cCourse === course) && hDays <= days;
        card.hidden = !show;
        if (show) laneShown++;
      });
      var countEl = lane.querySelector(".lane-head .count");
      if (countEl) countEl.textContent = String(laneShown);
      var emptyLane = lane.querySelector(".lane-empty");
      if (emptyLane) emptyLane.hidden = laneShown > 0;
      if (lane.getAttribute("data-lane") === "overdue") lane.hidden = laneShown === 0;
      totalShown += laneShown;
    });
    board.hidden = totalShown === 0;
    if (emptyCard) {
      emptyCard.hidden = totalShown > 0;
      var p = emptyCard.querySelector("p");
      if (p) p.textContent = "Nothing due in the next " + days + " days.";
    }
    var ics = document.querySelector("[data-ics-link]");
    if (ics) ics.setAttribute("href", "/panel/due.ics" + (course ? "?course=" + encodeURIComponent(course) : ""));
  }

  function applyChangesClientFilter(toolbar) {
    var activeType = toolbar.getAttribute("data-active-type") || "";
    var activeCourse = toolbar.getAttribute("data-active-course") || "";
    var rows = document.querySelectorAll(".changes > li");
    var qInput = document.querySelector(".quick-filter");
    var q = qInput ? (qInput.value || "").trim().toLowerCase() : "";
    var shown = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var rType = row.getAttribute("data-change-type") || "";
      var rCourse = row.getAttribute("data-course") || "";
      var facetMatch = (!activeType || rType === activeType) && (!activeCourse || rCourse === activeCourse);
      row.setAttribute("data-facet-hidden", facetMatch ? "0" : "1");
      if (row.__ft === undefined) row.__ft = (row.textContent || "").toLowerCase();
      var match = facetMatch && (!q || row.__ft.indexOf(q) !== -1);
      row.hidden = !match;
      if (match) shown++;
    }
    document.querySelectorAll(".feed-day").forEach(function (grp) {
      grp.hidden = !grp.querySelector(".changes > li:not([hidden])");
    });
    var emptyEl = document.querySelector(".filter-empty");
    if (emptyEl) emptyEl.hidden = shown > 0;
  }

  function applyActivityClientFilter(toolbar) {
    var activeKind = toolbar.getAttribute("data-active-kind") || "";
    var errorsOnly = toolbar.getAttribute("data-active-errors") === "1";
    var rows = document.querySelectorAll(".table-wrap tbody tr");
    var qInput = document.querySelector(".quick-filter");
    var q = qInput ? (qInput.value || "").trim().toLowerCase() : "";
    var shown = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var rKind = row.getAttribute("data-act-kind") || "";
      var rStatus = row.getAttribute("data-act-status") || "";
      var facetMatch = (!activeKind || rKind === activeKind) && (!errorsOnly || rStatus !== "ok");
      row.setAttribute("data-facet-hidden", facetMatch ? "0" : "1");
      if (row.__ft === undefined) row.__ft = (row.textContent || "").toLowerCase();
      var match = facetMatch && (!q || row.__ft.indexOf(q) !== -1);
      row.hidden = !match;
      if (match) shown++;
    }
    var tableWrap = document.querySelector(".table-wrap");
    var emptyEl = document.querySelector(".filter-empty");
    if (tableWrap) tableWrap.hidden = shown === 0;
    if (emptyEl) emptyEl.hidden = shown > 0;
  }

  // --- Live Search on /panel/search and /panel/memory -------------------------------
  var liveSearchTimer = null;
  var liveSearchSeq = 0;
  document.addEventListener("input", function (event) {
    var input = event.target;
    if (!input || !input.closest) return;

    var searchForm = input.closest("form[data-live-search]");
    if (searchForm && input.name === "q") {
      clearTimeout(liveSearchTimer);
      var q = input.value.trim();
      var courseEl = searchForm.querySelector('input[name="course"]');
      var course = courseEl ? courseEl.value : "";
      liveSearchTimer = setTimeout(function () {
        var seq = ++liveSearchSeq;
        var params = new URLSearchParams();
        if (q) params.set("q", q);
        if (course) params.set("course", course);
        var nextUrl = "/panel/search" + (params.toString() ? "?" + params.toString() : "");
        history.replaceState(null, "", nextUrl);
        document.title = q ? "Unicorn \u2014 " + q : "Unicorn \u2014 search";
        var slot = document.querySelector("[data-search-results]");
        if (!q) {
          if (slot) slot.innerHTML = '<p class="muted small">Matches titles and bodies across every source. Add a unit code (e.g. <code>FIT2004 exam</code>) to narrow it down.</p>';
          return;
        }
        fetch("/panel/api/search?" + params.toString(), { credentials: "same-origin" })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (seq !== liveSearchSeq || !slot) return;
            slot.innerHTML = data.ok ? data.html : '<p class="notice error" role="alert">' + escHtml(data.error || "Search failed.") + "</p>";
          })
          .catch(function () {});
      }, 150);
      return;
    }

    var memForm = input.closest("form[data-mem-search]");
    if (memForm && input.name === "q") {
      clearTimeout(liveSearchTimer);
      var mq = input.value.trim();
      var clearBtn = memForm.querySelector("[data-mem-clear]");
      if (clearBtn) clearBtn.hidden = !mq;
      liveSearchTimer = setTimeout(function () {
        var seq = ++liveSearchSeq;
        var slot = document.querySelector("[data-mem-results-slot]");
        if (!mq) {
          if (slot) slot.innerHTML = "";
          history.replaceState(null, "", "/panel/memory");
          return;
        }
        history.replaceState(null, "", "/panel/memory?q=" + encodeURIComponent(mq));
        fetch("/panel/api/memory-search?q=" + encodeURIComponent(mq), { credentials: "same-origin" })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (seq !== liveSearchSeq || !slot) return;
            slot.innerHTML = data && data.ok ? data.html : "";
          })
          .catch(function () {});
      }, 150);
    }
  });

  // --- Global delegated submit & change handlers ------------------------------------
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var action = form.getAttribute("action") || "";
    var submitter = event.submitter || form.querySelector("button[type=submit]");

    if (form.hasAttribute("data-live-search") || form.hasAttribute("data-mem-search")) {
      event.preventDefault();
      var qInput = form.querySelector('input[name="q"]');
      if (qInput) qInput.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    if (form.classList && form.classList.contains("side-search")) {
      var sq = form.querySelector('input[name="q"]');
      if (sq) {
        event.preventDefault();
        var term = sq.value.trim();
        softNavigate("/panel/search" + (term ? "?q=" + encodeURIComponent(term) : ""), true);
        return;
      }
    }
    if (typeof fetch !== "function") return;

    if (action === "/panel/plans/toggle") {
      event.preventDefault();
      handlePlanToggleOptimistic(form);
      return;
    }
    if (action === "/panel/briefs/read" || action === "/panel/briefs/unread") {
      event.preventDefault();
      handleBriefSubmitOptimistic(form, action);
      return;
    }
    if (action === "/panel/memory/undo" || /^\\/panel\\/memory\\/(user|notes|corrections)$/.test(action)) {
      event.preventDefault();
      handleMemorySubmitOptimistic(form, action, submitter);
      return;
    }
    if (action === "/panel/notifications/prefs" || action === "/panel/notifications/channel" || action === "/panel/notifications/push/remove") {
      event.preventDefault();
      handleNotifySubmitOptimistic(form, action, submitter);
      return;
    }
    if (action === "/settings/sync-now") {
      event.preventDefault();
      handleSyncNowOptimistic(form, submitter);
      return;
    }
  });

  document.addEventListener("change", function (event) {
    var el = event.target;
    if (el && el.matches && el.matches(".move select")) {
      handleUnitMoveOptimistic(el);
    }
  });

  // --- Global delegated click handlers (Ask menu, Copy, Plan rows, Filters, Rows) ---
  document.addEventListener("click", function (event) {
    // Close open ask menus on outside click or item click
    document.querySelectorAll("details.ask[open]").forEach(function (menu) {
      var item = event.target && event.target.closest ? event.target.closest(".ask-menu a") : null;
      if (!menu.contains(event.target) || (item && menu.contains(item))) menu.removeAttribute("open");
    });

    // Clicking the Cmd+K hint opens the command palette
    var openCmd = event.target && event.target.closest ? event.target.closest("[data-open-cmd]") : null;
    if (openCmd) {
      event.preventDefault();
      openCommandPalette();
      return;
    }

    // Clear memory search
    var memClear = event.target && event.target.closest ? event.target.closest("[data-mem-clear]") : null;
    if (memClear) {
      var mf = memClear.closest("form");
      var mi = mf && mf.querySelector('input[name="q"]');
      if (mi) { mi.value = ""; mi.focus(); }
      memClear.hidden = true;
      var slot = document.querySelector("[data-mem-results-slot]");
      if (slot) slot.innerHTML = "";
      history.replaceState(null, "", "/panel/memory");
      return;
    }

    // Memory cancel button (delegated so it survives soft-nav & AJAX reconcile)
    var memCancel = event.target && event.target.closest ? event.target.closest("[data-mem-cancel]") : null;
    if (memCancel) {
      var det = memCancel.closest("details");
      var ta = det && det.querySelector("textarea");
      if (ta) ta.value = ta.defaultValue;
      if (det) det.removeAttribute("open");
      return;
    }

    // Contextual copy button (better-ui icon swap, double-click safe + fallback + live region)
    var copyBtn = event.target && event.target.closest ? event.target.closest("[data-copy]") : null;
    if (copyBtn) {
      var val = copyBtn.getAttribute("data-copy") || "";
      if (copyBtn.__origHtml === undefined) copyBtn.__origHtml = copyBtn.innerHTML;
      clearTimeout(copyBtn.__copyTimer);
      var copyPromise = (navigator.clipboard && navigator.clipboard.writeText)
        ? navigator.clipboard.writeText(val)
        : new Promise(function (resolve, reject) {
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
      copyPromise.then(function () {
        copyBtn.classList.add("is-copied");
        var lbl = copyBtn.querySelector("span");
        if (lbl) {
          var svg = copyBtn.querySelector("svg");
          if (svg) svg.outerHTML = ICONS.check;
          lbl.textContent = "Copied";
        } else {
          copyBtn.innerHTML = ICONS.check;
        }
        if (hasDom()) {
          var live = document.getElementById("u-copy-live");
          if (!live) {
            live = document.createElement("span");
            live.id = "u-copy-live";
            live.className = "sr-only";
            live.setAttribute("role", "status");
            live.setAttribute("aria-live", "polite");
            document.body.appendChild(live);
          }
          live.textContent = "";
          setTimeout(function () { if (live) live.textContent = "Copied to clipboard."; }, 20);
        }
        copyBtn.__copyTimer = setTimeout(function () {
          copyBtn.classList.remove("is-copied");
          copyBtn.innerHTML = copyBtn.__origHtml;
        }, 1500);
      }).catch(function () {});
      return;
    }

    // Clicking anywhere on a plan task row (outside links/buttons) ticks it in 0ms
    var taskForm = event.target && event.target.closest ? event.target.closest('.tasks form[action="/panel/plans/toggle"]') : null;
    if (taskForm && !event.target.closest("a, button")) {
      event.preventDefault();
      handlePlanToggleOptimistic(taskForm);
      return;
    }

    // Clickable linked table rows (e.g. Units table)
    var linkedRow = event.target && event.target.closest ? event.target.closest("tr.linked[data-href]") : null;
    if (linkedRow && !event.target.closest("a, button, select, input, details")) {
      var rowHref = linkedRow.getAttribute("data-href");
      if (rowHref) softNavigate(rowHref, true);
      return;
    }

    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    // 0ms Plans sidebar & week switching
    var planSwitch = event.target && event.target.closest ? event.target.closest("a[data-plan-switch]") : null;
    if (planSwitch && plansState) {
      var key = planSwitch.getAttribute("data-plan-switch") || "";
      var sep = key.indexOf(":");
      if (sep > 0 && switchPlanView(key.slice(0, sep), key.slice(sep + 1), 0, true)) {
        event.preventDefault();
        return;
      }
    }
    var weekBtn = event.target && event.target.closest ? event.target.closest("a[data-plan-week]") : null;
    if (weekBtn && plansState) {
      var w = weekBtn.getAttribute("data-plan-week");
      var d = Number(weekBtn.getAttribute("data-plan-dir") || "0");
      if (w && switchPlanView("weekly", w, d, true)) {
        event.preventDefault();
        return;
      }
    }

    // 0ms client-side filter pills on Deadlines, Changes & Activity
    var filterLink = event.target && event.target.closest ? event.target.closest(".toolbar[data-client-filter] .filters a") : null;
    if (filterLink) {
      var toolbar = filterLink.closest(".toolbar[data-client-filter]");
      var kind = toolbar.getAttribute("data-client-filter");
      var group = filterLink.closest(".filters");
      if (kind === "due") {
        event.preventDefault();
        if (filterLink.hasAttribute("data-filter-days")) {
          toolbar.setAttribute("data-active-days", filterLink.getAttribute("data-filter-days"));
        } else if (filterLink.hasAttribute("data-filter-course")) {
          toolbar.setAttribute("data-active-course", filterLink.getAttribute("data-filter-course"));
        }
        group.querySelectorAll("a").forEach(function (a) { a.setAttribute("aria-current", String(a === filterLink)); });
        syncSegmentedGroup(group, true);
        applyDueClientFilter(toolbar);
        var du = new URL("/panel/due", location.href);
        var ad = toolbar.getAttribute("data-active-days");
        var ac = toolbar.getAttribute("data-active-course");
        if (ad && ad !== "30") du.searchParams.set("days", ad);
        if (ac) du.searchParams.set("course", ac);
        history.replaceState(null, "", du.pathname + du.search);
        return;
      }
      if (kind === "changes" && toolbar.getAttribute("data-filter-complete") === "1") {
        event.preventDefault();
        if (filterLink.hasAttribute("data-filter-type")) {
          toolbar.setAttribute("data-active-type", filterLink.getAttribute("data-filter-type"));
        } else if (filterLink.hasAttribute("data-filter-course")) {
          toolbar.setAttribute("data-active-course", filterLink.getAttribute("data-filter-course"));
        }
        group.querySelectorAll("a").forEach(function (a) { a.setAttribute("aria-current", String(a === filterLink)); });
        syncSegmentedGroup(group, true);
        applyChangesClientFilter(toolbar);
        var cu = new URL("/panel/changes", location.href);
        var ct = toolbar.getAttribute("data-active-type");
        var cc = toolbar.getAttribute("data-active-course");
        if (ct) cu.searchParams.set("type", ct);
        if (cc) cu.searchParams.set("course", cc);
        history.replaceState(null, "", cu.pathname + cu.search);
        return;
      }
      if (kind === "activity" && toolbar.getAttribute("data-filter-complete") === "1") {
        event.preventDefault();
        if (filterLink.hasAttribute("data-filter-kind")) {
          toolbar.setAttribute("data-active-kind", filterLink.getAttribute("data-filter-kind"));
          group.querySelectorAll("a").forEach(function (a) { a.setAttribute("aria-current", String(a === filterLink)); });
          syncSegmentedGroup(group, true);
        } else if (filterLink.hasAttribute("data-filter-errors")) {
          var nextErr = toolbar.getAttribute("data-active-errors") === "1" ? "0" : "1";
          toolbar.setAttribute("data-active-errors", nextErr);
          filterLink.setAttribute("aria-current", String(nextErr === "1"));
          syncSegmentedGroup(group, true);
        }
        applyActivityClientFilter(toolbar);
        var au = new URL("/panel/activity", location.href);
        var ak = toolbar.getAttribute("data-active-kind");
        var ae = toolbar.getAttribute("data-active-errors") === "1";
        if (ak) au.searchParams.set("kind", ak);
        if (ae) au.searchParams.set("status", "error");
        history.replaceState(null, "", au.pathname + au.search);
        return;
      }
      // Even when a server slice is needed (partial list), slide the pill thumb immediately for 0ms visual feedback.
      if (group && !filterLink.hasAttribute("data-filter-errors")) {
        group.querySelectorAll("a").forEach(function (a) { a.setAttribute("aria-current", String(a === filterLink)); });
        syncSegmentedGroup(group, true);
      }
    }

    // Soft navigation for all /panel/* links
    var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!link || link.target || link.hasAttribute("download") || link.hasAttribute("data-no-soft")) return;
    var target;
    try { target = new URL(link.href, location.href); } catch (_) { return; }
    if (target.origin !== location.origin || !isSoftPath(target.pathname)) return;
    if (target.pathname === location.pathname && target.search === location.search && target.hash) return;
    event.preventDefault();
    softNavigate(target.href, true);
  });

  // Memory entry details auto-focus + Escape/Cmd+Enter (delegated)
  document.addEventListener("toggle", function (event) {
    var entry = event.target;
    if (!entry || !entry.matches || !entry.matches(".mem-entry details") || !entry.open) return;
    document.querySelectorAll(".mem-entry details[open]").forEach(function (other) {
      if (other !== entry) other.removeAttribute("open");
    });
    var box = entry.querySelector("textarea");
    if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }, true);

  document.addEventListener("keydown", function (event) {
    var openCmd = event.target && event.target.closest ? event.target.closest("[data-open-cmd]") : null;
    if (openCmd && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      openCommandPalette();
      return;
    }
    var box = event.target;
    if (box && box.matches && box.matches(".mem-edit textarea")) {
      if (event.key === "Escape") { box.value = box.defaultValue; var d = box.closest("details"); if (d) d.removeAttribute("open"); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        var saveBtn = box.form && box.form.querySelector('[value="edit"]');
        if (saveBtn) saveBtn.click();
      }
      return;
    }
    if (event.key === "Escape") {
      document.querySelectorAll("details.ask[open]").forEach(function (menu) { menu.removeAttribute("open"); });
      closeOverlay();
    }
  });

  // --- Soft navigation engine (0ms SWR in single-tenant, live-verified in hosted) ---
  var navSeq = 0;
  function initView(root) {
    localizeTimes(root);
    initSegmentedControls(root);
    loadPlansStateFromDom();
    if (typeof window.__unicornInitBoard === "function") window.__unicornInitBoard();
  }

  function applySwappedContent(curMain, payload, finalUrl, targetHash, push, animate) {
    var nextClass = payload.mainClass || "main";
    var nextActive = payload.active || finalUrl.pathname;
    var useVt = !isPreloadMode() && !reducedMotion && typeof document.startViewTransition === "function";

    var swap = function () {
      curMain.className = nextClass + (useVt ? " is-soft-nav" : "");
      if (curMain.setAttribute) {
        if (payload.scope) curMain.setAttribute("data-session-scope", payload.scope);
        curMain.setAttribute("data-active", nextActive);
      }
      curMain.innerHTML = payload.innerHtml;
      if (payload.title) document.title = payload.title;
      syncNav(finalUrl.pathname, false);
      if (curMain.querySelectorAll) {
        curMain.querySelectorAll("script").forEach(function (oldScript) {
          if (oldScript.hasAttribute("data-shell") || oldScript.type === "speculationrules" || oldScript.type === "application/json") return;
          var fresh = document.createElement("script");
          if (oldScript.type) fresh.type = oldScript.type;
          fresh.textContent = oldScript.textContent;
          oldScript.replaceWith(fresh);
        });
      }
      if (push) history.pushState({ soft: 1 }, "", finalUrl.pathname + finalUrl.search + (targetHash || ""));
      cleanFlash(location.href);
      if (targetHash) {
        var anchor = document.getElementById(targetHash.slice(1));
        if (anchor && anchor.scrollIntoView) anchor.scrollIntoView();
      } else {
        window.scrollTo(0, 0);
      }
      initView(curMain);
      if (animate && !useVt && !reducedMotion && curMain.querySelector) {
        var inner = curMain.querySelector(".inner");
        if (inner) {
          inner.classList.remove("u-enter");
          void inner.offsetWidth;
          inner.classList.add("u-enter");
        }
      }
      var focusEl = curMain.querySelector ? curMain.querySelector("[autofocus]") : null;
      if (focusEl && focusEl.focus) focusEl.focus();
    };

    if (useVt) {
      curMain.classList.add("is-soft-nav");
      var vt = document.startViewTransition(swap);
      if (vt && vt.finished) {
        vt.finished.finally(function () { curMain.classList.remove("is-soft-nav"); });
      } else {
        curMain.classList.remove("is-soft-nav");
      }
    } else {
      swap();
    }
  }

  function resolvePagePayload(page, target) {
    if (page.kind === "fragment") {
      return {
        finalUrl: new URL(page.url || target.href, location.href),
        title: page.title,
        active: page.active,
        mainClass: page.mainClass,
        innerHtml: page.innerHtml,
        scope: page.scope
      };
    }
    var doc = new DOMParser().parseFromString(page.html, "text/html");
    var nextMain = doc.querySelector("main.main");
    if (!nextMain) return null;
    return {
      finalUrl: new URL(page.url || target.href, location.href),
      title: doc.title || "",
      active: (nextMain.getAttribute && nextMain.getAttribute("data-active")) || target.pathname,
      mainClass: nextMain.className || "main",
      innerHtml: nextMain.innerHTML,
      scope: page.scope || (nextMain.getAttribute && nextMain.getAttribute("data-session-scope")) || ""
    };
  }

  function softNavigate(href, push, opts) {
    opts = opts || {};
    var seq = ++navSeq;
    var navEpoch = authEpoch;
    var target = new URL(href, location.href);
    var key = target.pathname + target.search;
    var curMain = document.querySelector("main.main");
    var curScope = (curMain && curMain.getAttribute && curMain.getAttribute("data-session-scope")) || "";

    if (!curMain) { location.assign(href); return Promise.resolve(); }
    if (push && !opts.force && !opts.silent && !target.hash && key === location.pathname + location.search) {
      if (window.scrollTo) window.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
      return Promise.resolve();
    }

    // 0ms instant swap when preloaded in single-tenant mode!
    if (isPreloadMode() && !opts.force) {
      var cached = fragmentCache.get(key) || (target.pathname === "/panel/plans" ? fragmentCache.get("/panel/plans") : null);
      if (cached && (!curScope || !cached.sessionScope || cached.sessionScope === curScope)) {
        applySwappedContent(curMain, {
          title: cached.title,
          active: cached.active,
          mainClass: cached.mainClass,
          innerHtml: cached.innerHtml,
          scope: cached.sessionScope
        }, target, target.hash, push, !opts.silent);
        // If navigating to /panel/plans?week=... or ?assignment=... using cached /panel/plans, switch immediately!
        if (target.pathname === "/panel/plans" && target.search && plansState) {
          var sp = target.searchParams;
          if (sp.get("assignment")) switchPlanView("assignment", sp.get("assignment"), 0, false);
          else if (sp.get("week")) switchPlanView("weekly", sp.get("week"), 0, false);
        }
        // Background stale-while-revalidate when older than 25s or mutated
        if (cached.stale || Date.now() - cached.fetchedAt > FRAG_STALE_MS) {
          fetchPage(key, target.pathname).then(function (page) {
            var resolved = resolvePagePayload(page, target);
            if (!resolved) return;
            if ((curScope || resolved.scope) && curScope !== resolved.scope) {
              clearAllCaches();
              location.assign(resolved.finalUrl.href);
              return;
            }
            fragmentCache.set(key, {
              title: resolved.title,
              active: resolved.active,
              mainClass: resolved.mainClass,
              sessionScope: resolved.scope,
              innerHtml: resolved.innerHtml,
              fetchedAt: Date.now(),
              stale: false
            });
          }).catch(function () {});
        }
        return Promise.resolve();
      }
    }

    // Immediate sidebar feedback + delayed top bar for cold loads
    syncNav(target.pathname, true);
    progressStart();

    return fetchPage(key, target.pathname).then(function (page) {
      progressDone();
      if (seq !== navSeq) return;
      if (navEpoch !== authEpoch) {
        clearWarm();
        location.assign(href);
        return;
      }
      var resolved = resolvePagePayload(page, target);
      if (!resolved) { location.assign(href); return; }
      var finalUrl = resolved.finalUrl;
      if (finalUrl.origin !== location.origin || !isSoftPath(finalUrl.pathname)) {
        location.assign(finalUrl.href);
        return;
      }
      if ((curScope || resolved.scope) && curScope !== resolved.scope) {
        clearAllCaches();
        location.assign(finalUrl.href);
        return;
      }
      if (isPreloadMode()) {
        fragmentCache.set(finalUrl.pathname + finalUrl.search, {
          title: resolved.title,
          active: resolved.active,
          mainClass: resolved.mainClass,
          sessionScope: resolved.scope,
          innerHtml: resolved.innerHtml,
          fetchedAt: Date.now(),
          stale: false
        });
      }
      applySwappedContent(curMain, resolved, finalUrl, target.hash, push, !opts.silent);
    }).catch(function () {
      progressDone();
      syncNav(location.pathname, false);
      if (seq === navSeq) location.assign(href);
    });
  }

  if (typeof fetch === "function" && typeof DOMParser === "function" && history.pushState) {
    window.addEventListener("popstate", function () {
      if (location.pathname === "/panel/plans" && plansState) {
        var sp = new URLSearchParams(location.search);
        if (sp.get("assignment") && switchPlanView("assignment", sp.get("assignment"), 0, false)) return;
        if (switchPlanView("weekly", sp.get("week") || plansState.currentWeek, 0, false)) return;
      }
      if (isSoftPath(location.pathname)) softNavigate(location.href, false);
      else location.reload();
    });
  }

  // --- Linear-style Cmd/Ctrl+K Command Palette & ? Keyboard Shortcuts ---------------
  var overlayEl = null;
  var overlayMode = "";
  var cmdItems = [];
  var cmdActiveIdx = 0;
  var cmdSearchTimer = null;
  var cmdSearchSeq = 0;

  var STATIC_VIEWS = [
    { group: "Go to", label: "Overview", href: "/panel", icon: "overview", keys: ["G", "O"] },
    { group: "Go to", label: "Changes", href: "/panel/changes", icon: "changes", keys: ["G", "C"] },
    { group: "Go to", label: "Deadlines", href: "/panel/due", icon: "calendar", keys: ["G", "D"] },
    { group: "Go to", label: "Grades", href: "/panel/grades", icon: "check", keys: ["G", "G"] },
    { group: "Go to", label: "Units", href: "/panel/units", icon: "units", keys: ["G", "U"] },
    { group: "Go to", label: "Briefs", href: "/panel/briefs", icon: "brief", keys: ["G", "B"] },
    { group: "Go to", label: "Plans", href: "/panel/plans", icon: "plan", keys: ["G", "P"] },
    { group: "Go to", label: "Activity", href: "/panel/activity", icon: "activity", keys: ["G", "A"] },
    { group: "Go to", label: "Memory", href: "/panel/memory", icon: "memory", keys: ["G", "M"] },
    { group: "Go to", label: "Playbooks", href: "/panel/playbooks", icon: "playbook", keys: ["G", "L"] },
    { group: "Go to", label: "Notifications", href: "/panel/notifications", icon: "bell", keys: ["G", "N"] },
    { group: "Go to", label: "Sources", href: "/settings", icon: "sources", keys: ["G", "S"], hard: true },
    { group: "Go to", label: "Connect your AI", href: "/panel/connect", icon: "connect", hard: true },
    { group: "Go to", label: "Search everything", href: "/panel/search", icon: "search", keys: ["/"] }
  ];

  function closeOverlay() {
    if (!overlayEl) return;
    var el = overlayEl;
    overlayEl = null;
    overlayMode = "";
    if (document.activeElement && el.contains(document.activeElement) && document.activeElement.blur) {
      document.activeElement.blur();
    }
    el.classList.remove("is-open");
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 160);
  }

  function buildPaletteItems(q, remoteItems) {
    var needle = q.trim().toLowerCase();
    var matches = function (text) {
      if (!needle) return true;
      var hay = String(text || "").toLowerCase();
      var parts = needle.split(/\\s+/);
      for (var i = 0; i < parts.length; i++) if (hay.indexOf(parts[i]) === -1) return false;
      return true;
    };
    var out = [];
    for (var i = 0; i < STATIC_VIEWS.length; i++) {
      var v = STATIC_VIEWS[i];
      if (matches(v.label + " " + v.href)) out.push(v);
    }
    if (paletteData) {
      (paletteData.units || []).forEach(function (u) {
        if (matches(u.code + " " + u.title)) {
          out.push({ group: "Units", label: u.code + (u.title ? " \u2014 " + u.title : ""), href: u.href, icon: "units" });
        }
      });
      (paletteData.plans || []).forEach(function (p) {
        if (matches(p.label + " " + p.course + " plan")) {
          out.push({ group: "Plans", label: (p.course ? p.course + " \u00b7 " : "") + p.label, meta: p.ratio, href: p.href, icon: "plan" });
        }
      });
      if (needle) {
        (paletteData.deadlines || []).forEach(function (d) {
          if (matches(d.title + " " + d.course)) {
            out.push({ group: "Deadlines", label: (d.course ? d.course + " \u00b7 " : "") + d.title, meta: d.due, href: d.href, external: d.external, icon: "calendar" });
          }
        });
        (paletteData.briefs || []).forEach(function (b) {
          if (matches(b.title + " " + b.kind)) {
            out.push({ group: "Briefs", label: b.title, meta: b.kind, href: b.href, icon: "brief" });
          }
        });
      }
    }
    if (remoteItems && remoteItems.length) {
      remoteItems.forEach(function (r) {
        out.push({
          group: "Search results",
          label: (r.course ? r.course + " \u00b7 " : "") + r.title,
          meta: r.due ? "due " + r.due : r.source,
          href: r.href || "/panel/search?q=" + encodeURIComponent(q),
          external: Boolean(r.external),
          icon: "search"
        });
      });
    }
    if (matches("sync now refresh")) {
      out.push({ group: "Actions", label: "Sync now", icon: "sync", run: function () {
        var f = document.querySelector('form[action="/settings/sync-now"]');
        if (f) handleSyncNowOptimistic(f, f.querySelector("button[type=submit]"));
        else softNavigate("/panel", true);
      }});
    }
    if (matches("keyboard shortcuts help")) {
      out.push({ group: "Actions", label: "Keyboard shortcuts", icon: "spark", keys: ["?"], run: function () { openShortcuts(); } });
    }
    if (needle) {
      out.push({ group: "Search", label: 'Search all items for "' + q.trim() + '"', href: "/panel/search?q=" + encodeURIComponent(q.trim()), icon: "search" });
    }
    return out.slice(0, 18);
  }

  function renderPaletteList(listEl, items) {
    cmdItems = items;
    cmdActiveIdx = items.length ? Math.min(cmdActiveIdx, items.length - 1) : 0;
    if (!items.length) {
      listEl.innerHTML = '<div class="u-cmd-empty">Nothing matches.</div>';
      return;
    }
    var html = [];
    var lastGroup = "";
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        html.push('<div class="u-cmd-group">' + escHtml(it.group) + "</div>");
      }
      var keysHtml = it.keys && it.keys.length
        ? '<span class="u-cmd-keys">' + it.keys.map(function (k) { return "<kbd>" + escHtml(k) + "</kbd>"; }).join("") + "</span>"
        : "";
      html.push(
        '<button type="button" class="u-cmd-item" data-cmd-idx="' + i + '" aria-selected="' + (i === cmdActiveIdx) + '">' +
        (ICONS[it.icon] || ICONS.search) +
        '<span class="u-cmd-label">' + escHtml(it.label) + "</span>" +
        (it.meta ? '<span class="u-cmd-meta tabular">' + escHtml(it.meta) + "</span>" : "") +
        keysHtml + "</button>"
      );
    }
    listEl.innerHTML = html.join("");
  }

  function execPaletteItem(it) {
    if (!it) return;
    closeOverlay();
    if (typeof it.run === "function") { it.run(); return; }
    if (it.external) { window.open(it.href, "_blank", "noopener"); return; }
    if (it.hard || !isSoftPath(new URL(it.href, location.href).pathname)) {
      location.assign(it.href);
      return;
    }
    softNavigate(it.href, true);
  }

  function openCommandPalette() {
    if (!hasDom()) return;
    if (overlayEl && overlayMode === "cmd") { closeOverlay(); return; }
    closeOverlay();
    if (!paletteData && isPreloadMode()) startPreload(false);
    overlayMode = "cmd";
    var wrap = document.createElement("div");
    wrap.className = "u-cmd-backdrop";
    wrap.innerHTML =
      '<div class="u-cmd-dialog" role="dialog" aria-modal="true" aria-label="Command palette">' +
        '<div class="u-cmd-head">' + ICONS.search + '<input type="search" class="u-cmd-input" placeholder="Jump to a view, unit, plan, or search\u2026" autocomplete="off"><span class="u-cmd-esc">Esc</span></div>' +
        '<div class="u-cmd-list" role="listbox"></div>' +
        '<div class="u-cmd-foot"><span><kbd>\u2191</kbd><kbd>\u2193</kbd> navigate</span><span><kbd>\u21b5</kbd> open</span><span><kbd>?</kbd> shortcuts</span></div>' +
      "</div>";
    document.body.appendChild(wrap);
    overlayEl = wrap;
    var input = wrap.querySelector(".u-cmd-input");
    var listEl = wrap.querySelector(".u-cmd-list");
    cmdActiveIdx = 0;
    renderPaletteList(listEl, buildPaletteItems("", []));

    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    raf(function () { wrap.classList.add("is-open"); input.focus(); });

    wrap.addEventListener("click", function (e) {
      if (e.target === wrap) { closeOverlay(); return; }
      var btn = e.target.closest && e.target.closest("[data-cmd-idx]");
      if (btn) execPaletteItem(cmdItems[Number(btn.getAttribute("data-cmd-idx"))]);
    });
    listEl.addEventListener("mousemove", function (e) {
      var btn = e.target.closest && e.target.closest("[data-cmd-idx]");
      if (!btn) return;
      var idx = Number(btn.getAttribute("data-cmd-idx"));
      if (idx === cmdActiveIdx) return;
      cmdActiveIdx = idx;
      listEl.querySelectorAll("[data-cmd-idx]").forEach(function (b, j) { b.setAttribute("aria-selected", String(j === cmdActiveIdx)); });
    });
    input.addEventListener("input", function () {
      var q = input.value;
      cmdActiveIdx = 0;
      renderPaletteList(listEl, buildPaletteItems(q, []));
      clearTimeout(cmdSearchTimer);
      if (q.trim().length >= 2) {
        cmdSearchTimer = setTimeout(function () {
          var seq = ++cmdSearchSeq;
          fetch("/panel/api/search?limit=6&q=" + encodeURIComponent(q.trim()), { credentials: "same-origin" })
            .then(function (r) { return r.json(); })
            .then(function (data) {
              if (seq !== cmdSearchSeq || overlayMode !== "cmd") return;
              renderPaletteList(listEl, buildPaletteItems(input.value, (data && data.items) || []));
            })
            .catch(function () {});
        }, 160);
      }
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
        e.preventDefault();
        if (!cmdItems.length) return;
        cmdActiveIdx = (cmdActiveIdx + 1) % cmdItems.length;
      } else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
        e.preventDefault();
        if (!cmdItems.length) return;
        cmdActiveIdx = (cmdActiveIdx - 1 + cmdItems.length) % cmdItems.length;
      } else if (e.key === "Enter") {
        e.preventDefault();
        execPaletteItem(cmdItems[cmdActiveIdx]);
        return;
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeOverlay();
        return;
      } else {
        return;
      }
      var activeBtn = null;
      listEl.querySelectorAll("[data-cmd-idx]").forEach(function (b, j) {
        var on = j === cmdActiveIdx;
        b.setAttribute("aria-selected", String(on));
        if (on) activeBtn = b;
      });
      if (activeBtn && activeBtn.scrollIntoView) activeBtn.scrollIntoView({ block: "nearest" });
    });
  }

  function openShortcuts() {
    if (!hasDom()) return;
    if (overlayEl && overlayMode === "kbd") { closeOverlay(); return; }
    closeOverlay();
    overlayMode = "kbd";
    var wrap = document.createElement("div");
    wrap.className = "u-cmd-backdrop";
    wrap.innerHTML =
      '<div class="u-cmd-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">' +
        '<div class="u-cmd-head">' + ICONS.spark + '<strong style="flex:1;font-size:15px">Keyboard shortcuts</strong><span class="u-cmd-esc">Esc</span></div>' +
        '<div class="u-kbd-grid">' +
          '<div class="u-kbd-col"><h3>Navigation</h3>' +
            '<div class="u-kbd-row"><span>Command palette</span><span><kbd>\u2318</kbd> <kbd>K</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Overview</span><span><kbd>G</kbd> <kbd>O</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Changes</span><span><kbd>G</kbd> <kbd>C</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Deadlines</span><span><kbd>G</kbd> <kbd>D</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Grades</span><span><kbd>G</kbd> <kbd>G</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Units</span><span><kbd>G</kbd> <kbd>U</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Briefs</span><span><kbd>G</kbd> <kbd>B</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Plans</span><span><kbd>G</kbd> <kbd>P</kbd></span></div>' +
          "</div>" +
          '<div class="u-kbd-col"><h3>More &amp; Plans</h3>' +
            '<div class="u-kbd-row"><span>Activity</span><span><kbd>G</kbd> <kbd>A</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Memory</span><span><kbd>G</kbd> <kbd>M</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Playbooks</span><span><kbd>G</kbd> <kbd>L</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Notifications</span><span><kbd>G</kbd> <kbd>N</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Previous / next week</span><span><kbd>[</kbd> <kbd>]</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Jump to this week</span><span><kbd>T</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Next / prev task</span><span><kbd>J</kbd> <kbd>K</kbd></span></div>' +
            '<div class="u-kbd-row"><span>Toggle task</span><span><kbd>X</kbd></span></div>' +
          "</div>" +
        "</div>" +
      "</div>";
    document.body.appendChild(wrap);
    overlayEl = wrap;
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    raf(function () { wrap.classList.add("is-open"); });
    wrap.addEventListener("click", function (e) { if (e.target === wrap) closeOverlay(); });
  }

  // --- Global Linear keyboard chords (Cmd+K, G+*, ?, Plans [/]/T/J/K/X) -------------
  var chordG = false;
  var chordTimer = null;
  var G_ROUTES = {
    o: "/panel", c: "/panel/changes", d: "/panel/due", g: "/panel/grades",
    u: "/panel/units", b: "/panel/briefs", p: "/panel/plans", a: "/panel/activity",
    m: "/panel/memory", l: "/panel/playbooks", n: "/panel/notifications", s: "/settings"
  };

  document.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      openCommandPalette();
      return;
    }
    if (overlayEl || isEditable(document.activeElement) || event.metaKey || event.ctrlKey || event.altKey) return;

    var key = event.key;
    if (key === "?") {
      event.preventDefault();
      openShortcuts();
      return;
    }
    if (chordG) {
      chordG = false;
      clearTimeout(chordTimer);
      var dest = G_ROUTES[key.toLowerCase()];
      if (dest) {
        event.preventDefault();
        if (isSoftPath(dest)) softNavigate(dest, true);
        else location.assign(dest);
        return;
      }
    }
    if (key === "g" || key === "G") {
      chordG = true;
      clearTimeout(chordTimer);
      chordTimer = setTimeout(function () { chordG = false; }, 750);
      return;
    }

    // Plans keyboard controls ([ ] T J K X)
    if (plansState) {
      if (key === "[" && plansState.activeKind === "weekly") {
        event.preventDefault();
        switchPlanView("weekly", shiftIsoWeek(plansState.activeSubject, -1), -1, true);
        return;
      }
      if (key === "]" && plansState.activeKind === "weekly") {
        event.preventDefault();
        switchPlanView("weekly", shiftIsoWeek(plansState.activeSubject, 1), 1, true);
        return;
      }
      if (key === "t" || key === "T") {
        event.preventDefault();
        switchPlanView("weekly", plansState.currentWeek, 0, true);
        return;
      }
      var tasks = document.querySelectorAll("[data-plan-stage] .tasks li");
      if (tasks.length && (key === "j" || key === "J" || key === "k" || key === "K")) {
        event.preventDefault();
        var delta = (key === "j" || key === "J") ? 1 : -1;
        kbdTaskIdx = kbdTaskIdx < 0 ? (delta > 0 ? 0 : tasks.length - 1) : (kbdTaskIdx + delta + tasks.length) % tasks.length;
        tasks.forEach(function (t, i) { t.classList.toggle("is-kbd-focus", i === kbdTaskIdx); });
        var curTask = tasks[kbdTaskIdx];
        if (curTask && curTask.scrollIntoView) curTask.scrollIntoView({ block: "nearest" });
        return;
      }
      if (tasks.length && kbdTaskIdx >= 0 && kbdTaskIdx < tasks.length && (key === "x" || key === "X" || key === " ")) {
        event.preventDefault();
        var f = tasks[kbdTaskIdx].querySelector('form[action="/panel/plans/toggle"]');
        if (f) handlePlanToggleOptimistic(f);
        return;
      }
    }
  });

  // --- Initial boot + idle preload --------------------------------------------------
  initView(document);
  snapshotCurrentIntoCache();
  if (hasDom() && isPreloadMode() && !saveData) {
    var schedule = window.requestIdleCallback || function (fn) { return setTimeout(fn, 140); };
    schedule(function () { startPreload(false); });
  }
})();`)}</script>`;
