// Tiny safe markdown subset for brief and plan bodies (ADR-0037).

const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ESC_RE = /[&<>"']/g;
const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const WS_RE = /[\t\n\r\f\v ]+/g;
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

const NUL_RE = /\u0000/g;
const ESC_NUL_RE = /\u0000\u0001/g;
const CODE_RE = /`([^`]+)`/g;
const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const STRONG_RE = /\*\*([^*]+)\*\*|__([^_]+)__/g;
const EM_RE = /(?<![*_\w])\*([^*]+)\*(?!\w)|(?<![*_\w])_([^_]+)_(?!\w)/g;
const RESTORE_RE = /\u0000(?:\u0001|(\d+)\u0002)/g;

const CRLF_RE = /\r\n/g;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const TASK_RE = /^\s*[-*]\s+\[( |x|X|\/)\]\s+(.*)$/;
const BULLET_RE = /^[-*]\s+(.*)$/;
const ORDERED_RE = /^\d+\.\s+(.*)$/;

export function escapeHtml(text) {
  return String(text ?? "").replace(ESC_RE, (ch) => ESC_MAP[ch]);
}

function safeUrl(url) {
  const raw = String(url ?? "");
  if (CTRL_RE.test(raw)) return null;
  const trimmed = raw.trim();
  const m = trimmed.replace(WS_RE, "").match(SCHEME_RE);
  return m ? (SAFE_SCHEMES.has(m[1].toLowerCase()) ? trimmed : null) : trimmed;
}

function applyEmphasis(text) {
  return text
    .replace(STRONG_RE, (_m, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(EM_RE, (_m, a, b) => `<em>${a ?? b}</em>`);
}

function renderInline(escaped) {
  const tokens = [];
  const restore = (_m, i) => (i === undefined ? "\u0000" : tokens[Number(i)]);
  const push = (html) => `\u0000${tokens.push(html) - 1}\u0002`;

  let text = escaped
    .replace(NUL_RE, "\u0000\u0001")
    .replace(CODE_RE, (_m, code) => push(`<code>${code.replace(ESC_NUL_RE, "\u0000")}</code>`))
    .replace(LINK_RE, (_w, label, url) => {
      const href = safeUrl(url.replace(ESC_NUL_RE, "\u0000"));
      if (!href) return label;
      const body = applyEmphasis(label).replace(RESTORE_RE, restore);
      return push(`<a href="${href}" target="_blank" rel="noopener noreferrer">${body}</a>`);
    });

  return applyEmphasis(text).replace(RESTORE_RE, restore);
}

export function renderMarkdown(source) {
  const lines = String(source ?? "").replace(CRLF_RE, "\n").split("\n");
  const html = [];
  let list = null;

  const flush = () => {
    if (!list) return;
    const tag = list.t === "ol" ? "ol" : "ul";
    html.push(`<${tag}${list.t === "task" ? ' class="task-list"' : ""}>${list.i.join("")}</${tag}>`);
    list = null;
  };

  const addItem = (type, itemHtml) => {
    if (!list || list.t !== type) {
      flush();
      list = { t: type, i: [] };
    }
    list.i.push(itemHtml);
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    let m = TASK_RE.exec(raw);
    if (m) {
      const st = m[1] === "x" || m[1] === "X" ? "done" : m[1] === "/" ? "doing" : "todo";
      addItem(
        "task",
        `<li data-line="${idx}" data-status="${st}"><label><input type="checkbox" disabled ${st === "done" ? "checked" : ""}/> ${renderInline(escapeHtml(m[2]))}</label></li>`,
      );
      continue;
    }

    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }

    if ((m = HEADING_RE.exec(line))) {
      flush();
      const lvl = m[1].length;
      html.push(`<h${lvl}>${renderInline(escapeHtml(m[2]))}</h${lvl}>`);
    } else if ((m = BULLET_RE.exec(line))) {
      addItem("ul", `<li>${renderInline(escapeHtml(m[1]))}</li>`);
    } else if ((m = ORDERED_RE.exec(line))) {
      addItem("ol", `<li>${renderInline(escapeHtml(m[1]))}</li>`);
    } else {
      flush();
      html.push(`<p>${renderInline(escapeHtml(line))}</p>`);
    }
  }
  flush();
  return html.join("\n");
}
