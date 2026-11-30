import "dotenv/config";
import { createPublicClient, http, formatEther, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig, explorerAddress } from "../src/config.js";
import { receiptRegistryAbi } from "../src/chain.js";

/** Prints everything the README's "Verified / Not verified" table depends on. */
const cfg = loadConfig();
const client = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 30_000 }) });

const chainId = await client.getChainId();
const block = await client.getBlockNumber();
console.log(`chain_id: ${chainId} (expected ${cfg.chainId}) ${chainId === cfg.chainId ? "OK" : "MISMATCH"}`);
console.log(`rpc:      ${cfg.rpcUrl}`);
console.log(`block:    ${block}`);

if (cfg.payerPrivateKey) {
  const account = privateKeyToAccount(cfg.payerPrivateKey);
  const balance = await client.getBalance({ address: account.address });
  console.log(`wallet:   ${account.address}`);
  console.log(`balance:  ${formatEther(balance)} HSK`);
}

if (cfg.registryAddress) {
  const addr = getAddress(cfg.registryAddress);
  const code = await client.getBytecode({ address: addr });
  console.log(`registry: ${addr} ${code && code !== "0x" ? "(code present)" : "(NO CODE)"}`);
  console.log(`explorer: ${explorerAddress(cfg, addr)}`);
  if (code && code !== "0x") {
    const total = await client.readContract({ address: addr, abi: receiptRegistryAbi, functionName: "totalAnchored" });
    console.log(`anchored: ${total} receipt(s)`);
  }
} else {
  console.log("registry: not configured (anchoring will be simulated)");
}

console.log(`explorer: ${cfg.explorerBase}`);
console.log(`faucet:   https://faucet.hsk.xyz/faucet`);
