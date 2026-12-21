import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SCHEMA_VERSION, VERSION, versionInfo } from "../src/version";

const root = path.resolve(__dirname, "..");

describe("versions", () => {
  it("reports the package version as the product version", () => {
    expect(VERSION).toBe(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version);
  });

  it("keeps SCHEMA_VERSION at the newest migration", () => {
    const newest = Math.max(...readdirSync(path.join(root, "migrations")).map((name) => Number.parseInt(name, 10)).filter(Number.isFinite));
    expect(SCHEMA_VERSION, "a migration was added: bump SCHEMA_VERSION in src/version.ts").toBe(newest);
  });

  it("reports one shape on /health", () => {
    expect(versionInfo()).toEqual({ version: VERSION, schema: SCHEMA_VERSION });
    expect(versionInfo({ id: "abc" })).toEqual({ version: VERSION, schema: SCHEMA_VERSION, build: "abc" });
  });
});
