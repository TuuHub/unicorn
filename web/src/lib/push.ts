"use client";

import { useCallback, useEffect, useState } from "react";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";

// This browser's own notifications (ADR-0055): the service worker, the permission, and the
// subscription the panel keeps so the server can reach the browser with the panel closed.

export type PushState = "checking" | "unsupported" | "home-screen" | "blocked" | "off" | "on";

const WORKER = "/unicorn-sw.js";
const register = () => navigator.serviceWorker.register(WORKER, { scope: "/panel/" });

async function look(): Promise<{ state: PushState; endpoint: string | null }> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    // Safari on iPhone and iPad has push only for a page added to the Home Screen.
    return { state: /iPhone|iPad/.test(navigator.userAgent) ? "home-screen" : "unsupported", endpoint: null };
  }
  const sub = await (await register()).pushManager.getSubscription();
  if (Notification.permission === "denied") return { state: "blocked", endpoint: null };
  return { state: sub ? "on" : "off", endpoint: sub?.endpoint ?? null };
}

/** The server's key as the bytes `subscribe` wants. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** "Chrome on macOS", to tell one browser from another in the list. */
function browserName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export function usePush() {
  const csrf = usePanelSelector((st) => st.data?.meta.csrf ?? "");
  const { pushToast, refreshBootstrap } = usePanelActions();
  const [here, setHere] = useState<{ state: PushState; endpoint: string | null }>({ state: "checking", endpoint: null });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void look().catch(() => ({ state: "unsupported" as const, endpoint: null })).then(setHere);
  }, []);

  const post = useCallback(
    async (action: "vapid" | "subscribe" | "remove", fields: Record<string, string> = {}) => {
      const res = await fetch(`/panel/notifications/push/${action}`, { method: "POST", credentials: "same-origin", body: new URLSearchParams({ csrf, ...fields }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { vapidPublicKey?: string };
    },
    [csrf],
  );

  const run = useCallback(
    async (work: () => Promise<void>, failed: string) => {
      setBusy(true);
      await work().catch(() => pushToast(failed, { tone: "error" }));
      setHere(await look().catch(() => ({ state: "unsupported" as const, endpoint: null })));
      await refreshBootstrap(true);
      setBusy(false);
    },
    [pushToast, refreshBootstrap],
  );

  const turnOn = useCallback(async () => {
    // The browser asks only from the click itself, so permission comes before anything else.
    if ((await Notification.requestPermission()) !== "granted") {
      setHere(await look());
      return;
    }
    await run(async () => {
      const [registration, { vapidPublicKey }] = await Promise.all([register(), post("vapid")]);
      const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidPublicKey ?? "") });
      try {
        await post("subscribe", { subscription: JSON.stringify(sub), label: browserName() });
      } catch (error) {
        // Kept here but unknown to the server, the switch would say "on" and nothing would arrive.
        await sub.unsubscribe();
        throw error;
      }
    }, "Couldn't turn on notifications here. Try again.");
  }, [post, run]);

  /** Forgets one browser; this one also drops its own subscription. */
  const turnOff = useCallback(
    (endpoint: string) =>
      run(async () => {
        await post("remove", { endpoint });
        if (endpoint === here.endpoint) await (await (await register()).pushManager.getSubscription())?.unsubscribe();
      }, "Couldn't turn it off. Try again."),
    [here.endpoint, post, run],
  );

  return { ...here, busy, turnOn, turnOff };
}
