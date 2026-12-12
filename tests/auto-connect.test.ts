import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoConnectPolicy, clearAutoConnectCache, isClaudeIssuer } from "../src/auto-connect";
import { createOAuthProvider, OAUTH_SCOPE, type OAuthServerEnv } from "../src/oauth-server";

const ORIGIN = "https://unicorn.example";
const RESOURCE = `${ORIGIN}/mcp`;
const ISSUER = "https://identity.anthropic.com/issuers/org-abc";
const OTHER_ISSUER = "https://identity.anthropic.com/issuers/org-abcd";
const JWKS_URI = "https://identity.anthropic.com/issuers/org-abc/jwks";
const CLAUDE_CLIENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const EMAIL = "Owner.Name+uni@example.com";

class FakeKV {
  private store = new Map<string, { value: string; expiresAt?: number; metadata?: unknown }>();
  async get(key: string, options?: { type?: string } | string): Promise<unknown> {
    const entry = this.store.get(key);
    if (!entry || (entry.expiresAt !== undefined && entry.expiresAt <= Date.now())) return null;
    const type = typeof options === "string" ? options : options?.type;
    return type === "json" ? JSON.parse(entry.value) : entry.value;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number; metadata?: unknown }): Promise<void> {
    this.store.set(key, {
      value,
      metadata: options?.metadata,
      expiresAt: options?.expirationTtl ? Date.now() + options.expirationTtl * 1000 : undefined,
    });
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
  async list(options?: { prefix?: string }): Promise<{ keys: { name: string; metadata?: unknown }[]; list_complete: boolean }> {
    const prefix = options?.prefix ?? "";
    return {
      keys: [...this.store.entries()].filter(([key]) => key.startsWith(prefix)).map(([name, e]) => ({ name, metadata: e.metadata })),
      list_complete: true,
    };
  }
}

function env(overrides: Partial<OAuthServerEnv> = {}): OAuthServerEnv {
  return {
    DB: {} as unknown as D1Database,
    ADMIN_TOKEN: "admin-secret",
    MCP_TOKEN: "mcp-secret",
    OAUTH_KV: new FakeKV() as unknown as KVNamespace,
    AUTO_CONNECT_ISSUER: ISSUER,
    AUTO_CONNECT_EMAIL: "owner.name+uni@example.com",
    ...overrides,
  };
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const door = async (_request: Request, _env: OAuthServerEnv, context: ExecutionContext) =>
  Response.json({ ok: true, props: (context as unknown as { props?: unknown }).props ?? null });
const fallback = async () => new Response("not found", { status: 404 });

function b64url(input: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let keys: CryptoKeyPair;
let publicJwk: Record<string, unknown>;
let discoveryCalls = 0;
let discoveredIssuer = ISSUER;

async function assertion(overrides: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: ISSUER,
    sub: "opaque-subject",
    email: EMAIL,
    aud: [ORIGIN],
    client_id: CLAUDE_CLIENT,
    resource: RESOURCE,
    iat: now,
    exp: now + 45,
    jti: crypto.randomUUID(),
    ...overrides,
  };
  const head = b64url(JSON.stringify({ alg: "ES256", typ: "oauth-id-jag+jwt", kid: "k1", ...header }));
  const body = b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(signature)}`;
}

async function exchange(target: OAuthServerEnv, jwt: string, extra: Record<string, string> = {}): Promise<Response> {
  const provider = createOAuthProvider(target, ORIGIN, door, fallback);
  return provider.fetch(
    new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
        client_id: CLAUDE_CLIENT,
        resource: RESOURCE,
        ...extra,
      }),
    }),
    target,
    ctx,
  );
}

beforeEach(async () => {
  clearAutoConnectCache();
  discoveryCalls = 0;
  discoveredIssuer = ISSUER;
  keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  publicJwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  // workerd sets this from wrangler.jsonc; the library refuses CIMD without it.
  vi.stubGlobal("Cloudflare", { compatibilityFlags: { global_fetch_strictly_public: true } });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      discoveryCalls += 1;
      return Response.json({ issuer: discoveredIssuer, jwks_uri: JWKS_URI });
    }
    if (url === JWKS_URI) return Response.json({ keys: [publicJwk] });
    if (url === CLAUDE_CLIENT) {
      return Response.json({
        client_id: CLAUDE_CLIENT,
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("auto-connect policy", () => {
  it("accepts only an exact Claude issuer URL", () => {
    expect(isClaudeIssuer(ISSUER)).toBe(true);
    expect(isClaudeIssuer(`${ISSUER}/`)).toBe(false);
    expect(isClaudeIssuer("http://identity.anthropic.com/issuers/org-abc")).toBe(false);
    expect(isClaudeIssuer("https://identity.anthropic.com.evil.example/issuers/org-abc")).toBe(false);
    expect(isClaudeIssuer("https://identity.anthropic.com/issuers/org-abc?x=1")).toBe(false);
    expect(isClaudeIssuer("https://identity.anthropic.com/other/org-abc")).toBe(false);
  });

  it("is off unless both the issuer and the email are set", () => {
    expect(autoConnectPolicy({})).toBeNull();
    expect(autoConnectPolicy({ AUTO_CONNECT_ISSUER: ISSUER })).toBeNull();
    expect(autoConnectPolicy({ AUTO_CONNECT_EMAIL: EMAIL })).toBeNull();
    expect(autoConnectPolicy({ AUTO_CONNECT_ISSUER: "https://idp.example.com", AUTO_CONNECT_EMAIL: EMAIL })).toBeNull();
    expect(autoConnectPolicy({ AUTO_CONNECT_ISSUER: ISSUER, AUTO_CONNECT_EMAIL: EMAIL })).toEqual({ issuer: ISSUER, email: EMAIL });
  });
});

describe("auto-connect metadata", () => {
  async function metadata(target: OAuthServerEnv) {
    const provider = createOAuthProvider(target, ORIGIN, door, fallback);
    const response = await provider.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`), target, ctx);
    return (await response.json()) as { grant_types_supported: string[] };
  }

  it("advertises the JWT bearer grant when configured", async () => {
    expect((await metadata(env())).grant_types_supported).toContain("urn:ietf:params:oauth:grant-type:jwt-bearer");
  });

  it("does not advertise it when off", async () => {
    const off = env({ AUTO_CONNECT_ISSUER: undefined });
    expect((await metadata(off)).grant_types_supported).not.toContain("urn:ietf:params:oauth:grant-type:jwt-bearer");
  });
});

describe("auto-connect token exchange", () => {
  it("issues a short-lived door token with no refresh token, and the door accepts it", async () => {
    const target = env();
    const response = await exchange(target, await assertion());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope: string };
    expect(body.refresh_token).toBeUndefined();
    expect(body.expires_in).toBeLessThanOrEqual(3600);
    expect(body.scope).toBe(OAUTH_SCOPE);

    const provider = createOAuthProvider(target, ORIGIN, door, fallback);
    const call = await provider.fetch(new Request(RESOURCE, { method: "POST", headers: { authorization: `Bearer ${body.access_token}` } }), target, ctx);
    expect(call.status).toBe(200);
    expect(((await call.json()) as { props: { subject: string; via: string } }).props).toMatchObject({ subject: "unicorn", via: "oauth" });
  });

  it("works without a resource parameter or claim", async () => {
    const target = env();
    const provider = createOAuthProvider(target, ORIGIN, door, fallback);
    const response = await provider.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: await assertion({ resource: undefined }),
          client_id: CLAUDE_CLIENT,
        }),
      }),
      target,
      ctx,
    );
    expect(response.status).toBe(200);
  });

  it("rejects everything when auto-connect is off", async () => {
    const response = await exchange(env({ AUTO_CONNECT_EMAIL: undefined }), await assertion());
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("unsupported_grant_type");
  });

  it("rejects an issuer that differs only in its path", async () => {
    const response = await exchange(env(), await assertion({ iss: OTHER_ISSUER }));
    expect(response.status).toBe(400);
    expect(discoveryCalls).toBe(0);
  });

  it("rejects another member of the same Claude organization", async () => {
    const response = await exchange(env(), await assertion({ email: "someone.else@example.com" }));
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("rejects an assertion presented twice", async () => {
    const target = env();
    const jwt = await assertion();
    expect((await exchange(target, jwt)).status).toBe(200);
    expect((await exchange(target, jwt)).status).toBe(400);
  });

  it("rejects a wrong audience, type, client, resource or an expired assertion", async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      await assertion({ aud: ["https://other.example"] }),
      await assertion({}, { typ: "JWT" }),
      await assertion({ client_id: "https://evil.example/client" }),
      await assertion({ resource: "https://other.example/mcp" }),
      await assertion({ iat: now - 600, exp: now - 300 }),
    ];
    for (const jwt of cases) {
      expect((await exchange(env(), jwt)).status).toBe(400);
    }
  });

  it("rejects a signature from another key", async () => {
    const jwt = await assertion();
    const [head, body] = jwt.split(".");
    const stranger = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const forged = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, stranger.privateKey, new TextEncoder().encode(`${head}.${body}`));
    expect((await exchange(env(), `${head}.${body}.${b64url(forged)}`)).status).toBe(400);
  });

  it("rejects an issuer whose discovery document names a different issuer", async () => {
    discoveredIssuer = OTHER_ISSUER;
    expect((await exchange(env(), await assertion())).status).toBe(400);
  });
});
