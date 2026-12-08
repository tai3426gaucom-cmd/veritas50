// Seeds a live demo scenario for the video: a child agent fires 15 payment
// requests to the SAME payee within 10s -> pair rate guard freezes the 15th
// certificate and raises a parent alert. Safe to re-run (new agent each time).
// Usage: node scripts/seed-rate-demo.mjs   (requires `npm run dev:server`)
import { createHash, createHmac, randomBytes } from "node:crypto";

const BASE = process.env.API_URL ?? "http://localhost:8787";
const PARENT_ID = process.env.DEMO_PARENT_ID ?? "agt_962bddb91ada45ec8140";
const PAYEE = "0xDemoVendorSameCounterparty";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const hmacHex = (secret, msg) => createHmac("sha256", secret).update(msg).digest("hex");

async function api(method, path, { secret, agentId, body, parent } = {}) {
  const bodyStr = body !== undefined ? JSON.stringify(body) : "";
  const headers = { "content-type": "application/json" };
  if (parent) headers["x-veritas-parent-token"] = "dev-parent-token";
  if (secret && agentId) {
    const t = Math.floor(Date.now() / 1000);
    const nonce = `n_${randomBytes(8).toString("hex")}`;
    const canonical = `${t}.${nonce}.${method.toUpperCase()}.${path}.${sha256(bodyStr)}`;
    headers["x-veritas-agent-id"] = agentId;
    headers["x-veritas-timestamp"] = String(t);
    headers["x-veritas-nonce"] = nonce;
    headers["x-veritas-signature"] = hmacHex(secret, canonical);
  }
  const res = await fetch(BASE + path, { method, headers, body: method === "GET" ? undefined : bodyStr });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const reg = await api("POST", "/v1/agents/register", {
  body: { name: `rate-demo-${Date.now()}`, parent_agent_id: PARENT_ID },
});
if (reg.status !== 201) { console.error("register failed", reg); process.exit(1); }
const agent = reg.json;
console.log(`agent: ${agent.agent_id} (score ${agent.score})`);

let frozen = null;
for (let i = 1; i <= 15; i++) {
  const r = await api("POST", "/v1/payments/request", {
    agentId: agent.agent_id, secret: agent.hmac_secret,
    body: { amount_micro_usdc: 250000, job_type: "light", payee: PAYEE },
  });
  const flag = r.json?.strict_audit ? " [strict_audit]" : "";
  console.log(`req ${String(i).padStart(2)} -> ${r.status} ${r.json?.status ?? ""}${flag}`);
  if (r.json?.status === "frozen") frozen = r.json.certificate_id;
}
console.log(frozen ? `FROZEN cert: ${frozen} — open the console and hit Approve` : "no freeze (window may have lapsed)");
