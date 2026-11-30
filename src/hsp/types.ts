export const HSP_TOOLS = [
  "get_chain_config",
  "create_order",
  "get_order",
  "prepare_payment",
  "estimate_fee",
  "finalize_payment",
  "submit_payment",
  "query_payment",
] as const;

export type HspToolName = (typeof HSP_TOOLS)[number];

/** The one tool we refuse to run without: without it a mandate can never be finalized. */
export const REQUIRED_TOOL = "finalize_payment" as const;

export interface HspGateway {
  readonly mode: "live" | "dry-run";
  /** Tool names the gateway exposes. */
  listTools(): Promise<string[]>;
  call<T = Record<string, unknown>>(name: HspToolName, args: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

export class HspToolError extends Error {
  constructor(
    public readonly tool: string,
    public readonly code: number | string | undefined,
    message: string,
    public readonly payload?: unknown
  ) {
    super(`${tool}: ${message}`);
    this.name = "HspToolError";
  }
}

/** 30043 = quote expired in the HSP status catalogue; re-prepare instead of re-submitting. */
export const HSP_QUOTE_EXPIRED = 30043;

export interface TokenInfo {
  symbol: string;
  address: string;
  decimals: number;
  paymentProtocol: "eip3009" | "permit2" | string;
}

export type HspStatus =
  | "payment-submitted"
  | "payment-verified"
  | "payment-processing"
  | "payment-included"
  | "payment-safe"
  | "payment-finalized"
  | "payment-timeout"
  | "payment-failed";

export interface QueryPaymentResult {
  flow_id: string;
  payment_request_id?: string;
  merchant_name?: string;
  attribution_verified?: boolean;
  status: HspStatus | string;
  status_reason?: string;
  payment?: {
    tx_signature?: string;
    payer?: string;
    pay_to?: string;
    token_total_raw?: string;
  };
}

export const TERMINAL_STATUSES = new Set(["payment-finalized", "payment-safe", "payment-failed"]);
