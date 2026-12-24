// Signing in to the student's own unicorn, the way Claude does: their browser opens the consent
// page, and the answer comes back to a port on this computer. No password or token is typed here.
//
// The sign-in is one file only this user can read. unicorn hands out a new refresh token on every
// use, so two commands at once take turns: whoever comes second finds the first one's token.

import { createHash, randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./errors";

export interface Login {
  origin: string;
  clientId: string;
  tokenEndpoint: string;
  access: string;
  refresh?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
}

export type Env = Record<string, string | undefined>;

export function loginPath(env: Env): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "unicorn", "login.json");
}

export function readLogin(env: Env): Login | null {
  // A machine with no browser: the address and the token from the panel's Connect page.
  if (env.UNICORN_URL && env.UNICORN_TOKEN) return { origin: originOf(env.UNICORN_URL), clientId: "", tokenEndpoint: "", access: env.UNICORN_TOKEN };
  try {
    return JSON.parse(readFileSync(loginPath(env), "utf8")) as Login;
  } catch {
    return null;
  }
}

export function saveLogin(env: Env, login: Login): void {
  const path = loginPath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${process.pid}`;
  writeFileSync(next, `${JSON.stringify(login, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, path);
}

export function forgetLogin(env: Env): boolean {
  const had = readLogin(env) !== null;
  rmSync(loginPath(env), { force: true });
  return had;
}

export function originOf(address: string): string {
  try {
    const url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
    const local = ["127.0.0.1", "localhost"].includes(url.hostname);
    if (url.protocol === "https:" || local) return url.origin;
  } catch {
    // Said below.
  }
  throw new CliError("usage", `${address} is not the address of a unicorn.`, "It looks like https://unicorn.<you>.workers.dev, the same as your panel's.");
}

/** Opens the consent page and waits for the browser to come back. */
export async function signIn(origin: string, options: { env: Env; open(url: string): void; say(text: string): void; paste?(): Promise<string> }): Promise<Login> {
  const about = await getJson(`${origin}/.well-known/oauth-authorization-server`);
  const known = readLogin(options.env);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");

  const listener = createServer();
  await new Promise<void>((done, fail) => listener.once("error", fail).listen(0, "127.0.0.1", done));
  const redirect = `http://127.0.0.1:${(listener.address() as { port: number }).port}/callback`;
  // Registering once per computer: unicorn keeps at most twenty apps, and any port counts as the same one.
  const clientId = known?.origin === origin && known.clientId ? known.clientId : String((await postJson(String(about.registration_endpoint), { client_name: `unicorn on ${hostname()}`, redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] })).client_id);

  const url = new URL(String(about.authorization_endpoint));
  url.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, scope: "campus", state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: `${origin}/mcp` }).toString();

  options.say(`Opening your browser. If it doesn't open, go to:\n${url}`);
  options.open(url.toString());
  try {
    const code = await new Promise<string>((done, fail) => {
      const take = (back: URL) => {
        if (back.searchParams.get("state") !== state) return false;
        const got = back.searchParams.get("code");
        got ? done(got) : fail(new CliError("auth", "You didn't allow it, so nothing was connected."));
        return true;
      };
      listener.on("request", (request, response) => {
        const back = new URL(request.url ?? "/", redirect);
        const ours = back.pathname === "/callback" && take(back);
        response.writeHead(ours ? 200 : 404, { "content-type": "text/html; charset=utf-8", connection: "close" });
        response.end(ours ? "<!doctype html><title>unicorn</title><p style=\"font:16px system-ui;margin:4rem\">Done. You can go back to your terminal.</p>" : "");
      });
      // The browser may be on another computer: the address it ends up at carries the code.
      void options.paste?.().then((text) => {
        try {
          if (!take(new URL(text.trim()))) fail(new CliError("auth", "That address is not the one this sign-in is waiting for."));
        } catch {
          // Not an address; keep waiting for the browser.
        }
      });
      setTimeout(() => fail(new CliError("auth", "Nobody answered in the browser for five minutes.")), 300_000).unref();
    });
    const login = await exchange({ origin, clientId, tokenEndpoint: String(about.token_endpoint), access: "" }, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, resource: `${origin}/mcp` });
    saveLogin(options.env, login);
    return login;
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
}

/** A token that still works, renewed if needed. `rejected` is one unicorn just turned down. */
export async function freshLogin(env: Env, rejected?: string): Promise<Login> {
  const usable = (login: Login) => login.access !== rejected && (!login.expiresAt || login.expiresAt - Date.now() > 60_000);
  const now = readLogin(env);
  if (!now) throw new CliError("auth", "This computer isn't connected to your unicorn yet.", "Run: unicorn login https://<your unicorn's address>");
  if (usable(now)) return now;
  if (!now.refresh) throw expired(env);
  const release = await lock(`${loginPath(env)}.lock`);
  try {
    const latest = readLogin(env) ?? now;
    if (usable(latest)) return latest;
    const next = await exchange(latest, { grant_type: "refresh_token", refresh_token: latest.refresh! });
    saveLogin(env, next);
    return next;
  } finally {
    release();
  }
}

export function expired(env: Env): CliError {
  if (env.UNICORN_TOKEN) return new CliError("auth", "Your unicorn doesn't accept the token in UNICORN_TOKEN.", "Correct it, or unset it and run: unicorn login");
  return new CliError("auth", "Your unicorn no longer knows this computer.", "Run: unicorn login");
}

async function exchange(login: Login, body: Record<string, string>): Promise<Login> {
  const response = await reach(login.tokenEndpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...body, client_id: login.clientId }).toString() });
  if (response.status === 400 || response.status === 401) throw expired({});
  if (!response.ok) throw new CliError("failed", `Your unicorn answered ${response.status} to the sign-in.`);
  const got = (await response.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  return { ...login, access: got.access_token, ...(got.refresh_token ?? login.refresh ? { refresh: got.refresh_token ?? login.refresh } : {}), ...(got.expires_in ? { expiresAt: Date.now() + got.expires_in * 1000 } : {}) };
}

/** One command renews at a time. A lock left by one that was killed is taken over after 20 seconds. */
async function lock(path: string): Promise<() => void> {
  for (let tries = 0; tries < 400; tries += 1) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 20_000) rmSync(path, { force: true });
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  throw new CliError("failed", "Another unicorn command is still renewing the sign-in. Try again.");
}

/** fetch, with a failure to connect said in words. */
export async function reach(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    throw new CliError("failed", `Couldn't reach ${new URL(url).host}${cause ? ` (${cause})` : ""}.`, "Check your internet connection.");
  }
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  const response = await reach(url);
  if (!response.ok) throw new CliError("failed", `There is no unicorn at ${new URL(url).origin}.`);
  return (await response.json()) as Record<string, unknown>;
}

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await reach(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new CliError("failed", String(answer.error_description ?? `Your unicorn answered ${response.status}.`));
  return answer;
}
