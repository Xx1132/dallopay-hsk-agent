import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { ROOT } from "../src/config.js";
import { startServer } from "../src/server.js";

/**
 * Captures the two demo screenshots used by the README:
 *   01 — payment link created, settlement waiting to run
 *   02 — payment finalized and the receipt anchored on HashKey Chain
 *
 * It drives the same HTTP API a browser would, then photographs the real page with Playwright.
 */
const outDir = join(ROOT, "docs", "screenshots");
mkdirSync(outDir, { recursive: true });

const srv = await startServer({ port: Number(process.env.SHOT_PORT ?? 8799), hspMode: process.env.HSP_MODE as any });
const base = `http://127.0.0.1:${srv.port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 2 });
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForTimeout(700);

// 1. create a payment link and photograph the waiting state
await page.selectOption("#service", "settlement-report");
await page.fill("#amount", "1.00");
await page.click("#create");
await page.waitForSelector("#linkbox:not([hidden])", { timeout: 20_000 });
await page.waitForTimeout(1200);
const pending = join(outDir, "01-payment-pending.png");
await page.screenshot({ path: pending, fullPage: true });
console.log(`saved ${pending}`);

// 2. run the settlement and wait for the anchored receipt
const jobId = await page.evaluate(async () => {
  const jobs = await fetch("/api/settlements").then((r) => r.json());
  return jobs[0]?.id;
});
await page.click("#run");
const deadline = Date.now() + 90_000;
let status = "";
while (Date.now() < deadline) {
  await page.waitForTimeout(1000);
  const job = await fetch(`${base}/api/settlements/${jobId}`).then((r) => r.json());
  status = job.status;
  if (["anchored", "failed"].includes(status)) break;
}
await page.waitForSelector("#receiptCard:not([hidden])", { timeout: 15_000 });
await page.waitForTimeout(1500);
const done = join(outDir, "02-settlement-complete.png");
await page.screenshot({ path: done, fullPage: true });
console.log(`saved ${done} (job status: ${status})`);

const job = await fetch(`${base}/api/settlements/${jobId}`).then((r) => r.json());
console.log(JSON.stringify({ job: job.id, status: job.status, receipt: job.receipt?.hash, anchor: job.anchor }, null, 2));

// 3. the anchored transaction on the block explorer (evidence shot for the README)
if (job.anchor?.explorerUrl) {
  const explorer = await browser.newPage({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 2 });
  await explorer.goto(job.anchor.explorerUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await explorer.waitForTimeout(4000);
  const file = join(outDir, "03-explorer-anchor-tx.png");
  await explorer.screenshot({ path: file, fullPage: false });
  console.log(`saved ${file} (${job.anchor.explorerUrl})`);
  await explorer.close();
}

await browser.close();
await srv.close();
