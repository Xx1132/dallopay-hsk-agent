import { keccak256, toHex } from "viem";

/**
 * The receipt is the product: a canonical JSON document that anyone can re-hash and compare with
 * the value anchored on HashKey Chain.
 */

export interface ReceiptProduct {
  service: string;
  description: string;
}

export interface Receipt {
  version: "dallopay.receipt/1";
  flow_id: string;
  payment_request_id: string;
  tx_signature: string;
  network: string;
  chain_id: number;
  token: string;
  amount_raw: string;
  decimals: number;
  amount_display: string;
  payer: string;
  pay_to: string;
  merchant_name: string;
  finalized_at: string;
  product: ReceiptProduct;
  /** "live" when HSP produced the payment, "dry-run" when the local mock did. */
  hsp_mode: "live" | "dry-run";
  /** Where the payment status came from, for audit. */
  status_source: string;
}

export interface ReceiptInput {
  flowId: string;
  paymentRequestId: string;
  txSignature: string;
  network: string;
  chainId: number;
  token: string;
  amountRaw: string;
  decimals: number;
  payer: string;
  payTo: string;
  merchantName: string;
  finalizedAt: string;
  service: string;
  description: string;
  hspMode: "live" | "dry-run";
  statusSource: string;
}

export function buildReceipt(input: ReceiptInput): Receipt {
  const raw = BigInt(input.amountRaw);
  const base = 10n ** BigInt(input.decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(input.decimals, "0").replace(/0+$/, "");
  return {
    version: "dallopay.receipt/1",
    flow_id: input.flowId,
    payment_request_id: input.paymentRequestId,
    tx_signature: input.txSignature,
    network: input.network,
    chain_id: input.chainId,
    token: input.token,
    amount_raw: raw.toString(),
    decimals: input.decimals,
    amount_display: frac ? `${whole}.${frac}` : whole.toString(),
    payer: input.payer,
    pay_to: input.payTo,
    merchant_name: input.merchantName,
    finalized_at: input.finalizedAt,
    product: { service: input.service, description: input.description },
    hsp_mode: input.hspMode,
    status_source: input.statusSource,
  };
}

/**
 * Canonical JSON: object keys sorted at every level, no insignificant whitespace, arrays keep
 * their order. Both sides of the proof (writer and verifier) use exactly this function.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") return JSON.stringify(value.toString());
    if (value === undefined) return "null";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** keccak256 over the canonical JSON, as a 0x-prefixed bytes32. */
export function receiptHash(receipt: Receipt | Record<string, unknown>): `0x${string}` {
  return keccak256(toHex(canonicalJson(receipt)));
}

export interface VerificationResult {
  recomputedHash: `0x${string}`;
  matches: boolean;
  canonical: string;
}

/** Re-hash a receipt document as read back from disk; proves the hash is reproducible. */
export function verifyReceiptDocument(doc: unknown, expectedHash: `0x${string}`): VerificationResult {
  const recomputedHash = receiptHash(doc as Record<string, unknown>);
  return {
    recomputedHash,
    matches: recomputedHash.toLowerCase() === expectedHash.toLowerCase(),
    canonical: canonicalJson(doc),
  };
}
