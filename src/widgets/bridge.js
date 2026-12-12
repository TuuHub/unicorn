// Minimal MCP Apps + ChatGPT Apps SDK host bridge (ADR-0037).

const isFn = (v) => typeof v === "function";
const isObj = (v) => !!(v && typeof v === "object");

export function detectCapabilities(hostCapabilities, openaiGlobal) {
  const c = hostCapabilities || {};
  return {
    message: isFn(openaiGlobal?.sendFollowUpMessage) || !!c.message,
    updateModelContext: !!c.updateModelContext,
  };
}

export function isTrustedMessageSource(eventSource, parentWindow) {
  return eventSource === parentWindow;
}

// The ui/initialize params. The spec names the view's identity appInfo, not
// clientInfo (the core MCP initialize field). Hosts check the request against
// the spec's schema: Claude rejected clientInfo, and every widget showed as
// "There was a problem displaying content".
export const INITIALIZE_PARAMS = Object.freeze({
  protocolVersion: "2026-01-26",
  appCapabilities: {},
  appInfo: { name: "unicorn-widget", version: "0.1.0" },
});

const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const WS_RE = /[\t\n\r\f\v ]+/g;
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

export function isSafeLinkUrl(url) {
  const raw = String(url ?? "");
  if (CTRL_RE.test(raw)) return false;
  const m = raw.trim().replace(WS_RE, "").match(SCHEME_RE);
  return m ? SAFE_SCHEMES.has(m[1].toLowerCase()) : true;
}

const ALLOWED_VAR_RE =
  /^--(color-(background-(primary|secondary)|border-primary|text-(primary|secondary)|accent)|font-sans|border-radius-md)$/;
const UNSAFE_CSS_RE = /[;{}]|url\s*\(|expression\s*\(/i;
const SIDES = ["top", "right", "bottom", "left"];

export function applyHostContext(context, targetDoc) {
  const el = (targetDoc || (typeof document !== "undefined" ? document : null))?.documentElement;
  if (!isObj(context) || !el) return;
  const st = el.style;

  if (context.theme === "dark" || context.theme === "light") {
    el.dataset.theme = st.colorScheme = context.theme;
  }

  const vars = context.styles?.variables;
  if (isObj(vars)) {
    for (const [k, v] of Object.entries(vars)) {
      if (ALLOWED_VAR_RE.test(k) && typeof v === "string" && v.length <= 200 && !UNSAFE_CSS_RE.test(v)) {
        st.setProperty(k, v);
      }
    }
  }

  const insets = context.safeAreaInsets;
  if (isObj(insets)) {
    for (const s of SIDES) {
      const n = Number(insets[s]);
      if (Number.isFinite(n) && n >= 0) st.setProperty(`--u-safe-${s}`, `${Math.min(n, 200)}px`);
    }
  }
}

if (typeof window !== "undefined") {
  const w = window;
  const doc = document;
  const rootEl = doc.documentElement;
  const N = "ui/notifications/";
  const par = w.parent;
  const inIframe = !!(par && par !== w);
  let reqId = 0;
  let onResult = null;
  let onCtx = null;
  let sizeObs = null;
  let sizeRaf = 0;
  let oaBound = false;
  let liveEl = null;
  const pending = new Map();
  const timers = new WeakMap();

  const getOa = () => (isObj(w.openai) ? w.openai : null);
  const escSel = (v) => {
    const s = String(v ?? "");
    return typeof CSS !== "undefined" && isFn(CSS.escape) ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
  };
  const post = (m) => par.postMessage(m, "*");
  const notify = (method, params) => post({ jsonrpc: "2.0", method, params });

  const req = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++reqId;
      const t = setTimeout(() => pending.delete(id) && reject(new Error(`${method} timed out`)), 15000);
      pending.set(id, { resolve, reject, t });
      post({ jsonrpc: "2.0", id, method, params });
    });

  const unwrap = (name, r, raw) => {
    if (r?.isError) {
      throw new Error((r.content || []).map((b) => b.text).filter(Boolean).join(" ") || `${name} failed`);
    }
    return isObj(r) && "structuredContent" in r ? (r.structuredContent ?? null) : raw ? (r ?? null) : null;
  };

  const announce = (msg) => {
    const b = doc.body;
    if (!b) return;
    if (!liveEl || !b.contains(liveEl)) {
      liveEl = doc.createElement("div");
      liveEl.className = "u-sr-only";
      liveEl.setAttribute("role", "status");
      liveEl.setAttribute("aria-live", "polite");
      b.appendChild(liveEl);
    }
    liveEl.textContent = "";
    liveEl.textContent = msg;
  };

  const oaCtx = (oa) => ({ theme: oa.theme, safeAreaInsets: oa.safeArea?.insets });
  const pushCtx = (ctx) => {
    if (!ctx) return;
    applyHostContext(ctx);
    onCtx?.(ctx);
  };

  if (inIframe) {
    w.addEventListener("message", (ev) => {
      if (!isTrustedMessageSource(ev.source, par)) return;
      const d = ev.data;
      if (d?.jsonrpc !== "2.0") return;
      // Host requests use a separate id space and can overlap our pending calls.
      if (d.id !== undefined && (d.method === "ping" || d.method === "ui/resource-teardown")) {
        post({ jsonrpc: "2.0", id: d.id, result: {} });
        return;
      }
      if (d.id !== undefined && d.method === undefined && pending.has(d.id)) {
        const p = pending.get(d.id);
        pending.delete(d.id);
        clearTimeout(p.t);
        d.error ? p.reject(new Error(d.error.message || "request failed")) : p.resolve(d.result);
      } else if (d.method === `${N}tool-result`) {
        onResult?.(d.params?.structuredContent ?? null);
      } else if (d.method === `${N}host-context-changed`) {
        pushCtx(d.params || {});
      }
    });
  }

  const bridge = {
    capabilities: { message: false, updateModelContext: false },
    isSafeLinkUrl,
    escapeSelector: escSel,

    async init({ onToolResult, onHostContext } = {}) {
      onResult = onToolResult || null;
      onCtx = onHostContext || null;
      const oa = getOa();
      if (oa) {
        bridge.capabilities = detectCapabilities(null, oa);
        pushCtx(oaCtx(oa));
        onResult?.(oa.toolOutput ?? null);
        if (!oaBound) {
          oaBound = true;
          w.addEventListener("openai:set_globals", (ev) => {
            const g = ev?.detail?.globals || getOa();
            if (!g) return;
            if (g.theme || g.safeArea) pushCtx(oaCtx(g));
            if ("toolOutput" in g) onResult?.(g.toolOutput ?? null);
          });
        }
        return;
      }
      if (!inIframe) {
        const f = w.__UNICORN_PREVIEW__ || {};
        bridge.capabilities = detectCapabilities(f.hostCapabilities, null);
        pushCtx(f.hostContext || {});
        onResult?.(f.structuredContent ?? null);
        return;
      }
      const r = await req("ui/initialize", INITIALIZE_PARAMS);
      bridge.capabilities = detectCapabilities(r?.hostCapabilities, null);
      notify(`${N}initialized`, {});
      pushCtx(r?.hostContext);
    },

    async callTool(name, args) {
      const oa = getOa();
      if (isFn(oa?.callTool)) return unwrap(name, await oa.callTool(name, args || {}), true);
      if (!inIframe) throw new Error("callTool unavailable");
      return unwrap(name, await req("tools/call", { name, arguments: args || {} }), false);
    },

    openLink(url) {
      if (!isSafeLinkUrl(url)) return Promise.reject(new Error("Unsafe link scheme"));
      const oa = getOa();
      if (isFn(oa?.openExternal)) return Promise.resolve(oa.openExternal({ href: url }));
      if (!inIframe || oa) {
        w.open(url, "_blank", "noopener,noreferrer");
        return Promise.resolve();
      }
      return req("ui/open-link", { url });
    },

    sendMessage(text) {
      const oa = getOa();
      if (isFn(oa?.sendFollowUpMessage)) return Promise.resolve(oa.sendFollowUpMessage({ prompt: text }));
      if (!inIframe || oa) return Promise.reject(new Error("sendMessage unavailable"));
      return req("ui/message", { role: "user", content: [{ type: "text", text }] });
    },

    async sendPrompt(btn, text) {
      const ds = btn?.dataset;
      if (!ds || ds.sending || btn.disabled) return;
      const orig = (ds.origLabel ||= btn.textContent);
      clearTimeout(timers.get(btn));
      ds.sending = "1";
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      btn.textContent = "Sending…";
      const end = (ok) => {
        btn.removeAttribute("aria-busy");
        const lbl = ok ? "Sent" : "Failed — retry";
        btn.textContent = lbl;
        announce(ok ? "Sent to chat" : "Could not send message.");
        if (!ok) {
          delete ds.sending;
          btn.disabled = false;
        }
        timers.set(
          btn,
          setTimeout(() => {
            if (ok) {
              delete ds.sending;
              btn.disabled = false;
              btn.textContent = orig;
            } else if (btn.textContent === lbl) btn.textContent = orig;
          }, ok ? 1600 : 2600),
        );
      };
      try {
        const res = await bridge.sendMessage(text);
        end(!res || res.isError !== true);
      } catch {
        end(false);
      }
    },

    updateModelContext(summary) {
      if (!bridge.capabilities.updateModelContext || !inIframe || getOa()) return Promise.resolve();
      return req("ui/update-model-context", { content: [{ type: "text", text: summary }] }).catch(() => {});
    },

    preserveRender(el, fn) {
      if (!el) return fn();
      const act = doc.activeElement;
      const fk = act && el.contains(act) ? act.dataset?.focusKey : null;
      const q = (s) => el.querySelectorAll(s);
      const open = new Set();
      q("details[open][data-details-key]").forEach((d) => open.add(d.dataset.detailsKey));
      fn();
      open.size && q("details[data-details-key]").forEach((d) => open.has(d.dataset.detailsKey) && (d.open = true));
      const next = fk && el.querySelector(`[data-focus-key="${escSel(fk)}"]`);
      next && !next.disabled && next.focus?.({ preventScroll: true });
    },

    watchSize() {
      sizeObs?.disconnect();
      sizeRaf && w.cancelAnimationFrame?.(sizeRaf);
      sizeObs = null;
      sizeRaf = 0;
      const oa = getOa();
      if ((!inIframe && !oa) || typeof ResizeObserver === "undefined") return;
      let lw = 0;
      let lh = 0;
      let nw = 0;
      let nh = 0;
      const flush = () => {
        sizeRaf = 0;
        const width = nw || rootEl.clientWidth;
        const height = nh || Math.ceil(rootEl.getBoundingClientRect().height);
        nw = nh = 0;
        if (width === lw && height === lh) return;
        lw = width;
        lh = height;
        if (isFn(oa?.notifyIntrinsicHeight)) oa.notifyIntrinsicHeight(height);
        else if (inIframe && !oa) notify(`${N}size-changed`, { width, height });
      };
      const sched = (width, height) => {
        if (width > 0) nw = width;
        if (height > 0) nh = height;
        sizeRaf ||= w.requestAnimationFrame(flush);
      };
      sizeObs = new ResizeObserver((entries) => {
        for (const e of entries) {
          const b = e.borderBoxSize?.[0] || e.borderBoxSize;
          const r = e.contentRect;
          sched(Math.ceil(b?.inlineSize ?? r?.width ?? 0), Math.ceil(b?.blockSize ?? r?.height ?? 0));
        }
      });
      sizeObs.observe(rootEl);
      sched(0, 0);
    },
  };

  w.Unicorn = { ...(w.Unicorn || {}), bridge };
}
