import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { CliError } from "@bunizao/cli-kit/errors";

// An Operation whose result is a file returns bytes. A CLI host writes them to disk and prints
// where they went; it never prints the bytes, and never replaces a file without being told to.

export interface FileBytes {
  name: string;
  bytes: Uint8Array;
  mimeType?: string;
}

export interface SavedFile {
  saved: string;
  name: string;
  bytes: number;
  mimeType?: string;
}

/** `{ name, bytes: Uint8Array }` (OnTrack) or `{ name, blob: base64 }` (Moodle), else undefined. */
export function fileFromResult(result: unknown): FileBytes | undefined {
  if (!result || typeof result !== "object") return undefined;
  const file = result as { name?: unknown; bytes?: unknown; blob?: unknown; mimeType?: unknown; content_type?: unknown };
  if (typeof file.name !== "string") return undefined;
  const bytes = file.bytes instanceof Uint8Array ? file.bytes : typeof file.blob === "string" ? new Uint8Array(Buffer.from(file.blob, "base64")) : undefined;
  if (!bytes) return undefined;
  const mimeType = typeof file.mimeType === "string" ? file.mimeType : typeof file.content_type === "string" ? file.content_type : undefined;
  return { name: file.name, bytes, ...(mimeType ? { mimeType } : {}) };
}

export function safeName(name: string): string {
  return basename(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_") || "download";
}

export async function saveFile(file: FileBytes, dir: string, options: { force?: boolean } = {}): Promise<SavedFile> {
  const name = safeName(file.name);
  const path = resolve(join(dir, name));
  if (!options.force && (await stat(path).catch(() => undefined))) {
    throw new CliError("usage", `${path} already exists.`, "Pass --force to replace it, or --to another folder.");
  }
  await mkdir(dir, { recursive: true });
  await writeFile(path, file.bytes);
  return { saved: path, name, bytes: file.bytes.byteLength, ...(file.mimeType ? { mimeType: file.mimeType } : {}) };
}

/** Save `{ name, bytes | blob }` to `dir`; undefined when the result is not a file. */
export async function saveFileResult(result: unknown, dir: string, options: { force?: boolean } = {}): Promise<SavedFile | undefined> {
  const file = fileFromResult(result);
  return file ? saveFile(file, dir, options) : undefined;
}

export function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
