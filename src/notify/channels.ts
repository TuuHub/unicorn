// The delivery half of notifications (ADR-0055): one adapter per channel, each a plain HTTPS
// call that works the same in a Worker and in the hosted Node server. Messages are plain text
// on every channel, so nothing ingested from a source can be read as markup or a mention.

import { sendWebPush, type PushSubscriptionRecord, type VapidKeys } from "./webpush";

export interface NotificationMessage {
  title: string;
  body: string;
  url: string | null; // where a tap lands: the panel page the message is about
}

export const CHANNEL_IDS = ["ntfy", "telegram", "discord", "email", "webpush"] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
export type SecretChannelId = Exclude<ChannelId, "webpush">;

export interface ChannelConfigs {
  ntfy?: { server: string; topic: string; token?: string };
  telegram?: { botToken: string; chatId: string };
  discord?: { webhookUrl: string };
  email?: { apiKey: string; from: string; to: string };
}

export class ChannelConfigError extends Error {}

const REQUEST_TIMEOUT_MS = 10_000;

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function text(message: NotificationMessage): string {
  return message.url ? `${message.body}\n\n${message.url}` : message.body;
}

// The error never carries the response body or the URL: a webhook URL or bot token is a secret
// and the error text is stored in the outbox and shown on the panel.
async function expectOk(response: Response, channel: string): Promise<void> {
  if (!response.ok) {
    throw new Error(`${channel} returned HTTP ${response.status}`);
  }
}

// --- validation -------------------------------------------------------------------------------
//
// On the hosted server many students share one process, so a URL a student types must not be
// able to point the server at itself or at the operator's network. Every URL is https, and the
// hostname may not be a literal private, loopback or link-local address.

export function assertPublicHttpsUrl(raw: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ChannelConfigError(`${what} is not a valid URL.`);
  }
  if (url.protocol !== "https:") throw new ChannelConfigError(`${what} must start with https://.`);
  if (url.username || url.password) throw new ChannelConfigError(`${what} must not contain a user name or password.`);
  if (isPrivateHost(url.hostname)) throw new ChannelConfigError(`${what} must be a public address.`);
  return url;
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) {
    return host === "::" || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host.startsWith("::ffff:");
  }
  return false;
}

export function validateNtfy(input: { server?: string; topic?: string; token?: string }): NonNullable<ChannelConfigs["ntfy"]> {
  const server = assertPublicHttpsUrl((input.server ?? "").trim() || "https://ntfy.sh", "The ntfy server");
  const topic = (input.topic ?? "").trim();
  // ntfy topics are the only thing standing between the message and anyone who guesses the
  // name, so ask for something that is hard to guess.
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(topic)) {
    throw new ChannelConfigError("Pick a topic of 12 to 64 letters, digits, - or _. Anyone who knows it can read your messages.");
  }
  const token = (input.token ?? "").trim();
  return { server: server.origin + server.pathname.replace(/\/+$/, ""), topic, ...(token ? { token } : {}) };
}

export function validateTelegram(input: { botToken?: string; chatId?: string }): NonNullable<ChannelConfigs["telegram"]> {
  const botToken = (input.botToken ?? "").trim();
  const chatId = (input.chatId ?? "").trim();
  if (!/^\d{5,16}:[A-Za-z0-9_-]{30,64}$/.test(botToken)) throw new ChannelConfigError("That doesn't look like a bot token from @BotFather.");
  if (!/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(chatId)) throw new ChannelConfigError("The chat id is a number (or @channelname).");
  return { botToken, chatId };
}

export function validateDiscord(input: { webhookUrl?: string }): NonNullable<ChannelConfigs["discord"]> {
  const url = assertPublicHttpsUrl((input.webhookUrl ?? "").trim(), "The webhook URL");
  if (!/^(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)$/.test(url.hostname) || !url.pathname.startsWith("/api/webhooks/")) {
    throw new ChannelConfigError("Paste a Discord webhook URL (https://discord.com/api/webhooks/…).");
  }
  return { webhookUrl: url.toString() };
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function validateEmail(input: { apiKey?: string; from?: string; to?: string }): NonNullable<ChannelConfigs["email"]> {
  const apiKey = (input.apiKey ?? "").trim();
  const from = (input.from ?? "").trim();
  const to = (input.to ?? "").trim();
  if (!/^re_[A-Za-z0-9_]{10,}$/.test(apiKey)) throw new ChannelConfigError("Paste a Resend API key (it starts with re_).");
  // "unicorn <alerts@example.com>" or a bare address; the domain must be verified in Resend.
  const fromAddress = from.match(/<([^>]+)>$/)?.[1] ?? from;
  if (!EMAIL.test(fromAddress)) throw new ChannelConfigError("The sender must be an address on a domain you verified in Resend.");
  if (!EMAIL.test(to)) throw new ChannelConfigError("Enter the address to send to.");
  return { apiKey, from, to };
}

// --- senders ------------------------------------------------------------------------------------

export interface SendContext {
  fetcher?: typeof fetch;
  // Web Push only: the deployment's VAPID keys, the subscriptions to fan out to, and a callback
  // for subscriptions the push service says are gone.
  vapid?: VapidKeys;
  subscriptions?: PushSubscriptionRecord[];
  onSubscriptionGone?: (endpoint: string) => Promise<void>;
  onSubscriptionOk?: (endpoint: string) => Promise<void>;
}

export async function sendToChannel(channel: ChannelId, configs: ChannelConfigs, message: NotificationMessage, context: SendContext = {}): Promise<void> {
  const fetcher = context.fetcher ?? globalThis.fetch.bind(globalThis);
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  switch (channel) {
    case "ntfy": {
      const config = configs.ntfy;
      if (!config) throw new Error("not_configured");
      // JSON publishing, not headers: a title in a header must be Latin-1, and unit and
      // assignment names are often not.
      const response = await fetcher(`${config.server}/`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(config.token ? { authorization: `Bearer ${config.token}` } : {}) },
        body: JSON.stringify({
          topic: config.topic,
          title: truncate(message.title, 200),
          message: truncate(message.body, 3800),
          ...(message.url ? { click: message.url } : {}),
          tags: ["unicorn"],
        }),
        signal,
      });
      return expectOk(response, "ntfy");
    }
    case "telegram": {
      const config = configs.telegram;
      if (!config) throw new Error("not_configured");
      // No parse_mode: plain text cannot fail to parse, and links are still clickable.
      const response = await fetcher(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: config.chatId, text: truncate(`${message.title}\n\n${text(message)}`, 4096), disable_web_page_preview: true }),
        signal,
      });
      return expectOk(response, "Telegram");
    }
    case "discord": {
      const config = configs.discord;
      if (!config) throw new Error("not_configured");
      const response = await fetcher(config.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // allowed_mentions disarms @everyone and role pings that ingested text could contain.
        body: JSON.stringify({ content: truncate(`**${message.title}**\n${text(message)}`, 2000), allowed_mentions: { parse: [] } }),
        signal,
      });
      return expectOk(response, "Discord");
    }
    case "email": {
      const config = configs.email;
      if (!config) throw new Error("not_configured");
      // Resend: works from a Worker and from Node with an API key and a verified domain.
      const response = await fetcher("https://api.resend.com/emails", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({ from: config.from, to: [config.to], subject: truncate(message.title, 200), text: text(message) }),
        signal,
      });
      return expectOk(response, "Email");
    }
    case "webpush": {
      const subscriptions = context.subscriptions ?? [];
      if (!context.vapid || subscriptions.length === 0) throw new Error("not_configured");
      const payload = JSON.stringify({ title: truncate(message.title, 120), body: truncate(message.body, 1500), url: message.url });
      let delivered = 0;
      let lastError: unknown = null;
      for (const subscription of subscriptions) {
        try {
          const status = await sendWebPush(subscription, payload, context.vapid, { fetcher, ttlSeconds: 24 * 60 * 60 });
          if (status === 404 || status === 410) {
            await context.onSubscriptionGone?.(subscription.endpoint);
            continue;
          }
          if (status < 200 || status >= 300) throw new Error(`Push service returned HTTP ${status}`);
          delivered += 1;
          await context.onSubscriptionOk?.(subscription.endpoint);
        } catch (error) {
          lastError = error;
        }
      }
      // One browser that took it is a delivery; retrying would repeat it on that browser.
      if (delivered === 0) throw lastError instanceof Error ? lastError : new Error("No browser accepted the push");
      return;
    }
  }
}
