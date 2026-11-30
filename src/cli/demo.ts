import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadConfig } from "../config.js";
import { startServer } from "../server.js";
import { BuyerAgent } from "../agents/buyer.js";
import { parseArgs, str, bool, promptYesNo, dim, bold, green, yellow } from "./util.js";
import type { GateValues } from "../hsp/flow.js";

/**
 * One command, end to end:
 *   npm run demo                 # auto mode: goes live if HSP answers, dry-run if it does not
 *   npm run demo -- --yes        # no approval prompts (for recording)
 *   npm run demo -- --probe      # force one fresh HSP connection test
 *   npm run demo -- --dry-run    # always use the local mock
 */
const args = parseArgs();
const autoYes = bool(args, "yes") || bool(args, "y");
const wantProbe = bool(args, "probe");
const mode = bool(args, "dry-run") ? "dry-run" : bool(args, "live") ? "live" : "auto";

const base = loadConfig();
const port = Number(str(args, "port", String(base.port)));
const service = str(args, "service", "settlement-report");
const amount = str(args, "amount", "");

const srv = await startServer({ port, hspMode: mode, publicUrl: `http://localhost:${port}` });
const { ctx } = srv;

if (wantProbe) {
  const { probeHsp } = await import("../hsp/client.js");
  const probe = await probeHsp(ctx.cfg.hspMcpUrl);
  ctx.store.setProbe(probe);
  console.log(`${probe.verdict === "ready" ? green("HSP ready") : yellow("HSP blocked")} — ${probe.error ?? `${probe.tools.length} tools`}`);
}

const pollInterval = ctx.cfg.pollIntervalMs || (ctx.hspMode === "dry-run" ? 1_200 : 15_000);
const buyer = new BuyerAgent({
  sellerBaseUrl: `http://127.0.0.1:${port}`,
  gateway: ctx.gateway,
  anchor: ctx.anchor,
  signer: ctx.signer,
  merchantName: ctx.cfg.merchantName,
  explorerBase: ctx.cfg.explorerBase,
  chainId: ctx.cfg.chainId,
  networkName: ctx.cfg.chainId === 177 ? "hashkey-mainnet" : "hashkey-testnet",
  pollIntervalMs: pollInterval,
  maxWaitMs: Number(str(args, "wait", "600000")),
  onUpdate: (job) => ctx.store.save(job),
  log: (line) => console.log(dim(`      ${line}`)),
});

console.log(bold("\nDalloPay Agent Settlement — HSP payment → on-chain receipt\n"));
console.log(`  HSP mode : ${ctx.hspMode} ${dim(`(${ctx.hspReason})`)}`);
console.log(`  chain    : ${ctx.cfg.chainId} ${ctx.cfg.rpcUrl}`);
console.log(`  registry : ${ctx.cfg.registryAddress || dim("not set — anchor will be simulated")}`);
console.log(`  payer    : ${ctx.signer.address}${ctx.ephemeralWallet ? dim(" (ephemeral demo wallet)") : ""}`);
console.log(`  pay_to   : ${ctx.seller.agentCard().skills[0]?.pricing.payTo}`);
console.log("");

const approve = async (stage: "sign" | "submit", v: GateValues): Promise<boolean> => {
  const label = stage === "sign" ? "SIGN" : "SUBMIT";
  console.log("");
  console.log(`  ┌─ approval gate: ${label}`);
  console.log(`  │ pay_to         ${v.pay_to}`);
  console.log(`  │ payer          ${v.payer}`);
  console.log(`  │ token_total    ${v.token_total_raw} raw (${v.amount_display})`);
  console.log(`  │ quote_expires  ${v.quote_expires_at}`);
  console.log(`  └─ flow_id        ${v.flow_id}`);
  if (autoYes) {
    console.log(dim("  auto-approved (--yes)"));
    return true;
  }
  return promptYesNo(`  ${stage === "sign" ? "Sign this mandate?" : "Submit this mandate to HSP?"}`);
};

let step = 1;
const job = await buyer.settle({
  service,
  amountUsd: amount || undefined,
  approve,
}).catch(async (e) => {
  console.error(`\n${yellow("settlement stopped:")} ${(e as Error).message}`);
  await srv.close();
  process.exit(1);
});

const order = job.order!;
console.log(`\n[1/6] Seller quote: ${job.service} ${job.amountUsd} ${job.quote.token} → ${job.payTo}`);
console.log(`[2/6] HSP order created: flow_id=${order.flowId} payment_url=${order.paymentUrl}`);
console.log(`[3/6] Quote locked: token_total_raw=${job.quoteLock?.tokenTotalRaw} expires=${job.quoteLock?.quoteExpiresAt}`);
console.log(`[4/6] Signed + submitted: status=${job.steps.find((s) => s.key === "submit")?.detail ?? job.payment?.status}`);
console.log(`[5/6] Finalized: tx=${job.payment?.txSignature}`);
console.log(`[6/6] Receipt anchored: receipt_hash=${job.receipt?.hash} tx=${job.anchor?.txHash || "(already anchored)"}`);

if (job.anchor?.explorerUrl) console.log(`      explorer: ${job.anchor.explorerUrl}`);
console.log(`      UI: http://localhost:${port}/?job=${job.id}`);

if (job.receipt) {
  const outDir = join(ROOT, "receipts-out");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${job.order?.flowId ?? job.id}.json`);
  writeFileSync(
    file,
    JSON.stringify({ hash: job.receipt.hash, chainId: ctx.cfg.chainId, anchor: job.anchor ?? null, receipt: job.receipt.document }, null, 2)
  );
  console.log(`      receipt: ${file}`);
  if (bool(args, "docs")) {
    const docs = join(ROOT, "docs", "demo-receipt.json");
    mkdirSync(join(ROOT, "docs"), { recursive: true });
    writeFileSync(docs, JSON.stringify({ hash: job.receipt.hash, chainId: ctx.cfg.chainId, anchor: job.anchor ?? null, receipt: job.receipt.document }, null, 2));
    console.log(`      docs copy: ${docs}`);
  }
}

const statusOk = job.status === "anchored" || job.status === "finalized";
console.log(
  `\n${statusOk ? green("settlement complete") : yellow(`settlement ${job.status}`)}` +
    (ctx.hspMode === "dry-run" ? yellow(" — HSP steps were dry-run (IP allowlist not granted)") : "")
);
console.log(`verify later: npm run verify -- --receipt=receipts-out/${job.order?.flowId}.json`);

await srv.close();
process.exit(statusOk ? 0 : 2);
