// What is running: Cloudflare's version metadata binding (CF_VERSION_METADATA), noted on each
// request so pages can show it without threading env through every renderer. Absent in tests and
// in a Worker deployed without the binding; callers then show nothing.

export interface BuildInfo {
  id: string;
  tag?: string;
  timestamp?: string;
}

let current: BuildInfo | null = null;

export function noteBuild(meta: BuildInfo | undefined | null): void {
  if (meta && typeof meta.id === "string" && meta.id) current = meta;
}

export function buildInfo(): BuildInfo | null {
  return current;
}

/** "Build 8d35681b · 10 Dec 2026", from the version's tag when it has one. */
export function buildLabel(info: BuildInfo | null = current): string {
  if (!info) return "";
  const name = info.tag?.trim() || info.id.slice(0, 8);
  const when = info.timestamp ? new Date(info.timestamp) : null;
  const date = when && !Number.isNaN(when.getTime())
    ? when.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : "";
  return date ? `Build ${name} · ${date}` : `Build ${name}`;
}

/** The short name of the running build ("8d35681b", or its tag) and when it went out, for a chip. */
export function buildChip(info: BuildInfo | null = current): { name: string; when: string } | null {
  if (!info) return null;
  const label = buildLabel(info);
  return { name: info.tag?.trim() || info.id.slice(0, 8), when: label.includes(" · ") ? label.split(" · ")[1] : "" };
}
