import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Catalog, type BookCatalog } from "./catalog.js";
import { MiracleClient } from "./client.js";
import { toErrorBody } from "./errors.js";
import { EbookCatalog } from "./sources/ebook.js";
import { EBOOKSERVICE_SITES, EbookserviceSource } from "./sources/ebookservice.js";
import { NlpiEbookSource } from "./sources/nlpiEbook.js";
import { IpacHttp, NlpiCatalog, type IpacTransport } from "./sources/nlpiIpac.js";
import { TaiwanEbookSource } from "./sources/taiwanEbook.js";
import type { ReadingListInput, ReadingListResult } from "./types.js";

export const SERVER_VERSION = "1.3.0";

const textArgument = z.union([z.string(), z.number()]).transform((value) => String(value));

const libraryArgument = z
  .enum(["ntpc", "nlpi"])
  .optional()
  .describe("查哪一館：ntpc 新北市立圖書館（預設）、nlpi 國立公共資訊圖書館（台中，含黎明、中興分館）");

/**
 * 對館方主機的連線。快取、排隊和登入用的 session 都在這裡，
 * HTTP 模式下所有連線共用同一份，才不會因為人多就加倍打館方主機。
 */
export interface Backends {
  ntpc: MiracleClient;
  nlpi: IpacTransport;
  ebooks: EbookCatalog;
}

export function createBackends(): Backends {
  return {
    ntpc: new MiracleClient(),
    nlpi: new IpacHttp(),
    ebooks: new EbookCatalog([
      new NlpiEbookSource(),
      ...EBOOKSERVICE_SITES.map((site) => new EbookserviceSource(site)),
      new TaiwanEbookSource(),
    ]),
  };
}

export interface ServerPreferences {
  /** 新北市圖常用分館，只影響館藏排序。 */
  ntpcBranches?: string[];
  /** 國資圖常用分館，只影響館藏排序。 */
  nlpiBranches?: string[];
}

function jsonResult(data: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    isError,
  };
}

/** 建立一個 MCP server。stdio 模式建一次；HTTP 模式每個請求建一個，共用同一份 backends。 */
export function createServer(backends: Backends, preferences: ServerPreferences = {}): McpServer {
  const catalogs: Record<
    "ntpc" | "nlpi",
    BookCatalog & { checkReadingList(input: ReadingListInput): Promise<ReadingListResult> }
  > = {
    ntpc: new Catalog(backends.ntpc, preferences.ntpcBranches ?? []),
    nlpi: new NlpiCatalog(backends.nlpi, preferences.nlpiBranches ?? []),
  };
  const nlpiCatalog = catalogs.nlpi as NlpiCatalog;
  const ebooks = backends.ebooks;
  const ebookPlatforms = ebooks.platforms as [string, ...string[]];
  const server = new McpServer(
    {
      name: "tw-library-mcp",
      version: SERVER_VERSION,
    },
    {
      instructions: [
        "這是新北市立圖書館、國立公共資訊圖書館的紙本館藏，以及公共圖書館電子書平台的公開書目查詢。不能登入、借閱、預約、續借，也不能查個人借閱。",
        "紙本書用 search_books、get_book_holdings、check_reading_list。library 預設 ntpc（新北市立圖書館）；問國資圖、國立公共資訊圖書館或台中黎明、南投中興分館時用 nlpi。bib_id 只在同一館內有效，查分館時要帶同一個 library。",
        "問熱門書、最多人借的書時用 get_hot_books。目前只有國資圖提供公開排行，新北市立圖書館沒有；熱門度的算法和統計期間館方沒有說明，回答時不要說成確定的借閱次數。",
      "電子書用 search_ebooks，一次查國資圖電子書服務平台、台灣雲端書庫（新北市、教育雲）和國家圖書館的臺灣華文電子書庫。臺灣華文電子書庫是免費線上閱讀，不用借。各平台的冊數規則不同：國資圖有授權冊數和預約人數，縣市授權只給該縣市讀者；台灣雲端書庫是計次借閱，不用排隊，所以沒有冊數。",
        "紙本書先用 search_books。書名、作者、ISBN 或出版者完全對上的書目會排前面；同一筆完全對上的重複書目，才依實際冊數排序。其餘結果維持館方順序。每筆書目已附總冊數、在架冊數和預約人數。要看後面的結果就用 offset。",
        "再用 get_book_holdings 看各分館。先看 status_counts、branch_summary 和 earliest_due_date；不需要每一筆複本時加上 holdings_limit。",
        "問特定分館時使用 branch_filter。多個名稱用「或」、頓號或逗號分隔。",
        "branch_filter 和 only_available 只篩 holdings。total_copies、available_copies、reservation_count 仍是整本書的數字。",
        "常用分館（本機用環境變數 NTPC_PREFERRED_BRANCHES、NLPI_PREFERRED_BRANCHES，遠端用網址參數 ntpc_branches、nlpi_branches）只決定兩館館藏的顯示順序，不會改成另一種篩選。",
        "一次查多筆關鍵字用 check_reading_list。它使用和單筆查詢相同的 search_type、branch_filter、only_available。書名、作者、ISBN 都可以，一次最多 10 筆。",
        "查無資料時清單是空的並附上 message，表示館方沒有符合「這個關鍵字」的資料，不代表館內沒有相關的書。",
        "館方目錄只做關鍵字比對，不懂語意。讀者用描述找書（例如「AI 時代怎麼讓網站被搜尋到」）時，先自己拆成書上可能出現的詞（SEO、搜尋引擎最佳化、生成式 AI）再查，不要整句丟進去。",
        "查無資料或結果不相關時，依序換方法重試，每次說明換了什麼：1. 縮短關鍵字，只留核心詞，或拿掉書名號、副標題；2. 換近義詞、中英文或簡繁寫法（人工智慧/AI/人工智能、臺灣/台灣）；3. 紙本書改用 search_type \"subject\" 查館方主題詞（例如「搜尋引擎」「網路行銷」），主題詞是館方編好的分類，最接近語意查詢；4. 改用作者或出版者查；5. 換另一館或 search_ebooks。試過兩三組還是沒有，就告訴讀者試過哪些詞。",
        "結果太多或排前面的書不相關時，改用 search_type \"title\" 或加上更具體的詞縮小範圍，或用 offset 往後看。",
      ].join("\n"),
    },
  );

  server.registerTool(
    "search_books",
    {
      title: "搜尋紙本館藏書目",
      description:
        "用關鍵字搜尋新北市立圖書館（library=ntpc，預設）或國立公共資訊圖書館（library=nlpi）的紙本館藏書目。國資圖的搜尋結果沒有 ISBN，冊數是逐筆查館藏算出來的，所以比較慢。search_type 可指定全欄位、書名、作者、ISBN、出版者或主題。回傳書目編號、書名、作者、出版者、出版年、ISBN、館藏頁網址，以及總冊數、在架冊數和預約人數。和這次查詢欄位完全對上的結果會排前面；只有這種重複書目才依實際冊數排序。offset 可略過前面的結果。查無資料時回傳空陣列與提示，不丟出例外。館方只做關鍵字比對：查無資料時，改用較短的核心詞、近義詞，或 search_type subject 查主題詞再試。",
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        keyword: textArgument
          .pipe(z.string().trim().min(1))
          .describe("搜尋關鍵字，可以是書名、作者、ISBN、出版者或主題"),
        search_type: z
          .enum(["all", "title", "author", "isbn", "publisher", "subject"])
          .optional()
          .describe("檢索類型：all 全欄位、title 書名、author 作者、isbn、publisher 出版者、subject 主題。預設 all"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("回傳筆數上限，1 到 20，預設 5"),
        offset: z
          .number()
          .int()
          .min(0)
          .max(80)
          .optional()
          .describe("略過前面幾筆。預設 0。一次最多整理前 100 筆"),
        library: libraryArgument,
      },
    },
    async ({ keyword, search_type, limit, offset, library }) => {
      try {
        const result = await catalogs[library ?? "ntpc"].searchBooks({ keyword, search_type, limit, offset });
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
        "用 search_books 取得的 bib_id 查同一本書在各分館（library 要和搜尋時相同）的索書號、館藏狀態、可否預約與應還日，並附上總冊數、在架冊數、預約人數、狀態統計、各分館摘要，以及最早應還日。branch_filter 用分館名稱關鍵字過濾，多個名稱可用「或」、頓號或逗號分隔。only_available 為 true 時只回傳目前在架上的複本。過濾不會改變全書的總冊數、在架冊數與預約人數。holdings_limit 可限制明細筆數，摘要仍涵蓋全部符合的複本。環境變數 NTPC_PREFERRED_BRANCHES 只會把這些分館排到前面。查無書目或沒有符合的分館時回傳空清單與提示。",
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
          .describe("分館名稱關鍵字。多個名稱用「或」、頓號或逗號分隔。留空表示全部分館"),
        only_available: z
          .boolean()
          .optional()
          .describe("是否只回傳目前在架上的館藏。預設 false"),
        holdings_limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("明細最多回傳幾筆。不填則回傳全部。狀態統計和分館摘要不受這個上限影響"),
        library: libraryArgument,
      },
    },
    async ({ bib_id, branch_filter, only_available, holdings_limit, library }) => {
      try {
        const result = await catalogs[library ?? "ntpc"].getBookHoldings({
          bib_id,
          branch_filter,
          only_available,
          holdings_limit,
        });
        return jsonResult(result);
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "check_reading_list",
    {
      title: "批次查詢書單在架狀態",
      description:
        "一次查多筆關鍵字，整理成新北市立圖書館（預設）或國資圖（library=nlpi）的館藏總表。每一筆使用和 search_books、get_book_holdings 相同的 search_type、branch_filter、only_available。書名、作者、ISBN 都可以。回傳對上的書目、總冊數、在架冊數、預約人數，以及篩選後的分館複本；複本太多時會截斷並標明剩餘筆數。常用分館只影響複本的排列順序。titles 可傳陣列，或用換行、頓號、分號分隔。一次最多 10 筆。某一筆查不到時，該列帶 message，其他筆仍會繼續查。",
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        titles: z
          .union([z.array(textArgument), textArgument])
          .describe("關鍵字清單。可傳陣列，或用換行、頓號、分號分隔的文字。一次最多 10 筆"),
        search_type: z
          .enum(["all", "title", "author", "isbn", "publisher", "subject"])
          .optional()
          .describe("這份清單的檢索類型。預設 all。看起來像 ISBN 的項目會改以 ISBN 查，除非 search_type 是 author"),
        branch_filter: z
          .string()
          .optional()
          .describe("分館名稱關鍵字。多個名稱用「或」、頓號或逗號分隔。留空表示全部分館"),
        only_available: z
          .boolean()
          .optional()
          .describe("是否只在總表列出目前在架上的複本。預設 false"),
        library: libraryArgument,
      },
    },
    async ({ titles, search_type, branch_filter, only_available, library }) => {
      try {
        const result = await catalogs[library ?? "ntpc"].checkReadingList({
          titles,
          search_type,
          branch_filter,
          only_available,
        });
        return jsonResult(result);
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "get_hot_books",
    {
      title: "熱門借閱排行",
      description:
        "列出國立公共資訊圖書館的熱門借閱排行（館方最多提供前 100 名）。scope 預設 books：一般圖書，不含漫畫套書和雜誌；all：含漫畫套書和雜誌，整套或整份只算一筆，所以常排前面；cumulative：歷年累計。每筆有名次、書目編號、書名、熱門度和館藏頁網址；要看在架狀況，用 bib_id 和 library=nlpi 呼叫 get_book_holdings。熱門度是館方系統給的數字，館方沒有說明是借閱次數還是自訂分數，也沒有說明統計期間，回答時要照實說。新北市立圖書館沒有公開的排行資料，問新北市圖的熱門書時要說明查不到，可以改提供國資圖的排行。",
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        scope: z
          .enum(["books", "all", "cumulative"])
          .optional()
          .describe("books 一般圖書（預設）、all 含漫畫套書和雜誌、cumulative 歷年累計"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("回傳幾筆，1 到 50，預設 10"),
        offset: z
          .number()
          .int()
          .min(0)
          .max(99)
          .optional()
          .describe("略過前面幾名。預設 0"),
      },
    },
    async ({ scope, limit, offset }) => {
      try {
        return jsonResult(await nlpiCatalog.getHotBooks({ scope, limit, offset }));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "search_ebooks",
    {
      title: "搜尋電子書平台",
      description:
        "用關鍵字同時搜尋多個公共圖書館電子書平台的公開書目。每個平台各自回傳書目編號、書名、作者、出版者、出版年、ISBN、類型（ebook、audiobook、magazine）、格式、書目頁網址，以及平台有提供時的授權冊數、可借冊數、預約人數和一般讀者現在能不能直接借。platforms 可指定只查哪些平台，不填就全部查。某個平台查無資料時帶 message，連線失敗時帶 error，其他平台照常回傳。只查公開書目，不能登入、借閱或預約。各平台只做關鍵字比對：查無資料時，改用較短的核心詞、近義詞或作者名再試。",
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        keyword: textArgument
          .pipe(z.string().trim().min(1))
          .describe("搜尋關鍵字，可以是書名、作者、ISBN 或出版者"),
        search_type: z
          .enum(["all", "title", "author", "isbn", "publisher"])
          .optional()
          .describe("檢索類型：all 全欄位、title 書名、author 作者、isbn、publisher 出版者。預設 all"),
        platforms: z
          .array(z.enum(ebookPlatforms))
          .optional()
          .describe("要查的平台代號。不填就全部查"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("每個平台回傳筆數上限，1 到 20，預設 5"),
        offset: z
          .number()
          .int()
          .min(0)
          .max(80)
          .optional()
          .describe("每個平台略過前面幾筆。預設 0"),
        only_available: z
          .boolean()
          .optional()
          .describe("只列出現在可以借的書（平台支援時）。預設 false"),
      },
    },
    async ({ keyword, search_type, platforms, limit, offset, only_available }) => {
      try {
        const result = await ebooks.search({
          keyword,
          search_type,
          platforms: platforms as never,
          limit,
          offset,
          only_available,
        });
        return jsonResult(result);
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  return server;
}
