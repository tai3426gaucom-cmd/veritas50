import { expect } from "chai";
import { ethers } from "hardhat";
import { VeritasEscrow } from "../typechain-types";
import { MockUSDC } from "../typechain-types";

const MICRO = 1_000_000n; // 1 USDC

describe("VeritasEscrow", () => {
  let usdc: MockUSDC;
  let escrow: VeritasEscrow;
  let owner: any, payeeA: any, payeeB: any, stranger: any;

  beforeEach(async () => {
    [owner, payeeA, payeeB, stranger] = await ethers.getSigners();
    const Usdc = await ethers.getContractFactory("MockUSDC");
    usdc = await Usdc.deploy();
    const Escrow = await ethers.getContractFactory("VeritasEscrow");
    escrow = await Escrow.deploy(await usdc.getAddress(), owner.address);
    await usdc.mint(owner.address, 1_000n * MICRO);
    await usdc.connect(owner).approve(await escrow.getAddress(), ethers.MaxUint256);
  });

  const certId = (n: number) => ethers.keccak256(ethers.toUtf8Bytes(`cert-${n}`));

  it("registers audit-cleared certificates (owner only)", async () => {
    await expect(escrow.connect(stranger).registerCertificate(certId(1), payeeA.address, 100n * MICRO))
      .to.be.revertedWithCustomError(escrow, "NotOwner");
    await escrow.registerCertificate(certId(1), payeeA.address, 100n * MICRO);
    const c = await escrow.certificates(certId(1));
    expect(c.payee).to.equal(payeeA.address);
    expect(c.amountMicroUsdc).to.equal(100n * MICRO);
    expect(c.settled).to.equal(false);
    await expect(escrow.registerCertificate(certId(1), payeeA.address, 1n)).to.be.revertedWithCustomError(escrow, "AlreadyRegistered");
  });

  it("batch settles certificates, splitting audit fee into guarantee pool", async () => {
    await escrow.fund(200n * MICRO);
    await escrow.registerCertificate(certId(1), payeeA.address, 100n * MICRO);
    await escrow.registerCertificate(certId(2), payeeB.address, 50n * MICRO);

    const ids = [certId(1), certId(2)];
    const fees = [3000, 0]; // cert1 anomalous → 30% fee; cert2 clean → 0%
    await escrow.batchSettle(ids, fees);

    // cert1: 100 USDC, 30% fee → payee 70, pool 30
    expect(await usdc.balanceOf(payeeA.address)).to.equal(70n * MICRO);
    // cert2: 50 USDC, 0% fee → payee 50
    expect(await usdc.balanceOf(payeeB.address)).to.equal(50n * MICRO);
    expect(await escrow.guaranteePool()).to.equal(30n * MICRO);
    expect((await escrow.certificates(certId(1))).settled).to.equal(true);

    // double settle reverts
    await expect(escrow.batchSettle(ids, fees)).to.be.revertedWithCustomError(escrow, "AlreadySettled");
  });

  it("enforces fee bounds 30–50% and length match", async () => {
    await escrow.fund(100n * MICRO);
    await escrow.registerCertificate(certId(1), payeeA.address, 100n * MICRO);
    await expect(escrow.batchSettle([certId(1)], [2999])).to.be.revertedWithCustomError(escrow, "FeeOutOfRange");
    await expect(escrow.batchSettle([certId(1)], [5001])).to.be.revertedWithCustomError(escrow, "FeeOutOfRange");
    await expect(escrow.batchSettle([certId(1), certId(2)], [0])).to.be.revertedWithCustomError(escrow, "LengthMismatch");
  });

  it("reverts on insufficient escrow balance and unknown certs", async () => {
    await escrow.registerCertificate(certId(1), payeeA.address, 100n * MICRO);
    await expect(escrow.batchSettle([certId(1)], [0])).to.be.revertedWithCustomError(escrow, "InsufficientBalance");
    await escrow.fund(100n * MICRO);
    await expect(escrow.batchSettle([certId(9)], [0])).to.be.revertedWithCustomError(escrow, "UnknownCertificate");
  });

  it("guarantee pool pays out for certified losses", async () => {
    await escrow.fund(100n * MICRO);
    await escrow.registerCertificate(certId(1), payeeA.address, 100n * MICRO);
    await escrow.batchSettle([certId(1)], [5000]); // 50% fee → pool 50
    expect(await escrow.guaranteePool()).to.equal(50n * MICRO);
    await escrow.payoutFromPool(payeeB.address, 20n * MICRO, "certified loss");
    expect(await escrow.guaranteePool()).to.equal(30n * MICRO);
    expect(await usdc.balanceOf(payeeB.address)).to.equal(20n * MICRO);
    await expect(escrow.payoutFromPool(payeeB.address, 31n * MICRO, "x")).to.be.revertedWithCustomError(escrow, "InsufficientPool");
  });
});
