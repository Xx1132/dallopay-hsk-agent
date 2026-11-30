import type { AppConfig } from "./config.js";
import { DryRunHspGateway, type MockOptions } from "./hsp/mock.js";
import { LiveHspGateway, probeHsp, type HspProbe } from "./hsp/client.js";
import type { HspGateway } from "./hsp/types.js";
import type { JobStore } from "./jobs.js";

export interface ResolvedGateway {
  gateway: HspGateway;
  mode: "live" | "dry-run";
  probe?: HspProbe;
  reason: string;
}

/**
 * Decide how to reach HSP.
 *
 * The QA endpoint is IP-allowlisted, so the first contact is allowed to fail. We test it at most
 * once and remember the answer in data/settlements.json — later runs do not touch the endpoint
 * again unless `forceProbe` (npm run demo -- --probe) asks for it.
 */
export async function resolveGateway(
  cfg: AppConfig,
  store: JobStore,
  mockOpts: MockOptions,
  opts: { forceProbe?: boolean; log?: (line: string) => void } = {}
): Promise<ResolvedGateway> {
  const log = opts.log ?? (() => {});
  const dryRun = () => ({
    gateway: new DryRunHspGateway(mockOpts),
    mode: "dry-run" as const,
    reason: "dry-run gateway (local mock)",
  });

  if (cfg.hspMode === "dry-run") {
    return { ...dryRun(), reason: "HSP_MODE=dry-run" };
  }

  let probe = store.getProbe<HspProbe>();
  if (!probe || opts.forceProbe || cfg.hspMode === "live") {
    if (cfg.hspMode === "live" && probe && !opts.forceProbe) {
      probe = undefined;
    }
    if (!probe) {
      log(`HSP: single connection test against ${cfg.hspMcpUrl}`);
      probe = await probeHsp(cfg.hspMcpUrl);
      store.setProbe(probe);
      log(
        `HSP probe: verdict=${probe.verdict} health=${probe.healthStatus ?? "n/a"} tools=${probe.tools.length}` +
          (probe.error ? ` error=${probe.error.slice(0, 160)}` : "")
      );
    }
  }

  if (probe && probe.verdict === "ready") {
    return {
      gateway: new LiveHspGateway(cfg.hspMcpUrl),
      mode: "live",
      probe,
      reason: "HSP reachable and the 8 agentic-payment tools are listed",
    };
  }

  if (probe && probe.verdict === "incomplete") {
    throw new Error(
      `HSP answered but does not expose the full tool set (missing: ${probe.missingTools.join(", ")}). ` +
        `Refusing to run the settlement pipeline against it.`
    );
  }

  if (cfg.hspMode === "live") {
    throw new Error(
      `HSP_MODE=live but the endpoint is not reachable: ${probe?.error ?? "unknown error"}. ` +
        `Set HSP_MODE=dry-run to keep working against the local mock.`
    );
  }

  return {
    ...dryRun(),
    probe,
    reason: `HSP blocked (health=${probe?.healthStatus ?? "n/a"}): IP allowlist not granted — running dry-run`,
  };
}
