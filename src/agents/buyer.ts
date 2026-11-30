import type { Quote, SettlementJob } from "../types.js";
import type { HspGateway } from "../hsp/types.js";
import type { AnchorBackend } from "../chain.js";
import {
  assertQuoteMatchesRequest,
  createSettlement,
  runSettlement,
  type ApproveFn,
  type Signer,
} from "../hsp/flow.js";

export interface BuyerOptions {
  sellerBaseUrl: string;
  gateway: HspGateway;
  anchor: AnchorBackend;
  signer: Signer;
  merchantName: string;
  explorerBase: string;
  chainId?: number;
  networkName?: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  onUpdate?: (job: SettlementJob) => void;
  log?: (line: string) => void;
}

/**
 * Buyer agent: asks the seller agent for a price over HTTP, checks that the answer matches what it
 * asked for, then drives the HSP mandate through the settlement pipeline.
 */
export class BuyerAgent {
  constructor(private readonly opts: BuyerOptions) {}

  async requestQuote(params: { service: string; amountUsd?: string }): Promise<Quote> {
    const url = new URL("/quote", this.opts.sellerBaseUrl);
    url.searchParams.set("service", params.service);
    if (params.amountUsd) url.searchParams.set("amount", params.amountUsd);
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`seller quote failed: HTTP ${res.status} ${await res.text()}`);
    const quote = (await res.json()) as Quote;
    assertQuoteMatchesRequest(quote, { service: params.service, amountUsd: params.amountUsd });
    return quote;
  }

  async settle(params: {
    service: string;
    amountUsd?: string;
    approve: ApproveFn;
  }): Promise<SettlementJob> {
    const quote = await this.requestQuote({ service: params.service, amountUsd: params.amountUsd });
    this.opts.log?.(`quote received: ${quote.service} ${quote.amountUsd} ${quote.token} -> ${quote.payTo}`);

    const job = await createSettlement({
      gateway: this.opts.gateway,
      quote,
      buyerAddress: this.opts.signer.address,
      merchantName: this.opts.merchantName,
      onUpdate: this.opts.onUpdate,
    });

    return runSettlement(job, {
      gateway: this.opts.gateway,
      anchor: this.opts.anchor,
      signer: this.opts.signer,
      approve: params.approve,
      explorerBase: this.opts.explorerBase,
      merchantName: this.opts.merchantName,
      chainId: this.opts.chainId,
      networkName: this.opts.networkName,
      pollIntervalMs: this.opts.pollIntervalMs,
      maxWaitMs: this.opts.maxWaitMs,
      onUpdate: this.opts.onUpdate,
      log: this.opts.log,
    });
  }
}
