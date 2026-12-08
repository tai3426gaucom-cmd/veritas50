#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { VeritasClient } from "./client.js";

const client = new VeritasClient();
const server = new McpServer({ name: "veritas50-mcp", version: "0.1.0" });

const json = (r: { status: number; data: unknown }) => ({
  content: [{ type: "text" as const, text: JSON.stringify(r.data, null, 2) }],
  isError: r.status >= 400,
});

// ---------- agent-facing tools (zero-custody: request certificates only) ----------

server.tool(
  "veritas_register",
  "Register a new AI agent with Veritas50. Returns agent_id and hmac_secret (store securely; never share). New agents start at score 50.",
  {
    name: z.string().describe("Agent display name"),
    parent_agent_id: z.string().optional().describe("Parent agent ID to link under"),
  },
  async ({ name, parent_agent_id }) => json(await client.register(name, parent_agent_id))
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
  "veritas_link_parent",
  "Link this agent under a parent agent ID (parent-child joint liability).",
  { parent_agent_id: z.string() },
  async ({ parent_agent_id }) => json(await client.signed("POST", "/v1/agents/link", { parent_agent_id }))
);

// ---------- parent-facing tools ----------

server.tool(
  "veritas_parent_agents",
  "(Parent) List agents with scores, tiers, policies and violations.",
  { parent_id: z.string().optional() },
  async ({ parent_id }) =>
    json(await client.parent("GET", `/v1/parent/agents${parent_id ? `?parent_id=${parent_id}` : ""}`))
);

server.tool(
  "veritas_parent_set_policy",
  "(Parent) Set spending limit (micro-USDC) and/or whitelist_only (only Veritas Verified 85+ agents may transact).",
  {
    agent_id: z.string(),
    spending_limit_micro: z.number().int().positive().optional(),
    whitelist_only: z.boolean().optional(),
  },
  async (args) => json(await client.parent("POST", "/v1/parent/policies", args))
);

server.tool(
  "veritas_parent_alerts",
  "(Parent) List alerts: rate-limit freezes, violations, SLA expiries.",
  { parent_id: z.string().optional() },
  async ({ parent_id }) =>
    json(await client.parent("GET", `/v1/parent/alerts${parent_id ? `?parent_id=${parent_id}` : ""}`))
);

server.tool(
  "veritas_parent_release_certificate",
  "(Parent) Approve or reject a rate-limit-frozen certificate.",
  { certificate_id: z.string(), approve: z.boolean().default(true) },
  async ({ certificate_id, approve }) =>
    json(await client.parent("POST", `/v1/parent/certificates/${certificate_id}/release`, { approve }))
);

server.tool(
  "veritas_parent_run_audit",
  "(Parent) Run the settlement-time time-diff audit and expire overdue certificates.",
  {},
  async () => json(await client.parent("POST", "/v1/audit/run"))
);

server.tool(
  "veritas_parent_verify_chain",
  "(Parent) Verify the tamper-evident hash chain of the audit log.",
  {},
  async () => json(await client.parent("GET", "/v1/parent/audit/verify"))
);

server.tool(
  "veritas_public_score",
  "Public score lookup for any agent — only Veritas Verified (85+) exposes badge/score.",
  { agent_id: z.string() },
  async ({ agent_id }) => json(await client.publicScore(agent_id))
);

const transport = new StdioServerTransport();
await server.connect(transport);
