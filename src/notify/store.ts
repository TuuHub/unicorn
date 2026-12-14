// Where notification state lives (ADR-0055): preferences in `settings` (key 'notifications'),
// channel secrets encrypted in `notification_channels`, browser subscriptions in
// `push_subscriptions`, the cursor over `changes` in `settings` (key 'notify_cursor').

import { bumpDataEpoch } from "../db-cache";
import { decryptFields, deriveCredentialKey, encryptFields } from "../sources";
import type { ChannelConfigs, ChannelId, SecretChannelId } from "./channels";
import { generateVapidKeys, type PushSubscriptionRecord, type VapidKeys } from "./webpush";

export const REMIND_HOURS = [72, 48, 24, 3] as const;
export type RemindHour = (typeof REMIND_HOURS)[number];

export interface NotificationPrefs {
  newDeadline: boolean; // an assessment or task with a due date appears
  deadlineChanged: boolean; // a due date moves
  grade: boolean; // a grade is released or changes
  notice: boolean; // teaching staff post
  syncProblem: boolean; // a source stops syncing (sign-in expired, token revoked)
  agentNote: boolean; // an agent replies to a message, adds a note, or adds to one of the student's (ADR-0063)
  // The forum judge (ADR-0067) read a staff post as changing what the student must do. Off by
  // default: a model's reading, not a rule, until its recall on new posts has been re-scored.
  staffChange: boolean;
  remindHours: RemindHour[]; // reminders before an unsubmitted deadline
  // Quiet hours in the user's timezone; messages wait in the outbox until they end. null = off.
  quietStart: number | null;
  quietEnd: number | null;
  // The panel's origin, captured when the user saves this page, so messages can link back.
  panelUrl: string | null;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  newDeadline: true,
  deadlineChanged: true,
  grade: true,
  notice: true,
  syncProblem: true,
  agentNote: true,
  staffChange: false,
  remindHours: [48, 24],
  quietStart: 23,
  quietEnd: 8,
  panelUrl: null,
};

function hour(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23 ? value : null;
}

export function parsePrefs(value: unknown): NotificationPrefs {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const bool = (key: keyof NotificationPrefs) => (typeof input[key] === "boolean" ? (input[key] as boolean) : (DEFAULT_PREFS[key] as boolean));
  const remind = Array.isArray(input.remindHours)
    ? (REMIND_HOURS.filter((entry) => (input.remindHours as unknown[]).includes(entry)) as RemindHour[])
    : [...DEFAULT_PREFS.remindHours];
  const quietStart = "quietStart" in input ? hour(input.quietStart) : DEFAULT_PREFS.quietStart;
  const quietEnd = "quietEnd" in input ? hour(input.quietEnd) : DEFAULT_PREFS.quietEnd;
  return {
    newDeadline: bool("newDeadline"),
    deadlineChanged: bool("deadlineChanged"),
    grade: bool("grade"),
    notice: bool("notice"),
    syncProblem: bool("syncProblem"),
    agentNote: bool("agentNote"),
    staffChange: bool("staffChange"),
    remindHours: remind,
    // Quiet hours are a pair or nothing.
    quietStart: quietStart !== null && quietEnd !== null && quietStart !== quietEnd ? quietStart : null,
    quietEnd: quietStart !== null && quietEnd !== null && quietStart !== quietEnd ? quietEnd : null,
    panelUrl: typeof input.panelUrl === "string" && /^https?:\/\//.test(input.panelUrl) ? input.panelUrl : null,
  };
}

export interface ChannelSummary {
  id: ChannelId;
  configured: boolean;
  // A non-secret hint for the panel: the ntfy topic, the Telegram chat, the email recipient.
  hint: string | null;
  invalid?: boolean; // a row that no longer decrypts (ADMIN_TOKEN rotated)
}

const SECRET_CHANNELS: SecretChannelId[] = ["ntfy", "telegram", "discord", "email"];
const VAPID_ROW = "webpush-vapid";

export class NotificationStore {
  private cachedChannelRows: Promise<Array<{ id: string; ciphertext: string; iv: string }>> | null = null;
  private cachedConfigs: Promise<{ configs: ChannelConfigs; invalid: SecretChannelId[] }> | null = null;
  private cachedSubscriptions: Promise<Array<PushSubscriptionRecord & { label: string | null; createdAt: string }>> | null = null;
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(
    private readonly db: D1Database,
    private readonly adminToken: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private getKey(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      const pending = deriveCredentialKey(this.adminToken);
      pending.catch(() => {
        if (this.keyPromise === pending) {
          this.keyPromise = null;
        }
      });
      this.keyPromise = pending;
    }
    return this.keyPromise;
  }

  async prefs(): Promise<NotificationPrefs> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'notifications'").first<{ value_json: string }>();
    return parsePrefs(row ? JSON.parse(row.value_json) : null);
  }

  async savePrefs(prefs: NotificationPrefs): Promise<void> {
    await this.putSetting("notifications", parsePrefs(prefs));
  }

  async cursor(): Promise<number | null> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'notify_cursor'").first<{ value_json: string }>();
    if (!row) return null;
    const value = JSON.parse(row.value_json);
    return typeof value === "number" ? value : null;
  }

  cursorStatement(seq: number): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('notify_cursor', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(seq), this.now().toISOString());
  }

  private async putSetting(key: string, value: unknown): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(key, JSON.stringify(value), this.now().toISOString())
      .run();
    bumpDataEpoch(this.db);
  }

  // --- channels -------------------------------------------------------------------------------

  async configs(): Promise<{ configs: ChannelConfigs; invalid: SecretChannelId[] }> {
    if (this.cachedConfigs) {
      return this.cachedConfigs;
    }
    this.cachedConfigs = this.loadConfigs();
    try {
      return await this.cachedConfigs;
    } catch (error) {
      this.cachedConfigs = null;
      throw error;
    }
  }

  private loadChannelRows(): Promise<Array<{ id: string; ciphertext: string; iv: string }>> {
    if (this.cachedChannelRows) {
      return this.cachedChannelRows;
    }
    const pending = this.db
      .prepare("SELECT id, ciphertext, iv FROM notification_channels")
      .all<{ id: string; ciphertext: string; iv: string }>()
      .then((rows) => rows.results);
    pending.catch(() => {
      if (this.cachedChannelRows === pending) {
        this.cachedChannelRows = null;
      }
    });
    this.cachedChannelRows = pending;
    return pending;
  }

  private async loadConfigs(): Promise<{ configs: ChannelConfigs; invalid: SecretChannelId[] }> {
    const rows = await this.loadChannelRows();
    const configs: ChannelConfigs = {};
    const invalid: SecretChannelId[] = [];
    const secretRows = rows.filter((row) => (SECRET_CHANNELS as string[]).includes(row.id));
    const key = secretRows.length > 0 ? await this.getKey() : undefined;
    const decrypted = await Promise.all(
      secretRows.map(async (row) => ({ id: row.id as SecretChannelId, fields: await decryptFields(row, this.adminToken, key) })),
    );
    for (const { id, fields } of decrypted) {
      if (!fields) {
        invalid.push(id);
        continue;
      }
      (configs as Record<string, unknown>)[id] = fields;
    }
    return { configs, invalid };
  }

  async saveChannel<K extends SecretChannelId>(id: K, config: NonNullable<ChannelConfigs[K]>): Promise<void> {
    await this.putEncrypted(id, config as unknown as Record<string, string>);
    this.cachedConfigs = null;
    this.cachedChannelRows = null;
  }

  async deleteChannel(id: SecretChannelId): Promise<void> {
    await this.db.prepare("DELETE FROM notification_channels WHERE id = ?").bind(id).run();
    this.cachedConfigs = null;
    this.cachedChannelRows = null;
    bumpDataEpoch(this.db);
  }

  private async putEncrypted(id: string, fields: Record<string, string>): Promise<void> {
    const encrypted = await encryptFields(fields, this.adminToken, await this.getKey());
    await this.db
      .prepare(
        `INSERT INTO notification_channels (id, ciphertext, iv, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at`,
      )
      .bind(id, encrypted.ciphertext, encrypted.iv, this.now().toISOString())
      .run();
    this.cachedChannelRows = null;
    bumpDataEpoch(this.db);
  }

  async summaries(): Promise<ChannelSummary[]> {
    const [{ configs, invalid }, subscriptions] = await Promise.all([this.configs(), this.subscriptions()]);
    const mask = (value: string) => (value.length > 6 ? `${value.slice(0, 3)}…${value.slice(-3)}` : value);
    return [
      { id: "webpush", configured: subscriptions.length > 0, hint: subscriptions.length ? `${subscriptions.length} browser${subscriptions.length === 1 ? "" : "s"}` : null },
      { id: "ntfy", configured: Boolean(configs.ntfy), hint: configs.ntfy ? `${new URL(configs.ntfy.server).host}/${configs.ntfy.topic}` : null, invalid: invalid.includes("ntfy") },
      { id: "telegram", configured: Boolean(configs.telegram), hint: configs.telegram ? `chat ${mask(configs.telegram.chatId)}` : null, invalid: invalid.includes("telegram") },
      { id: "discord", configured: Boolean(configs.discord), hint: configs.discord ? "webhook saved" : null, invalid: invalid.includes("discord") },
      { id: "email", configured: Boolean(configs.email), hint: configs.email ? configs.email.to : null, invalid: invalid.includes("email") },
    ];
  }

  async enabledChannels(): Promise<ChannelId[]> {
    return (await this.summaries()).filter((summary) => summary.configured).map((summary) => summary.id);
  }

  // --- web push -------------------------------------------------------------------------------

  // Generated on first use and kept: browsers bind a subscription to this public key, so
  // changing it would silently orphan every subscription. Uses INSERT OR IGNORE + re-read so
  // concurrent first-use callers always converge on the single winning key pair in SQLite/D1.
  async vapid(subject: string): Promise<VapidKeys> {
    const existing = await this.peekVapid();
    if (existing) return existing;
    const keys = await generateVapidKeys(subject);
    const encrypted = await encryptFields(keys as unknown as Record<string, string>, this.adminToken, await this.getKey());
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO notification_channels (id, ciphertext, iv, updated_at) VALUES (?, ?, ?, ?)`)
      .bind(VAPID_ROW, encrypted.ciphertext, encrypted.iv, this.now().toISOString())
      .run();
    this.cachedChannelRows = null;
    if (!result.meta || result.meta.changes > 0) {
      bumpDataEpoch(this.db);
    }
    const persisted = await this.readVapidRow();
    if (persisted.status === "ok") {
      return persisted.keys;
    }
    if (persisted.status === "invalid") {
      // Only reachable if ADMIN_TOKEN rotated and left an undecryptable row behind.
      // CAS-replace only that specific undecryptable ciphertext so concurrent replacements stay safe.
      await this.db
        .prepare(`UPDATE notification_channels SET ciphertext = ?, iv = ?, updated_at = ? WHERE id = ? AND ciphertext = ? AND iv = ?`)
        .bind(encrypted.ciphertext, encrypted.iv, this.now().toISOString(), VAPID_ROW, persisted.ciphertext, persisted.iv)
        .run();
      this.cachedChannelRows = null;
      bumpDataEpoch(this.db);
      const retried = await this.readVapidRow();
      if (retried.status === "ok") return retried.keys;
    }
    return keys;
  }

  private async readVapidRow(): Promise<
    | { status: "none" }
    | { status: "ok"; keys: VapidKeys }
    | { status: "invalid"; ciphertext: string; iv: string }
  > {
    const row = await this.db
      .prepare("SELECT ciphertext, iv FROM notification_channels WHERE id = ?")
      .bind(VAPID_ROW)
      .first<{ ciphertext: string; iv: string }>();
    if (!row) return { status: "none" };
    const fields = await decryptFields(row, this.adminToken, await this.getKey());
    if (fields?.publicKey && fields.privateKey) {
      return { status: "ok", keys: { publicKey: fields.publicKey, privateKey: fields.privateKey, subject: fields.subject ?? "mailto:unicorn@invalid" } };
    }
    return { status: "invalid", ciphertext: row.ciphertext, iv: row.iv };
  }

  /** Read-only VAPID lookup that reuses the cached `notification_channels` read and never writes. */
  async peekVapid(): Promise<VapidKeys | null> {
    const rows = await this.loadChannelRows();
    const row = rows.find((entry) => entry.id === VAPID_ROW);
    if (!row) return null;
    const fields = await decryptFields(row, this.adminToken, await this.getKey());
    return fields?.publicKey && fields.privateKey ? { publicKey: fields.publicKey, privateKey: fields.privateKey, subject: fields.subject ?? "mailto:unicorn@invalid" } : null;
  }

  async readVapid(): Promise<VapidKeys | null> {
    return this.peekVapid();
  }

  async loadVapid(): Promise<VapidKeys | null> {
    return this.peekVapid();
  }

  async subscriptions(): Promise<Array<PushSubscriptionRecord & { label: string | null; createdAt: string }>> {
    if (this.cachedSubscriptions) {
      return this.cachedSubscriptions;
    }
    this.cachedSubscriptions = this.db
      .prepare("SELECT endpoint, p256dh, auth, label, created_at FROM push_subscriptions ORDER BY created_at")
      .all<{ endpoint: string; p256dh: string; auth: string; label: string | null; created_at: string }>()
      .then((rows) =>
        rows.results.map((row) => ({ endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth, label: row.label, createdAt: row.created_at })),
      );
    try {
      return await this.cachedSubscriptions;
    } catch (error) {
      this.cachedSubscriptions = null;
      throw error;
    }
  }

  async addSubscription(subscription: PushSubscriptionRecord, label: string | null): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`,
      )
      .bind(subscription.endpoint, subscription.p256dh, subscription.auth, label, this.now().toISOString())
      .run();
    this.cachedSubscriptions = null;
    bumpDataEpoch(this.db);
  }

  async removeSubscription(endpoint: string): Promise<void> {
    await this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
    this.cachedSubscriptions = null;
    bumpDataEpoch(this.db);
  }

  async touchSubscription(endpoint: string): Promise<void> {
    await this.db.prepare("UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?").bind(this.now().toISOString(), endpoint).run();
  }
}
