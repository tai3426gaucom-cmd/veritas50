import { ethers } from "hardhat";

// Canonical USDC (ERC-20, 6 decimals) addresses on Base.
// micro-USDC units used by the core API == USDC base units (1 USDC = 1e6).
const USDC_BY_CHAIN: Record<number, string> = {
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",  // Base mainnet
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const usdc = process.env.USDC_ADDRESS ?? USDC_BY_CHAIN[chainId];
  if (!usdc) throw new Error(`No USDC address known for chain ${chainId}; set USDC_ADDRESS`);

  console.log(`network chainId=${chainId} deployer=${deployer.address}`);
  console.log(`USDC=${usdc}`);

  const Escrow = await ethers.getContractFactory("VeritasEscrow");
  const escrow = await Escrow.deploy(usdc, deployer.address);
  await escrow.waitForDeployment();
  const addr = await escrow.getAddress();
  console.log(`VeritasEscrow deployed at: ${addr}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
