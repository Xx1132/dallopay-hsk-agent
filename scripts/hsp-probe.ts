import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, ROOT } from "../src/config.js";
import { probeHsp } from "../src/hsp/client.js";

/**
 * One HSP connection test, recorded to docs/hsp-probe.json as evidence.
 *
 * The hackathon guide asks for a single attempt: the QA endpoint is IP-allowlisted and repeated
 * retries get the same 403. Run this only when the network/allowlist situation has changed.
 */
const cfg = loadConfig();
console.log(`probing ${cfg.hspMcpUrl} (single attempt)…`);
const probe = await probeHsp(cfg.hspMcpUrl);
console.log(JSON.stringify(probe, null, 2));

mkdirSync(join(ROOT, "docs"), { recursive: true });
writeFileSync(join(ROOT, "docs", "hsp-probe.json"), JSON.stringify(probe, null, 2));
process.exit(probe.verdict === "ready" ? 0 : 3);
