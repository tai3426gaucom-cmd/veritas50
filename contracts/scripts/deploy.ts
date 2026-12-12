import { ethers } from "hardhat";

// Canonical USDC (ERC-20, 6 decimals) addresses on Base.
// micro-USDC units used by the core API == USDC base units (1 USDC = 1e6).
const USDC_BY_CHAIN: Record<number, string> = {
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Base Sepolia
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",  // Base mainnet
};

// v2 non-custodial deployment requires THREE distinct roles:
//   owner        = operator EOA (gas relayer + escrow funder — NO fund discretion)
//   oracle       = audit-engine signing address (sole verdict authority)
//   feeRecipient = address that receives committed feeBps (operator fee wallet)
// Generate the oracle key separately and store it as ORACLE_PRIVATE_KEY —
// it must NEVER equal PRIVATE_KEY (that would collapse the two-role model).
async function main() {
  const [deployer] = await ethers.getSigners();
  const oracleKey = process.env.ORACLE_PRIVATE_KEY;
  if (!oracleKey) throw new Error("ORACLE_PRIVATE_KEY env var is required (must differ from PRIVATE_KEY)");
  const oracle = new ethers.Wallet(oracleKey);
  if (oracle.address.toLowerCase() === deployer.address.toLowerCase())
    throw new Error("ORACLE_PRIVATE_KEY must be a DIFFERENT key than PRIVATE_KEY");
  const feeRecipient = process.env.FEE_RECIPIENT_ADDRESS ?? deployer.address;

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const usdc = process.env.USDC_ADDRESS ?? USDC_BY_CHAIN[chainId];
  if (!usdc) throw new Error(`No USDC address known for chain ${chainId}; set USDC_ADDRESS`);

  console.log(`network chainId=${chainId} deployer=${deployer.address}`);
  console.log(`oracle=${oracle.address} feeRecipient=${feeRecipient}`);
  console.log(`USDC=${usdc}`);

  const Escrow = await ethers.getContractFactory("VeritasEscrow");
  const escrow = await Escrow.deploy(usdc, deployer.address, oracle.address, feeRecipient);
  await escrow.waitForDeployment();
  const addr = await escrow.getAddress();
  console.log(`VeritasEscrow v2 deployed at: ${addr}`);
  console.log(`Next: set ESCROW_ADDRESS=${addr} and ORACLE_PRIVATE_KEY in env / GitHub Secrets.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
