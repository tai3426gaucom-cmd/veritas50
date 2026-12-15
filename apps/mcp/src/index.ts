#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { VeritasClient } from "./client.js";
import { json } from "./format.js";

const client = new VeritasClient();
const server = new McpServer({ name: "veritas50-mcp", version: "0.1.0" });

// ---------- PUBLIC MCP surface ----------
// Agent-facing core only: register / issue / complete / dispute / score /
// verify. Parent, master, entity, investigation, allocation and admin tools
// live in tools-private.ts (src/private.ts) and are NOT exposed here —
// Veritas50 is a non-custodial credit-scoring platform and the public MCP
// must not carry operator fund-direction capabilities.

server.tool(
  "veritas_register",
  "Register a new AI agent with Veritas50. Returns agent_id and hmac_secret (store securely; never share). New agents start at score 50.",
  {
    name: z.string().describe("Agent display name"),
    parent_agent_id: z.string().optional().describe("Parent agent ID to link under"),
    developer_id: z.string().optional().describe("Developer entity ID (ent_…) — links agent to a developer account with its own agent cap"),
  },
  async ({ name, parent_agent_id, developer_id }) =>
    json(await client.register(name, parent_agent_id, developer_id))
);

server.tool(
  "veritas_request_payment",
  "Request a Veritas payment certificate (zero-custody: you never touch money). Requires timestamp+nonce+HMAC signature handled automatically. Rate-limited: >1 request/10s freezes the cert and alerts the parent.",
  {
    amount_micro_usdc: z.number().int().positive().describe("Amount in micro-USDC (1 USDC = 1_000_000)"),
    job_type: z.enum(["light", "medium", "heavy"]).describe("SLA class: light ~3.5min, medium ~17min, heavy ~75min"),
    payee: z.string().describe("Payee identifier"),
    memo: z.string().optional(),
    parent_instruction_hash: z.string().optional().describe("Hash of the parent instruction authorizing this payment"),
    request_key: z.string().optional().describe("Idempotency key — retrying with the same key returns the original certificate, never duplicates"),
    payer_address: z.string().optional().describe("Payer's Base wallet (0x…) — REQUIRED when the API runs in on-chain escrow mode (ONCHAIN_ESCROW=1); funds are locked on-chain at issuance"),
    state_guard: z.boolean().optional().describe("Opt into State Guard (+0.4% fee): clean savepoints are recorded and contamination triggers automatic session rollback"),
  },
  async (args) => json(await client.signed("POST", "/v1/payments/request", args))
);

server.tool(
  "veritas_complete_payment",
  "Report completion of a certificate. You must echo the exact parent_instruction_hash or the audit fails and your score drops.",
  {
    certificate_id: z.string(),
    instruction_hash_echo: z.string().describe("Must equal the parent_instruction_hash locked at request time"),
    result: z.record(z.unknown()).optional().describe("Delivery result payload"),
  },
  async ({ certificate_id, instruction_hash_echo, result }) =>
    json(await client.signed("POST", `/v1/payments/${certificate_id}/complete`, { instruction_hash_echo, result }))
);

server.tool(
  "veritas_dispute_payment",
  "Dispute a certificate during the 6h grace window: issued→frozen instantly; completed→pending_review with AI judging (BLACK rejects, WHITE restores + penalizes false disputes, GRAY waits for human review).",
  {
    certificate_id: z.string(),
    reason: z.string().optional().describe("Why the delivery/payment is disputed"),
  },
  async ({ certificate_id, reason }) =>
    json(await client.signed("POST", `/v1/payments/${certificate_id}/dispute`, { reason }))
);

server.tool(
  "veritas_get_certificate",
  "Fetch a certificate's status (issued/completed/expired/frozen/settled).",
  { certificate_id: z.string() },
  async ({ certificate_id }) => json(await client.signed("GET", `/v1/payments/${certificate_id}`))
);

server.tool(
  "veritas_my_score",
  "Get your own full score, tier and violation count.",
  {},
  async () => json(await client.signed("GET", "/v1/agents/me"))
);

server.tool(
  "veritas_state_guard",
  "State Guard status: clean savepoints recorded after each successful transaction, last automatic rollback, and whether credentials were rotated. Use after any contamination alert.",
  {},
  async () => json(await client.signed("GET", "/v1/agents/me/state-guard"))
);

server.tool(
  "veritas_state_guard_rollback",
  "Manually trigger a State Guard rollback: revokes current credentials and restores the latest clean savepoint. Returns the NEW hmac_secret once — store it securely, old credentials stop working immediately.",
  {},
  async () => json(await client.signed("POST", "/v1/agents/me/state-guard/rollback", {}))
);

server.tool(
  "veritas_verify_certificate",
  "Public third-party verification of a certificate (no auth): status, hashes, audit-log hash.",
  { certificate_id: z.string() },
  async ({ certificate_id }) => json(await client.publicVerify(certificate_id))
);

const transport = new StdioServerTransport();
await server.connect(transport);
