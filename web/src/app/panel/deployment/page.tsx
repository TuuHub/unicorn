"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Download } from "lucide-react";
import { SettingRow } from "@/components/SettingRow";
import { SettingsTabs } from "@/components/SettingsTabs";
import { PageFrame } from "@/components/Shell";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, leading, text } from "@/styles/tokens.stylex";
import type { DeploymentInfo } from "@/types";

const s = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: 32 },
  form: { display: "flex", flexDirection: "column", gap: 12, maxWidth: 440, paddingTop: 14 },
  field: { display: "flex", flexDirection: "column", gap: 5, fontSize: text.small, lineHeight: leading.small, fontWeight: 500, color: colors.fg },
  note: { margin: 0, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  link: { color: { default: colors.fg2, ":hover": colors.fg }, textDecoration: "underline", textUnderlineOffset: 3, textDecorationColor: colors.faint },
  actions: { display: "flex", gap: 8 },
});

/** What stops working without each part. Only the ones missing are shown. */
const WITHOUT: Record<string, string> = {
  MCP_TOKEN: "Apps that can't sign in by themselves, such as Cursor, can't connect.",
  SCHEDULER: "Nothing syncs by itself.",
  OAUTH_KV: "Claude and ChatGPT can't sign in.",
  BROWSER: "You can't sign in to Moodle on its own page.",
  AI: "Your agent can't read PDF, Word and Excel files.",
};

export default function DeploymentPage() {
  const info = usePanelSelector((st) => st.data?.meta.deployment ?? null);
  return (
    <PageFrame title="Settings" wide={false}>
      <SettingsTabs active="deployment" />
      {info ? (
        <div {...stylex.props(s.page)}>
          {info.missing.length ? (
            <section aria-label="Missing parts">
              <div {...stylex.props(ui.cardHead)}>
                <h2 {...stylex.props(ui.cardTitle)}>Missing parts</h2>
                <p {...stylex.props(ui.cardSub)}>
                  Running <code>npx @tuuhub/unicorn setup</code> again adds them.
                </p>
              </div>
              {info.missing.map((name, index) => (
                <SettingRow key={name} first={index === 0} label={WITHOUT[name] ?? "Part of Unicorn doesn't work."}>
                  <code {...stylex.props(ui.muted, ui.small)}>{name}</code>
                </SettingRow>
              ))}
            </section>
          ) : null}
          <EmailSignIn info={info} />
          <section aria-label="Your data">
            <div {...stylex.props(ui.cardHeadRow)}>
              <h2 {...stylex.props(ui.cardTitle)}>Your data</h2>
            </div>
            <SettingRow first label="Export" hint="Your page, what your agent did, and your settings, as one JSON file. Sign-ins aren't in it.">
              <a href="/panel/export" {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                <Download size={13} aria-hidden="true" />
                <span>Download</span>
              </a>
            </SettingRow>
          </section>
        </div>
      ) : null}
    </PageFrame>
  );
}

function EmailSignIn({ info }: { info: DeploymentInfo }) {
  const csrf = usePanelSelector((st) => st.data?.meta.csrf ?? "");
  const { pushToast, refreshBootstrap } = usePanelActions();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = new URLSearchParams({ csrf });
    new FormData(event.currentTarget).forEach((value, key) => body.set(key, String(value)));
    setSaving(true);
    const reply = await fetch("/panel/access", { method: "POST", credentials: "same-origin", body })
      .then((res) => res.json() as Promise<{ ok: boolean; error?: string; email?: string }>)
      .catch(() => ({ ok: false, error: "Couldn't reach Unicorn. Check your connection and try again.", email: undefined }));
    setSaving(false);
    pushToast(reply.ok ? `You can sign in with a code sent to ${reply.email}.` : (reply.error ?? "That didn't work. Try again."), { tone: reply.ok ? "success" : "error" });
    if (!reply.ok) return;
    setOpen(false);
    await refreshBootstrap(true);
  };
  return (
    <section aria-label="Sign in with email">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Sign in with email</h2>
      </div>
      <SettingRow
        first
        label={info.emailSignIn ? `On for ${info.emailSignIn}` : "Get a code by email instead of typing your token"}
        hint={info.emailSignIn ? "Your token keeps working too." : "It uses Cloudflare Access, free on your own account. Your token keeps working too."}
      >
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
          {open ? "Close" : info.emailSignIn ? "Change" : "Set up"}
        </button>
      </SettingRow>
      {open ? (
        <form onSubmit={(event) => void submit(event)} {...stylex.props(s.form)}>
          <label {...stylex.props(s.field)}>
            Your email
            <input name="email" type="email" autoComplete="email" required defaultValue={info.emailSignIn ?? ""} {...stylex.props(ui.input)} />
          </label>
          <label {...stylex.props(s.field)}>
            Cloudflare API token
            <input name="token" type="password" autoComplete="off" spellCheck={false} required {...stylex.props(ui.input)} />
          </label>
          <p {...stylex.props(s.note)}>
            <a href={info.emailTokenUrl} target="_blank" rel="noreferrer" {...stylex.props(s.link)}>
              Create the token
            </a>{" "}
            with its permissions already ticked: pick your account, then Continue to summary, then Create. Unicorn uses it once and doesn&apos;t keep it, so you can delete it afterwards.
          </p>
          <div {...stylex.props(s.actions)}>
            <button type="submit" disabled={saving} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              {saving ? "Setting up…" : "Save"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
