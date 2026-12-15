// Public MCP surface test — the public server must expose ONLY the 7
// agent-facing core tools. Parent/master/admin tools live in
// tools-private.ts and must never appear in index.ts.
//   node --test test/tools.test.mjs   (from apps/mcp)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const indexSrc = readFileSync(join(srcDir, "index.ts"), "utf8");
const privateSrc = readFileSync(join(srcDir, "tools-private.ts"), "utf8");

const PUBLIC_TOOLS = [
  "veritas_register",
  "veritas_request_payment",
  "veritas_complete_payment",
  "veritas_dispute_payment",
  "veritas_get_certificate",
  "veritas_my_score",
  "veritas_state_guard",
  "veritas_state_guard_rollback",
  "veritas_verify_certificate",
];
const PRIVATE_ONLY = [
  "veritas_parent_", "veritas_create_entity", "veritas_list_entities",
  "veritas_entity_score", "veritas_create_relation", "veritas_agent_relations",
  "veritas_agent_risk", "veritas_cert_balance", "veritas_cert_allocate",
  "veritas_cert_void_allocation", "veritas_review_certificate",
  "veritas_create_investigation", "veritas_list_investigations",
  "veritas_link_parent", "veritas_public_score",
];

test("public index.ts registers exactly the 9 public tools", () => {
  const registered = [...indexSrc.matchAll(/server\.tool\(\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(registered.sort(), [...PUBLIC_TOOLS].sort());
});

test("public index.ts contains no parent/master/admin tool names", () => {
  for (const name of PRIVATE_ONLY) {
    // prefix entries (veritas_parent_) match as substring; exact names too
    assert.equal(indexSrc.includes(`"${name}"`) || (name.endsWith("_") && indexSrc.includes(name)), false,
      `public index.ts must not contain ${name}`);
  }
});

test("private tools exist in tools-private.ts (code kept, surface separated)", () => {
  for (const name of PRIVATE_ONLY.filter((n) => !n.endsWith("_"))) {
    assert.ok(privateSrc.includes(`"${name}"`), `tools-private.ts missing ${name}`);
  }
  assert.ok(privateSrc.includes("veritas_parent_"));
});
