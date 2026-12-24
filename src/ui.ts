// The two pages the Worker writes itself: the sign-in and the OAuth consent page. Everything else
// a person sees is the panel in web/. Plain HTML and CSS strings (ADR-0026): these pages must work
// even in a deployment without the panel's assets, and load nothing from anywhere else.

import { buildChip } from "./build-info";
import { HORN_FALLBACK, HORN_SCRIPT } from "./horn";
import { icon } from "./marks";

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

export interface PageOptions {
  title: string;
  heading: string;
  subtitle?: string;
  body: string;
  /** "bare": one centred column, for the consent pop-up. "door": the sign-in, with the horn. */
  layout: "bare" | "door";
  /** The left end of the sign-in's status line. */
  meta?: string;
}

const BASE_CSS = `
:root{color-scheme:light;
--bg:#f2f2f5;--surface:#ffffff;--surface-2:#f6f6f8;--default:#ebebef;--default-hover:#e1e1e7;
--fg:#17161c;--fg-2:#3c3b44;--muted:#65646f;--faint:#676670;--border:#e3e2e8;--separator:#e8e7ed;
--accent:#17161c;--accent-fg:#ffffff;--danger:#e5484d;--danger-soft:#fce5e5;--danger-text:#c4262c;
--shadow:0 0 0 1px var(--border);--shadow-lg:0 0 0 1px var(--border),0 12px 28px -10px rgb(23 22 28/.18);
--ease-out:cubic-bezier(.23,1,.32,1)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;
--bg:#08080b;--surface:#131318;--surface-2:#1a1a20;--default:#22222a;--default-hover:#2c2c35;
--fg:#f4f3f7;--fg-2:#d3d2db;--muted:#9a99a6;--faint:#8e8d9b;--border:#24232b;--separator:#202027;
--accent:#f4f3f7;--accent-fg:#131318;--danger-soft:#33161a;--danger-text:#ff7a7e;
--shadow-lg:0 0 0 1px var(--border),0 16px 36px rgb(0 0 0/.55)}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue","Noto Sans",Arial,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
a{color:inherit;text-decoration:none;touch-action:manipulation}
h1,h2{text-wrap:balance}
h1{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}
h2{margin:0;font-size:16px;line-height:24px;font-weight:500}
p,li{text-wrap:pretty}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px;border-radius:8px}
main:focus{outline:none}
.skip-link{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}
.skip-link:focus{position:fixed;left:16px;top:16px;z-index:100;width:auto;height:auto;padding:8px 14px;border-radius:10px;background:var(--accent);color:var(--accent-fg);font-size:13.5px;font-weight:500;box-shadow:var(--shadow-lg)}
.i{width:18px;height:18px;flex:none}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12.5px;background:var(--default);border-radius:6px;padding:1px 6px}
.sub{margin:2px 0 0;color:var(--muted);font-size:14px;max-width:72ch}
.brand{display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:12px}
.brand-mark{display:grid;place-items:center;color:var(--fg);flex:none}
.brand-text{display:flex;flex-direction:column;min-width:0;line-height:1.25}
.brand-name{font-weight:600;font-size:14px}
button,.button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 16px;border:0;border-radius:999px;background:var(--accent);color:var(--accent-fg);font:inherit;font-size:14px;font-weight:500;white-space:nowrap;cursor:pointer;user-select:none;touch-action:manipulation;transition:background-color .15s ease,transform .16s var(--ease-out),opacity .15s ease}
button:hover,.button:hover{background:color-mix(in oklab,var(--accent) 86%,var(--bg))}
button:active,.button:active{transform:scale(.96)}
button[aria-busy=true],button:disabled{opacity:.68;cursor:progress;transform:none}
button .i,.button .i{width:16px;height:16px}
button.secondary,.button.secondary{background:var(--default);color:var(--fg)}
button.secondary:hover,.button.secondary:hover{background:var(--default-hover)}
button.lg,.button.lg{height:44px;padding:0 20px;font-size:15px}
.card{background:var(--surface);border-radius:16px;box-shadow:var(--shadow);margin-bottom:16px;min-width:0}
.card-head{padding:16px 16px 0}
.card-sub{margin:2px 0 0;color:var(--muted);font-size:13px}
.card-body{padding:12px 16px 16px}
.rows>*{border-top:1px solid var(--separator)}
.rows>:first-child{border-top:0}
.tile-mark{display:inline-grid;place-items:center;flex:none;width:44px;height:44px;border-radius:999px;background:var(--surface-2);color:var(--fg)}
.tile-mark svg{width:22px;height:22px}
.tile-mark.client{background:var(--surface);box-shadow:var(--shadow)}
.tile-mark.mono{background:var(--default);color:var(--muted);font-size:12px;font-weight:600}
input[type=password]{width:100%;height:36px;font:inherit;font-size:14px;background:var(--surface);color:var(--fg);border:0;border-radius:12px;box-shadow:var(--shadow);padding:0 12px;transition:box-shadow .15s}
input:focus{outline:none;box-shadow:0 0 0 2px var(--fg)}
/* iOS zooms into any field under 16px when it takes focus and doesn't zoom back. */
@media (pointer:coarse){input{font-size:16px!important}}
label.field{display:block;font-size:14px;font-weight:500;margin:14px 0 6px}
.notice.error{display:flex;align-items:center;gap:10px;margin:0 0 16px;padding:10px 14px;border-radius:12px;background:var(--danger-soft);color:var(--danger-text);font-size:13.5px;font-weight:500;line-height:20px}
.notice.error::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--danger)}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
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
--accent:#0a0a0a;--accent-fg:#fafafa;--danger-soft:rgb(228 0 20/.07);--danger-text:#c40012;--shadow:0 0 0 1px var(--border);--card-shadow:0 0 0 1px var(--border),0 1px 2px rgb(0 0 0/.04),0 18px 44px -16px rgb(0 0 0/.14);}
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
.door-form input[type=password]{height:40px;padding:0 12px;border-radius:10px;font-size:14px;background:var(--surface);box-shadow:0 0 0 1px var(--border)}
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

// The panel's own icon (web/src/app/icon.svg), inlined so Worker pages such as sign-in have a
// tab icon even when no asset bundle is attached.
const FAVICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.75 21 21" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><style>g{stroke:#0a0a0a}@media (prefers-color-scheme:dark){g{stroke:#ffffff}}</style><g><path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g></svg>`)}`;
// The link card and touch icon are the brand's own, hosted with the landing page so every
// instance, self-hosted ones included, shares one copy.
const BRAND_ASSETS = "https://unicorn.tuuhub.com/brand/unicorn";

function head(title: string, layout: "bare" | "door"): string {
  const [themeLight, themeDark] = layout === "door" ? ["#f6f6f6", "#0a0a0a"] : ["#f2f2f5", "#08080b"];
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
  <meta property="og:description" content="Moodle, Ed and OnTrack for you and your agents.">
  <meta property="og:image" content="${BRAND_ASSETS}/panel-card.jpg">
  <meta property="og:image:width" content="1800">
  <meta property="og:image:height" content="945">
  <meta name="twitter:card" content="summary_large_image">
  <style>${BASE_CSS}${layout === "door" ? DOOR_CSS : BARE_CSS}</style>
</head>`;
}

export function renderPage(options: PageOptions): string {
  const subtitle = options.subtitle ? `<p class="sub">${options.subtitle}</p>` : "";
  if (options.layout === "bare") {
    return `${head(options.title, "bare")}
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  <main class="bare" id="main" tabindex="-1">
    <a class="brand" href="/" translate="no"><span class="brand-mark">${icon("horn")}</span><span class="brand-text"><span class="brand-name">Unicorn</span></span></a>
    <h1>${options.heading}</h1>
    ${subtitle}
    ${options.body}
  </main>
  ${FORM_GUARD_SCRIPT}
</body>
</html>`;
  }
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
      ${subtitle}
      ${options.body}
    </div></main>
    <footer class="door-foot">
      <span class="door-meta">${options.meta ?? ""}</span>
      <span class="door-status" data-door-status aria-live="polite" hidden><span class="dot" aria-hidden="true"></span><span data-status-text></span></span>
      ${doorBuild()}
    </footer>
  </div>
  ${HORN_SCRIPT}
  ${DOOR_STATUS_SCRIPT}
  ${FORM_GUARD_SCRIPT}
</body>
</html>`;
}

// `allow` widens the policy for one page: the sign-in reads /health; /authorize omits
// `form-action 'self'` because Chromium enforces `form-action` on the 302 that follows
// Approve/Deny back to the client's own callback URL (claude.ai, chatgpt.com, loopback, or a
// native app scheme).
export function htmlResponse(
  body: string,
  status = 200,
  allow: { connectSelf?: boolean; externalFormAction?: boolean } = {},
): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: ${BRAND_ASSETS}/` +
        (allow.externalFormAction ? "" : "; form-action 'self'") +
        "; base-uri 'none'; frame-ancestors 'none'" +
        (allow.connectSelf ? "; connect-src 'self'" : ""),
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "x-frame-options": "DENY",
      // "same-origin", not "no-referrer": since Chrome 85 the Origin header on same-origin form
      // POSTs follows the referrer policy, and "no-referrer" turns it into "null", which would
      // make the origin check reject every real browser submission.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=63072000; includeSubDomains",
      "cache-control": "no-store",
    },
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
