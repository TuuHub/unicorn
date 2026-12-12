// The panel has one type scale (web/src/styles/tokens.stylex.ts: text, leading, tracking).
// A literal font size anywhere in the panel is how the scale drifted to seventeen sizes before,
// so this keeps every size a token.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "web", "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !name.endsWith("tokens.stylex.ts") ? [path] : [];
  });
}

describe("panel type scale", () => {
  it("sets every font size from the scale tokens", () => {
    const offenders: string[] = [];
    for (const file of sources(ROOT)) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/fontSize:\s*["'\d]/.test(line) || /font-size:\s*\d/.test(line)) offenders.push(`${relative(ROOT, file)}:${i + 1}`);
        });
    }
    // globals.css sets the 14px body and the 16px floor for fields on touch screens (iOS zoom).
    expect(offenders.filter((o) => !o.startsWith("app/globals.css"))).toEqual([]);
  });
});
