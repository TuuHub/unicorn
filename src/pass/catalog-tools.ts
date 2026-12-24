// The three sources' Operation catalogs as MCP tools on one server (ADR-0069). Each Operation keeps
// its own schema, prose and handler; unicorn adds a prefix (`moodle_due`, `ed_list_threads`,
// `ontrack_tasks`), the context it runs on, the one sign-in error, and quotes around text other
// people wrote (ADR-0066). Writes are exposed too, behind each source's own safeguards: Moodle's
// submit plans unless dry_run is false, and every destructive Operation carries destructiveHint so
// the host asks the student before it runs.
//
// Two Operations need local files in their CLI, the submits. In the Worker the files come from
// one-time upload links (`uploads`, filled in by the tree, see transfers.ts) or, for a small file
// from an agent that can't open a link, inline (`attachments`, base64). The rest of their input
// stays as it is.

import { jsonSchema, runOperation, toolDefinition, type Catalog, type Operation, type ToolDefinition } from "@bunizao/cli-kit/operations";
import { edCatalog } from "edstem-cli/core";
import { moodleCatalog } from "moodle-cli/core";
import { ontrackCatalog } from "ontrack/core";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import type { StoredUpload, TransferFile } from "./transfers";
import { asSignInError, PASS_SOURCE_LABEL, type InlineFiles, type PassSource, type Upstream } from "./upstream";

export interface ToolResult {
  [key: string]: unknown;
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CatalogTool {
  source: PassSource;
  definition: ToolDefinition;
  operation: Operation;
}

const CATALOGS: ReadonlyArray<{ source: PassSource; catalog: Catalog }> = [
  { source: "moodle", catalog: moodleCatalog },
  { source: "ed", catalog: edCatalog },
  { source: "ontrack", catalog: ontrackCatalog },
];

// Operations that read local files in a CLI and take inline attachments here.
const INLINE_SUBMITS = new Set(["moodle:submit", "ontrack:submit"]);

const ATTACHMENTS_SCHEMA = {
  type: "array",
  maxItems: 20,
  description:
    "The files to hand in, inline: each { name, content_base64 }. `files` must list the same names, in the order the task asks for them.",
  items: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, description: "A plain file name, e.g. report.pdf." },
      content_base64: { type: "string", minLength: 1, description: "The file's bytes, base64." },
    },
    required: ["name", "content_base64"],
    additionalProperties: false,
  },
} as const;

let cached: CatalogTool[] | null = null;

/** Every catalog Operation a Worker can run, as a prefixed tool. Built once per isolate. */
export function catalogTools(): CatalogTool[] {
  if (cached) return cached;
  const tools: CatalogTool[] = [];
  for (const { source, catalog } of CATALOGS) {
    for (const operation of catalog.operations) {
      const inline = INLINE_SUBMITS.has(`${source}:${operation.name}`);
      if (operation.needsLocalFilesystem && !inline) continue;
      const base = toolDefinition(operation, { prefix: `${source}_`, omitSchemaUrl: true, includeOutputSchema: false, openWorld: true });
      const definition: ToolDefinition = inline
        ? {
            ...base,
            description: `${base.description} Here the files come inline in \`attachments\`; \`files\` lists their names.`,
            inputSchema: {
              ...base.inputSchema,
              properties: { ...(base.inputSchema.properties as Record<string, unknown>), attachments: ATTACHMENTS_SCHEMA },
            },
          }
        : base;
      tools.push({ source, definition, operation });
    }
  }
  cached = tools;
  return tools;
}

/** Runs one catalog tool against its source and shapes the result for MCP. */
export async function runCatalogTool(tool: CatalogTool, args: Record<string, unknown>, upstream: Upstream): Promise<ToolResult> {
  const { attachments, uploads, ...input } = args;
  let files: InlineFiles | undefined;
  if (attachments !== undefined) {
    const decoded = decodeAttachments(attachments);
    if (typeof decoded === "string") return errorResult(decoded);
    files = decoded;
  }
  if (Array.isArray(uploads) && uploads.length) {
    if (!upstream.transfers) return errorResult("This unicorn can't take uploaded files.");
    const read = new Map(files ?? []);
    try {
      for (const upload of uploads as StoredUpload[]) read.set(upload.name, await upstream.transfers.read(upload));
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
    files = read;
  }
  try {
    return shapeOutput(await runCatalogOperation(tool, input, upstream, files));
  } catch (error) {
    return failedRead(tool.source, error, upstream);
  }
}

async function runCatalogOperation(tool: CatalogTool, input: Record<string, unknown>, upstream: Upstream, files?: InlineFiles): Promise<unknown> {
  const context =
    tool.source === "moodle" ? await upstream.moodle(files) : tool.source === "ed" ? await upstream.ed() : await upstream.ontrack(files);
  return runOperation(tool.operation, context, input);
}

/**
 * The same input as the Operation spells it. A command line has only strings and writes words with
 * dashes: `--limit 50 --to-comment-id 7` is {limit: 50, toCommentId: 7}. Anything that doesn't fit
 * is left as it came, so the Operation's own check still names it.
 */
export function fitInput(operation: Operation, input: Record<string, unknown>): Record<string, unknown> {
  const properties = (jsonSchema(operation.input, "input").properties ?? {}) as Record<string, Record<string, unknown>>;
  const plain = (key: string) => key.replace(/[-_]/g, "").toLowerCase();
  const byPlain = new Map(Object.keys(properties).map((key) => [plain(key), key]));
  return Object.fromEntries(
    Object.entries(input).map(([given, value]) => {
      const key = given in properties ? given : (byPlain.get(plain(given)) ?? given);
      return [key, fitValue(value, properties[key])];
    }),
  );
}

function fitValue(value: unknown, schema: Record<string, unknown> | undefined): unknown {
  const kinds = new Set([schema, ...((schema?.anyOf ?? []) as Array<Record<string, unknown>>)].flatMap((part) => part?.type ?? []) as string[]);
  if (kinds.has("array") && value !== undefined && !Array.isArray(value)) return [fitValue(value, schema?.items as Record<string, unknown>)];
  if (Array.isArray(value)) return value.map((entry) => fitValue(entry, schema?.items as Record<string, unknown>));
  if (typeof value !== "string" || kinds.has("string")) return value;
  if ((kinds.has("integer") || kinds.has("number")) && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (kinds.has("boolean") && (value === "true" || value === "false")) return value === "true";
  return value;
}

/** Runs a read and gives back the source's own data. A list may be one from the last hour (lists.ts). */
export async function readData(source: PassSource, op: string, args: Record<string, unknown>, upstream: Upstream): Promise<unknown> {
  const tool = catalogTools().find((candidate) => candidate.source === source && candidate.operation.name === op)!;
  const input = fitInput(tool.operation, args);
  const live = () => runCatalogOperation(tool, input, upstream);
  if (!upstream.lists) return live();
  return upstream.lists.read(source, op, input, live, (error) => asSignInError(source, error, upstream)?.remedy ?? sentence(source, failedRead(source, error, upstream)));
}

/** A failure's words without the site's name in front, for a line that has it already. */
function sentence(source: PassSource, failure: ToolResult): string {
  const text = String(failure.content[0]!.text).replace(`${PASS_SOURCE_LABEL[source]}: `, "").trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** What the agent is told when a source can't be read. */
export function failedRead(source: PassSource, error: unknown, upstream: Upstream): ToolResult {
  const signIn = asSignInError(source, error, upstream);
  if (signIn) {
    return {
      isError: true,
      content: [{ type: "text", text: signIn.message }],
      structuredContent: { error: { code: "SOURCE_SIGN_IN", source: signIn.source, problem: signIn.problem, signInUrl: signIn.signInUrl } },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  // The OnTrack package answers for its command line; here the usual reason is a unit that isn't on it.
  const unit = source === "ontrack" ? message.match(/^No unit matches (.+?)\. Your units: (.*?)\. Use /) : null;
  if (unit) return errorResult(`${unit[1]} is not on OnTrack. The student's units there: ${unit[2]}.`);
  return errorResult(`${PASS_SOURCE_LABEL[source]}: ${message}`);
}

/** Runs a read that returns a file and gives back its bytes, for a download link. */
export async function readCatalogFile(call: { source: string; op: string; args: Record<string, unknown> }, upstream: Upstream): Promise<TransferFile> {
  const tool = catalogTools().find((candidate) => candidate.source === call.source && candidate.operation.name === call.op);
  if (!tool || !tool.definition.annotations.readOnlyHint) throw new Error("This link points at nothing.");
  try {
    const file = fileOf(await runCatalogOperation(tool, call.args, upstream));
    if (!file) throw new Error("The site returned no file.");
    return { name: file.name, mimeType: file.mimeType, bytes: base64ToBytes(file.blob) };
  } catch (error) {
    throw asSignInError(tool.source, error, upstream) ?? error;
  }
}

function decodeAttachments(value: unknown): InlineFiles | string {
  if (!Array.isArray(value)) return "attachments must be a list of { name, content_base64 }.";
  const files = new Map<string, Uint8Array>();
  for (const entry of value) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    const content = typeof entry?.content_base64 === "string" ? entry.content_base64 : "";
    if (!name || /[\\/]/.test(name)) return `Attachment name ${JSON.stringify(name)} is not a plain file name.`;
    if (!content) return `Attachment ${name} has no content_base64.`;
    try {
      files.set(name, base64ToBytes(content));
    } catch {
      return `Attachment ${name} is not valid base64.`;
    }
  }
  return files;
}

// --- output -------------------------------------------------------------------------------------

/** Field names that hold prose somebody else wrote: posts, messages, feedback, descriptions. */
const PROSE_KEYS = new Set([
  "body",
  "content",
  "content_text",
  "text",
  "message",
  "message_text",
  "messages_text",
  "document",
  "comment",
  "comments",
  "snippet",
  "description",
  "feedback",
  "feedback_comments",
  "intro",
  "summary",
  "markdown",
]);

/** A source's answer as a tool result: files and Markdown as they are, data as JSON or as `write` has it. */
export function shapeOutput(output: unknown, write?: (data: unknown) => string): ToolResult {
  // Ed's read_* Operations return Markdown: posts and lessons other people wrote.
  if (typeof output === "string") {
    return { content: [{ type: "text", text: `${quoteSourceText(output)}\n${SOURCE_TEXT_LEGEND}` }] };
  }
  const file = asFile(output);
  if (file) return file;
  if (write) return { content: [{ type: "text", text: write(output) }] };
  const quoted = { count: 0 };
  const marked = quoteProse(output, quoted);
  const text = JSON.stringify(marked);
  return {
    content: [{ type: "text", text: quoted.count ? `${text}\n${SOURCE_TEXT_LEGEND}` : text }],
    ...(output && typeof output === "object" && !Array.isArray(output) ? { structuredContent: output as Record<string, unknown> } : {}),
  };
}

function quoteProse(value: unknown, quoted: { count: number }, key?: string): unknown {
  if (typeof value === "string") {
    if (key && PROSE_KEYS.has(key) && value.trim()) {
      quoted.count += 1;
      return quoteSourceText(value);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => quoteProse(entry, quoted, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, quoteProse(entry, quoted, name)]));
  }
  return value;
}

interface SourceFile {
  name: string;
  mimeType: string;
  blob: string;
  size: number;
  uri?: string;
}

/** Files come back as bytes (OnTrack) or base64 (Moodle). */
function fileOf(output: unknown): SourceFile | null {
  if (!output || typeof output !== "object") return null;
  const record = output as Record<string, unknown>;
  // OnTrack: { name, bytes: Uint8Array, content_type? }
  if (record.bytes instanceof Uint8Array && typeof record.name === "string") {
    const mimeType = typeof record.content_type === "string" ? record.content_type : record.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
    return { name: record.name, mimeType, blob: bytesToBase64(record.bytes), size: record.bytes.length };
  }
  // Moodle: { name, mimeType, bytes: number, uri, blob }
  if (typeof record.blob === "string" && typeof record.name === "string" && typeof record.mimeType === "string") {
    return {
      name: record.name,
      mimeType: record.mimeType,
      blob: record.blob,
      size: typeof record.bytes === "number" ? record.bytes : 0,
      ...(typeof record.uri === "string" ? { uri: record.uri } : {}),
    };
  }
  return null;
}

/** Sends a file as an MCP resource (or as text or an image). */
function asFile(output: unknown): ToolResult | null {
  const file = fileOf(output);
  if (!file) return null;
  const { name, mimeType, blob, size, uri } = file;
  const resourceUri = uri ?? `unicorn-file:///${encodeURIComponent(name)}`;
  const summary = { name, mimeType, bytes: size, uri: resourceUri };
  if (mimeType.startsWith("image/")) {
    return { content: [{ type: "image", data: blob, mimeType }, { type: "text", text: JSON.stringify(summary) }], structuredContent: summary };
  }
  if (mimeType.startsWith("text/") || mimeType === "application/json") {
    const text = new TextDecoder().decode(base64ToBytes(blob));
    return {
      content: [{ type: "text", text: `${JSON.stringify(summary)}\n${quoteSourceText(text)}\n${SOURCE_TEXT_LEGEND}` }],
      structuredContent: summary,
    };
  }
  return {
    content: [
      { type: "resource", resource: { uri: resourceUri, mimeType, blob } },
      { type: "text", text: JSON.stringify(summary) },
    ],
    structuredContent: summary,
  };
}

export function errorResult(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
