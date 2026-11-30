import { keccak256, toHex, getAddress } from "viem";
import { scaleUsd } from "../money.js";
import { randomBytes } from "node:crypto";
import {
  HSP_TOOLS,
  HspToolError,
  type HspGateway,
  type HspToolName,
  type QueryPaymentResult,
} from "./types.js";

/**
 * Dry-run gateway.
 *
 * It answers exactly like the documented HSP tool set (same tool names, same argument names, same
 * status vocabulary) but everything is local. The point is to keep the rest of the system — receipt
 * building, hashing, on-chain anchoring, the web timeline — real while the QA endpoint is still
 * IP-restricted. A dry-run payment never produces something that looks like a real transaction hash:
 * its `tx_signature` starts with `DRY-RUN-` and the receipt carries `hsp_mode: "dry-run"`.
 */

export interface MockOptions {
  merchantName: string;
  publicUrl: string;
  chainId: number;
  rpcUrl: string;
  networkName: string;
  /** Number of query_payment polls before the mock reports payment-finalized. */
  finalizeAfter?: number;
  /** Probability (0..1) of answering a poll with an in-flight status such as payment-included. */
  latency?: number;
}

export const MOCK_TOKEN_ADDRESS = getAddress(
  keccak256(toHex("dallopay.mock.usdc.v1")).slice(0, 42)
) as `0x${string}`;

interface MockOrder {
  flow_id: string;
  payment_request_id: string;
  payer: string;
  pay_to: string;
  amount_raw: string;
  token: string;
  service: string;
  description: string;
  merchant_name: string;
  cart_hash: string;
  created_at: string;
  expires_at: string;
  submitted_at?: string;
  queries: number;
  signature?: string;
}

const nowIso = () => new Date().toISOString();
const hex = (n = 8) => randomBytes(n).toString("hex");

export class DryRunHspGateway implements HspGateway {
  readonly mode = "dry-run" as const;
  private readonly orders = new Map<string, MockOrder>();
  private readonly tools: string[] = [...HSP_TOOLS];

  constructor(private readonly opts: MockOptions) {}

  async listTools(): Promise<string[]> {
    return [...this.tools];
  }

  async call<T = Record<string, unknown>>(name: HspToolName, args: Record<string, unknown>): Promise<T> {
    await new Promise((r) => setTimeout(r, 40));
    switch (name) {
      case "get_chain_config":
        return this.getChainConfig() as T;
      case "create_order":
        return this.createOrder(args) as T;
      case "get_order":
        return this.getOrder(args) as T;
      case "prepare_payment":
        return this.preparePayment(args) as T;
      case "estimate_fee":
        return { fee_usd: "0.0125", gas_estimate: "21000", method: "eip3009", mock: true } as T;
      case "finalize_payment":
        return this.finalizePayment(args) as T;
      case "submit_payment":
        return this.submitPayment(args) as T;
      case "query_payment":
        return this.queryPayment(args) as T;
      default:
        throw new HspToolError(name, "UNKNOWN_TOOL", `dry-run gateway has no tool named ${name}`);
    }
  }

  async close(): Promise<void> {}

  // --- tools ---------------------------------------------------------------------------------

  private getChainConfig() {
    return {
      network: this.opts.networkName,
      chain_id: this.opts.chainId,
      rpc_url: this.opts.rpcUrl,
      tokens: [
        {
          symbol: "USDC",
          address: MOCK_TOKEN_ADDRESS,
          decimals: 6,
          payment_protocol: "eip3009",
          mock: true,
        },
      ],
      mock: true,
      note: "dry-run configuration: values mirror the documented HSP shape, not a server response",
    };
  }

  private createOrder(args: Record<string, any>) {
    const cart = args.cart_mandate ?? {};
    const contents = cart.contents ?? {};
    const amount = contents.amount ?? {};
    if ((args.merchant_name ?? "") !== this.opts.merchantName) {
      throw new HspToolError("create_order", "BAD_MERCHANT_NAME", "merchant_name must be DalloPay");
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(args.pay_to ?? ""))) {
      throw new HspToolError("create_order", "BAD_PAY_TO", "pay_to must be a 42-character EVM address");
    }
    if (!amount.value || String(amount.currency) !== "USD") {
      throw new HspToolError("create_order", "BAD_CART", "cart mandate needs amount.currency=USD and amount.value");
    }
    if (cart.data?.x402Version !== 2) {
      throw new HspToolError("create_order", "BAD_CART", "cart mandate needs data.x402Version=2");
    }

    const decimals = Number(contents.token?.decimals ?? 6);
    const value = String(amount.value);
    const amountRaw = scaleUsd(value, decimals);
    const flowId = `dryrun-flow-${hex(8)}`;
    const paymentRequestId = `dryrun-pr-${hex(8)}`;
    const order: MockOrder = {
      flow_id: flowId,
      payment_request_id: paymentRequestId,
      payer: String(args.payer_address ?? contents.payer ?? ""),
      pay_to: String(args.pay_to),
      amount_raw: amountRaw,
      token: String(contents.token?.symbol ?? "USDC"),
      service: String(args.metadata?.service ?? contents.product?.service ?? "settlement-report"),
      description: String(args.metadata?.description ?? contents.product?.description ?? ""),
      merchant_name: String(args.merchant_name),
      cart_hash: keccak256(toHex(JSON.stringify(cart))),
      created_at: nowIso(),
      expires_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
      queries: 0,
    };
    this.orders.set(flowId, order);
    return {
      flow_id: flowId,
      payment_request_id: paymentRequestId,
      payment_url: `${this.opts.publicUrl}/pay/${flowId}`,
      merchant_name: order.merchant_name,
      pay_to: order.pay_to,
      amount_raw: order.amount_raw,
      status: "created",
      created_at: order.created_at,
      expires_at: order.expires_at,
      mock: true,
    };
  }

  private getOrder(args: Record<string, any>) {
    const order = this.orders.get(String(args.flow_id));
    if (!order) throw new HspToolError("get_order", "FLOW_NOT_FOUND", `no order for flow_id ${args.flow_id}`);
    return { ...order, status: order.submitted_at ? "payment-submitted" : "created", mock: true };
  }

  private preparePayment(args: Record<string, any>) {
    const order = this.orders.get(String(args.flow_id));
    if (!order) throw new HspToolError("prepare_payment", "FLOW_NOT_FOUND", `no order for flow_id ${args.flow_id}`);
    const quoteExpires = new Date(Date.now() + 5 * 60_000);
    const nonce = `0x${hex(32)}`;
    const eip712 = {
      domain: {
        name: "HSP Payment Mandate (dry-run)",
        version: "1",
        chainId: this.opts.chainId,
        verifyingContract: MOCK_TOKEN_ADDRESS,
      },
      types: {
        PaymentMandate: [
          { name: "flowId", type: "string" },
          { name: "payer", type: "address" },
          { name: "payTo", type: "address" },
          { name: "token", type: "address" },
          { name: "amount", type: "uint256" },
          { name: "nonce", type: "bytes32" },
          { name: "validUntil", type: "uint256" },
        ],
      },
      primaryType: "PaymentMandate",
      message: {
        flowId: order.flow_id,
        payer: String(args.payer),
        payTo: order.pay_to,
        token: MOCK_TOKEN_ADDRESS,
        amount: order.amount_raw,
        nonce,
        validUntil: Math.floor(quoteExpires.getTime() / 1000),
      },
    };
    return {
      flow_id: order.flow_id,
      payment_request_id: order.payment_request_id,
      payer: String(args.payer),
      pay_to: order.pay_to,
      token_total_raw: order.amount_raw,
      token: MOCK_TOKEN_ADDRESS,
      quote_expires_at: quoteExpires.toISOString(),
      cart_hash: order.cart_hash,
      eip712,
      payment_payload: {
        x402Version: 2,
        scheme: "exact",
        network: this.opts.networkName,
        payload: { signature: null, authorization: eip712.message },
        mock: true,
      },
      payment_mandate_contents: {
        flow_id: order.flow_id,
        payment_request_id: order.payment_request_id,
        merchant_name: order.merchant_name,
        cart_hash: order.cart_hash,
        token_total_raw: order.amount_raw,
        token: MOCK_TOKEN_ADDRESS,
        decimals: 6,
        pay_to: order.pay_to,
        payer: String(args.payer),
        quote_expires_at: quoteExpires.toISOString(),
      },
      mock: true,
    };
  }

  private finalizePayment(args: Record<string, any>) {
    const contents = args.payment_mandate_contents ?? {};
    const flowId = String(contents.flow_id ?? "");
    const order = this.orders.get(flowId);
    if (!order) throw new HspToolError("finalize_payment", "FLOW_NOT_FOUND", `no order for flow_id ${flowId}`);
    if (!args.signature || !/^0x[0-9a-fA-F]{130}$/.test(String(args.signature))) {
      throw new HspToolError("finalize_payment", "BAD_SIGNATURE", "signature must be a 65-byte hex string");
    }
    order.signature = String(args.signature);
    return {
      flow_id: flowId,
      status: "payment-mandate-finalized",
      payment_mandate_json: {
        flow_id: flowId,
        payment_request_id: order.payment_request_id,
        merchant_name: order.merchant_name,
        cart_hash: String(args.cart_hash),
        signature: String(args.signature),
        payment_payload: args.payment_payload,
        payment_mandate_contents: contents,
        mock: true,
      },
      mock: true,
    };
  }

  private submitPayment(args: Record<string, any>) {
    const mandate = args.payment_mandate_json ?? {};
    const flowId = String(mandate.flow_id ?? "");
    const order = this.orders.get(flowId);
    if (!order) throw new HspToolError("submit_payment", "FLOW_NOT_FOUND", `no order for flow_id ${flowId}`);
    order.submitted_at = nowIso();
    return {
      flow_id: flowId,
      status: "payment-submitted",
      submitted_at: order.submitted_at,
      mock: true,
    };
  }

  private queryPayment(args: Record<string, any>): QueryPaymentResult {
    const flowId = String(args.flow_id ?? "");
    const order = this.orders.get(flowId);
    if (!order) throw new HspToolError("query_payment", "FLOW_NOT_FOUND", `no order for flow_id ${flowId}`);
    if (args.expected_merchant_name && args.expected_merchant_name !== order.merchant_name) {
      throw new HspToolError("query_payment", "MERCHANT_MISMATCH", "expected_merchant_name does not match the order");
    }
    if (!order.submitted_at) {
      return { flow_id: flowId, status: "payment-submitted", status_reason: "not submitted yet", mock: true } as any;
    }

    order.queries += 1;
    const finalizeAfter = this.opts.finalizeAfter ?? 3;
    const base: Omit<QueryPaymentResult, "status"> = {
      flow_id: flowId,
      payment_request_id: order.payment_request_id,
      merchant_name: order.merchant_name,
      attribution_verified: true,
    };

    if (order.queries < finalizeAfter) {
      const mid = ["payment-verified", "payment-processing", "payment-included"];
      return {
        ...base,
        status: mid[Math.min(order.queries - 1, mid.length - 1)],
        status_reason: "dry-run: confirmation in progress",
        mock: true,
      } as any;
    }

    return {
      ...base,
      status: "payment-finalized",
      status_reason: "dry-run finality (no on-chain settlement was executed)",
      payment: {
        tx_signature: `DRY-RUN-${keccak256(toHex(flowId)).slice(2, 18)}`,
        payer: order.payer,
        pay_to: order.pay_to,
        token_total_raw: order.amount_raw,
      },
      mock: true,
    } as any;
  }
}
