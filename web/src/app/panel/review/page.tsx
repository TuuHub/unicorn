"use client";

import React, { useCallback, useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowUpRight, Check, Pencil, X } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { relativeTime } from "@/lib/date";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text } from "@/styles/tokens.stylex";

// What agents wrote onto the course cards and the profile, for the student to confirm, fix or
// reject before an agent relies on it; and each unit's card as agents read it.

type Status = "detected" | "proposed" | "confirmed" | "rejected";
interface Fact {
  id?: string;
  scope?: string;
  field: string;
  value: string;
  status: Status;
  origin: "detected" | "handbook" | "agent" | "student";
  quote?: string | null;
  sourceUrl?: string | null;
  author?: string | null;
  at?: string | null;
}
interface Card {
  unit: string;
  title: string | null;
  sources: string[];
  facts: Fact[];
  handbook: { url: string; title: string; creditPoints: number | null; assessments: Array<{ name: string; weight: number | null; hurdle: string | null }>; requisites: string[] } | null;
  handbookError: string | null;
}
interface Payload {
  ok: boolean;
  pending: Array<Fact & { scope: string }>;
  profile: Fact[];
  cards: Card[];
}

const FIELD_LABEL: Record<string, string> = {
  ai_policy: "AI use",
  grades_in: "Grades published in",
  submit_in: "Submit work in",
  ask_in: "Ask questions in",
  sources: "Used in this unit",
  hurdle: "Hurdles",
  late_policy: "Late work",
  major: "Course",
  year: "Year",
  goal: "Goal",
  writing_style: "Writing style",
};
const label = (field: string) => FIELD_LABEL[field] ?? field.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const STATUS_TEXT: Record<Status, string> = {
  detected: "Worked out by unicorn",
  proposed: "Written by an agent, not checked",
  confirmed: "Checked by you",
  rejected: "Rejected",
};

const s = stylex.create({
  section: { marginBottom: 28 },
  heading: { fontSize: text.body, fontWeight: 600, margin: "0 0 8px" },
  hint: { fontSize: text.small, color: colors.fg2, margin: "0 0 12px" },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(140px, 200px) 1fr auto",
    gap: 12,
    alignItems: "start",
    paddingTop: 10,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  field: { fontSize: text.small, color: colors.fg2, paddingTop: 2 },
  value: { fontSize: text.body, minWidth: 0, overflowWrap: "anywhere" },
  meta: { fontSize: text.small, color: colors.muted, marginTop: 4 },
  quote: {
    fontSize: text.small,
    color: colors.fg2,
    marginTop: 6,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.border,
  },
  actions: { display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" },
  unitHead: { display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 4 },
  unitCode: { fontSize: text.body, fontWeight: 600 },
  unitTitle: { fontSize: text.body, color: colors.fg2 },
  link: { display: "inline-flex", alignItems: "center", gap: 3, fontSize: text.small, color: colors.fg2 },
  addForm: { display: "grid", gridTemplateColumns: "140px 180px 1fr auto", gap: 8, alignItems: "center" },
  error: { fontSize: text.small, color: colors.dangerText, marginTop: 8 },
  pill: { fontSize: text.small, color: colors.fg2, backgroundColor: colors.surface2, borderRadius: radii.xs, paddingInline: 6, paddingBlock: 1 },
});

function post(csrf: string, fields: Record<string, string>) {
  return fetch("/panel/review", {
    method: "POST",
    credentials: "same-origin",
    headers: { "x-unicorn-ajax": "1", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf, ...fields }),
  }).then(async (r) => (await r.json()) as { ok: boolean; error?: string });
}

function FactRow({ fact, csrf, onDone, decidable }: { fact: Fact; csrf: string; onDone: () => void; decidable: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(fact.value);
  const [error, setError] = useState<string | null>(null);
  const act = (action: "confirm" | "reject", value?: string) =>
    post(csrf, { action, id: fact.id ?? "", ...(value ? { value } : {}) }).then((res) => (res.ok ? onDone() : setError(res.error ?? "That didn't save.")));
  const who = fact.origin === "agent" ? fact.author || "An agent" : fact.origin === "student" ? "You" : fact.origin === "handbook" ? "The handbook" : "unicorn";
  return (
    <div {...stylex.props(s.row)}>
      <div {...stylex.props(s.field)}>
        {fact.scope && fact.scope !== "profile" ? <span {...stylex.props(s.pill)}>{fact.scope}</span> : null} {label(fact.field)}
      </div>
      <div {...stylex.props(s.value)}>
        {editing ? (
          <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`New value for ${label(fact.field)}`} {...stylex.props(ui.input)} />
        ) : (
          fact.value
        )}
        {fact.quote ? <div {...stylex.props(s.quote)}>“{fact.quote}”</div> : null}
        <div {...stylex.props(s.meta)}>
          {STATUS_TEXT[fact.status]} · {who}
          {fact.at ? ` · ${relativeTime(fact.at, Date.now())}` : ""}
          {fact.sourceUrl ? (
            <>
              {" · "}
              <a href={fact.sourceUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
                Source <ArrowUpRight size={11} aria-hidden="true" />
              </a>
            </>
          ) : null}
        </div>
        {error ? <div {...stylex.props(s.error)} role="alert">{error}</div> : null}
      </div>
      {decidable && fact.id ? (
        <div {...stylex.props(s.actions)}>
          {editing ? (
            <>
              <button type="button" onClick={() => act("confirm", draft)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                <Check size={13} aria-hidden="true" /> Save
              </button>
              <button type="button" onClick={() => { setEditing(false); setDraft(fact.value); }} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => act("confirm")} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                <Check size={13} aria-hidden="true" /> Right
              </button>
              <button type="button" onClick={() => setEditing(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                <Pencil size={13} aria-hidden="true" /> Fix
              </button>
              <button type="button" onClick={() => act("reject")} aria-label={`Reject ${label(fact.field)}`} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                <X size={13} aria-hidden="true" /> Wrong
              </button>
            </>
          )}
        </div>
      ) : (
        <div />
      )}
    </div>
  );
}

function AddFact({ csrf, units, onDone }: { csrf: string; units: string[]; onDone: () => void }) {
  const [scope, setScope] = useState("profile");
  const [field, setField] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    post(csrf, { action: "add", scope, field: field.trim().toLowerCase().replace(/\s+/g, "_"), value }).then((res) => {
      if (!res.ok) return setError(res.error ?? "That didn't save.");
      setField("");
      setValue("");
      setError(null);
      onDone();
    });
  };
  return (
    <form onSubmit={save}>
      <div {...stylex.props(s.addForm)}>
        <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="About" {...stylex.props(ui.input)}>
          <option value="profile">About me</option>
          {units.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
        <input value={field} onChange={(e) => setField(e.target.value)} placeholder="What (e.g. AI use)" aria-label="What" {...stylex.props(ui.input)} />
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="What's true" aria-label="Value" {...stylex.props(ui.input)} />
        <button type="submit" disabled={!field.trim() || !value.trim()} {...stylex.props(ui.btn)}>
          Add
        </button>
      </div>
      {error ? <div {...stylex.props(s.error)} role="alert">{error}</div> : null}
    </form>
  );
}

export default function ReviewPage() {
  const { data } = usePanelData();
  const csrf = data?.meta.csrf ?? "";
  const [payload, setPayload] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    fetch("/panel/api/review", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json())
      .then((json: Payload) => (json.ok ? setPayload(json) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const pending = payload?.pending ?? [];
  return (
    <PageFrame
      title="Review"
      subtitle={pending.length ? `${pending.length} ${pending.length === 1 ? "entry" : "entries"} from your agents to check` : "What your agents know about you and your units"}
      wide={false}
    >
      {!payload ? (
        <p {...stylex.props(s.hint)}>{failed ? "Couldn't load your course cards. Reload the page." : "Loading…"}</p>
      ) : (
        <>
          <section {...stylex.props(s.section)}>
            <h2 {...stylex.props(s.heading)}>To check</h2>
            <p {...stylex.props(s.hint)}>Agents read these before they help you. Until you say they're right, agents treat them as unchecked.</p>
            {pending.length ? (
              pending.map((fact) => <FactRow key={fact.id} fact={fact} csrf={csrf} onDone={load} decidable />)
            ) : (
              <p {...stylex.props(s.meta)}>Nothing waiting. When an agent writes down something about a unit or about you, it shows up here.</p>
            )}
          </section>

          <section {...stylex.props(s.section)}>
            <h2 {...stylex.props(s.heading)}>About you</h2>
            {payload.profile.length ? (
              payload.profile.map((fact, index) => <FactRow key={fact.id ?? `p${index}`} fact={fact} csrf={csrf} onDone={load} decidable={fact.status === "proposed"} />)
            ) : (
              <p {...stylex.props(s.meta)}>Nothing yet. Add your course, year or how you like to work below.</p>
            )}
          </section>

          {payload.cards.map((card) => (
            <section key={card.unit} {...stylex.props(s.section)}>
              <div {...stylex.props(s.unitHead)}>
                <span {...stylex.props(s.unitCode)}>{card.unit}</span>
                <span {...stylex.props(s.unitTitle)}>{card.handbook?.title ?? card.title ?? ""}</span>
                {card.handbook ? (
                  <a href={card.handbook.url} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
                    Handbook <ArrowUpRight size={11} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
              {card.facts.map((fact, index) => (
                <FactRow key={fact.id ?? `${card.unit}-${index}`} fact={fact} csrf={csrf} onDone={load} decidable={fact.status === "proposed"} />
              ))}
              {card.handbook?.assessments.length ? (
                <div {...stylex.props(s.row)}>
                  <div {...stylex.props(s.field)}>Assessments</div>
                  <div {...stylex.props(s.value)}>
                    {card.handbook.assessments.map((a) => `${a.name}${a.weight !== null ? ` (${a.weight}%)` : ""}${a.hurdle ? ", hurdle" : ""}`).join(" · ")}
                    <div {...stylex.props(s.meta)}>From the handbook</div>
                  </div>
                  <div />
                </div>
              ) : null}
            </section>
          ))}

          <section {...stylex.props(s.section)}>
            <h2 {...stylex.props(s.heading)}>Tell your agents something</h2>
            <p {...stylex.props(s.hint)}>What you add here counts as checked. Agents see it on the card the next time they look.</p>
            <AddFact csrf={csrf} units={payload.cards.map((card) => card.unit)} onDone={load} />
          </section>
        </>
      )}
    </PageFrame>
  );
}
