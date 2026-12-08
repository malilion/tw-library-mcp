import { contentUrl, countNumber } from "../catalog.js";
import { WEB_BASE } from "../client.js";
import { CatalogError } from "../errors.js";
import { cleanText, pickYear } from "../format.js";
import type {
  BookDetailsResult,
  BookListResult,
  BranchesResult,
  HotKeywordsResult,
  ListedBook,
  NewsResult,
} from "../types.js";
import { clip, isoDate, stripHtml, yearMonth } from "./listing.js";

const NAME = "新北市立圖書館";

/** MiracleClient 裡這些功能用到的部分，測試時可以換成假的。 */
export interface NtpcApi {
  call<T>(method: "GET" | "POST", path: string, body: unknown, pageUrl: string, timeoutMs?: number): Promise<T>;
  bibliographic(bibId: string, pageUrl: string): Promise<unknown>;
  bookList(bibId: string, pageUrl: string): Promise<unknown>;
}

interface RawNewBook {
  bibId?: string | null;
  title?: string | null;
  author?: string[] | null;
  publisher?: string | null;
  publishYear?: string[] | null;
  isbn?: string[] | null;
}

interface RawLocation {
  locationId?: string | null;
  locationCode?: string | null;
  locationName?: string | null;
  postalCode?: string | null;
}

function parseError(pageUrl: string): CatalogError {
  return new CatalogError(
    "PARSE_ERROR",
    "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
    pageUrl,
  );
}

/** MARC 轉出來的欄位常帶結尾標點，例如「書名 / 」「出版者, 」。 */
function trimMarc(value: string | null | undefined): string {
  return cleanText(value).replace(/\s*[/:;,=]\s*$/, "").trim();
}

function firstIsbn(values: Array<string | null | undefined>): string {
  for (const value of values) {
    const compact = (value ?? "").replace(/[\s-]/g, "").match(/^(97[89]\d{10}|\d{9}[\dXx])/)?.[1];
    if (compact) {
      return compact.toUpperCase();
    }
  }
  return "";
}

/** 名稱裡的 [重建閉館]、[空間改造閉館] 這類標示。 */
function isClosed(name: string): boolean {
  return /\[[^\]]*閉館[^\]]*\]/.test(name);
}

/** 新北市立圖書館的新書通報、公告、熱門關鍵字、分館和書目詳情。 */
export class NtpcDiscovery {
  private readonly api: NtpcApi;
  private locations: RawLocation[] | null = null;

  constructor(api: NtpcApi) {
    this.api = api;
  }

  async branches(): Promise<BranchesResult> {
    const locations = await this.loadLocations();
    return {
      library: "ntpc",
      library_name: NAME,
      branches: locations
        .filter((location) => location.locationId && location.locationName)
        .map((location) => {
          const name = cleanText(location.locationName);
          return {
            id: String(location.locationId),
            ...(location.locationCode ? { code: location.locationCode } : {}),
            name,
            ...(location.postalCode ? { postal_code: location.postalCode } : {}),
            ...(isClosed(name) ? { closed: true } : {}),
          };
        }),
      note: "名稱標示「閉館」的館舍暫停服務。地址、電話和開放時間不在館藏系統裡，請看 https://www.library.ntpc.gov.tw/branch；臨時閉館會公告在 get_library_news。",
    };
  }

  private async loadLocations(): Promise<RawLocation[]> {
    if (this.locations) {
      return this.locations;
    }
    const pageUrl = `${WEB_BASE}/`;
    const response = await this.api.call<{ returnItems?: { items?: RawLocation[] | null } | null }>(
      "GET",
      "/findPhysicalLocationAndPostalCode",
      undefined,
      pageUrl,
    );
    const items = response.returnItems?.items;
    if (!Array.isArray(items)) {
      throw parseError(pageUrl);
    }
    this.locations = items;
    return items;
  }

  /**
   * 新書通報。month 是 YYYY-MM；沒給就查本月，本月還沒有資料時改查上個月。
   * branch 是分館名稱關鍵字，只取第一個對上的分館。
   */
  async newBooks(
    input: { month?: string; branch?: string; limit?: number; offset?: number },
    now = new Date(),
  ): Promise<BookListResult> {
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = `${WEB_BASE}/newbook`;
    let locationId = "";
    let branchName = "";
    const branch = input.branch?.trim();
    if (branch) {
      const match = (await this.loadLocations()).find((location) =>
        cleanText(location.locationName).includes(branch),
      );
      if (!match?.locationId) {
        return {
          source: "ntpc",
          source_name: NAME,
          list_name: "新書通報",
          total: 0,
          items: [],
          page_url: pageUrl,
          message: `找不到名稱含「${branch}」的分館。可以先用 list_branches 查分館名稱。`,
        };
      }
      locationId = String(match.locationId);
      branchName = cleanText(match.locationName);
    }

    const months = input.month ? [input.month] : [yearMonth(now, 0), yearMonth(now, -1)];
    let result: BookListResult | undefined;
    for (const month of months) {
      const [year, monthNumber] = month.split("-");
      const rows = Math.min(100, offset + limit);
      const response = await this.api.call<{
        newBookSearchPageRecordsWithSort?: {
          count?: string | number | null;
          listNewBook?: RawNewBook[] | null;
          statusCode?: string | number | null;
        } | null;
      }>(
        "POST",
        "/NewBookSearchPageRecordsWithSort",
        {
          year,
          month: String(Number(monthNumber)),
          language: "",
          locationId,
          materialTypeId: "",
          classificationTypeId: "",
          classificationNr: "",
          recordsPerpage: String(rows),
          page: "1",
          titleAuthorSearchWord: "",
          author: "",
          publishYear: "",
          sort: "",
          orderBy: "",
          showType: "1",
          langId: 4,
        },
        pageUrl,
        // 全市的新書通報館方要算很久，常超過 10 秒。
        25_000,
      );
      const payload = response.newBookSearchPageRecordsWithSort;
      if (!payload) {
        throw parseError(pageUrl);
      }
      const books = (payload.listNewBook ?? [])
        .map((book): ListedBook | undefined => {
          const id = cleanText(book.bibId);
          const title = trimMarc(book.title);
          if (!id || !title) {
            return undefined;
          }
          const item: ListedBook = { id, title, url: contentUrl(id) };
          const author = (book.author ?? []).map(trimMarc).filter(Boolean).join("、");
          const publisher = trimMarc((book.publisher ?? "").split(";")[0]);
          const year = pickYear((book.publishYear ?? [])[0]);
          const isbn = firstIsbn(book.isbn ?? []);
          if (author) item.author = author;
          if (publisher) item.publisher = publisher;
          if (year) item.pub_year = year;
          if (isbn) item.isbn = isbn;
          return item;
        })
        .filter((book): book is ListedBook => book !== undefined);
      const total = countNumber(payload.count ?? undefined, books.length);
      const items = books.slice(offset, offset + limit);
      result = {
        source: "ntpc",
        source_name: NAME,
        list_name: `${year} 年 ${Number(monthNumber)} 月新書通報${branchName ? `（${branchName}）` : ""}`,
        total,
        items,
        page_url: pageUrl,
        note: "新書通報依館方上架月份整理，排序是館方的預設順序，一次最多整理前 100 筆。要看在架狀況，用 id 當 bib_id 呼叫 get_book_holdings。",
        ...(items.length === 0 ? { message: total === 0 ? `新北市圖 ${month} 沒有新書通報資料。` : "沒有更多新書。" } : {}),
      };
      if (total > 0) {
        break;
      }
    }
    return result as BookListResult;
  }

  /** 館方公告，包含分館臨時閉館、施工和活動。 */
  async news(limit = 5): Promise<NewsResult> {
    const pageUrl = "https://www.library.ntpc.gov.tw/";
    const query = new URLSearchParams({
      svcId: "Info",
      currentPage: "1",
      pageSize: String(limit),
      orderType: "DESC",
      orderField: "pubDate",
      categorization: "007",
    });
    const response = await this.api.call<{
      item?: Array<{ title?: string | null; description?: string | null; link?: string | null; pubDate?: string | null }> | null;
      pageUtil?: { rowCount?: number | null } | null;
    }>("GET", `/apiGateway/jsonNtclCategorization/app?${query.toString()}`, undefined, pageUrl);
    if (!Array.isArray(response.item)) {
      throw parseError(pageUrl);
    }
    return {
      source: "ntpc",
      source_name: NAME,
      total: typeof response.pageUtil?.rowCount === "number" ? response.pageUtil.rowCount : null,
      items: response.item
        .filter((item) => item.title)
        .slice(0, limit)
        .map((item) => {
          const summary = clip(stripHtml(item.description), 200);
          const date = isoDate(item.pubDate);
          return {
            title: cleanText(item.title),
            ...(date ? { date } : {}),
            ...(summary ? { summary } : {}),
            ...(item.link ? { url: item.link.replace(/([^:])\/\//g, "$1/") } : {}),
          };
        }),
      page_url: pageUrl,
    };
  }

  async hotKeywords(limit = 10): Promise<HotKeywordsResult> {
    const pageUrl = `${WEB_BASE}/`;
    // top 超過 10 時館方主機會逾時。
    const response = await this.api.call<{
      hotKeywords?: { hotKeywords?: Array<{ keyword?: string | null; count?: number | null }> | null } | null;
    }>("GET", "/NewWebPac/getTopHotKeywords?top=10", undefined, pageUrl);
    const list = response.hotKeywords?.hotKeywords;
    if (!Array.isArray(list)) {
      throw parseError(pageUrl);
    }
    return {
      source: "ntpc",
      source_name: NAME,
      keywords: list
        .filter((item) => item.keyword)
        .slice(0, limit)
        .map((item) => ({ keyword: cleanText(item.keyword), ...(typeof item.count === "number" ? { count: item.count } : {}) })),
      note: "新北市圖館藏查詢的熱門搜尋詞，count 是搜尋次數。館方只提供前 10 名，沒有說明統計期間。",
    };
  }

  async bookDetails(bibId: string): Promise<BookDetailsResult> {
    const pageUrl = contentUrl(bibId);
    const raw = (await this.api.bibliographic(bibId, pageUrl)) as {
      bibliographic?: {
        title?: string | null;
        briefBib?: { record?: Array<{ caption?: string | null; value?: string | null }> | null } | null;
      } | null;
    };
    const record = raw.bibliographic?.briefBib?.record ?? [];
    const fields = new Map<string, string[]>();
    for (const entry of record) {
      const caption = cleanText(entry.caption);
      const value = trimMarc(entry.value);
      if (caption && value) {
        fields.set(caption, [...(fields.get(caption) ?? []), value]);
      }
    }
    const first = (caption: string): string => fields.get(caption)?.[0] ?? "";
    const all = (caption: string): string[] => [...new Set(fields.get(caption) ?? [])];
    const title = first("書名") || trimMarc(raw.bibliographic?.title);
    if (!title) {
      return {
        library: "ntpc",
        bib_id: bibId,
        title: "",
        author: "",
        publisher: "",
        pub_year: "",
        isbn: "",
        subjects: [],
        notes: [],
        total_copies: null,
        available_copies: null,
        reservation_count: null,
        url: pageUrl,
        message: `新北市圖查無書目編號 ${bibId}。`,
      };
    }

    const counts = await this.counts(bibId, pageUrl);
    const result: BookDetailsResult = {
      library: "ntpc",
      bib_id: bibId,
      title,
      author: first("作者"),
      publisher: all("出版者").join("；"),
      pub_year: pickYear(first("出版年")),
      isbn: firstIsbn(all("ISBN")),
      subjects: all("標題"),
      notes: all("附註"),
      total_copies: counts?.itemAmount ?? null,
      available_copies: counts?.shelfAmount ?? null,
      on_loan_copies: counts?.borrowAmount ?? null,
      reservation_count: counts?.rankAmount ?? null,
      url: pageUrl,
    };
    const optional: Array<[keyof BookDetailsResult, string]> = [
      ["other_authors", all("其他作者").join("；")],
      ["edition", first("版本")],
      ["physical_description", first("面頁冊數")],
      ["series", all("叢書").join("；")],
      ["summary", clip(all("提要註").join(" "), 1500)],
      ["contents", clip(all("內容註").join(" "), 1500)],
    ];
    for (const [key, value] of optional) {
      if (value) {
        (result as unknown as Record<string, unknown>)[key] = value;
      }
    }
    return result;
  }

  private async counts(
    bibId: string,
    pageUrl: string,
  ): Promise<{ itemAmount: number; shelfAmount: number; borrowAmount: number; rankAmount: number } | undefined> {
    try {
      const raw = (await this.api.bookList(bibId, pageUrl)) as {
        bookList?: { resultList?: Array<Record<string, number | string | undefined>> | null } | null;
      };
      const row = raw.bookList?.resultList?.[0];
      if (!row) {
        return undefined;
      }
      return {
        itemAmount: countNumber(row.itemAmount, 0),
        shelfAmount: countNumber(row.shelfAmount, 0),
        borrowAmount: countNumber(row.borrowAmount, 0),
        // 館方網頁把 rankAmount 標成「預約人數」，是排隊預約的人數。
        rankAmount: countNumber(row.rankAmount, 0),
      };
    } catch {
      return undefined;
    }
  }
}
