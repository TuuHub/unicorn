// Shared shell for every rendered page: the panel (ADR-0048), /settings, the OAuth consent page
// and the hosted server's sign-in. Plain HTML+CSS strings by design (ADR-0026): zero framework,
// zero client state, nothing loaded from anywhere else.
//
// The look is unicorn's own "Pearl & Ink" system (DESIGN.md in unicorn-internal): pearl neutrals, ink controls,
// colour reserved for meaning. Source hues stay the landing page's spectrum; the sign-in keeps
// its hero horn.

import { buildChip } from "./build-info";
import { HORN_FALLBACK, HORN_SCRIPT } from "./horn";
import { Hash128 } from "./kernel/item-fields";
import { icon, MARKS_SPRITE } from "./marks";
import { PANEL_SHELL_SCRIPT } from "./panel-client";
import { PANEL_HEAD_CSS } from "./panel-styles";

interface NavLink {
  path: string;
  label: string;
  icon?: Parameters<typeof icon>[0];
}

const NAV_GROUPS: Array<{ label: string; links: NavLink[] }> = [
  {
    label: "Campus",
    links: [
      { path: "/panel", label: "Overview", icon: "overview" },
      { path: "/panel/changes", label: "Changes", icon: "changes" },
      { path: "/panel/due", label: "Deadlines", icon: "calendar" },
      { path: "/panel/grades", label: "Grades", icon: "check" },
      { path: "/panel/units", label: "Units", icon: "units" },
      { path: "/panel/briefs", label: "Briefs", icon: "brief" },
      { path: "/panel/plans", label: "Plans", icon: "plan" },
    ],
  },
  {
    label: "Agents",
    links: [
      { path: "/panel/activity", label: "Activity", icon: "activity" },
      { path: "/panel/memory", label: "Memory", icon: "memory" },
      { path: "/panel/playbooks", label: "Playbooks", icon: "playbook" },
      { path: "/panel/connect", label: "Connect", icon: "connect" },
    ],
  },
];

const SITE = "https://unicorn.tuuhub.com";
const DOCS = `${SITE}/docs/unicorn`;
const GITHUB = "https://github.com/TuuHub/unicorn";
// The sign-in footer says whether this Worker is healthy (public /health) and where agents connect.
const DOOR_STATUS_SCRIPT = `<script data-cfasync="false">(function () {
  var el = document.querySelector("[data-door-status]"); if (!el) return;
  fetch("/health", { headers: { accept: "application/json" } }).then(function (r) { return r.json(); }).then(function (h) {
    var ok = h.status === "ready";
    el.setAttribute("data-state", ok ? "ready" : "degraded");
    el.querySelector("[data-status-text]").textContent = ok ? "Online" : "Degraded";
    el.title = (ok ? "This Worker and its database are answering" : "The database is not answering") + "; hourly sync is " + (h.scheduler === "running" ? "on" : "off") + ".";
    el.hidden = false;
    // Once /health reports the product version, the status line shows that, and the build moves to the hover.
    var ver = document.querySelector(".door-ver"), v = h.version;
    if (ver && typeof v === "string" && /^[0-9A-Za-z.+-]{1,32}$/.test(v)) { ver.title = ver.textContent ? "Build " + ver.textContent : "The version of Unicorn this Worker is running"; ver.textContent = "v" + v; }
  }, function () { /* no answer (or a page whose CSP blocks fetch): say nothing rather than guess */ });
})();</script>`;
/** The running build and when it went out, as the status line's quiet right-hand end. */
function doorBuild(): string {
  const build = buildChip();
  // always present, so the status script has somewhere to put the version /health reports
  return `<span class="door-ver" title="The build this Worker is running">${build ? escapeHtml(build.when ? `${build.name} · ${build.when}` : build.name) : ""}</span>`;
}

// The hosted server (ADR-0046) adds its account links once at startup; a self-deployed Worker
// never calls this. Module-level on purpose: one process serves one deployment mode.
// A self-deployed Worker never calls configureChrome, so the defaults describe it.
let setupNav: NavLink[] = [
  { path: "/settings", label: "Sources", icon: "sources" },
  { path: "/panel/deployment", label: "Deployment", icon: "server" },
];
let brandHref = "/panel";
let instanceLabel = "Self-hosted";
// The hosted server says whose server it is; a self-deployed Worker shows no footer.
let footNote = "";

export function configureChrome(options: { setupNav?: NavLink[]; brandHref?: string; instanceLabel?: string; footNote?: string }): void {
  if (options.setupNav) setupNav = options.setupNav;
  brandHref = options.brandHref ?? "/panel";
  instanceLabel = options.instanceLabel ?? "Self-hosted";
  footNote = options.footNote ?? footNote;
}

export interface PageOptions {
  title: string;
  active: string;
  heading: string;
  subtitle?: string;
  body: string;
  // Pages with side-by-side cards (the panel, /settings) take the full content column; a
  // read-through page keeps a narrower measure.
  wide?: boolean;
  // "app" (default): sidebar and page head. "bare": a single centred column with only the mark,
  // for the OAuth consent pop-up. "door": the hosted sign-in, a night panel beside the form.
  layout?: "app" | "bare" | "door";
  // Extra controls on the right of the page head (app layout only).
  actions?: string;
  // Enables client-side hover prefetch, soft navigation, and speculationrules
  // (requires `connect-src 'self'` in CSP, which panelHtmlResponse provides).
  // Defaults to true for /panel and /panel/* pages and false for /settings & /account.
  connectSelf?: boolean;
  // Optional non-secret per-account scope tag stamped onto <main> so soft navigation
  // refuses to swap prefetched HTML across an account/session switch.
  sessionScope?: string;
  // Single-tenant deployments opt into idle background preloading of core panel views
  // into a client-side SWR fragment cache for 0ms Linear-like tab switching.
  preloadEnabled?: boolean;
}

const BASE_CSS = `
/* unicorn's design system, "Pearl & Ink" (DESIGN.md in unicorn-internal). Cool pearl neutrals, ink for every
   primary control, and colour only where it means something: opal for "changed", flare for
   overdue or failed, lamp for due soon, moss for done. The horn gradient is the brand mark and
   nothing else. */
:root{color-scheme:light;
--bg:#f2f2f5;--surface:#ffffff;--surface-2:#f6f6f8;--surface-3:#ececf0;--default:#ebebef;--default-hover:#e1e1e7;
--fg:#17161c;--fg-2:#3c3b44;--muted:#65646f;--faint:#676670;--border:#e3e2e8;--separator:#e8e7ed;
--accent:#17161c;--accent-fg:#ffffff;--accent-soft:#ebebef;--accent-text:#17161c;
--opal:#14a3a8;--opal-soft:#dcf3f3;--opal-text:#0a7175;
--success:#3aa76a;--success-soft:#e1f3e8;--success-text:#2a7048;
--warning:#e8a23a;--warning-soft:#fbefd9;--warning-text:#94590a;
--danger:#e5484d;--danger-soft:#fce5e5;--danger-text:#c4262c;
--horn:linear-gradient(135deg,#8ec5ff 0%,#9ff0d0 34%,#ffe38a 66%,#ffb3d6 100%);
--shadow:0 0 0 1px var(--border);
--shadow-lg:0 0 0 1px var(--border),0 12px 28px -10px rgb(23 22 28/.18);
--chip:#ffffff;--night:#08080b;
--ease-out:cubic-bezier(.23,1,.32,1);--ease-in-out:cubic-bezier(.77,0,.175,1);
/* names older page styles still use */
--paper:var(--bg);--paper-2:var(--surface-2);--ink:var(--fg);--ink-2:var(--muted);--ink-3:var(--faint);--rule:var(--separator);--rule-2:var(--separator);
--card:var(--surface);--muted-text:var(--muted);--track:var(--default);--ok:var(--success-text);--bad:var(--danger-text);--sel:var(--default);--lift:var(--shadow);--lift-2:var(--shadow-lg);
--btn-bg:var(--fg);--btn-ink:#fff;--btn-hover:#2e2d36;--outline-bg:var(--default);--outline-hover:var(--default-hover)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;
--bg:#08080b;--surface:#131318;--surface-2:#1a1a20;--surface-3:#202027;--default:#22222a;--default-hover:#2c2c35;
--fg:#f4f3f7;--fg-2:#d3d2db;--muted:#9a99a6;--faint:#8e8d9b;--border:#24232b;--separator:#202027;
--accent:#f4f3f7;--accent-fg:#131318;--accent-soft:#22222a;--accent-text:#f4f3f7;
--opal:#46d1d3;--opal-soft:#10302f;--opal-text:#6fe0e1;
--success-soft:#13291c;--success-text:#6fd39a;
--warning-soft:#2e2312;--warning-text:#f5b961;
--danger-soft:#33161a;--danger-text:#ff7a7e;
--shadow:0 0 0 1px var(--border);--shadow-lg:0 0 0 1px var(--border),0 16px 36px rgb(0 0 0/.55);--chip:#1a1a20;--night:#000;
--btn-bg:#f4f3f7;--btn-ink:#131318;--btn-hover:#dcdbe3}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue","Noto Sans",Arial,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
a{color:inherit;text-decoration:none;touch-action:manipulation}
h1,h2,h3{text-wrap:balance}
h1{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}
h2{margin:0;font-size:16px;line-height:24px;font-weight:500}
h3{margin:0;font-size:14px;font-weight:600}
p,li{text-wrap:pretty}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px;border-radius:8px}
main:focus{outline:none}
.skip-link{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}
.skip-link:focus{position:fixed;left:16px;top:16px;z-index:100;width:auto;height:auto;padding:8px 14px;border-radius:10px;background:var(--accent);color:var(--accent-fg);font-size:13.5px;font-weight:500;box-shadow:var(--shadow-lg)}
.i{width:18px;height:18px;flex:none}
code,pre,kbd,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
code{font-size:12.5px;background:var(--default);border-radius:6px;padding:1px 6px}
.tabular,.num{font-variant-numeric:tabular-nums}
.muted{color:var(--muted)}
.small{font-size:12.5px}
.sub{margin:2px 0 0;color:var(--muted);font-size:14px;max-width:72ch}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.brand{display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:12px}
.brand-mark{display:grid;place-items:center;color:var(--fg);flex:none}
.brand-mark .i{width:18px;height:18px}
.brand-text{display:flex;flex-direction:column;min-width:0;line-height:1.25}
.brand-name{font-weight:600;font-size:14px}
.brand-sub{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* --- buttons ------------------------------------------------------------------------- */
button,.button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 16px;border:0;border-radius:999px;background:var(--accent);color:var(--accent-fg);font:inherit;font-size:14px;font-weight:500;white-space:nowrap;cursor:pointer;user-select:none;touch-action:manipulation;transition:background-color .15s ease,transform .16s var(--ease-out),opacity .15s ease}
button:hover,.button:hover{background:color-mix(in oklab,var(--accent) 86%,var(--bg))}
button:active,.button:active{transform:scale(.96)}
button[aria-busy=true],button:disabled{opacity:.68;cursor:progress;transform:none}
button .i,.button .i{width:16px;height:16px}
button.secondary,.button.secondary,.button.ghost,button.ghost{background:var(--default);color:var(--fg)}
button.secondary:hover,.button.secondary:hover,.button.ghost:hover,button.ghost:hover{background:var(--default-hover)}
button.danger,.button.ghost.danger,.button.danger{background:var(--danger-soft);color:var(--danger-text)}
button.danger:hover,.button.ghost.danger:hover{background:color-mix(in oklab,var(--danger) 20%,var(--surface))}
button.sm,.button.sm{height:32px;padding:0 12px;font-size:13.5px}
button.xs,.button.xs{height:28px;padding:0 10px;font-size:12.5px}
button.lg,.button.lg{height:44px;padding:0 20px;font-size:15px}
.icon-btn{width:32px;height:32px;padding:0;border-radius:999px;background:var(--default);color:var(--fg);display:inline-grid;place-items:center}
.button.night{background:#fff;color:#030304}
.button.night-outline{background:rgb(255 255 255/.08);color:#fff}
.link{color:var(--fg);text-decoration:underline;text-decoration-color:var(--faint);text-underline-offset:3px}
.link:hover{text-decoration:underline;text-underline-offset:3px}
.more{display:inline-flex;align-items:center;gap:4px;color:var(--muted);font-size:13px;font-weight:500;white-space:nowrap;height:28px;padding:0 10px;border-radius:999px;transition:background-color .15s,color .15s}
.more .i{width:14px;height:14px}
.more:hover{color:var(--fg);background:var(--default)}

/* --- shared surfaces, fields & callouts ---------------------------------------------- */
.card{background:var(--surface);border-radius:16px;box-shadow:var(--shadow);margin-bottom:16px;min-width:0}
.card-head{padding:16px 16px 0}
.card-head.row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding-top:12px}
.card-title{display:flex;align-items:center;gap:10px;min-width:0}
.card-title>.i{display:none}
.card-sub{margin:2px 0 0;color:var(--muted);font-size:13px}
.card-body{padding:12px 16px 16px}
.card-body a:not(.button):not(.more):not(.plain):not(.badge):not([aria-current]):not(.icon-btn),.card-sub a,.notice a,.banner a,.steps a,.hint a{color:var(--fg);text-decoration:underline;text-decoration-color:var(--faint);text-underline-offset:3px}
.card-body a:not(.button):not(.more):not(.plain):not(.badge):not([aria-current]):not(.icon-btn):hover,.card-sub a:hover{text-decoration:underline;text-underline-offset:3px}
.rows>*{border-top:1px solid var(--separator)}
.rows>:first-child{border-top:0}
.tile-mark{display:inline-grid;place-items:center;flex:none;width:32px;height:32px;border-radius:999px;background:var(--surface-2);color:var(--fg)}
.tile-mark svg{width:16px;height:16px}
.tile-mark.sm{width:24px;height:24px}
.tile-mark.sm svg{width:13px;height:13px}
.tile-mark.lg{width:44px;height:44px}
.tile-mark.lg svg{width:22px;height:22px}
.tile-mark.client{background:var(--surface);box-shadow:var(--shadow)}
.tile-mark.mono{background:var(--default);color:var(--muted);font-size:12px;font-weight:600}
.tile-mark.sm.mono{font-size:10.5px}
.tile-mark.hued{background:color-mix(in oklab,var(--hue) 18%,var(--surface));color:color-mix(in oklab,var(--hue) 55%,var(--fg))}
textarea{width:100%;min-height:150px;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--surface);color:var(--fg);border:0;border-radius:12px;box-shadow:var(--shadow);padding:10px 12px;resize:vertical;transition:box-shadow .15s}
.card textarea,.card input[type=text],.card input[type=email],.card input[type=password],.card input[type=number],.card input[type=url],.card select{background:var(--surface-2);box-shadow:none}
input[type=text],input[type=email],input[type=password],input[type=number],input[type=search],input[type=url],select{width:100%;height:36px;font:inherit;font-size:14px;background:var(--surface);color:var(--fg);border:0;border-radius:12px;box-shadow:var(--shadow);padding:0 12px;transition:box-shadow .15s}
textarea:focus,input:focus,select:focus{outline:none;box-shadow:0 0 0 2px var(--fg)}
input[aria-invalid=true]{box-shadow:0 0 0 1.5px var(--danger)}
/* iOS zooms into any field under 16px when it takes focus and doesn't zoom back. */
@media (pointer:coarse){input,textarea,select{font-size:16px!important}}
::placeholder{color:var(--muted)}
label.field{display:block;font-size:14px;font-weight:500;margin:14px 0 6px}
/* Static inline info callout (never vanishes or overlaps toasts). */
.banner{display:flex;align-items:flex-start;gap:10px;margin:0 0 16px;padding:10px 14px;border-radius:12px;background:var(--default);color:var(--fg-2);font-size:13.5px;line-height:20px}
/* Confirmations are a toast: they float in, say what happened, and leave on their own. Errors
   stay in the page, where the problem is. */
.notice{position:fixed;z-index:60;right:24px;bottom:24px;display:flex;align-items:center;gap:10px;max-width:min(420px,calc(100vw - 32px));margin:0;padding:11px 16px 11px 12px;border-radius:14px;background:var(--surface);color:var(--fg);box-shadow:var(--shadow-lg);font-size:13.5px;font-weight:500;line-height:20px;pointer-events:none;animation:toast-in .26s var(--ease-out) both,toast-out .2s ease-out 4s forwards}
.notice::before{content:"";flex:none;width:18px;height:18px;border-radius:50%;background:var(--fg)}
.notice::after{content:"";position:absolute;left:19px;top:50%;width:4px;height:8px;border:solid var(--surface);border-width:0 1.75px 1.75px 0;transform:translateY(-62%) rotate(45deg)}
@keyframes toast-in{from{opacity:0;transform:translateY(10px) scale(.97)}}
@keyframes toast-out{to{opacity:0;transform:translateY(6px);visibility:hidden}}
.notice.error{position:static;display:flex;max-width:none;margin:0 0 16px;padding:10px 14px;border-radius:12px;background:var(--danger-soft);color:var(--danger-text);box-shadow:none;pointer-events:auto;animation:none}
.notice.error::before{width:7px;height:7px;background:var(--danger)}
.notice.error::after{content:none}
@media (max-width:640px){.notice{left:16px;right:16px;bottom:16px;max-width:none}}
div.notice{display:block;font-weight:400}
@media (prefers-reduced-motion:reduce){
  *:not(.notice){transition:none!important;animation:none!important}
  .notice{animation:fade-in .2s ease both,fade-out .2s ease 4s forwards}
}
@keyframes fade-in{from{opacity:0}}
@keyframes fade-out{to{opacity:0;visibility:hidden}}
`;

const BARE_CSS = `
.bare{width:min(460px,calc(100% - 32px));margin:0 auto;padding:56px 0 72px}
.bare>.brand{margin:0 0 24px -8px}
.bare .sub{margin-bottom:24px}
`;

const DOOR_CSS = `
/* The door (sign-in): one frame, one subject. A top bar (name, two links) and a status line
   (is it up, which build) frame the page; between them the horn stands on the left and the
   sign-in card on the right. src/horn.ts draws the horn in ASCII and the light its tip throws on
   one fixed canvas behind everything, so the light passes behind the card, whose edge catches
   it (--lit*). Neutral paper and ink; the only colour on the page is that light. */
.door{position:relative;display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;min-height:100vh;min-height:100dvh;background:var(--bg);
--bg:#f6f6f6;--surface:#fff;--default:rgb(0 0 0/.055);--default-hover:rgb(0 0 0/.09);--fg:#0a0a0a;--fg-2:#404040;--muted:#666666;--faint:#666666;--border:rgb(0 0 0/.1);--separator:rgb(0 0 0/.07);
--accent:#0a0a0a;--accent-fg:#fafafa;--danger-soft:rgb(228 0 20/.07);--danger-text:#c40012;--shadow:0 0 0 1px var(--border);--card-shadow:0 0 0 1px var(--border),0 1px 2px rgb(0 0 0/.04),0 18px 44px -16px rgb(0 0 0/.14);
--paper:var(--bg);--ink:var(--fg);--ink-2:var(--muted);--ink-3:var(--faint);--rule:var(--separator);--rule-2:var(--separator);--card:var(--surface);--muted-text:var(--muted);
--mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){.door{--bg:#0a0a0a;--surface:#131313;--default:rgb(255 255 255/.07);--default-hover:rgb(255 255 255/.12);--fg:#fafafa;--fg-2:#d4d4d4;--muted:#a1a1a1;--faint:#8e8e8e;--border:rgb(255 255 255/.11);--separator:rgb(255 255 255/.08);--accent:#fafafa;--accent-fg:#171717;--danger-soft:rgb(255 101 104/.14);--danger-text:#ff8a8c;--card-shadow:0 0 0 1px var(--border),0 24px 60px -20px rgb(0 0 0/.7)}}
.door-field{position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;opacity:0;transition:opacity 1.2s ease-out}
.door.is-live .door-field{opacity:1}
.door-top{position:relative;z-index:1;grid-column:1/-1;grid-row:1;display:flex;justify-content:space-between;align-items:center;height:64px;padding:0 28px}
.door-name{display:inline-flex;align-items:center;gap:7px;color:var(--fg);font-size:15px;font-weight:600;letter-spacing:-.015em}
.door-name .i{width:17px;height:17px}
.door-links{display:flex;gap:2px;margin-right:-10px}
.door-links a{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border-radius:8px;color:var(--muted);font-size:13px;font-weight:500;transition:color .15s ease-out,background-color .15s ease-out}
.door-links a:hover{color:var(--fg);background:var(--default)}
.door-links .i{width:15px;height:15px}
.door-art{position:relative;z-index:1;grid-column:1;grid-row:2;min-height:0;cursor:grab;touch-action:pan-y;user-select:none;-webkit-user-select:none}
.door-art:active{cursor:grabbing}
.horn-fallback{position:absolute;inset:0;display:grid;place-items:center;transition:opacity .9s ease-out;pointer-events:none}
.door.is-live .horn-fallback{opacity:0}
.horn-mark{width:min(46%,280px);height:auto;overflow:visible}
.horn-mark .draw{stroke-dasharray:1;stroke-dashoffset:1;animation:horn-draw 2.4s cubic-bezier(.23,1,.32,1) .15s forwards}
@keyframes horn-draw{to{stroke-dashoffset:0}}
.door-form{position:relative;z-index:1;grid-column:2;grid-row:2;display:flex;align-items:center;justify-content:center;padding:24px clamp(20px,4vw,64px);color:var(--fg)}
.door-form>.inner{position:relative;width:100%;max-width:400px;padding:32px;border-radius:18px;background:var(--surface);box-shadow:var(--card-shadow)}
.door-form>.inner::before{content:"";position:absolute;inset:-1px;padding:1.5px;border-radius:19px;pointer-events:none;background:radial-gradient(280px circle at var(--lit-x,0px) var(--lit-y,50%),var(--lit-c,#ff7a70),transparent 72%);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;opacity:var(--lit,0);transition:opacity .3s ease-out}
.door-form h1{margin-bottom:24px;font-size:26px;line-height:30px;font-weight:600;letter-spacing:-.03em}
.door-form .sub{margin:-16px 0 28px;font-size:14px;line-height:21px;color:var(--muted)}
.door-form label.field{font-size:13px;font-weight:500;margin-bottom:7px}
.door-form input[type=text],.door-form input[type=email],.door-form input[type=password],.door-form input[type=url]{height:40px;padding:0 12px;border-radius:10px;font-size:14px;background:var(--surface);box-shadow:0 0 0 1px var(--border)}
.door-form input:focus{box-shadow:0 0 0 1.5px var(--fg),0 0 0 5px var(--default)}
.door-form input[aria-invalid=true]{box-shadow:0 0 0 1.5px var(--danger-text)}
.door-form .hint{font-size:12.5px;line-height:18px;color:var(--muted)}
.door-form code{background:var(--default);color:var(--fg-2)}
.door-form button,.door-form .button{border-radius:10px}
.door-form button.lg,.door-form .button.lg{height:40px;font-size:14px;font-weight:500}
.door-foot{position:relative;z-index:1;grid-column:1/-1;grid-row:3;display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;min-height:52px;padding:8px 28px 14px;font-size:12.5px;line-height:18px;color:var(--muted)}
.door-status{display:inline-flex;align-items:center;gap:7px;color:var(--fg-2);font-weight:500}
.door-status .dot{width:6px;height:6px;border-radius:50%;background:var(--faint)}
.door-status[data-state=ready] .dot{background:#16a34a;box-shadow:0 0 0 3px rgb(22 163 74/.16)}
.door-status[data-state=degraded] .dot{background:#d97706;box-shadow:0 0 0 3px rgb(217 119 6/.16)}
.door-meta:not(:empty)+.door-status:not([hidden])::before{content:"";display:inline-block;width:1px;height:11px;margin-right:7px;background:var(--border);vertical-align:-1px}
.door-ver{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--faint)}
@media (max-width:900px){.door{display:flex;flex-direction:column}.door-top{height:56px;padding:0 20px}.door-art{min-height:min(40vh,330px)}.door-form{padding:0 16px 28px}.door-form>.inner{padding:24px}.door-foot{margin-top:auto;padding:8px 20px max(18px,env(safe-area-inset-bottom))}}
@media (max-width:420px){.door-links span{display:none}.door-links a{padding:0 8px}}
`;

const APP_CSS = `
/* --- shell --------------------------------------------------------------------------- */
.shell{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh;min-height:100dvh}
.side{position:sticky;top:0;height:100vh;height:100dvh;display:flex;flex-direction:column;gap:12px;padding:12px;box-shadow:inset -1px 0 0 rgb(0 0 0/.08);overflow-y:auto;scrollbar-width:none}
@media (prefers-color-scheme:dark){.side{box-shadow:inset -1px 0 0 rgb(255 255 255/.06)}}
.side-search{display:flex;align-items:center;gap:8px;height:36px;padding:0 10px;border-radius:12px;background:var(--surface);box-shadow:var(--shadow)}
.side-search .i{width:16px;height:16px;color:var(--muted)}
.side-search input[type=search]{flex:1;min-width:0;border:0;background:none;box-shadow:none;font:inherit;font-size:14px;color:var(--fg);outline:none;height:100%;padding:0}
.side-search input::placeholder{color:var(--muted)}
.side-search input::-webkit-search-cancel-button{display:none}
.nav{display:flex;flex-direction:column;gap:2px}
.nav-group{margin:14px 8px 4px;font-size:12px;font-weight:500;color:var(--muted)}
.nav-group:first-child{margin-top:4px}
.nav a{display:flex;align-items:center;gap:10px;height:36px;padding:0 8px;border-radius:12px;color:var(--fg);font-size:14px;transition:background-color .15s cubic-bezier(.4,0,.2,1)}
.nav a .i{color:var(--muted)}
.nav a:hover{background:color-mix(in oklab,var(--default) 70%,transparent)}
.nav a[aria-current=page]{background:var(--default);font-weight:500}
.nav a[aria-current=page] .i{color:var(--fg)}
.side-foot{margin-top:auto;display:flex;flex-direction:column;gap:2px}
.side-foot form{margin:0}
.side-foot a,.side-foot button{display:flex;align-items:center;justify-content:flex-start;gap:10px;width:100%;height:36px;padding:0 8px;border:0;border-radius:12px;background:none;color:inherit;font:inherit;font-size:14px;font-weight:400;cursor:pointer}
.side-foot a .i,.side-foot button .i{color:var(--muted)}
.side-foot a:hover,.side-foot button:hover{background:color-mix(in oklab,var(--default) 70%,transparent)}
.side-foot .ext{margin-left:auto;width:14px;height:14px}
.search-m{display:none}
.main{min-width:0;padding:16px 24px 48px}
.main>.inner{max-width:880px;margin:0 auto}
.main.wide>.inner{max-width:1320px}
.page-head{display:flex;align-items:center;justify-content:space-between;gap:12px 20px;flex-wrap:wrap;min-height:44px;margin:0 0 20px}
.page-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.foot{margin-top:40px;color:var(--muted);font-size:12.5px}
/* tablets: the sidebar folds to an icon rail, so every page and the sign-out stay one tap away */
@media (min-width:641px) and (max-width:900px){
  .shell{grid-template-columns:64px minmax(0,1fr)}
  .side{align-items:center;padding:12px 10px}
  .brand{order:-2;padding:6px 0}.brand-text{display:none}
  .side-search{display:none}
  .search-m{order:-1;display:grid;place-items:center;flex:none;width:44px;height:36px;border-radius:12px;color:var(--muted)}
  .search-m:hover{background:color-mix(in oklab,var(--default) 70%,transparent)}
  .search-m .i{width:18px;height:18px}
  .nav{align-items:center}
  .nav-group{width:28px;height:1px;margin:10px 0;overflow:hidden;color:transparent;background:color-mix(in oklab,var(--fg) 12%,transparent)}
  .nav-group:first-child{display:none}
  .nav a,.side-foot a,.side-foot button{width:44px;justify-content:center;padding:0}
  .nav a span,.side-foot span,.side-foot .ext{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
}
@media (max-width:640px){
  .shell{display:block}
  .side{position:sticky;z-index:20;height:auto;flex-direction:row;align-items:center;gap:6px;padding:8px 10px;box-shadow:inset 0 -1px 0 rgb(0 0 0/.08);background:color-mix(in srgb,var(--bg) 88%,transparent);-webkit-backdrop-filter:blur(16px) saturate(1.6);backdrop-filter:blur(16px) saturate(1.6)}
  .brand{padding:0}.brand-text{display:none}
  .nav{flex-direction:row;overflow-x:auto;scrollbar-width:none;flex:1;mask-image:linear-gradient(90deg,#000 88%,transparent)}
  .nav::-webkit-scrollbar{display:none}
  .nav a{height:32px;padding:0 10px;white-space:nowrap;gap:6px}
  .nav a .i{width:16px;height:16px}
  .nav-group,.side-search,.side-foot a{display:none}
  .search-m{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:999px;background:var(--default)}
  .search-m .i{width:16px;height:16px}
  .side-foot{flex:none;margin:0}
  .side-foot button{width:32px;height:32px;justify-content:center;padding:0;border-radius:999px;background:var(--default)}
  .side-foot button .i{width:16px;height:16px}
  .side-foot span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  .main{padding:16px 14px 40px}
}

/* --- layout grids --------------------------------------------------------------------- */
.section-label{margin:28px 0 10px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.section-label h2{font-size:16px;font-weight:600}
.section-label .count{color:var(--muted);font-weight:500;margin-left:6px;font-size:13px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr));gap:16px;align-items:stretch;margin-bottom:16px}
.grid2>.card{margin-bottom:0}
.split{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:16px;align-items:start;margin-bottom:16px}
.split.even{align-items:stretch}
.split.even>.card{height:100%;display:flex;flex-direction:column}
.split.even>.card>.card-body{flex:1;display:flex;flex-direction:column}
.split>.col{display:flex;flex-direction:column;gap:16px;min-width:0}
.split .card{margin-bottom:0}
@media (max-width:1100px){.split{grid-template-columns:minmax(0,1fr)}}
.stack{display:flex;flex-direction:column;gap:16px}

/* --- KPI cards ------------------------------------------------------------------------ */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr));gap:16px;margin-bottom:16px}
@media (max-width:640px){.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.stat{padding:14px}.stat-value{font-size:22px}}
.stat{display:block;background:var(--surface);border-radius:16px;box-shadow:var(--shadow);padding:16px;min-width:0;transition:box-shadow .15s}
a.stat:hover{box-shadow:var(--shadow-lg)}
.stat-label{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:14px;font-weight:500}
.stat-label .i{display:none}
.stat-value{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.6px;font-variant-numeric:tabular-nums}
.stat-hint{margin-top:2px;color:var(--muted);font-size:12.5px;display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* --- chips, marks, states -------------------------------------------------------------- */
.badge,.chip{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;background:var(--default);color:var(--fg-2);vertical-align:middle;border:0}
.badge .i,.chip .i{width:12px;height:12px}
.badge.ok,.chip.success{background:var(--success-soft);color:var(--success-text)}
.badge.error,.chip.danger{background:var(--danger-soft);color:var(--danger-text)}
.chip.warning{background:var(--warning-soft);color:var(--warning-text)}
.chip.accent,.badge.tool{background:var(--default);color:var(--fg)}
.chip.opal{background:var(--opal-soft);color:var(--opal-text)}
.badge.course{background:var(--default);color:var(--fg);font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.01em}
a.badge.course:hover{background:var(--default-hover)}
.trend{display:inline-flex;align-items:center;gap:2px;height:20px;padding:0 6px;border-radius:999px;background:var(--default);color:var(--muted);font-size:12px;font-weight:500;letter-spacing:0}
.src-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--hue);flex:none}
.who{display:inline-flex;align-items:center;gap:10px;min-width:0;vertical-align:middle}
.who-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.state{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px 0 7px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap;background:var(--success-soft);color:var(--success-text)}
.state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.state.bad{background:var(--danger-soft);color:var(--danger-text)}
.state.off{background:var(--default);color:var(--muted)}
.state.warn{background:var(--warning-soft);color:var(--warning-text)}
.empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:28px 12px;color:var(--muted);font-size:13.5px}
.empty .i{width:22px;height:22px;color:var(--faint)}
.empty p{margin:0;max-width:40ch}

/* --- lists ----------------------------------------------------------------------------- */
.list{list-style:none;margin:0;padding:0}
.list>li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid var(--separator);font-size:14px;min-width:0}
.list>li:first-child{border-top:0;padding-top:4px}
.list .grow{flex:1;min-width:0}
.list .end{flex:none;color:var(--muted);font-size:12.5px;text-align:right;font-variant-numeric:tabular-nums}

/* --- tables: grey wrapper, white rows, as HeroUI's data grid --------------------------- */
.table-wrap{background:var(--surface-2);border-radius:20px;padding:0 4px 4px;overflow-x:auto}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:14px}
th{text-align:left;font-weight:500;color:var(--muted);font-size:12px;line-height:16px;padding:10px 16px;white-space:nowrap}
td{padding:12px 16px;background:var(--surface);border-bottom:1px solid var(--separator);vertical-align:middle}
tbody tr:last-child td{border-bottom:0}
tbody tr:first-child td:first-child{border-top-left-radius:16px}
tbody tr:first-child td:last-child{border-top-right-radius:16px}
tbody tr:last-child td:first-child{border-bottom-left-radius:16px}
tbody tr:last-child td:last-child{border-bottom-right-radius:16px}
tbody tr:hover td{background:color-mix(in oklab,var(--surface) 96%,var(--fg) 4%)}
td.num,th.num{text-align:right;white-space:nowrap}
td.num{color:var(--muted)}
td.when{color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
td code,.tool{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:none;border:0;padding:0;color:var(--fg)}
.card .table-wrap{margin:0 -12px -12px;border-radius:0 0 16px 16px}
.what{display:inline-flex;align-items:center;gap:10px}
details summary{cursor:pointer;color:var(--muted);font-size:13px;list-style:none;display:flex;align-items:center;gap:6px;max-width:44ch}
details summary::-webkit-details-marker{display:none}
details summary::before{content:"";flex:none;width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;rotate:-45deg;transition:rotate .15s ease-out}
details[open] summary::before{rotate:45deg}
details[open]>:not(summary){animation:reveal .2s var(--ease-out)}
@keyframes reveal{from{opacity:0;transform:translateY(-4px)}}
details summary span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* --- code & commands ------------------------------------------------------------------- */
pre{font-size:12.5px;line-height:1.6;background:var(--surface-2);border-radius:12px;padding:12px 14px;overflow-x:auto;white-space:pre-wrap;word-break:break-word;margin:8px 0 0}
pre.night{background:#18181b;color:#fafafa;white-space:pre}
.cmd{display:flex;align-items:center;gap:8px;background:var(--surface-2);color:var(--fg);border-radius:12px;padding:4px 4px 4px 14px;margin:8px 0;min-width:0}
.cmd code{flex:1;min-width:0;background:none;padding:6px 0;color:inherit;font-size:12.5px;white-space:nowrap;overflow-x:auto;scrollbar-width:none}
.cmd code::-webkit-scrollbar{display:none}
.cmd .prompt{color:var(--muted);user-select:none}
.cmd button{height:30px;padding:0 12px;font-size:12.5px;background:var(--surface);color:var(--fg);box-shadow:var(--shadow)}
.cmd button:hover{background:var(--surface)}
.cmd button .i{width:14px;height:14px}
.cmd.hero{background:#18181b;color:#fafafa;padding:6px 6px 6px 16px}
.cmd.hero code{font-size:14px}
.cmd.hero button{background:rgb(255 255 255/.1);color:#fff;box-shadow:none}
.progress{height:6px;background:var(--default);border-radius:999px;overflow:hidden}
.progress>span{display:block;height:100%;background:var(--fg);border-radius:999px}

/* --- settings: label left, control right, separators between (HeroUI's settings page) --- */
.settings{display:flex;flex-direction:column}
.setting{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:16px 48px;padding:24px 0;border-top:1px solid var(--separator)}
.setting:first-child{border-top:0;padding-top:8px}
.setting-text h3{font-size:14px;font-weight:500;margin:0}
.setting-text p{margin:4px 0 0;font-size:13px;color:var(--muted);max-width:52ch}
.setting-control{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0}
.setting-control>form,.setting-control input,.setting-control textarea,.setting-control select{width:100%}
.setting-control .hint{margin:0;font-size:12.5px;color:var(--muted)}
.setting-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
@media (max-width:760px){.setting{grid-template-columns:minmax(0,1fr);gap:12px}}

/* --- segmented control ------------------------------------------------------------------ */
.filters{display:inline-flex;gap:2px;flex-wrap:wrap;padding:4px;background:var(--default);border-radius:999px}
.filters a{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:999px;font-size:13.5px;font-weight:500;color:var(--muted);transition:background-color .15s,color .15s}
.filters a .i{width:15px;height:15px}
.filters a:hover{color:var(--fg)}
.filters a[aria-current=true]{background:var(--surface);color:var(--fg);box-shadow:var(--shadow)}
@media (prefers-color-scheme:dark){.filters a[aria-current=true]{background:#46464c}}
.toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:16px}
.quick-filter-wrap{display:inline-flex;align-items:center;gap:6px;margin-left:auto}
.quick-filter{width:auto!important;min-width:168px;max-width:220px;height:34px!important;border-radius:999px!important;padding:0 12px!important;font-size:13px!important;background:var(--surface)!important;box-shadow:var(--shadow)!important}
.quick-filter-count{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
@media (max-width:640px){.quick-filter-wrap{width:100%;margin-left:0}.quick-filter{flex:1;max-width:none}}
.main.is-soft-nav{view-transition-name:panel-main}
::view-transition-group(panel-main){animation-duration:.12s}
::view-transition-image-pair(panel-main){overflow:visible;border-radius:0}
::view-transition-old(panel-main){animation:fade-out .09s ease both;height:auto;object-fit:fill}
::view-transition-new(panel-main){animation:fade-in .11s ease both;height:auto;object-fit:fill}

/* --- steps --------------------------------------------------------------------------- */
.steps{counter-reset:step;list-style:none;margin:0;padding:0}
.steps li{counter-increment:step;position:relative;padding:6px 0 6px 34px;font-size:14px;color:var(--fg-2)}
.steps li::before{content:counter(step);position:absolute;left:0;top:6px;width:22px;height:22px;border-radius:999px;background:var(--default);display:grid;place-items:center;font-size:12px;font-weight:600;color:var(--muted);font-variant-numeric:tabular-nums}
.steps li strong,.steps li em{color:var(--fg)}
.pager{display:flex;justify-content:center;margin-top:14px}
`;

// Shared double-submit & confirmation guard for auth, demo, OAuth consent, access setup, and
// account forms. Preserves clicked submitter name/value via hidden input before disabling buttons
// and restores buttons on bfcache `pageshow`.
const FORM_GUARD_SCRIPT = `<script data-cfasync="false">(function () {
  if (window.__unicornFormGuardBound) return;
  window.__unicornFormGuardBound = true;
  document.addEventListener("submit", function (event) {
    var form = event.target && event.target.closest ? event.target.closest("form") : null;
    if (!form || event.defaultPrevented) return;
    if (form.hasAttribute("data-confirm")) {
      if (!window.confirm(form.getAttribute("data-confirm") || "Are you sure?")) {
        event.preventDefault();
        return;
      }
    }
    if (!form.hasAttribute("data-submit-guard")) return;
    if (form.getAttribute("data-submitted") === "1") {
      event.preventDefault();
      return;
    }
    form.setAttribute("data-submitted", "1");
    var submitter = event.submitter || form.querySelector('button[type="submit"], input[type="submit"]');
    if (submitter && submitter.name) {
      var hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = submitter.name;
      hidden.value = submitter.value || "";
      hidden.setAttribute("data-guard-submitter", "1");
      form.appendChild(hidden);
    }
    var buttons = form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (btn.__origHtml === undefined) btn.__origHtml = btn.innerHTML;
      btn.setAttribute("aria-busy", "true");
      btn.disabled = true;
    }
    if (submitter && submitter.getAttribute && submitter.getAttribute("data-pending")) {
      submitter.textContent = submitter.getAttribute("data-pending");
    }
  });
  window.addEventListener("pageshow", function () {
    document.querySelectorAll('form[data-submitted="1"]').forEach(function (form) {
      form.removeAttribute("data-submitted");
      form.querySelectorAll("input[data-guard-submitter]").forEach(function (n) { n.remove(); });
      form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]').forEach(function (btn) {
        btn.disabled = false;
        btn.removeAttribute("aria-busy");
        if (btn.__origHtml !== undefined) btn.innerHTML = btn.__origHtml;
      });
    });
  });
})();</script>`;

function renderNav(active: string): string {
  const link = (page: NavLink) => {
    const noSoft = page.path === "/panel/connect" ? " data-no-soft" : "";
    return `<a href="${page.path}" title="${page.label}"${noSoft}${page.path === active ? ' aria-current="page"' : ""}>${page.icon ? icon(page.icon) : ""}<span>${page.label}</span></a>`;
  };
  // Notifications sit with Sources in both deployments (ADR-0055).
  const setup = [setupNav[0], { path: "/panel/notifications", label: "Notifications", icon: "bell" as const }, ...setupNav.slice(1)];
  const groups = [...NAV_GROUPS, { label: "Setup", links: setup }];
  return groups.map((group) => `<p class="nav-group">${group.label}</p>${group.links.map(link).join("")}`).join("");
}

function brand(href: string, withInstance = false): string {
  return `<a class="brand" href="${href}" translate="no"><span class="brand-mark">${icon("horn")}</span><span class="brand-text"><span class="brand-name">Unicorn</span>${withInstance ? `<span class="brand-sub">${instanceLabel}</span>` : ""}</span></a>`;
}

const ext = icon("external", "i ext");

// The panel's own icon (web/src/app/icon.svg), inlined so Worker pages such as sign-in have a
// tab icon even when no asset bundle is attached.
const FAVICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.75 21 21" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><style>g{stroke:#0a0a0a}@media (prefers-color-scheme:dark){g{stroke:#ffffff}}</style><g><path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g></svg>`)}`;
// The link card and touch icon are the brand's own, hosted with the landing page so every
// instance, self-hosted ones included, shares one copy.
const BRAND_ASSETS = "https://unicorn.tuuhub.com/brand/unicorn";

function head(title: string, layout: "app" | "bare" | "door", includePanelCss = false): string {
  const themeLight = layout === "door" ? "#f6f6f6" : "#f2f2f5";
  const themeDark = layout === "door" ? "#0a0a0a" : "#08080b";
  const layoutCss = layout === "door" ? DOOR_CSS : layout === "bare" ? BARE_CSS : APP_CSS;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="${themeLight}" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="${themeDark}" media="(prefers-color-scheme: dark)">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)}</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON}">
  <link rel="apple-touch-icon" href="${BRAND_ASSETS}/apple-icon.png">
  <meta property="og:title" content="Unicorn">
  <meta property="og:description" content="Deadlines, what your agents remember, and every call they made.">
  <meta property="og:image" content="${BRAND_ASSETS}/panel-card.jpg">
  <meta property="og:image:width" content="1800">
  <meta property="og:image:height" content="945">
  <meta name="twitter:card" content="summary_large_image">
  <style>${BASE_CSS}${layoutCss}${includePanelCss ? PANEL_HEAD_CSS : ""}</style>
</head>`;
}

export function renderPage(options: PageOptions): string {
  const layout = options.layout ?? "app";
  const authBroadcastScript = `<script data-cfasync="false">
    (function () {
      var k = "unicorn:auth-epoch";
      document.addEventListener("submit", function (e) {
        var f = e.target && e.target.closest ? e.target.closest("form") : null;
        if (!f) return;
        try {
          var p = new URL(f.getAttribute("action") || location.href, location.href).pathname;
          if (p === "/logout" || p === "/login" || p === "/signup" || p === "/account/delete") {
            localStorage.setItem(k, String(Date.now()) + ":" + Math.random().toString(36).slice(2));
          }
        } catch (_) {}
      }, true);
    })();
  </script>`;
  if (layout === "bare") {
    // The sprite carries the app marks (Claude, ChatGPT…) that the OAuth consent page shows.
    return `${head(options.title, "bare")}
<body>
  ${MARKS_SPRITE}
  <a class="skip-link" href="#main">Skip to main content</a>
  <main class="bare" id="main" tabindex="-1">
    ${brand("/")}
    <h1>${options.heading}</h1>
    ${options.subtitle ? `<p class="sub">${options.subtitle}</p>` : ""}
    ${options.body}
  </main>
  ${FORM_GUARD_SCRIPT}
  ${authBroadcastScript}
</body>
</html>`;
  }
  if (layout === "door") {
    return `${head(options.title, "door")}
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  <div class="door">
    <canvas class="door-field" aria-hidden="true"></canvas>
    <header class="door-top">
      <a class="door-name" href="${SITE}" target="_blank" rel="noopener" title="How Unicorn works">${icon("horn")}Unicorn</a>
      <nav class="door-links" aria-label="About Unicorn">
        <a href="${DOCS}" target="_blank" rel="noopener" aria-label="Docs">${icon("docs")}<span>Docs</span></a>
        <a href="${GITHUB}" target="_blank" rel="noopener" aria-label="GitHub">${icon("github")}<span>GitHub</span></a>
      </nav>
    </header>
    <section class="door-art" data-horn aria-hidden="true">
      <div class="horn-fallback">${HORN_FALLBACK}</div>
    </section>
    <main class="door-form" id="main" tabindex="-1"><div class="inner">
      <h1>${options.heading}</h1>
      ${options.subtitle ? `<p class="sub">${options.subtitle}</p>` : ""}
      ${options.body}
    </div></main>
    <footer class="door-foot">
      <span class="door-meta">${options.actions ?? ""}</span>
      <span class="door-status" data-door-status aria-live="polite" hidden><span class="dot" aria-hidden="true"></span><span data-status-text></span></span>
      ${doorBuild()}
    </footer>
  </div>
  ${HORN_SCRIPT}
  ${DOOR_STATUS_SCRIPT}
  ${FORM_GUARD_SCRIPT}
  ${authBroadcastScript}
</body>
</html>`;
  }
  const enableShell = options.connectSelf ?? (options.active === "/panel" || options.active.startsWith("/panel/"));
  const shellScripts = enableShell
    ? `<script type="speculationrules">{"prefetch":[{"where":{"and":[{"or":[{"href_matches":"/panel"},{"href_matches":"/panel/*"}]},{"not":{"href_matches":"/panel/connect"}},{"not":{"href_matches":"/panel/plans"}},{"not":{"href_matches":"/panel/plans?*"}},{"not":{"href_matches":"/panel/export"}},{"not":{"href_matches":"/panel/due.ics"}},{"not":{"href_matches":"/panel/notifications"}},{"not":{"href_matches":"/panel/ed/*"}}]},"eagerness":"moderate"}]}</script>
      ${PANEL_SHELL_SCRIPT}`
    : `<script data-cfasync="false">
        // A confirmation shows once: drop its flag from the address so a reload doesn't repeat it.
        (function () {
          var url = new URL(location.href), flags = ["saved", "synced", "schedulerStarted", "signedIn", "disconnected", "removed", "revoked", "marked", "moved", "unread", "error"];
          var hit = flags.filter(function (flag) { return url.searchParams.has(flag); });
          if (!hit.length) return;
          hit.forEach(function (flag) { url.searchParams.delete(flag); });
          history.replaceState(null, "", url.pathname + url.search + url.hash);
        })();
      </script>${authBroadcastScript}`;
  const scopeAttr = options.sessionScope ? ` data-session-scope="${escapeHtml(options.sessionScope)}"` : "";
  const preloadAttr = options.preloadEnabled ? ' data-preload="1"' : "";
  const activeAttr = ` data-active="${escapeHtml(options.active)}"`;
  const shellAttr = enableShell ? ' data-has-shell="1"' : "";
  return `${head(options.title, "app", true)}
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  ${MARKS_SPRITE}
  <div class="shell">
    <aside class="side">
      ${brand(brandHref, true)}
      <form class="side-search" method="get" action="/panel/search" role="search">${icon("search")}<input type="search" name="q" placeholder="Search everything" title="Press / to search" aria-label="Search everything">${enableShell ? '<kbd class="side-kbd" data-open-cmd role="button" tabindex="0" title="Command palette (⌘K)">⌘K</kbd>' : ""}</form>
      <nav class="nav" aria-label="Dashboard">${renderNav(options.active)}</nav>
      <a class="search-m" href="/panel/search" aria-label="Search">${icon("search")}</a>
      <div class="side-foot">
        <a href="${DOCS}" target="_blank" rel="noopener" title="Docs">${icon("docs")}<span>Docs</span>${ext}</a>
        <a href="${GITHUB}" target="_blank" rel="noopener" title="GitHub">${icon("github")}<span>GitHub</span>${ext}</a>
        <form method="post" action="/logout"><button type="submit" title="Sign out">${icon("signout")}<span>Sign out</span></button></form>
      </div>
    </aside>
    <main class="main${options.wide ? " wide" : ""}" id="main" tabindex="-1"${activeAttr}${scopeAttr}${preloadAttr}${shellAttr}><div class="inner">
      <header class="page-head">
        <div><h1>${options.heading}</h1>${options.subtitle ? `<p class="sub">${options.subtitle ?? ""}</p>` : ""}</div>
        ${options.actions ? `<div class="page-actions">${options.actions}</div>` : ""}
      </header>
      ${options.body}
      ${footNote ? `<footer class="foot">${footNote}</footer>` : ""}
      ${shellScripts}
    </div></main>
  </div>
  ${FORM_GUARD_SCRIPT}
</body>
</html>`;
}

export function weakEtag(body: string): string {
  const hash = new Hash128();
  hash.writeString(body);
  return `W/"${hash.digestHex()}"`;
}

export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const target = etag.startsWith("W/") ? etag.slice(2) : etag;
  for (const raw of trimmed.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    const normalized = token.startsWith("W/") ? token.slice(2) : token;
    if (normalized === target) return true;
  }
  return false;
}

// `allow` widens the policy for one page: Notifications needs fetch() and a service worker
// from its own origin to subscribe the browser to Web Push (ADR-0055); OAuth /authorize omits
// `form-action 'self'` because Chromium enforces `form-action` on 302 redirects after POSTing
// Approve/Deny back to the client's cross-origin callback URL (claude.ai, chatgpt.com, loopback,
// or native app schemes).
export function htmlResponse(
  body: string,
  status = 200,
  allow: { connectSelf?: boolean; workerSelf?: boolean; externalFormAction?: boolean } = {},
): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // script-src is inline-only, no external hosts: /settings' progressive
      // enhancement (copy buttons, timezone auto-detect) is the only script on
      // any page, and CSS-var theming needs style-src unsafe-inline too.
      "content-security-policy":
        `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: ${BRAND_ASSETS}/` +
        (allow.externalFormAction ? "" : "; form-action 'self'") +
        "; base-uri 'none'; frame-ancestors 'none'" +
        (allow.connectSelf ? "; connect-src 'self'" : "") +
        (allow.workerSelf ? "; worker-src 'self'" : ""),
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "x-frame-options": "DENY",
      // "same-origin", not "no-referrer": since Chrome 85 the Origin header on
      // same-origin form POSTs honors the referrer policy, and "no-referrer"
      // serializes it to "null" — which would make the /settings CSRF origin
      // check reject every real browser submission.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      // This page carries ADMIN_TOKEN-gated state and CSRF-protected forms —
      // never cache it, and never let a browser fall back to plain HTTP for it.
      "strict-transport-security": "max-age=63072000; includeSubDomains",
      "cache-control": "no-store",
    },
  });
}

const SESSION_SCOPE_CACHE_LIMIT = 256;
const sessionScopeCache = new Map<string, string>();

export async function computeSessionScope(adminToken: string): Promise<string> {
  if (!adminToken) return "";
  const hit = sessionScopeCache.get(adminToken);
  if (hit !== undefined) {
    sessionScopeCache.delete(adminToken);
    sessionScopeCache.set(adminToken, hit);
    return hit;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(adminToken),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("unicorn-panel-session-scope:v1"));
  const scope = Array.from(new Uint8Array(sig).subarray(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (sessionScopeCache.size >= SESSION_SCOPE_CACHE_LIMIT) {
    const oldest = sessionScopeCache.keys().next().value;
    if (oldest !== undefined) sessionScopeCache.delete(oldest);
  }
  sessionScopeCache.set(adminToken, scope);
  return scope;
}

function stampSessionScope(html: string, scope: string): string {
  if (!scope || html.includes("data-session-scope=")) return html;
  return html.replace(/<main\b([^>]*\bclass="main[^"]*")/, `<main$1 data-session-scope="${escapeHtml(scope)}"`);
}

export interface PanelFragment {
  title: string;
  active: string;
  mainClass: string;
  sessionScope: string;
  innerHtml: string;
}

/** Extracts the <main> fragment and metadata from a full renderPage() HTML document. */
export function extractPanelFragment(html: string, sessionScope = ""): PanelFragment {
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  const mainMatch = html.match(/<main\b([^>]*)>([\s\S]*?)<\/main>/i);
  const attrs = mainMatch?.[1] ?? "";
  const classMatch = attrs.match(/\bclass="([^"]*)"/i);
  const activeMatch = attrs.match(/\bdata-active="([^"]*)"/i);
  const scopeMatch = attrs.match(/\bdata-session-scope="([^"]*)"/i);
  const rawInner = mainMatch?.[2] ?? html;
  const innerHtml = rawInner
    .replace(/<script\b[^>]*\btype="speculationrules"[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\bdata-shell\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const title = (titleMatch?.[1] ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  return {
    title,
    active: activeMatch?.[1] ?? "",
    mainClass: classMatch?.[1] ?? "main",
    sessionScope: sessionScope || scopeMatch?.[1] || "",
    innerHtml,
  };
}

/**
 * Authenticated panel HTML (or compact JSON fragment when `X-Unicorn-Fragment: 1` is sent)
 * with weak ETag + conditional 304 Not Modified.
 * Uses `Cache-Control: private, no-cache` and `Vary: Cookie, Authorization, X-Unicorn-Fragment`
 * so shared proxies never store user data while repeat navigations transfer 0 bytes when
 * unchanged and soft navigations skip ~65 KB of repeated <head> CSS and shell JS.
 */
export function panelHtmlResponse(
  request: Request,
  body: string,
  status = 200,
  allow: { connectSelf?: boolean; workerSelf?: boolean; sessionScope?: string } = {},
): Response {
  const scopedBody = allow.sessionScope ? stampSessionScope(body, allow.sessionScope) : body;
  const response = htmlResponse(scopedBody, status, { ...allow, connectSelf: true, workerSelf: true });
  if (status !== 200) return response;
  const wantsFragment = request.headers.get("x-unicorn-fragment") === "1";
  const payload = wantsFragment ? JSON.stringify(extractPanelFragment(scopedBody, allow.sessionScope ?? "")) : scopedBody;
  const etag = weakEtag(payload);
  const headers = new Headers(response.headers);
  if (wantsFragment) headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "private, no-cache");
  headers.set("etag", etag);
  headers.set("vary", "Cookie, Authorization, X-Unicorn-Fragment");
  if (allow.sessionScope) headers.set("x-unicorn-session-scope", allow.sessionScope);
  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    headers.delete("content-type");
    return new Response(null, { status: 304, headers });
  }
  return new Response(payload, { status, headers });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
