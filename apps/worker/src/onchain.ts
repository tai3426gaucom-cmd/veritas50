// Minimal JSON-RPC + keccak helpers for on-chain escrow verification.
// certId derivation MUST match contracts/scripts/settle-batch.ts:
//   certId = keccak256(utf8(cert.id))  == ethers.id(cert.id)
import { keccak_256 } from "@noble/hashes/sha3";

export function certIdBytes32(certId: string): string {
  const bytes = keccak_256(new TextEncoder().encode(certId));
  return "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ChainCert {
  payer: string; payee: string; amountMicroUsdc: bigint;
  feeBps: number; deadline: bigint;
  integrator: string; integratorFeeBps: number;
  settled: boolean; voided: boolean;
}

const ESCROW_ABI_CERT =
  "certificates(bytes32)"; // returns tuple (address,address,uint256,uint16,uint64,address,uint16,bool,bool)

async function rpc(rpcUrl: string, method: string, params: unknown[]) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json() as any;
  if (json.error) throw new Error(`rpc ${method}: ${json.error.message}`);
  return json.result;
}

// selector for certificates(bytes32) — first 4 bytes of keccak(sig)
const CERT_SELECTOR = "0x5c5a5f3d"; // computed below at module load is not possible sync w/o keccak on string; hardcode via keccak_256
const selectorBytes = keccak_256(new TextEncoder().encode(ESCROW_ABI_CERT)).slice(0, 4);
const SELECTOR = "0x" + Array.from(selectorBytes, (b) => b.toString(16).padStart(2, "0")).join("");

function word(hex: string): bigint {
  return BigInt("0x" + hex.slice(2).padStart(64, "0").slice(0, 64));
}
function addr(hex: string): string {
  return "0x" + hex.slice(2).padStart(64, "0").slice(24);
}

/** Read the on-chain Certificate struct for certId. Returns null if unregistered. */
export async function readChainCert(
  rpcUrl: string, escrow: string, certId: string,
): Promise<ChainCert | null> {
  const certId32 = certIdBytes32(certId);
  const data = SELECTOR + certId32.slice(2);
  const out = await rpc(rpcUrl, "eth_call", [
    { to: escrow, data }, "latest",
  ]) as string;
  if (!out || out === "0x" || out.length < 2 + 64 * 9) return null;
  const h = out.slice(2);
  const payer = addr("0x" + h.slice(0, 64));
  const payee = addr("0x" + h.slice(64, 128));
  if (payee === "0x0000000000000000000000000000000000000000") return null;
  return {
    payer, payee,
    amountMicroUsdc: word("0x" + h.slice(128, 192)),
    feeBps: Number(word("0x" + h.slice(192, 256))),
    deadline: word("0x" + h.slice(256, 320)),
    integrator: addr("0x" + h.slice(320, 384)),
    integratorFeeBps: Number(word("0x" + h.slice(384, 448))),
    settled: word("0x" + h.slice(448, 512)) === 1n,
    voided: word("0x" + h.slice(512, 576)) === 1n,
  };
}

/** Verify a tx exists, succeeded, and targeted the escrow contract. */
export async function txSucceeded(rpcUrl: string, txHash: string, escrow: string): Promise<boolean> {
  const receipt = await rpc(rpcUrl, "eth_getTransactionReceipt", [txHash]) as any;
  if (!receipt) return false;
  if (receipt.status !== "0x1") return false;
  return (receipt.to ?? "").toLowerCase() === escrow.toLowerCase();
}

/** Full lock verification: tx succeeded to escrow AND the on-chain
 *  Certificate matches payer/payee/amount exactly. */
export async function verifyOnchainLock(
  env: { BASE_RPC_URL?: string; ESCROW_ADDRESS?: string },
  args: { txHash: string; certId: string; payer: string; payee: string; amountMicro: number;
    integrator?: string | null; integratorFeeBps?: number },
): Promise<boolean> {
  const url = env.BASE_RPC_URL ?? "https://sepolia.base.org";
  const escrow = env.ESCROW_ADDRESS;
  if (!escrow) return false;
  if (!(await txSucceeded(url, args.txHash, escrow))) return false;
  const cert = await readChainCert(url, escrow, args.certId);
  if (!cert) return false;
  const amt = BigInt(args.amountMicro);
  if (!(cert.payer.toLowerCase() === args.payer.toLowerCase()
    && cert.payee.toLowerCase() === args.payee.toLowerCase()
    && cert.amountMicroUsdc === amt
    && !cert.settled && !cert.voided)) return false;
  // Partner fee must match what was committed at request time (0 = none).
  const wantBps = args.integratorFeeBps ?? 0;
  if (cert.integratorFeeBps !== wantBps) return false;
  if (wantBps > 0 && args.integrator
      && cert.integrator.toLowerCase() !== args.integrator.toLowerCase()) return false;
  return true;
}
