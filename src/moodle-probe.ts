// The sesskey every Moodle call needs, read from a signed-in page.

export class MoodleProbeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MoodleProbeError";
  }
}

export function parseSesskey(html: string): string {
  const patterns = [
    /"sesskey"\s*:\s*"([^"]+)"/,
    /\bsesskey\s*:\s*'([^']+)'/,
    /name=["']sesskey["'][^>]*value=["']([^"']+)["']/i,
    /value=["']([^"']+)["'][^>]*name=["']sesskey["']/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      return match[1];
    }
  }

  throw new MoodleProbeError("sesskey_missing", "Authenticated dashboard did not contain a sesskey.");
}
