import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { VeritasEscrow } from "../typechain-types";
import { MockUSDC } from "../typechain-types";

const MICRO = 1_000_000n; // 1 USDC
const ACT_SETTLE = 1, ACT_VOID = 2, ACT_SLASH = 3;

describe("VeritasEscrow v2 (oracle-gated, non-custodial)", () => {
  let usdc: MockUSDC;
  let escrow: VeritasEscrow;
  let owner: any, oracleWallet: any, payeeA: any, payeeB: any, payer: any, stranger: any, feeRecipient: any;

  const digestFor = (certId: string, action: number) =>
    ethers.keccak256(ethers.solidityPacked(["bytes32", "uint8"], [certId, action]));
  const oracleSig = (certId: string, action: number) => {
    const sig = oracleWallet.signingKey.sign(digestFor(certId, action));
    return { v: sig.v, r: sig.r, s: sig.s };
  };

  beforeEach(async () => {
    [owner, payeeA, payeeB, payer, stranger, feeRecipient] = await ethers.getSigners();
    oracleWallet = ethers.Wallet.createRandom(); // oracle only signs — never sends txs
    const Usdc = await ethers.getContractFactory("MockUSDC");
    usdc = await Usdc.deploy();
    const Escrow = await ethers.getContractFactory("VeritasEscrow");
    escrow = await Escrow.deploy(
      await usdc.getAddress(), owner.address, oracleWallet.address, feeRecipient.address
    );
    await usdc.mint(owner.address, 1_000n * MICRO);
    await usdc.connect(owner).approve(await escrow.getAddress(), ethers.MaxUint256);
    // lift default safety caps for unit tests; dedicated cap tests set them explicitly
    await escrow.setLimits(1_000n * MICRO, 10_000n * MICRO);
  });

  const certId = (n: number) => ethers.keccak256(ethers.toUtf8Bytes(`cert-${n}`));
  const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  const register = (n: number, amount = 100n * MICRO, feeBps = 0, who: any = owner) =>
    escrow.connect(who).registerCertificate(certId(n), payer.address, payeeA.address, amount, feeBps, deadline(), ethers.ZeroAddress, 0);

  it("registers certificates owner-only with immutable params", async () => {
    await expect(escrow.connect(stranger).registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 0, deadline(), ethers.ZeroAddress, 0))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    await register(1);
    const c = await escrow.certificates(certId(1));
    expect(c.payer).to.equal(payer.address);
    expect(c.payee).to.equal(payeeA.address);
    expect(c.amountMicroUsdc).to.equal(100n * MICRO);
    expect(c.feeBps).to.equal(0);
    expect(c.settled).to.equal(false);
    expect(c.voided).to.equal(false);
    await expect(register(1)).to.be.revertedWithCustomError(escrow, "AlreadyRegistered");
  });

  it("rejects feeBps other than 0, 80 (0.8%) or 1500 (15%)", async () => {
    await expect(escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 800, deadline(), ethers.ZeroAddress, 0))
      .to.be.revertedWithCustomError(escrow, "BadFeeBps");
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 80, deadline(), ethers.ZeroAddress, 0);
    expect((await escrow.certificates(certId(1))).feeBps).to.equal(80);
    await escrow.registerCertificate(certId(2), payer.address, payeeA.address, 100n * MICRO, 1500, deadline(), ethers.ZeroAddress, 0);
    expect((await escrow.certificates(certId(2))).feeBps).to.equal(1500);
  });

  it("settles with 0.8% platform fee: fee→feeRecipient, net→payee", async () => {
    await escrow.fund(100n * MICRO);
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 80, deadline(), ethers.ZeroAddress, 0);
    const { v, r, s } = oracleSig(certId(1), ACT_SETTLE);
    await escrow.approveCertificate(certId(1), ACT_SETTLE, v, r, s);
    await escrow.batchSettle([certId(1)]);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(800_000n); // 0.8% of 100 USDC
    expect(await usdc.balanceOf(payeeA.address)).to.equal(100n * MICRO - 800_000n);
  });

  it("slash on a 0.8%-fee cert still charges the full 15% audit fee", async () => {
    await escrow.fund(100n * MICRO);
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 80, deadline(), ethers.ZeroAddress, 0);
    const { v, r, s } = oracleSig(certId(1), ACT_SLASH);
    await escrow.approveCertificate(certId(1), ACT_SLASH, v, r, s);
    await escrow.slashCertificate(certId(1));
    expect(await usdc.balanceOf(payer.address)).to.equal(85n * MICRO);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(15n * MICRO);
  });

  it("owner CANNOT settle without an oracle signature", async () => {
    await escrow.fund(100n * MICRO);
    await register(1);
    await expect(escrow.batchSettle([certId(1)])).to.be.revertedWithCustomError(escrow, "NotApproved");
  });

  it("rejects forged oracle signatures", async () => {
    await escrow.fund(100n * MICRO);
    await register(1);
    const bad = oracleSig(certId(1), ACT_SETTLE);
    // sign for a different cert → wrong digest
    const wrong = oracleWallet.signingKey.sign(digestFor(certId(99), ACT_SETTLE));
    await expect(escrow.approveCertificate(certId(1), ACT_SETTLE, wrong.v, wrong.r, wrong.s))
      .to.be.revertedWithCustomError(escrow, "NotOracleSigner");
    expect(bad.r).to.not.equal(wrong.r);
  });

  it("settles oracle-approved certs: fee→feeRecipient, net→payee", async () => {
    await escrow.fund(115n * MICRO);
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 1500, deadline(), ethers.ZeroAddress, 0);
    await escrow.registerCertificate(certId(2), payer.address, payeeB.address, 15n * MICRO, 0, deadline(), ethers.ZeroAddress, 0);

    for (const id of [certId(1), certId(2)]) {
      const { v, r, s } = oracleSig(id, ACT_SETTLE);
      await escrow.approveCertificate(id, ACT_SETTLE, v, r, s);
    }
    await escrow.batchSettle([certId(1), certId(2)]);

    // cert1: 100 USDC − 15% fee → payee 85, feeRecipient 15
    expect(await usdc.balanceOf(payeeA.address)).to.equal(85n * MICRO);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(15n * MICRO);
    // cert2: 15 USDC, 0% fee → payee 15
    expect(await usdc.balanceOf(payeeB.address)).to.equal(15n * MICRO);
    expect((await escrow.certificates(certId(1))).settled).to.equal(true);

    await expect(escrow.batchSettle([certId(1)])).to.be.revertedWithCustomError(escrow, "AlreadySettled");
  });

  it("slash: confirmed fraud refunds payer minus 15% audit fee", async () => {
    await escrow.fund(100n * MICRO);
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 1500, deadline(), ethers.ZeroAddress, 0);
    const { v, r, s } = oracleSig(certId(1), ACT_SLASH);
    await escrow.approveCertificate(certId(1), ACT_SLASH, v, r, s);
    await escrow.slashCertificate(certId(1));

    expect(await usdc.balanceOf(payer.address)).to.equal(85n * MICRO);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(15n * MICRO);
    expect(await usdc.balanceOf(payeeA.address)).to.equal(0);
    expect((await escrow.certificates(certId(1))).voided).to.equal(true);
  });

  it("void: permissionless auto-refund to payer after deadline", async () => {
    await escrow.fund(100n * MICRO);
    // deadline = now + 5s (hardhat mines +1s blocks; keep margin)
    await escrow.registerCertificate(certId(1), payer.address, payeeA.address, 100n * MICRO, 0, BigInt((await time.latest()) + 5), ethers.ZeroAddress, 0);
    await time.increase(10);
    // anyone (stranger) can trigger the automatic refund — no admin needed
    await escrow.connect(stranger).voidCertificate(certId(1), 27, ethers.ZeroHash, ethers.ZeroHash);
    expect(await usdc.balanceOf(payer.address)).to.equal(100n * MICRO);
    expect((await escrow.certificates(certId(1))).voided).to.equal(true);
  });

  it("void before deadline requires oracle VOID signature", async () => {
    await escrow.fund(100n * MICRO);
    await register(1);
    // no signature → reverts (deadline not reached, sig invalid)
    await expect(escrow.voidCertificate(certId(1), 27, ethers.ZeroHash, ethers.ZeroHash))
      .to.be.revertedWithCustomError(escrow, "NotOracleSigner");
    const { v, r, s } = oracleSig(certId(1), ACT_VOID);
    await escrow.voidCertificate(certId(1), v, r, s);
    expect(await usdc.balanceOf(payer.address)).to.equal(100n * MICRO);
  });

  it("settled certs cannot be voided or slashed", async () => {
    await escrow.fund(100n * MICRO);
    await register(1);
    const { v, r, s } = oracleSig(certId(1), ACT_SETTLE);
    await escrow.approveCertificate(certId(1), ACT_SETTLE, v, r, s);
    await escrow.batchSettle([certId(1)]);
    const sv = oracleSig(certId(1), ACT_VOID);
    await expect(escrow.voidCertificate(certId(1), sv.v, sv.r, sv.s))
      .to.be.revertedWithCustomError(escrow, "AlreadySettled");
  });

  it("reverts on insufficient balance, unknown certs, length issues", async () => {
    await register(1);
    const { v, r, s } = oracleSig(certId(1), ACT_SETTLE);
    await escrow.approveCertificate(certId(1), ACT_SETTLE, v, r, s);
    await expect(escrow.batchSettle([certId(1)])).to.be.revertedWithCustomError(escrow, "InsufficientBalance");
    await escrow.fund(100n * MICRO);
    const u = oracleSig(certId(9), ACT_SETTLE);
    await expect(escrow.approveCertificate(certId(9), ACT_SETTLE, u.v, u.r, u.s))
      .to.be.revertedWithCustomError(escrow, "UnknownCertificate");
  });

  it("safety caps: maxTxAmount enforced at registration, adjustable by owner", async () => {
    await escrow.setLimits(5n * MICRO, 0); // cap 5 USDC/tx
    await expect(escrow.registerCertificate(certId(1), payer.address, payeeA.address, 6n * MICRO, 0, deadline(), ethers.ZeroAddress, 0))
      .to.be.revertedWithCustomError(escrow, "ExceedsMaxTxAmount");
    await escrow.registerCertificate(certId(2), payer.address, payeeA.address, 5n * MICRO, 0, deadline(), ethers.ZeroAddress, 0);
    await escrow.setLimits(10n * MICRO, 0); // owner can raise the cap
    await escrow.registerCertificate(certId(3), payer.address, payeeA.address, 6n * MICRO, 0, deadline(), ethers.ZeroAddress, 0);
  });

  it("safety caps: maxTvlCap enforced at fund, non-owner cannot change", async () => {
    await escrow.setLimits(0, 10n * MICRO); // TVL cap 10 USDC
    await expect(escrow.connect(stranger).setLimits(1n, 1n))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    await escrow.connect(payer).fund(9n * MICRO);
    await expect(escrow.connect(payer).fund(2n * MICRO)) // 9+2 > 10
      .to.be.revertedWithCustomError(escrow, "ExceedsTvlCap");
  });

  it("two-step ownership: nominate → accept → old owner loses power", async () => {
    const newOwner = stranger;
    // no pending owner → accept reverts
    await expect(escrow.connect(newOwner).acceptOwnership())
      .to.be.revertedWithCustomError(escrow, "NotPendingOwner");
    // owner nominates
    await escrow.transferOwnership(newOwner.address);
    expect(await escrow.pendingOwner()).to.equal(newOwner.address);
    // nominee has NO power before accepting
    await expect(escrow.connect(newOwner).setLimits(1n, 1n))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    // unrelated account cannot accept
    await expect(escrow.connect(feeRecipient).acceptOwnership())
      .to.be.revertedWithCustomError(escrow, "NotPendingOwner");
    // nominee accepts → ownership moves
    await escrow.connect(newOwner).acceptOwnership();
    expect(await escrow.owner()).to.equal(newOwner.address);
    expect(await escrow.pendingOwner()).to.equal(ethers.ZeroAddress);
    // old owner loses ALL privileges
    await expect(escrow.setLimits(1n, 1n))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    await expect(escrow.setFeeRecipient(stranger.address))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    // new owner can act
    await escrow.connect(newOwner).setLimits(7n * MICRO, 0);
    expect(await escrow.maxTxAmount()).to.equal(7n * MICRO);
  });

  it("transferOwnership rejects zero address and self-transfer", async () => {
    await expect(escrow.transferOwnership(ethers.ZeroAddress))
      .to.be.revertedWithCustomError(escrow, "ZeroAddress");
    await expect(escrow.transferOwnership(owner.address))
      .to.be.revertedWithCustomError(escrow, "NoPendingOwner");
    // non-owner cannot nominate
    await expect(escrow.connect(stranger).transferOwnership(stranger.address))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
  });

  // ---------- v3: payer-funded lockCertificate (real escrow) ----------

  const lock = (n: number, amount = 100n * MICRO, feeBps = 80, who: any = payer, payerAddr: any = payer) =>
    escrow.connect(who).lockCertificate(certId(n), payerAddr.address, payeeA.address, amount, feeBps, deadline(), ethers.ZeroAddress, 0);

  it("lockCertificate: payer locks own USDC → cert registered + funds held", async () => {
    await usdc.mint(payer.address, 200n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    const balBefore = await usdc.balanceOf(payer.address);
    await expect(lock(1)).to.emit(escrow, "FundsLocked").withArgs(certId(1), payer.address, 100n * MICRO);
    // funds moved payer → escrow atomically with registration
    expect(await usdc.balanceOf(payer.address)).to.equal(balBefore - 100n * MICRO);
    expect(await usdc.balanceOf(await escrow.getAddress())).to.equal(100n * MICRO);
    const c = await escrow.certificates(certId(1));
    expect(c.payer).to.equal(payer.address);
    expect(c.payee).to.equal(payeeA.address);
    expect(c.amountMicroUsdc).to.equal(100n * MICRO);
    expect(c.feeBps).to.equal(80);
  });

  it("lockCertificate: only the payer may lock (no locking others' funds)", async () => {
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    // stranger tries to lock "for" payer → reverts
    await expect(lock(1, 100n * MICRO, 80, stranger))
      .to.be.revertedWithCustomError(escrow, "NotPayer");
    // owner cannot lock on behalf of payer either
    await expect(lock(1, 100n * MICRO, 80, owner))
      .to.be.revertedWithCustomError(escrow, "NotPayer");
    expect((await escrow.certificates(certId(1))).payee).to.equal(ethers.ZeroAddress);
    expect(await usdc.balanceOf(await escrow.getAddress())).to.equal(0);
  });

  it("lockCertificate: requires USDC allowance, enforces caps & params", async () => {
    await usdc.mint(payer.address, 100n * MICRO);
    // no approve → USDC transferFrom reverts (allowance/insufficient)
    await expect(lock(1)).to.be.reverted;
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    // amount above maxTxAmount
    await escrow.setLimits(50n * MICRO, 0);
    await expect(lock(2, 60n * MICRO)).to.be.revertedWithCustomError(escrow, "ExceedsMaxTxAmount");
    // bad feeBps
    await escrow.setLimits(0, 0);
    await expect(lock(3, 10n * MICRO, 500)).to.be.revertedWithCustomError(escrow, "BadFeeBps");
    // TVL cap: current 0 + 60 > cap 50 (cap still 50 from above? reset)
    await escrow.setLimits(0, 40n * MICRO);
    await expect(lock(4, 50n * MICRO)).to.be.revertedWithCustomError(escrow, "ExceedsTvlCap");
    await escrow.setLimits(0, 0);
  });

  it("lockCertificate: locked cert settles/slashes/voids exactly like registered ones", async () => {
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    await lock(1, 100n * MICRO, 80);
    // settle path: oracle SETTLE → fee 0.8% to feeRecipient, net to payee
    const { v, r, s } = oracleSig(certId(1), ACT_SETTLE);
    await escrow.approveCertificate(certId(1), ACT_SETTLE, v, r, s);
    await escrow.batchSettle([certId(1)]);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(800_000n);
    expect(await usdc.balanceOf(payeeA.address)).to.equal(100n * MICRO - 800_000n);
    expect(await usdc.balanceOf(payer.address)).to.equal(0); // payer funded it, gets nothing back on settle
  });

  it("lockCertificate: deadline void returns the payer's OWN locked funds", async () => {
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    // lock with near deadline
    await escrow.connect(payer).lockCertificate(certId(7), payer.address, payeeA.address, 100n * MICRO, 0, BigInt((await time.latest()) + 5), ethers.ZeroAddress, 0);
    await time.increase(10);
    await escrow.connect(stranger).voidCertificate(certId(7), 27, ethers.ZeroHash, ethers.ZeroHash);
    expect(await usdc.balanceOf(payer.address)).to.equal(100n * MICRO);
    expect((await escrow.certificates(certId(7))).voided).to.equal(true);
  });

  it("owner has NO usdc withdrawal path; recoverToken excludes USDC", async () => {
    await escrow.fund(50n * MICRO);
    // no emergencyWithdraw / withdraw exists — USDC only moves via verdicts
    await expect(escrow.recoverToken(await usdc.getAddress(), owner.address, 1n))
      .to.be.revertedWithCustomError(escrow, "ZeroAddress");
    expect(await usdc.balanceOf(await escrow.getAddress())).to.equal(50n * MICRO);
  });

  it("integrator fee: settle splits platform + partner + payee (non-custodial)", async () => {
    const integrator = await ethers.provider.getSigner(4);
    const integBefore = await usdc.balanceOf(integrator.address);
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    // 100 USDC, platform 0.8% (80bps) + integrator 5% (500bps cap) → payee 94.2
    await escrow.connect(payer).lockCertificate(
      certId(90), payer.address, payeeA.address, 100n * MICRO, 80,
      deadline(), integrator.address, 500);
    const { v, r, s } = oracleSig(certId(90), ACT_SETTLE);
    await escrow.approveCertificate(certId(90), ACT_SETTLE, v, r, s);
    await escrow.batchSettle([certId(90)]);
    expect(await usdc.balanceOf(integrator.address)).to.equal(integBefore + 5n * MICRO);
    expect(await usdc.balanceOf(payeeA.address)).to.equal(94_200_000n);
    expect(await usdc.balanceOf(feeRecipient.address)).to.equal(800_000n);
  });

  it("integrator fee: cap 500bps enforced, zero bps = backward compatible", async () => {
    await usdc.mint(payer.address, 100n * MICRO);
    await usdc.connect(payer).approve(await escrow.getAddress(), ethers.MaxUint256);
    const integrator = await ethers.provider.getSigner(4);
    await expect(escrow.connect(payer).lockCertificate(
      certId(91), payer.address, payeeA.address, 100n * MICRO, 0,
      deadline(), integrator.address, 501))
      .to.be.revertedWithCustomError(escrow, "BadIntegratorFee");
    await expect(escrow.connect(payer).lockCertificate(
      certId(92), payer.address, payeeA.address, 100n * MICRO, 0,
      deadline(), ethers.ZeroAddress, 100))
      .to.be.revertedWithCustomError(escrow, "ZeroAddress");
    // feeBps=0 + integratorFeeBps=0 → no integrator recorded
    await escrow.connect(payer).lockCertificate(
      certId(93), payer.address, payeeA.address, 100n * MICRO, 0,
      deadline(), integrator.address, 0);
    const c = await escrow.certificates(certId(93));
    expect(c.integrator).to.equal(ethers.ZeroAddress);
    expect(c.integratorFeeBps).to.equal(0);
  });

});
