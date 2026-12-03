import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  http,
  formatEther,
  encodeDeployData,
  encodeFunctionData,
  serializeTransaction,
  keccak256,
  toHex,
  getAddress,
  parseAbi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT } from "../src/config.js";
import { receiptRegistryAbi } from "../src/chain.js";

/**
 * Gas preflight for a ReceiptRegistry deployment plus one anchorReceipt call. Sends nothing.
 *
 *   CHAIN_ID=177 RPC_URL=https://mainnet.hsk.xyz npm run preflight
 *
 * Every figure is an estimate taken at the moment of the call, not a final fee.
 * - L2 execution: gas x maxFeePerGas, with maxFeePerGas = base fee x 1.2 + priority fee (what viem
 *   asks for by default; the node wants that much in the wallet before it accepts the transaction).
 * - L1 data fee and operator fee: read from the OP Stack GasPriceOracle predeploy when it exists.
 * With RECEIPT_REGISTRY set the deployment is taken as done: only the anchor is budgeted, and it is
 * estimated against the deployed contract instead of the figure measured on a local Hardhat chain.
 *
 * Exit code: 0 the wallet covers the minimum (or no wallet is configured: nothing was compared),
 * 1 wrong chain or an estimate could not be made, 2 the wallet is short.
 */
const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F" as const;
const oracleAbi = parseAbi([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);
/** anchorReceipt with a 39-character flow id, first write, measured on the in-process Hardhat chain. */
const LOCAL_ANCHOR_GAS = 253_095n;
const PLACEHOLDER_FROM = "0x000000000000000000000000000000000000dEaD" as const;

const chainId = Number(process.env.CHAIN_ID ?? "133");
const rpcUrl = process.env.RPC_URL ?? (chainId === 177 ? "https://mainnet.hsk.xyz" : "https://testnet.hsk.xyz");
const registryEnv = (process.env.RECEIPT_REGISTRY ?? "").trim();
const key = (process.env.PAYER_PRIVATE_KEY ?? "").trim() as Hex | "";

const client = createPublicClient({ transport: http(rpcUrl, { timeout: 60_000 }) });
const liveChainId = await client.getChainId();
if (liveChainId !== chainId) {
  console.error(`RPC reports chain ${liveChainId}, expected ${chainId}. Nothing was estimated.`);
  process.exit(1);
}

const account = key ? privateKeyToAccount(key) : null;
const from = account?.address ?? PLACEHOLDER_FROM;

const block = await client.getBlock({ blockTag: "latest" });
const baseFee = block.baseFeePerGas ?? (await client.getGasPrice());
let tip = 0n;
try {
  tip = await client.estimateMaxPriorityFeePerGas();
} catch {
  tip = 0n;
}
const maxFee = (baseFee * 12n) / 10n + tip;
const nonce = account ? await client.getTransactionCount({ address: account.address }) : 0;
const oracleCode = await client.getCode({ address: GAS_PRICE_ORACLE });
const hasOracle = Boolean(oracleCode && oracleCode !== "0x");

async function dataFees(to: `0x${string}` | undefined, data: Hex, gas: bigint): Promise<{ l1: bigint; operator: bigint }> {
  if (!hasOracle) return { l1: 0n, operator: 0n };
  const unsigned = serializeTransaction({
    chainId,
    type: "eip1559",
    nonce,
    gas,
    maxFeePerGas: maxFee,
    maxPriorityFeePerGas: tip,
    to,
    data,
    value: 0n,
  });
  const l1 = await client.readContract({ address: GAS_PRICE_ORACLE, abi: oracleAbi, functionName: "getL1Fee", args: [unsigned] });
  let operator = 0n;
  try {
    operator = await client.readContract({ address: GAS_PRICE_ORACLE, abi: oracleAbi, functionName: "getOperatorFee", args: [gas] });
  } catch {
    operator = 0n; // oracle predates the operator fee
  }
  return { l1, operator };
}

interface Item {
  label: string;
  gas: bigint;
  gasSource: string;
  l1: bigint;
  operator: bigint;
}
const items: Item[] = [];

if (!registryEnv) {
  const artifactPath = join(ROOT, "artifacts/contracts/ReceiptRegistry.sol/ReceiptRegistry.json");
  if (!existsSync(artifactPath)) {
    console.error("Artifact missing. Run `npm run contract:compile` first.");
    process.exit(1);
  }
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { abi: unknown[]; bytecode: Hex };
  const data = encodeDeployData({ abi: artifact.abi as any, bytecode: artifact.bytecode, args: [] });
  const gas = await client.estimateGas({ account: from, data });
  items.push({ label: "deploy ReceiptRegistry", gas, gasSource: "eth_estimateGas on this chain", ...(await dataFees(undefined, data, gas)) });
}

const sampleArgs = [keccak256(toHex(`preflight:${block.number}`)), from, from, 0n, "mainnet-smoke-00000000000000-00000000"] as const;
const anchorData = encodeFunctionData({ abi: receiptRegistryAbi, functionName: "anchorReceipt", args: sampleArgs });
if (registryEnv) {
  const registry = getAddress(registryEnv);
  const code = await client.getCode({ address: registry });
  if (!code || code === "0x") {
    console.error(`No contract code at RECEIPT_REGISTRY ${registry} on chain ${chainId}.`);
    process.exit(1);
  }
  const gas = await client.estimateGas({ account: from, to: registry, data: anchorData });
  items.push({ label: "anchorReceipt x1", gas, gasSource: "eth_estimateGas against the deployed registry", ...(await dataFees(registry, anchorData, gas)) });
} else {
  const gas = (LOCAL_ANCHOR_GAS * 12n) / 10n;
  items.push({
    label: "anchorReceipt x1",
    gas,
    gasSource: `local Hardhat measurement ${LOCAL_ANCHOR_GAS} + 20% (re-estimated on chain after the deployment)`,
    ...(await dataFees(PLACEHOLDER_FROM, anchorData, gas)),
  });
}

const need = (i: Item) => i.gas * maxFee + i.l1 + i.operator;
const typical = (i: Item) => i.gas * (baseFee + tip) + i.l1 + i.operator;
const minimum = items.reduce((sum, i) => sum + need(i), 0n);
const expected = items.reduce((sum, i) => sum + typical(i), 0n);
const recommended = (minimum * 15n) / 10n;

console.log(`chain:        ${chainId} (${rpcUrl}), block ${block.number}`);
console.log(`base fee:     ${baseFee} wei, priority ${tip} wei, budgeted max fee ${maxFee} wei per gas`);
console.log(`fee oracle:   ${hasOracle ? `${GAS_PRICE_ORACLE} (L1 data fee and operator fee read from it)` : "not present on this chain (no L1 data fee added)"}`);
for (const i of items) {
  console.log(`${i.label}`);
  console.log(`  gas:        ${i.gas} (${i.gasSource})`);
  console.log(`  L1 data:    ${formatEther(i.l1)} HSK, operator fee ${formatEther(i.operator)} HSK`);
  console.log(`  must hold:  ${formatEther(need(i))} HSK (likely charged about ${formatEther(typical(i))} HSK)`);
}
console.log(`minimum:      ${formatEther(minimum)} HSK (estimate; likely spent about ${formatEther(expected)} HSK)`);
console.log(`recommended:  ${formatEther(recommended)} HSK (minimum + 50% for fee movement)`);

if (!account) {
  console.log("wallet:       not configured (PAYER_PRIVATE_KEY is empty), so no balance was compared");
  process.exit(0);
}
const balance = await client.getBalance({ address: account.address });
const short = balance >= minimum ? 0n : minimum - balance;
const shortRecommended = balance >= recommended ? 0n : recommended - balance;
console.log(`wallet:       ${account.address} (nonce ${nonce})`);
console.log(`balance:      ${formatEther(balance)} HSK`);
console.log(`top up min:   ${formatEther(short)} HSK`);
console.log(`top up rec.:  ${formatEther(shortRecommended)} HSK`);
if (short > 0n) {
  console.error(`NOT ENOUGH: send native HSK on chain ${chainId} to ${account.address}, then run this again. Nothing was sent.`);
  process.exit(2);
}
console.log("OK: the wallet covers the estimated minimum.");
