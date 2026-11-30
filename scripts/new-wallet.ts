import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { config as loadEnv } from "dotenv";
import { existsSync, readFileSync } from "node:fs";

/**
 * Create a throwaway testnet wallet.
 *
 * The private key is written to .env (git-ignored) and never printed. Only the address is printed,
 * so it can be pasted into the HSK faucet.
 */
loadEnv();
const envPath = ".env";
const key = generatePrivateKey();
const account = privateKeyToAccount(key);

let body = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const line = `PAYER_PRIVATE_KEY=${key}`;
if (/^PAYER_PRIVATE_KEY=.*$/m.test(body)) {
  body = body.replace(/^PAYER_PRIVATE_KEY=.*$/m, line);
} else {
  body = `${body.trimEnd()}\n${line}\n`;
}
if (!/^SELLER_ADDRESS=/m.test(body)) body += `SELLER_ADDRESS=${account.address}\n`;
if (!/^RPC_URL=/m.test(body)) body += `RPC_URL=https://testnet.hsk.xyz\n`;
if (!/^CHAIN_ID=/m.test(body)) body += `CHAIN_ID=133\n`;

mkdirSync(".", { recursive: true });
writeFileSync(envPath, body, { mode: 0o600 });

console.log("New testnet wallet created (key stored in .env, not printed).");
console.log(`address: ${account.address}`);
console.log("Fund it at https://faucet.hsk.xyz/faucet (chain 133, HSK testnet token).");
