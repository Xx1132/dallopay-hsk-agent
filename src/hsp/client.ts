import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  HSP_TOOLS,
  REQUIRED_TOOL,
  HspToolError,
  type HspGateway,
  type HspToolName,
} from "./types.js";

/**
 * Live HSP gateway: the documented Streamable HTTP MCP endpoint.
 *
 * Connection policy (hackathon guide): the QA endpoint is IP-allowlisted. If the first contact is
 * refused (403 from Cloudflare) or times out, we do not retry in a loop — we record the outcome and
 * let the caller fall back to the dry-run gateway.
 */

export interface HspProbe {
  url: string;
  checkedAt: string;
  healthStatus: number | null;
  connected: boolean;
  tools: string[];
  missingTools: string[];
  error?: string;
  verdict: "ready" | "blocked" | "incomplete";
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function shortError(err: unknown): string {
  const e = err as any;
  const msg = String(e?.message ?? e);
  const cause = e?.cause ? ` (${String(e.cause?.message ?? e.cause)})` : "";
  // The endpoint answers with a Cloudflare HTML page; keep the readable part only.
  return `${msg}${cause}`.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** One single connection test. Never loops. */
export async function probeHsp(url: string, timeoutMs = 20_000): Promise<HspProbe> {
  const checkedAt = new Date().toISOString();
  let healthStatus: number | null = null;
  let error: string | undefined;

  try {
    const healthUrl = new URL("health", url).toString();
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)) });
    healthStatus = res.status;
  } catch (e) {
    error = `health check failed: ${shortError(e)}`;
  }

  let tools: string[] = [];
  let connected = false;
  try {
    const probe = await withTimeout(connectAndList(url, timeoutMs), timeoutMs + 2_000, "HSP connect");
    tools = probe.tools;
    connected = true;
  } catch (e) {
    error = error ? `${error}; connect failed: ${shortError(e)}` : `connect failed: ${shortError(e)}`;
  }

  const missingTools = HSP_TOOLS.filter((t) => !tools.includes(t));
  const verdict: HspProbe["verdict"] = !connected ? "blocked" : missingTools.length ? "incomplete" : "ready";

  return { url, checkedAt, healthStatus, connected, tools, missingTools, error, verdict };
}

async function connectAndList(url: string, timeoutMs: number): Promise<{ tools: string[] }> {
  const client = new Client({ name: "dallopay-agent-settlement", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url));
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    return { tools: (listed.tools ?? []).map((t) => t.name) };
  } finally {
    await client.close().catch(() => {});
  }
}

export class LiveHspGateway implements HspGateway {
  readonly mode = "live" as const;
  private client: Client | null = null;

  constructor(
    private readonly url: string,
    private readonly timeoutMs = 30_000
  ) {}

  async listTools(): Promise<string[]> {
    const client = await this.ensure();
    const listed = await withTimeout(client.listTools(), this.timeoutMs, "tools/list");
    return (listed.tools ?? []).map((t) => t.name);
  }

  private async ensure(): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client({ name: "dallopay-agent-settlement", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.url));
    await withTimeout(client.connect(transport), this.timeoutMs, "HSP connect");
    const tools = (await client.listTools()).tools.map((t) => t.name);
    if (!tools.includes(REQUIRED_TOOL)) {
      await client.close().catch(() => {});
      throw new HspToolError(
        "tools/list",
        "MISSING_TOOL",
        `HSP endpoint is missing ${REQUIRED_TOOL}; refusing to run the settlement pipeline. Tools: ${tools.join(", ")}`
      );
    }
    this.client = client;
    return client;
  }

  async call<T = Record<string, unknown>>(
    name: HspToolName,
    args: Record<string, unknown>
  ): Promise<T> {
    const client = await this.ensure();
    const result = await withTimeout(
      client.callTool({ name, arguments: args }),
      this.timeoutMs,
      `tools/call ${name}`
    );

    const content = (result as any).content;
    let text: string | undefined;
    if (Array.isArray(content)) {
      const textPart = content.find((c: any) => c?.type === "text");
      if (textPart) text = String(textPart.text);
    }
    let parsed: any = text;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if ((result as any).isError) {
      const message =
        (parsed && typeof parsed === "object" && (parsed.message || parsed.error)) ||
        (typeof parsed === "string" ? parsed : "tool returned an error");
      const code = (parsed && typeof parsed === "object" && (parsed.code ?? parsed.error_code)) || undefined;
      throw new HspToolError(name, code, String(message), parsed);
    }

    if (parsed == null) throw new HspToolError(name, "EMPTY_RESPONSE", "tool returned no content");
    return parsed as T;
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
    }
  }
}
