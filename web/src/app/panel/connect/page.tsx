"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ClientBadge } from "@/components/ClientLogo";
import { CopyLine } from "@/components/CopyLine";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { Sites } from "@/components/connect/Sites";
import { WakeHooks } from "@/components/connect/WakeHooks";
import { relativeTime } from "@/lib/date";
import { useCachedJson } from "@/lib/query-cache";
import { useNow } from "@/lib/use-now";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading } from "@/styles/tokens.stylex";
import type { ConnectPayload } from "@/types";

const s = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: 36 },
  steps: {
    marginTop: 14,
    marginBottom: 0,
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: text.body,
    lineHeight: leading.body,
    color: colors.fg2,
  },
  lead: { marginTop: 14, marginBottom: 0, fontSize: text.body, lineHeight: leading.body, color: colors.fg2 },
  pre: {
    marginTop: 10,
    marginBottom: 0,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    fontFamily: fonts.mono,
    fontSize: text.small,
    lineHeight: leading.body,
    overflowX: "auto",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  apps: { paddingTop: 10 },
  token: { marginTop: 16 },
  tokenTitle: { fontSize: text.small, lineHeight: leading.small, fontWeight: 500, color: colors.fg },
  hint: { margin: 0, marginTop: 2, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  row: { display: "flex", alignItems: "center", gap: 10, minHeight: 48 },
  rowName: { fontWeight: 500, fontSize: text.body },
  rowWhen: { flex: 1, minWidth: 0, fontSize: text.small, color: colors.muted },
});

const APPS = [
  { value: "claude", label: "Claude" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude-code", label: "Claude Code" },
  { value: "gemini-cli", label: "Gemini CLI" },
  { value: "cursor", label: "Cursor" },
  { value: "cherrystudio", label: "Cherry Studio" },
  { value: "other", label: "Other" },
] as const;
type App = (typeof APPS)[number]["value"];

/** Everything Unicorn is joined to: the sites it reads, and the apps that read it. */
export default function ConnectPage() {
  const doorUrl = usePanelSelector((st) => st.data?.meta.doorUrl ?? "");
  const { data: info, reload } = useCachedJson<ConnectPayload>("/panel/api/connect");
  return (
    <PageFrame title="Connect" subtitle="Sign in to your sites once, then give them all to your AI app." wide={false}>
      <div {...stylex.props(s.page)}>
        <Sites />
        <AddToApp address={info?.doorUrl ?? doorUrl} token={info?.bearerToken ?? null} />
        {info?.grants.length ? <ConnectedApps info={info} onChange={reload} /> : null}
        <section id="wake" aria-label="Wake your agent">
          <div {...stylex.props(ui.cardHead)}>
            <h2 {...stylex.props(ui.cardTitle)}>Wake your agent</h2>
            <p {...stylex.props(ui.cardSub)}>Optional. When an assessment appears, moves or its spec changes, Unicorn starts your agent once.</p>
          </div>
          <div {...stylex.props(s.apps)}>{info ? <WakeHooks csrf={info.csrf} initial={info.hooks} /> : null}</div>
        </section>
      </div>
    </PageFrame>
  );
}

function AddToApp({ address, token }: { address: string; token: string | null }) {
  const [app, setApp] = useState<App>("claude");
  const bearer = token ? `Bearer ${token}` : null;
  const config = JSON.stringify({ mcpServers: { unicorn: { url: address, ...(bearer ? { headers: { Authorization: bearer } } : {}) } } }, null, 2);
  const signsIn = app === "claude" || app === "chatgpt";
  return (
    <section aria-label="Your AI app">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Your AI app</h2>
      </div>
      <div {...stylex.props(s.apps)}>
        <SegmentedControl value={app} onChange={setApp} ariaLabel="Your AI app" options={[...APPS]} />
        {app === "claude" ? (
          <ol {...stylex.props(s.steps)}>
            <li>In Claude, open Settings, then Connectors, then Add custom connector.</li>
            <li>Paste this address and select Connect.</li>
            <li>Sign in once on the page that opens.</li>
          </ol>
        ) : app === "chatgpt" ? (
          <ol {...stylex.props(s.steps)}>
            <li>In ChatGPT, open Settings, then Apps &amp; Connectors, then Create.</li>
            <li>Paste this address and choose OAuth.</li>
            <li>Sign in once on the page that opens.</li>
          </ol>
        ) : app === "cherrystudio" ? (
          <ol {...stylex.props(s.steps)}>
            <li>Open Settings, then MCP Servers, then Add server, and pick Streamable HTTP.</li>
            <li>Paste this address{bearer ? " and add a header named Authorization with the value Bearer, a space, and the access token below" : ""}.</li>
            <li>Turn it on in a chat with a model that can use tools.</li>
          </ol>
        ) : (
          <p {...stylex.props(s.lead)}>
            {app === "cursor" ? (
              <>
                Add this to <code>~/.cursor/mcp.json</code>:
              </>
            ) : app === "other" ? (
              "For any app that reads an MCP config file:"
            ) : (
              "Run this once in your terminal:"
            )}
          </p>
        )}
        {app === "claude-code" || app === "gemini-cli" ? (
          <CopyLine what="command" prefix="$ " value={`${app === "claude-code" ? "claude" : "gemini"} mcp add --transport http unicorn ${address}${bearer ? ` --header "Authorization: ${bearer}"` : ""}`} secret={false} />
        ) : app === "cursor" || app === "other" ? (
          <pre {...stylex.props(s.pre)}>{config}</pre>
        ) : (
          <CopyLine what="address" value={address} />
        )}
        {token && !signsIn ? (
          <div {...stylex.props(s.token)}>
            <div {...stylex.props(s.tokenTitle)}>Access token</div>
            <p {...stylex.props(s.hint)}>Anyone with it can read your units, so keep it private.</p>
            <CopyLine what="access token" value={token} secret />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ConnectedApps({ info, onChange }: { info: ConnectPayload; onChange: () => Promise<void> }) {
  const { pushToast } = usePanelActions();
  const now = useNow();
  const [armed, setArmed] = useState<string | null>(null);
  const disconnect = async ({ id, name }: ConnectPayload["grants"][number]) => {
    if (armed !== id) return setArmed(id);
    setArmed(null);
    const res = await fetch("/settings/oauth/apps/revoke", { method: "POST", credentials: "same-origin", body: new URLSearchParams({ csrf: info.csrf, grantId: id }) }).catch(() => null);
    pushToast(res?.ok ? `Disconnected ${name}.` : `Couldn't disconnect ${name}. Try again.`, { tone: res?.ok ? "success" : "error" });
    await onChange();
  };
  return (
    <section aria-label="Connected apps">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Connected apps</h2>
      </div>
      {info.grants.map((app, index) => (
        <div key={app.id} {...stylex.props(s.row, index > 0 && ui.sepTop)}>
          <ClientBadge actorId={app.logo} name={app.name} size="sm" />
          <span {...stylex.props(s.rowName)}>{app.name}</span>
          <span {...stylex.props(s.rowWhen)}>{app.createdAt ? `connected ${relativeTime(new Date(app.createdAt * 1000).toISOString(), now.getTime())}` : ""}</span>
          <button type="button" onClick={() => void disconnect(app)} onBlur={() => setArmed(null)} aria-label={`Disconnect ${app.name}`} {...stylex.props(ui.btn, armed === app.id ? ui.btnDanger : ui.btnGhost, ui.btnSm)}>
            {armed === app.id ? "Click again to disconnect" : "Disconnect"}
          </button>
        </div>
      ))}
    </section>
  );
}
