#!/usr/bin/env node
// Builds the six MCP Apps widgets (ADR-0037) from src/widgets/*.
//
// Each ui:// resource is one self-contained text/html string (no network
// access inside the sandboxed iframe). This script:
//   1. Minifies the shared theme.css and each widget's <style> via esbuild
//      so every widget shares one compact base stylesheet.
//   2. Bundles & minifies bridge.js once as a shared IIFE, and markdown.js
//      once as a shared IIFE for the two widgets that render markdown.
//   3. Bundles, tree-shakes, and minifies each widget's <script> with ONLY
//      the shared helper functions it actually imports into a clean IIFE.
//   4. Collapses excess HTML whitespace outside <pre>/<code>/<style>/<script>.
//   5. Writes src/widgets.generated.ts sharing THEME_CSS, BRIDGE_JS,
//      MARKDOWN_JS, and REL_JS as module constants so WIDGET_HTML[name] === buildWidgets()[name]
//      byte-for-byte while keeping both generated TS and widget HTML compact.
//
// buildWidgets() is strictly synchronous because tests/widgets-sync.test.ts
// invokes it at top-level describe().
//
// Run after editing anything in src/widgets/:
//   npm run widgets:build

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const widgetsDir = path.join(root, "src/widgets");
const fixturesDir = path.join(root, "tests/fixtures/widgets");
const outFile = path.join(root, "src/widgets.generated.ts");
const previewDir = path.join(root, "widgets-preview");

export const WIDGET_DEFS = [
  { name: "briefCard", file: "brief-card.html", title: "Briefs", fixture: "brief-card.json" },
  { name: "courseView", file: "course-view.html", title: "Course", fixture: "course-view.json" },
  { name: "changesFeed", file: "changes-feed.html", title: "Changes", fixture: "changes-feed.json" },
  { name: "planChecklist", file: "plan-checklist.html", title: "Plan", fixture: "plan-checklist.json" },
  { name: "deadlineTimeline", file: "deadline-timeline.html", title: "Deadlines", fixture: "deadline-timeline.json" },
  { name: "connectionStatus", file: "connection-status.html", title: "Connections", fixture: "connection-status.json" },
];

const THEME_MARKER = "/* UNICORN:THEME */";
const SHARED_MARKER = "/* UNICORN:SHARED */";
const MARKDOWN_MARKER = "/* UNICORN:MARKDOWN */";
const REL_MARKER = "/* UNICORN:REL */";
const STYLE_BLOCK_RE = /<style>([\s\S]*?)<\/style>/gi;
const SCRIPT_BLOCK_RE = /<script>([\s\S]*?)<\/script>/gi;
const PRESERVE_TAG_RE = /<(pre|code|style|script)\b[^>]*>[\s\S]*?<\/\1>/gi;

const STATIC_CSS_TOKENS = {
  "--u-space-1": "4px",
  "--u-space-2": "8px",
  "--u-space-3": "12px",
  "--u-space-4": "16px",
  "--u-space-5": "24px",
  "--u-space-6": "32px",
  "--u-radius-sm": "5px",
};

// Shortens internal --u-* / --_* CSS custom properties consistently across
// theme.css and per-widget <style> blocks without touching host variables
// (--color-*, --font-sans, --border-radius-md) or --u-safe-* set by bridge.js.
const INTERNAL_CSS_VARS = {
  "--u-accent-contrast": "--k",
  "--u-text-muted": "--m",
  "--u-font-title": "--t",
  "--u-surface": "--s",
  "--u-border": "--b",
  "--u-accent": "--a",
  "--u-danger": "--d",
  "--u-radius": "--r",
  "--u-text": "--x",
  "--u-warn": "--w",
  "--u-bg": "--g",
  "--u-ok": "--o",
  "--u-pad": "--p",
  "--_bg": "--1",
  "--_sf": "--2",
  "--_bd": "--3",
  "--_tx": "--4",
  "--_tm": "--5",
  "--_ac": "--6",
};

function minifyCss(css) {
  if (!css.trim()) return "";
  let out = css;
  for (const [token, value] of Object.entries(STATIC_CSS_TOKENS)) {
    out = out
      .replace(new RegExp(`var\\(${token}\\)`, "g"), () => value)
      .replace(new RegExp(`${token}\\s*:[^;]+;`, "g"), "");
  }
  for (const [longVar, shortVar] of Object.entries(INTERNAL_CSS_VARS)) {
    out = out.replace(new RegExp(`${longVar}(?![a-zA-Z0-9_-])`, "g"), () => shortVar);
  }
  return esbuild
    .transformSync(out, { loader: "css", minify: true, target: "es2022" })
    .code.trim()
    .replace(/(--[a-zA-Z0-9_-]+):\s+/g, "$1:")
    .replace(/var\(([^)]+)\)/g, (_m, inner) => `var(${inner.replace(/\s*,\s*/g, ",")})`)
    .replace(/<\/style/gi, "<\\/style");
}

// Safely collapses indentation/newlines between HTML tags inside widget JS
// template literals (only runs on widget templates, never imported helpers).
function collapseHtmlTemplateWhitespace(js) {
  return js
    .replace(/>[ \t]*\r?\n[ \t]*</g, "><")
    .replace(/>[ \t]*\r?\n[ \t]*(\$\{)/g, ">$1")
    .replace(/(`)[ \t]*\r?\n[ \t]*(<|\$\{)/g, "$1$2")
    .replace(/(>)[ \t]*\r?\n[ \t]*(`)/g, "$1$2")
    .replace(/(\})[ \t]*\r?\n[ \t]*(<\/?[a-zA-Z]|\$\{)/g, "$1$2");
}

function bundleBridgeScript() {
  const result = esbuild.buildSync({
    entryPoints: [path.join(widgetsDir, "bridge.js")],
    bundle: true,
    format: "iife",
    target: "es2022",
    charset: "ascii",
    minify: true,
    write: false,
  });
  let code = result.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");
  if (code && !code.endsWith(";")) code += ";";
  return code;
}

function bundleMarkdownScript() {
  const result = esbuild.buildSync({
    stdin: {
      contents: `import { renderMarkdown, escapeHtml } from "./markdown.js"; window.Unicorn.md = { renderMarkdown, escapeHtml };`,
      resolveDir: widgetsDir,
      sourcefile: "markdown-runtime.js",
      loader: "js",
    },
    bundle: true,
    format: "iife",
    target: "es2022",
    charset: "ascii",
    minify: true,
    write: false,
  });
  let code = result.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");
  if (code && !code.endsWith(";")) code += ";";
  return code;
}

function bundleRelTimeScript() {
  const result = esbuild.buildSync({
    stdin: {
      contents: `import { formatRelativeTime } from "./format.js"; window.Unicorn.rel = formatRelativeTime;`,
      resolveDir: widgetsDir,
      sourcefile: "rel-runtime.js",
      loader: "js",
    },
    bundle: true,
    format: "iife",
    target: "es2022",
    charset: "ascii",
    minify: true,
    write: false,
  });
  let code = result.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");
  if (code && !code.endsWith(";")) code += ";";
  return code;
}

function bundleWidgetScript(source, sourcefile, shareMarkdown, shareRelTime) {
  if (!source.trim()) return "";
  let contents = collapseHtmlTemplateWhitespace(source);
  if (shareMarkdown) {
    contents = contents.replace(
      /import\s*\{([^}]+)\}\s*from\s*["']\.\/markdown\.js["'];?/g,
      (_m, specifiers) => `const {${specifiers.replace(/\bas\b/g, ":")}} = window.Unicorn.md;`,
    );
  }
  if (shareRelTime) {
    contents = contents.replace(
      /import\s*\{([^}]+)\}\s*from\s*["']\.\/format\.js["'];?/g,
      (_m, specifiers) => {
        const specs = specifiers
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const rest = specs.filter((s) => !/^formatRelativeTime(\s+as\s+\w+)?$/.test(s));
        const relSpec = specs.find((s) => /^formatRelativeTime(\s+as\s+\w+)?$/.test(s));
        const relAlias = relSpec?.match(/\bas\s+(\w+)/)?.[1] || "formatRelativeTime";
        const importRest = rest.length ? `import { ${rest.join(", ")} } from "./format.js";\n` : "";
        return `${importRest}const ${relAlias} = window.Unicorn.rel;`;
      },
    );
  }
  const result = esbuild.buildSync({
    stdin: {
      contents,
      resolveDir: widgetsDir,
      sourcefile,
      loader: "js",
    },
    bundle: true,
    format: "iife",
    target: "es2022",
    charset: "ascii",
    minify: true,
    treeShaking: true,
    write: false,
  });
  return result.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");
}

// Collapses excess HTML whitespace outside <pre>, <code>, <style>, and <script>.
export function minifyHtml(html) {
  const saved = [];
  let text = html.replace(PRESERVE_TAG_RE, (match) => {
    const id = saved.length;
    saved.push(match);
    return `\u0000P${id}\u0000`;
  });

  text = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/>\s*\n\s*</g, "><")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/>\s*(\u0000P\d+\u0000)/g, ">$1")
    .replace(/(\u0000P\d+\u0000)\s*</g, "$1<")
    .trim();

  return text.replace(/\u0000P(\d+)\u0000/g, (_m, idx) => saved[Number(idx)]);
}

export function readSharedStyles() {
  return minifyCss(readFileSync(path.join(widgetsDir, "theme.css"), "utf8"));
}

export function readSharedScript() {
  return bundleBridgeScript();
}

function compileWidgetTemplate(templateHtml, filename) {
  if (!templateHtml.includes(THEME_MARKER)) {
    throw new Error(`${filename}: widget template is missing the ${THEME_MARKER} marker`);
  }
  if (!templateHtml.includes(SHARED_MARKER)) {
    throw new Error(`${filename}: widget template is missing the ${SHARED_MARKER} marker`);
  }

  const extraStyles = [];
  let html = templateHtml.replace(STYLE_BLOCK_RE, (_match, css) => {
    if (css.includes(THEME_MARKER)) return `<style>${THEME_MARKER}</style>`;
    extraStyles.push(css);
    return "";
  });

  const extraScripts = [];
  html = html.replace(SCRIPT_BLOCK_RE, (_match, js) => {
    if (js.includes(SHARED_MARKER)) return `<script>${SHARED_MARKER}</script>`;
    extraScripts.push(js);
    return "";
  });

  const rawScript = extraScripts.join("\n");
  const usesMarkdown = /\brenderMarkdown\b/.test(rawScript);
  const usesRelTime = /\bformatRelativeTime\b/.test(rawScript);
  const widgetCss = minifyCss(extraStyles.join("\n"));
  const widgetJs = bundleWidgetScript(rawScript, filename, usesMarkdown, usesRelTime);

  const sharedSlots = `${SHARED_MARKER}${usesMarkdown ? MARKDOWN_MARKER : ""}${usesRelTime ? REL_MARKER : ""}`;
  html = html
    .replace(`<style>${THEME_MARKER}</style>`, () => `<style>${THEME_MARKER}${widgetCss}</style>`)
    .replace(`<script>${SHARED_MARKER}</script>`, () => `<script>${sharedSlots}${widgetJs}</script>`);

  html = minifyHtml(html);

  const themeIdx = html.indexOf(THEME_MARKER);
  const sharedIdx = html.indexOf(SHARED_MARKER);
  if (themeIdx === -1 || sharedIdx === -1 || sharedIdx < themeIdx) {
    throw new Error(`${filename}: markers could not be located after compilation`);
  }

  const part0 = html.slice(0, themeIdx);
  const part1 = html.slice(themeIdx + THEME_MARKER.length, sharedIdx);
  const part2 = html.slice(sharedIdx + sharedSlots.length);
  return { part0, part1, part2, usesMarkdown, usesRelTime };
}

export function inlineWidget(templateHtml, styles, script) {
  if (!templateHtml.includes(THEME_MARKER)) {
    throw new Error(`widget template is missing the ${THEME_MARKER} marker`);
  }
  if (!templateHtml.includes(SHARED_MARKER)) {
    throw new Error(`widget template is missing the ${SHARED_MARKER} marker`);
  }
  return templateHtml.replace(THEME_MARKER, () => styles).replace(SHARED_MARKER, () => script);
}

function escapeTemplate(text) {
  return text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

export function buildGeneratedFile(widgets) {
  const themeCss = widgets[0]?.themeCss ?? readSharedStyles();
  const bridgeJs = widgets[0]?.bridgeJs ?? readSharedScript();
  const markdownJs = widgets[0]?.markdownJs ?? bundleMarkdownScript();
  const relJs = widgets[0]?.relJs ?? bundleRelTimeScript();

  const entries = widgets
    .map((widget) => {
      if (widget.part0 !== undefined && widget.part1 !== undefined && widget.part2 !== undefined) {
        const mdSlot = widget.usesMarkdown ? "${MARKDOWN_JS}" : "";
        const relSlot = widget.usesRelTime ? "${REL_JS}" : "";
        return `  ${widget.name}: \`${escapeTemplate(widget.part0)}\${THEME_CSS}${escapeTemplate(widget.part1)}\${BRIDGE_JS}${mdSlot}${relSlot}${escapeTemplate(widget.part2)}\`,`;
      }
      return `  ${widget.name}: \`${escapeTemplate(widget.html)}\`,`;
    })
    .join("\n");

  return `// AUTO-GENERATED by scripts/build-widgets.mjs from src/widgets/*.
// Do not edit by hand — edit the sources, then run \`npm run widgets:build\`.
// tests/widgets-sync.test.ts fails \`npm run check\` if this drifts.

export type WidgetName =
  | "briefCard"
  | "courseView"
  | "changesFeed"
  | "planChecklist"
  | "deadlineTimeline"
  | "connectionStatus";

const THEME_CSS = \`${escapeTemplate(themeCss)}\`;
const BRIDGE_JS = \`${escapeTemplate(bridgeJs)}\`;
const MARKDOWN_JS = \`${escapeTemplate(markdownJs)}\`;
const REL_JS = \`${escapeTemplate(relJs)}\`;

export const WIDGET_HTML: Record<WidgetName, string> = {
${entries}
};
`;
}

// Injects the preview fixture as window.__UNICORN_PREVIEW__ right after <head>.
// Escapes "<" as "\u003c" so fixture payloads can never break out of <script>.
export function buildPreviewHtml(inlinedHtml, structuredContent, theme) {
  const fixture = JSON.stringify({
    structuredContent,
    hostContext: { theme },
    hostCapabilities: { message: { text: {} }, updateModelContext: { text: {} } },
  }).replace(/</g, "\\u003c");
  const script = `<script>window.__UNICORN_PREVIEW__=${fixture};</script>`;
  return inlinedHtml.replace("<head>", () => `<head>${script}`);
}

function buildPreviewIndex(widgets) {
  const rows = widgets
    .map(
      (widget) => `
      <section class="preview-row">
        <h2>${widget.title}</h2>
        <div class="preview-pair">
          <iframe title="${widget.title} (light)" src="${widget.name}-light.html"></iframe>
          <iframe title="${widget.title} (dark)" src="${widget.name}-dark.html"></iframe>
        </div>
      </section>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>unicorn widgets preview</title>
    <style>
      body { font-family: -apple-system, sans-serif; background: #dedede; margin: 0; padding: 24px; }
      h2 { font-size: 14px; margin: 0 0 8px; }
      .preview-row { margin-bottom: 32px; }
      .preview-pair { display: flex; gap: 16px; flex-wrap: wrap; }
      iframe { width: 380px; height: 560px; border: 1px solid #999; background: white; }
    </style>
  </head>
  <body>
    <p>Generated by scripts/build-widgets.mjs — do not edit by hand. Each widget also opens standalone at
      &lt;name&gt;-light.html / &lt;name&gt;-dark.html for resizing to 360px / 720px widths.</p>
${rows}
  </body>
</html>
`;
}

// Pure & synchronous: reads every source and compiles each widget without writing.
// tests/widgets-sync.test.ts calls this to verify src/widgets.generated.ts.
export function buildWidgets() {
  const themeCss = readSharedStyles();
  const bridgeJs = readSharedScript();
  const markdownJs = bundleMarkdownScript();
  const relJs = bundleRelTimeScript();

  return WIDGET_DEFS.map((def) => {
    const template = readFileSync(path.join(widgetsDir, def.file), "utf8");
    const { part0, part1, part2, usesMarkdown, usesRelTime } = compileWidgetTemplate(template, def.file);
    const html = `${part0}${themeCss}${part1}${bridgeJs}${usesMarkdown ? markdownJs : ""}${usesRelTime ? relJs : ""}${part2}`;
    const structuredContent = JSON.parse(readFileSync(path.join(fixturesDir, def.fixture), "utf8"));
    return { ...def, html, structuredContent, part0, part1, part2, usesMarkdown, usesRelTime, themeCss, bridgeJs, markdownJs, relJs };
  });
}

const edgeFixturesDir = path.join(fixturesDir, "edge");

function readEdgeFixtures(filePrefix) {
  if (!existsSync(edgeFixturesDir)) return [];
  return readdirSync(edgeFixturesDir)
    .filter((file) => file.startsWith(`${filePrefix}.`) && file.endsWith(".json"))
    .map((file) => ({ suffix: file.slice(filePrefix.length + 1, -".json".length), file }));
}

function main() {
  const widgets = buildWidgets();

  writeFileSync(outFile, buildGeneratedFile(widgets));

  mkdirSync(previewDir, { recursive: true });
  for (const widget of widgets) {
    for (const theme of ["light", "dark"]) {
      writeFileSync(
        path.join(previewDir, `${widget.name}-${theme}.html`),
        buildPreviewHtml(widget.html, widget.structuredContent, theme),
      );
    }

    const filePrefix = widget.file.replace(/\.html$/, "");
    for (const edge of readEdgeFixtures(filePrefix)) {
      const structuredContent = JSON.parse(readFileSync(path.join(edgeFixturesDir, edge.file), "utf8"));
      for (const theme of ["light", "dark"]) {
        writeFileSync(
          path.join(previewDir, `${widget.name}-${edge.suffix}-${theme}.html`),
          buildPreviewHtml(widget.html, structuredContent, theme),
        );
      }
    }
  }
  writeFileSync(path.join(previewDir, "index.html"), buildPreviewIndex(widgets));

  console.log(`Wrote ${path.relative(root, outFile)} and widgets-preview/ from ${widgets.length} widget(s).`);
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  main();
}
