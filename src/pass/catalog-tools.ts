// The three sources' Operation catalogs as MCP tools on one server (ADR-0070). Each Operation keeps
// its own schema, prose and handler; unicorn adds a prefix (`moodle_due`, `ed_list_threads`,
// `ontrack_tasks`), the context it runs on, the one sign-in error, and quotes around text other
// people wrote (ADR-0066). Writes are exposed too, behind each source's own safeguards: Moodle's
// submit plans unless dry_run is false, and every destructive Operation carries destructiveHint so
// the host asks the student before it runs.
//
// Two Operations need local files in their CLI, the submits. In the Worker they take the files
// inline instead (`attachments`, base64), and keep the rest of their input as it is.

import { runOperation, toolDefinition, type Catalog, type Operation, type ToolDefinition } from "@bunizao/cli-kit/operations";
import { edCatalog } from "edstem-cli/core";
import { moodleCatalog } from "moodle-cli/core";
import { ontrackCatalog } from "ontrack/core";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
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
  const { attachments, ...input } = args;
  let files: InlineFiles | undefined;
  if (attachments !== undefined) {
    const decoded = decodeAttachments(attachments);
    if (typeof decoded === "string") return errorResult(decoded);
    files = decoded;
  }
  try {
    const context =
      tool.source === "moodle" ? await upstream.moodle(files) : tool.source === "ed" ? await upstream.ed() : await upstream.ontrack(files);
    const output = await runOperation(tool.operation, context, input);
    return shapeOutput(output);
  } catch (error) {
    const signIn = asSignInError(tool.source, error, upstream);
    if (signIn) {
      return {
        isError: true,
        content: [{ type: "text", text: signIn.message }],
        structuredContent: { error: { code: "SOURCE_SIGN_IN", source: signIn.source, problem: signIn.problem, signInUrl: signIn.signInUrl } },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return errorResult(`${PASS_SOURCE_LABEL[tool.source]}: ${message}`);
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
  "messages_text",
  "document",
  "comment",
  "snippet",
  "description",
  "feedback",
  "feedback_comments",
  "intro",
  "summary",
  "markdown",
]);

export function shapeOutput(output: unknown): ToolResult {
  // Ed's read_* Operations return Markdown: posts and lessons other people wrote.
  if (typeof output === "string") {
    return { content: [{ type: "text", text: `${quoteSourceText(output)}\n${SOURCE_TEXT_LEGEND}` }] };
  }
  const file = asFile(output);
  if (file) return file;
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

/** Files come back as bytes (OnTrack) or base64 (Moodle): send them as MCP resources. */
function asFile(output: unknown): ToolResult | null {
  if (!output || typeof output !== "object") return null;
  const record = output as Record<string, unknown>;
  // OnTrack: { name, bytes: Uint8Array, content_type? }
  if (record.bytes instanceof Uint8Array && typeof record.name === "string") {
    const mimeType = typeof record.content_type === "string" ? record.content_type : record.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
    return fileResult(record.name, mimeType, bytesToBase64(record.bytes), record.bytes.length);
  }
  // Moodle: { name, mimeType, bytes: number, uri, blob }
  if (typeof record.blob === "string" && typeof record.name === "string" && typeof record.mimeType === "string") {
    return fileResult(record.name, record.mimeType, record.blob, typeof record.bytes === "number" ? record.bytes : 0, typeof record.uri === "string" ? record.uri : undefined);
  }
  return null;
}

function fileResult(name: string, mimeType: string, blob: string, size: number, uri?: string): ToolResult {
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
