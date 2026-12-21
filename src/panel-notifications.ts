// Where unicorn reaches the student and what it tells them (ADR-0055): saving preferences and
// channels, a test message per channel, and the browser push subscription with its service worker.
// A channel's secrets are written once and never shown again.

import { ChannelConfigError, CHANNEL_IDS, validateDiscord, validateEmail, validateNtfy, validateTelegram, type ChannelId, type SecretChannelId } from "./notify/channels";
import { sendTest } from "./notify/run";
import { NotificationStore, parsePrefs } from "./notify/store";
import { isKnownPushEndpoint } from "./notify/webpush";
import type { PanelRuntime } from "./panel";
import { etagMatches, weakEtag } from "./etag";

export const SERVICE_WORKER_PATH = "/unicorn-sw.js";

// The service worker: shows a pushed message and opens the panel when it is tapped. Public and
// static (no secrets): it is fetched without the panel's sign-in on some browsers.
export const SERVICE_WORKER_SOURCE = `self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (error) { data = { title: "Unicorn", body: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(data.title || "Unicorn", {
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

export async function handleNotificationsPost(runtime: PanelRuntime, path: string, form: FormData, url: URL): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const notifications = new NotificationStore(runtime.db, runtime.adminToken, runtime.now);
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
      remindHours: form.getAll("remindHours").map((value) => Number(value)),
      quietStart: quiet ? Number(form.get("quietStart")) : null,
      quietEnd: quiet ? Number(form.get("quietEnd")) : null,
      panelUrl: url.origin,
    });
    await notifications.savePrefs(next);
    return Response.json({ ok: true, saved: "prefs", message: "Preferences saved." }, { headers });
  }

  if (path === "/panel/notifications/channel") {
    const channel = String(form.get("channel") ?? "") as ChannelId;
    const action = String(form.get("action") ?? "");
    if (!(CHANNEL_IDS as readonly string[]).includes(channel)) {
      return Response.json({ ok: false, error: "Unknown channel." }, { status: 400, headers });
    }
    const value = (name: string) => String(form.get(name) ?? "");
    try {
      if (action === "save" && channel !== "webpush") {
        if (channel === "ntfy") await notifications.saveChannel("ntfy", validateNtfy({ server: value("server"), topic: value("topic"), token: value("token") }));
        if (channel === "telegram") await notifications.saveChannel("telegram", validateTelegram({ botToken: value("botToken"), chatId: value("chatId") }));
        if (channel === "discord") await notifications.saveChannel("discord", validateDiscord({ webhookUrl: value("webhookUrl") }));
        if (channel === "email") await notifications.saveChannel("email", validateEmail({ apiKey: value("apiKey"), from: value("from"), to: value("to") }));
        if (!prefs.panelUrl) await notifications.savePrefs({ ...prefs, panelUrl });
        return Response.json({ ok: true, saved: "channel", channel, message: `${NAMES[channel]} saved.` }, { headers });
      }
      if (action === "remove" && channel !== "webpush") {
        await notifications.deleteChannel(channel as SecretChannelId);
        return Response.json({ ok: true, saved: "removed", channel, message: `Removed ${NAMES[channel]}.` }, { headers });
      }
      if (action === "test") {
        await sendTest(notifications, channel, panelUrl);
        return Response.json({ ok: true, saved: "test", channel, message: "Test sent. Check it arrived." }, { headers });
      }
    } catch (error) {
      const message =
        error instanceof ChannelConfigError
          ? error.message
          : `${NAMES[channel]} didn't take it${error instanceof Error && error.message !== "not_configured" ? ` (${error.message})` : ""}. Check the settings and try again.`;
      return Response.json({ ok: false, error: message, channel }, { status: 400, headers });
    }
    return Response.json({ ok: false, error: "Unknown action." }, { status: 400, headers });
  }

  if (path === "/panel/notifications/push/vapid") {
    const keys = await notifications.vapid(url.protocol === "https:" ? url.origin : "mailto:unicorn@example.invalid");
    return Response.json({ ok: true, vapidPublicKey: keys.publicKey }, { headers });
  }

  if (path === "/panel/notifications/push/subscribe") {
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
    return Response.json({ ok: true, message: "Removed." }, { headers });
  }

  return new Response("Not found.", { status: 404 });
}
