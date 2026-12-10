import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { compareVersions, MEMORY_VERSION, SCHEMA_VERSION, VERSION, versionInfo } from "../src/version";

const root = path.resolve(__dirname, "..");

describe("versions", () => {
  it("reports the package version as the product version", () => {
    expect(VERSION).toBe(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version);
  });

  it("keeps SCHEMA_VERSION at the newest migration", () => {
    const newest = Math.max(...readdirSync(path.join(root, "migrations")).map((name) => Number.parseInt(name, 10)).filter(Number.isFinite));
    expect(SCHEMA_VERSION, "a migration was added: bump SCHEMA_VERSION in src/version.ts").toBe(newest);
  });

  it("keeps the memory version as major.minor", () => {
    expect(MEMORY_VERSION).toMatch(/^\d+\.\d+$/);
  });

  it("reports one shape on /health", () => {
    expect(versionInfo()).toEqual({ version: VERSION, memory: MEMORY_VERSION, schema: SCHEMA_VERSION });
    expect(versionInfo({ id: "abc" })).toEqual({ version: VERSION, memory: MEMORY_VERSION, schema: SCHEMA_VERSION, build: "abc" });
  });

  it("orders versions", () => {
    expect(compareVersions("0.1.0", "0.2.0")).toBe(-1);
    expect(compareVersions("0.10.0", "0.9.3")).toBe(1);
    expect(compareVersions("1.0.0", "v1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.1")).toBe(1);
  });

  it("has release notes for the current version", () => {
    expect(readFileSync(path.join(root, ".github/release-notes", `${VERSION}.md`), "utf8")).toMatch(/\S/);
  });
});
