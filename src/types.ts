export type Address = `0x${string}`;

/** A price offer published by the seller agent. */
export interface Quote {
  quoteId: string;
  sellerAgent: string;
  service: string;
  description: string;
  amountUsd: string;
  amountRaw: string;
  token: string;
  tokenAddress: Address;
  decimals: number;
  paymentProtocol: "eip3009" | "permit2" | string;
  payTo: Address;
  issuedAt: string;
  expiresAt: string;
  agentCardUrl: string;
}

/** A2A-style agent card served at /.well-known/agent-card.json */
export interface AgentCard {
  name: string;
  description: string;
  version: string;
  url: string;
  protocolVersion: string;
  capabilities: { streaming: boolean; pushNotifications: boolean };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
    examples: string[];
    pricing: { model: "fixed"; amount: string; currency: string; payTo: Address };
  }>;
  payments: {
    rail: string;
    settlement: string;
    mandate: string;
    receipt: { schema: string; hash: string; registry: string };
  };
}

export type SettlementStatus =
  | "quoted"
  | "order-created"
  | "prepared"
  | "signed"
  | "submitted"
  | "payment-safe"
  | "finalized"
  | "anchored"
  | "failed";

export type StepStatus = "pending" | "active" | "done" | "failed";

export interface Step {
  key: string;
  label: string;
  status: StepStatus;
  at?: string;
  detail?: string;
}

export interface SettlementJob {
  id: string;
  createdAt: string;
  updatedAt: string;
  service: string;
  description: string;
  amountUsd: string;
  quote: Quote;
  buyerAddress: Address;
  signerAddress?: Address;
  payTo: Address;
  hspMode: "live" | "dry-run";
  status: SettlementStatus;
  steps: Step[];
  order?: {
    flowId: string;
    paymentRequestId: string;
    paymentUrl: string;
    status: string;
    createdAt: string;
  };
  quoteLock?: {
    tokenTotalRaw: string;
    quoteExpiresAt: string;
    cartHash: string;
    estimatedFeeUsd?: string;
  };
  signature?: string;
  payment?: {
    status: string;
    statusReason?: string;
    txSignature?: string;
    queriedAt: string;
  };
  receipt?: {
    document: Record<string, unknown>;
    hash: `0x${string}`;
    path?: string;
  };
  anchor?: {
    txHash: string;
    explorerUrl: string;
    simulated: boolean;
    receiptHash: `0x${string}`;
    at: string;
    note?: string;
  };
  error?: string;
}

export function stepTemplate(): Step[] {
  return [
    { key: "quote", label: "Seller quote accepted", status: "pending" },
    { key: "order", label: "HSP order created", status: "pending" },
    { key: "prepare", label: "Quote locked (prepare_payment)", status: "pending" },
    { key: "sign", label: "Mandate signed (EIP-712)", status: "pending" },
    { key: "submit", label: "Submitted to HSP gateway", status: "pending" },
    { key: "finalized", label: "payment-finalized", status: "pending" },
    { key: "anchor", label: "Receipt anchored on HashKey Chain", status: "pending" },
  ];
}
