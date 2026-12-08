import { CatalogError } from "../errors.js";
import { RateLimiter, REQUEST_TIMEOUT_MS, TtlCache, USER_AGENT, isTimeout } from "../http.js";
import { cleanText, pickYear } from "../format.js";
import type {
  EbookItem,
  EbookKind,
  EbookLicense,
  EbookSearchInput,
  EbookSearchType,
  EbookSourceResult,
} from "../types.js";
import { isIsbn, normalizeEbookKeyword, rankByTitle, type EbookSource } from "./ebook.js";

export const ORIGIN = "https://ebook.nlpi.edu.tw";
export const LABEL = "國資圖電子書服務平台";
/** 平台固定每頁 24 筆，pageSize 參數無效。 */
const PAGE_SIZE = 24;
const NATIONAL_LIBRARY_CODE = "A09110000E";

const SEARCH_FIELDS: Record<EbookSearchType, string> = {
  all: "FullText",
  title: "TI",
  author: "PN",
  isbn: "ISBN",
  publisher: "PU",
  fulltext: "EbFullText",
};

const SEARCH_QUERY = `query search($form: SearchForm!) { result: search(form: $form) {
  data { id title author publisher isbn pubyear doFileTypes ebFullText
    status { canBorrow canReserve }
    authorization { reservations libraryLicenses { libraryCode libraryName formats licensedCopies availableCopies voiceEnabled } } }
  info { total pageNo isNotFound } } }`;

export interface RawNlpiLicense {
  libraryCode?: string | null;
  libraryName?: string | null;
  formats?: string[] | null;
  licensedCopies?: number | null;
  availableCopies?: number | null;
  voiceEnabled?: boolean | null;
}

export interface RawNlpiBook {
  id?: string | number | null;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  isbn?: string | null;
  pubyear?: string | null;
  doFileTypes?: string | null;
  /** 書內全文檢索時對上的片段，含 HTML 標記。 */
  ebFullText?: string | null;
  status?: { canBorrow?: boolean | null; canReserve?: boolean | null } | null;
  authorization?: {
    reservations?: number | null;
    libraryLicenses?: RawNlpiLicense[] | null;
  } | null;
}

export interface RawNlpiSearchResponse {
  data?: {
    result?: {
      data?: RawNlpiBook[] | null;
      info?: { total?: number | null; pageNo?: number | null; isNotFound?: boolean | null } | null;
    } | null;
    [field: string]: unknown;
  } | null;
  errors?: Array<{ message?: string }> | null;
}

export interface NlpiEbookTransport {
  graphql(query: string, variables: unknown, pageUrl: string): Promise<RawNlpiSearchResponse>;
}

function searchPageUrl(field: string, keyword: string, onlyAvailable: boolean): string {
  const params = new URLSearchParams({ searchField: field, searchInput: keyword });
  if (onlyAvailable) {
    params.set("lendableOnly", "true");
  }
  return `${ORIGIN}/search?${params.toString()}`;
}

export function bookUrl(id: string): string {
  return `${ORIGIN}/book/${encodeURIComponent(id)}`;
}

export function cleanTitle(value: string | null | undefined): string {
  return cleanText(value).replace(/\s+:\s+/g, " : ").replace(/\s{2,}/g, " ");
}

export function firstIsbn(value: string | null | undefined): string {
  for (const part of cleanText(value).split(/\s*;\s*/)) {
    const compact = part.replace(/[\s-]/g, "");
    if (/^(?:97[89]\d{10}|\d{9}[\dXx])$/.test(compact)) {
      return compact.toUpperCase();
    }
  }
  return "";
}

function kindOf(book: RawNlpiBook): EbookKind {
  const title = cleanText(book.title);
  if (/有聲書/.test(title)) {
    return "audiobook";
  }
  if (/雜誌|期刊|第\s*\d+\s*期/.test(title)) {
    return "magazine";
  }
  return "ebook";
}

function sumKnown(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => typeof value === "number");
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 全文檢索的片段：拿掉標記，壓成一行，最多 160 字。 */
function snippet(html: string): string {
  const text = cleanText(html.replace(/<[^>]+>/g, "").replace(/\s+/g, " "));
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export function mapNlpiBook(book: RawNlpiBook): EbookItem | undefined {
  const id = book.id == null ? "" : String(book.id);
  const title = cleanTitle(book.title);
  if (!id || !title) {
    return undefined;
  }
  const rawLicenses = book.authorization?.libraryLicenses ?? [];
  // 國資圖的全國授權排第一：一般讀者只借得到這一份，縣市授權只給該縣市的讀者。
  const sorted = [...rawLicenses].sort((left, right) => {
    const leftNational = left.libraryCode === NATIONAL_LIBRARY_CODE ? 0 : 1;
    const rightNational = right.libraryCode === NATIONAL_LIBRARY_CODE ? 0 : 1;
    return leftNational - rightNational;
  });
  const licenses: EbookLicense[] = sorted.map((license) => ({
    library: cleanText(license.libraryName) || cleanText(license.libraryCode) || "未標示",
    total: count(license.licensedCopies),
    available: count(license.availableCopies),
  }));
  const formats = cleanText(book.doFileTypes)
    .split(/[、,，/]/)
    .map((format) => format.trim().toUpperCase())
    .filter(Boolean);

  return {
    platform: "nlpi_ebook",
    id,
    title,
    author: cleanText(book.author),
    publisher: cleanText(book.publisher),
    pub_year: pickYear(book.pubyear),
    isbn: firstIsbn(book.isbn),
    kind: kindOf(book),
    formats,
    url: bookUrl(id),
    total_copies: sumKnown(licenses.map((license) => license.total)),
    available_copies: sumKnown(licenses.map((license) => license.available)),
    reservation_count: count(book.authorization?.reservations),
    can_borrow_now: typeof book.status?.canBorrow === "boolean" ? book.status.canBorrow : null,
    licenses,
    ...(book.ebFullText ? { matched_text: snippet(book.ebFullText) } : {}),
  };
}

interface Session {
  cookie: string;
}

function cookieValue(setCookies: string[], name: string): string | undefined {
  let value: string | undefined;
  for (const header of setCookies) {
    const match = header.match(new RegExp(`^\\s*${name}=([^;]*)`));
    if (match && match[1]) {
      value = match[1];
    }
  }
  return value;
}

/** 平台要先到 /api/csid 拿 ecid、esid 兩個 cookie，GraphQL 才會回資料。 */
export class NlpiEbookHttp implements NlpiEbookTransport {
  private readonly limiter = new RateLimiter(400);
  private readonly cache = new TtlCache(8 * 60_000);
  private session: Session | null = null;

  graphql(query: string, variables: unknown, pageUrl: string): Promise<RawNlpiSearchResponse> {
    const body = JSON.stringify({ query, variables });
    return this.cache.getOrLoad(body, async () => {
      const first = await this.post(body, pageUrl, false);
      if (!isSessionError(first)) {
        return first;
      }
      this.session = null;
      return this.post(body, pageUrl, true);
    });
  }

  private async post(
    body: string,
    pageUrl: string,
    isRetry: boolean,
  ): Promise<RawNlpiSearchResponse> {
    const session = await this.ensureSession(pageUrl);
    const text = await this.send(
      `${ORIGIN}/api/graphql`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: session.cookie },
        body,
      },
      pageUrl,
    );
    let parsed: RawNlpiSearchResponse;
    try {
      parsed = JSON.parse(text) as RawNlpiSearchResponse;
    } catch {
      throw parseError(pageUrl);
    }
    if (isRetry && isSessionError(parsed)) {
      throw new CatalogError("HTTP_ERROR", `${LABEL}拒絕了這次查詢，請稍後再試。`, pageUrl);
    }
    return parsed;
  }

  private async ensureSession(pageUrl: string): Promise<Session> {
    if (this.session) {
      return this.session;
    }
    const response = await this.limiter.schedule(() =>
      this.fetchWithErrors(`${ORIGIN}/api/csid`, { method: "GET" }, pageUrl),
    );
    const setCookies = response.headers.getSetCookie();
    const ecid = cookieValue(setCookies, "ecid");
    const esid = cookieValue(setCookies, "esid");
    if (!ecid || !esid) {
      throw parseError(pageUrl);
    }
    this.session = { cookie: `ecid=${ecid}; esid=${esid}` };
    return this.session;
  }

  private send(url: string, init: RequestInit, pageUrl: string): Promise<string> {
    return this.limiter.schedule(async () => {
      const response = await this.fetchWithErrors(url, init, pageUrl);
      return response.text();
    });
  }

  private async fetchWithErrors(url: string, init: RequestInit, pageUrl: string): Promise<Response> {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status >= 400) {
        throw new CatalogError(
          "HTTP_ERROR",
          `${LABEL}回傳 HTTP ${response.status}，服務暫時無法使用。`,
          pageUrl,
        );
      }
      return response;
    } catch (error) {
      if (error instanceof CatalogError) {
        throw error;
      }
      if (isTimeout(error)) {
        throw new CatalogError(
          "NETWORK_TIMEOUT",
          `向${LABEL}查詢超過 10 秒沒有回應，請稍後再試。`,
          pageUrl,
        );
      }
      throw new CatalogError("HTTP_ERROR", `目前無法連線到${LABEL}。`, pageUrl);
    }
  }
}

function isSessionError(response: RawNlpiSearchResponse): boolean {
  return (response.errors ?? []).some((error) => /ecid|esid|session/i.test(error.message ?? ""));
}

export function parseError(pageUrl: string): CatalogError {
  return new CatalogError(
    "PARSE_ERROR",
    `${LABEL}的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。`,
    pageUrl,
  );
}

export class NlpiEbookSource implements EbookSource {
  readonly platform = "nlpi_ebook" as const;
  readonly name = "國資圖電子書服務平台";
  private readonly transport: NlpiEbookTransport;

  constructor(transport?: NlpiEbookTransport) {
    this.transport = transport ?? new NlpiEbookHttp();
  }

  async search(input: EbookSearchInput): Promise<EbookSourceResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeEbookKeyword(input.keyword, searchType);
    // 全文檢索查不到 ISBN，看起來像 ISBN 就改查 ISBN 欄位。
    const field =
      searchType === "all" && isIsbn(keyword) ? SEARCH_FIELDS.isbn : SEARCH_FIELDS[searchType];
    const onlyAvailable = input.only_available ?? false;
    const limit = input.limit ?? 5;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = searchPageUrl(field, keyword, onlyAvailable);
    const base = {
      platform: this.platform,
      platform_name: this.name,
      search_url: pageUrl,
      note:
        "國資圖會員都能借「全國公共圖書館(國資圖)」那一份授權；縣市授權只給該縣市的讀者。can_borrow_now 是一般會員現在能不能直接借。借期 14 天，一次最多 18 本、預約 4 本。",
    };

    const firstPage = Math.floor(offset / PAGE_SIZE) + 1;
    const lastPage = Math.floor((offset + limit - 1) / PAGE_SIZE) + 1;
    const books: RawNlpiBook[] = [];
    let total = 0;
    for (let page = firstPage; page <= lastPage; page += 1) {
      const response = await this.transport.graphql(
        SEARCH_QUERY,
        {
          form: {
            searchField: [field],
            searchInput: [keyword],
            pageNo: page,
            ...(onlyAvailable ? { lendableOnly: true } : {}),
            ...(searchType === "fulltext" ? { isEbFulltext: true } : {}),
          },
        },
        pageUrl,
      );
      if (response.errors && response.errors.length > 0 && !response.data?.result) {
        throw parseError(pageUrl);
      }
      const result = response.data?.result;
      if (!result || !result.info) {
        throw parseError(pageUrl);
      }
      // 沒有完全對上時 isNotFound 會是 true，但仍會回傳模糊比對的結果，所以只看有沒有資料。
      const data = result.data ?? [];
      total = data.length === 0 && offset === 0 ? 0 : Number(result.info.total ?? 0) || 0;
      if (data.length === 0) {
        break;
      }
      books.push(...data);
      if (data.length < PAGE_SIZE) {
        break;
      }
    }

    if (total === 0) {
      return { ...base, total_results: 0, items: [], message: `${this.name}查無符合「${keyword}」的電子書。` };
    }

    const skip = offset - (firstPage - 1) * PAGE_SIZE;
    // 只重排第一頁的 24 筆。重排範圍固定，換 offset 時才不會前後頁重複或漏掉。
    const ordered =
      firstPage === 1 && (searchType === "all" || searchType === "title")
        ? [
            ...rankByTitle(books.slice(0, PAGE_SIZE), keyword, (book) => cleanTitle(book.title)),
            ...books.slice(PAGE_SIZE),
          ]
        : books;
    const items = ordered
      .slice(skip, skip + limit)
      .map(mapNlpiBook)
      .filter((item): item is EbookItem => item !== undefined);
    return {
      ...base,
      total_results: total,
      items,
      ...(items.length === 0 ? { message: `「${keyword}」共 ${total} 筆，這個 offset 之後沒有更多結果。` } : {}),
    };
  }
}
