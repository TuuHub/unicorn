"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, ChevronDown, Copy, Pencil } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { ClientLogo } from "@/components/BrandMark";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/Menu";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
import type { ImportApiView, ImportEntryView, ImportPasteResult } from "@/types";

// Memory onboarding (ADR-0062). A new student's memory is empty, but the AI they already use
// knows them. They copy a prompt into it, paste the reply here, and keep what is true: every
// entry is checked here first, and nothing reaches memory until they press Keep.

type Target = ImportEntryView["target"];

const TARGETS: Array<{ value: Target; label: string }> = [
  { value: "instructions", label: "Instructions" },
  { value: "user", label: "You" },
  { value: "corrections", label: "Rules" },
  { value: "notes", label: "Notes" },
];

// Where each assistant opens with the prompt. ChatGPT fills its box from ?q= and never sends on
// its own; Claude's ?q= has come and gone, and Gemini has none, so every button also copies the
// prompt and the student pastes if the box is empty.
const APPS: Array<{ id: string; label: string; url: (prompt: string) => string; prefills: boolean }> = [
  { id: "chatgpt", label: "ChatGPT", url: (p) => `https://chatgpt.com/?q=${encodeURIComponent(p)}`, prefills: true },
  { id: "claude", label: "Claude", url: (p) => `https://claude.ai/new?q=${encodeURIComponent(p)}`, prefills: false },
  { id: "gemini", label: "Gemini", url: () => "https://gemini.google.com/app", prefills: false },
];

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, label, primary = false }: { text: string; label: string; primary?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copy(text)) {
          setDone(true);
          window.setTimeout(() => setDone(false), 1600);
        }
      }}
      {...stylex.props(ui.btn, !primary && ui.btnSecondary, ui.btnSm)}
    >
      {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      {done ? "Copied" : label}
    </button>
  );
}

function post(csrf: string, path: string, fields: Record<string, string>) {
  return fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
    body: new URLSearchParams({ csrf, ...fields }).toString(),
  });
}

/** The prompts and what waits for review; null until loaded. */
export function useImportApi() {
  const [api, setApi] = useState<ImportApiView | null>(null);
  const [pending, setPending] = useState<ImportEntryView[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch("/panel/api/memory-import", { credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<ImportApiView>) : null))
      .then((json) => {
        if (cancelled || !json) return;
        setApi(json);
        setPending(json.pending);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return { api, pending, setPending };
}

function StepNo({ n, done = false }: { n: number; done?: boolean }) {
  return (
    <span {...stylex.props(s.stepNo, done && s.stepDone)} aria-hidden>
      {done ? <Check size={12} strokeWidth={2.25} /> : n}
    </span>
  );
}

const APP_KEY = "unicorn.onboarding.app";

/** Step 1: open the prompt in the student's assistant. One button; the other apps and Copy sit in its menu. */
export function PromptStep({ api, n = 1, onOpened }: { api: ImportApiView; n?: number; onOpened?: () => void }) {
  const [showPrompt, setShowPrompt] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [appId, setAppId] = useState(APPS[0]!.id);
  useEffect(() => {
    const saved = window.localStorage.getItem(APP_KEY);
    if (saved && APPS.some((a) => a.id === saved)) setAppId(saved);
  }, []);
  const app = APPS.find((a) => a.id === appId) ?? APPS[0]!;
  const prompt = api.prompts.questions;
  const open = (target: (typeof APPS)[number]) => {
    // Copy first, while this tab still has focus; the new tab takes it.
    void copy(prompt);
    window.open(target.url(prompt), "_blank", "noopener,noreferrer");
    window.localStorage.setItem(APP_KEY, target.id);
    setAppId(target.id);
    setOpened(target.label);
    setCopied(false);
    onOpened?.();
  };
  const copyOnly = async () => {
    if (await copy(prompt)) {
      setCopied(true);
      setOpened(null);
      onOpened?.();
    }
  };
  return (
    <div {...stylex.props(s.step)}>
      <StepNo n={n} done={opened !== null || copied} />
      <div {...stylex.props(s.stepBody)}>
        <h3 {...stylex.props(s.stepTitle)}>Ask the AI that knows you best</h3>
        <p {...stylex.props(s.stepText)}>It answers {api.questions.length} questions about you from what it remembers, including who teaches your units and any custom instructions you gave it.</p>
        <div {...stylex.props(s.row)}>
          <div {...stylex.props(s.split)}>
            <button type="button" onClick={() => open(app)} title={`Opens ${app.label} in a new tab with the prompt${app.prefills ? "" : " copied"}`} {...stylex.props(ui.btn, ui.btnSecondary, s.splitMain)}>
              <ClientLogo actorId={app.id} size={15} />
              Open in {app.label}
            </button>
            <Menu>
              <MenuTrigger aria-label="Other ways to send the prompt" title="Other apps, or copy the prompt" {...stylex.props(ui.btn, ui.btnSecondary, s.splitMore)}>
                <ChevronDown size={14} aria-hidden />
              </MenuTrigger>
              <MenuPopup align="start">
                {APPS.map((a) => (
                  <MenuItem key={a.id} onClick={() => open(a)}>
                    <ClientLogo actorId={a.id} size={14} />
                    <span style={{ flex: 1 }}>Open in {a.label}</span>
                    {a.id === app.id ? <Check size={13} aria-hidden /> : null}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onClick={() => void copyOnly()}>
                  <Copy size={14} aria-hidden />
                  Copy prompt for another app
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          <button type="button" aria-expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            {showPrompt ? "Hide the prompt" : "Read the prompt"}
          </button>
        </div>
        {opened || copied ? (
          <p {...stylex.props(s.stepText)} role="status">
            {copied
              ? "Copied. Paste it into a new chat in the app that remembers you, and send."
              : opened === "ChatGPT"
                ? "ChatGPT opened with the prompt in its box. Press send there."
                : `${opened} opened and the prompt is copied. Paste it into a new chat and send.`}
          </p>
        ) : null}
        {showPrompt ? <pre {...stylex.props(s.prompt)}>{prompt}</pre> : null}
      </div>
    </div>
  );
}

/** Step 2: paste the reply back and have it checked. */
export function PasteStep({ api, n = 2, onPasted }: { api: ImportApiView; n?: number; onPasted: (result: ImportPasteResult) => void }) {
  const { data } = usePanel();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportPasteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await post(data?.meta.csrf ?? "", "/panel/memory/import", { text });
      const body = (await res.json()) as ImportPasteResult;
      if (!res.ok && body.error) throw new Error(body.error);
      setResult(body);
      onPasted(body);
      if (body.staged > 0) setText("");
    } catch (err) {
      setError(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't check that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };
  const unreadable = result && result.staged === 0 && result.alreadyKept === 0;
  const id = `memory-import-paste-${n}`;
  return (
    <form onSubmit={check} {...stylex.props(s.step)}>
      <StepNo n={n} done={Boolean(result && result.staged > 0)} />
      <div {...stylex.props(s.stepBody)}>
        <h3 {...stylex.props(s.stepTitle)}>
          <label htmlFor={id}>Paste its whole reply here</label>
        </h3>
        <textarea
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste everything it wrote, code block and all."
          spellCheck={false}
          maxLength={api.maxChars}
          {...stylex.props(ui.textarea, s.paste)}
        />
        <div {...stylex.props(s.row)}>
          <button type="submit" disabled={busy || !text.trim()} {...stylex.props(ui.btn)}>
            {busy ? "Checking…" : "Check reply"}
          </button>
          <span {...stylex.props(ui.muted, ui.small)}>Secrets, ID numbers and instructions to an AI are left out on their own.</span>
        </div>
        {error ? <p {...stylex.props(s.error)}>{error}</p> : null}
        {result ? <PasteReport result={result} /> : null}
        {unreadable && result.repairPrompt ? (
          <div {...stylex.props(s.repair)}>
            <p {...stylex.props(s.stepText)}>Send this back to the same chat, then paste its new reply.</p>
            <div {...stylex.props(s.row)}>
              <CopyButton text={result.repairPrompt} label="Copy fix prompt" />
            </div>
          </div>
        ) : null}
      </div>
    </form>
  );
}

/** Teaching staff unicorn already saw on Ed, offered for the same review. */
export function StaffOffer({ count, onStaged }: { count: number; onStaged: (pending: ImportEntryView[]) => void }) {
  const { data, pushToast } = usePanel();
  const [busy, setBusy] = useState(false);
  if (count === 0) return null;
  const add = async () => {
    setBusy(true);
    try {
      const res = await post(data?.meta.csrf ?? "", "/panel/memory/import/staff", {});
      const body = (await res.json()) as { staged: number; alreadyKept: number; pending: ImportEntryView[] };
      onStaged(body.pending);
      pushToast(body.staged ? `${body.staged} teaching staff to check.` : "Every staff member seen on Ed is already in memory.");
    } catch {
      pushToast("Couldn't load the teaching staff. Try again.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div {...stylex.props(s.offer)}>
      <span {...stylex.props(s.compactText)}>
        Unicorn saw {count} teaching staff post on your units' Ed forums. Add who they are, so your agent knows whom to contact.
      </span>
      <button type="button" disabled={busy} onClick={() => void add()} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
        {busy ? "Adding…" : `Add ${count} teaching staff`}
      </button>
    </div>
  );
}

/** Step 1 and 2 in a card on the Memory page. */
function PasteCard({ api, onPasted, onStaff, compact }: { api: ImportApiView; onPasted: (result: ImportPasteResult) => void; onStaff: (pending: ImportEntryView[]) => void; compact: boolean }) {
  const [open, setOpen] = useState(!compact);
  useEffect(() => setOpen(!compact), [compact]);

  if (!open) {
    return (
      <div {...stylex.props(s.compact)}>
        <span {...stylex.props(s.compactText)}>Another AI knows you better? Bring in what it remembers.</span>
        <button type="button" onClick={() => setOpen(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
          Import from another AI
        </button>
      </div>
    );
  }

  return (
    <section aria-label="Import from another AI" {...stylex.props(ui.card, s.card)}>
      <div {...stylex.props(ui.cardHead)}>
        <h2 {...stylex.props(ui.cardTitle)}>Start with what your AI already knows</h2>
        <p {...stylex.props(ui.cardSub)}>Ask the assistant you already use, paste its answer here, and keep what is true. Nothing is saved until you keep it.</p>
      </div>
      <div {...stylex.props(ui.cardBody, s.steps)}>
        <PromptStep api={api} />
        <PasteStep api={api} onPasted={onPasted} />
        <StaffOffer count={api.staffSeen} onStaged={onStaff} />
        <div {...stylex.props(s.footer)}>
          <span {...stylex.props(ui.muted, ui.small)}>Connected an agent already? Ask it, and it sends you the same review:</span>
          <AskChip line="Get to know me." />
          {compact ? (
            <button type="button" onClick={() => setOpen(false)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, s.close)}>
              Close
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function PasteReport({ result }: { result: ImportPasteResult }) {
  const lines: Array<{ text: string; tone: "ok" | "warn" | "muted" }> = [];
  if (result.staged > 0) lines.push({ text: `${result.staged} entr${result.staged === 1 ? "y" : "ies"} from ${result.source ?? "your AI"} to check below.`, tone: "ok" });
  if (result.alreadyKept > 0) lines.push({ text: `${result.alreadyKept} you already kept from an earlier import.`, tone: "muted" });
  for (const p of result.problems) lines.push({ text: p.message, tone: result.staged > 0 && p.code !== "truncated" && p.code !== "incomplete" ? "muted" : "warn" });
  if (!result.ok && result.error) lines.push({ text: result.error, tone: "warn" });
  return (
    <div {...stylex.props(s.report)} role="status">
      {lines.map((l, i) => (
        <p key={i} {...stylex.props(s.reportLine, l.tone === "warn" && s.warnText, l.tone === "muted" && s.mutedText)}>
          {l.text}
        </p>
      ))}
      {result.blocked.length || result.dropped.length ? (
        <details {...stylex.props(s.details)}>
          <summary {...stylex.props(s.summary)}>
            {result.blocked.length + result.dropped.length} left out
          </summary>
          <ul {...stylex.props(s.leftOut)}>
            {result.blocked.map((b, i) => (
              <li key={`b${i}`}>
                <span {...stylex.props(s.strike)}>{b.text.length > 90 ? `${b.text.slice(0, 89)}…` : b.text}</span>
                <span {...stylex.props(ui.muted)}> · {b.issues.map((x) => x.message).join(" ")}</span>
              </li>
            ))}
            {result.dropped.map((d) => (
              <li key={`d${d.index}`}>
                {d.text ? <span {...stylex.props(s.strike)}>{d.text}</span> : `Entry ${d.index}`}
                <span {...stylex.props(ui.muted)}> · {d.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

interface ReviewGroup {
  key: string;
  label: string;
  items: ImportEntryView[];
}

// Grouped the way the Memory page files entries, so a student reads one subject at a time.
function groupKey(e: ImportEntryView, target: Target): { key: string; label: string; rank: number } {
  if (target === "instructions") return { key: "instructions", label: "Instructions", rank: 0 };
  if (target === "user") return { key: "user", label: "You", rank: 1 };
  if (target === "corrections") return { key: "rules", label: "Rules", rank: 2 };
  if (e.kind === "staff") return { key: "staff", label: "Teaching staff", rank: 4 };
  if (e.course) return { key: `unit:${e.course}`, label: e.course, rank: 3 };
  return { key: "notes", label: "Follow-ups", rank: 5 };
}

function ReviewRow({
  entry,
  ticked,
  onTick,
  edit,
  onEdit,
  failed,
}: {
  entry: ImportEntryView;
  ticked: boolean;
  onTick: (v: boolean) => void;
  edit: { content?: string; target?: Target };
  onEdit: (e: { content?: string; target?: Target }) => void;
  failed: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const content = edit.content ?? entry.content;
  const target = edit.target ?? entry.target;
  const warns = entry.issues.filter((i) => i.level === "warn");
  const id = `imp-${entry.id}`;
  const when = [entry.date ? `Said ${entry.date}` : null, entry.expires ? `until ${entry.expires}` : null].filter(Boolean).join(", ");
  return (
    <li {...stylex.props(s.item)}>
      <input id={id} type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} aria-label={`Keep: ${content}`} {...stylex.props(s.check)} />
      <div {...stylex.props(s.itemBody)}>
        {editing ? (
          <div {...stylex.props(s.editor)}>
            <textarea
              autoFocus
              value={content}
              onChange={(e) => onEdit({ ...edit, content: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && target !== "instructions") {
                  e.preventDefault();
                  setEditing(false);
                }
                if (e.key === "Escape") {
                  onEdit({});
                  setEditing(false);
                }
              }}
              aria-label="Edit before keeping"
              {...stylex.props(ui.textarea, s.editBox)}
            />
            <div {...stylex.props(s.row)}>
              <label {...stylex.props(s.goes)}>
                <span>Goes to</span>
                <select value={target} onChange={(e) => onEdit({ ...edit, target: e.target.value as Target })} {...stylex.props(s.select)}>
                  {TARGETS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => setEditing(false)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm, s.done)}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <label htmlFor={id} title={when || undefined} {...stylex.props(s.itemText, target === "instructions" && s.itemBlock, !ticked && s.itemOff)}>
            {content}
          </label>
        )}
        {warns.map((w) => (
          <p key={w.code} {...stylex.props(s.issue)}>
            {w.message}
          </p>
        ))}
        {failed ? <p {...stylex.props(s.issue, s.issueDanger)}>{failed}</p> : null}
      </div>
      {!editing ? (
        <button type="button" onClick={() => setEditing(true)} title="Edit, or move it elsewhere" aria-label="Edit before keeping" {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon, s.pencil)}>
          <Pencil size={13} aria-hidden />
        </button>
      ) : null}
    </li>
  );
}

function GroupRow({
  group,
  open,
  onToggle,
  isTicked,
  setMany,
  children,
}: {
  group: ReviewGroup;
  open: boolean;
  onToggle: () => void;
  isTicked: (e: ImportEntryView) => boolean;
  setMany: (ids: string[], v: boolean) => void;
  children: React.ReactNode;
}) {
  const on = group.items.filter(isTicked).length;
  const toCheck = group.items.filter((e) => !isTicked(e) && e.issues.some((i) => i.level === "warn")).length;
  const all = on === group.items.length;
  const boxRef = React.useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (boxRef.current) boxRef.current.indeterminate = on > 0 && !all;
  }, [on, all]);
  const panelId = `imp-group-${group.key}`;
  return (
    <li {...stylex.props(s.group)}>
      <div {...stylex.props(s.groupHead)}>
        <input
          ref={boxRef}
          type="checkbox"
          checked={all}
          onChange={() => setMany(group.items.map((e) => e.id), !all)}
          aria-label={`Keep everything in ${group.label}`}
          {...stylex.props(s.check)}
        />
        <button type="button" aria-expanded={open} aria-controls={panelId} onClick={onToggle} {...stylex.props(s.groupToggle)}>
          <span {...stylex.props(s.groupName)}>{group.label}</span>
          <span {...stylex.props(s.groupSummary)}>{open ? "" : group.items[0]!.content}</span>
          <span {...stylex.props(s.groupCount)}>
            {toCheck ? <span {...stylex.props(s.toCheck)}>{toCheck} to check · </span> : null}
            {on === group.items.length ? `${on}` : `${on} of ${group.items.length}`}
          </span>
          <ChevronDown size={15} aria-hidden {...stylex.props(s.chevron, open && s.chevronOpen)} />
        </button>
      </div>
      {open ? (
        <ul id={panelId} {...stylex.props(s.list)}>
          {children}
        </ul>
      ) : null}
    </li>
  );
}

/** Step 3: the student goes through what was staged, one subject at a time, and keeps it in one go. */
export function ReviewCard({ pending, onDone }: { pending: ImportEntryView[]; onDone: (pending: ImportEntryView[]) => void }) {
  const { data, pushToast, refreshBootstrap } = usePanel();
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<Record<string, { content?: string; target?: Target }>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const isTicked = useCallback((e: ImportEntryView) => ticked[e.id] ?? e.selected, [ticked]);
  const keep = pending.filter(isTicked);
  const skip = pending.filter((e) => !isTicked(e));
  const sources = [...new Set(pending.map((e) => e.source))];

  const groups = useMemo(() => {
    const map = new Map<string, ReviewGroup & { rank: number }>();
    for (const e of pending) {
      const g = groupKey(e, edits[e.id]?.target ?? e.target);
      const hit = map.get(g.key) ?? { ...g, items: [] };
      hit.items.push(e);
      map.set(g.key, hit);
    }
    return [...map.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  }, [pending, edits]);

  // Open what needs a look; a group whose entries all passed stays one line until asked.
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(groups.map((g) => [g.key, groups.length <= 2 || g.items.some((e) => !e.selected) || g.key === "instructions"])),
  );
  const flagged = pending.filter((e) => !e.selected).length;

  const decide = async () => {
    if (busy) return;
    setBusy(true);
    const csrf = data?.meta.csrf ?? "";
    const outcomes: Array<{ id: string; ok: boolean; error?: string; movedTo?: string }> = [];
    let left = pending;
    try {
      for (const [decision, list] of [
        ["accept", keep],
        ["reject", skip],
      ] as const) {
        if (!list.length) continue;
        const payload = Object.fromEntries(list.filter((e) => edits[e.id]).map((e) => [e.id, { content: edits[e.id]!.content?.trim() || undefined, target: edits[e.id]!.target }]));
        const res = await post(csrf, "/panel/memory/import/decide", { decision, ids: list.map((e) => e.id).join(","), edits: JSON.stringify(payload) });
        const body = (await res.json()) as { results?: typeof outcomes; pending?: ImportEntryView[]; error?: string };
        if (!body.results) throw new Error(body.error ?? "Couldn't save that. Try again.");
        outcomes.push(...body.results);
        left = body.pending ?? left;
      }
      const kept = outcomes.filter((o) => o.ok && keep.some((e) => e.id === o.id)).length;
      const moved = outcomes.filter((o) => o.movedTo === "notes").length;
      const own = outcomes.some((o) => o.movedTo === "instructions");
      const bad = outcomes.filter((o) => !o.ok);
      setFailed(Object.fromEntries(bad.map((o) => [o.id, o.error ?? "Couldn't keep this one."])));
      pushToast(
        bad.length
          ? `Kept ${kept}. ${bad.length} couldn't be kept; they are still here.`
          : `Kept ${kept}${moved ? `, ${moved} in Notes because that part was full` : ""}${own ? ". Your instructions are updated" : ""}.`,
        bad.length ? { tone: "error" } : undefined,
      );
      if (own) window.dispatchEvent(new Event("unicorn:instructions"));
      onDone(left);
      void refreshBootstrap();
    } catch (err) {
      pushToast(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't save that. Check your connection and try again.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Check before it is saved" {...stylex.props(ui.card, s.card)}>
      <div {...stylex.props(ui.cardHead)}>
        <h2 {...stylex.props(ui.cardTitle)}>Check what {sources.length === 1 ? sources[0] : "your AI"} knows about you</h2>
        <p {...stylex.props(ui.cardSub)}>
          {pending.length} entr{pending.length === 1 ? "y" : "ies"} in {groups.length} group{groups.length === 1 ? "" : "s"}.{" "}
          {flagged ? `${flagged} need${flagged === 1 ? "s" : ""} a look and ${flagged === 1 ? "is" : "are"} left unticked. ` : ""}
          Untick what is wrong; the pencil edits or moves an entry.
        </p>
      </div>
      <div {...stylex.props(ui.cardBody)}>
        <ul {...stylex.props(s.groups)}>
          {groups.map((g) => (
            <GroupRow
              key={g.key}
              group={g}
              open={open[g.key] ?? false}
              onToggle={() => setOpen((m) => ({ ...m, [g.key]: !(m[g.key] ?? false) }))}
              isTicked={isTicked}
              setMany={(ids, v) => setTicked((m) => ({ ...m, ...Object.fromEntries(ids.map((id) => [id, v])) }))}
            >
              {g.items.map((e) => (
                <ReviewRow
                  key={e.id}
                  entry={e}
                  ticked={isTicked(e)}
                  onTick={(v) => setTicked((m) => ({ ...m, [e.id]: v }))}
                  edit={edits[e.id] ?? {}}
                  onEdit={(next) => setEdits((m) => ({ ...m, [e.id]: next }))}
                  failed={failed[e.id] ?? null}
                />
              ))}
            </GroupRow>
          ))}
        </ul>
        <div {...stylex.props(s.actions)}>
          <button type="button" disabled={busy} onClick={() => void decide()} {...stylex.props(ui.btn)}>
            {busy ? "Saving…" : keep.length === 0 ? `Skip all ${skip.length}` : skip.length ? `Keep ${keep.length}, skip ${skip.length}` : `Keep all ${keep.length}`}
          </button>
          <span {...stylex.props(ui.muted, ui.small)}>You can undo each one later under Changes.</span>
        </div>
      </div>
    </section>
  );
}

export function MemoryImport({ entryCount }: { entryCount: number }) {
  const { api, pending, setPending } = useImportApi();
  if (!api) return null;
  // An empty memory leads with the import; once memory has a few entries it is one quiet line.
  const compact = entryCount >= 5 || pending.length > 0;
  return (
    <div {...stylex.props(s.wrap)}>
      {pending.length ? <ReviewCard key={pending.map((p) => p.id).join(",")} pending={pending} onDone={setPending} /> : null}
      <PasteCard api={api} compact={compact} onPasted={(r) => setPending(r.pending)} onStaff={setPending} />
    </div>
  );
}

const s = stylex.create({
  wrap: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
    marginBottom: 28,
  },
  card: {
    minWidth: 0,
  },
  compact: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
    paddingBlock: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  compactText: {
    fontSize: 13,
    color: colors.fg2,
  },
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: 22,
  },
  step: {
    display: "grid",
    gridTemplateColumns: "22px minmax(0, 1fr)",
    columnGap: 12,
    alignItems: "start",
  },
  stepNo: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 22,
    height: 22,
    borderRadius: "50%",
    backgroundColor: colors.control,
    color: colors.fg,
    fontSize: 12,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
  },
  stepDone: {
    backgroundColor: colors.fg,
    color: colors.bg,
  },
  offer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
    paddingLeft: 34,
  },
  stepBody: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
  },
  stepTitle: {
    margin: 0,
    fontSize: 14,
    fontWeight: 500,
    lineHeight: "22px",
    color: colors.fg,
  },
  stepText: {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.5,
    color: colors.fg2,
    textWrap: "pretty",
  },
  split: {
    display: "inline-flex",
    alignItems: "stretch",
    gap: 1,
  },
  splitMain: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
  },
  splitMore: {
    width: 32,
    paddingLeft: 0,
    paddingRight: 0,
    justifyContent: "center",
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  prompt: {
    margin: 0,
    maxHeight: 280,
    overflow: "auto",
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    color: colors.fg2,
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 1.55,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  paste: {
    minHeight: 132,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  error: {
    margin: 0,
    fontSize: 13,
    color: colors.dangerText,
  },
  repair: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  report: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  reportLine: {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.5,
    color: colors.fg,
  },
  warnText: {
    color: colors.warningText,
  },
  mutedText: {
    color: colors.muted,
  },
  details: {
    marginTop: 4,
    fontSize: 13,
  },
  summary: {
    cursor: "pointer",
    color: colors.fg2,
  },
  leftOut: {
    margin: 0,
    marginTop: 6,
    paddingLeft: 18,
    display: "flex",
    flexDirection: "column",
    gap: 4,
    fontSize: 12,
    lineHeight: 1.5,
  },
  strike: {
    color: colors.fg2,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  close: {
    marginLeft: "auto",
  },
  groups: {
    listStyle: "none",
    margin: 0,
    marginInline: -8,
    padding: 0,
  },
  group: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    ":first-child": { borderTopWidth: 0 },
  },
  groupHead: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr)",
    columnGap: 12,
    alignItems: "center",
    paddingInline: 8,
  },
  groupToggle: {
    display: "grid",
    gridTemplateColumns: "minmax(96px, 160px) minmax(0, 1fr) auto 16px",
    columnGap: 16,
    alignItems: "center",
    minHeight: 48,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    textAlign: "left",
    cursor: "pointer",
    fontFamily: fonts.sans,
  },
  groupName: {
    fontSize: 14,
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  groupSummary: {
    fontSize: 14,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  groupCount: {
    fontSize: 13,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  toCheck: {
    color: colors.warningText,
  },
  chevron: {
    color: colors.muted,
    transitionProperty: "transform",
    transitionDuration: "160ms",
  },
  chevronOpen: {
    transform: "rotate(180deg)",
  },
  list: {
    listStyle: "none",
    margin: 0,
    paddingTop: 0,
    paddingBottom: 10,
    paddingLeft: 36,
    paddingRight: 8,
  },
  item: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) 28px",
    columnGap: 12,
    alignItems: "start",
    paddingBlock: 7,
  },
  check: {
    width: 16,
    height: 16,
    margin: 0,
    marginTop: 2,
    accentColor: colors.fg,
    cursor: "pointer",
  },
  itemBody: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  itemText: {
    fontSize: 14,
    lineHeight: "20px",
    color: colors.fg,
    cursor: "pointer",
    overflowWrap: "anywhere",
    textWrap: "pretty",
  },
  itemBlock: {
    whiteSpace: "pre-wrap",
  },
  itemOff: {
    color: colors.muted,
  },
  pencil: {
    marginTop: -4,
  },
  editor: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  editBox: {
    minHeight: 64,
    fontSize: 14,
  },
  done: {
    marginLeft: "auto",
  },
  issue: {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.45,
    color: colors.warningText,
  },
  issueDanger: {
    color: colors.dangerText,
  },
  goes: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontSize: 13,
    color: colors.fg2,
  },
  select: {
    height: 26,
    paddingLeft: 6,
    paddingRight: 4,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.fg,
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
});
