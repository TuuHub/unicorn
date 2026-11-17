// Throwaway spike (see SPIKE-0002): can a free-plan Durable Object run a real
// Pi resident turn on a ChatGPT subscription via Codex OAuth?
// Front Worker only authenticates and forwards; all work happens in the DO.

import type { Api, Model } from "@earendil-works/pi-ai";
import { stream as codexStream } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { PiResidentAgent, type AgentConversationStore } from "../../../src/agent/resident-agent";
import type { PiModelRuntime } from "../../../src/agent/pi-model";
import type { AgentToolRepository } from "../../../src/agent/tools";
import type { AgentJob, JobStore } from "../../../src/jobs/daily-digest";
import type { ItemEvent, StoredItem } from "../../../src/kernel/types";
import type { UpcomingItem } from "../../../src/mcp/server";

interface Env {
  SPIKE: DurableObjectNamespace;
  SPIKE_TOKEN: string;
}

const AUTH = "https://auth.openai.com";
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODEX_BASE_URL = "https://chatgpt.com/backend-api";

interface Credential {
  access: string;
  refresh: string;
  expires: number;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`) {
      return new Response("unauthorized", { status: 401 });
    }
    return env.SPIKE.get(env.SPIKE.idFromName("singleton")).fetch(request);
  },
};

export class CodexSpike {
  constructor(
    private readonly state: DurableObjectState,
    _env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    try {
      if (request.method === "POST" && path === "/login/start") return await this.loginStart();
      if (request.method === "POST" && path === "/login/poll") return await this.loginPoll();
      if (request.method === "POST" && path === "/turn") return await this.turn(await request.json());
      if (request.method === "GET" && path === "/probe") return await probe();
      if (request.method === "GET" && path === "/status") {
        const credential = await this.state.storage.get<Credential>("credential");
        return Response.json({ loggedIn: Boolean(credential), expires: credential?.expires ?? null });
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  }

  private async loginStart(): Promise<Response> {
    const response = await fetch(`${AUTH}/api/accounts/deviceauth/usercode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLIENT_ID }),
    });
    const text = await response.text();
    if (!response.ok) return Response.json({ step: "usercode", status: response.status, body: text }, { status: 502 });
    const json = JSON.parse(text) as { device_auth_id: string; user_code: string; interval: string | number };
    await this.state.storage.put("device", { deviceAuthId: json.device_auth_id, userCode: json.user_code });
    return Response.json({ userCode: json.user_code, verificationUri: `${AUTH}/codex/device`, interval: json.interval });
  }

  private async loginPoll(): Promise<Response> {
    const device = await this.state.storage.get<{ deviceAuthId: string; userCode: string }>("device");
    if (!device) return Response.json({ error: "no_device_flow" }, { status: 400 });
    const response = await fetch(`${AUTH}/api/accounts/deviceauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_auth_id: device.deviceAuthId, user_code: device.userCode }),
    });
    if (response.status === 403 || response.status === 404) return Response.json({ status: "pending" });
    const text = await response.text();
    if (!response.ok) return Response.json({ status: "failed", httpStatus: response.status, body: text });
    const code = JSON.parse(text) as { authorization_code: string; code_verifier: string };
    const credential = await tokenRequest({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: code.authorization_code,
      code_verifier: code.code_verifier,
      redirect_uri: `${AUTH}/deviceauth/callback`,
    });
    await this.state.storage.put("credential", credential);
    await this.state.storage.delete("device");
    return Response.json({ status: "complete", expires: credential.expires });
  }

  private async turn(input: { message?: string; model?: string; forceRefresh?: boolean }): Promise<Response> {
    const started = Date.now();
    let subrequests = 0;
    let credential = await this.state.storage.get<Credential>("credential");
    if (!credential) return Response.json({ error: "not_logged_in" }, { status: 400 });
    let refreshed = false;
    if (input.forceRefresh || credential.expires - Date.now() < 5 * 60_000) {
      subrequests += 1;
      credential = await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: credential.refresh,
        client_id: CLIENT_ID,
      });
      await this.state.storage.put("credential", credential);
      refreshed = true;
    }

    const countingFetch: typeof fetch = (resource, init) => {
      subrequests += 1;
      return fetch(resource, init);
    };
    const modelId = input.model ?? "gpt-5.4-mini";
    const runtime: PiModelRuntime = {
      resolve: (id) => {
        const model: Model<Api> = {
          id,
          name: id,
          api: "openai-codex-responses",
          provider: "openai-codex",
          baseUrl: CODEX_BASE_URL,
          reasoning: true,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 272_000,
          maxTokens: 128_000,
        };
        return {
          model,
          stream: (resolved, context, options) =>
            codexStream(resolved as Model<"openai-codex-responses">, context, {
              ...options,
              apiKey: credential!.access,
              transport: "sse",
              fetch: countingFetch,
              timeoutMs: 60_000,
            }),
        };
      },
    };

    const agent = new PiResidentAgent({
      conversations: memoryConversations(),
      jobs: enabledJob(modelId),
      repository: fixtureRepository(),
      runtime,
      maxOutputTokens: 1_500,
      timeoutMs: 90_000,
    });
    const result = await agent.run({
      conversationId: "spike",
      message:
        input.message ??
        "What is due in the next two weeks, what changed recently, and did the last sync succeed? Be brief.",
    });
    return Response.json({ ...result, model: modelId, refreshed, subrequests, wallMs: Date.now() - started });
  }
}

// Unauthenticated calls: a JSON 401/400 means the endpoint is reachable from
// Cloudflare egress; an HTML block page means the IP range is refused.
async function probe(): Promise<Response> {
  const targets: Array<[string, string]> = [
    ["codex", `${CODEX_BASE_URL}/codex/responses`],
    ["anthropic", "https://api.anthropic.com/v1/messages"],
    ["copilot", "https://api.githubcopilot.com/chat/completions"],
    ["openai-api", "https://api.openai.com/v1/responses"],
  ];
  const results = await Promise.all(
    targets.map(async ([name, url]) => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const text = await response.text();
      return { name, status: response.status, html: text.trimStart().startsWith("<"), head: text.slice(0, 120) };
    }),
  );
  return Response.json(results);
}

async function tokenRequest(params: Record<string, string>): Promise<Credential> {
  const response = await fetch(`${AUTH}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`token ${params.grant_type} failed (${response.status}): ${text.slice(0, 300)}`);
  const json = JSON.parse(text) as { access_token: string; refresh_token: string; expires_in: number };
  return { access: json.access_token, refresh: json.refresh_token, expires: Date.now() + json.expires_in * 1000 };
}

function memoryConversations(): AgentConversationStore {
  return {
    loadMessages: async () => [],
    getTurnResult: async () => null,
    commitTurn: async () => {},
    reset: async () => {},
  };
}

function enabledJob(model: string): JobStore {
  const job: AgentJob = {
    id: "resident-agent",
    enabled: true,
    model,
    monthlyTokenCap: 10_000_000,
    scheduleHourUtc: 0,
    credentialPreference: "byok",
    currentMonthUsage: 0,
    projectedMonthlyTokens: 0,
    lastRunAt: null,
  };
  return {
    get: async () => job,
    getMonthlyUsage: async () => 0,
    recordRun: async () => {},
    setEnabled: async () => {},
  };
}

// Realistic-sized fixtures so tool results cost what production ones would.
function fixtureRepository(): AgentToolRepository {
  const now = Date.now();
  const day = 86_400_000;
  const units = ["FIT2086", "FIT2094", "FIT3171", "MAT1830"];
  const items: StoredItem[] = Array.from({ length: 40 }, (_, i) => {
    const unit = units[i % units.length];
    const due = new Date(now + ((i % 20) - 3) * day).toISOString();
    return {
      id: `item-${i}`,
      source: i % 2 ? "moodle" : "ed",
      kind: i % 3 ? "assignment" : "thread",
      title: `${unit}: ${i % 3 ? `Assignment ${i}` : `Clarification on week ${i % 12} lab`}`,
      timestamp: new Date(now - i * 3_600_000).toISOString(),
      url: `https://example.test/${unit}/${i}`,
      body: "Lorem ipsum dolor sit amet. ".repeat(20),
      raw: { id: i, unit, extra: "x".repeat(200) },
      facets: [
        {
          type: "deadline",
          data: { dueAt: due, weight: `${(i % 5) * 10}%` },
          capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }],
        },
      ],
      createdAt: new Date(now - 30 * day).toISOString(),
      updatedAt: new Date(now - i * 3_600_000).toISOString(),
    };
  });
  const upcoming: UpcomingItem[] = items.slice(0, 15).map((item) => ({
    source: item.source,
    itemId: item.id,
    title: item.title,
    dueAt: String(item.facets[0].data.dueAt),
    url: item.url,
    facetType: "deadline",
    capability: "has-deadline",
  }));
  const events: ItemEvent[] = items.slice(0, 20).map((item, i) => ({
    id: `event-${i}`,
    type: "item.updated",
    source: item.source,
    itemId: item.id,
    createdAt: item.updatedAt,
    primitive: "temporal",
    capability: "has-deadline",
    facetType: "deadline",
    field: "dueAt",
    before: new Date(now + i * day).toISOString(),
    after: String(item.facets[0].data.dueAt),
  }));
  return {
    find: async (source, itemId) => items.find((it) => it.source === source && it.id === itemId) ?? null,
    listItems: async (query) => items.slice(0, query.limit ?? 20),
    listUpcoming: async () => upcoming,
    listEvents: async () => events,
    listMemory: async () => [
      { domain: "preferences", content: "Exams matter more than forum threads. FIT2094 is low priority.", updatedAt: new Date().toISOString() },
    ],
    getSyncStatus: async () => ({ ok: true, finishedAt: new Date(now - 1_800_000).toISOString(), sources: { moodle: "ok", ed: "ok" } }),
  };
}
