// The student's own settings (one row in D1), and the two checks every human page shares: the form
// token and a constant-time comparison. The pages' JSON handlers are in settings-api.ts.

import { isGradeScale, type GradeScaleId } from "./grade-scale";
import { isSourceId, type SourceId } from "./sources";

export interface AppSettings {
  retentionDays: number;
  syncEnabled: boolean;
  // IANA timezone (e.g. "Australia/Melbourne"): what "today" and "tomorrow" mean everywhere.
  timezone: string;
  // Sources the student paused. Their credentials stay saved; the cycle skips them.
  disabledSources: SourceId[];
  // How a mark reads on Grades: a percentage plus the school's band (HD, H1, First).
  gradeScale: GradeScaleId;
  // The chat app a prompt from the panel opens in when the student clicks it. null: ask each time.
  askClient?: AskClient | null;
}

export const ASK_CLIENTS = ["chatgpt", "claude", "gemini"] as const;
export type AskClient = (typeof ASK_CLIENTS)[number];
export function isAskClient(value: unknown): value is AskClient {
  return typeof value === "string" && (ASK_CLIENTS as readonly string[]).includes(value);
}

export interface SettingsRepository {
  get(): Promise<AppSettings>;
  save(settings: AppSettings): Promise<void>;
}

export interface LastCycleInfo {
  at: string | null;
  byPlugin: Record<string, { lastSyncAt: string | null; lastError: string | null }>;
}

const DEFAULT_TIMEZONE = "Australia/Melbourne";

export const DEFAULT_SETTINGS: AppSettings = {
  retentionDays: 180,
  syncEnabled: true,
  timezone: DEFAULT_TIMEZONE,
  disabledSources: [],
  gradeScale: "percent",
  askClient: null,
};

export class D1SettingsRepository implements SettingsRepository {
  constructor(private readonly db: D1Database) {}

  async get(): Promise<AppSettings> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'app'").first<{ value_json: string }>();
    return parseSettings(row ? JSON.parse(row.value_json) : null);
  }

  async save(settings: AppSettings): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES ('app', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(parseSettings(settings)), new Date().toISOString())
      .run();
  }
}

export function parseSettings(value: unknown): AppSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const retentionDays = Number(record.retentionDays);
  const timezone = typeof record.timezone === "string" ? record.timezone : "";
  return {
    retentionDays: Number.isInteger(retentionDays) && retentionDays >= 7 && retentionDays <= 3650 ? retentionDays : DEFAULT_SETTINGS.retentionDays,
    syncEnabled: typeof record.syncEnabled === "boolean" ? record.syncEnabled : DEFAULT_SETTINGS.syncEnabled,
    timezone: isValidTimeZone(timezone) ? timezone : DEFAULT_SETTINGS.timezone,
    disabledSources: asStringArray(record.disabledSources).filter(isSourceId),
    gradeScale: isGradeScale(record.gradeScale) ? record.gradeScale : DEFAULT_SETTINGS.gradeScale,
    askClient: isAskClient(record.askClient) ? record.askClient : null,
  };
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export function isValidTimeZone(timezone: string): boolean {
  if (!timezone) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

// --- form token --------------------------------------------------------------------
//
// The panel is single-user behind the ADMIN_TOKEN sign-in, so a token bound to the admin
// credential itself is enough: HMAC(ADMIN_TOKEN, "settings-csrf"), compared in constant time. The
// Origin check stays as the second layer for every POST.

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function computeCsrfToken(adminToken: string): Promise<string> {
  return hmacSha256Hex(adminToken, "settings-csrf");
}

export function constantTimeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}
