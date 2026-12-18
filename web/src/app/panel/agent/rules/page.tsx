"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, Plus, X } from "lucide-react";
import { Collapse } from "@/components/Collapse";
import { Select } from "@/components/Select";
import { PageFrame } from "@/components/Shell";
import { ACTION_COPY, MODE_OPTIONS, postAgent, SITE_NAMES } from "@/lib/agent";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, leading, text } from "@/styles/tokens.stylex";
import type { AgentAction, AgentActMode, AgentPayload, AgentPolicies, AgentRule } from "@/types";

const s = stylex.create({
  section: { marginBottom: 32 },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
    paddingTop: 12,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  rowFirst: { borderTopWidth: 0 },
  rowText: { flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 },
  rowLabel: { fontSize: text.body, fontWeight: 500, color: colors.fg },
  rowAbout: { fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  intro: { margin: 0, paddingTop: 12, paddingBottom: 4, fontSize: text.small, lineHeight: leading.small, color: colors.fg2, maxWidth: 620 },
  add: {
    display: "grid",
    gridTemplateColumns: { default: "repeat(4, minmax(0, 1fr)) auto auto", "@media (max-width: 780px)": "minmax(0, 1fr)" },
    alignItems: "center",
    gap: 8,
    paddingTop: 14,
  },
  status: { fontSize: text.caption, color: colors.muted },
  statusError: { color: colors.dangerText },
});

type Site = "any" | "moodle" | "ed" | "ontrack";

const ACTIONS = Object.keys(ACTION_COPY) as AgentAction[];
const MODE_SELECT = MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label, about: option.about }));

function ruleLine(rule: AgentRule): string {
  const site = rule.source ? SITE_NAMES[rule.source] ?? rule.source : null;
  const where = [rule.unit ? `in ${rule.unit}` : null, site ? `on ${site}` : null].filter(Boolean).join(" ");
  return `${ACTION_COPY[rule.action].label} ${where || "everywhere"}`;
}

export default function AgentRulesPage() {
  const { data } = usePanelData();
  const [payload, setPayload] = useState<AgentPayload | null>(null);
  const [policies, setPolicies] = useState<AgentPolicies | null>(null);
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ action: AgentAction; site: Site; unit: string; mode: AgentActMode }>({ action: "submit", site: "any", unit: "any", mode: "approve" });

  useEffect(() => {
    fetch("/panel/api/agent?kind=wake", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: AgentPayload) => {
        if (json.ok) {
          setPayload(json);
          setPolicies(json.policies);
        }
      })
      .catch(() => setState({ ok: false, text: "Couldn't load your permissions. Reload to try again." }));
  }, []);

  const unitOptions = useMemo(() => {
    const codes = [...new Set((data?.units ?? []).map((unit) => unit.code))].sort();
    return [{ value: "any", label: "Any unit" }, ...codes.map((code) => ({ value: code, label: code }))];
  }, [data]);

  const save = async (next: AgentPolicies) => {
    const before = policies;
    setPolicies(next);
    setState({ ok: true, text: "Saving…" });
    const res = await postAgent<{ policies?: AgentPolicies }>("/panel/agent/rules", { csrf: payload?.csrf ?? "", policies: JSON.stringify(next) });
    if (res.ok && res.policies) {
      setPolicies(res.policies);
      setState({ ok: true, text: "Saved. Your agent follows this from its next action." });
    } else {
      setPolicies(before);
      setState({ ok: false, text: res.error ?? "That didn't save. Try again." });
    }
  };

  const demo = Boolean(payload?.demo);
  const statusLine = state ? (
    <span role="status" {...stylex.props(s.status, !state.ok && s.statusError)}>
      {state.text}
    </span>
  ) : null;

  return (
    <PageFrame
      title="Permissions"
      subtitle="What your agent may do on Moodle, Ed and OnTrack as you"
      wide={false}
      actions={
        <Link href="/panel/agent/" {...stylex.props(ui.btn, ui.btnGhost)}>
          <ArrowLeft size={14} aria-hidden="true" />
          Activity
        </Link>
      }
    >
      <section {...stylex.props(ui.card, s.section)} aria-labelledby="every-unit">
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 id="every-unit" {...stylex.props(ui.cardTitle)}>
            In every unit
          </h2>
          {statusLine}
        </div>
        <p {...stylex.props(s.intro)}>Reading is always allowed. Anything that writes as you can wait for your yes in the chat, wait for you here, or never happen.</p>
        {policies
          ? ACTIONS.map((action, index) => (
              <div key={action} {...stylex.props(s.row, index === 0 && s.rowFirst)}>
                <div {...stylex.props(s.rowText)}>
                  <span {...stylex.props(s.rowLabel)}>{ACTION_COPY[action].label}</span>
                  <span {...stylex.props(s.rowAbout)}>{ACTION_COPY[action].about}</span>
                </div>
                <Select
                  variant="inline"
                  size="sm"
                  ariaLabel={`${ACTION_COPY[action].label}: when`}
                  disabled={demo}
                  value={policies.defaults[action]}
                  options={MODE_SELECT}
                  onChange={(mode) => void save({ ...policies, defaults: { ...policies.defaults, [action]: mode } })}
                />
              </div>
            ))
          : <div {...stylex.props(ui.empty)}>Loading…</div>}
      </section>

      <section {...stylex.props(ui.card)} aria-labelledby="exceptions">
        <div {...stylex.props(ui.cardHeadRow)}>
          <h2 id="exceptions" {...stylex.props(ui.cardTitle)}>
            Exceptions
          </h2>
        </div>
        <p {...stylex.props(s.intro)}>For one unit or one site. The most specific rule wins; if two match equally, the stricter one does.</p>
        {policies?.rules.map((rule, index) => (
          <div key={`${rule.action}-${rule.source}-${rule.unit}-${index}`} {...stylex.props(s.row, index === 0 && s.rowFirst)}>
            <div {...stylex.props(s.rowText)}>
              <span {...stylex.props(s.rowLabel)}>{ruleLine(rule)}</span>
              <span {...stylex.props(s.rowAbout)}>{MODE_OPTIONS.find((option) => option.value === rule.mode)?.label}</span>
            </div>
            <button
              type="button"
              disabled={demo}
              aria-label={`Remove: ${ruleLine(rule)}`}
              onClick={() => void save({ ...policies, rules: policies.rules.filter((_, i) => i !== index) })}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              <X size={13} aria-hidden="true" />
              Remove
            </button>
          </div>
        ))}
        {policies && !adding ? (
          <div style={{ paddingTop: policies.rules.length ? 12 : 4 }}>
            <button type="button" disabled={demo} onClick={() => setAdding(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              <Plus size={13} aria-hidden="true" />
              Add an exception
            </button>
          </div>
        ) : null}
        <Collapse open={Boolean(policies) && adding}>
        {policies ? (
          <div {...stylex.props(s.add)}>
            <Select
              variant="field"
              size="sm"
              ariaLabel="Action"
              value={draft.action}
              options={ACTIONS.map((action) => ({ value: action, label: ACTION_COPY[action].label }))}
              onChange={(action) => setDraft((d) => ({ ...d, action }))}
            />
            <Select
              variant="field"
              size="sm"
              ariaLabel="Unit"
              value={draft.unit}
              options={unitOptions}
              onChange={(unit) => setDraft((d) => ({ ...d, unit }))}
            />
            <Select<Site>
              variant="field"
              size="sm"
              ariaLabel="Site"
              value={draft.site}
              options={[
                { value: "any", label: "Any site" },
                { value: "moodle", label: "Moodle" },
                { value: "ed", label: "Ed" },
                { value: "ontrack", label: "OnTrack" },
              ]}
              onChange={(site) => setDraft((d) => ({ ...d, site }))}
            />
            <Select variant="field" size="sm" ariaLabel="When" value={draft.mode} options={MODE_SELECT} onChange={(mode) => setDraft((d) => ({ ...d, mode }))} />
            <button
              type="button"
              disabled={demo || (draft.unit === "any" && draft.site === "any")}
              title={draft.unit === "any" && draft.site === "any" ? "Pick a unit or a site; for everywhere, use the list above." : undefined}
              onClick={() => {
                setAdding(false);
                void save({
                  ...policies,
                  rules: [...policies.rules, { action: draft.action, source: draft.site === "any" ? null : draft.site, unit: draft.unit === "any" ? null : draft.unit, mode: draft.mode }],
                });
              }}
              {...stylex.props(ui.btn, ui.btnSm)}
            >
              Add
            </button>
            <button type="button" onClick={() => setAdding(false)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Cancel
            </button>
          </div>
        ) : null}
        </Collapse>
      </section>
    </PageFrame>
  );
}
