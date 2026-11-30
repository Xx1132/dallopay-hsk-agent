import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

test("HTTP API: agent card → quote → settlement → receipt lookup", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "dallopay-hsk-test-"));
  const srv = await startServer({
    port: 0,
    dataDir,
    hspMode: "dry-run",
    publicUrl: "http://127.0.0.1:0",
  });
  const base = `http://127.0.0.1:${srv.port}`;
  try {
    const card = await fetch(`${base}/.well-known/agent-card.json`).then((r) => r.json());
    assert.equal(card.name, "dallopay-seller-agent");
    assert.equal(card.payments.receipt.schema, "dallopay.receipt/1");
    assert.ok(card.skills.length >= 1);

    const quote = await fetch(`${base}/quote?service=settlement-report&amount=1.00`).then((r) => r.json());
    assert.equal(quote.amountRaw, "1000000");
    assert.equal(quote.service, "settlement-report");

    const bad = await fetch(`${base}/quote?service=does-not-exist`);
    assert.equal(bad.status, 400);

    const created = await fetch(`${base}/api/settlements`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "invoice-audit", amountUsd: "0.50" }),
    });
    assert.equal(created.status, 201);
    const job = await created.json();
    assert.equal(job.status, "order-created");
    assert.ok(job.order.flowId);

    const started = await fetch(`${base}/api/settlements/${job.id}/run`, { method: "POST" });
    assert.equal(started.status, 202);

    let current = job;
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      current = await fetch(`${base}/api/settlements/${job.id}`).then((r) => r.json());
      if (["anchored", "failed"].includes(current.status)) break;
    }
    assert.equal(current.status, "anchored", `job ended as ${current.status}: ${current.error ?? ""}`);
    assert.ok(current.receipt?.hash);

    const lookup = await fetch(`${base}/api/receipts/${current.receipt.hash}`).then((r) => r.json());
    assert.equal(lookup.hashMatches, true);
    assert.equal(lookup.receipt.flow_id, current.order.flowId);
    assert.equal(lookup.receipt.amount_raw, "500000");

    const verify = await fetch(`${base}/api/verify?hash=${current.receipt.hash}`).then((r) => r.json());
    assert.equal(verify.verified, true);
    assert.equal(verify.onchain.amountRaw, "500000");

    const qr = await fetch(`${base}/api/qr?data=${encodeURIComponent("https://example.test/pay/1")}`);
    assert.equal(qr.headers.get("content-type"), "image/png");

    const missing = await fetch(`${base}/api/receipts/0x${"00".repeat(32)}`);
    assert.equal(missing.status, 404);

    const status = await fetch(`${base}/api/status`).then((r) => r.json());
    assert.equal(status.hsp.mode, "dry-run");
    assert.equal(status.chain.chainId, 133);
  } finally {
    await srv.close();
  }
});
