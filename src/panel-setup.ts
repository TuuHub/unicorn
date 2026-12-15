// The panel's agent and setup pages (ADR-0048):
//
//   /panel/playbooks    what each playbook does, how to start it, and which run on a schedule
//   /panel/deployment   self-deployed Workers only: health, email sign-in, endpoints, secrets, upgrading
//   /panel/export       everything unicorn keeps about you that isn't a synced copy, as JSON
//
// The hosted server has no Deployment page; its account page (server/pages.ts) says where the
// data lives and links the same export.

import { saveAccessConfig } from "./access";
import { AccessSetupError, setUpAccessLogin, TOKEN_URL } from "./access-setup";
import { readAllMemory } from "./agent-memory";
import { icon } from "./marks";
import type { PanelRuntime } from "./panel";
import { copyRow, formatIn, PANEL_SCRIPT, PANEL_STYLE, relative, safeZone } from "./panel-kit";
import { PLAYBOOKS } from "./playbooks";
import { computeCsrfToken } from "./settings";
import { escapeHtml, renderPage } from "./ui";

/** Self-deployed Worker facts for /panel/deployment. The hosted server leaves this unset. */
export interface DeploymentInfo {
  origin: string;
  database: boolean;
  bindings: Record<string, boolean>; // binding or secret name → present
  retentionDays: number;
  syncEnabled: boolean;
  /** The address "Continue with email" lets in, or null until the owner sets it up. */
  emailSignIn: string | null;
}

// Playbook descriptions are written for the agent ("Use when the user …"); these are for the person.
const PLAYBOOK_COPY: Record<string, { ask: string; does: string }> = {
  "catch-up": { ask: "I was sick last week, catch me up.", does: "Every change since you were away, ranked into act now, read soon and background, with a 7-day recovery plan." },
  "decompose-assignment": { ask: "Break FIT2004 Assignment 3 into daily tasks.", does: "Reads the assessment and everything filed under it, then saves a dated task list as an assignment plan." },
  "exam-prep": { ask: "Help me prep for the FIT2004 exam.", does: "Collects exam notices, staff hints and assessments for one unit and builds a revision plan up to the exam." },
  "forum-brief": { ask: "What did staff post on the forums today?", does: "Staff notices and answers since the last forum brief, per unit." },
  onboard: { ask: "Get to know me.", does: "Reads your units, asks a few questions, and writes your profile and first notes to memory." },
  triage: { ask: "Sort my unsorted items.", does: "Files items that have no assignment group yet, leaving ambiguous ones for you." },
  "weekly-plan": { ask: "Plan my week.", does: "A 7-day checklist from due dates across every unit, saved as this week's plan." },
};

export async function renderPlaybooks(
  runtime: PanelRuntime,
  preloaded?: { runs?: Map<string, { kind: string; last: string; n: number }> },
): Promise<string> {
  const runs =
    preloaded?.runs ??
    (await runtime.db
      .prepare("SELECT kind, MAX(created_at) AS last, COUNT(*) AS n FROM briefs GROUP BY kind")
      .all<{ kind: string; last: string; n: number }>()
      .then((rows) => new Map(rows.results.map((row) => [row.kind, row])))
      .catch(() => new Map<string, { kind: string; last: string; n: number }>()));
  const now = runtime.now ? runtime.now() : new Date();
  const cards = PLAYBOOKS.map((playbook) => {
    const copy = PLAYBOOK_COPY[playbook.id] ?? { ask: playbook.title, does: playbook.description };
    const schedule = playbook.trigger
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part && part !== "on-demand");
    const last = runs.get(playbook.id);
    const args = playbook.arguments.length
      ? `<p class="muted small" style="margin:10px 0 0">Takes ${playbook.arguments.map((arg) => `<code>${escapeHtml(arg.name)}</code>${arg.required ? "" : " (optional)"}`).join(", ")}.</p>`
      : "";
    const when = schedule.length ? schedule.map((part) => escapeHtml(part.replace(/^routine /, ""))).join("<br>") : '<span class="muted">When you ask</span>';
    return `<li class="pb">
      <div class="pb-name"><h2>${escapeHtml(playbook.title)}</h2><p>Produces ${escapeHtml(playbook.output)}</p></div>
      <div class="pb-main">
        <p class="pb-does">${escapeHtml(copy.does)}</p>
        <p class="pb-ask"><span class="pb-quote">“${escapeHtml(copy.ask)}”</span><button type="button" class="ghost sm" data-copy="${escapeHtml(copy.ask)}" aria-label="Copy the line">${icon("copy")}<span>Copy</span></button></p>
        <p class="pb-foot">Prompt <code>${escapeHtml(playbook.id)}</code>${playbook.arguments.length ? ` · takes ${playbook.arguments.map((arg) => `${escapeHtml(arg.name)}${arg.required ? "" : "?"}`).join(", ")}` : ""}${last ? ` · last brief ${escapeHtml(relative(last.last, now))}, ${last.n} filed` : ""}</p>
      </div>
      <div class="pb-when">${when}</div>
    </li>`;
  }).join("");
  const body = `
    <section class="card"><ul class="pb-list">
      <li class="pb head"><span>Playbook</span><span>What it does · what to say</span><span class="pb-when">Runs</span></li>
      ${cards}
    </ul></section>
    ${PANEL_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — playbooks",
    active: "/panel/playbooks",
    heading: "Playbooks",
    subtitle: "Step-by-step procedures your agent follows. Say the line, or pick the prompt from your app's prompt menu. Scheduled ones run in your AI client and file a brief: <a href=\"/panel/connect#schedule\">set that up once</a>.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

// What each secret or binding is for. Required ones break the Worker when missing; optional
// ones are a second way to connect a source, or a feature that is off without them.
const BINDINGS: Array<{ name: string; purpose: string; required: boolean }> = [
  { name: "ADMIN_TOKEN", purpose: "Signs you in to this panel", required: true },
  { name: "MCP_TOKEN", purpose: "Lets your agent through the door", required: true },
  { name: "DB", purpose: "D1 database", required: true },
  { name: "SCHEDULER", purpose: "Runs the hourly sync", required: true },
  { name: "OAUTH_KV", purpose: "Keeps connector sign-ins", required: true },
  { name: "BROWSER", purpose: "Sign in to Moodle from Sources", required: false },
  { name: "PLUGIN_SECRET_GOOGLE_CLIENT_ID", purpose: "Gmail, with its client secret", required: false },
  { name: "ED_API_TOKEN", purpose: "Ed, instead of Sources", required: false },
  { name: "MOODLE_SESSION", purpose: "Moodle, instead of Sources", required: false },
  { name: "PLUGIN_SECRET_CANVAS_TOKEN", purpose: "Canvas, instead of Sources", required: false },
  { name: "PLUGIN_SECRET_ONTRACK_TOKEN", purpose: "OnTrack, instead of Sources", required: false },
];

export async function renderDeployment(runtime: PanelRuntime, url: URL): Promise<string | null> {
  const info = runtime.deployment;
  if (!info) return null;
  const now = runtime.now ? runtime.now() : new Date();
  const zone = safeZone(runtime.timezone);
  const csrf = await computeCsrfToken(runtime.adminToken);
  const host = new URL(info.origin).host;

  const missing = BINDINGS.filter((binding) => binding.required && info.bindings[binding.name] === false);
  const problem = !info.database
    ? "The database is not answering"
    : missing.length
      ? `${missing.map((binding) => binding.name).join(", ")} ${missing.length === 1 ? "is" : "are"} missing`
      : !runtime.schedulerRunning
        ? "Hourly sync is stopped"
        : null;
  const start = runtime.schedulerRunning
    ? ""
    : `<form method="post" action="/settings/start-scheduler"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button type="submit" class="button sm">Start hourly sync</button></form>`;
  const fact = (label: string, value: string, tone: "ok" | "bad" | "idle" = "ok") =>
    `<div class="fact"><dt>${label}</dt><dd><span class="dot ${tone}" aria-hidden="true"></span>${value}</dd></div>`;
  const health = `
    <section class="card health">
      <div class="health-head">
        <div><h2>${problem ? escapeHtml(problem) : "Everything is running"}</h2><p class="card-sub">Checked at ${escapeHtml(formatIn(now.toISOString(), zone, { hour: "2-digit", minute: "2-digit", hour12: false }))}.</p></div>
        ${start}
      </div>
      <dl class="facts">
        ${fact("Database", info.database ? "Answering" : "Not answering", info.database ? "ok" : "bad")}
        ${fact("Hourly sync", runtime.schedulerRunning ? "Running" : "Stopped", runtime.schedulerRunning ? "ok" : "bad")}
        ${fact("Last sync", runtime.lastCycle.at ? escapeHtml(relative(runtime.lastCycle.at, now)) : "Never", runtime.lastCycle.at ? "ok" : "idle")}
        ${fact("Pulling sources", info.syncEnabled ? "On" : `Off <a href="/settings#maintenance-title">change</a>`, info.syncEnabled ? "ok" : "idle")}
      </dl>
    </section>`;

  const bindingRow = (binding: (typeof BINDINGS)[number]) => {
    const present = info.bindings[binding.name];
    if (present === undefined) return "";
    const state = present ? "Set" : binding.required ? "Missing" : "Not set";
    const tone = present ? "ok" : binding.required ? "bad" : "idle";
    return `<li><span class="grow"><code>${escapeHtml(binding.name)}</code><span class="purpose">${escapeHtml(binding.purpose)}</span></span><span class="bind-state ${tone}"><span class="dot ${tone}" aria-hidden="true"></span>${state}</span></li>`;
  };
  const secrets = `
    <section class="card">
      <div class="card-head"><h2>Secrets and bindings</h2><p class="card-sub">Whether each is set, never its value. Set secrets with <code>wrangler secret put</code>.</p></div>
      <div class="card-body">
        <p class="group">Required</p><ul class="list binds">${BINDINGS.filter((binding) => binding.required).map(bindingRow).join("")}</ul>
        <p class="group">Optional</p><ul class="list binds">${BINDINGS.filter((binding) => !binding.required).map(bindingRow).join("")}</ul>
      </div>
    </section>`;

  const emailCard = renderEmailSignIn(info.emailSignIn, csrf, url.searchParams.get("error"));
  const endpoints = [
    ["Panel", "/panel", info.emailSignIn ? "Email code or ADMIN_TOKEN" : "ADMIN_TOKEN"],
    ["Door", "/mcp", "OAuth or MCP_TOKEN"],
    ["Admin MCP", "/mcp/admin", "ADMIN_TOKEN"],
    ["Health", "/health", "Public"],
  ]
    .map(([name, path, auth]) => {
      const url = `${info.origin}${path}`;
      return `<li><span class="grow"><strong>${name}</strong><span class="purpose">${auth}</span></span><code class="end-url">${escapeHtml(host)}${path}</code><button type="button" class="end-copy" data-copy="${escapeHtml(url)}" aria-label="Copy the ${name} URL" title="Copy">${icon("copy")}</button></li>`;
    })
    .join("");
  const endpointCard = `
    <section class="card">
      <div class="card-head"><h2>Endpoints</h2></div>
      <div class="card-body"><ul class="list binds ends">${endpoints}</ul></div>
    </section>`;

  const body = `
    ${url.searchParams.get("saved") === "email" ? '<p class="notice" role="status">Email sign-in is on.</p>' : ""}
    ${health}
    <div class="deploy-grid">
      <div class="col">${emailCard}${secrets}</div>
      <div class="col">
      ${endpointCard}
      <section class="card"><div class="card-head"><h2>Upgrade</h2><p class="card-sub">Run from your clone. Data and secrets stay. <a href="https://unicorn.tuuhub.com/docs/unicorn/upgrade" target="_blank" rel="noopener">Notes</a></p></div><div class="card-body">
        ${copyRow("git pull && npm ci && npm run upgrade", true)}
      </div></section>
      <section class="card"><div class="card-head"><h2>Your data</h2><p class="card-sub">Kept in your D1 database. Old items outside your units archive after ${info.retentionDays} days.</p></div><div class="card-body">
        <a class="button ghost data-export" href="/panel/export" download>${icon("download")}<span>Export memory, plans and briefs</span></a>
        <p class="group data-group">Full backup</p>
        ${copyRow("wrangler d1 export unicorn --remote --output backup.sql", true)}
      </div></section>
      </div>
    </div>
    ${PANEL_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — deployment",
    active: "/panel/deployment",
    heading: "Deployment",
    subtitle: `${escapeHtml(host)}, on your own Cloudflare account.`,
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

// --- email sign-in (access-setup.ts) ------------------------------------------------

function renderEmailSignIn(email: string | null, csrf: string, error: string | null): string {
  const errAttrs = error ? ' aria-invalid="true" aria-describedby="access-error"' : "";
  const form = `<form class="email-form" method="post" action="/panel/access" data-submit-guard>
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      <label class="field" for="access-email">Your email</label>
      <input id="access-email" name="email" type="email" inputmode="email" autocomplete="email" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs} value="${escapeHtml(email ?? "")}">
      <label class="field" for="access-token">Cloudflare API token</label>
      <input id="access-token" name="token" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs}>
      <p class="hint"><a href="${escapeHtml(TOKEN_URL)}" target="_blank" rel="noopener">Create the token</a> with its permissions already filled in: pick your account, then Continue to summary and Create. unicorn uses it once and doesn't keep it, so you can delete it afterwards.</p>
      <button type="submit" data-pending="${email ? "Saving…" : "Setting up…"}">${email ? "Save" : "Turn on"}</button>
    </form>`;
  const body = email
    ? `<p class="email-on"><span><span class="dot ok" aria-hidden="true"></span>On for ${escapeHtml(email)}</span><a class="button ghost sm" href="/login/access?next=%2Fpanel%2Fdeployment">Try it</a></p>
       <details class="email-change"${error ? " open" : ""}><summary>Change the email</summary>${form}</details>`
    : form;
  return `<section class="card" id="email-sign-in">
      <div class="card-head"><h2>Sign in with email</h2><p class="card-sub">Get a one-time code by email instead of typing the admin token. It runs on Cloudflare Access, free on your own account, and the admin token keeps working.</p></div>
      <div class="card-body">
        ${error ? `<p id="access-error" class="notice error" role="alert">${escapeHtml(error)}</p>` : ""}
        ${body}
      </div>
    </section>`;
}

/** POST /panel/access: set up (or re-point) Cloudflare Access with a token used once. */
export async function saveEmailSignIn(runtime: PanelRuntime, form: FormData, url: URL): Promise<Response> {
  const back = (query: string) => new Response(null, { status: 303, headers: { location: new URL(`/panel/deployment?${query}#email-sign-in`, url).toString() } });
  const email = String(form.get("email") ?? "").trim();
  const apiToken = String(form.get("token") ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return back(`error=${encodeURIComponent("Enter the email you want the code sent to.")}`);
  if (!apiToken) return back(`error=${encodeURIComponent("Paste the Cloudflare API token.")}`);
  try {
    const config = await setUpAccessLogin({ apiToken, email, host: url.host });
    await saveAccessConfig(runtime.db, config, runtime.now ? runtime.now() : new Date());
    return back("saved=email");
  } catch (error) {
    if (!(error instanceof AccessSetupError)) console.error(JSON.stringify({ event: "access_setup_failed", message: error instanceof Error ? error.message : String(error) }));
    return back(`error=${encodeURIComponent(error instanceof AccessSetupError ? error.message : "Email sign-in could not be set up. Try again.")}`);
  }
}

export async function renderExport(runtime: PanelRuntime): Promise<Response> {
  const now = runtime.now ? runtime.now() : new Date();
  const all = async <T>(sql: string): Promise<T[]> =>
    runtime.db
      .prepare(sql)
      .all<T>()
      .then((rows) => rows.results)
      .catch((): T[] => []);
  const [memory, plans, briefs, activity] = await Promise.all([
    readAllMemory(runtime.memory),
    all("SELECT kind, subject, content, created_at, updated_at FROM plans ORDER BY updated_at DESC"),
    runtime.briefs.list({ unreadOnly: false, limit: 1000 }).catch(() => []),
    runtime.activity.list({ limit: 200 }),
  ]);
  const data = {
    exportedAt: now.toISOString(),
    note: "Memory, plans, briefs and recent activity. Synced items are copies of your sources and are not included.",
    memory: memory.map((view) => ({ target: view.target, title: view.title, entries: view.entries, updatedAt: view.updatedAt })),
    plans,
    briefs,
    activity,
  };
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="unicorn-export-${now.toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
