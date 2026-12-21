// Runs the campus pass on this computer, so an agent can try it on real pages without a deployment
// and without any sign-in leaving the machine. Ed uses the token the edstem CLI already keeps,
// read into memory only. Nothing can be sent: every action on a real site is blocked.
//
//   npm run try:tree                 real Ed
//   npm run try:tree -- --practice   also a made-up OnTrack unit (FIT0001) that takes hand-ins, to
//                                    try reading and handing in files. SHEET=<path> serves that
//                                    PDF as the task sheet instead of the made-up one
//   ... --cloudflare                 read PDFs with Cloudflare's converter, as a deployment does
//                                    (needs `wrangler login`); without it, with a local reader
//
// Prints one JSON line with the address, and writes an --mcp-config file for `claude -p`. Each call
// is logged to stderr as one line: the tool, its arguments, the time and the size of the answer.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OnTrackService } from "ontrack/core";
import { ACT_ACTIONS, parsePolicies, savePolicies } from "../src/pass/agent-log";
import { readCatalogFile } from "../src/pass/catalog-tools";
import { workersAiText, type ReadText } from "../src/pass/file-text";
import { handlePassRequest, type PassDeps } from "../src/pass/server";
import { TRANSFER_PREFIX, Transfers } from "../src/pass/transfers";
import { Upstream, type InlineFiles, type PassSource } from "../src/pass/upstream";
import { D1SourceCredentialStore } from "../src/sources";
import { createTestDb } from "../tests/support/sqlite-d1";

const practice = process.argv.includes("--practice");
const port = Number(process.env.PORT ?? 8798);
const token = crypto.randomUUID();
const origin = `http://127.0.0.1:${port}`;

const edToken = readToken(join(homedir(), ".config", "edstem-cli", "token"));
const db = await createTestDb();
const blocked = Object.fromEntries(ACT_ACTIONS.map((action) => [action, "block"]));
await savePolicies(
  db,
  // The made-up unit is the only place an action goes through.
  parsePolicies({ defaults: blocked, rules: practice ? [{ action: "submit", source: "ontrack", unit: "FIT0001", mode: "allow" }] : [] }),
);

const kept = new Map<string, ArrayBuffer>();
const files = {
  get: async (key: string) => kept.get(key) ?? null,
  put: async (key: string, value: Uint8Array) => void kept.set(key, value.slice().buffer as ArrayBuffer),
  delete: async (key: string) => void kept.delete(key),
} as unknown as KVNamespace;
const transfers = new Transfers({ db, files, origin });

const deps: PassDeps = {
  db,
  env: edToken ? { ED_API_TOKEN: edToken } : {},
  credentials: new D1SourceCredentialStore(db, token),
  origin,
  timeZone: "Australia/Melbourne",
  disabledSources: [],
  configuredSources: [...(edToken ? ["ed" as PassSource] : []), ...(practice ? ["ontrack" as PassSource] : [])],
  caller: { actor: "Trial", via: null },
  transfers,
  readText: process.argv.includes("--cloudflare") ? await cloudflareReader() : localReader,
  ...(practice ? { contexts: { ontrack: async (sent?: InlineFiles) => practiceUnit(sent) } } : {}),
};

createServer(async (incoming, outgoing) => {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const request = new Request(new URL(incoming.url ?? "/", origin), {
    method: incoming.method,
    headers: Object.entries(incoming.headers).flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as [string, string]] : [])),
    ...(body.length ? { body } : {}),
  });
  const response = await answer(request, body).catch((error: unknown) => new Response(String(error), { status: 500 }));
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, "127.0.0.1", () => {
  const config = join(mkdtempSync(join(tmpdir(), "unicorn-try-")), "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { unicorn: { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }), { mode: 0o600 });
  console.log(JSON.stringify({ url: `${origin}/mcp`, mcpConfig: config, sources: deps.configuredSources }));
});

async function answer(request: Request, body: Buffer): Promise<Response> {
  const url = new URL(request.url);
  const started = Date.now();
  if (url.pathname.startsWith(TRANSFER_PREFIX)) {
    const response = await transfers.handle(request, (call) => readCatalogFile(call, new Upstream(deps)));
    console.error(`${request.method} link ${response.status}`);
    return response;
  }
  if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
  if (request.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const rpc = JSON.parse(body.toString("utf8")) as { method?: string; params?: { name?: string; arguments?: unknown; uri?: string } };
  const response = await handlePassRequest(request, rpc, deps);
  const text = await response.text();
  const what = rpc.method === "tools/call" ? `${rpc.params?.name} ${JSON.stringify(rpc.params?.arguments)}` : `${rpc.method}${rpc.params?.uri ? ` ${rpc.params.uri}` : ""}`;
  console.error(`${what} ${response.status} ${Date.now() - started}ms ${text.length} chars, protocol ${request.headers.get("mcp-protocol-version") ?? "none"}`);
  return new Response(response.status === 202 || response.status === 204 ? null : text, { status: response.status, headers: response.headers });
}

async function localReader({ bytes }: Parameters<ReadText>[0]): ReturnType<ReadText> {
  const { extractText } = await import("unpdf");
  return (await extractText(bytes.slice(), { mergePages: true })).text;
}

/** The AI binding of a Worker, reached from here through wrangler's own sign-in. */
async function cloudflareReader(): Promise<ReadText> {
  const configPath = join(mkdtempSync(join(tmpdir(), "unicorn-ai-")), "wrangler.json");
  writeFileSync(configPath, JSON.stringify({ name: "unicorn-try", compatibility_date: "2026-07-12", ai: { binding: "AI", remote: true } }));
  const { getPlatformProxy } = await import("wrangler");
  const { env } = await getPlatformProxy<{ AI: Ai }>({ configPath });
  return workersAiText(env.AI);
}

function readToken(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** One unit with one task: a 3 MB sheet to download, and a hand-in that only prints what arrived. */
function practiceUnit(sent?: InlineFiles): OnTrackService {
  const task = { abbreviation: "1.1P", name: "Practice report", status: "working_on_it", due_date: "2027-03-12", target_grade: "Pass", description: "Hand in one PDF. The sheet names the exact title the report needs.", upload_requirements: [{ key: "file0", name: "Report", type: "document" }] };
  return {
    projects: async () => [{ id: 1, unit: { id: 1, code: "FIT0001", name: "Practice unit (made up)", active: true } }],
    resolveProject: async () => 1,
    project: async () => ({ id: 1, unit: { id: 1, code: "FIT0001", name: "Practice unit (made up)" }, tasks: [task] }),
    taskShow: async () => task,
    taskSheet: async () => ({
      name: "FIT0001-1.1P.pdf",
      bytes: process.env.SHEET ? new Uint8Array(readFileSync(process.env.SHEET)) : practicePdf("Title your report: The Lighthouse Ledger", 3 * 1024 * 1024),
    }),
    prepareTaskSubmission: async (_project: number, name: string, input: { files: string[]; type: string }) => ({
      projectId: 1,
      taskDefinitionId: 1,
      task: name,
      previousStatus: "working_on_it",
      type: input.type,
      uploads: input.files.map((file) => ({ requirementName: "Report", requirementType: "document", filename: file, bytes: sent!.get(file)! })),
    }),
    submitTask: async (plan: { uploads: Array<{ filename: string; bytes: Uint8Array }> }) => {
      for (const upload of plan.uploads) console.error(`HANDED IN ${upload.filename} ${upload.bytes.length} bytes`);
      return { action: "submitted", task: "1.1P", status: "ready_for_feedback" };
    },
  } as unknown as OnTrackService;
}

/** A valid one-page PDF with one line of text, padded with a stream to the size of a real brief. */
function practicePdf(line: string, size: number): Uint8Array {
  const text = `BT /F1 18 Tf 60 760 Td (${line}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${size} >>\nstream\n${"0".repeat(size)}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = out.length;
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
