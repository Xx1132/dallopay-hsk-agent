import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DryRunHspGateway } from "../src/hsp/mock.js";
import { DuplicateAnchorError, MemoryAnchor } from "../src/chain.js";
import {
  NotFinalizedError,
  TermMismatchError,
  createSettlement,
  runSettlement,
} from "../src/hsp/flow.js";
import { SellerAgent } from "../src/agents/seller.js";
import { receiptHash } from "../src/receipt.js";
import type { Quote } from "../src/types.js";
import type { HspGateway } from "../src/hsp/types.js";

const PAY_TO = "0x2222222222222222222222222222222222222222" as const;
const MERCHANT = "DalloPay";

function setup(finalizeAfter = 1) {
  const account = privateKeyToAccount(generatePrivateKey());
  const gateway = new DryRunHspGateway({
    merchantName: MERCHANT,
    publicUrl: "http://localhost:8787",
    chainId: 133,
    rpcUrl: "https://testnet.hsk.xyz",
    networkName: "hashkey-testnet",
    finalizeAfter,
  });
  const seller = new SellerAgent({
    payTo: PAY_TO,
    token: {
      symbol: "MOCK-USDC",
      address: "0x3333333333333333333333333333333333333333",
      decimals: 6,
      paymentProtocol: "eip3009",
    },
    merchantName: MERCHANT,
    publicUrl: "http://localhost:8787",
  });
  const signer = { address: account.address, signTypedData: (td: any) => account.signTypedData(td) };
  return { gateway, seller, signer };
}

async function settle(gateway: HspGateway, quote: Quote, signer: any, anchor = new MemoryAnchor()) {
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });
  return runSettlement(job, {
    gateway,
    anchor,
    signer,
    approve: async () => true,
    explorerBase: "https://testnet-explorer.hskchain.net",
    merchantName: MERCHANT,
    pollIntervalMs: 1,
  });
}

test("happy path: quote → order → mandate → finalized → receipt anchored", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report", amountUsd: "1.00" });
  const job = await settle(gateway, quote, signer);

  assert.equal(job.status, "anchored");
  assert.ok(job.order?.flowId.startsWith("dryrun-flow-"));
  assert.ok(job.payment?.txSignature?.startsWith("DRY-RUN-"));
  assert.ok(job.receipt);
  assert.equal(job.receipt!.document.amount_raw, "1000000");
  assert.equal(job.receipt!.document.pay_to, PAY_TO);
  assert.equal(job.receipt!.document.hsp_mode, "dry-run");
  assert.equal(receiptHash(job.receipt!.document), job.receipt!.hash);
  assert.ok(job.anchor?.txHash);
  assert.equal(job.anchor!.simulated, true);
  assert.deepEqual(
    job.steps.map((s) => s.status),
    ["done", "done", "done", "done", "done", "done", "done"]
  );
});

test("rejects an order whose amount does not match the quote", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report", amountUsd: "1.00" });
  const tampered: Quote = { ...quote, amountRaw: "999999" };

  await assert.rejects(
    () =>
      createSettlement({
        gateway,
        quote: tampered,
        buyerAddress: signer.address,
        merchantName: MERCHANT,
      }),
    (e: unknown) => {
      assert.ok(e instanceof TermMismatchError);
      assert.equal((e as TermMismatchError).field, "amount_raw");
      assert.equal((e as TermMismatchError).expected, "999999");
      assert.equal((e as TermMismatchError).actual, "1000000");
      return true;
    }
  );
});

test("rejects a payee that does not match the quote", async () => {
  const { seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const tamperedBuyerGateway: HspGateway = {
    mode: "dry-run",
    listTools: async () => [],
    close: async () => {},
    call: async (name: string, args: Record<string, unknown>) => {
      if (name === "create_order") {
        return {
          flow_id: "flow-x",
          payment_request_id: "pr-x",
          payment_url: "http://localhost/pay/flow-x",
          pay_to: "0x4444444444444444444444444444444444444444",
          amount_raw: quote.amountRaw,
          merchant_name: MERCHANT,
          status: "created",
        };
      }
      throw new Error(`unexpected ${name}: ${JSON.stringify(args).slice(0, 40)}`);
    },
  } as unknown as HspGateway;

  await assert.rejects(
    () =>
      createSettlement({
        gateway: tamperedBuyerGateway,
        quote,
        buyerAddress: signer.address,
        merchantName: MERCHANT,
      }),
    (e: unknown) => e instanceof TermMismatchError && (e as TermMismatchError).field === "pay_to"
  );
});

test("rejects a quote lock that belongs to another flow (order id mismatch)", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });

  const swapped: HspGateway = {
    mode: gateway.mode,
    listTools: () => gateway.listTools(),
    close: () => gateway.close(),
    call: async (name, args) => {
      const result = (await gateway.call(name, args)) as any;
      if (name === "prepare_payment") return { ...result, flow_id: "another-flow" };
      return result;
    },
  };

  await assert.rejects(
    () =>
      runSettlement(job, {
        gateway: swapped,
        anchor: new MemoryAnchor(),
        signer,
        approve: async () => true,
        explorerBase: "https://testnet-explorer.hskchain.net",
        merchantName: MERCHANT,
        pollIntervalMs: 1,
      }),
    (e: unknown) => e instanceof TermMismatchError && (e as TermMismatchError).field === "flow_id"
  );
});

test("rejects a quote lock with a different token amount", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });

  const inflated: HspGateway = {
    mode: gateway.mode,
    listTools: () => gateway.listTools(),
    close: () => gateway.close(),
    call: async (name, args) => {
      const result = (await gateway.call(name, args)) as any;
      if (name === "prepare_payment") return { ...result, token_total_raw: "99000000" };
      return result;
    },
  };

  await assert.rejects(
    () =>
      runSettlement(job, {
        gateway: inflated,
        anchor: new MemoryAnchor(),
        signer,
        approve: async () => true,
        explorerBase: "https://testnet-explorer.hskchain.net",
        merchantName: MERCHANT,
        pollIntervalMs: 1,
      }),
    (e: unknown) => e instanceof TermMismatchError && (e as TermMismatchError).field === "token_total_raw"
  );
});

test("the approval gate can stop the flow before a signature exists", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });

  await assert.rejects(
    () =>
      runSettlement(job, {
        gateway,
        anchor: new MemoryAnchor(),
        signer,
        approve: async (stage) => stage !== "sign",
        explorerBase: "https://testnet-explorer.hskchain.net",
        merchantName: MERCHANT,
        pollIntervalMs: 1,
      }),
    (e: unknown) => e instanceof NotFinalizedError
  );
  assert.equal(job.signature, undefined);
  assert.equal(job.receipt, undefined);
});

test("a payment that fails does not produce a receipt", async () => {
  const { gateway, seller, signer } = setup();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });

  const failing: HspGateway = {
    mode: gateway.mode,
    listTools: () => gateway.listTools(),
    close: () => gateway.close(),
    call: async (name: string, args: Record<string, unknown>) => {
      if (name === "query_payment") {
        return { flow_id: (args as any).flow_id, status: "payment-failed", status_reason: "insufficient balance" };
      }
      return gateway.call(name as any, args);
    },
  } as unknown as HspGateway;

  await assert.rejects(
    () =>
      runSettlement(job, {
        gateway: failing,
        anchor: new MemoryAnchor(),
        signer,
        approve: async () => true,
        explorerBase: "https://testnet-explorer.hskchain.net",
        merchantName: MERCHANT,
        pollIntervalMs: 1,
      }),
    (e: unknown) => e instanceof NotFinalizedError
  );
  assert.equal(job.receipt, undefined);
  assert.equal(job.status, "failed");
});

test("duplicate anchoring is prevented (backend + flow)", async (t) => {
  // Freeze the clock so the second settlement produces the identical receipt document.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T00:00:00.000Z") });

  const { gateway, seller, signer } = setup();
  const anchor = new MemoryAnchor();
  const quote = seller.issueQuote({ service: "settlement-report" });
  const job = await createSettlement({
    gateway,
    quote,
    buyerAddress: signer.address,
    merchantName: MERCHANT,
  });
  const opts = {
    gateway,
    anchor,
    signer,
    approve: async () => true,
    explorerBase: "https://testnet-explorer.hskchain.net",
    merchantName: MERCHANT,
    pollIntervalMs: 1,
  };
  const first = await runSettlement(job, opts);
  assert.equal(first.status, "anchored");
  const hash = first.receipt!.hash;

  // Re-running the same settlement must not create a second anchor record.
  const second = await runSettlement(job, opts);
  assert.equal(second.receipt!.hash, hash);
  assert.match(second.anchor?.note ?? "", /already anchored/);

  // And the backend itself refuses the duplicate.
  await assert.rejects(
    () =>
      anchor.anchor({
        receiptHash: hash,
        payTo: PAY_TO,
        payer: signer.address,
        amountRaw: "1000000",
        flowId: first.order!.flowId,
      }),
    (e: unknown) => e instanceof DuplicateAnchorError
  );
});
