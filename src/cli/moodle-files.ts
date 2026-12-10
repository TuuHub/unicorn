import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

import { CliError } from "@bunizao/cli-kit/errors";

// The catalog's Moodle `submit` takes local paths; `moodle-cli/core` uploads bytes. This is the
// step between them on a CLI host, the same reading moodle-cli's own client does.

export interface LocalSubmission {
  activityId: number;
  files: string[];
  text?: string;
  textFile?: string;
  cwd?: string;
  final?: boolean;
  replace?: boolean;
  acceptStatement?: boolean;
  dryRun?: boolean;
  onProgress?: (message: string) => void;
}

export function resolveLocalPath(given: string, cwd = process.cwd()): string {
  return resolve(cwd, given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);
}

async function readLocalFiles(paths: readonly string[], cwd?: string): Promise<{ name: string; bytes: Uint8Array; path: string }[]> {
  const files = [];
  for (const given of paths) {
    const path = resolveLocalPath(given, cwd);
    const info = await stat(path).catch(() => null);
    if (!info) throw new CliError("usage", `File not found: ${given}`);
    if (!info.isFile()) throw new CliError("usage", `Not a file: ${given}`, "Zip a folder before uploading it.");
    files.push({ name: basename(path), bytes: new Uint8Array(await readFile(path)), path });
  }
  return files;
}

/** Plain text becomes paragraphs; only an .html file supplies HTML, as Moodle's editor expects. */
async function onlineText(request: Pick<LocalSubmission, "text" | "textFile">, cwd?: string): Promise<string | undefined> {
  if (request.text !== undefined && request.textFile !== undefined) throw new CliError("usage", "Use either --text or --text-file, not both.");
  let text = request.text;
  if (request.textFile !== undefined) {
    const [file] = await readLocalFiles([request.textFile], cwd);
    text = new TextDecoder().decode(file!.bytes);
    if (/\.html?$/iu.test(file!.name)) {
      if (!text.trim()) throw new CliError("usage", "Online text must not be empty.");
      return text;
    }
  }
  if (text === undefined) return undefined;
  if (!text.trim()) throw new CliError("usage", "Online text must not be empty.");
  const escaped = text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  return escaped.replace(/\r\n?/gu, "\n").split(/\n[ \t]*\n/gu).map((paragraph) => `<p>${paragraph.replace(/\n/gu, "<br>")}</p>`).join("\n");
}

export async function localSubmission(request: LocalSubmission, hostCwd?: string) {
  const { files, text, textFile, cwd, ...rest } = request;
  const base = cwd ?? hostCwd;
  const html = await onlineText({ ...(text === undefined ? {} : { text }), ...(textFile === undefined ? {} : { textFile }) }, base);
  return { ...rest, files: await readLocalFiles(files, base), ...(html === undefined ? {} : { text: html }) };
}
