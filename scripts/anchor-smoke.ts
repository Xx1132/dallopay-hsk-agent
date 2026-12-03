import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  getAddress,
  decodeEventLog,
  encodeFunctionData,
  serializeTransaction,
  parseAbi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT } from "../src/config.js";
import { receiptRegistryAbi } from "../src/chain.js";
import { receiptHash, canonicalJson } from "../src/receipt.js";

/**
 * Registry smoke test: anchor ONE synthetic receipt hash and read it back.
 *
 *   CHAIN_ID=177 RPC_URL=https://mainnet.hsk.xyz RECEIPT_REGISTRY=0x… CONFIRM_MAINNET=yes npm run anchor:smoke
 *   … npm run anchor:smoke -- --simulate-only     # stop after the simulation and the gas check
 *
 * "synthetic smoke test / no payment": the document is made up for this check, the amount is 0, the
 * transaction carries no value, no stablecoin moves and HSP is not called. A record in the registry
 * shows that a hash and its metadata were written; it does not show that a payment happened.
 *
 * The document is saved before anything is sent. A second run picks the same document up, so the
 * contract's duplicate check allows at most one anchor for it however often the script is started.
 */
const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F" as const;
const oracleAbi = parseAbi([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);

const chainId = Number(process.env.CHAIN_ID ?? "133");
const rpcUrl = process.env.RPC_URL ?? (chainId === 177 ? "https://mainnet.hsk.xyz" : "https://testnet.hsk.xyz");
const explorer = process.env.EXPLORER_BASE ?? (chainId === 177 ? "https://hsk.blockscout.com" : "https://testnet-explorer.hskchain.net");
const simulateOnly = process.argv.includes("--simulate-only");
const outDir = join(ROOT, "receipts-out");

const fail = (message: string, code = 1): never => {
  console.error(message);
  process.exit(code);
};

const registryEnv = (process.env.RECEIPT_REGISTRY ?? "").trim();
if (!registryEnv) fail("RECEIPT_REGISTRY is not set.");
const registry = getAddress(registryEnv);
const key = (process.env.PAYER_PRIVATE_KEY ?? "").trim() as Hex | "";
if (!key) fail("PAYER_PRIVATE_KEY is not set (git-ignored env file only; never on the command line).");
if (chainId === 177 && !simulateOnly && process.env.CONFIRM_MAINNET !== "yes") {
  fail("A mainnet write needs explicit approval: add CONFIRM_MAINNET=yes to this one command.");
}

const account = privateKeyToAccount(key as Hex);
const client = createPublicClient({ transport: http(rpcUrl, { timeout: 60_000 }) });
const wallet = createWalletClient({ account, transport: http(rpcUrl, { timeout: 60_000 }) });

const liveChainId = await client.getChainId();
if (liveChainId !== chainId) fail(`RPC reports chain ${liveChainId}, expected ${chainId}. Nothing was sent.`);
const code = await client.getCode({ address: registry });
if (!code || code === "0x") fail(`No contract code at ${registry} on chain ${chainId}. Nothing was sent.`);

const read = <T>(functionName: "totalAnchored" | "isAnchored" | "getReceipt" | "verifyReceipt", args: readonly unknown[] = []) =>
  client.readContract({ address: registry, abi: receiptRegistryAbi, functionName, args } as any) as Promise<T>;

// The document: reuse the saved one when a previous run stopped before the end.
const pendingPath = join(outDir, `smoke-pending-${chainId}.json`);
interface Pending {
  doc: Record<string, unknown>;
  hash: Hex;
  registry: string;
  from: string;
  nonce: number;
  txHash?: Hex;
}
let pending: Pending | null = null;
if (existsSync(pendingPath)) {
  const saved = JSON.parse(readFileSync(pendingPath, "utf8")) as Pending;
  if (saved.registry.toLowerCase() === registry.toLowerCase() && saved.from.toLowerCase() === account.address.toLowerCase()) {
    pending = saved;
    console.log(`resuming the saved smoke document (${pendingPath})`);
  } else {
    fail(`A pending smoke record for another registry or wallet exists: ${pendingPath}. Look at it before going on.`);
  }
}

const payer = getAddress((process.env.SMOKE_PAYER ?? account.address).trim());
const payTo = getAddress((process.env.SMOKE_PAY_TO ?? account.address).trim());
const prefix = chainId === 177 ? "mainnet-smoke" : `chain${chainId}-smoke`;
const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
const doc: Record<string, unknown> = pending?.doc ?? {
  kind: "synthetic smoke test / no payment",
  note: "Registry write check only. No stablecoin was moved and no HSP payment was made.",
  flow_id: `${prefix}-${stamp}-${randomBytes(4).toString("hex")}`,
  chain_id: chainId,
  registry,
  amount_raw: "0",
  payer,
  pay_to: payTo,
  created_at: new Date().toISOString(),
};
const hash = pending?.hash ?? receiptHash(doc);
if (receiptHash(doc) !== hash) fail("The saved smoke document no longer hashes to its saved hash. Nothing was sent.");
const flowId = String(doc.flow_id);
const docPayer = getAddress(String(doc.payer));
const docPayTo = getAddress(String(doc.pay_to));
const args = [hash, docPayTo, docPayer, 0n, flowId] as const;

const totalBefore = await read<bigint>("totalAnchored");
const anchoredBefore = await read<boolean>("isAnchored", [hash]);
console.log(`chain:        ${chainId} (${rpcUrl})`);
console.log(`registry:     ${registry}`);
console.log(`wallet:       ${account.address}`);
console.log(`document:     ${String(doc.kind)}`);
console.log(`flow id:      ${flowId}`);
console.log(`receipt hash: ${hash}`);
console.log(`totalAnchored before: ${totalBefore}`);
console.log(`isAnchored before:    ${anchoredBefore}`);

let txHash: Hex | undefined = pending?.txHash;
if (!anchoredBefore) {
  const latestNonce = await client.getTransactionCount({ address: account.address, blockTag: "latest" });
  const pendingNonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
  if (pending && (pendingNonce > latestNonce || latestNonce > pending.nonce)) {
    fail(
      `An earlier run may have submitted a transaction (saved nonce ${pending.nonce}, latest ${latestNonce}, pending ${pendingNonce}` +
        `${pending.txHash ? `, tx ${pending.txHash}` : ""}). Not sending again: check the explorer, then run this once more.`,
      3
    );
  }

  // Simulation and gas check, against the real contract.
  const simulation = await client.simulateContract({ address: registry, abi: receiptRegistryAbi, functionName: "anchorReceipt", args, account });
  if (simulation.result !== true) fail("Simulation did not return true. Nothing was sent.");
  const gas = await client.estimateContractGas({ address: registry, abi: receiptRegistryAbi, functionName: "anchorReceipt", args, account });
  const block = await client.getBlock({ blockTag: "latest" });
  const baseFee = block.baseFeePerGas ?? (await client.getGasPrice());
  let tip = 0n;
  try {
    tip = await client.estimateMaxPriorityFeePerGas();
  } catch {
    tip = 0n;
  }
  const maxFee = (baseFee * 12n) / 10n + tip;
  const data = encodeFunctionData({ abi: receiptRegistryAbi, functionName: "anchorReceipt", args });
  let l1 = 0n;
  let operator = 0n;
  const oracleCode = await client.getCode({ address: GAS_PRICE_ORACLE });
  if (oracleCode && oracleCode !== "0x") {
    const unsigned = serializeTransaction({
      chainId, type: "eip1559", nonce: latestNonce, gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip, to: registry, data, value: 0n,
    });
    l1 = await client.readContract({ address: GAS_PRICE_ORACLE, abi: oracleAbi, functionName: "getL1Fee", args: [unsigned] });
    try {
      operator = await client.readContract({ address: GAS_PRICE_ORACLE, abi: oracleAbi, functionName: "getOperatorFee", args: [gas] });
    } catch {
      operator = 0n;
    }
  }
  const mustHold = gas * maxFee + l1 + operator;
  const balance = await client.getBalance({ address: account.address });
  console.log(`simulation:   ok (returns true), gas ${gas}`);
  console.log(`fees now:     base ${baseFee} wei, priority ${tip} wei, L1 data ${formatEther(l1)} HSK, operator ${formatEther(operator)} HSK`);
  console.log(`must hold:    ${formatEther(mustHold)} HSK (estimate), balance ${formatEther(balance)} HSK`);
  if (balance < mustHold) {
    fail(`NOT ENOUGH: send at least ${formatEther(mustHold - balance)} more native HSK on chain ${chainId} to ${account.address}. Nothing was sent.`, 2);
  }
  if (simulateOnly) {
    console.log("--simulate-only: stopping before the write. Nothing was sent.");
    process.exit(0);
  }

  mkdirSync(outDir, { recursive: true });
  const record: Pending = { doc, hash, registry, from: account.address, nonce: latestNonce };
  writeFileSync(pendingPath, JSON.stringify(record, null, 2));
  txHash = await wallet.writeContract({
    address: registry, abi: receiptRegistryAbi, functionName: "anchorReceipt", args, account, chain: null, gas,
  }); // anchorReceipt is nonpayable: the transaction carries no value
  // Printed and saved before waiting: on a timeout look this hash up instead of sending again.
  console.log(`anchor tx:    ${txHash}`);
  writeFileSync(pendingPath, JSON.stringify({ ...record, txHash }, null, 2));
} else if (!txHash) {
  console.log("Already anchored and no transaction hash was saved: looking the event up.");
  const logs = await client.getContractEvents({
    address: registry, abi: receiptRegistryAbi, eventName: "ReceiptAnchored", args: { receiptHash: hash }, fromBlock: 0n, toBlock: "latest",
  });
  txHash = logs[0]?.transactionHash;
  if (!txHash) fail("The hash is anchored, but its event was not found through this RPC. Look it up in the explorer.", 3);
}

const receipt = await client.waitForTransactionReceipt({ hash: txHash!, timeout: 180_000 });
if (receipt.status !== "success") fail(`The anchor transaction reverted: ${txHash}`);
const minedBlock = await client.getBlock({ blockNumber: receipt.blockNumber });

const checks: Record<string, boolean> = {};
let event: Record<string, unknown> | null = null;
for (const log of receipt.logs) {
  if (log.address.toLowerCase() !== registry.toLowerCase()) continue;
  try {
    const decoded = decodeEventLog({ abi: receiptRegistryAbi, data: log.data, topics: log.topics });
    if (decoded.eventName === "ReceiptAnchored") event = decoded.args as unknown as Record<string, unknown>;
  } catch {
    continue;
  }
}
const same = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase();
checks["tx status success, sent to the registry"] = receipt.status === "success" && same(receipt.to, registry);
checks["ReceiptAnchored emitted by the registry"] = event !== null;
checks["event fields match (hash, payTo, payer, amount 0, flow id, anchoredBy, anchoredAt)"] =
  event !== null &&
  same(event.receiptHash, hash) &&
  same(event.payTo, docPayTo) &&
  same(event.payer, docPayer) &&
  event.amountRaw === 0n &&
  event.flowId === flowId &&
  same(event.anchoredBy, account.address) &&
  event.anchoredAt === minedBlock.timestamp;

const stored = await read<any>("getReceipt", [hash]);
checks["isAnchored(hash) is true"] = (await read<boolean>("isAnchored", [hash])) === true;
checks["getReceipt(hash) matches what was sent"] =
  same(stored.receiptHash, hash) &&
  same(stored.payTo, docPayTo) &&
  same(stored.payer, docPayer) &&
  stored.amountRaw === 0n &&
  stored.flowId === flowId &&
  same(stored.anchoredBy, account.address) &&
  stored.anchoredAt === minedBlock.timestamp;
checks["verifyReceipt(hash, payTo, payer, 0) is true"] = (await read<boolean>("verifyReceipt", [hash, docPayTo, docPayer, 0n])) === true;
checks["verifyReceipt with another amount is false"] = (await read<boolean>("verifyReceipt", [hash, docPayTo, docPayer, 1n])) === false;
const totalAfter = await read<bigint>("totalAnchored");
checks["totalAnchored grew"] = totalAfter > totalBefore || anchoredBefore;

const passed = Object.values(checks).every(Boolean);
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, `${flowId}.json`);
writeFileSync(
  outPath,
  JSON.stringify(
    {
      receipt: doc,
      canonical: canonicalJson(doc),
      receiptHash: hash,
      chainId,
      registry,
      anchorTx: txHash,
      block: receipt.blockNumber.toString(),
      gasUsed: receipt.gasUsed.toString(),
      totalAnchored: { before: totalBefore.toString(), after: totalAfter.toString() },
      checks,
    },
    null,
    2
  )
);
if (passed && existsSync(pendingPath)) renameSync(pendingPath, join(outDir, `smoke-done-${chainId}-${flowId}.json`));

console.log(`block:        ${receipt.blockNumber}, gas used ${receipt.gasUsed}`);
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
console.log(`totalAnchored after:  ${totalAfter}`);
console.log(`tx:           ${explorer}/tx/${txHash}`);
console.log(`record:       ${outPath}`);
console.log(passed ? "SMOKE ANCHOR VERIFIED (synthetic smoke test / no payment)" : "SMOKE ANCHOR NOT VERIFIED");
process.exit(passed ? 0 : 1);
