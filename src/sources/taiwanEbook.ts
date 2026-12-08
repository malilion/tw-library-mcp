import { cleanText, decodeEntities, pickYear } from "../format.js";
import { SourceHttp } from "../http.js";
import type { EbookItem, EbookSearchInput, EbookSearchType, EbookSourceResult } from "../types.js";
import { isIsbn, normalizeEbookKeyword, type EbookSource } from "./ebook.js";

export const ORIGIN = "https://taiwanebook.ncl.edu.tw";
export const LABEL = "臺灣華文電子書庫";
/** 網站固定每頁 10 筆。 */
export const PAGE_SIZE = 10;

/** 進階檢索的欄位。網站把它們轉成 Solr 查詢，例如 Creator_s:*馬銳籌*。 */
const FIELDS: Record<Exclude<EbookSearchType, "all" | "fulltext">, string> = {
  title: "MainTitle_s",
  author: "Creator_s",
  isbn: "ISBN_s",
  publisher: "Publisher_s",
};

export interface TaiwanEbookTransport {
  page(url: string, pageUrl: string): Promise<string>;
}

export class TaiwanEbookHttp implements TaiwanEbookTransport {
  // 網站偶爾給出不符的憑證或回 503，重試兩次；結果頁可能很大，逾時放寬到 20 秒。
  private readonly http = new SourceHttp(LABEL, { minIntervalMs: 500, retries: 2, timeoutMs: 20_000 });

  page(url: string, pageUrl: string): Promise<string> {
    return this.http.text({ url, pageUrl, headers: { Accept: "text/html" } });
  }
}

/** 拿掉會被當成查詢語法的字元。 */
function sanitize(keyword: string): string {
  return keyword
    .replace(/[\\:*"()[\]{}^~?!/+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildQuery(keyword: string, searchType: EbookSearchType): string {
  const clean = sanitize(keyword);
  if (searchType === "all" || searchType === "fulltext") {
    // 和網站的簡易檢索一樣，用引號包住整個關鍵字。
    return isIsbn(clean) ? `${FIELDS.isbn}:*${clean}*` : `"${clean}"`;
  }
  return `${FIELDS[searchType]}:*${clean}*`;
}

function searchUrl(query: string, page: number): string {
  return `${ORIGIN}/zh-tw/search/all/${encodeURIComponent(query)}/all/asc/grid/${page}`;
}

function text(value: string | undefined): string {
  return cleanText(decodeEntities((value ?? "").replace(/<[^>]+>/g, " ")));
}

export function parseTaiwanEbookPage(html: string): { total: number; items: EbookItem[] } {
  if (html.includes("查無資料") && !html.includes('class="header"')) {
    return { total: 0, items: [] };
  }
  const totalMatch = html.match(/總共\s*(?:<[^>]+>\s*)*([\d,]+)/);
  const items: EbookItem[] = [];
  for (const block of html.split('<div class="item">').slice(1)) {
    const header = block.match(/<a class="header"\s+href="[^"]*\/book\/([^"/]+)"\s*>([\s\S]*?)<\/a>/);
    if (!header) {
      continue;
    }
    const id = text(header[1]);
    const title = text(header[2]);
    if (!id || !title) {
      continue;
    }
    const spans = [...block.matchAll(/<span\s+class="(\w+)">([^<]*)<\/span>/g)].map((match) => ({
      kind: match[1],
      value: text(match[2]),
    }));
    const author = spans.find((span) => span.kind === "author")?.value ?? "";
    const date = spans.find((span) => span.kind === "date")?.value ?? "";
    // 第一個 publisher 是出版者，第二個是出版地。
    const publisher = spans.filter((span) => span.kind === "publisher")[0]?.value ?? "";
    items.push({
      platform: "taiwanebook",
      id,
      title,
      author,
      publisher: publisher === "不詳" ? "" : publisher,
      pub_year: pickYear(date),
      isbn: "",
      kind: "ebook",
      formats: ["線上閱讀"],
      url: `${ORIGIN}/zh-tw/book/${encodeURIComponent(id)}`,
      total_copies: null,
      available_copies: null,
      reservation_count: null,
      can_borrow_now: true,
    });
  }
  const total = totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : items.length;
  return { total: Number.isFinite(total) ? total : items.length, items };
}

/** 國家圖書館的臺灣華文電子書庫：公開授權的電子書，不用登入、不用借，直接線上閱讀。 */
export class TaiwanEbookSource implements EbookSource {
  readonly platform = "taiwanebook" as const;
  readonly name = LABEL;
  private readonly transport: TaiwanEbookTransport;

  constructor(transport?: TaiwanEbookTransport) {
    this.transport = transport ?? new TaiwanEbookHttp();
  }

  async search(input: EbookSearchInput): Promise<EbookSourceResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeEbookKeyword(input.keyword, searchType);
    const limit = input.limit ?? 5;
    const offset = Math.max(0, input.offset ?? 0);
    const query = buildQuery(keyword, searchType);
    const pageUrl = searchUrl(query, 1);
    const base = {
      platform: this.platform,
      platform_name: this.name,
      search_url: pageUrl,
      note: "國家圖書館的公開電子書，多為政府出版品與舊籍。不用登入、不用借，點書目頁就能線上閱讀，所以沒有冊數和預約人數。",
    };
    if (!sanitize(keyword)) {
      return { ...base, total_results: 0, items: [], message: "請輸入搜尋關鍵字。" };
    }
    if (searchType === "fulltext") {
      return { ...base, total_results: 0, items: [], message: `${this.name}不提供書內全文檢索，請改用 search_type all。` };
    }

    const firstPage = Math.floor(offset / PAGE_SIZE) + 1;
    const lastPage = Math.floor((offset + limit - 1) / PAGE_SIZE) + 1;
    const collected: EbookItem[] = [];
    let total = 0;
    for (let page = firstPage; page <= lastPage; page += 1) {
      const parsed = parseTaiwanEbookPage(await this.transport.page(searchUrl(query, page), pageUrl));
      total = Math.max(total, parsed.total);
      collected.push(...parsed.items);
      if (parsed.items.length < PAGE_SIZE) {
        break;
      }
    }
    if (total === 0) {
      return { ...base, total_results: 0, items: [], message: `${this.name}查無符合「${keyword}」的電子書。` };
    }
    const skip = offset - (firstPage - 1) * PAGE_SIZE;
    const items = collected.slice(skip, skip + limit);
    return {
      ...base,
      total_results: total,
      items,
      ...(items.length === 0 ? { message: `「${keyword}」共 ${total} 筆，這個 offset 之後沒有更多結果。` } : {}),
    };
  }
}
