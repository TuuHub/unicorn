import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs build script, no type declarations.
import { buildPreviewHtml, buildWidgets, inlineWidget, minifyHtml } from "../scripts/build-widgets.mjs";
import { WIDGET_HTML } from "../src/widgets.generated";
import { WIDGET_URIS } from "../src/mcp/door-contracts";

// src/widgets.generated.ts is generated (npm run widgets:build) from
// src/widgets/* — see scripts/build-widgets.mjs for why. This test rebuilds
// every widget independently and compares it against what the committed
// generated file actually exports, so an edit to src/widgets/* without a
// rerun of `npm run widgets:build` fails `npm run check` — the same pattern
// tests/playbooks-sync.test.ts uses for playbooks.ts.

const EXTERNAL_URL_RE = /\b(?:src|href|url\()\s*=?\s*["'(]?\s*(https?:)\/\//i;

describe("widgets.generated.ts sync with src/widgets/*", () => {
  const widgets = buildWidgets() as Array<{ name: string; html: string }>;

  it("has exactly the six ADR-0037 widgets, matching WIDGET_URIS", () => {
    expect(widgets.map((widget) => widget.name).sort()).toEqual(Object.keys(WIDGET_URIS).sort());
  });

  it.each(widgets.map((widget) => [widget.name, widget] as const))(
    "%s inlines to exactly what src/widgets.generated.ts exports",
    (_name, widget) => {
      expect(WIDGET_HTML[widget.name as keyof typeof WIDGET_HTML]).toBe(widget.html);
    },
  );
});

describe("every widget is fully self-contained", () => {
  const widgets = buildWidgets() as Array<{ name: string; html: string }>;

  it.each(widgets.map((widget) => [widget.name, widget] as const))(
    "%s's HTML has no external URL in a src/href/url()",
    (_name, widget) => {
      expect(widget.html).not.toMatch(EXTERNAL_URL_RE);
    },
  );

  it.each(widgets.map((widget) => [widget.name, widget] as const))(
    "%s's HTML does not use content-visibility:auto on auto-height cards",
    (_name, widget) => {
      expect(widget.html).not.toContain("content-visibility");
    },
  );
});

describe("build-widgets.mjs safety invariants", () => {
  it("escapes < as \\u003c in buildPreviewHtml so fixture payloads cannot break out of <script>", () => {
    const out = buildPreviewHtml("<head></head>", { title: "</script><img src=x onerror=alert(1)>" }, "light");
    expect(out).not.toContain("</script><img");
    expect(out).toContain("\\u003c/script>");
  });

  it("uses function replacers in inlineWidget so $& and $$ in assets are preserved literally", () => {
    const out = inlineWidget("<style>/* UNICORN:THEME */</style><script>/* UNICORN:SHARED */</script>", "a{$&}", "b='$$';");
    expect(out).toBe("<style>a{$&}</style><script>b='$$';</script>");
  });

  it("collapses HTML whitespace outside <pre>/<code> without altering preformatted content", () => {
    const out = minifyHtml("<div>\n  <p>a    b</p>\n  <pre>  a   b\n  c</pre>\n  <p><code>x  y</code></p>\n</div>");
    expect(out).toBe("<div><p>a b</p><pre>  a   b\n  c</pre><p><code>x  y</code></p></div>");
  });
});
