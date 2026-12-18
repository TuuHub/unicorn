// unicorn's campus pass (src/pass/) over stdio for arms P and T: the same server the Worker serves
// at /mcp, run over the fake Moodle, Ed and OnTrack, on a copy of the trial's unicorn database so
// `changes` and `file` read what the daily sync saw. The catalogs and gateways are the npm packages
// the Worker ships with; only moodle-cli's todo parser and forum search come from the sibling
// checkout, as the Moodle arm's port takes them.
//
// Env: COMPARE_DB (required), COMPARE_AT, COMPARE_EXPIRED, PASS_SHAPE (tree | catalog),
// UNICORN_EVAL_TRACE.
import "./date-shim";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { searchForumContent } from "@moodle-src/moodle-forum-search-core.ts";
import { parseTodoItems } from "@moodle-src/parsers.ts";
import { EdClient } from "edstem-cli/core";
import { createMoodleGateway, MoodleClientCoreApiError, MoodleGatewayError } from "moodle-cli/core";
import { createClock, HttpClient, OnTrackClient, OnTrackService } from "ontrack/core";
import { createPassServer } from "../../../src/pass/server";
import { D1SourceCredentialStore } from "../../../src/sources";
import { openMigratedFileDb } from "../../support/world";
import { ED_API, fakeEdFetch } from "../fake-ed";
import { fakeMoodlePort } from "../fake-moodle";
import { fakeOnTrackFetch, ONTRACK_BASE } from "../fake-ontrack";
import { at, isExpired, traceTransport, world } from "./common";

const dbPath = process.env.COMPARE_DB;
if (!dbPath) throw new Error("pass-stdio: COMPARE_DB is required");
const now = new Date(at());
const { db } = await openMigratedFileDb(dbPath, false);

const moodleExpired = isExpired("moodle");
const port = fakeMoodlePort(world, { at, expired: moodleExpired }, { ApiError: MoodleClientCoreApiError as never, parseTodoItems: parseTodoItems as never, searchForumContent: searchForumContent as never });
const ed = new EdClient({ token: "eval-token", apiBaseUrl: ED_API, fetch: fakeEdFetch(world, { at, expired: isExpired("edstem") }) });
const ontrackFetch = fakeOnTrackFetch(world, { at, expired: isExpired("ontrack") });

const server = createPassServer({
  db,
  env: {},
  credentials: new D1SourceCredentialStore(db, "eval-admin-token-eval-admin-0001"),
  origin: "https://unicorn.example",
  timeZone: "Australia/Melbourne",
  disabledSources: [],
  configuredSources: ["moodle", "ed", "ontrack"],
  caller: { actor: "eval", via: "stdio" },
  now: () => now,
  shape: process.env.PASS_SHAPE === "catalog" ? "catalog" : "tree",
  contexts: {
    moodle: async () => {
      if (moodleExpired()) throw new MoodleGatewayError("auth", "No Moodle session is signed in.");
      return createMoodleGateway(port as never);
    },
    ed: async () => ed,
    ontrack: async () =>
      new OnTrackService(
        { current: { baseUrl: ONTRACK_BASE, username: "srivera" } } as never,
        new OnTrackClient(new HttpClient({ baseUrl: ONTRACK_BASE, credentials: { username: "srivera", accessToken: "eval-token" }, fetch: ontrackFetch } as never)),
        createClock(),
      ),
  },
});
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("unicorn", transport as never);
