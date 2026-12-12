"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Moon } from "lucide-react";
import { Select } from "@/components/Select";
import { relativeTime } from "@/lib/date";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { DreamLevel, DreamRun, DreamsInfo } from "@/types";

const s = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: 8 },
  about: { margin: 0, fontSize: text.body, color: colors.fg2 },
  meta: { margin: 0, fontSize: text.caption, color: colors.muted },
  controls: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  push: { marginLeft: "auto" },
  error: { margin: 0, fontSize: text.small, color: colors.dangerText },
  done: { margin: 0, fontSize: text.small, color: colors.fg2 },
  runs: { listStyle: "none", margin: 0, padding: 0 },
  run: { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", paddingTop: 9, paddingBottom: 9 },
  runMain: { flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 },
  runTitle: { fontSize: text.body, fontWeight: 500 },
  runMeta: { fontSize: text.caption, color: colors.muted },
  runFailed: { color: colors.dangerText },
  heading: { margin: "14px 0 2px", fontSize: text.small, fontWeight: 500 },
});

// The jobs in the student's words; the playbook ids stay out of the panel.
const JOB_LABELS: Record<string, string> = {
  consolidate: "Tidy memory",
  "catch-up": "Catch up",
  "forum-brief": "Forum brief",
  "decompose-assignment": "Assignment plans",
  "exam-prep": "Exam prep",
  "weekly-plan": "Weekly plan",
  "zoom-out": "Zoom out",
  "learn-habits": "Learn habits",
};

function tokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`;
}

function hourLabel(hour: number): string {
  const h = hour % 12 || 12;
  return `${h} ${hour < 12 ? "am" : "pm"}`;
}

function runTitle(run: DreamRun): string {
  return run.jobs.map((job) => (job.course ? `${JOB_LABELS[job.name] ?? job.name} (${job.course})` : (JOB_LABELS[job.name] ?? job.name))).join(", ");
}

function runMeta(run: DreamRun, nowMs: number): string {
  const when = relativeTime(run.at, nowMs);
  const how = run.via === "manual" ? "Dream now" : "Scheduled";
  if (!run.ok) return `${how} · ${when} · couldn't wake your agent: ${run.text}`;
  return `${how} · ${when} · about ${tokens(run.tokens)} tokens · ${run.finished ? "finished" : "woken, not finished yet"}`;
}

type Response = { ok: boolean; error?: string; text?: string; dreams?: DreamsInfo };

async function post(csrf: string, fields: Record<string, string>): Promise<Response> {
  try {
    const res = await fetch("/panel/dreams", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
      body: new URLSearchParams({ csrf, ...fields }).toString(),
    });
    return (await res.json()) as Response;
  } catch {
    return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." };
  }
}

/** Connect, step 5: how much the agent does on its own while the student is away. */
export function Dreams({ csrf, initial, hasHook, nowMs }: { csrf: string; initial: DreamsInfo; hasHook: boolean; nowMs: number }) {
  const [info, setInfo] = useState(initial);
  const [busy, setBusy] = useState<"save" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const chosen = info.levels.find((l) => l.id === info.level) ?? info.levels[0]!;

  const act = async (kind: "save" | "run", fields: Record<string, string>) => {
    setBusy(kind);
    setError(null);
    setNote(null);
    const res = await post(csrf, fields);
    setBusy(null);
    if (res.dreams) setInfo(res.dreams);
    if (!res.ok) setError(res.error ?? "That didn't work.");
    else setNote(res.text ?? null);
  };
  // A pick saves at once (shown before the server answers); the list says what each level does.
  const save = (next: { level?: DreamLevel; hour?: number }) => {
    const level = next.level ?? info.level;
    const hour = next.hour ?? info.hour;
    setInfo({ ...info, level, hour });
    void act("save", { action: "save", level, hour: String(hour) });
  };

  return (
    <div {...stylex.props(s.stack)}>
      <div {...stylex.props(s.controls)}>
        <Select<DreamLevel>
          ariaLabel="How much your agent does on its own"
          value={info.level}
          disabled={busy !== null}
          onChange={(level) => save({ level })}
          options={info.levels.map((l) => ({ value: l.id, label: l.label, about: l.weeklyTokens ? `${l.about} About ${tokens(l.weeklyTokens)} tokens a week at most.` : l.about }))}
        />
        {info.level !== "off" ? (
          <Select<string>
            ariaLabel="Earliest time a night's run starts"
            prefix="After"
            value={String(info.hour)}
            disabled={busy !== null}
            onChange={(hour) => save({ hour: Number(hour) })}
            options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }))}
          />
        ) : null}
        {info.level !== "off" ? (
          <button
            type="button"
            disabled={busy !== null || !hasHook}
            title="Wakes your agent now for whatever needs doing"
            onClick={() => void act("run", { action: "run" })}
            {...stylex.props(ui.btn, ui.btnSecondary, s.push)}
          >
            <Moon size={13} />
            <span>{busy === "run" ? "Waking…" : "Dream now"}</span>
          </button>
        ) : null}
      </div>

      <p {...stylex.props(s.about)}>{chosen.about}</p>
      {chosen.weeklyTokens > 0 ? (
        <p {...stylex.props(s.meta)}>
          This week about {tokens(info.weekTokens)} of {tokens(chosen.weeklyTokens)} tokens (an estimate), from your agent&apos;s own plan. Quiet nights use none.
        </p>
      ) : null}
      {info.level !== "off" && !hasHook ? <p {...stylex.props(s.error)}>Add a hook in step 4 first, so Unicorn can wake your agent.</p> : null}
      {error ? (
        <p role="alert" {...stylex.props(s.error)}>
          {error}
        </p>
      ) : note ? (
        <p role="status" {...stylex.props(s.done)}>
          {note}
        </p>
      ) : null}

      {info.history.length ? (
        <div>
          <h3 {...stylex.props(s.heading)}>Recent dreams</h3>
          <ul {...stylex.props(s.runs)}>
            {info.history.map((run, idx) => (
              <li key={run.id} {...stylex.props(s.run, idx > 0 && ui.sepTop)}>
                <div {...stylex.props(s.runMain)}>
                  <span {...stylex.props(s.runTitle)}>{runTitle(run)}</span>
                  <span {...stylex.props(s.runMeta, !run.ok && s.runFailed)}>{runMeta(run, nowMs)}</span>
                </div>
                {run.ok && run.link ? (
                  <a href={run.link} target="_blank" rel="noreferrer" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                    Open run
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
