import { ethers } from "hardhat";

/**
 * E2E test for VeritasEscrow v2 on Base Sepolia.
 *
 *   1. SETTLE  — register + oracle-signed batchSettle → payee receives funds
 *   2. VOID    — deadline passes → permissionless voidCertificate → payer 100%
 *   3. SLASH   — oracle-signed slashCertificate → payer 85% + feeRecipient 15%
 *
 * Env: ESCROW_ADDRESS (required), PRIVATE_KEY, ORACLE_PRIVATE_KEY, RPC_URL optional.
 * Uses tiny amounts (0.2 USDC per cert) — testnet only.
 */

const ESCROW_ADDRESS = process.env.ESCROW_ADDRESS ?? "";
const ACT_SETTLE = 1, ACT_VOID = 2, ACT_SLASH = 3;
// USDC per chain — override with USDC_ADDRESS env for other networks
const USDC_BY_CHAIN: Record<number, string> = {
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",  // Base mainnet
  31337: process.env.MOCK_USDC_ADDRESS ?? "",
};
const AMT = 200_000n; // 0.2 USDC

const ERC20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];

async function main() {
  if (!ESCROW_ADDRESS) throw new Error("ESCROW_ADDRESS required");
  const [deployer] = await ethers.getSigners();
  const oracle = new ethers.Wallet(process.env.ORACLE_PRIVATE_KEY!);
  const provider = ethers.provider;

  // distinct test identities
  const payee = ethers.Wallet.createRandom().address;
  const feeRecipient = ethers.Wallet.createRandom().address;
  const payer = deployer.address; // operator float is the refund destination

  const chainId = Number((await provider.getNetwork()).chainId);
  const usdcAddr = process.env.USDC_ADDRESS ?? USDC_BY_CHAIN[chainId];
  if (!usdcAddr) throw new Error(`no USDC address for chain ${chainId}; set USDC_ADDRESS`);
  const escrow = await ethers.getContractAt("VeritasEscrow", ESCROW_ADDRESS);
  const usdc = new ethers.Contract(usdcAddr, ERC20, deployer);
  const bal = async (a: string) => usdc.balanceOf(a);
  const usd = (b: bigint) => (Number(b) / 1e6).toFixed(4);

  console.log(`deployer/payer = ${payer}`);
  console.log(`oracle         = ${oracle.address}`);
  console.log(`payee          = ${payee}`);
  console.log(`feeRecipient   = ${feeRecipient}`);
  console.log(`escrow         = ${ESCROW_ADDRESS}`);

  const oracleSig = (certId: string, action: number) => {
    const digest = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certId, action]));
    const sig = oracle.signingKey.sign(digest);
    return { v: sig.v, r: sig.r, s: sig.s };
  };
  const approve = async (certId: string, action: number, label: string) => {
    const { v, r, s } = oracleSig(certId, action);
    const tx = await escrow.approveCertificate(certId, action, v, r, s);
    const rc = await tx.wait();
    console.log(`  oracle ${label} approved: ${rc!.hash}`);
  };

  // point feeRecipient at our test address so the 15% split is observable
  const frTx = await escrow.setFeeRecipient(feeRecipient);
  await frTx.wait();
  console.log(`feeRecipient set → ${feeRecipient} (${frTx.hash})`);

  const now = Math.floor(Date.now() / 1000);
  const certSettle = ethers.id("e2e-v2-settle");
  const certVoid = ethers.id("e2e-v2-void");
  const certSlash = ethers.id("e2e-v2-slash");

  // ---- register all three certs ----
  console.log("\n== registering certificates ==");
  let tx = await escrow.registerCertificate(certSettle, payer, payee, AMT, 0, now + 30 * 86400);
  await tx.wait(); console.log(`  settle cert registered (${tx.hash})`);
  tx = await escrow.registerCertificate(certVoid, payer, payee, AMT, 0, now + 20); // short deadline for test
  await tx.wait(); console.log(`  void cert registered, deadline=+20s (${tx.hash})`);
  tx = await escrow.registerCertificate(certSlash, payer, payee, AMT, 1500, now + 30 * 86400); // 15% audit fee
  await tx.wait(); console.log(`  slash cert registered feeBps=1500 (${tx.hash})`);

  // ---- fund escrow with total needed (0.6 USDC) ----
  const need = AMT * 3n;
  const escBal = await usdc.balanceOf(ESCROW_ADDRESS);
  if (escBal < need) {
    const topUp = need - escBal;
    const depBal = await bal(deployer.address);
    console.log(`\nescrow ${usd(escBal)} < needed ${usd(need)} — topping up ${usd(topUp)} (deployer has ${usd(depBal)})`);
    if (depBal < topUp) throw new Error("deployer USDC insufficient");
    await (await usdc.approve(ESCROW_ADDRESS, topUp)).wait();
    const ftx = await escrow.fund(topUp);
    await ftx.wait();
    console.log(`  funded: ${ftx.hash}`);
  }

  const snap = async (tag: string) => {
    console.log(`  [${tag}] payer=${usd(await bal(payer))} payee=${usd(await bal(payee))} feeRecipient=${usd(await bal(feeRecipient))} escrow=${usd(await bal(ESCROW_ADDRESS))}`);
  };
  await snap("before");
  const [payer0, payee0, fee0] = [await bal(payer), await bal(payee), await bal(feeRecipient)];

  // ================= TEST 1: oracle-signed batch settle =================
  console.log("\n== TEST 1: batchSettle (oracle SETTLE approval) ==");
  await approve(certSettle, ACT_SETTLE, "SETTLE");
  // negative check first: settle without approval must revert — do on void cert? it has no approval yet; try settling void cert now (should revert NotApproved)
  try {
    await escrow.batchSettle([certVoid]);
    console.log("  !! UNEXPECTED: settle without approval succeeded");
  } catch (e: any) {
    console.log(`  OK unapproved settle reverts: ${e.message?.slice(0, 80) ?? e}`);
  }
  const sTx = await escrow.batchSettle([certSettle]);
  const sRc = await sTx.wait();
  console.log(`  batchSettle tx: ${sRc!.hash}`);
  await snap("after settle");
  const c1 = await escrow.certificates(certSettle);
  console.log(`  cert settled=${c1.settled} voided=${c1.voided}`);

  // ================= TEST 2: deadline auto-void =================
  console.log("\n== TEST 2: deadline auto-void (permissionless) ==");
  const waitSec = now + 20 - Math.floor(Date.now() / 1000) + 3;
  console.log(`  waiting ${waitSec}s for deadline…`);
  await new Promise((r) => setTimeout(r, waitSec * 1000));
  const vTx = await escrow.voidCertificate(certVoid, 27, ethers.ZeroHash, ethers.ZeroHash); // anyone can call
  const vRc = await vTx.wait();
  console.log(`  voidCertificate tx: ${vRc!.hash}`);
  await snap("after void");
  const c2 = await escrow.certificates(certVoid);
  console.log(`  cert settled=${c2.settled} voided=${c2.voided}`);

  // ================= TEST 3: slash 85/15 =================
  console.log("\n== TEST 3: slashCertificate (85% payer / 15% fee) ==");
  await approve(certSlash, ACT_SLASH, "SLASH");
  const lTx = await escrow.slashCertificate(certSlash);
  const lRc = await lTx.wait();
  console.log(`  slashCertificate tx: ${lRc!.hash}`);
  await snap("after slash");
  const c3 = await escrow.certificates(certSlash);
  console.log(`  cert settled=${c3.settled} voided=${c3.voided}`);

  // ---- summary assertions (balance deltas across the whole run) ----
  const [pb, qb, fb, eb] = [await bal(payer), await bal(payee), await bal(feeRecipient), await bal(ESCROW_ADDRESS)];
  const dPayer = pb - payer0, dPayee = qb - payee0, dFee = fb - fee0;
  console.log(`\n  deltas: payer=${usd(dPayer)} payee=${usd(dPayee)} feeRecipient=${usd(dFee)} escrowLeft=${usd(eb)}`);
  // payer0 is snapshotted AFTER the escrow top-up, so the expected delta is
  // only the test flows: +0.2 void refund +0.17 slash refund (85% of 0.2).
  const results: [string, boolean][] = [
    ["TEST1 settle: payee received +0.2 USDC", dPayee === AMT],
    ["TEST2+3: payer received +0.2 void +0.17 slash = +0.37", dPayer === AMT + (AMT - 30_000n)],
    ["TEST3 slash: payer got 85% (0.17) & feeRecipient got 15% (0.03)", dFee === 30_000n],
    ["escrow fully drained", eb === 0n],
  ];
  console.log("\n===== RESULTS =====");
  for (const [name, ok] of results) console.log(` ${ok ? "PASS" : "FAIL"} ${name}`);
  console.log(`\nBasescan: https://sepolia.basescan.org/address/${ESCROW_ADDRESS}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
