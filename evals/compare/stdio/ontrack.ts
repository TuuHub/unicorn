// The OnTrack MCP server as ontrack-cli's Worker builds it (src/worker/index.ts), over a fake API.
import "./date-shim";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { OnTrackService } from "@ontrack-src/application-core.ts";
import { HttpClient } from "@ontrack-src/http.ts";
import { OnTrackClient } from "@ontrack-src/ontrack.ts";
import { createClock } from "@ontrack-src/time.ts";
import { createOnTrackMcpServer } from "@ontrack-src/worker/tools.ts";
import { fakeOnTrackFetch, ONTRACK_BASE } from "../fake-ontrack";
import { at, isExpired, traceTransport, world } from "./common";

const expired = isExpired("ontrack");
const fetcher = fakeOnTrackFetch(world, { at, expired });
const username = "srivera";
const server = createOnTrackMcpServer({
  version: "eval",
  service: async () =>
    new OnTrackService(
      { current: { baseUrl: ONTRACK_BASE, username } },
      new OnTrackClient(new HttpClient({ baseUrl: ONTRACK_BASE, credentials: { username, accessToken: "eval-token" }, fetch: fetcher })),
      createClock(),
    ),
  status: async () => ({
    username,
    access_token_expiry: expired() ? new Date(Date.now() - 3_600_000).toISOString() : new Date(Date.now() + 3_600_000).toISOString(),
    refresh_expires_at: expired() ? new Date(Date.now() - 3_600_000).toISOString() : new Date(Date.now() + 7 * 86_400_000).toISOString(),
    okta: false,
    okta_blocked: null,
    okta_next_attempt_at: null,
    next_alarm_at: null,
  }),
});
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("ontrack", transport as never);
