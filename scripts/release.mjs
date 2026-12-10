#!/usr/bin/env node
// unicorn's release scopes and their versions (docs/RELEASING.md). Each scope is versioned and
// tagged on its own:
//
//   node scripts/release.mjs                    # list every scope's version and tag
//   node scripts/release.mjs get <scope>        # print one version (the Tag release workflow uses it)
//   node scripts/release.mjs file <scope>       # print the file that holds it
//   node scripts/release.mjs bump <scope> <patch|minor|major|x.y.z[-pre.n]>
//
// `bump` rewrites the version and starts .github/release-notes/<scope>/<version>.md.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const jsonVersion = (file) => ({
  file,
  read: (text) => JSON.parse(text).version,
  write: (text, version) => text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`),
});

const SCOPES = {
  cli: { what: "npm @tuuhub/unicorn", ...jsonVersion("package.json") },
  worker: {
    what: "Cloudflare Worker and Node server",
    file: "src/version.ts",
    read: (text) => /WORKER_VERSION = "([^"]+)"/.exec(text)?.[1],
    write: (text, version) => text.replace(/(WORKER_VERSION = ")[^"]+(")/, `$1${version}$2`),
  },
  panel: { what: "Next.js panel", ...jsonVersion("web/package.json") },
};

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

function scope(name) {
  const found = SCOPES[name];
  if (!found) fail(`Unknown scope "${name}". Scopes: ${Object.keys(SCOPES).join(", ")}.`);
  return found;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function current(name) {
  const { file, read } = scope(name);
  const full = path.join(root, file);
  if (!existsSync(full)) return undefined;
  return read(readFileSync(full, "utf8"));
}

function next(version, bump) {
  if (SEMVER.test(bump)) return bump;
  const [major, minor, patch] = version.split("-")[0].split(".").map(Number);
  const pre = version.includes("-");
  switch (bump) {
    // 0.x keeps the pre-1.0 convention: a breaking change bumps minor, not major.
    case "major": return major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`;
    case "minor": return `${major}.${minor + 1}.0`;
    // Releasing x.y.z-rc.n as a patch means shipping x.y.z itself.
    case "patch": return pre ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
    default: fail(`"${bump}" is not patch, minor, major or a version like 1.2.3.`);
  }
}

const [command = "list", name, bump] = process.argv.slice(2);

if (command === "list") {
  for (const [key, { what }] of Object.entries(SCOPES)) {
    const version = current(key);
    console.log(`${key.padEnd(7)} ${(version ?? "-").padEnd(10)} ${(version ? `${key}-v${version}` : "(not here)").padEnd(16)} ${what}`);
  }
} else if (command === "get") {
  const version = current(name);
  if (!version) fail(`No version for ${name}: ${scope(name).file} is missing.`);
  console.log(version);
} else if (command === "file") {
  console.log(scope(name).file);
} else if (command === "bump") {
  const { file, write } = scope(name);
  const was = current(name);
  if (!was) fail(`${file} is missing.`);
  if (!bump) fail(`Usage: npm run release -- ${name} <patch|minor|major|x.y.z>`);
  const version = next(was, bump);
  const full = path.join(root, file);
  writeFileSync(full, write(readFileSync(full, "utf8"), version));
  if (current(name) !== version) fail(`Could not write ${version} into ${file}.`);
  const notes = path.join(root, ".github/release-notes", name, `${version}.md`);
  if (!existsSync(notes)) {
    mkdirSync(path.dirname(notes), { recursive: true });
    writeFileSync(notes, `${SCOPES[name].what} ${version}: one sentence on what this release is.\n\n## Highlights\n\n- \n`);
  }
  console.log(`${name} ${was} → ${version}`);
  console.log(`Write ${path.relative(root, notes)}, merge, then run the Tag release workflow with scope=${name}.`);
} else {
  fail(`Unknown command "${command}". Commands: list, get, file, bump.`);
}
