import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain JS script without type declarations.
import { databaseId, deployedUrl, timeZoneFrom, withDatabaseId } from "../scripts/setup.mjs";

describe("npm run setup", () => {
  it("finds its own database and no other", () => {
    const list = JSON.stringify([
      { uuid: "11111111-1111-1111-1111-111111111111", name: "unicorn-next" },
      { uuid: "22222222-2222-2222-2222-222222222222", name: "unicorn" },
    ]);
    expect(databaseId(list)).toBe("22222222-2222-2222-2222-222222222222");
    expect(databaseId("[]")).toBeNull();
    expect(databaseId("")).toBeNull();
  });

  it("puts the database id in wrangler.jsonc and leaves the rest of the file alone", () => {
    const config = '{\n  // a comment\n  "d1_databases": [{ "database_name": "unicorn", "database_id": "old" }]\n}\n';
    expect(withDatabaseId(config, "new")).toBe(config.replace("old", "new"));
    expect(() => withDatabaseId("{}", "new")).toThrow(/database_id/);
  });

  it("reads the Worker's address out of wrangler's report", () => {
    const report = [{ type: "wrangler-session" }, { type: "deploy", targets: ["schedule: 0 * * * *", "https://unicorn.sam-student.workers.dev"] }];
    expect(deployedUrl(report.map((entry) => JSON.stringify(entry)).join("\n"))).toBe("https://unicorn.sam-student.workers.dev");
    expect(deployedUrl('{"type":"wrangler-session"}\n')).toBeNull();
  });

  it("takes the time zone given, then this computer's, and refuses a made-up one", () => {
    expect(timeZoneFrom(["--timezone", "Asia/Tokyo"])).toBe("Asia/Tokyo");
    expect(timeZoneFrom(["--timezone=Asia/Tokyo"], { SETUP_TIMEZONE: "UTC" })).toBe("Asia/Tokyo");
    expect(timeZoneFrom([], { SETUP_TIMEZONE: "UTC" })).toBe("UTC");
    expect(timeZoneFrom([]).length).toBeGreaterThan(0);
    expect(() => timeZoneFrom(["--timezone", "x'); DROP TABLE items; --"])).toThrow(/not a time zone/);
  });
});
