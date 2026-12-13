// Pages only the hosted server has (ADR-0046): the front door and sign-up / sign-in (also shown
// inside the OAuth pop-up a connector opens), and the account page. Everything after sign-in is
// the shared panel and /settings from src/.
//
// There is no marketing page here on purpose: what unicorn is and how it works lives on
// unicorn.tuuhub.com, and the door links there. The door says only what is specific to this
// instance — who runs it, how many people use it, and what that means for their tokens.

import { icon } from "../src/marks";
import { escapeHtml, htmlResponse, renderPage } from "../src/ui";

export interface InstanceInfo {
  operator: string;
  accounts: number;
  repoUrl: string;
}

export interface LandingOptions extends InstanceInfo {
  signupOpen: boolean;
  needsCode: boolean;
}

/** `/` for a signed-out visitor: the sign-in door. A signed-in one is sent to the panel. */
export function renderLanding(options: LandingOptions): Response {
  return renderAuthForm({
    mode: "login",
    next: "/panel",
    signupOpen: options.signupOpen,
    needsCode: options.needsCode,
    popup: false,
    instance: { operator: options.operator, accounts: options.accounts, repoUrl: options.repoUrl },
  });
}

export interface AuthFormOptions {
  mode: "login" | "signup";
  next: string;
  error?: string;
  email?: string;
  signupOpen: boolean;
  needsCode: boolean;
  popup: boolean;
  instance?: InstanceInfo;
}

const AUTH_STYLE = `<style>
.auth-form label.field:first-of-type{margin-top:0}
.auth-submit{margin-top:20px;width:100%}
.auth-switch{margin:18px 0 0;text-align:center;color:var(--ink-2);font-size:13.5px}
.auth-switch a{color:var(--ink);font-weight:500;text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:3px}
.fine{margin:14px 0 0;color:var(--ink-3);font-size:12.5px;line-height:1.55}
.trust{list-style:none;margin:28px 0 0;padding:18px 0 0;border-top:1px solid var(--rule);display:flex;flex-direction:column;gap:10px}
.trust li{display:flex;gap:10px;font-size:13px;color:var(--ink-2)}
.trust li .i{width:16px;height:16px;margin-top:2px;color:var(--ink-3)}
.trust strong{color:var(--ink);font-weight:500}
.trust a{text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:3px}
.demo-points{list-style:none;margin:20px 0 0;padding:16px 0 0;border-top:1px solid var(--rule);display:flex;flex-direction:column;gap:9px}
.demo-points li{display:flex;align-items:flex-start;gap:9px;font-size:12.5px;line-height:1.45;color:var(--ink-2)}
.demo-points li .i{width:15px;height:15px;flex:none;margin-top:1px;color:var(--ink-3)}
.demo-points a,.door-meta a{color:var(--ink-2);text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:3px}
.demo-points a:hover,.door-meta a:hover{color:var(--ink)}
.door-sid{font-family:var(--mono);font-size:12px;font-variant-numeric:tabular-nums;padding:1px 6px;border-radius:6px;background:var(--default);color:var(--fg-2)}
</style>`;

export function renderAuthForm(options: AuthFormOptions): Response {
  const isSignup = options.mode === "signup";
  const nextField = `<input type="hidden" name="next" value="${escapeHtml(options.next)}">`;
  const switchLink = isSignup
    ? `Already have an account? <a href="/login?next=${encodeURIComponent(options.next)}">Sign in</a>`
    : options.signupOpen
      ? `New here? <a href="/signup?next=${encodeURIComponent(options.next)}">Create your unicorn</a>`
      : "";
  const instance = options.instance;
  const trust = instance
    ? `<ul class="trust" aria-label="About this instance">
        <li>${icon("check")}<span><strong>Read-only.</strong> Nothing is ever posted, submitted or sent from your accounts.</span></li>
        <li>${icon("key")}<span><strong>Tokens encrypted per account.</strong> One database each; deleting the account deletes it.</span></li>
        <li>${icon("account")}<span><strong>Run by ${escapeHtml(instance.operator)}, no warranty.</strong> To keep tokens off this server, <a href="${escapeHtml(instance.repoUrl)}" target="_blank" rel="noopener">self-host the same code</a>.</span></li>
        <li>${icon("units")}<span><strong>Check your university's rules</strong> on using your own tokens with a third-party tool.</span></li>
      </ul>`
    : "";
  const errAttrs = options.error ? ' aria-invalid="true" aria-describedby="auth-error"' : "";
  const body = `
    ${options.popup ? `<p class="banner" role="status">An app wants to connect to your unicorn. Sign in to continue.</p>` : ""}
    ${options.error ? `<p id="auth-error" class="notice error" role="alert">${escapeHtml(options.error)}</p>` : ""}
    <form class="auth-form" method="post" action="/${isSignup ? "signup" : "login"}" data-submit-guard>
      ${nextField}
      <label class="field" for="email">Email</label>
      <input id="email" name="email" type="email" inputmode="email" autocomplete="email" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs} value="${escapeHtml(options.email ?? "")}">
      <label class="field" for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="${isSignup ? "new-password" : "current-password"}" minlength="${isSignup ? 10 : 1}" required${errAttrs}>
      ${isSignup && options.needsCode ? `<label class="field" for="code">Invite code</label><input id="code" name="code" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs}>` : ""}
      <button type="submit" class="lg auth-submit" data-pending="${isSignup ? "Creating account…" : "Signing in…"}">${isSignup ? "Create account" : "Sign in"}${icon("arrow")}</button>
      ${isSignup ? `<p class="fine">Provided as is, without warranty. Delete everything any time from Account.</p>` : ""}
    </form>
    ${switchLink ? `<p class="auth-switch">${switchLink}</p>` : ""}
    ${options.popup ? "" : trust}
    ${AUTH_STYLE}`;
  const meta = instance
    ? `Hosted by ${escapeHtml(instance.operator)} · ${instance.accounts} student${instance.accounts === 1 ? "" : "s"}`
    : "";
  return htmlResponse(
    renderPage({
      title: isSignup ? "unicorn — create account" : "unicorn — sign in",
      active: "",
      heading: isSignup ? "Create your Unicorn" : "Sign in to Unicorn",
      subtitle: isSignup ? "Next: add a source token, then paste one address into Claude, ChatGPT or Claude Code." : "Deadlines across your units, every call your agents made, and what they remember about you.",
      body,
      // the OAuth pop-up is a small window: just the form
      layout: options.popup ? "bare" : "door",
      actions: meta,
    }),
    options.error ? 400 : 200,
    options.popup ? {} : { connectSelf: true },
  );
}

export interface DemoDoorOptions {
  next: string;
  token: string;
  popup: boolean;
  sessionId?: string | null;
  error?: string;
  status?: number;
}

// The public demo's reverse proxy finds this form by its exact opening tag and submit button to
// add a Turnstile check, and refuses any POST without one. Keep both tags byte for byte (no
// data-submit-guard, no data-pending): when they changed, every sign-in came back to this page.
export function renderDemoDoor(options: DemoDoorOptions): Response {
  const errAttrs = options.error ? ' aria-invalid="true" aria-describedby="auth-error"' : "";
  const body = `
    ${options.popup ? `<p class="banner" role="status">An app wants to connect to your demo copy.</p>` : ""}
    ${options.error ? `<p id="auth-error" class="notice error" role="alert">${escapeHtml(options.error)}</p>` : ""}
    <form class="auth-form" method="post" action="/login">
      <input type="hidden" name="next" value="${escapeHtml(options.next)}">
      <label class="field" for="token">Token</label>
      <input id="token" name="token" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs} value="${escapeHtml(options.token)}">
      <button type="submit" class="lg auth-submit" autofocus>Open the demo${icon("arrow")}</button>
    </form>
    <ul class="demo-points" aria-label="Demo details">
      <li>${icon("server")}<span>Isolated demo copy with sample data</span></li>
      <li>${icon("clock")}<span>Automatically deleted after 24 hours</span></li>
      <li>${icon("key")}<span>Don’t enter real credentials or personal data</span></li>
      <li>${icon("docs")}<span>By continuing, you agree to the <a href="/privacy">Privacy Policy</a></span></li>
    </ul>
    ${AUTH_STYLE}`;
  const footMeta = options.popup
    ? ""
    : options.sessionId
      ? `Session <code class="door-sid" title="Non-secret public session reference; cannot access your demo copy">${escapeHtml(options.sessionId)}</code> · <a href="/privacy">Privacy</a>`
      : `Demo · <a href="/privacy">Privacy</a>`;
  return htmlResponse(
    renderPage({
      title: "Unicorn — demo",
      active: "",
      heading: "Try Unicorn",
      body,
      layout: options.popup ? "bare" : "door",
      actions: footMeta,
    }),
    options.status ?? (options.error ? 400 : 200),
    { connectSelf: true },
  );
}

export function renderDemoPrivacyPage(options: { sessionId?: string | null; operator?: string; repoUrl?: string } = {}): Response {
  const repo = options.repoUrl ?? "https://github.com/TuuHub/unicorn";
  const operator = options.operator ?? "TuuHub";
  const sidLine = options.sessionId
    ? `<p class="privacy-sid">Current public session reference: <code>${escapeHtml(options.sessionId)}</code></p>`
    : "";
  const body = `
    <div class="privacy">
      <section>
        <h2>Isolated 24-hour demo workspace</h2>
        <p>When you open the demo, the server creates an isolated SQLite copy populated with sample data for your browser session. Edits, notes, memory entries, and MCP connections stay inside your copy and are deleted automatically after 24 hours (or sooner if capacity is reached).</p>
        <p>This environment is for evaluation only. Please do not enter real passwords, university tokens, or sensitive personal information.</p>
      </section>
      <section>
        <h2>Cookies &amp; public Session ID</h2>
        <p>The demo sets first-party <code>HttpOnly</code> session cookies so your browser reconnects to its own copy and to enforce fair-use limits. Any short <strong>Session</strong> ID displayed in the page footer is a truncated one-way reference hash — it is not a credential and cannot be reversed or used by anyone else to access your demo copy.</p>
      </section>
      <section>
        <h2>Abuse prevention &amp; operational logs</h2>
        <p>To prevent automated abuse, enforce rate limits, and operate the public demo reliably, ${escapeHtml(operator)} records standard request and network metadata (such as IP address, approximate region, user-agent, browser/device signals, and timestamps) along with lifecycle events (demo opens, page visits, OAuth events, and MCP tool names). Operational logs do not record your custom memory text or MCP tool arguments, and are automatically pruned on a rolling retention schedule (up to 90 days).</p>
      </section>
      <section>
        <h2>No external campus access &amp; self-hosting</h2>
        <p>Outbound network access to external campus services is disabled in demo mode. Unicorn is open-source — if you prefer zero hosted logs, you can <a href="${escapeHtml(repo)}" target="_blank" rel="noopener">self-host your own instance</a>.</p>
      </section>
      <section>
        <h2>Ending your session</h2>
        <p>Use <strong>Sign out</strong> inside the demo panel to clear your active workspace session immediately. All temporary demo databases expire and are removed automatically.</p>
      </section>
      ${sidLine}
      <p class="privacy-back"><a class="button secondary sm" href="/login?next=%2Fpanel">Back to demo</a></p>
    </div>
    <style>
      .bare{width:min(620px,calc(100% - 32px))}
      .privacy section{margin:22px 0 0}
      .privacy section:first-child{margin-top:0}
      .privacy h2{margin:0 0 8px;font-size:15px;font-weight:600;color:var(--fg)}
      .privacy p{margin:0 0 10px;font-size:13.5px;line-height:1.65;color:var(--fg-2)}
      .privacy a:not(.button){color:var(--fg);text-decoration:underline;text-decoration-color:var(--border);text-underline-offset:3px}
      .privacy-sid{margin-top:24px!important;padding-top:14px;border-top:1px solid var(--separator);font-size:12.5px!important;color:var(--muted)!important}
      .privacy-sid code{font-family:var(--mono);font-variant-numeric:tabular-nums;padding:1px 6px;border-radius:6px;background:var(--default);color:var(--fg-2)}
      .privacy-back{margin-top:20px!important}
    </style>`;
  return htmlResponse(
    renderPage({
      title: "Unicorn Demo — Privacy Policy",
      active: "",
      heading: "Privacy Policy",
      subtitle: "How the hosted Unicorn demo handles temporary data, cookies, and operational logs.",
      body,
      layout: "bare",
    }),
    200,
  );
}

export interface AccountPageOptions {
  email: string;
  createdAt: string;
  csrf: string;
  notice?: string;
  error?: string;
}

export function renderAccountPage(options: AccountPageOptions): Response {
  const csrf = `<input type="hidden" name="csrf" value="${escapeHtml(options.csrf)}">`;
  const errAttrs = options.error ? ' aria-invalid="true" aria-describedby="account-error"' : "";
  const body = `
    ${options.notice ? `<p class="notice" role="status">${escapeHtml(options.notice)}</p>` : ""}
    ${options.error ? `<p id="account-error" class="notice error" role="alert">${escapeHtml(options.error)}</p>` : ""}
    <div class="settings">
      <div class="setting">
        <div class="setting-text"><h3>Signed in as</h3><p>Member since ${escapeHtml(options.createdAt.slice(0, 10))}.</p></div>
        <div class="setting-control"><div class="identity"><span class="tile-mark md mono">${escapeHtml((options.email[0] ?? "?").toUpperCase())}</span><span class="truncate">${escapeHtml(options.email)}</span><form method="post" action="/logout" data-submit-guard style="margin:0 0 0 auto">${csrf}<button type="submit" class="secondary sm" data-pending="Signing out…">${icon("signout")}Sign out</button></form></div></div>
      </div>
      <div class="setting">
        <div class="setting-text"><h3>Personal access token</h3><p>The bearer token on Connect, for clients without OAuth. Rotating it disconnects anything using the old one; OAuth-connected apps stay connected.</p></div>
        <div class="setting-control"><form method="post" action="/account/rotate-token" data-submit-guard data-confirm="Rotate your personal access token? Anything using the old token will stop working until you update it." style="margin:0">${csrf}<button type="submit" class="secondary" data-pending="Rotating…">${icon("sync")}Rotate token</button></form></div>
      </div>
      <div class="setting">
        <div class="setting-text"><h3>Your data</h3><p>One SQLite file on this server, separate from every other account. Source tokens in it are encrypted with a key derived for your account; the operator can still read synced items, memory and plans. Self-host if that matters to you.</p></div>
        <div class="setting-control"><a class="button secondary" href="/panel/export" download>${icon("download")}Export as JSON</a><p class="hint">Memory, plans, briefs and recent activity.</p></div>
      </div>
      <div class="setting">
        <div class="setting-text"><h3 class="danger-title">Delete account</h3><p>Deletes your database (items, memory, plans, activity, encrypted source tokens), signs out every connected app, and removes your account. This cannot be undone.</p></div>
        <div class="setting-control"><form method="post" action="/account/delete" data-submit-guard style="margin:0">${csrf}
          <input id="confirm" name="confirm" type="email" inputmode="email" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off" required${errAttrs} placeholder="Type your email to confirm" aria-label="Type your email to confirm">
          <div class="setting-actions"><button type="submit" class="danger-solid" data-pending="Deleting…">Delete everything</button></div>
        </form></div>
      </div>
    </div>
    <style>
      .identity{display:flex;align-items:center;gap:12px;width:100%;padding:8px 8px 8px 10px;border-radius:14px;background:var(--surface);box-shadow:var(--shadow)}
      .danger-title{color:var(--danger-text)}
      button.danger-solid{background:var(--danger);color:#fff}
      button.danger-solid:hover{background:color-mix(in oklab,var(--danger) 88%,#000)}
    </style>`;
  return htmlResponse(
    renderPage({ title: "unicorn — account", active: "/account", heading: "Account", subtitle: "Sign-in, the bearer token, where your data lives, and deleting it.", body }),
    options.error ? 400 : 200,
  );
}
