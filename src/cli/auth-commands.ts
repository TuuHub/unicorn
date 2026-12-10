import type { Command } from "commander";

import { CliError } from "@bunizao/cli-kit/errors";
import { examples, helpSection } from "@bunizao/cli-kit/help";

import type { UnicornConfig } from "./config";
import { toCliError } from "./errors";
import type { Runtime } from "./runtime";
import { configured, label, SOURCE_IDS, type SourceId } from "./sources";
import { openWorker, workerTarget } from "./worker";

// Sign-in on this machine. Each source signs in the way its own CLI does, through the sign-in
// its package exports, and shares that CLI's session cache: a student who already uses moodle,
// edstem or ontrack starts signed in. Nothing here is ever sent to the Worker (ADR-0054).

type Target = SourceId | "worker";
const TARGETS: readonly Target[] = ["moodle", "ed", "ontrack", "worker"];

const names: Record<Target, string> = { moodle: "Moodle", ed: "Ed", ontrack: "OnTrack", worker: "your unicorn Worker" };

function httpsUrl(value: string, flag: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new CliError("usage", `${flag} is not a URL.`);
  }
  if (url.protocol !== "https:") throw new CliError("usage", `${flag} must be an https:// address.`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

interface LoginOptions {
  url?: string;
  region?: string;
  tokenStdin?: boolean;
  okta?: boolean;
  paste?: boolean;
  reuseBrowser?: boolean;
  username?: string;
  admin?: boolean;
}

export function registerAuth(program: Command, rt: Runtime): void {
  const io = rt.io;

  const secret = async (fromStdin: boolean | undefined, message: string): Promise<string> => {
    if (fromStdin) return (await readAll(io.stdin ?? process.stdin)).trim();
    if (!rt.interactive) throw new CliError("usage", `${message} is required.`, "Pipe it in with --token-stdin.");
    return (await rt.ui().password(message)).trim();
  };
  const address = async (given: string | undefined, known: string | undefined, question: string, placeholder: string): Promise<string> => {
    const value = given?.trim() || known;
    if (value) return httpsUrl(value, "--url");
    if (!rt.interactive) throw new CliError("usage", "--url is required.");
    return httpsUrl(await rt.ui().text(question, { placeholder }), "--url");
  };

  const status = async () => {
    const setup = await rt.sources();
    const config = await rt.config();
    const worker = workerTarget(io.env, config);
    return {
      sources: [
        { source: "moodle", ready: configured(setup, "moodle"), site: setup.moodle.baseUrl ?? null, sign_in: configured(setup, "moodle") ? "browser session, shared with moodle-cli" : null },
        { source: "ed", ready: configured(setup, "ed"), site: setup.ed.apiBaseUrl, sign_in: setup.ed.from ? `API token (${setup.ed.from})` : null },
        { source: "ontrack", ready: configured(setup, "ontrack"), site: setup.ontrack.baseUrl ?? null, sign_in: configured(setup, "ontrack") ? "session, shared with ontrack" : null },
        { source: "worker", ready: Boolean(worker), site: worker?.url ?? null, sign_in: worker ? (worker.adminToken ? "MCP token and admin token" : "MCP token") : null },
      ],
      config: rt.path,
    };
  };

  const auth = helpSection(
    examples(
      program
        .command("auth")
        .description("Sign in to Moodle, Ed, OnTrack and your Worker on this machine")
        .action(async (_options: unknown, command: Command) => {
          await rt.emit(command, await status());
        }),
      ["unicorn auth login  # pick what to sign in to", "unicorn auth login moodle --url https://learning.example.edu", "unicorn auth status", "unicorn auth logout ed"],
    ),
    "This machine",
  );

  auth
    .command("status")
    .description("Which sources this machine can reach, and how each is signed in")
    .option("--check", "Contact each source to confirm the sign-in still works")
    .action(async (options: { check?: boolean }, command: Command) => {
      const report = await status();
      if (!options.check) {
        await rt.emit(command, report);
        return;
      }
      const probes: Record<Target, () => Promise<unknown>> = {
        moodle: () => rt.run("moodle", "units", { limit: 1 }),
        ed: () => rt.run("ed", "get_user", {}),
        ontrack: () => rt.run("ontrack", "whoami", {}),
        worker: () => rt.worker((session) => session.listTools()),
      };
      const checked = await Promise.all(
        report.sources.map(async (row) => {
          if (!row.ready) return { ...row, works: null };
          try {
            await probes[row.source as Target]();
            return { ...row, works: true };
          } catch (error) {
            return { ...row, works: false, problem: toCliError(error).message };
          }
        }),
      );
      await rt.emit(command, { ...report, sources: checked });
    });

  const login: Record<Target, (options: LoginOptions) => Promise<Record<string, unknown>>> = {
    async moodle(options) {
      const baseUrl = await address(options.url, (await rt.sources()).moodle.baseUrl, "Your Moodle site address", "https://learning.example.edu");
      const { getAuthenticatedSessionWithBrowserFallback } = await import("moodle-cli/sign-in");
      rt.note(`Signing in to ${new URL(baseUrl).host}…`);
      let session;
      try {
        session = await getAuthenticatedSessionWithBrowserFallback(baseUrl, { env: { ...io.env }, captureMobileToken: true, onBrowserOpened: (opened) => rt.note(`Opened ${new URL(opened).host} in a browser. Sign in there.`) });
      } catch (error) {
        throw new CliError("auth", `Moodle sign-in failed: ${(error as Error).message}`);
      }
      await rt.save((config) => {
        config.moodle = { baseUrl };
      });
      return { source: "moodle", site: baseUrl, signed_in: true, userid: session.userid };
    },
    async ed(options) {
      const { ED_REGIONS, EdClient, isEdRegion } = await import("edstem-cli/core");
      const region = options.region ?? (await rt.sources()).ed.region;
      if (!isEdRegion(region)) throw new CliError("usage", "--region must be au, us or eu.");
      const token = await secret(options.tokenStdin, `Ed API token (create one at ${ED_REGIONS[region].tokenUrl})`);
      if (!token) throw new CliError("usage", "The token is empty.");
      const client = new EdClient({ token, apiBaseUrl: ED_REGIONS[region].apiBaseUrl, ...(io.fetch ? { fetch: io.fetch } : {}) });
      const user = await client.fetchUser().catch((error: unknown) => {
        throw new CliError("auth", `Ed refused the token: ${(error as Error).message}`);
      });
      await rt.save((config) => {
        config.ed = { token, region };
      });
      return { source: "ed", region, signed_in: true, name: (user as { user?: { name?: string } }).user?.name ?? null };
    },
    async ontrack(options) {
      const baseUrl = await address(options.url, (await rt.sources()).ontrack.baseUrl, "Your OnTrack site address", "https://ontrack.example.edu");
      if ([options.okta, options.paste, options.reuseBrowser].filter(Boolean).length > 1) throw new CliError("usage", "Choose one of --okta, --paste or --reuse-browser.");
      if (options.username !== undefined && !options.paste) throw new CliError("usage", "--username goes with --paste.");
      const { signIn } = await import("ontrack/sign-in");
      const mode = options.okta ? "okta" : options.paste ? "paste" : options.reuseBrowser ? "reuse" : "browser";
      if (mode !== "okta" && mode !== "paste" && !rt.interactive) {
        throw new CliError("usage", "Signing in to OnTrack in a browser needs a terminal.", "Without one, use --okta (OKTA_USERNAME, OKTA_PASSWORD, OKTA_TOTP_SECRET) or --paste with --token-stdin.");
      }
      const okta = { username: io.env.OKTA_USERNAME?.trim(), password: io.env.OKTA_PASSWORD, totpSecret: io.env.OKTA_TOTP_SECRET?.trim() };
      if (mode === "okta" && !(okta.username && okta.password && okta.totpSecret)) throw new CliError("usage", "--okta reads OKTA_USERNAME, OKTA_PASSWORD and OKTA_TOTP_SECRET from the environment.");
      rt.note(`Signing in to ${new URL(baseUrl).host}…`);
      let session;
      try {
        // Never retried: a rejected password tried again can lock the account.
        session = await signIn({
          baseUrl,
          env: io.env,
          mode,
          say: (message) => rt.note(message),
          ...(io.home ? { homeDir: io.home } : {}),
          ...(io.fetch ? { fetch: io.fetch } : {}),
          ...(mode === "paste" ? { pastedCredentials: await secret(options.tokenStdin, "OnTrack cookie header, cURL command or sign-in response"), ...(options.username ? { pasteUsername: options.username } : {}) } : {}),
          ...(mode === "okta" ? { oktaCredentials: async () => okta as { username: string; password: string; totpSecret: string } } : {}),
          promptEnter: async (message) => {
            if (!(await rt.ui().confirm(message, { initial: true }))) throw new CliError("cancelled", "Sign-in cancelled.");
          },
        });
      } catch (error) {
        const failure = toCliError(error);
        throw new CliError(failure.code === "cancelled" ? "cancelled" : "auth", `OnTrack sign-in failed: ${failure.message}`, failure.hint);
      }
      await rt.save((config) => {
        config.ontrack = { baseUrl };
      });
      return { source: "ontrack", site: baseUrl, username: session.username, signed_in: true, expires: session.authTokenExpiry };
    },
    async worker(options) {
      const config = await rt.config();
      const url = (await address(options.url, config.worker?.url ?? io.env.UNICORN_URL?.trim(), "Your Worker's address", "https://unicorn.you.workers.dev")).replace(/\/+$/, "");
      if (options.admin) {
        const token = config.worker?.url === url ? config.worker.token : undefined;
        if (!token) throw new CliError("usage", "Link the Worker first, then add the admin token.", "Run `unicorn auth login worker`, then `unicorn auth login worker --admin`.");
        const adminToken = await secret(options.tokenStdin, "ADMIN_TOKEN");
        const session = await openWorker({ url, token, adminToken }, io.fetch, "admin");
        const tools = await session.listTools().finally(() => session.close().catch(() => undefined));
        await rt.save((next) => {
          next.worker = { url, token, adminToken };
        });
        return { source: "worker", site: url, admin: true, tools: tools.length };
      }
      const target = { url, token: await secret(options.tokenStdin, "MCP_TOKEN") };
      const session = await openWorker(target, io.fetch);
      const tools = await session.listTools().finally(() => session.close().catch(() => undefined));
      await rt.save((next) => {
        next.worker = { ...target, ...(next.worker?.url === url && next.worker.adminToken ? { adminToken: next.worker.adminToken } : {}) };
      });
      return { source: "worker", site: url, linked: true, tools: tools.length };
    },
  };

  auth
    .command("login")
    .description("Sign in to one source. With no source, pick from the ones not signed in yet")
    .argument("[source]", "moodle, ed, ontrack or worker")
    .option("--url <url>", "The site's address (Moodle, OnTrack) or your Worker's")
    .option("--region <region>", "Ed: au, us or eu")
    .option("--token-stdin", "Read the token from stdin instead of asking for it")
    .option("--okta", "OnTrack: sign in through Okta with OKTA_USERNAME, OKTA_PASSWORD and OKTA_TOTP_SECRET")
    .option("--reuse-browser", "OnTrack: reuse the session of the browser you already use")
    .option("--paste", "OnTrack: paste a cookie header, a cURL command or a sign-in response")
    .option("--username <name>", "OnTrack: the username, with --paste")
    .option("--admin", "Worker: add the ADMIN_TOKEN, needed to sync and change settings")
    .action(async (given: string | undefined, options: LoginOptions, command: Command) => {
      let target = given === "cloud" ? "worker" : given;
      if (!target) {
        if (!rt.interactive) throw new CliError("usage", "Say what to sign in to: moodle, ed, ontrack or worker.");
        const report = await status();
        target = await rt.ui().select<Target>(
          "Sign in to",
          report.sources.map((row) => ({ value: row.source as Target, label: names[row.source as Target], hint: row.ready ? "signed in; sign in again" : "not signed in" })),
          { initial: (report.sources.find((row) => !row.ready)?.source ?? "moodle") as Target },
        );
      }
      if (!(TARGETS as readonly string[]).includes(target)) throw new CliError("usage", "The source is moodle, ed, ontrack or worker.");
      await rt.emit(command, await login[target as Target](options));
    });

  auth
    .command("logout")
    .description("Forget what this machine saved for one source, or for all of them")
    .argument("[source]", "moodle, ed, ontrack or worker")
    .option("--all", "Every source")
    .action(async (given: string | undefined, options: { all?: boolean }, command: Command) => {
      const target = given === "cloud" ? "worker" : given;
      if (!options.all && !(TARGETS as readonly string[]).includes(target ?? "")) throw new CliError("usage", "Say which source: moodle, ed, ontrack or worker. Or --all.");
      const wanted = options.all ? TARGETS : [target as Target];
      const before = await rt.sources();
      for (const source of wanted) {
        if (source === "moodle" && before.moodle.baseUrl) {
          const { invalidateCachedSession } = await import("moodle-cli/sign-in");
          await invalidateCachedSession(before.moodle.baseUrl).catch(() => undefined);
        }
        if (source === "ontrack" && before.ontrack.baseUrl) {
          const { signOut } = await import("ontrack/sign-in");
          await signOut({ baseUrl: before.ontrack.baseUrl, env: io.env, ...(io.home ? { homeDir: io.home } : {}), ...(io.fetch ? { fetch: io.fetch } : {}) }).catch(() => undefined);
        }
      }
      await rt.save((config) => {
        for (const source of wanted) delete config[source as keyof UnicornConfig];
      });
      await rt.emit(command, { signed_out: wanted }, `Signed out of ${wanted.map((source) => (SOURCE_IDS as readonly string[]).includes(source) ? label(source as SourceId) : "the Worker").join(", ")}.`);
    });
}
