import { createHmac, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function randomSecret(): string {
  return randomBytes(32).toString("hex");
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export const TIME_WINDOW_SEC = 10;
export const RATE_LIMIT_WINDOW_SEC = 10;
export const RATE_LIMIT_MAX = 1; // 2nd request within window is frozen

export interface SignedRequest {
  agentId: string;
  timestamp: number; // unix seconds
  nonce: string;
  signature: string;
}

/**
 * Canonical string covered by the signature:
 *   timestamp.nonce.METHOD/path.sha256(body)
 * Timestamp is part of the signature so it cannot be tampered with.
 */
export function canonicalString(
  timestamp: number,
  nonce: string,
  method: string,
  path: string,
  body: unknown
): string {
  const bodyHash = sha256Hex(typeof body === "string" ? body : JSON.stringify(body ?? {}));
  return `${timestamp}.${nonce}.${method.toUpperCase()}.${path}.${bodyHash}`;
}

export function verifySignature(
  secret: string,
  req: SignedRequest,
  method: string,
  path: string,
  body: unknown,
  nowSec: number
): { ok: boolean; reason?: string } {
  const drift = Math.abs(nowSec - req.timestamp);
  if (drift > TIME_WINDOW_SEC) {
    return { ok: false, reason: `timestamp drift ${drift}s exceeds ±${TIME_WINDOW_SEC}s window` };
  }
  const expected = hmacHex(secret, canonicalString(req.timestamp, req.nonce, method, path, body));
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(req.signature, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "signature mismatch" };
  }
  return { ok: true };
}
