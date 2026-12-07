#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Catalog } from "./catalog.js";
import { toErrorBody } from "./errors.js";

const textArgument = z.union([z.string(), z.number()]).transform((value) => String(value));

const catalog = new Catalog();
const server = new McpServer(
  {
    name: "ntpc-library-mcp",
    version: "1.0.0",
  },
  {
    instructions: [
      "這是新北市立圖書館的公開館藏查詢。不能登入、預約、續借，也不能查個人借閱。",
      "先用 search_books。結果已把書名最接近、而且實際有冊數的書目排在前面；同一本書若有多筆書目，優先用第一筆。",
      "再用 get_book_holdings 帶 bib_id，看各分館狀態、索書號、應還日，以及整本書的總冊數、在架冊數和預約人數。",
      "問特定分館時使用 branch_filter。多個分館用「或」或頓號，例如「鶯歌或總館」。",
      "branch_filter 和 only_available 只篩 holdings。total_copies、available_copies、reservation_count 仍是整本書的數字。",
      "查無資料時清單是空的並附上 message，這表示館方沒有符合的資料。",
    ].join("\n"),
  },
);

function jsonResult(data: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    isError,
  };
}

server.registerTool(
  "search_books",
  {
    title: "搜尋新北市立圖書館書目",
    description:
      "用關鍵字搜尋新北市立圖書館的公開館藏書目。search_type 可指定全欄位、書名、作者或 ISBN。回傳書目編號 bib_id、書名、作者、出版者、出版年、ISBN 與館藏頁網址。結果會把書名最接近、而且館內實際有冊數的書目排在前面。查無資料時回傳空陣列與提示，不丟出例外。接著用 get_book_holdings 查各分館在架狀態。",
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      keyword: textArgument
        .pipe(z.string().trim().min(1))
        .describe("搜尋關鍵字，可以是書名、作者或 ISBN"),
      search_type: z
        .enum(["all", "title", "author", "isbn"])
        .optional()
        .describe("檢索類型：all 全欄位、title 書名、author 作者、isbn。預設 all"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("回傳筆數上限，1 到 20，預設 5"),
    },
  },
  async ({ keyword, search_type, limit }) => {
    try {
      const result = await catalog.searchBooks({ keyword, search_type, limit });
      return jsonResult(result);
    } catch (error) {
      return jsonResult(toErrorBody(error), true);
    }
  },
);

server.registerTool(
  "get_book_holdings",
  {
    title: "查詢各分館館藏狀態",
    description:
      "用 search_books 取得的 bib_id 查同一本書在各分館的索書號、館藏狀態與應還日，並附上總冊數、在架冊數與預約人數。branch_filter 用分館名稱關鍵字過濾，多個分館可用「或」或頓號，例如「鶯歌或總館」。only_available 為 true 時只回傳目前在架上的複本。過濾不會改變總冊數、在架冊數與預約人數。查無書目或沒有符合的分館時回傳空清單與提示。",
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      bib_id: textArgument
        .pipe(z.string().trim().regex(/^\d+$/))
        .describe("search_books 回傳的書目編號"),
      branch_filter: z
        .string()
        .optional()
        .describe("分館名稱關鍵字。多個分館用「或」或頓號，例如「鶯歌或總館」。留空表示全部分館"),
      only_available: z
        .boolean()
        .optional()
        .describe("是否只回傳目前在架上的館藏。預設 false"),
    },
  },
  async ({ bib_id, branch_filter, only_available }) => {
    try {
      const result = await catalog.getBookHoldings({
        bib_id,
        branch_filter,
        only_available,
      });
      return jsonResult(result);
    } catch (error) {
      return jsonResult(toErrorBody(error), true);
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
