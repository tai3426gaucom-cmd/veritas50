import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { VeritasClient } from "./client.js";
import { json } from "./format.js";

/**
 * PRIVATE MCP tools — parent/master/admin surfaces.
 * NOT part of the public MCP server (src/index.ts). Run via `npm run private`
 * (src/private.ts) with VERITAS_PARENT_TOKEN / VERITAS_MASTER_TOKEN set.
 * These are intentionally excluded from the public tool surface: Veritas50
 * is a non-custodial credit-scoring platform and operators must not hold
 * per-payment fund-direction tools.
 */
export function registerPrivateTools(server: McpServer, client: VeritasClient) {
  server.tool(
    "veritas_link_parent",
    "Link this agent under a parent agent ID (parent-child joint liability).",
    { parent_agent_id: z.string() },
    async ({ parent_agent_id }) => json(await client.signed("POST", "/v1/agents/link", { parent_agent_id }))
  );

  server.tool(
    "veritas_public_score",
    "Public score lookup for any agent — only Veritas Verified (85+) exposes badge/score.",
    { agent_id: z.string() },
    async ({ agent_id }) => json(await client.publicScore(agent_id))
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

  // ---------- trust graph & operations tools ----------

  server.tool(
    "veritas_create_entity",
    "(Parent) Register a developer or operator entity (separate reputation track from agents).",
    { kind: z.enum(["developer", "operator"]), name: z.string(), meta: z.record(z.unknown()).optional() },
    async (args) => json(await client.parent("POST", "/v1/entities", args))
  );

  server.tool(
    "veritas_list_entities",
    "(Parent) List developer/operator entities.",
    {},
    async () => json(await client.parent("GET", "/v1/entities"))
  );

  server.tool(
    "veritas_entity_score",
    "(Parent) Get an entity's reputation score, rank and history.",
    { entity_id: z.string() },
    async ({ entity_id }) => json(await client.parent("GET", `/v1/entities/${entity_id}/score`))
  );

  server.tool(
    "veritas_create_relation",
    "(Parent) Record a relationship between agents/entities: created_by, managed_by, parent_of, delegated_to, traded_with.",
    {
      src_id: z.string(), dst_id: z.string(),
      kind: z.enum(["created_by", "managed_by", "parent_of", "delegated_to", "traded_with"]),
      evidence_ref: z.string().optional(), valid_to: z.number().optional(),
    },
    async (args) => json(await client.parent("POST", "/v1/relations", args))
  );

  server.tool(
    "veritas_agent_relations",
    "(Parent) List all relationships touching an agent/entity ID.",
    { id: z.string() },
    async ({ id }) => json(await client.parent("GET", `/v1/agents/${id}/relations`))
  );

  server.tool(
    "veritas_agent_risk",
    "(Parent) Read-only fraud-network risk signals for an agent (shared developer/pubkey/parent, disputes, investigations). Never auto-penalizes.",
    { agent_id: z.string() },
    async ({ agent_id }) => json(await client.parent("GET", `/v1/agents/${agent_id}/risk`))
  );

  server.tool(
    "veritas_cert_balance",
    "(Parent) Internal ledger: allocatable value of an inspection-pending certificate (no funds move).",
    { certificate_id: z.string() },
    async ({ certificate_id }) => json(await client.parent("GET", `/v1/certificates/${certificate_id}/balance`))
  );

  server.tool(
    "veritas_cert_allocate",
    "(Parent) Allocate part of a pending certificate's value to another trade. Idempotent via alloc_key; max 90% of face value.",
    {
      certificate_id: z.string(),
      amount_micro_usdc: z.number().int().positive(),
      to_ref: z.string().describe("Counterparty agent id or child certificate id"),
      alloc_key: z.string().describe("Idempotency key — same key never double-allocates"),
      expires_at: z.number().optional(),
    },
    async ({ certificate_id, ...body }) => json(await client.parent("POST", `/v1/certificates/${certificate_id}/allocate`, body))
  );

  server.tool(
    "veritas_cert_void_allocation",
    "(Parent) Void a single allocation, returning its value to the certificate's pool.",
    { certificate_id: z.string(), allocation_id: z.string(), reason: z.string().optional() },
    async ({ certificate_id, allocation_id, ...body }) =>
      json(await client.parent("POST", `/v1/certificates/${certificate_id}/allocations/${allocation_id}/void`, body))
  );

  server.tool(
    "veritas_review_certificate",
    "(Master) Operator review of a pending_review certificate: release→back to settlement, reject→rejected+void+penalty.",
    {
      certificate_id: z.string(),
      action: z.enum(["release", "reject"]),
      reason: z.string().optional(),
    },
    async ({ certificate_id, ...body }) => json(await client.master("POST", `/v1/certificates/${certificate_id}/review`, body))
  );

  server.tool(
    "veritas_create_investigation",
    "(Master) Open an investigation (warning|hold|confirmed). 'confirmed' requires a prior 'hold' and triggers evidence-based penalties.",
    {
      subject_type: z.enum(["agent", "entity", "certificate"]),
      subject_id: z.string(),
      stage: z.enum(["warning", "hold", "confirmed"]),
      reason: z.string().optional(),
      evidence: z.record(z.unknown()).optional(),
    },
    async (args) => json(await client.master("POST", "/v1/investigations", args))
  );

  server.tool(
    "veritas_list_investigations",
    "(Parent) List investigations (fraud review pipeline).",
    {},
    async () => json(await client.parent("GET", "/v1/investigations"))
  );
}
