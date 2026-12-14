// The forum judge's API key, when the student sets it on the panel rather than as a Worker secret
// (ADR-0067, amendment of 2026-12-14). It is sealed like a source sign-in (src/sources.ts), read
// only by the perception step and the panel's own key form, and never by an agent (ADR-0022).
import { decryptFields, encryptFields } from "../sources";

export interface JudgeKeyStatus {
  set: boolean;
  /** Where the key in use comes from: a Worker secret wins over the panel. */
  from: "env" | "panel" | null;
  last4: string | null;
  updatedAt: string | null;
}

export class JudgeKeyStore {
  constructor(
    private readonly db: D1Database,
    private readonly adminToken: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The saved key, or null when none is saved or it cannot be opened (ADMIN_TOKEN rotated). */
  async get(): Promise<string | null> {
    const row = await this.row();
    if (!row) return null;
    const fields = await decryptFields({ ciphertext: row.ciphertext, iv: row.iv }, this.adminToken);
    return typeof fields?.key === "string" && fields.key ? fields.key : null;
  }

  async status(envKey?: string): Promise<JudgeKeyStatus> {
    if (envKey) return { set: true, from: "env", last4: envKey.slice(-4), updatedAt: null };
    const row = await this.row();
    return row ? { set: true, from: "panel", last4: row.last4, updatedAt: row.updated_at } : { set: false, from: null, last4: null, updatedAt: null };
  }

  async save(key: string): Promise<void> {
    const sealed = await encryptFields({ key }, this.adminToken);
    await this.db
      .prepare(
        `INSERT INTO judge_key (id, ciphertext, iv, last4, updated_at) VALUES ('gemini', ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last4 = excluded.last4, updated_at = excluded.updated_at`,
      )
      .bind(sealed.ciphertext, sealed.iv, key.slice(-4), this.now().toISOString())
      .run();
  }

  async remove(): Promise<void> {
    await this.db.prepare("DELETE FROM judge_key").run();
  }

  private async row(): Promise<{ ciphertext: string; iv: string; last4: string; updated_at: string } | null> {
    try {
      return await this.db.prepare("SELECT ciphertext, iv, last4, updated_at FROM judge_key WHERE id = 'gemini'").first();
    } catch (error) {
      // Before migration 0027 there is no table, and so no key.
      if (error instanceof Error && /no such table: judge_key/i.test(error.message)) return null;
      throw error;
    }
  }
}

/**
 * The env with the judge key in use: the Worker secret when set (evals, the deploy workflow),
 * otherwise the key saved on the panel. Hosted tenants have no key until ADR-0056 says who pays.
 */
export async function withJudgeKey<E extends { DB: D1Database; ADMIN_TOKEN: string; GEMINI_API_KEY?: string; HOSTED?: string }>(env: E): Promise<E> {
  if (env.GEMINI_API_KEY || env.HOSTED === "1" || !env.ADMIN_TOKEN) return env;
  const key = await new JudgeKeyStore(env.DB, env.ADMIN_TOKEN).get().catch(() => null);
  return key ? { ...env, GEMINI_API_KEY: key } : env;
}
