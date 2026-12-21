// Weak ETags for the few answers worth a 304: the service worker and a unit's page.

import { Hash128 } from "./kernel/item-fields";

export function weakEtag(body: string): string {
  const hash = new Hash128();
  hash.writeString(body);
  return `W/"${hash.digestHex()}"`;
}

export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const target = etag.startsWith("W/") ? etag.slice(2) : etag;
  for (const raw of trimmed.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    const normalized = token.startsWith("W/") ? token.slice(2) : token;
    if (normalized === target) return true;
  }
  return false;
}
