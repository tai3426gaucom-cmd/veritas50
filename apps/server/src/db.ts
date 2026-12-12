import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type DB = DatabaseSync;

export function openDb(path = process.env.VERITAS_DB ?? "data/veritas.db"): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id            TEXT PRIMARY KEY,
      parent_id     TEXT REFERENCES agents(id),
      name          TEXT NOT NULL,
      hmac_secret   TEXT NOT NULL,
      score         INTEGER NOT NULL DEFAULT 50,
      violations    INTEGER NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'active',   -- active | frozen | locked
      wallet_address TEXT,                            -- payout wallet for on-chain settlement
      created_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nonces (
      nonce      TEXT PRIMARY KEY,
      agent_id   TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS certificates (
      id                    TEXT PRIMARY KEY,
      agent_id              TEXT NOT NULL REFERENCES agents(id),
      parent_id             TEXT REFERENCES agents(id),
      amount_micro_usdc     INTEGER NOT NULL,
      currency              TEXT NOT NULL DEFAULT 'USDC',
      job_type              TEXT NOT NULL,              -- light | medium | heavy
      status                TEXT NOT NULL DEFAULT 'pending_review',
        -- pending_review | issued | completed | expired | frozen | settled | cancelled
      sla_deadline          INTEGER,
      parent_instruction_hash TEXT NOT NULL,
      payload_hash          TEXT NOT NULL,
      score_at_issue        INTEGER NOT NULL,
      guarantee             INTEGER NOT NULL DEFAULT 0, -- 1 = guarantee option (fraud cover) attached
      payment_fee_micro_usdc INTEGER NOT NULL DEFAULT 0, -- 1.5% platform fee on the payment amount
      strict_audit         INTEGER NOT NULL DEFAULT 0, -- 1 = same-recipient high-frequency (5+/10s) strict audit mode
      trace_id             TEXT,                      -- evidence-trail trace number (trc_...)
      payee_norm           TEXT,                      -- normalized counterparty for wash-trade detection
      created_at            INTEGER NOT NULL,
      completed_at          INTEGER,
      settled_at            INTEGER,
      chain_tx_hash         TEXT                       -- on-chain batchSettle tx that paid this cert
    );
    CREATE INDEX IF NOT EXISTS idx_cert_agent ON certificates(agent_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_cert_status ON certificates(status);

    CREATE TABLE IF NOT EXISTS audit_logs (
      seq        INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id   TEXT NOT NULL,
      parent_id  TEXT,
      kind       TEXT NOT NULL,          -- request | issue | complete | expire | audit | violation | score_change
      ref_id     TEXT,
      payload    TEXT NOT NULL,          -- JSON
      payload_hash TEXT NOT NULL,
      prev_hash  TEXT NOT NULL,
      hash       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id    TEXT NOT NULL,
      parent_id   TEXT,
      kind        TEXT NOT NULL,         -- rate_limit | violation | score_drop | sla_expired
      message     TEXT NOT NULL,
      read        INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_parent ON alerts(parent_id, read);

    CREATE TABLE IF NOT EXISTS api_usage (
      agent_id  TEXT NOT NULL REFERENCES agents(id),
      month     TEXT NOT NULL,               -- YYYY-MM (UTC)
      calls     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (agent_id, month)
    );

    CREATE TABLE IF NOT EXISTS system_flags (
      key         TEXT PRIMARY KEY,
      enabled     INTEGER NOT NULL DEFAULT 0,
      updated_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_policies (
      agent_id               TEXT PRIMARY KEY REFERENCES agents(id),
      spending_limit_micro   INTEGER,               -- NULL = unlimited
      whitelist_only         INTEGER NOT NULL DEFAULT 0, -- 1 = only Veritas Verified (85+) children allowed
      updated_at             INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blacklist (
      address_norm  TEXT PRIMARY KEY,   -- lowercased counterparty address/wallet
      address_masked TEXT NOT NULL,     -- display-safe masked form
      agent_id      TEXT,               -- linked Veritas50 agent, if any
      reason        TEXT,
      cert_id       TEXT,               -- originating certificate
      trace_id      TEXT,
      created_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      scope      TEXT NOT NULL,          -- agent:<id> | parent:<id>
      agent_id   TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rate_scope_time ON rate_events(scope, created_at);
  `);
  // incremental migrations for existing DB files
  const cols = db.prepare("PRAGMA table_info(certificates)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "guarantee")) {
    db.exec("ALTER TABLE certificates ADD COLUMN guarantee INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "payment_fee_micro_usdc")) {
    db.exec("ALTER TABLE certificates ADD COLUMN payment_fee_micro_usdc INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "strict_audit")) {
    db.exec("ALTER TABLE certificates ADD COLUMN strict_audit INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "trace_id")) {
    db.exec("ALTER TABLE certificates ADD COLUMN trace_id TEXT");
  }
  if (!cols.some((c) => c.name === "payee_norm")) {
    db.exec("ALTER TABLE certificates ADD COLUMN payee_norm TEXT");
  }
  if (!cols.some((c) => c.name === "chain_tx_hash")) {
    db.exec("ALTER TABLE certificates ADD COLUMN chain_tx_hash TEXT");
  }
  const agentCols = db.prepare("PRAGMA table_info(agents)").all() as Array<{ name: string }>;
  if (!agentCols.some((c) => c.name === "wallet_address")) {
    db.exec("ALTER TABLE agents ADD COLUMN wallet_address TEXT");
  }
  // ---- trust-graph extension: developer identity, anti-reset metadata ----
  for (const col of [
    ["developer_id", "TEXT"], ["agent_version", "TEXT"],
    ["model_hash", "TEXT"], ["pubkey", "TEXT"],
  ] as const) {
    if (!agentCols.some((c) => c.name === col[0])) {
      db.exec(`ALTER TABLE agents ADD COLUMN ${col[0]} ${col[1]}`);
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS entities (
      id         TEXT PRIMARY KEY,          -- ent_... developer/operator account
      kind       TEXT NOT NULL,             -- developer | operator
      name       TEXT NOT NULL,
      meta       TEXT,                      -- JSON
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_relations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      src_id       TEXT NOT NULL,           -- agent or entity id
      dst_id       TEXT NOT NULL,
      kind         TEXT NOT NULL,           -- created_by|managed_by|parent_of|delegated_to|traded_with
      valid_from   INTEGER NOT NULL,
      valid_to     INTEGER,
      evidence_ref TEXT,                    -- audit_log seq / cert id / tx hash
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rel_src ON agent_relations(src_id, kind);
    CREATE INDEX IF NOT EXISTS idx_rel_dst ON agent_relations(dst_id, kind);

    CREATE TABLE IF NOT EXISTS investigations (
      id           TEXT PRIMARY KEY,        -- inv_...
      subject_type TEXT NOT NULL,           -- agent | entity | certificate
      subject_id   TEXT NOT NULL,
      stage        TEXT NOT NULL DEFAULT 'warning', -- warning | hold | confirmed
      reason       TEXT,
      evidence     TEXT,                    -- JSON refs
      created_at   INTEGER NOT NULL,
      resolved_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_inv_subject ON investigations(subject_type, subject_id);

    -- Internal ledger: allocatable (not yet settled) value of certificates.
    -- No funds move — this tracks unconfirmed certificate value only.
    CREATE TABLE IF NOT EXISTS cert_allocations (
      id                 TEXT PRIMARY KEY,  -- alc_...
      cert_id            TEXT NOT NULL REFERENCES certificates(id),
      alloc_key          TEXT NOT NULL,     -- caller idempotency key
      from_agent         TEXT NOT NULL,
      to_ref             TEXT NOT NULL,     -- counterparty agent id or external ref
      amount_micro_usdc  INTEGER NOT NULL,
      created_at         INTEGER NOT NULL,
      voided_at          INTEGER,
      UNIQUE(cert_id, alloc_key)
    );
    CREATE INDEX IF NOT EXISTS idx_alloc_cert ON cert_allocations(cert_id, voided_at);

    -- entity (developer/operator) reputation — fully separate from agents
    CREATE TABLE IF NOT EXISTS entity_score_history (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id  TEXT NOT NULL REFERENCES entities(id),
      score      REAL NOT NULL,
      delta      REAL NOT NULL,
      reason     TEXT,
      ref_id     TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_esh_entity ON entity_score_history(entity_id);
  `);
  // ALTERs are not idempotent in SQLite — apply tolerantly on every boot
  for (const sql of [
    "ALTER TABLE entities ADD COLUMN score REAL NOT NULL DEFAULT 50",
    "ALTER TABLE entities ADD COLUMN violations INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE cert_allocations ADD COLUMN expires_at INTEGER",
    "ALTER TABLE certificates ADD COLUMN request_key TEXT",
    "ALTER TABLE cert_allocations ADD COLUMN settled_at INTEGER",
  ]) {
    try { db.exec(sql); } catch { /* column already exists */ }
  }
  // backfill trace ids for pre-existing certificates
  db.exec("UPDATE certificates SET trace_id = 'trc_' || substr(id, 6) WHERE trace_id IS NULL");
}
