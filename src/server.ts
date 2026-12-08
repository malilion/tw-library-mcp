import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Catalog, type BookCatalog } from "./catalog.js";
import { MiracleClient } from "./client.js";
import { toErrorBody } from "./errors.js";
import { Discovery, type DiscoveryBackends } from "./discover.js";
import { SourceHttp } from "./http.js";
import { EbookCatalog } from "./sources/ebook.js";
import { EBOOKSERVICE_SITES, EbookserviceSource } from "./sources/ebookservice.js";
import type { JsonTransport } from "./sources/ebookserviceExtras.js";
import { NlpiEbookHttp, NlpiEbookSource, type NlpiEbookTransport } from "./sources/nlpiEbook.js";
import { IpacHttp, NlpiCatalog, type IpacTransport } from "./sources/nlpiIpac.js";
import { TaiwanEbookHttp, TaiwanEbookSource, type TaiwanEbookTransport } from "./sources/taiwanEbook.js";
import type { ReadingListInput, ReadingListResult } from "./types.js";

export const SERVER_VERSION = "1.4.0";

const textArgument = z.union([z.string(), z.number()]).transform((value) => String(value));

const libraryArgument = z
  .enum(["ntpc", "nlpi"])
  .optional()
  .describe("查哪一館：ntpc 新北市立圖書館（預設）、nlpi 國立公共資訊圖書館（台中，含黎明、中興分館）");

/**
 * 對館方主機的連線。快取、排隊和登入用的 session 都在這裡，
 * HTTP 模式下所有連線共用同一份，才不會因為人多就加倍打館方主機。
 */
export interface Backends extends DiscoveryBackends {
  ntpc: MiracleClient;
  nlpi: IpacTransport;
  nlpiEbook: NlpiEbookTransport;
  ebookservice: JsonTransport;
  taiwanEbook: TaiwanEbookTransport;
  ebooks: EbookCatalog;
}

export function createBackends(): Backends {
  const nlpiEbook = new NlpiEbookHttp();
  // 台灣雲端書庫偶爾回 503「系統更新中」，重試一次。
  const ebookserviceHttp = new SourceHttp("台灣雲端書庫", { minIntervalMs: 400, retries: 1 });
  const ebookservice: JsonTransport = {
    json: <T>(url: string, pageUrl: string) => ebookserviceHttp.json<T>({ url, pageUrl }),
  };
  const taiwanEbook = new TaiwanEbookHttp();
  return {
    ntpc: new MiracleClient(),
    nlpi: new IpacHttp(),
    nlpiEbook,
    ebookservice,
    taiwanEbook,
    ebooks: new EbookCatalog([
      new NlpiEbookSource(nlpiEbook),
      ...EBOOKSERVICE_SITES.map(
        (site) => new EbookserviceSource(site, { search: (url, pageUrl) => ebookservice.json(url, pageUrl) }),
      ),
      new TaiwanEbookSource(taiwanEbook),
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
  const discovery = new Discovery(backends);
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
        "問熱門書、最多人借或最多人排隊的書時用 get_hot_books：國資圖紙本有借閱、預約、點閱、評論四種排行，國資圖電子書和台灣雲端書庫也有借閱排行；新北市立圖書館沒有公開排行。score 的意思看各來源的 note，不要說成確定的借閱次數。",
        "問新書、最近進了什麼書時用 get_new_books；問某本書在講什麼、作者是誰、有多少人在排隊時，紙本用 get_book_details，電子書用 get_ebook_details。",
        "讀者沒有明確書名、想找推薦或逛逛時，可以用 get_book_exhibitions（主題書展、好書書單）、browse_ebook_categories（電子書分類，也能看雜誌最新幾期）和 get_hot_keywords（大家最近在搜尋什麼）。",
        "問分館有沒有開、最近的活動或規則異動時用 get_library_news；分館名稱用 list_branches。館方系統沒有開放時間，問開放時間時請讀者看圖書館官網。",
        "電子書用 search_ebooks，一次查國資圖電子書服務平台、台灣雲端書庫（新北市、教育雲）和國家圖書館的臺灣華文電子書庫。search_type fulltext 會比對電子書的內文，適合找書裡提到某個概念的書。臺灣華文電子書庫是免費線上閱讀，不用借。各平台的冊數規則不同：國資圖有授權冊數和預約人數，縣市授權只給該縣市讀者；台灣雲端書庫是計次借閱，不用排隊，所以沒有冊數。",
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
      title: "熱門排行",
      description:
        "列出熱門書排行。source 預設 nlpi（國資圖紙本），ranking 可選 borrowed 熱門借閱（預設）、reserved 熱門預約（大家正在排隊的書）、viewed 熱門點閱（書目頁瀏覽次數）、reviewed 熱門評論，館方最多給前 100 名。source=nlpi_ebook 是國資圖電子書的熱門借閱（前 48 名）；ebookservice_ntpc、ebookservice_oidc 是台灣雲端書庫的借閱排行，可選 period（daily、weekly、monthly，預設 monthly）和 kind（book 電子書、magazine 雜誌）。source=ntpc 會回覆新北市立圖書館沒有公開排行。每筆有名次、書目編號、書名、score 和網址；score 的意思看各來源的 note，回答時照 note 說明，不要說成確定的借閱次數。紙本要看在架狀況，用 id 當 bib_id 呼叫 get_book_holdings。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        source: z
          .enum(["nlpi", "nlpi_ebook", "ebookservice_ntpc", "ebookservice_oidc", "ntpc"])
          .optional()
          .describe("nlpi 國資圖紙本（預設）、nlpi_ebook 國資圖電子書、ebookservice_ntpc 台灣雲端書庫@新北市、ebookservice_oidc 台灣雲端書庫@教育雲、ntpc 新北市立圖書館（沒有排行）"),
        ranking: z
          .enum(["borrowed", "reserved", "viewed", "reviewed"])
          .optional()
          .describe("只用於 source=nlpi：borrowed 熱門借閱（預設）、reserved 熱門預約、viewed 熱門點閱、reviewed 熱門評論"),
        period: z
          .enum(["daily", "weekly", "monthly"])
          .optional()
          .describe("只用於台灣雲端書庫：daily、weekly、monthly（預設）"),
        kind: z.enum(["book", "magazine"]).optional().describe("只用於台灣雲端書庫：book 電子書（預設）、magazine 雜誌"),
        limit: z.number().int().min(1).max(50).optional().describe("回傳幾筆，1 到 50，預設 10"),
        offset: z.number().int().min(0).max(99).optional().describe("略過前面幾名。預設 0"),
      },
    },
    async (input) => {
      try {
        return jsonResult(await discovery.hotBooks(input));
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
          .enum(["all", "title", "author", "isbn", "publisher", "fulltext"])
          .optional()
          .describe(
            "檢索類型：all 全欄位、title 書名、author 作者、isbn、publisher 出版者、fulltext 書內全文（比對電子書內文，國資圖電子書會附上對上的段落；臺灣華文電子書庫不支援）。預設 all",
          ),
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

  const listLimit = z.number().int().min(1).max(50).optional().describe("回傳幾筆，1 到 50，預設 10");
  const listOffset = z.number().int().min(0).max(150).optional().describe("略過前面幾筆。預設 0");

  server.registerTool(
    "get_new_books",
    {
      title: "新書清單",
      description:
        "列出新到館的書。source 預設 ntpc（新北市立圖書館新書通報），可用 month（YYYY-MM）指定月份、branch 指定分館；nlpi 是國資圖紙本新書，也可指定 month。兩館沒給 month 時查本月，本月還沒有資料就改查上個月。nlpi_ebook 是國資圖電子書新書；ebookservice_ntpc、ebookservice_oidc 是台灣雲端書庫新書，kind=magazine 會列出各雜誌最新一期。每筆有書目編號、書名和網址；紙本另有作者、出版者、出版年和 ISBN。紙本要看在架狀況用 get_book_holdings；電子書要看簡介或可借冊數用 get_ebook_details。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        source: z
          .enum(["ntpc", "nlpi", "nlpi_ebook", "ebookservice_ntpc", "ebookservice_oidc"])
          .optional()
          .describe("ntpc 新北市立圖書館（預設）、nlpi 國資圖紙本、nlpi_ebook 國資圖電子書、ebookservice_ntpc、ebookservice_oidc 台灣雲端書庫"),
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional()
          .describe("只用於 ntpc、nlpi：YYYY-MM，例如 2026-12。不填就查本月"),
        branch: z.string().trim().min(1).optional().describe("只用於 ntpc：分館名稱關鍵字，例如「總館」「三重」"),
        kind: z.enum(["book", "magazine"]).optional().describe("只用於台灣雲端書庫：book 電子書（預設）、magazine 雜誌"),
        limit: listLimit,
        offset: listOffset,
      },
    },
    async (input) => {
      try {
        return jsonResult(await discovery.newBooks(input));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "get_book_details",
    {
      title: "紙本書目詳情",
      description:
        "用 bib_id 查一本紙本書的詳細書目：作者、版本、出版者、出版年、頁數、叢書、ISBN、主題詞、附註，以及館方有提供時的內容簡介、作者介紹和目次。另附總冊數、在架冊數和預約人數（新北市圖另有借出中的冊數）。國資圖另附書架上相鄰的書（related_books）。library 要和 search_books 時相同。讀者問「這本書在講什麼」「值不值得借」「有多少人在排」時用。各分館的複本明細請用 get_book_holdings。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        bib_id: textArgument.pipe(z.string().trim().regex(/^\d+$/)).describe("search_books、get_new_books 或 get_hot_books 回傳的書目編號"),
        library: libraryArgument,
      },
    },
    async ({ bib_id, library }) => {
      try {
        return jsonResult(await discovery.bookDetails(library ?? "ntpc", bib_id));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "get_ebook_details",
    {
      title: "電子書詳情",
      description:
        "用平台代號和書目編號查一本電子書的詳細資料：作者、譯者、出版者、ISBN、主題、格式，以及平台有提供時的內容簡介、作者介紹和目次。國資圖電子書另附各館授權冊數、可借冊數、預約人數、累計借閱次數和相關推薦；台灣雲端書庫會說明這個館有沒有這本書；臺灣華文電子書庫另附頁數、典藏機構和推薦書。id 用 search_ebooks、get_new_books、get_hot_books 或 browse_ebook_categories 回傳的值，platform 要對上。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        platform: z.enum(ebookPlatforms).describe("平台代號：nlpi_ebook、ebookservice_ntpc、ebookservice_oidc、taiwanebook"),
        id: textArgument.pipe(z.string().trim().min(1).max(80)).describe("平台的書目編號"),
      },
    },
    async ({ platform, id }) => {
      try {
        return jsonResult(await discovery.ebookDetails(platform as never, id));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "get_hot_keywords",
    {
      title: "熱門搜尋詞",
      description:
        "列出讀者最常搜尋的關鍵字。sources 可選 ntpc（新北市立圖書館，附搜尋次數，最多 10 個）、nlpi（國資圖，附搜尋次數）、nlpi_ebook（國資圖電子書，沒有次數），不填就三個都查。讀者想找書但沒有方向、或問大家最近在找什麼時用。某個來源出錯時只帶 error，其他照常回傳。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        sources: z.array(z.enum(["ntpc", "nlpi", "nlpi_ebook"])).optional().describe("要查的來源。不填就全部查"),
        limit: z.number().int().min(1).max(30).optional().describe("每個來源回傳幾個，預設 10"),
      },
    },
    async ({ sources, limit }) => {
      const chosen = sources && sources.length > 0 ? [...new Set(sources)] : (["ntpc", "nlpi", "nlpi_ebook"] as const);
      return jsonResult({ results: await discovery.hotKeywords([...chosen], limit ?? 10) });
    },
  );

  server.registerTool(
    "get_library_news",
    {
      title: "圖書館公告",
      description:
        "列出圖書館和電子書平台的最新公告，包括分館臨時閉館、施工、系統維護、活動和規則異動。sources 可選 ntpc（新北市立圖書館，分館閉館和施工公告都在這裡）、nlpi（國資圖）、nlpi_ebook、ebookservice_ntpc、ebookservice_oidc，不填就全部查。每則有標題、日期、摘要和網址。讀者問某分館有沒有開、最近有什麼活動時用；館方系統沒有提供開放時間。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        sources: z
          .array(z.enum(["ntpc", "nlpi", "nlpi_ebook", "ebookservice_ntpc", "ebookservice_oidc"]))
          .optional()
          .describe("要查的來源。不填就全部查"),
        limit: z.number().int().min(1).max(10).optional().describe("每個來源回傳幾則，預設 5"),
      },
    },
    async ({ sources, limit }) => {
      const chosen =
        sources && sources.length > 0
          ? [...new Set(sources)]
          : (["ntpc", "nlpi", "nlpi_ebook", "ebookservice_ntpc", "ebookservice_oidc"] as const);
      return jsonResult({ results: await discovery.news([...chosen], limit ?? 5) });
    },
  );

  server.registerTool(
    "get_book_exhibitions",
    {
      title: "主題書展",
      description:
        "列出主題書展，或查某個書展裡的書。source：nlpi 國資圖館內的實體書展、nlpi_ebook 國資圖電子書書展、ebookservice_ntpc 台灣雲端書庫的主題書單（好書獎、閱讀節等，各館共用）。不帶 exhibition_id 時列出書展（名稱、期間、書的數量、簡介）；帶 exhibition_id 時列出書展裡的書。國資圖電子書有些書展底下還有子書展，這種要改用子書展的 id，回傳的 message 會列出來。讀者想找主題書單、推薦書或不知道看什麼時用。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        source: z.enum(["nlpi", "nlpi_ebook", "ebookservice_ntpc"]).describe("nlpi 國資圖實體書展、nlpi_ebook 國資圖電子書書展、ebookservice_ntpc 台灣雲端書庫主題書單"),
        exhibition_id: textArgument.pipe(z.string().trim().min(1).max(20)).optional().describe("書展編號。不填就列出書展"),
        limit: listLimit,
        offset: listOffset,
      },
    },
    async ({ source, exhibition_id, limit, offset }) => {
      try {
        if (exhibition_id) {
          return jsonResult(await discovery.exhibitionBooks(source, exhibition_id, limit ?? 10, offset ?? 0));
        }
        return jsonResult(await discovery.exhibitions(source));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "browse_ebook_categories",
    {
      title: "電子書分類瀏覽",
      description:
        "照分類瀏覽電子書。platform：nlpi_ebook（國資圖電子書主題分類）、ebookservice_ntpc、ebookservice_oidc（台灣雲端書庫，雜誌的小類就是單一雜誌，查它會列出各期，最新的在前）、taiwanebook（臺灣華文電子書庫的分類、專集和出版年代）。不帶 category_id 時回傳分類樹；帶 category_id 時列出這個分類的書。讀者想逛某一類書，或想看某本雜誌最新幾期時用。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        platform: z.enum(["nlpi_ebook", "ebookservice_ntpc", "ebookservice_oidc", "taiwanebook"]).describe("平台代號"),
        category_id: textArgument.pipe(z.string().trim().min(1).max(60)).optional().describe("分類代號，從分類樹取得。不填就回傳分類樹"),
        limit: listLimit,
        offset: listOffset,
      },
    },
    async ({ platform, category_id, limit, offset }) => {
      try {
        if (category_id) {
          return jsonResult(await discovery.categoryBooks(platform, category_id, limit ?? 10, offset ?? 0));
        }
        return jsonResult(await discovery.categories(platform));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  server.registerTool(
    "list_branches",
    {
      title: "分館清單",
      description:
        "列出新北市立圖書館（library=ntpc，預設）或國資圖（library=nlpi）的分館名稱、代號，新北市圖另附郵遞區號。名稱標示閉館的館舍暫停服務（closed=true）。查 get_book_holdings 的 branch_filter、get_new_books 的 branch，或讀者問附近有哪些分館時用。館方系統沒有開放時間；臨時閉館請看 get_library_news。",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: { library: libraryArgument },
    },
    async ({ library }) => {
      try {
        return jsonResult(await discovery.branches(library ?? "ntpc"));
      } catch (error) {
        return jsonResult(toErrorBody(error), true);
      }
    },
  );

  return server;
}
