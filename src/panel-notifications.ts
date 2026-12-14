// /panel/notifications (ADR-0055): pick where unicorn reaches you and what it tells you about.
// Five channels (this browser, ntfy, Telegram, Discord, email), the triggers, reminder lead
// times, quiet hours, a test button per channel, and the last messages with their status.
// Channel secrets are written once and never shown again, as on Sources.

import { ChannelConfigError, CHANNEL_IDS, validateDiscord, validateEmail, validateNtfy, validateTelegram, type ChannelId, type SecretChannelId } from "./notify/channels";
import { sendTest } from "./notify/run";
import { NotificationStore, parsePrefs, REMIND_HOURS, type ChannelSummary, type NotificationPrefs } from "./notify/store";
import { isKnownPushEndpoint } from "./notify/webpush";
import type { PanelRuntime } from "./panel";
import { PANEL_SCRIPT, PANEL_STYLE, relative, safeZone } from "./panel-kit";
import { computeCsrfToken } from "./settings";
import { escapeHtml, etagMatches, htmlResponse, panelHtmlResponse, renderPage, weakEtag } from "./ui";

export const SERVICE_WORKER_PATH = "/unicorn-sw.js";

// The service worker: shows a pushed message and opens the panel when it is tapped. Public and
// static (no secrets): it is fetched without the panel's sign-in on some browsers.
export const SERVICE_WORKER_SOURCE = `self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (error) { data = { title: "unicorn", body: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(data.title || "unicorn", {
    body: data.body || "",
    data: { url: data.url || "/panel" },
    tag: "unicorn",
    renotify: true
  }));
});
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/panel";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { if (list[i].url === url && "focus" in list[i]) return list[i].focus(); }
    return self.clients.openWindow(url);
  }));
});
`;

const SERVICE_WORKER_ETAG = weakEtag(SERVICE_WORKER_SOURCE);
const SERVICE_WORKER_LENGTH = String(new TextEncoder().encode(SERVICE_WORKER_SOURCE).byteLength);

export function serviceWorkerResponse(request?: Request): Response {
  const headers: Record<string, string> = {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, no-cache",
    etag: SERVICE_WORKER_ETAG,
    "x-content-type-options": "nosniff",
    // Lets the worker control /panel/ although it is served from the root.
    "service-worker-allowed": "/",
  };
  if (request && etagMatches(request.headers.get("if-none-match"), SERVICE_WORKER_ETAG)) {
    return new Response(null, { status: 304, headers });
  }
  headers["content-length"] = SERVICE_WORKER_LENGTH;
  if (request && request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(SERVICE_WORKER_SOURCE, { headers });
}

const NAMES: Record<ChannelId, string> = {
  webpush: "This browser",
  ntfy: "ntfy",
  telegram: "Telegram",
  discord: "Discord",
  email: "Email",
};

const BLURBS: Record<ChannelId, string> = {
  webpush: "A system notification from the panel. On iPhone and iPad, add the panel to your Home Screen first.",
  ntfy: "Push to your phone with the free ntfy app: subscribe to the same topic in the app. No account needed.",
  telegram: "A message from your own bot. Create one with @BotFather, send it /start, then paste its token and your chat id.",
  discord: "A message in a channel of your server, through a webhook (Channel settings → Integrations → Webhooks).",
  email: "Sent through Resend from a domain you verified there. Their free plan is plenty.",
};

function store(runtime: PanelRuntime): NotificationStore {
  return new NotificationStore(runtime.db, runtime.adminToken, runtime.now);
}

function back(url: URL, query: Record<string, string>, hash = ""): Response {
  const params = new URLSearchParams(query);
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/notifications?${params}${hash}`, url).toString() } });
}

export async function renderNotificationsPage(
  runtime: PanelRuntime,
  url: URL,
  request?: Request,
  sessionScope?: string,
  options?: { readOnly?: boolean; csrf?: string },
): Promise<Response> {
  const notifications = store(runtime);
  const now = runtime.now ? runtime.now() : new Date();
  const zone = safeZone(runtime.timezone);
  const [loadedPrefs, csrf, summaries, vapid, subscriptions, recent] = await Promise.all([
    notifications.prefs(),
    options?.csrf ? Promise.resolve(options.csrf) : computeCsrfToken(runtime.adminToken),
    notifications.summaries(),
    options?.readOnly || runtime.demo
      ? notifications.peekVapid()
      : notifications.vapid(url.protocol === "https:" ? url.origin : "mailto:unicorn@example.invalid"),
    notifications.subscriptions(),
    runtime.db
      .prepare("SELECT id, channel, title, status, attempts, last_error, created_at, sent_at FROM notification_outbox ORDER BY created_at DESC LIMIT 15")
      .all<{ id: string; channel: ChannelId; title: string; status: string; attempts: number; last_error: string | null; created_at: string; sent_at: string | null }>()
      .then((rows) => rows.results)
      .catch(() => []),
  ]);
  let prefs = loadedPrefs;
  if (!prefs.panelUrl && !options?.readOnly) {
    // Messages link back to the panel; remember where it lives the first time it is opened.
    prefs = { ...prefs, panelUrl: url.origin };
    const savePromise = notifications.savePrefs(prefs).catch(() => undefined);
    if (runtime.waitUntil) runtime.waitUntil(savePromise);
    else await savePromise;
  }
  const error = url.searchParams.get("error");
  const saved = url.searchParams.get("saved");
  const anyOn = summaries.some((summary) => summary.configured);
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;

  const channelCard = (summary: ChannelSummary) => {
    const id = summary.id;
    const state = summary.invalid
      ? `<span class="bind-state bad"><span class="dot bad" aria-hidden="true"></span>Re-enter</span>`
      : summary.configured
        ? `<span class="bind-state ok"><span class="dot ok" aria-hidden="true"></span>On${summary.hint ? ` · ${escapeHtml(summary.hint)}` : ""}</span>`
        : `<span class="bind-state idle"><span class="dot idle" aria-hidden="true"></span>Off</span>`;
    const actions = summary.configured
      ? `<div class="ch-actions">
          <form method="post" action="/panel/notifications/channel">${hidden}<input type="hidden" name="channel" value="${id}"><input type="hidden" name="action" value="test"><button type="submit" class="secondary sm">Send a test</button></form>
          ${id === "webpush" ? "" : `<form method="post" action="/panel/notifications/channel">${hidden}<input type="hidden" name="channel" value="${id}"><input type="hidden" name="action" value="remove"><button type="submit" class="ghost sm">Remove</button></form>`}
        </div>`
      : "";
    const fields = channelFields(id);
    const form =
      id === "webpush"
        ? `<div class="push-box" data-push data-key="${escapeHtml(vapid?.publicKey ?? "")}" data-csrf="${escapeHtml(csrf)}">
            <button type="button" class="sm" data-push-on hidden>Turn on in this browser</button>
            <button type="button" class="ghost sm" data-push-off hidden>Turn off in this browser</button>
            <p class="hint" data-push-status>Checking this browser…</p>
          </div>
          ${subscriptions.length ? `<ul class="list subs">${subscriptions.map((entry) => `<li><span class="grow">${escapeHtml(entry.label ?? "Browser")}<span class="purpose">added ${escapeHtml(relative(entry.createdAt, now))}</span></span><form method="post" action="/panel/notifications/push/remove">${hidden}<input type="hidden" name="endpoint" value="${escapeHtml(entry.endpoint)}"><button type="submit" class="ghost sm">Remove</button></form></li>`).join("")}</ul>` : ""}`
        : `<details class="ch-form"${!summary.configured && error && url.searchParams.get("channel") === id ? " open" : ""}><summary>${summary.configured ? "Change" : "Set up"}</summary>
            <form method="post" action="/panel/notifications/channel">${hidden}<input type="hidden" name="channel" value="${id}"><input type="hidden" name="action" value="save">${fields}<button type="submit">Save</button></form>
          </details>`;
    return `<section class="card ch" id="ch-${id}">
      <div class="card-head row"><div><h2>${NAMES[id]}</h2><p class="card-sub">${BLURBS[id]}</p></div>${state}</div>
      <div class="card-body">${actions}${form}</div>
    </section>`;
  };

  const check = (name: keyof NotificationPrefs, label: string, hint: string) =>
    `<label class="tg tg-switch"><span><strong>${label}</strong><span class="purpose">${hint}</span></span><input type="checkbox" class="switch" name="${name}" value="1"${prefs[name] ? " checked" : ""}></label>`;
  const hourOptions = (selected: number | null) =>
    Array.from({ length: 24 }, (_, hour) => `<option value="${hour}"${selected === hour ? " selected" : ""}>${String(hour).padStart(2, "0")}:00</option>`).join("");
  const prefsCard = `<section class="card" id="what">
      <div class="card-head"><h2>What to tell you</h2><p class="card-sub">Everything from one sync arrives as one message. Rules decide, so the same change always gets the same message. Requirement changes are the one exception: Gemini judges those.</p></div>
      <div class="card-body"><form method="post" action="/panel/notifications/prefs">${hidden}
        ${check("newDeadline", "New deadlines", "An assignment, quiz or task with a due date appears.")}
        ${check("deadlineChanged", "Moved deadlines", "A due date changes, with the old and new time.")}
        ${check("grade", "Grades", "A mark is released or changes.")}
        ${check("notice", "Staff posts", "A lecturer or tutor posts on Ed, Moodle or Canvas.")}
        ${check("syncProblem", "Sync problems", "A source stops syncing, for example when a sign-in expires.")}
        ${check("agentNote", "Notes from your agent", "Your agent replies to a message you left it, leaves you a note, or adds to one of yours.")}
        ${check("staffChange", "Requirement changes", "Gemini reads a staff post as changing what you must do. A model's reading, so it can be wrong. Needs the Gemini key in Settings.")}
        <p class="group">Remind me before an unsubmitted deadline</p>
        <div class="chips">${REMIND_HOURS.map((hours) => `<label class="chip"><input type="checkbox" name="remindHours" value="${hours}"${prefs.remindHours.includes(hours) ? " checked" : ""}><span>${hours >= 24 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} hours`}</span></label>`).join("")}</div>
        <p class="group">Quiet hours <span class="purpose">(${escapeHtml(zone)})</span></p>
        <div class="quiet">
          <label class="tg tg-quiet"><input type="checkbox" class="switch" name="quiet" value="1"${prefs.quietStart !== null ? " checked" : ""}><span>Hold messages from</span></label>
          <select name="quietStart" aria-label="Quiet hours start">${hourOptions(prefs.quietStart ?? 23)}</select>
          <span>to</span>
          <select name="quietEnd" aria-label="Quiet hours end">${hourOptions(prefs.quietEnd ?? 8)}</select>
        </div>
        <p class="hint">Held messages are sent when quiet hours end. Syncs run hourly, so a reminder can arrive up to an hour after its mark.</p>
        <button type="submit">Save</button>
      </form></div>
    </section>`;

  const statusLabel = (row: (typeof recent)[number]) =>
    row.status === "sent"
      ? `<span class="bind-state ok"><span class="dot ok" aria-hidden="true"></span>Sent</span>`
      : row.status === "failed"
        ? `<span class="bind-state bad" title="${escapeHtml(row.last_error ?? "")}"><span class="dot bad" aria-hidden="true"></span>Failed</span>`
        : `<span class="bind-state idle" title="${escapeHtml(row.last_error ?? "")}"><span class="dot idle" aria-hidden="true"></span>${row.attempts ? "Retrying" : "Queued"}</span>`;
  const recentCard = `<section class="card">
      <div class="card-head"><h2>Recent messages</h2></div>
      <div class="card-body">${
        recent.length
          ? `<ul class="list">${recent.map((row) => `<li><span class="grow"><span class="truncate">${escapeHtml(row.title)}</span><span class="purpose">${NAMES[row.channel] ?? escapeHtml(row.channel)} · ${escapeHtml(relative(row.created_at, now))}</span></span>${statusLabel(row)}</li>`).join("")}</ul>`
          : `<p class="hint">Nothing sent yet. Messages appear here after the next sync that finds something.</p>`
      }</div>
    </section>`;

  const notice = error
    ? `<p class="notice error" role="alert">${escapeHtml(error)}</p>`
    : saved
      ? `<p class="notice" role="status">${escapeHtml(saved === "test" ? "Test sent. Check it arrived." : saved === "removed" ? "Removed." : "Saved.")}</p>`
      : "";

  const body = `${notice}
    <div class="nt-grid">
      <div class="col">${summaries.map(channelCard).join("")}</div>
      <div class="col">${prefsCard}${recentCard}</div>
    </div>
    ${PANEL_STYLE}${NOTIFY_STYLE}${PANEL_SCRIPT}${PUSH_SCRIPT}`;
  const html = renderPage({
    title: "Unicorn — notifications",
    active: "/panel/notifications",
    heading: "Notifications",
    subtitle: anyOn ? "unicorn tells you when something changes, after each hourly sync." : "Turn on at least one channel and unicorn will tell you when deadlines appear or move, grades come out, or staff post.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
  return request
    ? panelHtmlResponse(request, html, 200, { connectSelf: true, workerSelf: true, sessionScope })
    : htmlResponse(html, 200, { connectSelf: true, workerSelf: true });
}

function channelFields(id: ChannelId): string {
  const field = (name: string, label: string, type: string, extra = "") =>
    `<label class="field" for="${id}-${name}">${label}</label><input id="${id}-${name}" name="${name}" type="${type}" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off"${extra}>`;
  switch (id) {
    case "ntfy": {
      const suggestion = `unicorn-${crypto.getRandomValues(new Uint32Array(2)).join("").slice(0, 14)}`;
      return `${field("topic", "Topic", "text", ` required value="${suggestion}" pattern="[A-Za-z0-9_-]{12,64}"`)}
        <p class="hint">Anyone who knows the topic can read the messages, so keep this random name or pick your own long one.</p>
        ${field("server", "Server", "url", ' placeholder="https://ntfy.sh"')}
        ${field("token", "Access token (only for a protected topic)", "password")}`;
    }
    case "telegram":
      return `${field("botToken", "Bot token", "password", " required")}${field("chatId", "Chat id", "text", ' required inputmode="numeric"')}
        <p class="hint">Your chat id: message @userinfobot, or open <code>api.telegram.org/bot&lt;token&gt;/getUpdates</code> after sending your bot /start.</p>`;
    case "discord":
      return field("webhookUrl", "Webhook URL", "password", " required");
    case "email":
      return `${field("apiKey", "Resend API key", "password", " required")}${field("from", "From", "text", ' required placeholder="unicorn &lt;unicorn@yourdomain.com&gt;"')}${field("to", "To", "email", ' required inputmode="email"')}`;
    default:
      return "";
  }
}

export async function handleNotificationsPost(runtime: PanelRuntime, path: string, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const notifications = store(runtime);
  const prefs = await notifications.prefs();
  const panelUrl = prefs.panelUrl ?? url.origin;

  if (path === "/panel/notifications/prefs") {
    const on = (name: string) => form.get(name) === "1";
    const quiet = on("quiet");
    const next = parsePrefs({
      newDeadline: on("newDeadline"),
      deadlineChanged: on("deadlineChanged"),
      grade: on("grade"),
      notice: on("notice"),
      syncProblem: on("syncProblem"),
      agentNote: on("agentNote"),
      staffChange: on("staffChange"),
      remindHours: form.getAll("remindHours").map((value) => Number(value)),
      quietStart: quiet ? Number(form.get("quietStart")) : null,
      quietEnd: quiet ? Number(form.get("quietEnd")) : null,
      panelUrl: url.origin,
    });
    await notifications.savePrefs(next);
    if (wantsJson) {
      return Response.json({ ok: true, saved: "prefs", message: "Preferences saved." }, { headers: { "cache-control": "no-store" } });
    }
    return back(url, { saved: "prefs" }, "#what");
  }

  if (path === "/panel/notifications/channel") {
    const channel = String(form.get("channel") ?? "") as ChannelId;
    const action = String(form.get("action") ?? "");
    if (!(CHANNEL_IDS as readonly string[]).includes(channel)) {
      return wantsJson ? Response.json({ ok: false, error: "Unknown channel." }, { status: 400 }) : new Response("Unknown channel.", { status: 400 });
    }
    const value = (name: string) => String(form.get(name) ?? "");
    try {
      if (action === "save" && channel !== "webpush") {
        if (channel === "ntfy") await notifications.saveChannel("ntfy", validateNtfy({ server: value("server"), topic: value("topic"), token: value("token") }));
        if (channel === "telegram") await notifications.saveChannel("telegram", validateTelegram({ botToken: value("botToken"), chatId: value("chatId") }));
        if (channel === "discord") await notifications.saveChannel("discord", validateDiscord({ webhookUrl: value("webhookUrl") }));
        if (channel === "email") await notifications.saveChannel("email", validateEmail({ apiKey: value("apiKey"), from: value("from"), to: value("to") }));
        if (!prefs.panelUrl) await notifications.savePrefs({ ...prefs, panelUrl });
        if (wantsJson) return Response.json({ ok: true, saved: "channel", channel, message: `${NAMES[channel]} saved.` }, { headers: { "cache-control": "no-store" } });
        return back(url, { saved: "channel" }, `#ch-${channel}`);
      }
      if (action === "remove" && channel !== "webpush") {
        await notifications.deleteChannel(channel as SecretChannelId);
        if (wantsJson) return Response.json({ ok: true, saved: "removed", channel, message: `Removed ${NAMES[channel]}.` }, { headers: { "cache-control": "no-store" } });
        return back(url, { saved: "removed" }, `#ch-${channel}`);
      }
      if (action === "test") {
        if (runtime.demo) {
          const msg = "Outbound notifications are disabled in demo mode.";
          return wantsJson
            ? Response.json({ ok: false, error: msg, channel }, { status: 403, headers: { "cache-control": "no-store" } })
            : new Response(msg, { status: 403 });
        }
        await sendTest(notifications, channel, panelUrl);
        if (wantsJson) return Response.json({ ok: true, saved: "test", channel, message: "Test sent. Check it arrived." }, { headers: { "cache-control": "no-store" } });
        return back(url, { saved: "test" }, `#ch-${channel}`);
      }
    } catch (error) {
      const message =
        error instanceof ChannelConfigError
          ? error.message
          : `${NAMES[channel]} didn't take it${error instanceof Error && error.message !== "not_configured" ? ` (${error.message})` : ""}. Check the settings and try again.`;
      if (wantsJson) {
        return Response.json({ ok: false, error: message, channel }, { status: 400, headers: { "cache-control": "no-store" } });
      }
      return back(url, { error: message, channel }, `#ch-${channel}`);
    }
    return wantsJson ? Response.json({ ok: false, error: "Unknown action." }, { status: 400 }) : new Response("Unknown action.", { status: 400 });
  }

  if (path === "/panel/notifications/push/vapid" || path === "/panel/notifications/vapid") {
    if (runtime.demo) {
      return Response.json({ error: "Outbound notifications are disabled in demo mode." }, { status: 403, headers: { "cache-control": "no-store" } });
    }
    const keys = await notifications.vapid(url.protocol === "https:" ? url.origin : "mailto:unicorn@example.invalid");
    return Response.json({ ok: true, vapidPublicKey: keys.publicKey }, { headers: { "cache-control": "no-store" } });
  }

  if (path === "/panel/notifications/push/subscribe") {
    if (runtime.demo) {
      return Response.json({ error: "Outbound notifications are disabled in demo mode." }, { status: 403 });
    }
    let subscription: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    try {
      subscription = JSON.parse(String(form.get("subscription") ?? ""));
    } catch {
      return Response.json({ error: "bad_subscription" }, { status: 400 });
    }
    const endpoint = typeof subscription.endpoint === "string" ? subscription.endpoint : "";
    const p256dh = typeof subscription.keys?.p256dh === "string" ? subscription.keys.p256dh : "";
    const auth = typeof subscription.keys?.auth === "string" ? subscription.keys.auth : "";
    if (!isKnownPushEndpoint(endpoint) || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,24}$/.test(auth)) {
      return Response.json({ error: "unsupported_push_service" }, { status: 400 });
    }
    const label = String(form.get("label") ?? "").slice(0, 60) || null;
    await notifications.addSubscription({ endpoint, p256dh, auth }, label);
    if (!prefs.panelUrl) await notifications.savePrefs({ ...prefs, panelUrl });
    return Response.json({ ok: true });
  }

  if (path === "/panel/notifications/push/remove") {
    await notifications.removeSubscription(String(form.get("endpoint") ?? ""));
    if (wantsJson || form.get("json") === "1") return Response.json({ ok: true, message: "Removed." }, { headers: { "cache-control": "no-store" } });
    return back(url, { saved: "removed" }, "#ch-webpush");
  }

  return new Response("Not found.", { status: 404 });
}

const NOTIFY_STYLE = "";

// Subscribes this browser: register the service worker, ask for permission, subscribe with the
// deployment's VAPID key, and hand the subscription to the panel.
const PUSH_SCRIPT = `<script data-cfasync="false">
(function () {
  var box = document.querySelector("[data-push]");
  if (!box) return;
  var on = box.querySelector("[data-push-on]");
  var off = box.querySelector("[data-push-off]");
  var status = box.querySelector("[data-push-status]");
  function say(text) { status.textContent = text; }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    say(/iPhone|iPad/.test(navigator.userAgent) ? "Add the panel to your Home Screen (Share → Add to Home Screen), open it from there, and come back to this page." : "This browser can't receive push notifications.");
    return;
  }
  function key(value) {
    var base = value.replace(/-/g, "+").replace(/_/g, "/");
    var raw = atob(base + "===".slice((base.length + 3) % 4));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function post(path, fields) {
    var body = new URLSearchParams(fields);
    body.set("csrf", box.getAttribute("data-csrf"));
    return fetch(path, { method: "POST", body: body, credentials: "same-origin" }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response;
    });
  }
  function label() {
    var ua = navigator.userAgent;
    var browser = /Edg\\//.test(ua) ? "Edge" : /Firefox\\//.test(ua) ? "Firefox" : /Chrome\\//.test(ua) ? "Chrome" : /Safari\\//.test(ua) ? "Safari" : "Browser";
    var os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
    return browser + (os ? " on " + os : "");
  }
  var registration = navigator.serviceWorker.register("${SERVICE_WORKER_PATH}", { scope: "/panel/" });
  function refresh() {
    return registration.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      on.hidden = Boolean(sub);
      off.hidden = !sub;
      if (Notification.permission === "denied") { on.hidden = true; say("Notifications are blocked for this site. Allow them in the browser's site settings."); return; }
      say(sub ? "On in this browser." : "Off in this browser.");
    });
  }
  function ensureKey() {
    var existing = box.getAttribute("data-key");
    if (existing) return Promise.resolve(existing);
    return post("/panel/notifications/push/vapid", {}).then(function (response) {
      return response.json();
    }).then(function (data) {
      var pub = data && data.vapidPublicKey;
      if (!pub || typeof pub !== "string") throw new Error("vapid");
      box.setAttribute("data-key", pub);
      return pub;
    });
  }
  on.addEventListener("click", function () {
    on.disabled = true;
    say("Asking for permission…");
    Notification.requestPermission().then(function (permission) {
      if (permission !== "granted") throw new Error("permission");
      return Promise.all([registration, ensureKey()]);
    }).then(function (results) {
      return results[0].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(results[1]) });
    }).then(function (sub) {
      return post("/panel/notifications/push/subscribe", { subscription: JSON.stringify(sub), label: label() });
    }).then(function () { location.reload(); }).catch(function (error) {
      on.disabled = false;
      say(error && error.message === "permission" ? "Permission wasn't given." : "Couldn't turn it on. Try again.");
    });
  });
  off.addEventListener("click", function () {
    off.disabled = true;
    registration.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      if (!sub) return;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () { return post("/panel/notifications/push/remove", { endpoint: endpoint, json: "1" }); });
    }).then(function () { location.reload(); }).catch(function () { off.disabled = false; say("Couldn't turn it off. Try again."); });
  });
  refresh().catch(function () { say("This browser can't receive push notifications here."); });
})();
</script>`;

