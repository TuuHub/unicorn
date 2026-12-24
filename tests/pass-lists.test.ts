// Lists kept in D1 for an hour (src/pass/lists.ts): read from there, never older than the last sync
// or action, and still there when a site is down.

import { describe, expect, it, vi } from "vitest";
import { EdApiError, type EdClient } from "edstem-cli/core";
import type { OnTrackService } from "ontrack/core";
import { Scheduler } from "../src/index";
import { act } from "../src/pass/act";
import { readData } from "../src/pass/catalog-tools";
import { KeptLists } from "../src/pass/lists";
import { passTreeDeps, type PassDeps } from "../src/pass/server";
import { fetchPath } from "../src/pass/tree";
import { Upstream } from "../src/pass/upstream";
import type { Env } from "../src/runtime/cycle";
import { D1SourceCredentialStore } from "../src/sources";
import { createTestDb } from "./support/sqlite-d1";

const START = Date.parse("2027-03-02T01:00:00Z");

async function setup() {
  const db = await createTestDb();
  const site = { now: START, tasks: 0, threads: 0, task: 0, status: "not_started", ontrackDown: false, edSignedOut: false };
  const task = () => ({ abbreviation: "1.1P", name: "Setup", status: site.status, status_label: site.status.replaceAll("_", " "), target_grade_label: "Pass", due_date: "2027-03-10", deadline: "2027-03-10" });
  const ontrack = async () =>
    ({
      projects: async () => [{ id: 1, unit: { code: "FIT2004", active: true } }],
      resolveProject: async () => 1,
      resolveTask: async () => ({ projectId: 1, task: task() }),
      tasks: async () => {
        site.tasks += 1;
        if (site.ontrackDown) throw new Error("OnTrack took too long.");
        return [task()];
      },
      taskState: async () => ((site.status = "working_on_it"), { task: "1.1P", state: site.status }),
    }) as unknown as OnTrackService;
  const ed = async () =>
    ({
      fetchUser: async () => ({ user: {}, courses: [{ id: 70, code: "FIT2004 S1", name: "Algorithms", status: "active" }] }),
      fetchThreads: async () => {
        site.threads += 1;
        if (site.edSignedOut) throw new EdApiError("auth_expired", 401, "Unauthorized");
        return [];
      },
    }) as unknown as EdClient;
  const now = () => new Date(site.now);
  const deps: PassDeps = {
    db,
    env: {},
    credentials: new D1SourceCredentialStore(db, "admin-secret-admin-secret-0000"),
    origin: "https://unicorn.example",
    timeZone: "Australia/Melbourne",
    disabledSources: [],
    configuredSources: ["ontrack", "ed"],
    caller: { actor: "Claude", via: "oauth" },
    contexts: { ontrack, ed },
    now,
  };
  // A request of its own each time, as the server has it.
  const tree = () => {
    const own = { ...deps, lists: new KeptLists(db, now) };
    return passTreeDeps(own, new Upstream(own), async () => ({ content: [], isError: true }));
  };
  const textOf = (result: { content: Array<Record<string, unknown>> }) => result.content.map((entry) => String(entry.text)).join("\n");
  return {
    db,
    deps,
    site,
    tree,
    lists: new KeptLists(db, now),
    pass: (minutes: number) => void (site.now += minutes * 60_000),
    fetch: async (path: string, options?: Record<string, unknown>) => textOf(await fetchPath({ path, ...(options ? { options } : {}) }, tree())),
    act: async (action: string, path: string, fields: Record<string, unknown>) => textOf(await act({ action, path, fields }, tree())),
  };
}

describe("lists kept in D1", () => {
  it("reads a list from the site once an hour and says how old it is", async () => {
    const t = await setup();
    expect(await t.fetch("/FIT2004/ontrack")).not.toContain("read earlier");
    t.pass(30);
    const again = await t.fetch("/fit2004/ontrack");
    expect(t.site.tasks).toBe(1);
    expect(again).toContain("1.1P");
    expect(again.split("\n")[0]).toBe('Lists below were read earlier: OnTrack Tue 2 Mar 12:00. If the student has done something on a site since, fetch again with options {"fresh": true}.');
    // The same list under another path is the same copy.
    expect(await t.fetch("/FIT2004/due")).toContain("/FIT2004/ontrack/1.1P");
    expect(t.site.tasks).toBe(1);

    t.pass(41);
    expect(await t.fetch("/FIT2004/ontrack")).not.toContain("read earlier");
    expect(t.site.tasks).toBe(2);
  });

  it("asks the site when told to", async () => {
    const t = await setup();
    await t.fetch("/FIT2004/ontrack");
    t.site.status = "complete";
    expect(await t.fetch("/FIT2004/ontrack")).toContain("not started");
    expect(await t.fetch("/FIT2004/ontrack", { fresh: true })).toContain("complete");
    expect(await t.fetch("/FIT2004/ontrack")).toContain("complete");
    expect(t.site.tasks).toBe(2);
  });

  it("is out of date once the agent did something on that site", async () => {
    const t = await setup();
    await t.fetch("/FIT2004/ontrack");
    await t.fetch("/FIT2004/ed");
    t.pass(1);
    expect(await t.act("set_status", "/FIT2004/ontrack/1.1P", { state: "working_on_it" })).toContain("1.1P");
    expect(await t.fetch("/FIT2004/ontrack")).toContain("working on it");
    expect(await t.fetch("/FIT2004/ed")).toContain("read earlier: Ed");
    expect(t.site.threads).toBe(1);
  });

  it("gives the last copy, and why, when a site can't be read", async () => {
    const t = await setup();
    t.site.ontrackDown = true;
    expect(await t.fetch("/FIT2004/ontrack")).toBe("OnTrack: OnTrack took too long.");
    t.site.ontrackDown = false;
    await t.fetch("/FIT2004/ontrack");
    await t.fetch("/FIT2004/ed");
    t.pass(3 * 24 * 60);
    t.site.ontrackDown = t.site.edSignedOut = true;
    const tasks = await t.fetch("/FIT2004/ontrack");
    expect(tasks.split("\n")[0]).toBe("OnTrack could not be read just now. OnTrack took too long. What is below from OnTrack was read Tue 2 Mar 12:00 and can be out of date: tell the student.");
    expect(tasks).toContain("1.1P");
    const threads = await t.fetch("/FIT2004/ed");
    expect(threads).toContain("Ask the student to sign in again at https://unicorn.example/panel/connect/#ed. What is below from Ed was read Tue 2 Mar 12:00");
    expect(threads).not.toContain("Nothing was read");
  });

  it("reads again each hour what was opened this week, and leaves the rest", async () => {
    const t = await setup();
    await t.fetch("/FIT2004/ontrack");
    await t.fetch("/FIT2004/ed");
    const upstream = new Upstream(t.deps);
    const refresh = (source: "ontrack" | "ed") => t.lists.refresh(source, (op, args) => readData(source, op, args, upstream));
    t.pass(60);
    t.site.status = "complete";
    expect(await refresh("ontrack")).toEqual({ read: 1, failed: 0 });
    t.pass(60);
    const page = await t.fetch("/FIT2004/ontrack");
    expect(page).toContain("complete");
    expect(page).toContain("read earlier: OnTrack Tue 2 Mar 13:00");

    // A failure leaves the copy for the page to fall back on.
    t.site.edSignedOut = true;
    expect(await refresh("ed")).toEqual({ read: 0, failed: 1, reasons: ["list_threads: Unauthorized"] });
    // The log gets the reason without the address: Moodle's have the session key in them.
    expect((await t.lists.refresh("ed", () => Promise.reject(new Error("Too many subrequests at https://learning.example.edu/x?sesskey=abc"))))).toEqual({ read: 0, failed: 1, reasons: ["list_threads: Too many subrequests at <address>"] });
    t.pass(8 * 24 * 60);
    expect([await refresh("ontrack"), await refresh("ed")]).toEqual([{ read: 0, failed: 0 }, { read: 0, failed: 0 }]);
    t.pass(31 * 24 * 60);
    await t.lists.prune();
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM kept_lists").first()).toEqual({ n: 0 });
  });

  it("does not call a list fresh when something was done while the site answered", async () => {
    const t = await setup();
    await t.fetch("/FIT2004/ontrack");
    t.pass(5);
    await t.lists.refresh("ontrack", async () => {
      t.pass(1);
      await t.lists.outdate(["ontrack"]);
      t.pass(1);
      return [];
    });
    await t.fetch("/FIT2004/ontrack");
    expect(t.site.tasks).toBe(2);
  });

  it("goes when the student signs out", async () => {
    const t = await setup();
    await t.fetch("/FIT2004/ontrack");
    await t.lists.forget("ontrack");
    t.site.ontrackDown = true;
    expect(await t.fetch("/FIT2004/ontrack")).toBe("OnTrack: OnTrack took too long.");
  });

  it("is refreshed by the hourly sync, a request for each site it could read", async () => {
    const asked: string[] = [];
    const env = { SCHEDULER: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => (asked.push(`${name} ${request.url}`), Response.json({ read: 1, failed: 0 })) }) } } as unknown as Env;
    const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await (new Scheduler({} as DurableObjectState, env) as unknown as { afterSync(sources: string[]): Promise<void> }).afterSync(["moodle", "ed"]);
    quiet.mockRestore();
    expect(asked).toEqual(["campus https://scheduler/lists/moodle", "campus https://scheduler/lists/ed"]);
  });
});
