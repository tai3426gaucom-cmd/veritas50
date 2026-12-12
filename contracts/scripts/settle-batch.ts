import { ethers } from "hardhat";

/**
 * Veritas50 on-chain settlement bridge (operator-run).
 *
 * Pipeline:
 *   1. GET  {API}/v1/settlement/chain-queue   (parent token)
 *      → certificates that passed the time-diff audit (settled_at set)
 *        and have not been recorded as chain-settled yet.
 *   2. Resolve each certificate's payee address:
 *        payee_norm if it is a 0x address → else the payee agent's
 *        wallet_address → else SKIP (cannot pay a non-address).
 *   3. registerCertificate(certId, payee, amount) for unregistered certs.
 *      certId = keccak256("<certificate id>") — deterministic, documented.
 *   4. Ensure the escrow holds enough USDC (auto fund() from the deployer
 *      when its balance covers the shortfall).
 *   5. batchSettle() in chunks; feeBps = STRICT_AUDIT_FEE_BPS for
 *      strict-audit certs (must be 0 or 3000–5000), 0 otherwise.
 *   6. POST {API}/v1/settlement/chain-settled  (master token) with the
 *      tx hash so the evidence trail records the on-chain movement.
 *
 * Idempotent: already-registered certs are detected on-chain and skipped,
 * already-settled certs revert-proof (contract marks them settled), and
 * chain-settled certs leave the queue automatically.
 *
 * Env:
 *   VERITAS50_API_URL       default http://localhost:8787
 *   VERITAS_PARENT_TOKEN    default dev-parent-token
 *   VERITAS_MASTER_TOKEN    default dev-master-token
 *   ESCROW_ADDRESS          VeritasEscrow contract address (required)
 *   USDC_ADDRESS            override; else canonical USDC per chainId
 *   BATCH_SIZE              certs per batchSettle tx (default 20)
 *   CERT_IDS                comma-separated certificate ids to settle only
 *                           those (default: whole queue)
 *   STRICT_AUDIT_FEE_BPS    audit fee for strict_audit certs (default 0)
 *   DRY_RUN=1               print the plan without sending transactions
 *
 * Usage:
 *   ESCROW_ADDRESS=0x... PRIVATE_KEY=0x... \
 *     npm run settle:baseSepolia -w contracts
 */

const API_URL = process.env.VERITAS50_API_URL ?? "http://localhost:8787";
const PARENT_TOKEN = process.env.VERITAS_PARENT_TOKEN ?? "dev-parent-token";
const MASTER_TOKEN = process.env.VERITAS_MASTER_TOKEN ?? "dev-master-token";
const ESCROW_ADDRESS = process.env.ESCROW_ADDRESS ?? "";
const BATCH_SIZE = Math.max(1, Number(process.env.BATCH_SIZE ?? 20));
const CERT_IDS = (process.env.CERT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const STRICT_AUDIT_FEE_BPS = Number(process.env.STRICT_AUDIT_FEE_BPS ?? 0);
const DRY_RUN = process.env.DRY_RUN === "1";

const USDC_BY_CHAIN: Record<number, string> = {
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",  // Base mainnet
  31337: process.env.MOCK_USDC_ADDRESS ?? "",          // hardhat / localhost
};

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];

interface ChainQueueCert {
  id: string;
  agent_id: string;
  agent_name?: string;
  amount_micro_usdc: number;
  job_type: string;
  strict_audit: number;
  trace_id: string | null;
  payee_norm: string | null;
  payee_wallet_address: string | null;
  agent_wallet_address: string | null;
  created_at: number;
  settled_at: number;
}

async function apiGet(path: string, token: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: { "x-veritas-parent-token": token } });
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

async function apiPost(path: string, token: string, body: unknown) {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-veritas-master-token": token },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

function resolvePayee(cert: ChainQueueCert): string | null {
  // 1) the counterparty itself is an on-chain address
  if (cert.payee_norm && ethers.isAddress(cert.payee_norm))
    return ethers.getAddress(cert.payee_norm);
  // 2) the counterparty is a registered agent with a wallet
  if (cert.payee_wallet_address && ethers.isAddress(cert.payee_wallet_address))
    return ethers.getAddress(cert.payee_wallet_address);
  return null;
}

async function main() {
  if (!ESCROW_ADDRESS) throw new Error("ESCROW_ADDRESS env var is required");
  if (STRICT_AUDIT_FEE_BPS !== 0 && (STRICT_AUDIT_FEE_BPS < 3000 || STRICT_AUDIT_FEE_BPS > 5000))
    throw new Error("STRICT_AUDIT_FEE_BPS must be 0 or within 3000–5000");

  const [deployer] = await ethers.getSigners();
  const provider = ethers.provider;
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);
  console.log(`network chainId=${chainId} deployer=${deployer.address}`);
  console.log(`api=${API_URL} escrow=${ESCROW_ADDRESS}`);

  const queue = await apiGet("/v1/settlement/chain-queue", PARENT_TOKEN);
  const certs: ChainQueueCert[] = (queue.certificates ?? [])
    .filter((c) => CERT_IDS.length === 0 || CERT_IDS.includes(c.id));
  if (CERT_IDS.length) console.log(`CERT_IDS filter: ${CERT_IDS.join(", ")}`);
  console.log(`chain-queue: ${certs.length} audit-cleared certificate(s) awaiting on-chain settlement`);
  if (certs.length === 0) return;

  const escrow = await ethers.getContractAt("VeritasEscrow", ESCROW_ADDRESS);
  const usdcAddr = process.env.USDC_ADDRESS ?? USDC_BY_CHAIN[chainId];
  if (!usdcAddr) throw new Error(`no USDC address for chain ${chainId}; set USDC_ADDRESS`);
  const usdc = new ethers.Contract(usdcAddr, ERC20_ABI, deployer);
  console.log(`usdc=${usdcAddr}`);

  // ---- resolve payees & on-chain registration state ----
  const payable: { cert: ChainQueueCert; certId: string; payee: string; amount: bigint; registered: boolean; settledOnChain: boolean }[] = [];
  const skipped: { cert: ChainQueueCert; reason: string }[] = [];
  for (const cert of certs) {
    const certId = ethers.id(cert.id); // keccak256("cert_…") — deterministic certId
    const payee = resolvePayee(cert);
    if (!payee) { skipped.push({ cert, reason: "no resolvable payee address" }); continue; }
    const onchain = await escrow.certificates(certId);
    if (onchain.settled) { skipped.push({ cert, reason: "already settled on-chain" }); continue; }
    payable.push({
      cert, certId, payee,
      amount: BigInt(cert.amount_micro_usdc),
      registered: onchain.payee !== ethers.ZeroAddress,
      settledOnChain: false,
    });
  }
  for (const s of skipped) console.log(`  SKIP ${s.cert.id}: ${s.reason}`);
  if (payable.length === 0) { console.log("nothing to settle"); return; }

  const total = payable.reduce((s, p) => s + p.amount, 0n);
  console.log(`payable: ${payable.length} cert(s), total ${(Number(total) / 1e6).toFixed(2)} USDC`);

  // ---- ensure escrow is funded ----
  const escrowBal = await usdc.balanceOf(ESCROW_ADDRESS);
  if (escrowBal < total) {
    const needed = total - escrowBal;
    const deployerBal = await usdc.balanceOf(deployer.address);
    console.log(`escrow USDC ${(Number(escrowBal) / 1e6).toFixed(2)} < required ${(Number(total) / 1e6).toFixed(2)} — topping up ${(Number(needed) / 1e6).toFixed(2)}`);
    if (deployerBal < needed)
      throw new Error(`deployer USDC balance ${(Number(deployerBal) / 1e6).toFixed(2)} < needed ${(Number(needed) / 1e6).toFixed(2)} — fund the deployer wallet first`);
    if (DRY_RUN) { console.log("DRY_RUN: would approve+fund escrow"); }
    else {
      const approveTx = await usdc.approve(ESCROW_ADDRESS, needed);
      await approveTx.wait();
      const fundTx = await escrow.fund(needed);
      await fundTx.wait();
      console.log(`funded escrow: tx ${fundTx.hash}`);
    }
  }

  // ---- register unregistered certificates ----
  const toRegister = payable.filter((p) => !p.registered);
  console.log(`registerCertificate: ${toRegister.length} new, ${payable.length - toRegister.length} already registered`);
  for (const p of toRegister) {
    if (DRY_RUN) { console.log(`  DRY_RUN register ${p.cert.id} → ${p.payee} (${p.amount})`); continue; }
    const tx = await escrow.registerCertificate(p.certId, p.payee, p.amount);
    await tx.wait();
    console.log(`  registered ${p.cert.id} tx ${tx.hash}`);
  }

  // ---- batch settle ----
  for (let i = 0; i < payable.length; i += BATCH_SIZE) {
    const chunk = payable.slice(i, i + BATCH_SIZE);
    const ids = chunk.map((p) => p.certId);
    const fees = chunk.map((p) => (p.cert.strict_audit ? STRICT_AUDIT_FEE_BPS : 0));
    const certIds = chunk.map((p) => p.cert.id);
    const amount = chunk.reduce((s, p) => s + p.amount, 0n);
    if (DRY_RUN) {
      console.log(`  DRY_RUN batchSettle[${certIds.length}] ${(Number(amount) / 1e6).toFixed(2)} USDC fees=[${fees.join(",")}]`);
      continue;
    }
    const tx = await escrow.batchSettle(ids, fees);
    const receipt = await tx.wait();
    console.log(`batchSettle tx ${receipt.hash} — ${certIds.length} cert(s), ${(Number(amount) / 1e6).toFixed(2)} USDC`);
    const rec = await apiPost("/v1/settlement/chain-settled", MASTER_TOKEN, {
      certificate_ids: certIds, tx_hash: receipt.hash, chain_id: chainId,
    });
    console.log(`  recorded on-chain settlement: ${rec.recorded} cert(s)`);
  }

  console.log("done.");
}

main().catch((e) => { console.error(e); process.exit(1); });
