"use client";

import { useCallback, useState } from "react";
import { invalidateQuery, useCachedJson } from "@/lib/query-cache";
import { usePanelActions } from "@/store/PanelProvider";
import type { MoodleWindow, SettingsApiPayload, SourceId } from "@/types";

export interface SettingsReply {
  ok: boolean;
  error?: string;
  message?: string;
  /** What a sign-in or a test said, for the site's own row. */
  cardResult?: { id: SourceId; ok: boolean; text: string };
  signIn?: MoodleWindow;
  payload?: SettingsApiPayload;
}

export type SettingsPost = (path: string, fields?: Record<string, string>, opts?: { quiet?: boolean }) => Promise<SettingsReply>;

const OFFLINE = "Couldn't reach Unicorn. Check your connection and try again.";

/**
 * Settings and sign-ins, read once and shared by the pages that show them. `post` saves one thing
 * and says so in a toast, unless `quiet`; `busy` is the path being saved.
 */
export function useSettings() {
  const { pushToast, refreshBootstrap } = usePanelActions();
  const { data: payload, error, reload, setData } = useCachedJson<SettingsApiPayload>("/settings/api", { staleMs: 15_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const csrf = payload?.csrf ?? "";

  const post = useCallback<SettingsPost>(
    async (path, fields = {}, opts = {}) => {
      setBusy(path);
      const reply = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "x-unicorn-ajax": "1" },
        body: new URLSearchParams({ csrf, ...fields }),
      })
        .then((res) => res.json() as Promise<SettingsReply>)
        .catch((): SettingsReply => ({ ok: false, error: OFFLINE }));
      setBusy(null);
      if (reply.payload) setData(reply.payload);
      if (reply.ok) {
        invalidateQuery("/settings/api");
        void refreshBootstrap(true);
      }
      const say = reply.ok ? reply.message : (reply.error ?? "That didn't work. Try again.");
      if (say && !opts.quiet) pushToast(say, { tone: reply.ok ? "success" : "error" });
      return reply;
    },
    [csrf, pushToast, refreshBootstrap, setData],
  );

  return { payload, error, reload, post, busy };
}
