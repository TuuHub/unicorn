// The text of a document (ADR-0070), so that an agent can read a brief without downloading it. A
// chat app has no computer that could open a link, and Claude Code asks for permission first.
//
// Cloudflare's converter does the work outside the Worker, so a long PDF doesn't use up the
// Worker's own CPU time. It costs nothing for documents: pictures inside them, which would run a
// model, are left out. The answer says so and links to the file.

import { base64ToBytes, type ToolResult } from "./catalog-tools";

export interface SourceDocument {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

/** The document's text, or null when there is none to be had. */
export type ReadText = (file: SourceDocument) => Promise<string | null>;

/** Larger files are only linked: decoding one would take most of a Worker's 128 MB. */
const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024;
const CONVERT_MS = 25_000;
/** One answer's share of a long document, under Claude Code's limit of 25,000 tokens a result. */
export const TEXT_PART_CHARS = 40_000;

const DOCUMENT_NAME = /\.(pdf|docx|xlsx|xlsm|xls|odt|ods)$/i;

export function workersAiText(ai: Pick<Ai, "toMarkdown">): ReadText {
  return async ({ name, mimeType, bytes }) => {
    const converted = await ai.toMarkdown(
      { name, blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }) },
      { conversionOptions: { pdf: { metadata: false, images: { convert: false } }, docx: { images: { convert: false } } } },
    );
    if (converted.format === "error") throw new Error(converted.error);
    return converted.data;
  };
}

/** The text of the file a read returned, or null: not a document, too large, empty (a scan) or unreadable. */
export async function documentText(result: ToolResult, file: { name: string; mimeType: string; bytes: number }, read: ReadText | undefined): Promise<string | null> {
  const blob = (result.content[0]?.resource as { blob?: unknown } | undefined)?.blob;
  if (!read || typeof blob !== "string" || file.bytes > MAX_DOCUMENT_BYTES) return null;
  // Sites often send application/octet-stream, and the converter goes by the type and the name.
  const pdf = /\.pdf$/i.test(file.name) || file.mimeType === "application/pdf";
  if (!pdf && !DOCUMENT_NAME.test(file.name)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await Promise.race([
      read({ name: pdf && !/\.pdf$/i.test(file.name) ? `${file.name}.pdf` : file.name, mimeType: pdf ? "application/pdf" : file.mimeType, bytes: base64ToBytes(blob) }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CONVERT_MS);
      }),
    ]);
    // Page headings alone mean a scan: there is nothing to read in the text.
    return text && text.replace(/^#+ .*$/gm, "").trim() ? text.trim() : null;
  } catch (error) {
    console.warn(`No text from a ${pdf ? "PDF" : "document"}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One part of a long text, cut at a line end where there is one nearby. */
export function textPart(text: string, from: number): { part: string; from: number; to: number; total: number } {
  const start = Math.min(Math.max(0, Math.trunc(from) || 0), text.length);
  let end = Math.min(start + TEXT_PART_CHARS, text.length);
  if (end < text.length) {
    const line = text.lastIndexOf("\n", end);
    if (line > start + TEXT_PART_CHARS / 2) end = line + 1;
  }
  return { part: text.slice(start, end), from: start, to: end, total: text.length };
}
