import { randomUUID } from "node:crypto";
import { recoverTypedDataAddress } from "viem";
import type { Address, Quote, SettlementJob, Step } from "../types.js";
import { stepTemplate } from "../types.js";
import { buildReceipt, receiptHash } from "../receipt.js";
import { DuplicateAnchorError, txExplorerUrl, type AnchorBackend } from "../chain.js";
import type { HspGateway, QueryPaymentResult } from "./types.js";
import { formatRaw, scaleUsd } from "../money.js";

/**
 * The settlement state machine.
 *
 * quote -> HSP order -> prepare_payment (quote locked) -> EIP-712 signature -> finalize_payment
 *       -> submit_payment -> query_payment until payment-finalized -> receipt hash -> anchor
 *
 * Two things are enforced here rather than trusted:
 *  1. Terms. The amount, payee and merchant name that the order/prepare steps report must equal the
 *     quote the buyer accepted. Any drift aborts before a signature exists.
 *  2. Money gates. The recipient, payer and raw token amount are shown and approved twice — before
 *     signing and before submission.
 */

export class TermMismatchError extends Error {
  constructor(
    public readonly field: string,
    public readonly expected: string,
    public readonly actual: string
  ) {
    super(`term mismatch on ${field}: expected ${expected}, got ${actual}`);
    this.name = "TermMismatchError";
  }
}

export class NotFinalizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFinalizedError";
  }
}

export type ApprovalStage = "sign" | "submit";
export interface GateValues {
  pay_to: string;
  payer: string;
  token_total_raw: string;
  amount_display: string;
  quote_expires_at: string;
  flow_id: string;
}
export type ApproveFn = (stage: ApprovalStage, values: GateValues) => Promise<boolean>;

export interface Signer {
  address: Address;
  signTypedData(typedData: any): Promise<`0x${string}`>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- terms checks ----------------------------------------------------------------------------

export function assertQuoteMatchesRequest(
  quote: Quote,
  request: { service?: string; amountUsd?: string }
): void {
  if (request.service && request.service !== quote.service) {
    throw new TermMismatchError("service", quote.service, request.service);
  }
  if (request.amountUsd) {
    const requested = scaleUsd(request.amountUsd, quote.decimals);
    if (requested !== quote.amountRaw) {
      throw new TermMismatchError("amount_raw", quote.amountRaw, requested);
    }
  }
  const expiry = new Date(quote.expiresAt).getTime();
  if (Number.isFinite(expiry) && expiry < Date.now()) {
    throw new TermMismatchError("quote_expires_at", quote.expiresAt, "expired");
  }
}

export function assertOrderMatchesQuote(
  order: { flow_id?: string; pay_to?: string; amount_raw?: string; merchant_name?: string },
  quote: Quote,
  merchantName: string
): void {
  if (!order.flow_id) throw new TermMismatchError("flow_id", "<non-empty>", String(order.flow_id));
  if (order.pay_to && order.pay_to.toLowerCase() !== quote.payTo.toLowerCase()) {
    throw new TermMismatchError("pay_to", quote.payTo, order.pay_to);
  }
  if (order.amount_raw && order.amount_raw !== quote.amountRaw) {
    throw new TermMismatchError("amount_raw", quote.amountRaw, order.amount_raw);
  }
  if (order.merchant_name && order.merchant_name !== merchantName) {
    throw new TermMismatchError("merchant_name", merchantName, order.merchant_name);
  }
}

export function assertQuoteLockFitsJob(
  prepared: { token_total_raw?: string; quote_expires_at?: string; flow_id?: string },
  job: SettlementJob
): void {
  if (prepared.flow_id && job.order && prepared.flow_id !== job.order.flowId) {
    throw new TermMismatchError("flow_id", job.order.flowId, prepared.flow_id);
  }
  if (!prepared.token_total_raw) throw new NotFinalizedError("prepare_payment returned no token_total_raw");
  if (prepared.token_total_raw !== job.quote.amountRaw) {
    throw new TermMismatchError("token_total_raw", job.quote.amountRaw, prepared.token_total_raw);
  }
  if (prepared.quote_expires_at && new Date(prepared.quote_expires_at).getTime() < Date.now()) {
    throw new TermMismatchError("quote_expires_at", "in the future", prepared.quote_expires_at);
  }
}

// --- job creation ----------------------------------------------------------------------------

export interface CreateSettlementParams {
  gateway: HspGateway;
  quote: Quote;
  buyerAddress: Address;
  merchantName: string;
  jobId?: string;
  onUpdate?: (job: SettlementJob) => void;
}

export async function createSettlement(params: CreateSettlementParams): Promise<SettlementJob> {
  const { gateway, quote, buyerAddress, merchantName } = params;
  const now = new Date().toISOString();
  const job: SettlementJob = {
    id: params.jobId ?? randomUUID(),
    createdAt: now,
    updatedAt: now,
    service: quote.service,
    description: quote.description,
    amountUsd: quote.amountUsd,
    quote,
    buyerAddress,
    payTo: quote.payTo,
    hspMode: gateway.mode,
    status: "quoted",
    steps: stepTemplate(),
  };
  mark(job, "quote", "done", `${quote.amountUsd} ${quote.token} for ${quote.service}`);

  const cartMandate = {
    contents: {
      id: quote.quoteId,
      cart_expiry: quote.expiresAt,
      amount: { value: quote.amountUsd, currency: "USD" },
      token: {
        symbol: quote.token,
        address: quote.tokenAddress,
        decimals: quote.decimals,
        payment_protocol: quote.paymentProtocol,
      },
      payer: buyerAddress,
      product: { service: quote.service, description: quote.description },
      payment_request: {
        method_data: [{ supported_methods: ["https://www.x402.org/"] }],
        details: {
          network: "hashkey",
          service: quote.service,
          description: quote.description,
          seller_agent: quote.sellerAgent,
          pay_to: quote.payTo,
          transfer_method: "eip3009",
        },
      },
    },
    data: { x402Version: 2 },
  };

  let order: any;
  try {
    order = await gateway.call("create_order", {
      merchant_name: merchantName,
      pay_to: quote.payTo,
      payer_address: buyerAddress,
      cart_mandate: cartMandate,
      metadata: { service: quote.service, description: quote.description, job_id: job.id },
    });
  } catch (e) {
    mark(job, "order", "failed", (e as Error).message);
    job.status = "failed";
    job.error = (e as Error).message;
    params.onUpdate?.(job);
    throw e;
  }

  assertOrderMatchesQuote(order, quote, merchantName);

  job.order = {
    flowId: String(order.flow_id),
    paymentRequestId: String(order.payment_request_id ?? ""),
    paymentUrl: String(order.payment_url ?? ""),
    status: String(order.status ?? "created"),
    createdAt: String(order.created_at ?? now),
  };
  job.status = "order-created";
  mark(job, "order", "done", `flow_id=${job.order.flowId}`);
  params.onUpdate?.(job);
  return job;
}

// --- settlement ------------------------------------------------------------------------------

export interface RunSettlementOptions {
  gateway: HspGateway;
  anchor: AnchorBackend;
  signer: Signer;
  approve: ApproveFn;
  explorerBase: string;
  merchantName: string;
  chainId?: number;
  networkName?: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  onUpdate?: (job: SettlementJob) => void;
  log?: (line: string) => void;
}

export async function runSettlement(
  job: SettlementJob,
  opts: RunSettlementOptions
): Promise<SettlementJob> {
  const log = opts.log ?? (() => {});
  const save = () => {
    job.updatedAt = new Date().toISOString();
    opts.onUpdate?.(job);
  };

  if (!job.order) throw new NotFinalizedError("job has no HSP order");
  if (job.signerAddress && job.signerAddress.toLowerCase() !== opts.signer.address.toLowerCase()) {
    throw new TermMismatchError("signer", job.signerAddress, opts.signer.address);
  }
  job.signerAddress = opts.signer.address;

  // 1. prepare_payment — lock the quote
  mark(job, "prepare", "active");
  save();
  const prepared = await opts.gateway.call<any>("prepare_payment", {
    flow_id: job.order.flowId,
    payer: opts.signer.address,
    protocol: job.quote.paymentProtocol,
  });
  assertQuoteLockFitsJob(prepared, job);
  job.quoteLock = {
    tokenTotalRaw: String(prepared.token_total_raw),
    quoteExpiresAt: String(prepared.quote_expires_at ?? ""),
    cartHash: String(prepared.cart_hash ?? ""),
  };
  job.status = "prepared";
  mark(job, "prepare", "done", `token_total_raw=${job.quoteLock.tokenTotalRaw}`);
  save();
  log(`quote locked: token_total_raw=${job.quoteLock.tokenTotalRaw} expires=${job.quoteLock.quoteExpiresAt}`);

  const gateValues: GateValues = {
    pay_to: job.payTo,
    payer: opts.signer.address,
    token_total_raw: job.quoteLock.tokenTotalRaw,
    amount_display: `${formatRaw(job.quoteLock.tokenTotalRaw, job.quote.decimals)} ${job.quote.token}`,
    quote_expires_at: job.quoteLock.quoteExpiresAt,
    flow_id: job.order.flowId,
  };

  // 2. signature gate + EIP-712 signature
  const signOk = await opts.approve("sign", gateValues);
  if (!signOk) throw new NotFinalizedError("signature rejected at the approval gate");

  mark(job, "sign", "active");
  save();
  const signature = await opts.signer.signTypedData(prepared.eip712);
  const recovered = await recoverTypedDataAddress({
    domain: prepared.eip712.domain,
    types: prepared.eip712.types,
    primaryType: prepared.eip712.primaryType,
    message: prepared.eip712.message,
    signature,
  });
  if (recovered.toLowerCase() !== opts.signer.address.toLowerCase()) {
    throw new TermMismatchError("signature", opts.signer.address, recovered);
  }
  job.signature = signature;
  job.status = "signed";
  mark(job, "sign", "done", `${signature.slice(0, 12)}… (${recovered.slice(0, 10)}…)`);
  save();
  log(`signed by ${recovered}`);

  // 3. finalize_payment — bind signature to the mandate
  const finalized = await opts.gateway.call<any>("finalize_payment", {
    signature,
    payment_payload: prepared.payment_payload,
    payment_mandate_contents: prepared.payment_mandate_contents,
    cart_hash: prepared.cart_hash,
  });
  const mandateJson = finalized.payment_mandate_json ?? finalized;
  if (!mandateJson) throw new NotFinalizedError("finalize_payment returned no payment_mandate_json");

  // 4. submission gate + submit_payment
  const submitOk = await opts.approve("submit", gateValues);
  if (!submitOk) throw new NotFinalizedError("submission rejected at the approval gate");

  mark(job, "submit", "active");
  save();
  const submitted = await opts.gateway.call<any>("submit_payment", { payment_mandate_json: mandateJson });
  job.status = "submitted";
  job.payment = { status: String(submitted.status ?? "payment-submitted"), queriedAt: new Date().toISOString() };
  mark(job, "submit", "done", String(submitted.status ?? "payment-submitted"));
  save();
  log(`submitted: ${submitted.status ?? "payment-submitted"}`);

  // 5. poll query_payment until a terminal status
  const pollInterval = opts.pollIntervalMs ?? 1_200;
  const deadline = Date.now() + (opts.maxWaitMs ?? 10 * 60_000);
  let last: QueryPaymentResult | null = null;
  while (Date.now() < deadline) {
    const q = await opts.gateway.call<QueryPaymentResult & Record<string, any>>("query_payment", {
      flow_id: job.order.flowId,
      payment_request_id: job.order.paymentRequestId,
      expected_merchant_name: opts.merchantName,
    });
    if (q.flow_id && q.flow_id !== job.order.flowId) {
      throw new TermMismatchError("flow_id", job.order.flowId, q.flow_id);
    }
    last = q;
    job.payment = {
      status: String(q.status),
      statusReason: q.status_reason,
      txSignature: q.payment?.tx_signature,
      queriedAt: new Date().toISOString(),
    };
    save();
    log(`poll: ${q.status}`);

    if (q.status === "payment-finalized") break;
    if (q.status === "payment-failed") {
      mark(job, "finalized", "failed", q.status_reason ?? "payment-failed");
      job.status = "failed";
      job.error = `payment-failed: ${q.status_reason ?? "no reason given"}`;
      save();
      throw new NotFinalizedError(job.error);
    }
    if (q.status === "payment-safe") {
      mark(job, "finalized", "active", "payment-safe: checkpointed, not final");
      job.status = "payment-safe";
      save();
      return job;
    }
    await sleep(pollInterval);
  }

  if (last?.status !== "payment-finalized") {
    mark(job, "finalized", "failed", "still pending after the wait budget");
    job.status = "payment-safe";
    job.error = "pending confirmation: no final status within the wait budget";
    save();
    return job;
  }

  // 6. receipt + on-chain anchor
  const txSignature = last.payment?.tx_signature;
  if (!txSignature) throw new NotFinalizedError("payment-finalized without a tx_signature");

  const receipt = buildReceipt({
    flowId: job.order.flowId,
    paymentRequestId: job.order.paymentRequestId,
    txSignature,
    network: String((last as any).network ?? opts.networkName ?? "hashkey-testnet"),
    chainId: Number((last as any).chain_id ?? 0) || opts.chainId || 0,
    token: job.quote.token,
    amountRaw: String(last.payment?.token_total_raw ?? job.quote.amountRaw),
    decimals: job.quote.decimals,
    payer: String(last.payment?.payer ?? opts.signer.address),
    payTo: String(last.payment?.pay_to ?? job.payTo),
    merchantName: opts.merchantName,
    finalizedAt: new Date().toISOString(),
    service: job.quote.service,
    description: job.quote.description,
    hspMode: opts.gateway.mode,
    statusSource: `${opts.gateway.mode}:query_payment`,
  });
  const hash = receiptHash(receipt);
  job.receipt = { document: receipt as unknown as Record<string, unknown>, hash };
  job.status = "finalized";
  mark(job, "finalized", "done", `tx=${txSignature}`);
  save();
  log(`finalized: tx=${txSignature}`);

  mark(job, "anchor", "active");
  save();
  try {
    const already = await opts.anchor.isAnchored(hash);
    if (already) {
      job.anchor = {
        txHash: job.anchor?.txHash ?? "",
        explorerUrl: job.anchor?.explorerUrl ?? "",
        simulated: opts.anchor.mode === "simulated",
        receiptHash: hash,
        at: new Date().toISOString(),
        note: "already anchored — duplicate anchoring prevented",
      };
      log(`receipt already anchored: ${hash}`);
    } else {
      const res = await opts.anchor.anchor({
        receiptHash: hash,
        payTo: job.payTo,
        payer: opts.signer.address,
        amountRaw: receipt.amount_raw,
        flowId: job.order.flowId,
      });
      job.anchor = {
        txHash: res.txHash,
        explorerUrl: res.explorerUrl || (res.simulated ? "" : txExplorerUrl(opts.explorerBase, res.txHash)),
        simulated: res.simulated,
        receiptHash: hash,
        at: new Date().toISOString(),
        note: res.note,
      };
      log(`anchored: ${hash} tx=${res.txHash}`);
    }
    job.status = "anchored";
    mark(
      job,
      "anchor",
      "done",
      job.anchor?.note ?? `receipt_hash=${hash} tx=${job.anchor?.txHash}`
    );
  } catch (e) {
    if (e instanceof DuplicateAnchorError) {
      job.anchor = {
        txHash: "",
        explorerUrl: "",
        simulated: opts.anchor.mode === "simulated",
        receiptHash: hash,
        at: new Date().toISOString(),
        note: "already anchored — duplicate anchoring prevented",
      };
      job.status = "finalized";
      mark(job, "anchor", "done", "already anchored (duplicate prevented)");
    } else {
      throw e;
    }
  }
  save();
  return job;
}

function mark(job: SettlementJob, key: string, status: Step["status"], detail?: string): void {
  const step = job.steps.find((s) => s.key === key);
  if (!step) return;
  step.status = status;
  step.detail = detail ?? step.detail;
  if (status === "done" || status === "failed" || status === "active") step.at = new Date().toISOString();
}
