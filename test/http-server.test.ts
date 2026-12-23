import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  WindowLimiter,
  clientAddress,
  countToolCalls,
  createHttpHandler,
  optionsFromEnv,
  type HttpOptions,
} from "../src/http-server.ts";
import type { Backends } from "../src/server.ts";
import { EbookCatalog } from "../src/sources/ebook.ts";

const TOKEN = "test-token-0123456789abcdef";

function fakeBackends(): Backends {
  const ntpc = {
    async search() {
      return { serach: { statusCode: 0, total: 1, bookinfo: [{ mId: 7, title: "原子習慣", itemCount: 2 }] } };
    },
    async bibliographic() {
      return {
        bibliographic: {
          statusCode: 0,
          title: "原子習慣",
          queryCount: 2,
          items: [
            { area_name: "總館", book_status: "在架" },
            { area_name: "板橋分館", book_status: "在架" },
          ],
        },
      };
    },
    async bookList() {
      return { bookList: { statusCode: 0, resultList: [{ itemAmount: 2, shelfAmount: 2, reserveAmount: 0 }] } };
    },
  };
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected call");
  };
  return {
    ntpc: ntpc as unknown as Backends["ntpc"],
    nlpi: { graphql: unexpected },
    nlpiEbook: { graphql: unexpected },
    ebookservice: { json: unexpected },
    taiwanEbook: { page: unexpected },
    ebooks: new EbookCatalog([
      {
        platform: "taiwanebook",
        name: "假平台",
        async search() {
          return { platform: "taiwanebook", platform_name: "假平台", total_results: 0, items: [], search_url: "" };
        },
      },
    ]),
  };
}

const baseOptions: HttpOptions = {
  authToken: TOKEN,
  globalPerMinute: 100,
  perClientPerMinute: 3,
  trustProxy: false,
  defaultNtpcBranches: [],
  defaultNlpiBranches: [],
};

describe("HTTP 模式", () => {
  let server: Server;
  let base: string;

  before(async () => {
    const handler = createHttpHandler(baseOptions, fakeBackends());
    server = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function connect(path: string, headers: Record<string, string> = {}): Promise<Client> {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(path, base), { requestInit: { headers } }));
    return client;
  }

  it("answers the health check without a token", async () => {
    const response = await fetch(`${base}/healthz`);
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { ok: boolean }).ok, true);
  });

  it("rejects missing and wrong tokens", async () => {
    const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };
    assert.equal((await fetch(`${base}/mcp`, init)).status, 401);
    assert.equal((await fetch(`${base}/mcp?key=wrong`, init)).status, 401);
    const wrongHeader = await fetch(`${base}/mcp`, {
      ...init,
      headers: { ...init.headers, Authorization: "Bearer nope" },
    });
    assert.equal(wrongHeader.status, 401);
  });

  it("refuses GET in stateless mode", async () => {
    const response = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(response.status, 405);
  });

  it("serves tools with a bearer token and applies branch parameters", async () => {
    const client = await connect("/mcp?ntpc_branches=板橋", { Authorization: `Bearer ${TOKEN}` });
    const tools = await client.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name).sort(),
      [
        "browse_ebook_categories",
        "check_reading_list",
        "get_book_details",
        "get_book_exhibitions",
        "get_book_holdings",
        "get_ebook_details",
        "get_hot_books",
        "get_hot_keywords",
        "get_library_news",
        "get_new_books",
        "list_branches",
        "search_books",
        "search_ebooks",
      ],
    );
    // 工具目錄要求四個提示都要明確標成布林值。
    for (const { name, annotations } of tools.tools) {
      assert.deepEqual(
        annotations,
        { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        name,
      );
    }
    const result = await client.callTool({ name: "get_book_holdings", arguments: { bib_id: "7" } });
    const body = JSON.parse((result.content as Array<{ text: string }>)[0].text);
    assert.deepEqual(body.preferred_branches, ["板橋"]);
    assert.equal(body.holdings[0].branch, "板橋分館");
    await client.close();
  });

  it("accepts the token as a key parameter and rate-limits tool calls", async () => {
    const client = await connect(`/mcp?key=${TOKEN}`);
    // 前一個測試用掉 1 次；每個 IP 每分鐘 3 次。
    for (let call = 0; call < 2; call += 1) {
      const result = await client.callTool({ name: "search_ebooks", arguments: { keyword: "x" } });
      assert.equal(result.isError ?? false, false);
    }
    await assert.rejects(client.callTool({ name: "search_ebooks", arguments: { keyword: "x" } }), /429|太頻繁/);
    // 列出工具不算額度。
    await client.listTools();
    await client.close();
  });
});

describe("HTTP 設定", () => {
  it("requires a token when listening publicly", () => {
    assert.throws(() => optionsFromEnv({ HOST: "0.0.0.0" }), /MCP_AUTH_TOKEN/);
    assert.throws(() => optionsFromEnv({ MCP_AUTH_TOKEN: "short" }), /16/);
    const local = optionsFromEnv({});
    assert.equal(local.host, "127.0.0.1");
    assert.equal(local.port, 8787);
    const remote = optionsFromEnv({ MCP_AUTH_TOKEN: TOKEN, PORT: "9000", NTPC_PREFERRED_BRANCHES: "板橋,總館" });
    assert.equal(remote.host, "0.0.0.0");
    assert.equal(remote.port, 9000);
    assert.deepEqual(remote.options.defaultNtpcBranches, ["板橋", "總館"]);
  });

  it("picks the client address safely", () => {
    const req = {
      headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4", "fly-client-ip": "5.5.5.5" },
      socket: { remoteAddress: "10.0.0.1" },
    } as never;
    assert.equal(clientAddress(req, { trustProxy: false }), "10.0.0.1");
    assert.equal(clientAddress(req, { trustProxy: true }), "1.2.3.4");
    assert.equal(clientAddress(req, { trustProxy: false, clientIpHeader: "Fly-Client-IP" }), "5.5.5.5");
  });

  it("counts only tool calls", () => {
    assert.equal(countToolCalls({ method: "initialize" }), 0);
    assert.equal(countToolCalls([{ method: "tools/call" }, { method: "tools/list" }, { method: "tools/call" }]), 2);
  });

  it("frees the window after a minute", () => {
    const limiter = new WindowLimiter(2, 60_000);
    assert.equal(limiter.take("a", 0), 0);
    assert.equal(limiter.take("a", 1_000), 0);
    assert.equal(limiter.take("a", 2_000), 58);
    assert.equal(limiter.take("b", 2_000), 0);
    assert.equal(limiter.take("a", 60_001), 0);
  });
});
