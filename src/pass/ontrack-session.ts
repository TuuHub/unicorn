// OnTrack's sign-in inside unicorn (ADR-0069), shared by the hourly sync and the campus pass.
// ontrack/core's SessionKeeper holds the refresh cookie and renews it through Okta; its record is
// kept encrypted in the "ontrack" source credential row. OnTrack has no Okta login of its own:
// Monash signs every app in with one Okta account, so it uses the Worker's OKTA_* secrets or the
// login saved on the Moodle card.

import {
  createClock,
  HttpClient,
  OnTrackClient,
  OnTrackError,
  OnTrackService,
  SessionKeeper,
  type KeeperRecord,
  type OktaCredentials,
  type UploadReader,
} from "ontrack/core";
import { oktaLogin, type OktaEnv } from "../moodle-okta";
import type { SourceCredentialStore } from "../sources";

// Monash's OnTrack. Any Doubtfire site works; this is only the default.
export const ONTRACK_DEFAULT_URL = "https://ontrack.infotech.monash.edu";

export interface OnTrackSessionDeps {
  env: OktaEnv;
  credentials: SourceCredentialStore;
  timeZone: string;
  fetch?: typeof fetch;
}

export class OnTrackNotSetUp extends Error {
  constructor() {
    super("OnTrack is not set up.");
    this.name = "OnTrackNotSetUp";
  }
}

export async function ontrackOkta(deps: OnTrackSessionDeps): Promise<OktaCredentials | null> {
  const moodle = await deps.credentials.get("moodle");
  const login = oktaLogin(deps.env, moodle.status === "ok" ? moodle.fields : undefined);
  return login ? { username: login.username, password: login.password, totpSecret: login.totpSecret } : null;
}

export async function ontrackBaseUrl(credentials: SourceCredentialStore): Promise<string | null> {
  const lookup = await credentials.get("ontrack");
  if (lookup.status !== "ok") return null;
  return (lookup.fields.baseUrl?.trim() || ONTRACK_DEFAULT_URL).replace(/\/$/, "");
}

export function ontrackKeeper(deps: OnTrackSessionDeps, baseUrl: string, okta: OktaCredentials | null): SessionKeeper {
  const { credentials } = deps;
  return new SessionKeeper({
    baseUrl,
    okta,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    storage: {
      read: async () => {
        const lookup = await credentials.get("ontrack");
        const raw = lookup.status === "ok" ? lookup.fields.keeper : undefined;
        return raw ? (JSON.parse(raw) as KeeperRecord) : undefined;
      },
      write: async (record) => {
        const lookup = await credentials.get("ontrack");
        const fields = lookup.status === "ok" ? lookup.fields : {};
        await credentials.save("ontrack", { ...fields, baseUrl, keeper: JSON.stringify(record) });
      },
      // The hourly cycle renews ahead of expiry instead of a Durable Object alarm.
      setAlarm: async () => {},
    },
  });
}

/** A ready OnTrackService. Throws OnTrackNotSetUp, or ontrack's own auth error when signing in fails. */
export async function createOnTrackService(deps: OnTrackSessionDeps, files?: ReadonlyMap<string, Uint8Array>): Promise<OnTrackService> {
  const baseUrl = await ontrackBaseUrl(deps.credentials);
  if (!baseUrl) throw new OnTrackNotSetUp();
  const keeper = ontrackKeeper(deps, baseUrl, await ontrackOkta(deps));
  const kept = await keeper.credentials();
  const http = new HttpClient({
    baseUrl,
    credentials: kept,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    refresh: async (_signal, rejected) => keeper.credentials(rejected.accessToken),
  });
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: deps.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const clock = createClock(`${today}T${now.toISOString().slice(11)}`);
  const readUploads: UploadReader = async (paths, requirements) =>
    paths.map((name, index) => {
      const bytes = files?.get(name);
      const requirement = requirements[index];
      if (!bytes) throw new OnTrackError("usage", `No attachment named ${name} came with this call.`);
      if (!requirement) throw new OnTrackError("usage", `The task takes ${requirements.length} file(s); ${paths.length} were given.`);
      return {
        key: requirement.key,
        requirementName: requirement.name,
        requirementType: requirement.type,
        path: name,
        filename: name,
        contentType: contentTypeOf(name),
        bytes,
      };
    });
  return new OnTrackService({ current: { baseUrl, username: kept.username } }, new OnTrackClient(http), clock, readUploads);
}

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  txt: "text/plain",
  md: "text/markdown",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function contentTypeOf(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}
