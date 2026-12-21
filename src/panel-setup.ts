// This Worker's own setup, as the panel's settings show it: what is bound, and signing in with an
// email code through Cloudflare Access.

import { saveAccessConfig } from "./access";
import { AccessSetupError, setUpAccessLogin } from "./access-setup";

/** What this Worker is made of. */
export interface DeploymentInfo {
  origin: string;
  database: boolean;
  bindings: Record<string, boolean>; // binding or secret name → present
  retentionDays: number;
  syncEnabled: boolean;
  /** The address "Continue with email" lets in, or null until the owner sets it up. */
  emailSignIn: string | null;
  /** Where to make the Cloudflare token that sets it up, with the right permissions ticked. */
  emailTokenUrl: string;
}

/** POST /panel/access: set up (or re-point) Cloudflare Access with a token used once. */
export async function saveEmailSignIn(db: D1Database, form: FormData, url: URL, now: Date): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const refuse = (error: string) => Response.json({ ok: false, error }, { status: 400, headers });
  const email = String(form.get("email") ?? "").trim();
  const apiToken = String(form.get("token") ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return refuse("Enter the email you want the code sent to.");
  if (!apiToken) return refuse("Paste the Cloudflare API token.");
  try {
    await saveAccessConfig(db, await setUpAccessLogin({ apiToken, email, host: url.host }), now);
    return Response.json({ ok: true, email }, { headers });
  } catch (error) {
    if (error instanceof AccessSetupError) return refuse(error.message);
    console.error(JSON.stringify({ event: "access_setup_failed", message: error instanceof Error ? error.message : String(error) }));
    return refuse("Email sign-in could not be set up. Try again.");
  }
}
