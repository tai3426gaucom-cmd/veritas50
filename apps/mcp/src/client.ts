import { createHmac, createHash, randomBytes } from "node:crypto";

const API_URL = process.env.VERITAS50_API_URL ?? "http://localhost:8787";
const AGENT_ID = process.env.VERITAS_AGENT_ID ?? "";
const SECRET = process.env.VERITAS_HMAC_SECRET ?? "";
const PARENT_TOKEN = process.env.VERITAS_PARENT_TOKEN ?? "";
const MASTER_TOKEN = process.env.VERITAS_MASTER_TOKEN ?? "";

const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmacHex = (secret: string, s: string) => createHmac("sha256", secret).update(s).digest("hex");

export class VeritasClient {
  constructor(
    private baseUrl = API_URL,
    private agentId = AGENT_ID,
    private secret = SECRET,
    private parentToken = PARENT_TOKEN,
    private masterToken = MASTER_TOKEN
  ) {}

  private sign(method: string, path: string, bodyStr: string) {
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = `mcp_${randomBytes(12).toString("hex")}`;
    const canonical = `${timestamp}.${nonce}.${method.toUpperCase()}.${path}.${sha256Hex(bodyStr)}`;
    return {
      "x-veritas-agent-id": this.agentId,
      "x-veritas-timestamp": String(timestamp),
      "x-veritas-nonce": nonce,
      "x-veritas-signature": hmacHex(this.secret, canonical),
    };
  }

  async signed<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    if (!this.agentId || !this.secret) throw new Error("VERITAS_AGENT_ID / VERITAS_HMAC_SECRET not set");
    const bodyStr = body !== undefined ? JSON.stringify(body) : "";
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { "content-type": "application/json", ...this.sign(method, path, bodyStr) },
      body: method === "GET" ? undefined : bodyStr,
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  }

  async parent<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    if (!this.parentToken) throw new Error("VERITAS_PARENT_TOKEN not set");
    const bodyStr = body !== undefined ? JSON.stringify(body) : "";
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { "content-type": "application/json", "x-veritas-parent-token": this.parentToken },
      body: method === "GET" ? undefined : bodyStr,
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  }

  async master<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    if (!this.masterToken) throw new Error("VERITAS_MASTER_TOKEN not set");
    const bodyStr = body !== undefined ? JSON.stringify(body) : "";
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { "content-type": "application/json", "x-veritas-master-token": this.masterToken },
      body: method === "GET" ? undefined : bodyStr,
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  }

  async publicVerify(certId: string) {
    const res = await fetch(`${this.baseUrl}/v1/certificates/${certId}/verify`);
    return { status: res.status, data: await res.json() };
  }

  // unsigned helpers
  async register(name: string, parentAgentId?: string, developerId?: string) {
    const res = await fetch(`${this.baseUrl}/v1/agents/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, parent_agent_id: parentAgentId, developer_id: developerId }),
    });
    return { status: res.status, data: await res.json() };
  }

  async publicScore(agentId: string) {
    const res = await fetch(`${this.baseUrl}/v1/agents/${agentId}/score`);
    return { status: res.status, data: await res.json() };
  }
}
