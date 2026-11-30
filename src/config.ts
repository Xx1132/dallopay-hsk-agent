import "dotenv/config";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "..");

function env(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}

export type HspModeSetting = "auto" | "live" | "dry-run";

export interface AppConfig {
  port: number;
  publicUrl: string;
  hspMcpUrl: string;
  hspMode: HspModeSetting;
  chainId: number;
  rpcUrl: string;
  explorerBase: string;
  registryAddress: `0x${string}` | "";
  payerPrivateKey: `0x${string}` | "";
  sellerAddress: `0x${string}` | "";
  dataDir: string;
  pollIntervalMs: number;
  merchantName: string;
}

export const MERCHANT_NAME = "DalloPay";

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const chainId = Number(env("CHAIN_ID", "133"));
  const isMainnet = chainId === 177;
  const cfg: AppConfig = {
    port: Number(env("PORT", "8787")),
    publicUrl: env("PUBLIC_URL", `http://localhost:${env("PORT", "8787")}`),
    hspMcpUrl: env("HSP_MCP_URL", "https://mcp-qa.hashkeymerchant.com/"),
    hspMode: (env("HSP_MODE", "auto") as HspModeSetting) || "auto",
    chainId,
    rpcUrl: env("RPC_URL", isMainnet ? "https://mainnet.hsk.xyz" : "https://testnet.hsk.xyz"),
    explorerBase: env(
      "EXPLORER_BASE",
      isMainnet ? "https://hsk.blockscout.com" : "https://testnet-explorer.hskchain.net"
    ),
    registryAddress: (env("RECEIPT_REGISTRY") as `0x${string}`) || "",
    payerPrivateKey: (env("PAYER_PRIVATE_KEY") as `0x${string}`) || "",
    sellerAddress: (env("SELLER_ADDRESS") as `0x${string}`) || "",
    dataDir: env("DATA_DIR") || join(ROOT, "data"),
    pollIntervalMs: Number(env("POLL_INTERVAL_MS", "0")) || 0,
    merchantName: env("MERCHANT_NAME", MERCHANT_NAME),
    ...overrides,
  };
  return cfg;
}

export function explorerTx(cfg: AppConfig, hash: string): string {
  return `${cfg.explorerBase}/tx/${hash}`;
}

export function explorerAddress(cfg: AppConfig, address: string): string {
  return `${cfg.explorerBase}/address/${address}`;
}
