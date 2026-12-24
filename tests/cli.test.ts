// The `unicorn` command (src/cli) against the real /mcp and file links, over a made-up OnTrack.
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OnTrackService } from "ontrack/core";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "../src/cli/args";
import { filesOn, run, type Io } from "../src/cli/main";
import { freshLogin, loginPath, readLogin, saveLogin } from "../src/cli/login";
import { plain } from "../src/cli/screen";
import { runHeld } from "../src/pass/act";
import { AgentLog, parsePolicies, savePolicies } from "../src/pass/agent-log";
import { runApproved } from "../src/pass/approvals";
import { fitInput, readCatalogFile } from "../src/pass/catalog-tools";
import { handlePassRequest, passTreeDeps, type PassDeps } from "../src/pass/server";
import { TRANSFER_PREFIX, Transfers } from "../src/pass/transfers";
import { tool } from "../src/pass/tree";
import { Upstream, type InlineFiles } from "../src/pass/upstream";
import { D1SourceCredentialStore } from "../src/sources";
import { createTestDb } from "./support/sqlite-d1";

const TOKEN = "the-terminal's-token";
const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function serve(answer: (request: Request, body: string) => Promise<Response> | Response): Promise<string> {
  let origin = "";
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers = Object.entries(incoming.headers).flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as [string, string]] : []));
    const response = await answer(new Request(new URL(incoming.url!, origin), { method: incoming.method, headers, ...(body.length ? { body } : {}) }), body.toString("utf8"));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  return (origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`);
}

async function campus(options: { submit?: "allow" | "approve" } = {}) {
  const db = await createTestDb();
  await savePolicies(db, parsePolicies({ defaults: { submit: options.submit ?? "approve" } }));
  const kept = new Map<string, ArrayBuffer>();
  const files = {
    get: async (key: string) => kept.get(key) ?? null,
    put: async (key: string, value: Uint8Array) => void kept.set(key, value.slice().buffer as ArrayBuffer),
    delete: async (key: string) => void kept.delete(key),
  } as unknown as KVNamespace;
  const reads = { sheet: 0 };
  const handedIn: Array<{ name: string; text: string }> = [];
  const ontrack = async (sent?: InlineFiles) =>
    ({
      resolveProject: async () => 1,
      taskShow: async () => ({ abbreviation: "5.1P", name: "Exceptions", status: "working_on_it", due_date: "2027-03-12", target_grade: "Pass" }),
      taskSheet: async () => (reads.sheet += 1, { name: "5.1P.pdf", bytes: new TextEncoder().encode("%PDF the sheet") }),
      taskResources: async () => {
        throw new Error("Task 5.1P has no resources.");
      },
      prepareTaskSubmission: async (_project: number, task: string, input: { files: string[]; type: string }) => ({
        projectId: 1,
        taskDefinitionId: 1,
        task,
        previousStatus: "working_on_it",
        type: input.type,
        uploads: input.files.map((name) => ({ requirementName: "Report", requirementType: "document", filename: name, bytes: sent!.get(name)! })),
      }),
      submitTask: async (plan: { uploads: Array<{ filename: string; bytes: Uint8Array }> }) => {
        handedIn.push(...plan.uploads.map((upload) => ({ name: upload.filename, text: new TextDecoder().decode(upload.bytes) })));
        return { action: "submitted", task: "5.1P" };
      },
    }) as unknown as OnTrackService;

  let transfers: Transfers;
  let deps: PassDeps;
  let drops = 0;
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const origin = await serve(async (request, body) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith(TRANSFER_PREFIX)) return transfers.handle(request, (call) => readCatalogFile(call, new Upstream(deps)));
    if (drops > 0) return (drops -= 1), new Response("bad gateway", { status: 502 });
    if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response("{}", { status: 401 });
    const rpc = JSON.parse(body);
    calls.push(rpc.params);
    return handlePassRequest(request, rpc, { ...deps, ...(/^unicorn-cli\//.test(request.headers.get("user-agent") ?? "") ? { surface: "terminal" as const } : {}) });
  });
  transfers = new Transfers({ db, files, origin });
  deps = { db, env: {}, credentials: new D1SourceCredentialStore(db, "admin"), origin, timeZone: "Australia/Melbourne", disabledSources: [], configuredSources: ["ontrack"], caller: { actor: "unicorn on a laptop", via: "oauth" }, transfers, contexts: { ontrack } };

  const folder = mkdtempSync(join(tmpdir(), "unicorn-cli-"));
  const opened: string[] = [];
  const unicorn = async (argv: string[], io: Partial<Io> = {}) => {
    let [out, err] = ["", ""];
    const code = await run({ argv, env: { UNICORN_URL: origin, UNICORN_TOKEN: TOKEN }, cwd: folder, out: (text) => (out += text), err: (text) => (err += text), person: false, stdin: () => "from stdin", open: (url) => void opened.push(url), ...io });
    return { code, out, err };
  };
  /** The student presses a button on the panel. */
  const decide = async (yes: boolean) => {
    const log = new AgentLog(db);
    const [entry] = await log.pending();
    const tree = passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true }));
    if (yes) await runApproved(log, entry!.id, (payload) => runHeld(payload as never, tree));
    else await log.decide(entry!.id, "rejected", "You said no.");
  };
  const waiting = async () => {
    while (!(await new AgentLog(db).pending()).length) await new Promise((done) => setTimeout(done, 20));
  };
  return { reads, unicorn, folder, handedIn, opened, calls, decide, waiting, origin, drop: (times: number) => void (drops = times), dropped: () => drops };
}

describe("unicorn, reading", () => {
  it("opens a page by its address, and passes a page's options on as they are", async () => {
    const t = await campus();
    const page = await t.unicorn(["FIT2004/ontrack/5.1P", "--days", "3", "--fresh"]);
    expect(page.code).toBe(0);
    expect(page.out).toContain("5.1P Exceptions");
    expect(t.calls.at(-1)).toEqual({ name: "fetch", arguments: { path: "FIT2004/ontrack/5.1P", options: { days: "3", fresh: true } } });
    await t.unicorn(["fetch", "/due"]);
    expect(t.calls.at(-1)!.arguments).toEqual({ path: "/due" });
  });

  it("keeps the unit apart from the words of a search", async () => {
    const t = await campus();
    await t.unicorn(["search", "hash", "tables", "FIT2004"]);
    expect(t.calls.at(-1)!.arguments).toEqual({ query: "hash tables", unit: "FIT2004" });
  });

  it("names the command, not a link, under a file's text", async () => {
    const t = await campus();
    const sheet = await t.unicorn(["FIT2004/ontrack/5.1P/sheet"]);
    expect(sheet.out).toContain("unicorn pull /FIT2004/ontrack/5.1P/sheet");
    expect(sheet.out).not.toMatch(/curl|\/transfer\//);
  });

  it("tells a mistyped command from a page that isn't there", async () => {
    const t = await campus();
    expect(await t.unicorn(["serach", "hash"])).toMatchObject({ code: 2, err: expect.stringContaining("Did you mean: unicorn search hash") });
    expect(await t.unicorn(["FIT2004/nothing"])).toMatchObject({ code: 4, out: "", err: expect.stringContaining("No path /FIT2004/nothing") });
  });

  it("says how to connect when this computer isn't, and leaves with 3", async () => {
    const t = await campus();
    const env = { XDG_CONFIG_HOME: t.folder };
    expect(await t.unicorn(["/due"], { env })).toMatchObject({ code: 3, err: expect.stringContaining("unicorn login") });
    expect(await t.unicorn(["/due"], { env: { UNICORN_URL: t.origin, UNICORN_TOKEN: "old" } })).toMatchObject({ code: 3, err: expect.stringContaining("the token in UNICORN_TOKEN") });
  });

  it("takes an address copied with the punctuation after it", async () => {
    const t = await campus();
    expect(await t.unicorn(["/FIT2004/ontrack/5.1P;"])).toMatchObject({ code: 0, out: expect.stringContaining("5.1P Exceptions") });
  });

  it("says which site isn't signed in", async () => {
    const t = await campus();
    expect((await t.unicorn(["changes"])).out).toContain(`Not connected: Moodle, Ed. Sign in at ${t.origin}/panel/connect/.`);
  });

  it("never passes a control character from a page to the terminal", () => {
    expect(plain("a\u001b[2Jb\u001b]0;title\u0007c\u009b31md\u202ee\tf\r\ng\u0000")).toBe("abc31mde\tf\ng");
  });
});

describe("unicorn act", () => {
  it("sends the file and leaves with 75 while the student hasn't said yes", async () => {
    const t = await campus();
    writeFileSync(join(t.folder, "report.pdf"), "%PDF mine");
    const asked = await t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf"]);
    expect(asked.code).toBe(75);
    expect(asked.out).toContain(`Nothing is sent until you say yes: ${t.origin}/panel/agent/`);
    expect(asked.out + asked.err).not.toContain("/transfer/");
    expect(t.handedIn).toEqual([]);
    expect(t.opened).toEqual([]);
    const id = asked.out.match(/unicorn (waiting\/\S+)/)![1]!;
    expect((await t.unicorn([id])).out).toContain("still waiting");
    await t.decide(true);
    expect((await t.unicorn([id])).out).toContain("You said yes, and it was sent.");
    expect(t.handedIn).toEqual([{ name: "report.pdf", text: "%PDF mine" }]);
  });

  it("opens the panel for a person, waits, and shows what became of it", async () => {
    const t = await campus();
    writeFileSync(join(t.folder, "report.pdf"), "%PDF mine");
    const yes = t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf"], { person: true });
    await t.waiting();
    await t.decide(true);
    const receipt = await yes;
    expect(receipt.code).toBe(0);
    expect(receipt.out).toContain("You said yes, and it was sent.\naction: submitted; task: 5.1P\nFiles sent:\n- report.pdf, 9 B, arrived");
    expect(t.opened).toEqual([`${t.origin}/panel/agent/`]);

    const no = t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf", "--wait"]);
    await t.waiting();
    await t.decide(false);
    expect(await no).toMatchObject({ code: 1, out: expect.stringContaining("said no. Nothing was sent.") });
    expect(t.handedIn).toHaveLength(1);
  });

  it("keeps waiting when the connection drops for a moment", async () => {
    const t = await campus();
    writeFileSync(join(t.folder, "report.pdf"), "%PDF mine");
    const waited = t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf", "--wait"]);
    await t.waiting();
    t.drop(1);
    await t.decide(true);
    expect(await waited).toMatchObject({ code: 0, out: expect.stringContaining("it was sent") });
    expect(t.dropped()).toBe(0);
  });

  it("sends the file as it is now, not one of the same name from before", async () => {
    const t = await campus({ submit: "allow" });
    writeFileSync(join(t.folder, "report.pdf"), "first");
    await t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf", "--preview"]);
    writeFileSync(join(t.folder, "report.pdf"), "second");
    expect((await t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "report.pdf"])).code).toBe(0);
    expect(t.handedIn).toEqual([{ name: "report.pdf", text: "second" }]);
  });

  it("lists every action and where it works when it is given none", async () => {
    const t = await campus();
    const all = await t.unicorn(["act"]);
    expect(all).toMatchObject({ code: 0, out: expect.stringContaining("submit /<unit>/ontrack/<task>") });
    expect(all.out).toContain("reply /ed/threads/<thread>");
    expect(all.out).toContain("--to-comment-id");
  });

  it("reads a value from a file or from stdin, and says when there is no such file", async () => {
    const t = await campus();
    writeFileSync(join(t.folder, "q.md"), "Does `a` count?\n");
    await t.unicorn(["act", "post", "FIT2004/ed", "--title", "Q2", "--body", "@q.md", "--private"]);
    expect(t.calls.at(-1)!.arguments).toEqual({ action: "post", path: "FIT2004/ed", fields: { title: "Q2", body: "Does `a` count?\n", private: true } });
    await t.unicorn(["act", "post", "FIT2004/ed", "--title", "@@sam", "--body", "-"]);
    expect(t.calls.at(-1)!.arguments.fields).toEqual({ title: "@sam", body: "from stdin" });
    expect(await t.unicorn(["act", "post", "FIT2004/ed", "--body", "@none.md"])).toMatchObject({ code: 2, err: expect.stringContaining("no file none.md") });
    expect(await t.unicorn(["act", "submit", "FIT2004/ontrack/5.1P", "none.pdf"])).toMatchObject({ code: 2 });
  });
});

describe("unicorn pull", () => {
  it("saves a page and its files, and never writes over one that was changed", async () => {
    const t = await campus();
    const first = await t.unicorn(["pull", "FIT2004/ontrack/5.1P", "work"]);
    expect(first).toMatchObject({ code: 0, err: "" });
    expect(t.reads.sheet).toBe(1);
    const work = join(t.folder, "work");
    expect(readdirSync(work).sort()).toEqual(["5.1P.pdf", "ontrack-5.1P.md"]);
    expect(readFileSync(join(work, "5.1P.pdf"), "utf8")).toBe("%PDF the sheet");

    writeFileSync(join(work, "5.1P.pdf"), "my notes on it");
    await t.unicorn(["pull", "FIT2004/ontrack/5.1P", "work"]);
    expect(readFileSync(join(work, "5.1P.pdf"), "utf8")).toBe("my notes on it");
    expect(readFileSync(join(work, "5.1P (2).pdf"), "utf8")).toBe("%PDF the sheet");
  });

  it("finds the files a page names", () => {
    const page = "  File: brief.pdf. To read it: unicorn /moodle/items/12/file\nand https://lms.example/pluginfile.php/1/a.zip, /moodle/items/12/file and /ed/threads/9\n  Handed in: mine.pdf. To read it: unicorn 'https://lms.example/pluginfile.php/2/mine.pdf?forcedownload=1'";
    expect(filesOn(page)).toEqual({ files: ["/moodle/items/12/file", "https://lms.example/pluginfile.php/1/a.zip"], own: ["https://lms.example/pluginfile.php/2/mine.pdf?forcedownload=1"] });
  });
});

describe("flags", () => {
  it("takes the next word, except for the ones that are only on or off", () => {
    expect(parse(["act", "submit", "x", "--final", "a.pdf", "--comment", "late", "--queries", "a", "--queries=b"])).toEqual({ words: ["act", "submit", "x", "a.pdf"], flags: { final: true, comment: "late", queries: ["a", "b"] } });
    expect(() => parse(["due", "--days"])).toThrow("--days needs a value.");
  });

  it("become what the Operation takes: its names, its numbers", () => {
    const threads = tool("ed", "list_threads")!.operation;
    expect(fitInput(threads, { "course-id": "FIT2004", limit: "50" })).toEqual({ courseId: "FIT2004", limit: 50 });
    const reply = tool("ed", "reply_thread")!.operation;
    expect(fitInput(reply, { threadId: 7, "to-comment-id": "31", body: "42", private: "true", nonsense: "1" })).toEqual({ threadId: 7, toCommentId: 31, body: "42", private: true, nonsense: "1" });
  });
});

describe("signing in", () => {
  /** An authorization server that, as strictly as it can, takes each refresh token once. */
  async function authority() {
    const seen = { registered: 0, exchanged: 0, verifier: "", current: "" };
    const origin = await serve((request, body) => {
      const { pathname, origin: at } = new URL(request.url);
      if (pathname === "/.well-known/oauth-authorization-server") return Response.json({ authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token`, registration_endpoint: `${at}/register` });
      if (pathname === "/register") return Response.json({ client_id: `client-${(seen.registered += 1)}` }, { status: 201 });
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") !== seen.current) return Response.json({ error: "invalid_grant" }, { status: 400 });
      seen.verifier = form.get("code_verifier") ?? seen.verifier;
      seen.exchanged += 1;
      seen.current = `refresh-${seen.exchanged}`;
      return Response.json({ access_token: `access-${seen.exchanged}`, refresh_token: seen.current, expires_in: 3600 });
    });
    return { origin, seen };
  }

  it("goes through the browser, keeps the sign-in for this user only, and registers once", async () => {
    const { origin, seen } = await authority();
    const t = await campus();
    const env = { XDG_CONFIG_HOME: t.folder };
    const approve = (url: string) => {
      const asked = new URL(url).searchParams;
      expect(asked.get("resource")).toBe(`${origin}/mcp`);
      void fetch(`${asked.get("redirect_uri")}?code=c&state=${asked.get("state")}`);
    };
    expect(await t.unicorn(["login", origin], { env, open: approve })).toMatchObject({ code: 0, out: expect.stringContaining("Connected") });
    expect(statSync(loginPath(env)).mode & 0o777).toBe(0o600);
    expect(seen.verifier).toHaveLength(43);
    await t.unicorn(["login"], { env, open: approve });
    expect(seen.registered).toBe(1);

    const deny = (url: string) => void fetch(`${new URL(url).searchParams.get("redirect_uri")}?error=access_denied&state=${new URL(url).searchParams.get("state")}`);
    expect(await t.unicorn(["login"], { env, open: deny })).toMatchObject({ code: 3, err: expect.stringContaining("nothing was connected") });
  });

  it("renews once when several commands find the sign-in too old", async () => {
    const { origin, seen } = await authority();
    const env = { XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "unicorn-cli-")) };
    seen.current = "refresh-0";
    saveLogin(env, { origin, clientId: "client-1", tokenEndpoint: `${origin}/token`, access: "old", refresh: "refresh-0", expiresAt: Date.now() - 1 });
    const got = await Promise.all(Array.from({ length: 6 }, () => freshLogin(env)));
    expect(new Set(got.map((login) => login.access))).toEqual(new Set(["access-1"]));
    expect(seen.exchanged).toBe(1);
    // One that was turned down although it looked fresh is renewed too.
    expect((await freshLogin(env, "access-1")).access).toBe("access-2");
    expect(readLogin(env)!.refresh).toBe("refresh-2");
  });

  it("only takes an address that is a unicorn's", async () => {
    const t = await campus();
    expect(await t.unicorn(["login", "http://unicorn.example"], { env: { XDG_CONFIG_HOME: t.folder } })).toMatchObject({ code: 2 });
    expect(await t.unicorn(["login"], { env: { XDG_CONFIG_HOME: t.folder } })).toMatchObject({ code: 2, err: expect.stringContaining("Which unicorn is yours?") });
  });
});
