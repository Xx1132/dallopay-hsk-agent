import { loadConfig } from "../config.js";
import { createContext } from "../server.js";
import { BuyerAgent } from "../agents/buyer.js";
import { parseArgs, str, bool, promptYesNo, dim } from "./util.js";

/**
 * Buyer agent CLI. Expects the seller API to be running (`npm start` in another terminal).
 *
 *   npm run pay -- --service=settlement-report --amount=1
 *   npm run pay -- --service=invoice-audit --yes
 */
const args = parseArgs();
const cfg = loadConfig();
const seller = str(args, "seller", `http://127.0.0.1:${cfg.port}`);
const service = str(args, "service", "settlement-report");
const amount = str(args, "amount", "");
const autoYes = bool(args, "yes");

const ctx = await createContext();

const buyer = new BuyerAgent({
  sellerBaseUrl: seller,
  gateway: ctx.gateway,
  anchor: ctx.anchor,
  signer: ctx.signer,
  merchantName: ctx.cfg.merchantName,
  explorerBase: ctx.cfg.explorerBase,
  chainId: ctx.cfg.chainId,
  networkName: ctx.cfg.chainId === 177 ? "hashkey-mainnet" : "hashkey-testnet",
  pollIntervalMs: ctx.cfg.pollIntervalMs || (ctx.hspMode === "dry-run" ? 1_200 : 15_000),
  onUpdate: (job) => ctx.store.save(job),
  log: (line) => console.log(dim(`  ${line}`)),
});

const job = await buyer.settle({
  service,
  amountUsd: amount || undefined,
  approve: async (stage, v) => {
    console.log(`\n  ${stage.toUpperCase()} gate`);
    console.log(`    pay_to        ${v.pay_to}`);
    console.log(`    payer         ${v.payer}`);
    console.log(`    token_total   ${v.token_total_raw} raw (${v.amount_display})`);
    console.log(`    expires       ${v.quote_expires_at}`);
    if (autoYes) return true;
    return promptYesNo(`  approve ${stage}?`);
  },
});

console.log(`\nstatus:  ${job.status}`);
console.log(`flow_id: ${job.order?.flowId}`);
console.log(`tx:      ${job.payment?.txSignature}`);
console.log(`receipt: ${job.receipt?.hash}`);
console.log(`anchor:  ${job.anchor?.txHash} ${job.anchor?.explorerUrl ?? ""}`);
console.log(`ui:      ${cfg.publicUrl}/?job=${job.id}`);
process.exit(job.status === "anchored" || job.status === "finalized" ? 0 : 2);
