import type { DB } from "./db.js";
import { sha256Hex } from "./crypto.js";

/**
 * Append-only, hash-chained audit log.
 * Each entry's hash = sha256(prev_hash + payload_hash + timestamp + agent_id).
 * Tampering with any historical entry breaks every subsequent hash,
 * which is verified by verifyChain().
 */
export function appendLog(
  db: DB,
  entry: { agentId: string; parentId?: string | null; kind: string; refId?: string | null; payload: unknown }
): { seq: number; hash: string } {
  const last = db
    .prepare("SELECT hash FROM audit_logs ORDER BY seq DESC LIMIT 1")
    .get() as { hash: string } | undefined;
  const prevHash = last?.hash ?? "GENESIS";
  const createdAt = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(entry.payload);
  const payloadHash = sha256Hex(payload);
  const hash = sha256Hex(`${prevHash}|${payloadHash}|${createdAt}|${entry.agentId}`);
  const res = db
    .prepare(
      `INSERT INTO audit_logs (agent_id, parent_id, kind, ref_id, payload, payload_hash, prev_hash, hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(entry.agentId, entry.parentId ?? null, entry.kind, entry.refId ?? null, payload, payloadHash, prevHash, hash, createdAt);
  return { seq: Number(res.lastInsertRowid), hash };
}

export interface ChainCheck {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
}

/** Recompute the whole chain; any tampering is detected. */
export function verifyChain(db: DB): ChainCheck {
  const rows = db
    .prepare("SELECT * FROM audit_logs ORDER BY seq ASC")
    .all() as Array<{
    seq: number; agent_id: string; kind: string; payload: string; payload_hash: string;
    prev_hash: string; hash: string; created_at: number;
  }>;
  let prev = "GENESIS";
  for (const r of rows) {
    if (r.prev_hash !== prev) return { ok: false, checked: rows.length, brokenAtSeq: r.seq };
    const recomputed = sha256Hex(`${r.prev_hash}|${r.payload_hash}|${r.created_at}|${r.agent_id}`);
    if (recomputed !== r.hash) return { ok: false, checked: rows.length, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}
