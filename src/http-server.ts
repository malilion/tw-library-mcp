#!/usr/bin/env node
import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { readPreferredBranches } from "./catalog.js";
import { SERVER_VERSION, createBackends, createServer, type Backends } from "./server.js";

const MAX_BODY_BYTES = 1_000_000;
const WINDOW_MS = 60_000;

export interface HttpOptions {
  /** 連線密鑰。沒有設定時只允許本機連線。 */
  authToken?: string;
  /** 全站每分鐘最多幾次工具呼叫。 */
  globalPerMinute: number;
  /** 每個來源 IP 每分鐘最多幾次工具呼叫。 */
  perClientPerMinute: number;
  /** 在反向代理後面時，從 X-Forwarded-For 最右邊（代理自己加上的那一段）取來源 IP。 */
  trustProxy: boolean;
  /** 代理提供的來源 IP 標頭，例如 Fly.io 的 fly-client-ip。設定時優先使用。 */
  clientIpHeader?: string;
  /** 網址沒帶分館參數時用的預設值。 */
  defaultNtpcBranches: string[];
  defaultNlpiBranches: string[];
}

/** 一分鐘的滑動視窗計數，超過上限就拒絕。 */
export class WindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs = WINDOW_MS) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** 還有額度就記一筆並回傳 0；沒有額度就回傳要等幾秒。 */
  take(key: string, now = Date.now()): number {
    const since = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((time) => time > since);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) {
      for (const [entry, times] of this.hits) {
        if (times.every((time) => time <= since)) {
          this.hits.delete(entry);
        }
      }
    }
    return 0;
  }
}

function tokenMatches(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function presentedToken(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith("bearer ")) {
    return header.slice(7).trim();
  }
  // 有些 MCP 客戶端不能自訂標頭，允許把密鑰放在網址的 key 參數。
  return url.searchParams.get("key") ?? undefined;
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return (Array.isArray(value) ? value[value.length - 1] : value)?.trim() || undefined;
}

export function clientAddress(req: IncomingMessage, options: Pick<HttpOptions, "trustProxy" | "clientIpHeader">): string {
  if (options.clientIpHeader) {
    const value = headerValue(req, options.clientIpHeader);
    if (value) {
      return value;
    }
  }
  if (options.trustProxy) {
    // 最左邊可以被客戶端偽造，取最右邊：那是前面這一層代理看到的位址。
    const last = headerValue(req, "x-forwarded-for")?.split(",").pop()?.trim();
    if (last) {
      return last;
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new RangeError("body too large");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function countToolCalls(body: unknown): number {
  const messages = Array.isArray(body) ? body : [body];
  return messages.filter(
    (message) =>
      typeof message === "object" && message !== null && (message as { method?: unknown }).method === "tools/call",
  ).length;
}

function branchesFrom(url: URL, name: string, fallback: string[]): string[] {
  const value = url.searchParams.get(name);
  return value == null ? fallback : readPreferredBranches(value);
}

/**
 * 處理 HTTP 請求。MCP 走無狀態的 Streamable HTTP：每個 POST 建一個 server，
 * 但所有請求共用同一份 backends，館方主機看到的仍是排隊、有快取的流量。
 */
export function createHttpHandler(options: HttpOptions, backends: Backends = createBackends()) {
  const globalLimiter = new WindowLimiter(options.globalPerMinute);
  const clientLimiter = new WindowLimiter(options.perClientPerMinute);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/healthz") {
      sendJson(res, 200, { ok: true, version: SERVER_VERSION });
      return;
    }
    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "not found" });
      return;
    }

    if (options.authToken) {
      const token = presentedToken(req, url);
      if (!token || !tokenMatches(token, options.authToken)) {
        rpcError(res, 401, "缺少或錯誤的連線密鑰。", { "WWW-Authenticate": 'Bearer realm="ntpc-library-mcp"' });
        return;
      }
    }

    if (req.method !== "POST") {
      // 無狀態模式不提供 GET 串流和 DELETE session。
      rpcError(res, 405, "Method not allowed.", { Allow: "POST" });
      return;
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch (error) {
      if (error instanceof RangeError) {
        rpcError(res, 413, "請求內容太大。");
      } else {
        sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
      }
      return;
    }

    // 只有工具呼叫會打館方主機，握手和列出工具不算額度。
    if (countToolCalls(body) > 0) {
      const client = clientAddress(req, options);
      const wait = clientLimiter.take(client) || globalLimiter.take("all");
      if (wait > 0) {
        rpcError(res, 429, `查詢太頻繁，請 ${wait} 秒後再試。`, { "Retry-After": String(wait) });
        return;
      }
    }

    const server = createServer(backends, {
      ntpcBranches: branchesFrom(url, "ntpc_branches", options.defaultNtpcBranches),
      nlpiBranches: branchesFrom(url, "nlpi_branches", options.defaultNlpiBranches),
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) {
        rpcError(res, 500, "伺服器內部錯誤。");
      }
    }
  };
}

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function optionsFromEnv(env: NodeJS.ProcessEnv): { options: HttpOptions; host: string; port: number } {
  const authToken = env.MCP_AUTH_TOKEN?.trim() || undefined;
  const host = env.HOST?.trim() || (authToken ? "0.0.0.0" : "127.0.0.1");
  if (!authToken && !isLoopback(host)) {
    throw new Error("對外開放時一定要設定 MCP_AUTH_TOKEN。只在本機測試時，請不要設定 HOST，或設為 127.0.0.1。");
  }
  if (authToken && authToken.length < 16) {
    throw new Error("MCP_AUTH_TOKEN 至少要 16 個字元，建議用 openssl rand -hex 32 產生。");
  }
  return {
    host,
    port: positiveInt(env.PORT, 8787),
    options: {
      authToken,
      globalPerMinute: positiveInt(env.MCP_RATE_LIMIT_GLOBAL, 120),
      perClientPerMinute: positiveInt(env.MCP_RATE_LIMIT_PER_CLIENT, 30),
      trustProxy: env.MCP_TRUST_PROXY === "1" || env.MCP_TRUST_PROXY === "true",
      clientIpHeader: env.MCP_CLIENT_IP_HEADER?.trim() || undefined,
      defaultNtpcBranches: readPreferredBranches(env.NTPC_PREFERRED_BRANCHES),
      defaultNlpiBranches: readPreferredBranches(env.NLPI_PREFERRED_BRANCHES),
    },
  };
}

async function main(): Promise<void> {
  const { options, host, port } = optionsFromEnv(process.env);
  const handler = createHttpHandler(options);
  const server = createHttpServer((req, res) => {
    void handler(req, res);
  });
  server.listen(port, host, () => {
    const auth = options.authToken ? "需要密鑰" : "未設密鑰，只接受本機連線";
    console.error(`ntpc-library-mcp ${SERVER_VERSION} 在 http://${host}:${port}/mcp 等待連線（${auth}）`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
