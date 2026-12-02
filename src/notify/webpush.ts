// Web Push with nothing but WebCrypto (ADR-0055), so the same code runs in a Worker and in the
// hosted Node server: VAPID (RFC 8292) signs who is sending, and the payload is encrypted for
// the browser with aes128gcm (RFC 8291 over RFC 8188). No dependency: the whole protocol is a
// few HKDF calls, one ECDH and one AES-GCM.

export interface VapidKeys {
  publicKey: string; // base64url, 65-byte uncompressed P-256 point: the browser's applicationServerKey
  privateKey: string; // base64url, the JWK "d" value
  subject: string; // https URL or mailto: the push service can contact
}

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string; // base64url, the browser's public key
  auth: string; // base64url, 16-byte auth secret
}

// Push services the panel accepts a subscription for. A subscription's endpoint is a URL the
// server will POST to, so on the hosted server it must not be anything a student can choose.
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function isKnownPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && PUSH_HOSTS.some((pattern) => pattern.test(url.hostname));
  } catch {
    return false;
  }
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const encoder = new TextEncoder();

export async function generateVapidKeys(subject: string): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKey: toBase64Url(publicKey), privateKey: jwk.d!, subject };
}

function jwkFor(keys: VapidKeys, withPrivate: boolean): JsonWebKey {
  const point = fromBase64Url(keys.publicKey);
  return {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(point.slice(1, 33)),
    y: toBase64Url(point.slice(33, 65)),
    ...(withPrivate ? { d: keys.privateKey } : {}),
    ext: true,
  };
}

// The VAPID Authorization header: an ES256 JWT for the push service's origin. WebCrypto's
// ECDSA signature is already the raw r||s form JWS wants.
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, now: Date = new Date()): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = toBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = toBase64Url(encoder.encode(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60, sub: keys.subject })));
  const key = await crypto.subtle.importKey("jwk", jwkFor(keys, true), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

const RECORD_SIZE = 4096;

// RFC 8291 §3: derive the content key from an ECDH between a fresh key pair and the browser's
// key, mixed with the browser's auth secret; then one aes128gcm record (RFC 8188) carrying the
// payload and the 0x02 last-record delimiter.
export async function encryptPayload(
  subscription: Pick<PushSubscriptionRecord, "p256dh" | "auth">,
  payload: string,
  options: { salt?: Uint8Array; serverKeys?: CryptoKeyPair } = {},
): Promise<Uint8Array> {
  const uaPublic = fromBase64Url(subscription.p256dh);
  const authSecret = fromBase64Url(subscription.auth);
  const serverKeys = options.serverKeys ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", serverKeys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0], serverKeys.privateKey, 256));

  const keyInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const plaintext = concat(encoder.encode(payload), new Uint8Array([2]));
  if (plaintext.length + 16 > RECORD_SIZE) throw new Error("Push payload too large");
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, plaintext));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

// Returns the push service's status: 201 accepted, 404/410 the subscription is gone.
export async function sendWebPush(
  subscription: PushSubscriptionRecord,
  payload: string,
  keys: VapidKeys,
  options: { fetcher?: typeof fetch; ttlSeconds?: number; now?: Date } = {},
): Promise<number> {
  if (!isKnownPushEndpoint(subscription.endpoint)) return 410;
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const body = await encryptPayload(subscription, payload);
  const response = await fetcher(subscription.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuthorization(subscription.endpoint, keys, options.now),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(options.ttlSeconds ?? 86_400),
      urgency: "normal",
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  return response.status;
}
