"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Eye, EyeOff, Send } from "lucide-react";
import { SegmentedControl } from "@/components/SegmentedControl";
import { relativeTime } from "@/lib/date";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";
import type { AgentHook } from "@/types";

const s = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 10,
    paddingBottom: 10,
  },
  rowMain: { flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 },
  rowName: { fontWeight: 500, fontSize: text.body },
  rowMeta: { fontSize: text.caption, color: colors.muted },
  rowError: { color: colors.dangerText },
  off: { opacity: 0.55 },
  form: { display: "flex", flexDirection: "column", gap: 10, marginTop: 16 },
  formFirst: { marginTop: 0 },
  field: { display: "flex", flexDirection: "column", gap: 5, fontSize: text.small, fontWeight: 500 },
  steps: {
    margin: 0,
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: text.body,
    color: colors.fg2,
  },
  pre: {
    marginTop: 8,
    marginBottom: 0,
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    fontFamily: fonts.mono,
    fontSize: text.caption,
    lineHeight: 1.6,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  secret: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
    paddingTop: 5,
    paddingBottom: 5,
    paddingLeft: 12,
    paddingRight: 5,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
  },
  secretCode: { flex: 1, minWidth: 0, fontFamily: fonts.mono, fontSize: text.caption, overflowX: "auto", whiteSpace: "nowrap", scrollbarWidth: "none" },
  error: { margin: 0, fontSize: text.small, color: colors.dangerText },
  actions: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" },
});

// The routine's saved prompt. Unicorn's message arrives in the routine-fire-payload block, which
// Claude Code treats as data unless the routine's own prompt says to act on it, so this one does.
const ROUTINE_PROMPT = `You are my study agent, connected to Unicorn through its connector.

Unicorn fires this routine in two cases, and the routine-fire-payload block says which:
- I left you a message on my panel: read it with fetch on the note's path (/panel/notes/<id>), do what it asks with Unicorn's tools, then answer with act reply on that path so I see your answer under the note.
- An assessment appeared, moved or its spec changed: read it with Unicorn's changes and fetch, and tell me what matters. Never submit or post from this run.

If the payload says it is a test, do nothing.`;

type Kind = "routine" | "webhook";

type HookResponse = {
  ok: boolean;
  error?: string;
  hooks?: AgentHook[];
  secret?: string | null;
  outcome?: { ok: boolean; text: string; link: string | null };
};

async function post(csrf: string, fields: Record<string, string>): Promise<HookResponse> {
  try {
    const res = await fetch("/panel/agent-hooks", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
      body: new URLSearchParams({ csrf, ...fields }).toString(),
    });
    return (await res.json()) as HookResponse;
  } catch {
    return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        })
      }
      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

/** Shown once, right after a webhook is added: the receiver needs it to check signatures. */
function SigningSecret({ secret }: { secret: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div role="status" style={{ marginTop: 12 }}>
      <div style={{ fontSize: text.small, fontWeight: 500 }}>Signing secret</div>
      <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "2px 0 0" }}>
        For checking the webhook-signature header. Shown only once.
      </p>
      <div {...stylex.props(s.secret)}>
        <code {...stylex.props(s.secretCode)}>{shown ? secret : "•".repeat(28)}</code>
        <button type="button" onClick={() => setShown((v) => !v)} aria-pressed={shown} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          {shown ? <EyeOff size={13} /> : <Eye size={13} />}
          <span>{shown ? "Hide" : "Show"}</span>
        </button>
        <CopyButton value={secret} label="Copy" />
      </div>
    </div>
  );
}

function hookLine(hook: AgentHook, nowMs: number): string {
  const kind = hook.kind === "routine" ? "Claude Code routine" : "Webhook";
  if (hook.invalid) return `${kind} · saved with an older key, add it again`;
  if (!hook.enabled) return `${kind} · ${hook.hint} · off`;
  if (!hook.lastAt) return `${kind} · ${hook.hint}`;
  const when = relativeTime(hook.lastAt, nowMs);
  return hook.lastOk ? `${kind} · ${hook.hint} · worked ${when}` : `${kind} · ${hook.hint} · failed ${when}${hook.lastText ? `: ${hook.lastText}` : ""}`;
}

/** Connect, step 4: what unicorn calls to wake the student's agent (ADR-0063). */
export function WakeHooks({ csrf, initial, nowMs }: { csrf: string; initial: AgentHook[]; nowMs: number }) {
  const [hooks, setHooks] = useState(initial);
  const [kind, setKind] = useState<Kind>("routine");
  const [adding, setAdding] = useState(initial.length === 0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);

  const act = async (key: string, fields: Record<string, string>) => {
    setBusy(key);
    setError(null);
    const res = await post(csrf, fields);
    setBusy(null);
    if (res.hooks) setHooks(res.hooks);
    if (!res.ok) setError(res.error ?? "That didn't work.");
    return res;
  };

  return (
    <div>
      {hooks.length ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {hooks.map((hook, idx) => (
            <li key={hook.id} {...stylex.props(s.row, idx > 0 && ui.sepTop)}>
              <div {...stylex.props(s.rowMain, !hook.enabled && s.off)}>
                <span {...stylex.props(s.rowName)}>{hook.name}</span>
                <span {...stylex.props(s.rowMeta, (hook.invalid || (hook.enabled && hook.lastOk === false)) && s.rowError)}>{hookLine(hook, nowMs)}</span>
              </div>
              <div {...stylex.props(s.actions)}>
                {hook.lastOk && hook.lastLink ? (
                  <a href={hook.lastLink} target="_blank" rel="noreferrer" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                    Last run
                  </a>
                ) : null}
                <button
                  type="button"
                  disabled={busy !== null || !hook.enabled || hook.invalid}
                  title={hook.kind === "routine" ? "Starts one run of the routine" : "Sends a test event"}
                  onClick={() => void act(`test:${hook.id}`, { action: "test", id: hook.id })}
                  {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                >
                  <Send size={12} />
                  <span>{busy === `test:${hook.id}` ? "Sending…" : "Send test"}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={hook.enabled}
                  disabled={busy !== null}
                  onClick={() => void act(`on:${hook.id}`, { action: "enable", id: hook.id, on: hook.enabled ? "0" : "1" })}
                  {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                >
                  {hook.enabled ? "Turn off" : "Turn on"}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onBlur={() => setArmed(null)}
                  onClick={() => {
                    if (armed !== hook.id) {
                      setArmed(hook.id);
                      return;
                    }
                    setArmed(null);
                    void act(`rm:${hook.id}`, { action: "remove", id: hook.id });
                  }}
                  {...stylex.props(ui.btn, armed === hook.id ? ui.btnDanger : ui.btnGhost, ui.btnSm)}
                >
                  {armed === hook.id ? "Click again to remove" : "Remove"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {secret ? <SigningSecret secret={secret} /> : null}

      {adding ? (
        <form
          {...stylex.props(s.form, hooks.length === 0 && !secret && s.formFirst)}
          onSubmit={async (e) => {
            e.preventDefault();
            const fields: Record<string, string> = { action: "add", kind };
            new FormData(e.currentTarget).forEach((value, key) => {
              fields[key] = String(value);
            });
            const res = await act("add", fields);
            if (res.ok) {
              setSecret(res.secret ?? null);
              setAdding(false);
            }
          }}
        >
          <SegmentedControl<Kind>
            layoutKey="wake-kind"
            fill
            ariaLabel="What to wake"
            value={kind}
            onChange={setKind}
            options={[
              { value: "routine", label: "Claude Code routine" },
              { value: "webhook", label: "Webhook" },
            ]}
          />
          {kind === "routine" ? (
            <>
              <ol {...stylex.props(s.steps)}>
                <li>
                  At claude.ai/code/routines, make a routine with the Unicorn connector and this prompt:
                  <pre {...stylex.props(s.pre)}>{ROUTINE_PROMPT}</pre>
                  <div style={{ marginTop: 6 }}>
                    <CopyButton value={ROUTINE_PROMPT} label="Copy prompt" />
                  </div>
                </li>
                <li>Under Select a trigger, add an API trigger and generate a token.</li>
                <li>Paste the trigger&apos;s URL and token here.</li>
              </ol>
              <label {...stylex.props(s.field)}>
                <span>URL</span>
                <input name="url" required autoComplete="off" placeholder="https://api.anthropic.com/v1/claude_code/routines/trig_…/fire" {...stylex.props(ui.input, ui.inputInset)} />
              </label>
              <label {...stylex.props(s.field)}>
                <span>Token</span>
                <input name="token" type="password" required autoComplete="off" placeholder="sk-ant-oat01-…" {...stylex.props(ui.input, ui.inputInset)} />
              </label>
            </>
          ) : (
            <>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                For n8n, Zapier, a GitHub Action or your own script. Signed with Standard Webhooks.
              </p>
              <label {...stylex.props(s.field)}>
                <span>URL</span>
                <input name="url" type="url" required autoComplete="off" placeholder="https://…" {...stylex.props(ui.input, ui.inputInset)} />
              </label>
              <label {...stylex.props(s.field)}>
                <span>Authorization header (optional)</span>
                <input name="authorization" type="password" autoComplete="off" placeholder="Bearer …" {...stylex.props(ui.input, ui.inputInset)} />
              </label>
            </>
          )}
          <label {...stylex.props(s.field)}>
            <span>Name (optional)</span>
            <input name="name" maxLength={40} autoComplete="off" placeholder={kind === "routine" ? "Claude Code routine" : "Webhook"} {...stylex.props(ui.input, ui.inputInset)} />
          </label>
          {error ? (
            <p role="alert" {...stylex.props(s.error)}>
              {error}
            </p>
          ) : null}
          <div {...stylex.props(s.actions)}>
            <button type="submit" disabled={busy !== null} {...stylex.props(ui.btn, ui.btnSm)}>
              {busy === "add" ? "Saving…" : kind === "routine" ? "Save routine" : "Save webhook"}
            </button>
            {hooks.length ? (
              <button type="button" onClick={() => setAdding(false)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <>
          {error ? (
            <p role="alert" {...stylex.props(s.error)} style={{ marginTop: 8 }}>
              {error}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setSecret(null);
              setAdding(true);
            }}
            {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
            style={{ marginTop: 8 }}
          >
            Add a hook
          </button>
        </>
      )}
    </div>
  );
}
