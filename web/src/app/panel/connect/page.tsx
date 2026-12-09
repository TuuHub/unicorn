"use client";

import React, { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Plug } from "lucide-react";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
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
    fontSize: 12.5,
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
    fontSize: 12.5,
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
    fontSize: 13.5,
    color: colors.fg2,
  },
});

function CopyLine({ value, prefix }: { value: string; prefix?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };
  return (
    <div {...stylex.props(s.cmd)}>
      <code {...stylex.props(s.cmdCode)}>
        {prefix ? <span style={{ opacity: 0.5 }}>{prefix}</span> : null}
        {value}
      </code>
      <button type="button" onClick={copy} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
        {copied ? <Check size={13} /> : <Copy size={13} />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

export default function ConnectPage() {
  const { data } = usePanel();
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

  return (
    <PageFrame
      title="Connect your AI"
      subtitle="Use unicorn from Claude, ChatGPT, Gemini or any MCP client"
      wide={false}
    >
      <section {...stylex.props(ui.card)} style={{ marginBottom: 16 }}>
        <div {...stylex.props(ui.cardHead)}>
          <h2 {...stylex.props(ui.cardTitle)}>Door address</h2>
          <p {...stylex.props(ui.cardSub)}>Every client connects to this MCP endpoint.</p>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          <CopyLine value={doorUrl} />
          {info?.bearerToken ? (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{info.bearerLabel}</div>
              <CopyLine value={info.bearerToken} />
            </div>
          ) : null}
        </div>
      </section>

      <section {...stylex.props(ui.card)} style={{ marginBottom: 16 }}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 {...stylex.props(ui.cardTitle)}>Setup guide</h2>
          <SegmentedControl
            layoutKey="connect-client"
            value={client}
            onChange={setClient}
            ariaLabel="AI client"
            options={[
              { value: "claude", label: "Claude" },
              { value: "chatgpt", label: "ChatGPT" },
              { value: "claude-code", label: "Claude Code" },
              { value: "gemini-cli", label: "Gemini CLI" },
              { value: "cursor", label: "Cursor" },
              { value: "cherrystudio", label: "Cherry Studio" },
              { value: "mcp", label: "JSON" },
            ]}
          />
        </div>
        <div {...stylex.props(ui.cardBody)}>
          {client === "claude" ? (
            <ol {...stylex.props(s.steps)}>
              <li>Open Claude Settings → Connectors → Add custom connector.</li>
              <li>Paste your Door address above and click Connect.</li>
              <li>Sign in once on the consent screen — Claude automatically discovers all tools and playbooks.</li>
            </ol>
          ) : client === "chatgpt" ? (
            <ol {...stylex.props(s.steps)}>
              <li>Open ChatGPT Settings → Apps & Connectors → Create.</li>
              <li>Paste your Door address above with OAuth authentication.</li>
              <li>Start a chat and ask: “Catch me up.”</li>
            </ol>
          ) : client === "claude-code" ? (
            <>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "0 0 6px" }}>
                Run once in your terminal:
              </p>
              <CopyLine
                prefix="$ "
                value={`claude mcp add --transport http unicorn ${doorUrl}${info?.bearerToken ? ` --header "Authorization: Bearer ${token}"` : ""}`}
              />
            </>
          ) : client === "gemini-cli" ? (
            <>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "0 0 6px" }}>
                Run once in your terminal:
              </p>
              <CopyLine
                prefix="$ "
                value={`gemini mcp add --transport http unicorn ${doorUrl}${info?.bearerToken ? ` --header "Authorization: Bearer ${token}"` : ""}`}
              />
            </>
          ) : client === "cherrystudio" ? (
            <ol {...stylex.props(s.steps)}>
              <li>Open Settings → MCP Servers → Add server, type Streamable HTTP.</li>
              <li>Paste your Door address above{info?.bearerToken ? " and add the header Authorization: Bearer <your token>" : ""}.</li>
              <li>Turn the server on in a chat with DeepSeek, Qwen, Kimi or any model that can call tools.</li>
            </ol>
          ) : client === "cursor" ? (
            <>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                Add to <code>~/.cursor/mcp.json</code>:
              </p>
              <pre {...stylex.props(s.pre)}>{mcpSnippet}</pre>
            </>
          ) : (
            <pre {...stylex.props(s.pre)}>{mcpSnippet}</pre>
          )}
        </div>
      </section>

      <section {...stylex.props(ui.card)}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 {...stylex.props(ui.cardTitle)}>Connected apps</h2>
          <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
            {info ? info.grants.length : "—"}
          </span>
        </div>
        <div {...stylex.props(ui.cardBody)}>
          {!info ? (
            <div {...stylex.props(ui.empty)}>Loading connected apps…</div>
          ) : info.grants.length === 0 ? (
            <div {...stylex.props(ui.empty)}>
              <Plug size={20} strokeWidth={1.6} style={{ opacity: 0.45 }} />
              <span>No OAuth apps connected yet. Connect Claude or ChatGPT above.</span>
            </div>
          ) : (
            info.grants.map((g, idx) => (
              <div
                key={g.id}
                {...stylex.props(idx > 0 && ui.sepTop)}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "10px 0",
                }}
              >
                <div>
                  <div style={{ fontWeight: 550 }}>{g.clientName ?? g.clientId}</div>
                  <div {...stylex.props(ui.muted, ui.small)}>{g.scope.join(", ") || "mcp"}</div>
                </div>
                <form method="post" action="/panel/connect/revoke" style={{ margin: 0 }}>
                  <input type="hidden" name="csrf" value={info.csrf} />
                  <input type="hidden" name="grantId" value={g.id} />
                  <button type="submit" {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}>
                    Revoke
                  </button>
                </form>
              </div>
            ))
          )}
        </div>
      </section>
    </PageFrame>
  );
}
