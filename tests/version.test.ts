import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { compareVersions, SCHEMA_VERSION, versionInfo, WORKER_VERSION } from "../src/version";

const root = path.resolve(__dirname, "..");

describe("release scopes", () => {
  it("keeps SCHEMA_VERSION at the newest migration", () => {
    const newest = Math.max(...readdirSync(path.join(root, "migrations")).map((name) => Number.parseInt(name, 10)).filter(Number.isFinite));
    expect(SCHEMA_VERSION, "a migration was added: bump SCHEMA_VERSION in src/version.ts").toBe(newest);
  });

  it("reports the Worker version on /health", () => {
    expect(versionInfo()).toEqual({ worker: WORKER_VERSION, schema: SCHEMA_VERSION });
    expect(versionInfo({ id: "abc" })).toEqual({ worker: WORKER_VERSION, schema: SCHEMA_VERSION, build: "abc" });
  });

  it("orders versions", () => {
    expect(compareVersions("0.1.0", "0.2.0")).toBe(-1);
    expect(compareVersions("0.10.0", "0.9.3")).toBe(1);
    expect(compareVersions("1.0.0", "v1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.1")).toBe(1);
  });

  it("reads each scope's version from its own file", () => {
    const get = (scope: string) => execFileSync("node", [path.join(root, "scripts/release.mjs"), "get", scope], { encoding: "utf8" }).trim();
    expect(get("cli")).toBe(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version);
    expect(get("worker")).toBe(WORKER_VERSION);
  });

  it("has release notes for every scope's current version", () => {
    const notes = (scope: string, version: string) => readFileSync(path.join(root, ".github/release-notes", scope, `${version}.md`), "utf8");
    expect(notes("cli", JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version)).toMatch(/\S/);
    expect(notes("worker", WORKER_VERSION)).toMatch(/\S/);
  });
});
