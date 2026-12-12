import { ethers } from "hardhat";

/**
 * Local e2e setup: deploys MockUSDC + VeritasEscrow v2 on a local hardhat node
 * (`npx hardhat node`, then `--network localhost`) and prints the env vars
 * needed by settle-batch.ts.
 *
 * v2 needs a SEPARATE oracle key (verdict authority). This script generates a
 * throwaway one for local testing only — never reuse it anywhere else.
 *
 * Usage:
 *   npx hardhat node &                     # terminal 1
 *   npx hardhat run scripts/local-setup.ts --network localhost
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  const oracle = ethers.Wallet.createRandom(); // LOCAL TEST KEY ONLY
  console.log(`deployer=${deployer.address}`);
  console.log(`oracle=${oracle.address} (throwaway — do not reuse)`);

  const MockUSDC = await ethers.getContractFactory("MockUSDC");
  const usdc = await MockUSDC.deploy();
  await usdc.waitForDeployment();
  const usdcAddr = await usdc.getAddress();
  console.log(`MockUSDC=${usdcAddr}`);

  // fund the deployer with mock USDC for escrow top-ups / settlements
  const mintTx = await usdc.mint(deployer.address, 1_000_000_000_000n); // 1,000,000 USDC
  await mintTx.wait();

  const Escrow = await ethers.getContractFactory("VeritasEscrow");
  const escrow = await Escrow.deploy(usdcAddr, deployer.address, oracle.address, deployer.address);
  await escrow.waitForDeployment();
  const escrowAddr = await escrow.getAddress();
  console.log(`VeritasEscrow=${escrowAddr}`);

  console.log("\n--- env for settle-batch.ts ---");
  console.log(`ESCROW_ADDRESS=${escrowAddr}`);
  console.log(`MOCK_USDC_ADDRESS=${usdcAddr}`);
  console.log(`PRIVATE_KEY=<hardhat account #0 private key>`);
  console.log(`ORACLE_PRIVATE_KEY=${oracle.privateKey}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
