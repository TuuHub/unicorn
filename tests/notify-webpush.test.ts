// Web Push (ADR-0055) checked from the receiving side: the test plays the browser, decrypting
// with its own private key per RFC 8291, and verifies the VAPID JWT with the public key the
// panel hands to pushManager.subscribe.

import { describe, expect, it } from "vitest";
import { encryptPayload, fromBase64Url, generateVapidKeys, isKnownPushEndpoint, sendWebPush, toBase64Url, vapidAuthorization } from "../src/notify/webpush";

const encoder = new TextEncoder();

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

async function browser() {
  const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const publicKey = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys, publicKey, auth, subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: toBase64Url(publicKey), auth: toBase64Url(auth) } };
}

async function decrypt(body: Uint8Array, receiver: Awaited<ReturnType<typeof browser>>): Promise<string> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idLength = body[20];
  const asPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  expect(recordSize).toBe(4096);
  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as never, receiver.keys.privateKey, 256));
  const info = new Uint8Array([...encoder.encode("WebPush: info\0"), ...receiver.publicKey, ...asPublic]);
  const ikm = await hkdf(receiver.auth, shared, info, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return new TextDecoder().decode(plain.slice(0, -1));
}

describe("web push", () => {
  it("encrypts a payload only the subscribed browser can read", async () => {
    const receiver = await browser();
    const payload = JSON.stringify({ title: "Deadline moved", body: "FIT2004 Assignment 2 → Mon 8 Dec" });
    const body = await encryptPayload(receiver.subscription, payload);
    expect(await decrypt(body, receiver)).toBe(payload);

    const stranger = await browser();
    await expect(decrypt(body, { ...stranger, auth: receiver.auth })).rejects.toThrow();
  });

  it("signs a VAPID JWT for the push service's origin that verifies with the public key", async () => {
    const keys = await generateVapidKeys("https://unicorn.example");
    const now = new Date("2026-12-02T10:00:00Z");
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, now);
    const match = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
    expect(match[4]).toBe(keys.publicKey);
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(match[2])));
    expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://unicorn.example" });
    expect(claims.exp).toBe(Math.floor(now.getTime() / 1000) + 12 * 3600);
    const verifyKey = await crypto.subtle.importKey("raw", fromBase64Url(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, fromBase64Url(match[3]), encoder.encode(`${match[1]}.${match[2]}`));
    expect(ok).toBe(true);
  });

  it("posts aes128gcm to the endpoint and reports the push service's status", async () => {
    const receiver = await browser();
    const keys = await generateVapidKeys("https://unicorn.example");
    let seen: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const status = await sendWebPush(receiver.subscription, '{"title":"t"}', keys, { fetcher });
    expect(status).toBe(201);
    const headers = seen!.init.headers as Record<string, string>;
    expect(seen!.url).toBe(receiver.subscription.endpoint);
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.authorization).toMatch(/^vapid t=/);
    expect(await decrypt(seen!.init.body as Uint8Array, receiver)).toBe('{"title":"t"}');
  });

  it("accepts only the browsers' push services as endpoints", () => {
    expect(isKnownPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isKnownPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isKnownPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isKnownPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
    expect(isKnownPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isKnownPushEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(isKnownPushEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(isKnownPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
  });
});
