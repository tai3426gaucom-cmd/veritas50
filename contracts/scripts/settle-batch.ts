import { ethers } from "hardhat";

/**
 * Veritas50 on-chain settlement bridge (operator-run) — v2 oracle-gated flow.
 *
 * Compliance model (non-custodial):
 *   - The operator EOA only prefunds the escrow, pays gas and relays txs.
 *     It CANNOT choose destinations: every certificate's payer/payee/amount/
 *     fee/deadline is committed immutably on-chain at registration.
 *   - Every fund-moving verdict requires an ECDSA signature from ORACLE
 *     (the Veritas50 AI/audit engine — a key SEPARATE from the operator key).
 *     The oracle never sends transactions; anyone can relay its signature.
 *   - Unresolved certificates auto-refund to `payer` after `deadline` —
 *     callable by ANYONE, no admin panel required.
 *
 * Pipeline:
 *   1. GET  {API}/v1/settlement/chain-queue   (parent token)
 *      → audit-cleared certificates awaiting on-chain settlement.
 *   2. Resolve payee: payee_norm if 0x address → else payee agent wallet.
 *      `payer` (refund destination) = operator EOA — the escrow is
 *      operator-prefunded, so voids/slashes return funds to the float.
 *   3. registerCertificate(certId, payer, payee, amount, feeBps, deadline)
 *      for unregistered certs. feeBps: 0 normal, 1500 (15%) special audit.
 *   4. approveCertificate(certId, ACT_SETTLE=1, sig) — oracle signature over
 *      keccak256(abi.encodePacked(certId, 1)).
 *   5. Ensure escrow holds enough USDC (auto fund() from deployer).
 *   6. batchSettle(certIds) in chunks — contract enforces oracle approval,
 *      splits committed fee to feeRecipient, net to immutable payee.
 *   7. POST {API}/v1/settlement/chain-settled  (master token) with tx hash.
 *
 * Env:
 *   VERITAS50_API_URL       default http://localhost:8787
 *   VERITAS_PARENT_TOKEN    default dev-parent-token
 *   VERITAS_MASTER_TOKEN    default dev-master-token
 *   ESCROW_ADDRESS          VeritasEscrow v2 address (required)
 *   PRIVATE_KEY             operator EOA (gas + funder — NO fund discretion)
 *   ORACLE_PRIVATE_KEY      audit-engine signing key (verdict authority)
 *   USDC_ADDRESS            override; else canonical USDC per chainId
 *   BATCH_SIZE              certs per batchSettle tx (default 20)
 *   STRICT_AUDIT_FEE_BPS    0 or 1500 (15%) — applied to strict_audit certs
 *   CERT_DEADLINE_SEC       on-chain auto-void deadline offset (default 30d)
 *   CERT_IDS                comma-separated ids to settle only those
 *   DRY_RUN=1               print the plan without sending transactions
 *   ALLOW_OPERATOR_ADVANCE=1  opt-in to operator-prefunded settlement
 *
 * v3 payer-lock flow (default, no flag needed):
 *   Certificates locked on-chain via lockCertificate() already hold the
 *   PAYER's USDC inside the escrow (onchain.payer != deployer). These are
 *   settled with oracle approval + batchSettle only — zero operator funds.
 *
 * Legacy operator-advance flow (LOCKED by default):
 *   Certs NOT funded by a payer lock would be paid from the operator's
 *   own escrow float — a credit/money-transmission risk. They are skipped
 *   unless ALLOW_OPERATOR_ADVANCE=1 is set.
 *
 * Usage:
 *   ESCROW_ADDRESS=0x... PRIVATE_KEY=0x... ORACLE_PRIVATE_KEY=0x... \
 *     npm run settle:baseSepolia -w contracts
 */

const API_URL = process.env.VERITAS50_API_URL ?? "http://localhost:8787";
// Fail closed — no dev-token defaults in settlement paths.
const PARENT_TOKEN = process.env.VERITAS_PARENT_TOKEN ?? "";
const MASTER_TOKEN = process.env.VERITAS_MASTER_TOKEN ?? "";
const ESCROW_ADDRESS = process.env.ESCROW_ADDRESS ?? "";
const BATCH_SIZE = Math.max(1, Number(process.env.BATCH_SIZE ?? 20));
const CERT_IDS = (process.env.CERT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const SPECIAL_FEE_BPS = 1500;
const STATE_GUARD_FEE_BPS = 120; // platform 80bps + State Guard option 40bps
const STRICT_AUDIT_FEE_BPS = Number(process.env.STRICT_AUDIT_FEE_BPS ?? 0);
// Standard platform fee committed on-chain at registration: 80bps = 0.8%.
// Requires a contract build that allows feeBps=80 (post-fee-upgrade deploy).
const PLATFORM_FEE_BPS = Number(process.env.PLATFORM_FEE_BPS ?? 80);
const CERT_DEADLINE_SEC = Number(process.env.CERT_DEADLINE_SEC ?? 30 * 86400);
const DRY_RUN = process.env.DRY_RUN === "1";
// Operator-advance settlement is LOCKED by default: paying customer
// certificates out of the operator's own escrow float is a credit/
// money-transmission risk. Payer-locked certs (v3 lockCertificate) are
// ALWAYS settleable — they carry the payer's own USDC. Only unfunded certs
// require this flag.
const ALLOW_OPERATOR_ADVANCE = process.env.ALLOW_OPERATOR_ADVANCE === "1";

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
  state_guard?: number;
  integrator_fee_bps?: number;
  integrator_wallet?: string | null;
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
  const oracleKey = process.env.ORACLE_PRIVATE_KEY;
  if (!oracleKey) throw new Error("ORACLE_PRIVATE_KEY env var is required (v2 oracle-gated settlement)");
  if (!PARENT_TOKEN || !MASTER_TOKEN)
    throw new Error("VERITAS_PARENT_TOKEN and VERITAS_MASTER_TOKEN env vars are required");
  for (const [name, v] of [["STRICT_AUDIT_FEE_BPS", STRICT_AUDIT_FEE_BPS], ["PLATFORM_FEE_BPS", PLATFORM_FEE_BPS]] as const) {
    if (![0, 80, 120, SPECIAL_FEE_BPS].includes(v))
      throw new Error(`${name} must be 0, 80 (0.8% platform), 120 (1.2% +State Guard) or ${SPECIAL_FEE_BPS} (15% audit)`);
  }

  const [deployer] = await ethers.getSigners();
  const oracle = new ethers.Wallet(oracleKey);
  const provider = ethers.provider;
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);
  console.log(`network chainId=${chainId} deployer=${deployer.address} oracle=${oracle.address}`);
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

  // oracle signature helper: raw digest keccak256(abi.encodePacked(certId, action))
  const ACT_SETTLE = 1;
  const oracleSign = (certIdBytes32: string, action: number) => {
    const digest = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certIdBytes32, action]));
    const sig = oracle.signingKey.sign(digest);
    return { v: sig.v, r: sig.r, s: sig.s };
  };

  // ---- resolve payees & on-chain registration state ----
  const payable: { cert: ChainQueueCert; certId: string; payee: string; payer: string; amount: bigint; feeBps: number; registered: boolean; lockedFunded: boolean }[] = [];
  const skipped: { cert: ChainQueueCert; reason: string }[] = [];
  for (const cert of certs) {
    const certId = ethers.id(cert.id); // keccak256("cert_…") — deterministic certId
    const payee = resolvePayee(cert);
    if (!payee) { skipped.push({ cert, reason: "no resolvable payee address" }); continue; }
    const onchain = await escrow.certificates(certId);
    if (onchain.settled) { skipped.push({ cert, reason: "already settled on-chain" }); continue; }
    if (onchain.voided) { skipped.push({ cert, reason: "voided on-chain" }); continue; }
    const registered = onchain.payee !== ethers.ZeroAddress;
    // v3 payer-lock: a cert registered by lockCertificate has the PAYER's own
    // USDC already inside the escrow (payer != deployer). Legacy
    // registerCertificate always uses payer = deployer (operator float).
    const lockedFunded = registered && onchain.payer.toLowerCase() !== deployer.address.toLowerCase();
    payable.push({
      cert, certId, payee, payer: onchain.payer,
      amount: BigInt(cert.amount_micro_usdc),
      feeBps: cert.strict_audit ? STRICT_AUDIT_FEE_BPS : cert.state_guard ? STATE_GUARD_FEE_BPS : PLATFORM_FEE_BPS,
      registered, lockedFunded,
    });
  }
  for (const s of skipped) console.log(`  SKIP ${s.cert.id}: ${s.reason}`);

  // Split: payer-locked certs always settle (their USDC is already escrowed).
  // Unfunded certs would need the operator float → gated by ALLOW_OPERATOR_ADVANCE.
  const lockedOk = payable.filter((p) => p.lockedFunded);
  const needsAdvance = payable.filter((p) => !p.lockedFunded);
  const advanceBlocked = !ALLOW_OPERATOR_ADVANCE && !DRY_RUN ? needsAdvance : [];
  const settleList = [...lockedOk, ...(advanceBlocked.length ? [] : needsAdvance)];
  for (const p of advanceBlocked)
    console.log(`  SKIP ${p.cert.id}: operator-advance disabled (set ALLOW_OPERATOR_ADVANCE=1 to enable legacy float settlement)`);
  if (settleList.length === 0) { console.log("nothing to settle"); return; }

  const total = settleList.reduce((s, p) => s + p.amount, 0n);
  const lockedSum = lockedOk.reduce((s, p) => s + p.amount, 0n);
  console.log(`payable: ${settleList.length} cert(s) — ${lockedOk.length} payer-locked, ${settleList.length - lockedOk.length} operator-advance; total ${(Number(total) / 1e6).toFixed(2)} USDC`);

  // ---- ensure the OPERATOR POOL covers only advance-settled certs ----
  // Locked certs' USDC is already in the contract and must NOT be counted
  // as available float for other certificates.
  const advanceTotal = settleList.filter((p) => !p.lockedFunded).reduce((s, p) => s + p.amount, 0n);
  const escrowBal = await usdc.balanceOf(ESCROW_ADDRESS);
  const poolAvailable = escrowBal > lockedSum ? escrowBal - lockedSum : 0n;
  if (advanceTotal > poolAvailable) {
    const needed = advanceTotal - poolAvailable;
    const deployerBal = await usdc.balanceOf(deployer.address);
    console.log(`operator pool ${(Number(poolAvailable) / 1e6).toFixed(2)} < advance-required ${(Number(advanceTotal) / 1e6).toFixed(2)} — topping up ${(Number(needed) / 1e6).toFixed(2)}`);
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

  // ---- register unregistered ADVANCE certificates only ----
  // Payer-locked certs are already registered on-chain by lockCertificate.
  const deadline = BigInt(Math.floor(Date.now() / 1000) + CERT_DEADLINE_SEC);
  const toRegister = settleList.filter((p) => !p.registered);
  console.log(`registerCertificate: ${toRegister.length} advance cert(s) to register (payer=${deployer.address}, deadline=+${CERT_DEADLINE_SEC}s)`);
  for (const p of toRegister) {
    if (DRY_RUN) { console.log(`  DRY_RUN register ${p.cert.id} → payee ${p.payee} amount ${p.amount} feeBps ${p.feeBps} integBps ${p.cert.integrator_fee_bps ?? 0}`); continue; }
    const integBps = p.cert.integrator_fee_bps ?? 0;
    const integWallet = integBps > 0 && p.cert.integrator_wallet
      ? p.cert.integrator_wallet : ethers.ZeroAddress;
    const tx = await escrow.registerCertificate(p.certId, deployer.address, p.payee, p.amount, p.feeBps, deadline, integWallet, integBps);
    await tx.wait();
    console.log(`  registered ${p.cert.id} tx ${tx.hash}`);
  }

  // ---- oracle approvals (SETTLE verdict for every settleable cert) ----
  for (const p of settleList) {
    const already = await escrow.approvals(p.certId, ACT_SETTLE);
    if (already) continue;
    if (DRY_RUN) { console.log(`  DRY_RUN approve SETTLE ${p.cert.id}`); continue; }
    const { v, r, s } = oracleSign(p.certId, ACT_SETTLE);
    const tx = await escrow.approveCertificate(p.certId, ACT_SETTLE, v, r, s);
    await tx.wait();
    console.log(`  oracle-approved SETTLE ${p.cert.id} tx ${tx.hash}`);
  }

  // ---- batch settle (owner = gas relayer; contract enforces oracle approval) ----
  for (let i = 0; i < settleList.length; i += BATCH_SIZE) {
    const chunk = settleList.slice(i, i + BATCH_SIZE);
    const ids = chunk.map((p) => p.certId);
    const certIds = chunk.map((p) => p.cert.id);
    const amount = chunk.reduce((s, p) => s + p.amount, 0n);
    if (DRY_RUN) {
      console.log(`  DRY_RUN batchSettle[${certIds.length}] ${(Number(amount) / 1e6).toFixed(2)} USDC`);
      continue;
    }
    const tx = await escrow.batchSettle(ids);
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
