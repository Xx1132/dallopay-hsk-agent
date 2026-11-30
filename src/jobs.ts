import { join } from "node:path";
import { JsonFile } from "./store.js";
import type { SettlementJob } from "./types.js";

export interface ReceiptRecord {
  hash: `0x${string}`;
  flowId: string;
  jobId: string;
  receipt: Record<string, unknown>;
  createdAt: string;
  anchor?: {
    txHash: string;
    explorerUrl: string;
    simulated: boolean;
  };
}

interface StoreShape {
  jobs: SettlementJob[];
  receipts: Record<string, ReceiptRecord>;
  probe?: unknown;
}

/** Job + receipt persistence: one JSON file, saved whenever a step changes. */
export class JobStore {
  private readonly file: JsonFile<StoreShape>;

  constructor(dataDir: string) {
    this.file = new JsonFile<StoreShape>(join(dataDir, "settlements.json"), { jobs: [], receipts: {} });
  }

  list(): SettlementJob[] {
    return [...this.file.get().jobs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  get(id: string): SettlementJob | undefined {
    return this.file.get().jobs.find((j) => j.id === id || j.order?.flowId === id);
  }

  save(job: SettlementJob): SettlementJob {
    this.file.update((draft) => {
      const idx = draft.jobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) draft.jobs[idx] = job;
      else draft.jobs.push(job);
      if (job.receipt) {
        draft.receipts[job.receipt.hash] = {
          hash: job.receipt.hash,
          flowId: job.order?.flowId ?? "",
          jobId: job.id,
          receipt: job.receipt.document,
          createdAt: new Date().toISOString(),
          anchor: job.anchor
            ? { txHash: job.anchor.txHash, explorerUrl: job.anchor.explorerUrl, simulated: job.anchor.simulated }
            : undefined,
        };
      }
    });
    return job;
  }

  receipt(hash: string): ReceiptRecord | undefined {
    return this.file.get().receipts[hash.toLowerCase()] ?? this.file.get().receipts[hash];
  }

  receipts(): ReceiptRecord[] {
    return Object.values(this.file.get().receipts);
  }

  hasReceipt(hash: string): boolean {
    return Boolean(this.receipt(hash));
  }

  getProbe<T>(): T | undefined {
    return this.file.get().probe as T | undefined;
  }

  setProbe(probe: unknown): void {
    this.file.update((draft) => {
      draft.probe = probe;
    });
  }
}
