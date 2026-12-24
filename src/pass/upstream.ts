// Live access to the three campus sources for the campus pass (ADR-0069): one context per source,
// built from the sign-ins unicorn already keeps, for the sources' own Operation catalogs to run on.
//
// Each source signs in the way its own Worker does: Moodle with the stored MoodleSession (renewed
// through Okta when Moodle drops it), Ed with its API token, OnTrack with a refresh cookie kept by
// ontrack/core's SessionKeeper and renewed through the same Okta login as Moodle. Nothing here
// re-implements a source: the catalogs and their handlers come from moodle-cli, edstem-cli and
// ontrack.
//
// When a source cannot be reached because its sign-in is missing or has lapsed, the call fails
// with a SourceSignInError that names the source and the panel page that fixes it, never with an
// empty result.

import { EdApiError, EdClient } from "edstem-cli/core";
import { createMoodleClientCore, createMoodleGateway, MoodleClientCoreApiError, MoodleGatewayError, type MoodleClientCore, type MoodleGateway } from "moodle-cli/core";
import { OnTrackError, type OnTrackService } from "ontrack/core";
import { oktaLogin, renewMoodleSession, type OktaEnv } from "../moodle-okta";
import { parseSesskey } from "../moodle-probe";
import { createOnTrackService, OnTrackNotSetUp } from "./ontrack-session";
import { resolveEdCredentials, resolveMoodleCredentials, type SourceCredentialStore, type SourceEnv } from "../sources";
import type { ReadText } from "./file-text";
import type { KeptLists } from "./lists";
import type { Transfers } from "./transfers";

export type PassSource = "moodle" | "ed" | "ontrack";

export const PASS_SOURCES: readonly PassSource[] = ["moodle", "ed", "ontrack"];

export const PASS_SOURCE_LABEL: Record<PassSource, string> = { moodle: "Moodle", ed: "Ed", ontrack: "OnTrack" };

export type SignInProblem = "not_set_up" | "expired" | "blocked";

/** A source cannot be reached until the student signs in again on the panel. */
export class SourceSignInError extends Error {
  /** What is wrong and what the student can do about it. */
  readonly remedy: string;

  constructor(
    readonly source: PassSource,
    readonly problem: SignInProblem,
    readonly signInUrl: string,
    detail?: string,
  ) {
    const remedy = signInRemedy(source, problem, signInUrl, detail);
    super(`${remedy} Nothing was read from ${PASS_SOURCE_LABEL[source]}.`);
    this.name = "SourceSignInError";
    this.remedy = remedy;
  }
}

function signInRemedy(source: PassSource, problem: SignInProblem, url: string, detail?: string): string {
  const label = PASS_SOURCE_LABEL[source];
  const what =
    problem === "not_set_up"
      ? `${label} is not signed in on unicorn yet.`
      : problem === "expired"
        ? `${label}'s sign-in has expired and unicorn could not renew it.`
        : `${label}'s sign-in is stopped${detail ? `: ${detail}` : "."}`;
  return `${what} Ask the student to sign in${problem === "not_set_up" ? "" : " again"} at ${url}.`;
}

/** The files of a cloud submit, by name: fetched from their upload links, or carried inline. */
export type InlineFiles = ReadonlyMap<string, Uint8Array>;

export interface UpstreamEnv extends SourceEnv, OktaEnv {}

export interface UpstreamDeps {
  env: UpstreamEnv;
  credentials: SourceCredentialStore;
  /** The panel origin, for sign-in links. */
  origin: string;
  timeZone: string;
  fetch?: typeof fetch;
  /** One-time file links (transfers.ts); absent in the offline evals. */
  transfers?: Transfers;
  /** Lists read from the sites in the last hour (lists.ts); absent where every read must be live. */
  lists?: KeptLists;
  /** Reads the text out of a PDF, Word or Excel file (file-text.ts); absent without the AI binding. */
  readText?: ReadText;
  /** Ready-made contexts, for the offline evals that run the pass over fake sources. */
  contexts?: {
    moodle?: (files?: InlineFiles) => Promise<MoodleGateway>;
    ed?: () => Promise<EdClient>;
    ontrack?: (files?: InlineFiles) => Promise<OnTrackService>;
  };
}

/**
 * The Moodle client of the last request. It holds the session key and the units' contents for a
 * minute, which otherwise cost every page one or two more round trips. Its key has the session, so
 * a new sign-in gets a new client; its own writes clear what it holds. Sharing one between
 * requests is safe because they all run in one object (Scheduler, index.ts).
 */
let kept: { key: string; core: MoodleClientCore } | null = null;

/** Builds the context each catalog runs on. One instance per MCP request. */
export class Upstream {
  private readonly fetcher: typeof fetch;

  constructor(private readonly deps: UpstreamDeps) {
    this.fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
  }

  get timeZone(): string {
    return this.deps.timeZone;
  }

  get transfers(): Transfers | undefined {
    return this.deps.transfers;
  }

  get lists(): KeptLists | undefined {
    return this.deps.lists;
  }

  get readText(): ReadText | undefined {
    return this.deps.readText;
  }

  /** Moodle's address, once something was read from it. */
  moodleUrl?: string;

  signInUrl(source: PassSource): string {
    return new URL(`/panel/connect/#${source}`, this.deps.origin).toString();
  }

  fail(source: PassSource, problem: SignInProblem, detail?: string): SourceSignInError {
    return new SourceSignInError(source, problem, this.signInUrl(source), detail);
  }

  // --- Moodle ---------------------------------------------------------------------------------

  async moodle(files?: InlineFiles): Promise<MoodleGateway> {
    if (this.deps.contexts?.moodle) return this.deps.contexts.moodle(files);
    const lookup = await this.deps.credentials.get("moodle");
    const options = resolveMoodleCredentials(this.deps.env, lookup);
    if (!options) throw this.fail("moodle", "not_set_up");
    const baseUrl = options.baseUrl.replace(/\/$/, "");
    const stored = lookup.status === "ok" ? lookup.fields : undefined;
    this.moodleUrl = baseUrl;
    const canRenew = Boolean(oktaLogin(this.deps.env, stored));
    let cookie = options.session ? { name: options.cookieName || "MoodleSession", value: options.session } : null;
    if (!cookie) {
      cookie = await this.renewMoodle(baseUrl);
      if (!cookie) throw this.fail("moodle", "not_set_up");
    }
    const key = JSON.stringify([baseUrl, cookie, canRenew]);
    // A test's own fetch is not to be mixed up with another's.
    if (kept?.key !== key || this.deps.fetch) kept = { key, core: this.moodleCore(baseUrl, cookie, canRenew) };
    const core = kept.core;
    const gateway = createMoodleGateway(core);
    // The Worker has no files of its own: a cloud submit carries them inline, and `files` names them.
    return {
      ...gateway,
      submitAssignment: async (request) => {
        const missing = request.files.filter((name) => !files?.has(name));
        if (missing.length) throw new MoodleGatewayError("MOODLE_FILE_NOT_FOUND", `No attachment named ${missing.join(", ")} came with this call.`);
        if (request.textFile) throw new MoodleGatewayError("MOODLE_TOOL_UNAVAILABLE", "text_file needs a local file; pass the text itself as text.");
        return core.submitAssignment({
          activityId: request.activityId,
          files: request.files.map((name) => ({ name, bytes: files!.get(name)! })),
          ...(request.text !== undefined ? { text: request.text } : {}),
          final: Boolean(request.final),
          replace: Boolean(request.replace),
          acceptStatement: Boolean(request.acceptStatement),
          dryRun: Boolean(request.dryRun),
        });
      },
    };
  }

  private moodleCore(baseUrl: string, cookie: { name: string; value: string }, canRenew: boolean): MoodleClientCore {
    return createMoodleClientCore(baseUrl, {
      cookie,
      fetchImpl: this.fetcher,
      ...(canRenew
        ? {
            onLoginRequired: async () => {
              const renewed = await this.renewMoodle(baseUrl);
              if (!renewed) throw new MoodleClientCoreApiError("No usable Moodle session could be recovered.", "servicerequireslogin");
              return { cookie: renewed, pageContext: await moodlePageContext(baseUrl, renewed, this.fetcher) };
            },
          }
        : {}),
    });
  }

  private async renewMoodle(baseUrl: string): Promise<{ name: string; value: string } | null> {
    try {
      return await renewMoodleSession({ baseUrl, env: this.deps.env, credentials: this.deps.credentials, fetch: this.fetcher });
    } catch (error) {
      throw this.fail("moodle", "blocked", error instanceof Error ? error.message : undefined);
    }
  }

  // --- Ed -------------------------------------------------------------------------------------

  async ed(): Promise<EdClient> {
    if (this.deps.contexts?.ed) return this.deps.contexts.ed();
    const options = resolveEdCredentials(this.deps.env, await this.deps.credentials.get("ed"));
    if (!options) throw this.fail("ed", "not_set_up");
    return new EdClient({ token: options.token, apiBaseUrl: options.apiBaseUrl, fetch: this.fetcher, maxRetries: 1 });
  }

  // --- OnTrack --------------------------------------------------------------------------------

  async ontrack(files?: InlineFiles): Promise<OnTrackService> {
    if (this.deps.contexts?.ontrack) return this.deps.contexts.ontrack(files);
    try {
      return await createOnTrackService(
        { env: this.deps.env, credentials: this.deps.credentials, timeZone: this.deps.timeZone, fetch: this.fetcher },
        files,
      );
    } catch (error) {
      if (error instanceof OnTrackNotSetUp) throw this.fail("ontrack", "not_set_up");
      throw this.fail("ontrack", "expired", error instanceof Error ? error.message : undefined);
    }
  }
}

/** Translates a source's own sign-in failure into the one error every tool returns. */
export function asSignInError(source: PassSource, error: unknown, upstream: Upstream): SourceSignInError | null {
  if (error instanceof SourceSignInError) return error;
  if (source === "moodle") {
    const code = (error as { code?: unknown })?.code;
    if (error instanceof MoodleClientCoreApiError && (code === "servicerequireslogin" || code === "requireloginerror" || code === "invalidsesskey")) {
      return upstream.fail("moodle", "expired");
    }
    if (error instanceof MoodleGatewayError && error.code === "auth") return upstream.fail("moodle", "expired");
  }
  if (source === "ed" && error instanceof EdApiError && error.kind === "auth_expired") return upstream.fail("ed", "expired");
  if (source === "ontrack" && error instanceof OnTrackError && error.category === "auth") return upstream.fail("ontrack", "expired", error.message);
  return null;
}

async function moodlePageContext(baseUrl: string, cookie: { name: string; value: string }, fetcher: typeof fetch) {
  const response = await fetcher(`${baseUrl}/my/`, { headers: { cookie: `${cookie.name}=${cookie.value}` }, redirect: "manual" });
  const html = await response.text();
  const userid = Number(/"userId"\s*:\s*(\d+)/.exec(html)?.[1] ?? /data-user-id="(\d+)"/.exec(html)?.[1] ?? 0);
  return {
    sesskey: parseSesskey(html),
    user_info: { userid, username: "", fullname: "", sitename: "", siteurl: baseUrl, lang: "" },
  };
}
