import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, receiptHash, verifyReceiptDocument, buildReceipt } from "../src/receipt.js";
import { formatRaw, scaleUsd } from "../src/money.js";

const sample = {
  version: "dallopay.receipt/1",
  flow_id: "flow-1",
  payment_request_id: "pr-1",
  tx_signature: "0xabc",
  network: "hashkey-testnet",
  chain_id: 133,
  token: "USDC",
  amount_raw: "1000000",
  decimals: 6,
  amount_display: "1",
  payer: "0x1111111111111111111111111111111111111111",
  pay_to: "0x2222222222222222222222222222222222222222",
  merchant_name: "DalloPay",
  finalized_at: "2026-12-01T00:00:00.000Z",
  product: { service: "settlement-report", description: "report" },
  hsp_mode: "dry-run",
  status_source: "dry-run:query_payment",
};

test("canonical JSON ignores key order at every depth", () => {
  const a = { b: 1, a: { d: [1, 2, { z: 1, y: 2 }], c: "x" } };
  const b = { a: { c: "x", d: [1, 2, { y: 2, z: 1 }] }, b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(canonicalJson(a), '{"a":{"c":"x","d":[1,2,{"y":2,"z":1}]},"b":1}');
});

test("canonical JSON keeps array order (order is meaningful)", () => {
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }));
});

test("receipt hash is stable and order-independent", () => {
  const shuffled = Object.fromEntries(Object.entries(sample).reverse());
  assert.equal(receiptHash(sample), receiptHash(shuffled));
  assert.match(receiptHash(sample), /^0x[0-9a-f]{64}$/);
});

test("changing any field changes the hash", () => {
  const h = receiptHash(sample);
  assert.notEqual(receiptHash({ ...sample, amount_raw: "1000001" }), h);
  assert.notEqual(receiptHash({ ...sample, pay_to: "0x3333333333333333333333333333333333333333" }), h);
  assert.notEqual(receiptHash({ ...sample, hsp_mode: "live" }), h);
});

test("verifyReceiptDocument accepts the right hash and rejects a tampered receipt", () => {
  const h = receiptHash(sample);
  assert.equal(verifyReceiptDocument(sample, h).matches, true);
  const tampered = { ...sample, amount_raw: "9999999" };
  assert.equal(verifyReceiptDocument(tampered, h).matches, false);
  assert.notEqual(verifyReceiptDocument(tampered, h).recomputedHash, h);
});

test("buildReceipt formats the raw amount with the token decimals", () => {
  const r = buildReceipt({
    flowId: "f",
    paymentRequestId: "p",
    txSignature: "0xdead",
    network: "hashkey-testnet",
    chainId: 133,
    token: "USDC",
    amountRaw: "1500000",
    decimals: 6,
    payer: "0x1111111111111111111111111111111111111111",
    payTo: "0x2222222222222222222222222222222222222222",
    merchantName: "DalloPay",
    finalizedAt: "2026-12-01T00:00:00.000Z",
    service: "settlement-report",
    description: "d",
    hspMode: "dry-run",
    statusSource: "test",
  });
  assert.equal(r.amount_display, "1.5");
  assert.equal(r.version, "dallopay.receipt/1");
});

test("money helpers convert USD strings to raw units", () => {
  assert.equal(scaleUsd("1", 6), "1000000");
  assert.equal(scaleUsd("1.05", 6), "1050000");
  assert.equal(scaleUsd("0.5", 6), "500000");
  assert.equal(formatRaw("1050000", 6), "1.05");
  assert.throws(() => scaleUsd("1.0000001", 6));
  assert.throws(() => scaleUsd("abc", 6));
});
