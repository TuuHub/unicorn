import { CliError, ERROR_CODES, normalizeError, type ErrorCode } from "@bunizao/cli-kit/errors";
import { OperationInputError } from "@bunizao/cli-kit/operations";

// Each source core throws its own error classes. The CLI maps them onto the shared exit codes
// once, here, and rewrites a hint that names a sibling CLI into the unicorn command that does it.

export interface Candidate {
  source?: string;
  id?: number | string;
  name: string;
  detail?: string;
}

/** The reference matched more than one thing. Nothing ran; the caller picks one and runs again. */
export class AmbiguousError extends CliError {
  constructor(message: string, readonly candidates: readonly Candidate[], hint?: string) {
    super("usage", message, hint ?? "Run it again with one of the candidates.");
    this.name = "AmbiguousError";
  }
}

const KNOWN = new Set<string>(ERROR_CODES);

const ONTRACK_CATEGORIES: Record<string, ErrorCode> = {
  usage: "usage",
  config: "config",
  auth: "auth",
  not_found: "not_found",
  upstream_api: "upstream",
  upstream_contract: "upstream",
  network: "network",
  cancellation: "cancelled",
};

const SIGN_IN: Record<string, string> = { moodle: "moodle", edstem: "ed", ed: "ed", ontrack: "ontrack" };

/** `ontrack auth login` is `unicorn auth login ontrack` here; other sibling commands gain the namespace. */
export function rewriteHint(hint: string | undefined): string | undefined {
  if (!hint) return undefined;
  return hint
    .replace(/`(moodle|edstem|ontrack) auth login[^`]*`/g, (_all, bin: string) => `\`unicorn auth login ${SIGN_IN[bin]}\``)
    .replace(/`(moodle|edstem|ontrack) (courses|units)( list)?`/g, "`unicorn units`")
    .replace(/`(moodle|ontrack) /g, "`unicorn $1 ")
    .replace(/`edstem /g, "`unicorn ed ");
}

export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof OperationInputError) return new CliError("usage", error.message);
  if (error && typeof error === "object") {
    const candidate = error as { name?: string; code?: unknown; kind?: unknown; category?: unknown; message?: string; hint?: unknown; candidates?: unknown };
    const message = rewriteHint(candidate.message ?? String(error)) ?? "";
    const hint = rewriteHint(typeof candidate.hint === "string" ? candidate.hint : undefined);
    if (candidate.name === "ReferenceError" && Array.isArray(candidate.candidates)) {
      const candidates = (candidate.candidates as { id?: number; name?: string; code?: string; type?: string }[])
        .filter((entry) => typeof entry.name === "string")
        .map((entry) => ({ source: "moodle", ...(entry.id === undefined ? {} : { id: entry.id }), name: entry.name!, ...(entry.type ?? entry.code ? { detail: (entry.type ?? entry.code)! } : {}) }));
      if (candidate.code === "ambiguous") return new AmbiguousError(message, candidates);
      return new CliError("not_found", message, hint);
    }
    if (candidate.name === "EdAuthExpiredError" || candidate.kind === "auth_expired") return new CliError("auth", message, "Run `unicorn auth login ed` with a fresh token.");
    if (candidate.name === "EdCourseNotFoundError") return new CliError("not_found", message);
    if (candidate.name === "EdInputError") return new CliError("usage", message);
    if (candidate.kind === "network") return new CliError("network", message);
    if (candidate.name === "EdApiError") return new CliError("upstream", message);
    if (candidate.name === "AuthError") return new CliError("auth", message, hint);
    if (typeof candidate.category === "string" && ONTRACK_CATEGORIES[candidate.category]) return new CliError(ONTRACK_CATEGORIES[candidate.category]!, message, hint);
    if (typeof candidate.code === "string" && KNOWN.has(candidate.code)) return new CliError(candidate.code as ErrorCode, message, hint);
    if (typeof candidate.code === "string" && /NOT_FOUND/.test(candidate.code)) return new CliError("not_found", message, hint);
    if (typeof candidate.code === "string" && /UNAVAILABLE|UNSUPPORTED/.test(candidate.code)) return new CliError("upstream", message, hint);
    if (candidate.name === "TypeError" && /fetch failed/i.test(message)) return new CliError("network", "The network request failed.");
  }
  return normalizeError(error);
}
