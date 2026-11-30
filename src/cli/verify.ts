import { readFileSync } from "node:fs";
import { loadConfig } from "../config.js";
import { canonicalJson, receiptHash } from "../receipt.js";
import { ChainAnchor, MemoryAnchor } from "../chain.js";
import { parseArgs, str, dim, green, red, yellow } from "./util.js";

/**
 * Verify a receipt file without trusting DalloPay's database:
 *   1. re-hash the canonical JSON and compare with the expected hash
 *   2. read the anchored value back from ReceiptRegistry on HashKey Chain
 *
 *   npm run verify -- --receipt=receipts-out/<flow>.json
 */
const args = parseArgs();
const path = str(args, "receipt");
if (!path) {
  console.error("usage: npm run verify -- --receipt=<path to receipt json>");
  process.exit(1);
}

const cfg = loadConfig();
const doc = JSON.parse(readFileSync(path, "utf8"));
const receipt = doc.receipt ?? doc;
const expected: string | undefined = str(args, "hash") || doc.hash;

const computed = receiptHash(receipt);
console.log(`receipt:   ${path}`);
console.log(`canonical: ${canonicalJson(receipt).length} bytes`);
console.log(`hash:      ${computed}`);

let ok = true;
if (expected) {
  const match = expected.toLowerCase() === computed.toLowerCase();
  console.log(`expected:  ${expected} ${match ? green("MATCH") : red("MISMATCH")}`);
  ok = ok && match;
} else {
  console.log(yellow("expected hash not found in the file — only recomputed"));
}

let onchain = null;
if (cfg.registryAddress) {
  const anchor = new ChainAnchor({
    rpcUrl: cfg.rpcUrl,
    chainId: cfg.chainId,
    explorerBase: cfg.explorerBase,
    registryAddress: cfg.registryAddress as `0x${string}`,
    privateKey: (cfg.payerPrivateKey || "0x" + "11".repeat(32)) as `0x${string}`,
  });
  const anchored = await anchor.isAnchored(computed).catch(() => false);
  onchain = await anchor.getReceipt(computed).catch(() => null);
  console.log(`locked:    ${computed}`);
  console.log(`on chain:  ${cfg.registryAddress} → ${anchored ? green("anchored") : red("not found")}`);
  if (onchain) {
    console.log(dim(`           pay_to=${onchain.payTo} payer=${onchain.payer} amount_raw=${onchain.amountRaw} flow=${onchain.flowId}`));
    ok = ok && anchored;
  } else {
    ok = false;
  }
} else {
  const mem = new MemoryAnchor();
  console.log(yellow("no RECEIPT_REGISTRY configured — skipped the on-chain read"));
  void mem;
}

console.log(ok ? green("RECEIPT VERIFIED") : red("RECEIPT NOT VERIFIED"));
process.exit(ok ? 0 : 1);
