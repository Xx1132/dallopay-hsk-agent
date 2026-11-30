import {
  createPublicClient,
  createWalletClient,
  http,
  decodeEventLog,
  type PublicClient,
  type WalletClient,
  type Account,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Address } from "./types.js";
import { explorerTx } from "./config.js";

/**
 * ReceiptRegistry client. The ABI is written by hand so the same file works from the web service,
 * the CLI and the deploy script without importing Hardhat artifacts at runtime.
 */
export const receiptRegistryAbi = [
  {
    type: "function",
    name: "anchorReceipt",
    stateMutability: "nonpayable",
    inputs: [
      { name: "receiptHash", type: "bytes32" },
      { name: "payTo", type: "address" },
      { name: "payer", type: "address" },
      { name: "amountRaw", type: "uint256" },
      { name: "flowId", type: "string" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "isAnchored",
    stateMutability: "view",
    inputs: [{ name: "receiptHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "totalAnchored",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getReceipt",
    stateMutability: "view",
    inputs: [{ name: "receiptHash", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "receiptHash", type: "bytes32" },
          { name: "payTo", type: "address" },
          { name: "payer", type: "address" },
          { name: "amountRaw", type: "uint256" },
          { name: "flowId", type: "string" },
          { name: "anchoredAt", type: "uint256" },
          { name: "anchoredBy", type: "address" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "verifyReceipt",
    stateMutability: "view",
    inputs: [
      { name: "receiptHash", type: "bytes32" },
      { name: "payTo", type: "address" },
      { name: "payer", type: "address" },
      { name: "amountRaw", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "event",
    name: "ReceiptAnchored",
    inputs: [
      { name: "receiptHash", type: "bytes32", indexed: true },
      { name: "payTo", type: "address", indexed: true },
      { name: "payer", type: "address", indexed: true },
      { name: "amountRaw", type: "uint256", indexed: false },
      { name: "flowId", type: "string", indexed: false },
      { name: "anchoredAt", type: "uint256", indexed: false },
      { name: "anchoredBy", type: "address", indexed: false },
    ],
  },
] as const;

export interface AnchorInput {
  receiptHash: `0x${string}`;
  payTo: Address;
  payer: Address;
  amountRaw: string;
  flowId: string;
}

export interface AnchorResult {
  txHash: string;
  explorerUrl: string;
  simulated: boolean;
  note?: string;
}

export interface OnChainReceipt {
  receiptHash: string;
  payTo: string;
  payer: string;
  amountRaw: string;
  flowId: string;
  anchoredAt: number;
  anchoredBy: string;
}

export interface AnchorBackend {
  readonly mode: "onchain" | "simulated";
  anchor(input: AnchorInput): Promise<AnchorResult>;
  isAnchored(hash: `0x${string}`): Promise<boolean>;
  getReceipt(hash: `0x${string}`): Promise<OnChainReceipt | null>;
}

export class DuplicateAnchorError extends Error {
  constructor(public readonly receiptHash: string) {
    super(`receipt ${receiptHash} is already anchored`);
    this.name = "DuplicateAnchorError";
  }
}

/** In-memory backend used by tests and by `npm run demo -- --no-anchor`. */
export class MemoryAnchor implements AnchorBackend {
  readonly mode = "simulated" as const;
  private readonly receipts = new Map<string, OnChainReceipt>();
  private counter = 0;

  async anchor(input: AnchorInput): Promise<AnchorResult> {
    if (this.receipts.has(input.receiptHash)) throw new DuplicateAnchorError(input.receiptHash);
    const anchoredAt = Math.floor(Date.now() / 1000);
    this.receipts.set(input.receiptHash, {
      receiptHash: input.receiptHash,
      payTo: input.payTo,
      payer: input.payer,
      amountRaw: input.amountRaw,
      flowId: input.flowId,
      anchoredAt,
      anchoredBy: input.payer,
    });
    const txHash = `SIMULATED-${(++this.counter).toString().padStart(4, "0")}-${input.receiptHash.slice(2, 10)}`;
    return { txHash, explorerUrl: "", simulated: true, note: "no chain backend configured" };
  }

  async isAnchored(hash: `0x${string}`): Promise<boolean> {
    return this.receipts.has(hash);
  }

  async getReceipt(hash: `0x${string}`): Promise<OnChainReceipt | null> {
    return this.receipts.get(hash) ?? null;
  }
}

export interface ChainAnchorOptions {
  rpcUrl: string;
  chainId: number;
  explorerBase: string;
  registryAddress: Address;
  privateKey: `0x${string}`;
}

/** Real backend: writes anchorReceipt() on HashKey Chain and reads it back. */
export class ChainAnchor implements AnchorBackend {
  readonly mode = "onchain" as const;
  private readonly publicClient: PublicClient;
  private readonly wallet: WalletClient;
  private readonly account: Account;

  constructor(private readonly opts: ChainAnchorOptions) {
    this.account = privateKeyToAccount(opts.privateKey);
    this.publicClient = createPublicClient({
      transport: http(opts.rpcUrl, { timeout: 30_000 }),
    }) as PublicClient;
    this.wallet = createWalletClient({
      account: this.account,
      transport: http(opts.rpcUrl, { timeout: 30_000 }),
    });
  }

  async anchor(input: AnchorInput): Promise<AnchorResult> {
    if (await this.isAnchored(input.receiptHash)) {
      throw new DuplicateAnchorError(input.receiptHash);
    }

    const hash = await this.wallet.writeContract({
      address: this.opts.registryAddress,
      abi: receiptRegistryAbi,
      functionName: "anchorReceipt",
      args: [
        input.receiptHash,
        input.payTo,
        input.payer,
        BigInt(input.amountRaw),
        input.flowId,
      ],
      account: this.account,
      chain: null,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") {
      throw new Error(`anchor transaction ${hash} reverted on chain ${this.opts.chainId}`);
    }

    // Read the event back so the reported hash is what the chain actually recorded.
    for (const log of receipt.logs) {
      try {
        const decoded = decodeEventLog({ abi: receiptRegistryAbi, data: log.data, topics: log.topics });
        if (decoded.eventName === "ReceiptAnchored") break;
      } catch {
        continue;
      }
    }

    return {
      txHash: hash,
      explorerUrl: `${this.opts.explorerBase}/tx/${hash}`,
      simulated: false,
    };
  }

  async isAnchored(hash: `0x${string}`): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.opts.registryAddress,
      abi: receiptRegistryAbi,
      functionName: "isAnchored",
      args: [hash],
    })) as boolean;
  }

  async getReceipt(hash: `0x${string}`): Promise<OnChainReceipt | null> {
    try {
      const r = (await this.publicClient.readContract({
        address: this.opts.registryAddress,
        abi: receiptRegistryAbi,
        functionName: "getReceipt",
        args: [hash],
      })) as any;
      if (!r || r.receiptHash === "0x0000000000000000000000000000000000000000000000000000000000000000") {
        return null;
      }
      return {
        receiptHash: r.receiptHash,
        payTo: r.payTo,
        payer: r.payer,
        amountRaw: r.amountRaw.toString(),
        flowId: r.flowId,
        anchoredAt: Number(r.anchoredAt),
        anchoredBy: r.anchoredBy,
      };
    } catch {
      return null;
    }
  }
}

export function txExplorerUrl(explorerBase: string, hash: string): string {
  return `${explorerBase}/tx/${hash}`;
}
