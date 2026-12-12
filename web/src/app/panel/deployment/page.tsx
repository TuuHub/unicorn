"use client";

import React, { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Download, RefreshCw } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { SettingsTabs } from "@/components/SettingsTabs";
import { relativeTime } from "@/lib/date";
import { usePanelActions, usePanelData, usePanelSync } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";

const SPLIT = "@media (max-width: 960px)";

const s = stylex.create({
  facts: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    marginTop: 14,
  },
  fact: {
    paddingTop: 14,
    paddingBottom: 14,
    paddingLeft: 16,
    paddingRight: 16,
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: colors.separator,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [SPLIT]: "minmax(0, 1fr)",
    },
    gap: 16,
    marginTop: 16,
    alignItems: "start",
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 9,
    paddingBottom: 9,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  rowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  code: {
    fontFamily: fonts.mono,
    fontSize: text.caption,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: radii.pill,
    flexShrink: 0,
  },
});

const BINDINGS = [
  { name: "ADMIN_TOKEN", purpose: "Signs you in to this panel", required: true },
  { name: "MCP_TOKEN", purpose: "Lets your agent through the door", required: true },
  { name: "DB", purpose: "D1 database", required: true },
  { name: "SCHEDULER", purpose: "Runs the hourly sync", required: true },
  { name: "OAUTH_KV", purpose: "Keeps connector sign-ins", required: true },
  { name: "BROWSER", purpose: "Sign in to Moodle from Sources", required: false },
];

export default function DeploymentPage() {
  const { data } = usePanelData();
  const { syncing } = usePanelSync();
  const { syncNow } = usePanelActions();
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current !== null) window.clearTimeout(copyTimer.current); }, []);
  if (!data) return null;

  const info = data.meta.deployment;
  const nowMs = Date.parse(data.meta.now);
  const totalItems = Object.values(data.meta.itemCounts).reduce((a, b) => a + b, 0);

  if (!info) {
    return (
      <PageFrame title="Settings" wide={false}>
        <SettingsTabs active="deployment" />
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>Managed by your hosted provider.</div>
        </section>
      </PageFrame>
    );
  }

  const endpoints = [
    { label: "MCP door", url: `${info.origin}/mcp` },
    { label: "Panel", url: `${info.origin}/panel` },
    { label: "Health", url: `${info.origin}/health` },
  ];

  const copy = (url: string) => {
    navigator.clipboard?.writeText(url).then(() => {
      setCopiedUrl(url);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedUrl((cur) => (cur === url ? null : cur)), 1400);
    });
  };

  return (
    <PageFrame title="Settings" wide={false}>
      <SettingsTabs active="deployment" />
      <section {...stylex.props(ui.card)}>
        <div {...stylex.props(ui.cardHeadRow)}>
          <div>
            <h2 {...stylex.props(ui.cardTitle)}>{info.database ? "Everything is running" : "Database unreachable"}</h2>
            <p {...stylex.props(ui.cardSub)}>
              {data.meta.lastCycle.at ? `Last sync ${relativeTime(data.meta.lastCycle.at, nowMs)}` : "Waiting for first sync"}
            </p>
          </div>
          <button type="button" disabled={syncing} onClick={() => void syncNow()} {...stylex.props(ui.btn, ui.btnSecondary)}>
            <RefreshCw size={13} />
            <span>{syncing ? "Syncing…" : "Sync now"}</span>
          </button>
        </div>
        <div {...stylex.props(s.facts)}>
          <div {...stylex.props(s.fact)}>
            <div {...stylex.props(ui.muted, ui.small)}>Database</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{info.database ? "Connected" : "Error"}</div>
          </div>
          <div {...stylex.props(s.fact)}>
            <div {...stylex.props(ui.muted, ui.small)}>Scheduler</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{data.meta.schedulerRunning ? "Running" : "Stopped"}</div>
          </div>
          <div {...stylex.props(s.fact)}>
            <div {...stylex.props(ui.muted, ui.small)}>Items indexed</div>
            <div style={{ fontWeight: 600, marginTop: 4 }} className="tabular">
              {totalItems}
            </div>
          </div>
          <div {...stylex.props(s.fact)} style={{ borderRight: "none" }}>
            <div {...stylex.props(ui.muted, ui.small)}>Retention</div>
            <div style={{ fontWeight: 600, marginTop: 4 }} className="tabular">
              {info.retentionDays} days
            </div>
          </div>
        </div>
      </section>

      <div {...stylex.props(s.grid)}>
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardHead)}>
            <h2 {...stylex.props(ui.cardTitle)}>Bindings & secrets</h2>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            {BINDINGS.map((b, idx) => {
              const present = info.bindings[b.name] !== false;
              return (
                <div key={b.name} {...stylex.props(s.row, idx === 0 && s.rowFirst)}>
                  <div>
                    <div {...stylex.props(ui.mono)} style={{ fontSize: text.small, fontWeight: 500 }}>
                      {b.name}
                    </div>
                    <div {...stylex.props(ui.muted, ui.small)}>{b.purpose}</div>
                  </div>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: text.small }}>
                    <span
                      {...stylex.props(s.dot)}
                      style={{ backgroundColor: present ? "#3aa76a" : b.required ? "#e5484d" : "#a3a2ad" }}
                    />
                    <span>{present ? "Set" : b.required ? "Missing" : "Optional"}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Endpoints</h2>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              {endpoints.map((ep, idx) => (
                <div key={ep.label} {...stylex.props(s.row, idx === 0 && s.rowFirst)}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: text.body }}>{ep.label}</div>
                    <div {...stylex.props(s.code)}>{ep.url}</div>
                  </div>
                  <button type="button" onClick={() => copy(ep.url)} aria-label={`Copy ${ep.label}`} {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}>
                    {copiedUrl === ep.url ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Your data</h2>
              <p {...stylex.props(ui.cardSub)}>Download memory, plans, briefs and settings as JSON.</p>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              <a href="/panel/export" {...stylex.props(ui.btn, ui.btnSecondary)}>
                <Download size={13} />
                <span>Export JSON</span>
              </a>
            </div>
          </section>
        </div>
      </div>
    </PageFrame>
  );
}
