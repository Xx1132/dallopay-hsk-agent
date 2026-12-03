import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT } from "../src/config.js";

/**
 * Deploy ReceiptRegistry.
 *
 *   npx hardhat compile            # produces artifacts/contracts/ReceiptRegistry.sol/ReceiptRegistry.json
 *   npm run deploy                 # testnet (chain 133) by default
 *   CHAIN_ID=177 CONFIRM_MAINNET=yes npm run deploy   # mainnet, only after the user approves
 */
const chainId = Number(process.env.CHAIN_ID ?? "133");
const rpcUrl = process.env.RPC_URL ?? (chainId === 177 ? "https://mainnet.hsk.xyz" : "https://testnet.hsk.xyz");
const explorer = process.env.EXPLORER_BASE ?? (chainId === 177 ? "https://hsk.blockscout.com" : "https://testnet-explorer.hskchain.net");
const writeEnv = process.argv.includes("--write-env");

const artifactPath = join(ROOT, "artifacts/contracts/ReceiptRegistry.sol/ReceiptRegistry.json");
if (!existsSync(artifactPath)) {
  console.error("Artifact missing. Run `npx hardhat compile` first.");
  process.exit(1);
}
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { abi: unknown[]; bytecode: string };

const key = process.env.PAYER_PRIVATE_KEY as `0x${string}` | undefined;
if (!key) {
  console.error("PAYER_PRIVATE_KEY is not set. Run `npm run wallet:new` and fund it from the faucet.");
  process.exit(1);
}

if (chainId === 177 && process.env.CONFIRM_MAINNET !== "yes") {
  console.error("Mainnet deployment needs explicit approval: CHAIN_ID=177 CONFIRM_MAINNET=yes npm run deploy");
  process.exit(1);
}

const account = privateKeyToAccount(key);
const publicClient = createPublicClient({ transport: http(rpcUrl, { timeout: 60_000 }) });
const wallet = createWalletClient({ account, transport: http(rpcUrl, { timeout: 60_000 }) });

const liveChainId = await publicClient.getChainId();
if (liveChainId !== chainId) {
  console.error(`RPC reports chain ${liveChainId}, expected ${chainId}. Aborting.`);
  process.exit(1);
}

const balance = await publicClient.getBalance({ address: account.address });
console.log(`chain:    ${chainId} (${rpcUrl})`);
console.log(`deployer: ${account.address}`);
console.log(`balance:  ${formatEther(balance)} HSK`);
if (balance === 0n) {
  console.error("Deployer has no HSK for gas. Fund it at https://faucet.hsk.xyz/faucet and retry.");
  process.exit(1);
}

console.log("deploying ReceiptRegistry…");
const hash = await wallet.deployContract({
  abi: artifact.abi as any,
  bytecode: artifact.bytecode as `0x${string}`,
  args: [],
  account,
  chain: null,
});
// Printed before waiting: if the wait times out, look this hash and the wallet nonce up instead of sending again.
console.log(`tx hash:  ${hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
if (receipt.status !== "success") {
  console.error(`deployment reverted: ${hash}`);
  process.exit(1);
}

const address = receipt.contractAddress!;
console.log(`deployed: ${address}`);
console.log(`tx:       ${explorer}/tx/${hash}`);
console.log(`explorer: ${explorer}/address/${address}`);

if (writeEnv) {
  const { readFileSync: read, writeFileSync: write, existsSync: exists } = await import("node:fs");
  const p = join(ROOT, ".env");
  let body = exists(p) ? read(p, "utf8") : "";
  const line = `RECEIPT_REGISTRY=${address}`;
  body = /^RECEIPT_REGISTRY=.*$/m.test(body) ? body.replace(/^RECEIPT_REGISTRY=.*$/m, line) : `${body.trimEnd()}\n${line}\n`;
  write(p, body);
  console.log("wrote RECEIPT_REGISTRY to .env");
} else {
  console.log(`\nAdd this to .env:\nRECEIPT_REGISTRY=${address}`);
}
