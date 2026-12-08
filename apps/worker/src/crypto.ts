// Web Crypto versions of the signing primitives (Workers-compatible).
// Canonical scheme MUST stay identical to apps/server/src/crypto.ts:
//   canonical = `${timestamp}.${nonce}.${METHOD}.${path}.${sha256hex(rawBody)}`
//   signature = HMAC-SHA256(secret, canonical)

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(data));
  return toHex(d);
}

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return toHex(sig);
}

export function randomSecret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export const TIME_WINDOW_SEC = 10;
export const RATE_LIMIT_WINDOW_SEC = 10;
export const RATE_LIMIT_MAX = 1;

export interface SignedRequest {
  agentId: string;
  timestamp: number;
  nonce: string;
  signature: string;
}

export async function verifySignature(
  secret: string,
  req: SignedRequest,
  method: string,
  path: string,
  rawBody: string,
  nowSec: number
): Promise<{ ok: boolean; reason?: string }> {
  const drift = Math.abs(nowSec - req.timestamp);
  if (drift > TIME_WINDOW_SEC) {
    return { ok: false, reason: `timestamp drift ${drift}s exceeds ±${TIME_WINDOW_SEC}s window` };
  }
  const bodyHash = await sha256Hex(rawBody);
  const canonical = `${req.timestamp}.${req.nonce}.${method.toUpperCase()}.${path}.${bodyHash}`;
  const expected = await hmacHex(secret, canonical);
  // constant-time-ish compare on hex strings
  if (expected.length !== req.signature.length) return { ok: false, reason: "signature mismatch" };
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ req.signature.charCodeAt(i);
  if (diff !== 0) return { ok: false, reason: "signature mismatch" };
  return { ok: true };
}
