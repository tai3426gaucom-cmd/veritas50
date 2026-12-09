// Requests Base Sepolia testnet funds via the CDP (Coinbase Developer Platform)
// faucet API for the deploy wallet, then waits for the balance to land.
//
// Usage:
//   CDP_API_KEY_ID=organizations/.../apiKeys/... \
//   CDP_API_KEY_SECRET="-----BEGIN EC PRIVATE KEY----- ..." \
//   node --env-file=.env scripts/cdp-faucet.mjs
import { Coinbase, Address } from "@coinbase/coinbase-sdk";

const KEY_ID = process.env.CDP_API_KEY_ID;
const KEY_SECRET = process.env.CDP_API_KEY_SECRET;
const ADDRESS = process.env.FAUCET_ADDRESS ?? "0x676594D2eAabA6CdB16A1567a898903b564eb72C";

if (!KEY_ID || !KEY_SECRET) {
  console.error("Set CDP_API_KEY_ID and CDP_API_KEY_SECRET (env or contracts/.env)");
  process.exit(1);
}

Coinbase.configure({ apiKeyName: KEY_ID, privateKey: KEY_SECRET });

const addr = new Address("base-sepolia", ADDRESS);
console.log(`Requesting faucet funds for ${ADDRESS} on base-sepolia ...`);
const tx = await addr.faucet(); // default asset: ETH
console.log(`faucet tx: ${tx.getTransactionHash()}`);
console.log(`explorer: ${tx.getTransactionLink()}`);

// poll balance for up to ~3 minutes
const deadline = Date.now() + 180_000;
while (Date.now() < deadline) {
  const bal = await addr.getBalance("eth");
  console.log(`balance: ${bal.toString()} ETH`);
  if (bal.gt(0)) { console.log("FUNDED"); process.exit(0); }
  await new Promise((r) => setTimeout(r, 10_000));
}
console.error("Timed out waiting for faucet funds");
process.exit(1);
