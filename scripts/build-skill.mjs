#!/usr/bin/env node
// Writes src/pass/skill.generated.ts from plugin/skills/campus/SKILL.md, because a Worker can't read
// a Markdown file. The Claude Code plugin ships the file itself; the MCP server serves it as a skill,
// and its text at "/" and as the prompt "campus", for clients that load neither. Run after an edit:
//
//   npm run skill:build
//
// tests/skill.test.ts fails when this was forgotten.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = path.join(root, "plugin/skills/campus/SKILL.md");
export const OUT = path.join(root, "src/pass/skill.generated.ts");

const literal = (text) => `\`${text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;

export function skillModule() {
  const file = readFileSync(SKILL, "utf8");
  const name = /^name:\s*(\S+)\s*$/m.exec(file)?.[1];
  if (!name) throw new Error(`${SKILL} has no name.`);
  return `// Written by scripts/build-skill.mjs from plugin/skills/campus/SKILL.md. Edit that file, then run
// \`npm run skill:build\`.

export const CAMPUS_SKILL_NAME = ${JSON.stringify(name)};

/** The whole file, frontmatter included. */
export const CAMPUS_SKILL_FILE = ${literal(file)};

/** The text without the frontmatter. */
export const CAMPUS_SKILL = ${literal(file.replace(/^---\n[\s\S]*?\n---\n/, "").trim())};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(OUT, skillModule());
