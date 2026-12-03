import express, { type Express, type Request, type Response } from "express";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ROOT, loadConfig, explorerAddress, type AppConfig } from "./config.js";
import { JobStore } from "./jobs.js";
import { SellerAgent, SERVICES, sellerRouter } from "./agents/seller.js";
import { ChainAnchor, MemoryAnchor, type AnchorBackend } from "./chain.js";
import { resolveGateway } from "./gateway.js";
import { runSettlement, type Signer } from "./hsp/flow.js";
import { receiptHash, verifyReceiptDocument } from "./receipt.js";
import type { Address, SettlementJob } from "./types.js";
import type { HspProbe } from "./hsp/client.js";
import { MOCK_TOKEN_ADDRESS } from "./hsp/mock.js";

export interface AppContext {
  cfg: AppConfig;
  store: JobStore;
  seller: SellerAgent;
  anchor: AnchorBackend;
  signer: Signer;
  hspMode: "live" | "dry-run";
  hspReason: string;
  probe?: HspProbe;
  gateway: Awaited<ReturnType<typeof resolveGateway>>["gateway"];
  running: Set<string>;
  ephemeralWallet: boolean;
}

export async function createContext(overrides: Partial<AppConfig> = {}): Promise<AppContext> {
  const cfg = loadConfig(overrides);
  const store = new JobStore(cfg.dataDir);

  const mockToken = {
    symbol: "MOCK-USDC",
    address: MOCK_TOKEN_ADDRESS,
    decimals: 6,
    paymentProtocol: "eip3009",
  };
  let liveToken = mockToken;
  const token = cfg.hspMode === "live" ? liveToken : mockToken;

  const seller = new SellerAgent({
    payTo: (cfg.sellerAddress || "0x1111111111111111111111111111111111111111") as Address,
    token,
    merchantName: cfg.merchantName,
    publicUrl: cfg.publicUrl,
  });

  const resolved = await resolveGateway(cfg, store, {
    merchantName: cfg.merchantName,
    publicUrl: cfg.publicUrl,
    chainId: cfg.chainId,
    rpcUrl: cfg.rpcUrl,
    networkName: cfg.chainId === 177 ? "hashkey-mainnet" : "hashkey-testnet",
  });

  let signer: Signer;
  let ephemeralWallet = false;
  if (cfg.payerPrivateKey) {
    const account = privateKeyToAccount(cfg.payerPrivateKey);
    signer = { address: account.address, signTypedData: (td) => account.signTypedData(td) };
  } else {
    const account = privateKeyToAccount(generatePrivateKey());
    ephemeralWallet = true;
    signer = { address: account.address, signTypedData: (td) => account.signTypedData(td) };
  }

  const anchor: AnchorBackend =
    cfg.registryAddress && cfg.payerPrivateKey
      ? new ChainAnchor({
          rpcUrl: cfg.rpcUrl,
          chainId: cfg.chainId,
          explorerBase: cfg.explorerBase,
          registryAddress: cfg.registryAddress as Address,
          privateKey: cfg.payerPrivateKey,
        })
      : new MemoryAnchor();

  return {
    cfg,
    store,
    seller,
    anchor,
    signer,
    hspMode: resolved.mode,
    hspReason: resolved.reason,
    probe: resolved.probe,
    gateway: resolved.gateway,
    running: new Set(),
    ephemeralWallet,
  };
}

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  app.use(sellerRouter(ctx.seller));

  const status = () => ({
    ok: true,
    hsp: {
      mode: ctx.hspMode,
      reason: ctx.hspReason,
      endpoint: ctx.cfg.hspMcpUrl,
      probe: ctx.probe
        ? {
            checkedAt: ctx.probe.checkedAt,
            verdict: ctx.probe.verdict,
            healthStatus: ctx.probe.healthStatus,
            tools: ctx.probe.tools,
            missing: ctx.probe.missingTools,
            error: ctx.probe.error,
          }
        : undefined,
    },
    chain: {
      chainId: ctx.cfg.chainId,
      rpcUrl: ctx.cfg.rpcUrl,
      explorerBase: ctx.cfg.explorerBase,
      registry: ctx.cfg.registryAddress || null,
      registryExplorer: ctx.cfg.registryAddress
        ? explorerAddress(ctx.cfg, ctx.cfg.registryAddress)
        : null,
      anchorMode: ctx.anchor.mode,
      badge:
        ctx.cfg.chainId === 133
          ? "HashKey Chain Testnet · Demo"
          : ctx.cfg.chainId === 177
            ? "HashKey Chain Mainnet"
            : `Chain ${ctx.cfg.chainId}`,
    },
    wallet: { payer: ctx.signer.address, ephemeral: ctx.ephemeralWallet },
    seller: {
      payTo: ctx.seller.agentCard().skills[0]?.pricing.payTo,
      agentCard: `${ctx.cfg.publicUrl}/.well-known/agent-card.json`,
      services: SERVICES,
    },
  });

  app.get("/api/status", (_req, res) => res.json(status()));
  app.get("/api/services", (_req, res) => res.json(SERVICES));

  app.get("/api/qr", async (req: Request, res: Response) => {
    const data = String(req.query.data ?? "");
    if (!data) return res.status(400).json({ error: "data is required" });
    try {
      const png = await QRCode.toBuffer(data, { margin: 1, width: 320, color: { dark: "#0b1020", light: "#ffffff" } });
      res.type("png").send(png);
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.post("/api/settlements", async (req, res) => {
    const service = String(req.body?.service ?? "settlement-report");
    const amountUsd = req.body?.amountUsd ? String(req.body.amountUsd) : undefined;
    try {
      const quote = ctx.seller.issueQuote({ service, amountUsd });
      const { createSettlement } = await import("./hsp/flow.js");
      const job = await createSettlement({
        gateway: ctx.gateway,
        quote,
        buyerAddress: ctx.signer.address,
        merchantName: ctx.cfg.merchantName,
        onUpdate: (j) => ctx.store.save(j),
      });
      ctx.store.save(job);
      res.status(201).json(job);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/settlements", (_req, res) => res.json(ctx.store.list()));

  app.get("/api/settlements/:id", (req, res) => {
    const job = ctx.store.get(req.params.id);
    if (!job) return res.status(404).json({ error: "not found" });
    res.json(job);
  });

  app.post("/api/settlements/:id/run", async (req, res) => {
    const job = ctx.store.get(req.params.id);
    if (!job) return res.status(404).json({ error: "not found" });
    if (ctx.running.has(job.id)) return res.status(202).json({ ...job, note: "already running" });
    if (job.status === "anchored" || job.status === "finalized") {
      return res.status(200).json({ ...job, note: "already settled" });
    }
    ctx.running.add(job.id);
    runSettlement(job, {
      gateway: ctx.gateway,
      anchor: ctx.anchor,
      signer: ctx.signer,
      approve: async () => true, // demo page: the gate values are shown in the timeline
      explorerBase: ctx.cfg.explorerBase,
      merchantName: ctx.cfg.merchantName,
      chainId: ctx.cfg.chainId,
      networkName: ctx.cfg.chainId === 177 ? "hashkey-mainnet" : "hashkey-testnet",
      pollIntervalMs: ctx.cfg.pollIntervalMs || 1_200,
      onUpdate: (j) => ctx.store.save(j),
      log: (line) => console.log(`[job ${job.id.slice(0, 8)}] ${line}`),
    })
      .catch((e) => {
        job.status = "failed";
        job.error = (e as Error).message;
        ctx.store.save(job);
        console.error(`[job ${job.id.slice(0, 8)}] failed: ${(e as Error).message}`);
      })
      .finally(() => ctx.running.delete(job.id));
    res.status(202).json({ ...job, note: "settlement started" });
  });

  // Receipt lookup: re-hash the stored receipt and compare with the anchored value.
  app.get("/api/receipts/:hash", async (req, res) => {
    const hash = String(req.params.hash);
    const stored = ctx.store.receipt(hash);
    if (!stored) return res.status(404).json({ error: "receipt not found" });
    const verification = verifyReceiptDocument(stored.receipt, hash as `0x${string}`);
    const recomputed = receiptHash(stored.receipt);
    let onchain: unknown = null;
    try {
      onchain = await ctx.anchor.getReceipt(hash as `0x${string}`);
    } catch {
      onchain = null;
    }
    res.json({
      hash,
      receipt: stored.receipt,
      recomputed,
      hashMatches: verification.matches,
      anchored: Boolean(stored.anchor),
      anchor: stored.anchor ?? null,
      onchain,
      anchorMode: ctx.anchor.mode,
    });
  });

  app.get("/api/verify", async (req, res) => {
    const hash = String(req.query.hash ?? "").trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      return res.status(400).json({ error: "hash must be a 32-byte 0x-prefixed value" });
    }
    const stored = ctx.store.receipt(hash);
    const onchain = await ctx.anchor.getReceipt(hash as `0x${string}`).catch(() => null);
    res.json({
      hash,
      local: stored
        ? {
            found: true,
            hashMatches: verifyReceiptDocument(stored.receipt, hash as `0x${string}`).matches,
            receipt: stored.receipt,
            anchor: stored.anchor ?? null,
          }
        : { found: false },
      onchain,
      anchorMode: ctx.anchor.mode,
      verified: Boolean(stored && verifyReceiptDocument(stored.receipt, hash as `0x${string}`).matches) || Boolean(onchain),
    });
  });

  app.get("/pay/:flowId", (req, res) => {
    const job = ctx.store.get(req.params.flowId);
    res.redirect(job ? `/?job=${encodeURIComponent(job.id)}` : "/");
  });

  app.use(express.static(join(ROOT, "public")));
  app.get("/", (_req, res) => res.sendFile(join(ROOT, "public", "index.html")));

  return app;
}

export async function startServer(overrides: Partial<AppConfig> = {}): Promise<{
  app: Express;
  ctx: AppContext;
  port: number;
  close: () => Promise<void>;
}> {
  const ctx = await createContext(overrides);
  const app = createApp(ctx);
  const server = app.listen(ctx.cfg.port);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : ctx.cfg.port;
  return {
    app,
    ctx,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

export function newJobId(): string {
  return randomBytes(8).toString("hex");
}

// Entry point: `npm start`
const isMain = process.argv[1] && process.argv[1].endsWith("server.ts");
if (isMain || process.env.SERVE === "1") {
  const { port, ctx } = await startServer();
  console.log(`DalloPay Agent Settlement listening on http://localhost:${port}`);
  console.log(`HSP mode: ${ctx.hspMode} (${ctx.hspReason})`);
  console.log(`Chain: ${ctx.cfg.chainId} · registry: ${ctx.cfg.registryAddress || "(not set — anchor simulated)"}`);
}

export type { SettlementJob };
