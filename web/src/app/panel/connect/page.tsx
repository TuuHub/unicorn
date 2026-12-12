"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { ClientBadge } from "@/components/ClientLogo";
import { Dreams } from "@/components/connect/Dreams";
import { WakeHooks } from "@/components/connect/WakeHooks";
import { formatIn, relativeTime, shortAgo } from "@/lib/date";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";
import type { ConnectPayload } from "@/types";

const s = stylex.create({
  cmd: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 5,
    paddingBottom: 5,
    paddingLeft: 14,
    paddingRight: 5,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    marginTop: 8,
    marginBottom: 8,
  },
  cmdCode: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.mono,
    fontSize: text.small,
    overflowX: "auto",
    whiteSpace: "nowrap",
    scrollbarWidth: "none",
  },
  pre: {
    marginTop: 10,
    marginBottom: 0,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    fontFamily: fonts.mono,
    fontSize: text.small,
    lineHeight: 1.6,
    overflowX: "auto",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  steps: {
    margin: "8px 0 0",
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: text.body,
    color: colors.fg2,
  },
});

function CopyLine({ value, prefix, secret = false, label }: { value: string; prefix?: string; secret?: boolean; label?: string }) {
  const [copied, setCopied] = useState(false);
  // A token stays hidden until asked for, so it never ends up in a screenshot or a screen share.
  const [shown, setShown] = useState(!secret);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  const copy = () => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1400);
    });
  };
  return (
    <div {...stylex.props(s.cmd)}>
      <code {...stylex.props(s.cmdCode)} aria-label={label}>
        {prefix ? <span style={{ opacity: 0.5 }}>{prefix}</span> : null}
        {shown ? value : "•".repeat(Math.min(28, value.length))}
      </code>
      {secret ? (
        <button type="button" onClick={() => setShown((v) => !v)} aria-pressed={shown} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          {shown ? <EyeOff size={13} /> : <Eye size={13} />}
          <span>{shown ? "Hide" : "Show"}</span>
        </button>
      ) : null}
      <button type="button" onClick={copy} aria-label={label ? `Copy ${label.toLowerCase()}` : "Copy"} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
        {copied ? <Check size={13} /> : <Copy size={13} />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

// Disconnecting signs that app out of unicorn. It takes a second click, like deleting a memory.
function RevokeButton({ csrf, grantId, name }: { csrf: string; grantId: string; name: string }) {
  const [armed, setArmed] = useState(false);
  return (
    <form method="post" action="/panel/connect/revoke" style={{ margin: 0 }} onSubmit={(e) => { if (!armed) { e.preventDefault(); setArmed(true); } }}>
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="grantId" value={grantId} />
      <button type="submit" onBlur={() => setArmed(false)} aria-label={`Disconnect ${name}`} {...stylex.props(ui.btn, armed ? ui.btnDanger : ui.btnGhost, ui.btnSm)}>
        {armed ? "Click again to disconnect" : "Disconnect"}
      </button>
    </form>
  );
}

export default function ConnectPage() {
  const { data } = usePanelData();
  const [info, setInfo] = useState<ConnectPayload | null>(null);
  const [client, setClient] = useState<"claude" | "chatgpt" | "claude-code" | "gemini-cli" | "cursor" | "cherrystudio" | "mcp">("claude");

  useEffect(() => {
    let cancelled = false;
    fetch("/panel/api/connect", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json())
      .then((json: ConnectPayload) => {
        if (!cancelled && json.ok) setInfo(json);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const doorUrl = info?.doorUrl ?? data?.meta.doorUrl ?? "";
  const token = info?.bearerToken ?? "<your-token>";

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        unicorn: {
          url: doorUrl,
          ...(info?.bearerToken ? { headers: { Authorization: `Bearer ${info.bearerToken}` } } : {}),
        },
      },
    },
    null,
    2,
  );

  const needsToken = Boolean(info?.bearerToken);
  const tokenSteps = client === "claude-code" || client === "gemini-cli" || client === "cursor" || client === "cherrystudio" || client === "mcp";
  const nowMs = data ? Date.parse(data.meta.now) : Date.now();
  const zone = data?.meta.timezone ?? "Australia/Melbourne";
  const demoExpiresAt = info?.demoExpiresAt ?? data?.meta.demoExpiresAt ?? null;
  const expiryText = demoExpiresAt
    ? `This demo copy expires ${formatIn(demoExpiresAt, zone, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} (${relativeTime(demoExpiresAt, nowMs)}).`
    : null;
  const recent = data?.activity.stats.clients7d ?? [];
  const idByName = useMemo(
    () => new Map((data?.activity.entries ?? []).map((e) => [e.actorName.toLowerCase(), e.actorId])),
    [data],
  );

  return (
    <PageFrame
      title="Connect your AI"
      subtitle={
        expiryText
          ? `Let Claude, ChatGPT, Gemini or any MCP app read your demo copy · ${expiryText}`
          : "Let Claude, ChatGPT, Gemini or any MCP app read your units"
      }
      wide={false}
    >
      <section {...stylex.props(ui.card)} style={{ marginBottom: 28 }}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 {...stylex.props(ui.cardTitle)}>1. Pick your app</h2>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          <SegmentedControl
            layoutKey="connect-client"
            value={client}
            onChange={setClient}
            ariaLabel="Your app"
            options={[
              { value: "claude", label: "Claude" },
              { value: "chatgpt", label: "ChatGPT" },
              { value: "claude-code", label: "Claude Code" },
              { value: "gemini-cli", label: "Gemini CLI" },
              { value: "cursor", label: "Cursor" },
              { value: "cherrystudio", label: "Cherry Studio" },
              { value: "mcp", label: "Other (JSON)" },
            ]}
          />
        </div>
      </section>

      <section {...stylex.props(ui.card)} style={{ marginBottom: 28 }}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 {...stylex.props(ui.cardTitle)}>2. Add Unicorn to it</h2>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          {client === "claude" || client === "chatgpt" ? (
            <>
              <ol {...stylex.props(s.steps)}>
                {client === "claude" ? (
                  <>
                    <li>In Claude, open Settings, then Connectors, then Add custom connector.</li>
                    <li>Paste this address and select Connect.</li>
                    <li>Sign in once on the screen that opens. Claude finds every tool and playbook by itself.</li>
                  </>
                ) : (
                  <>
                    <li>In ChatGPT, open Settings, then Apps &amp; Connectors, then Create.</li>
                    <li>Paste this address and choose OAuth.</li>
                    <li>Start a chat and ask: “Catch me up.”</li>
                  </>
                )}
              </ol>
              <CopyLine value={doorUrl} label="Server address" />
            </>
          ) : client === "claude-code" || client === "gemini-cli" ? (
            <>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "0 0 6px" }}>
                Run this once in your terminal:
              </p>
              <CopyLine
                prefix="$ "
                label="Command"
                value={`${client === "claude-code" ? "claude" : "gemini"} mcp add --transport http unicorn ${doorUrl}${needsToken ? ` --header "Authorization: Bearer ${token}"` : ""}`}
              />
            </>
          ) : client === "cherrystudio" ? (
            <>
              <ol {...stylex.props(s.steps)}>
                <li>Open Settings, then MCP Servers, then Add server, and pick Streamable HTTP.</li>
                <li>Paste this address{needsToken ? " and add the header Authorization: Bearer, followed by the access token below" : ""}.</li>
                <li>Turn the server on in a chat with DeepSeek, Qwen, Kimi or any model that can call tools.</li>
              </ol>
              <CopyLine value={doorUrl} label="Server address" />
            </>
          ) : (
            <>
              {client === "cursor" ? (
                <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                  Add this to <code>~/.cursor/mcp.json</code>:
                </p>
              ) : (
                <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                  For any app that reads an MCP config file:
                </p>
              )}
              <pre {...stylex.props(s.pre)}>{mcpSnippet}</pre>
            </>
          )}
          {needsToken && tokenSteps && info?.bearerToken ? (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: text.small, fontWeight: 500 }}>Access token</div>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "2px 0 0" }}>
                Already in the command above. Anyone with it can read your units, so keep it private.
              </p>
              <CopyLine value={info.bearerToken} secret label="Access token" />
            </div>
          ) : null}
        </div>
      </section>

      <section {...stylex.props(ui.card)}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 {...stylex.props(ui.cardTitle)}>3. Check it worked</h2>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          {recent.length === 0 && (!info || info.grants.length === 0) ? (
            <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
              Nothing has connected yet. Once your app reads from Unicorn, it shows up here with when it last asked.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {recent.map((c, idx) => (
                <li key={c.actor} {...stylex.props(idx > 0 && ui.sepTop)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0" }}>
                  <ClientBadge actorId={idByName.get(c.actor.toLowerCase()) ?? c.actor} name={c.actor} size="sm" />
                  <span style={{ flex: 1, fontWeight: 500 }}>{c.actor}</span>
                  <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                    {c.calls} request{c.calls === 1 ? "" : "s"} this week · last {shortAgo(c.lastAt, nowMs) === "now" ? "just now" : `${shortAgo(c.lastAt, nowMs)} ago`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {info && info.grants.length > 0 ? (
            <>
              <h3 style={{ margin: "18px 0 2px", fontSize: text.small, fontWeight: 500 }}>Signed in with OAuth</h3>
              {info.grants.map((g, idx) => (
                <div
                  key={g.id}
                  {...stylex.props(idx > 0 && ui.sepTop)}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0" }}
                >
                  <span style={{ fontWeight: 500 }}>{g.clientName ?? g.clientId}</span>
                  <RevokeButton csrf={info.csrf} grantId={g.id} name={g.clientName ?? g.clientId} />
                </div>
              ))}
            </>
          ) : null}
        </div>
      </section>

      <section id="wake" {...stylex.props(ui.card)} style={{ marginTop: 28 }}>
        <div {...stylex.props(ui.cardHead)}>
          <h2 {...stylex.props(ui.cardTitle)}>4. Wake it up (optional)</h2>
          <p {...stylex.props(ui.cardSub)}>A note “For my agent” starts it right away.</p>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          {info ? (
            info.demo ? (
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                The demo doesn&apos;t call out to other services.
              </p>
            ) : (
              <WakeHooks csrf={info.csrf} initial={info.hooks ?? []} nowMs={nowMs} />
            )
          ) : null}
        </div>
      </section>

      {info && !info.demo && info.dreams ? (
        <section id="dreams" {...stylex.props(ui.card)} style={{ marginTop: 28 }}>
          <div {...stylex.props(ui.cardHead)}>
            <h2 {...stylex.props(ui.cardTitle)}>5. Let it dream (optional)</h2>
            <p {...stylex.props(ui.cardSub)}>While you&apos;re away, your agent tidies its memory and gets briefs ready.</p>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            <Dreams csrf={info.csrf} initial={info.dreams} hasHook={(info.hooks ?? []).some((h) => h.enabled && !h.invalid)} nowMs={nowMs} />
          </div>
        </section>
      ) : null}
    </PageFrame>
  );
}
