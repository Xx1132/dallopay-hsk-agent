import { Router } from "express";
import { randomBytes } from "node:crypto";
import type { Address, AgentCard, Quote } from "../types.js";
import { scaleUsd } from "../money.js";
import type { TokenInfo } from "../hsp/types.js";

/** Services the seller agent sells, with list prices in USD. */
export const SERVICES: Record<string, { price: string; description: string }> = {
  "settlement-report": {
    price: "1.00",
    description: "Per-wallet settlement report: inflow totals, counterparties and a signed receipt",
  },
  "invoice-audit": {
    price: "0.50",
    description: "Audit one invoice against the settlement it claims to reference",
  },
  "payout-reconcile": {
    price: "2.00",
    description: "Reconcile a payout batch against on-chain transfers and return a receipt",
  },
};

export interface SellerOptions {
  payTo: Address;
  token: TokenInfo;
  merchantName: string;
  publicUrl: string;
  sellerAgentName?: string;
  quoteTtlMs?: number;
}

/**
 * Seller agent: publishes a price for a service and the terms of payment.
 * Everything a buyer agent needs to decide — service, amount, token, payee, expiry — is in the quote.
 */
export class SellerAgent {
  constructor(private readonly opts: SellerOptions) {}

  get sellerAgentName(): string {
    return this.opts.sellerAgentName ?? "dallopay-seller-agent";
  }

  issueQuote(params: { service: string; amountUsd?: string; description?: string }): Quote {
    const svc = SERVICES[params.service];
    if (!svc) throw new Error(`unknown service: ${params.service}`);
    const amountUsd = params.amountUsd ?? svc.price;
    const ttl = this.opts.quoteTtlMs ?? 15 * 60_000;
    const now = new Date();
    return {
      quoteId: `quote-${randomBytes(6).toString("hex")}`,
      sellerAgent: this.sellerAgentName,
      service: params.service,
      description: params.description ?? svc.description,
      amountUsd,
      amountRaw: scaleUsd(amountUsd, this.opts.token.decimals),
      token: this.opts.token.symbol,
      tokenAddress: this.opts.token.address as Address,
      decimals: this.opts.token.decimals,
      paymentProtocol: this.opts.token.paymentProtocol,
      payTo: this.opts.payTo,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttl).toISOString(),
      agentCardUrl: `${this.opts.publicUrl}/.well-known/agent-card.json`,
    };
  }

  agentCard(): AgentCard {
    const payTo = this.opts.payTo;
    return {
      name: this.sellerAgentName,
      description:
        "DalloPay settlement agent: sells settlement reports that are paid through HashKey HSP and proven by an on-chain receipt hash.",
      version: "0.1.0",
      url: this.opts.publicUrl,
      protocolVersion: "0.2.0",
      capabilities: { streaming: false, pushNotifications: false },
      defaultInputModes: ["application/json"],
      defaultOutputModes: ["application/json"],
      skills: Object.entries(SERVICES).map(([id, svc]) => ({
        id,
        name: id,
        description: svc.description,
        tags: ["settlement", "receipt", "stablecoin", "hsp"],
        examples: [`Pay ${svc.price} USD for ${id} and return a receipt with an on-chain hash`],
        pricing: { model: "fixed", amount: svc.price, currency: "USD", payTo },
      })),
      payments: {
        rail: "HashKey Settlement Platform (HSP) — Agentic Payment tools",
        settlement: "HSP payment mandate, finalized by the HSP gateway",
        mandate: "EIP-712 PaymentMandate, signed by the buyer agent's wallet",
        receipt: {
          schema: "dallopay.receipt/1",
          hash: "keccak256 over canonical JSON of the receipt",
          registry: "ReceiptRegistry on HashKey Chain",
        },
      },
    };
  }
}

export function sellerRouter(seller: SellerAgent): Router {
  const router = Router();

  router.get("/.well-known/agent-card.json", (_req, res) => {
    res.json(seller.agentCard());
  });

  router.get("/agent-card.json", (_req, res) => {
    res.json(seller.agentCard());
  });

  // The quote endpoint a buyer agent calls before it decides to pay.
  router.get("/quote", (req, res) => {
    const service = String(req.query.service ?? "");
    const amount = req.query.amount ? String(req.query.amount) : undefined;
    try {
      const quote = seller.issueQuote({ service, amountUsd: amount });
      res.json(quote);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message, services: Object.keys(SERVICES) });
    }
  });

  return router;
}
