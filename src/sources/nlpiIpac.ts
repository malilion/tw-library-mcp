import {
  checkReadingList,
  countNumber,
  emptyHoldingsMessage,
  filterHoldings,
  normalizeSearchKeyword,
  sortHoldings,
  summarizeHoldings,
  type BookCatalog,
} from "../catalog.js";
import { CatalogError } from "../errors.js";
import { cleanText, decodeEntities, isOnShelf, normalizeStatus, parseDueDate, pickYear } from "../format.js";
import { RateLimiter, REQUEST_TIMEOUT_MS, TtlCache, USER_AGENT, isTimeout } from "../http.js";
import type {
  BookHoldingsInput,
  BookHoldingsResult,
  BookItem,
  HoldingItem,
  HotBookItem,
  HotBookScope,
  HotBooksInput,
  HotBooksResult,
  ReadingListInput,
  ReadingListResult,
  SearchBooksInput,
  SearchBooksResult,
  SearchType,
} from "../types.js";

const ORIGIN = "https://ipac.nlpi.edu.tw";
const LABEL = "國立公共資訊圖書館館藏查詢";
const SEARCH_LIMIT_MAX = 100;
const SEARCH_WINDOW = 40;
const HOLDINGS_PAGE = 100;
const HOLDINGS_MAX = 500;

const SEARCH_FIELDS: Record<SearchType, string> = {
  all: "FullText",
  title: "TI",
  author: "PN",
  isbn: "ISBN",
  publisher: "PU",
  subject: "SU",
};

/** 只看紙本。電子資源請用 search_ebooks 查國資圖電子書服務平台。 */
const PAPER_FILTER = { filterField: ["ExecCode"], filterValue: ["webpac.dataType.book"] };

const SEARCH_QUERY = `query search($f: SearchForm){ search(Input:$f){
  info { total pageNo totalPage }
  list { values { ref { key value } } } } }`;

const HOLDINGS_QUERY = `query getHoldByKeepSite($h: HoldForm){ getHoldByKeepSite(Input:$h){
  info { total pageNo totalPage }
  list { values { ref { key value } } } } }`;

const HOT_QUERY = `query hotbooks($f: HotBookForm){ hotbooks(Input:$f){
  info { total }
  list { values { ref { key value } } } } }`;

/** 館方 hotbooks 的 hotType：1 含漫畫套書與雜誌，2 一般圖書，3 歷年累計。 */
const HOT_TYPES: Record<HotBookScope, number> = {
  all: 1,
  books: 2,
  cumulative: 3,
};

/** 館方熱門排行最多給前 100 名。 */
const HOT_MAX = 100;

const DETAIL_QUERY = `query bookdetail($id: Int){ getBookDetail(id:$id){
  view { list { values { ref { key value } } } } values { key value } } }`;

type KeyValues = Array<{ key?: string | null; value?: string | null }>;

interface RawList {
  info?: { total?: number | string | null; pageNo?: number | null; totalPage?: number | null } | null;
  list?: { values?: Array<{ ref?: KeyValues | null }> | null } | null;
}

export interface RawIpacResponse {
  data?: {
    search?: RawList | null;
    getHoldByKeepSite?: RawList | null;
    hotbooks?: RawList | null;
    getBookDetail?: {
      view?: { list?: { values?: Array<{ ref?: KeyValues | null }> | null } | null } | null;
      values?: KeyValues | null;
    } | null;
  } | null;
  error?: Array<{ message?: string }> | null;
  errors?: Array<{ message?: string }> | null;
}

export interface IpacTransport {
  graphql(query: string, variables: unknown, pageUrl: string): Promise<RawIpacResponse>;
}

export function toRecord(pairs: KeyValues | null | undefined): Record<string, string> {
  const record: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    if (pair.key) {
      record[pair.key] = pair.value ?? "";
    }
  }
  return record;
}

function bookUrl(id: string): string {
  return `${ORIGIN}/bookDetail/${encodeURIComponent(id)}`;
}

function searchPageUrl(field: string, keyword: string): string {
  const params = new URLSearchParams({ searchField: field, searchInput: keyword });
  return `${ORIGIN}/search?${params.toString()}`;
}

function text(value: string | undefined): string {
  return cleanText(decodeEntities(value ?? ""));
}

function firstIsbn(value: string | undefined): string {
  for (const part of (value ?? "").split(/[;；]/)) {
    const compact = part.replace(/[\s-]/g, "").match(/^(97[89]\d{10}|\d{9}[\dXx])/)?.[1];
    if (compact) {
      return compact.toUpperCase();
    }
  }
  return "";
}

/** 國資圖的狀態用語，對到和新北市圖相同的說法。 */
const IPAC_STATUS: Record<string, string> = {
  在架: "在架上",
  已被外借: "已借出",
  外借中: "已借出",
  預約待取: "預約中",
};

export function mapIpacHolding(copy: Record<string, string>): HoldingItem {
  const raw = text(copy.bookStatusLabelName);
  const status = IPAC_STATUS[raw] ?? normalizeStatus(raw);
  const branch = text(copy.keepSiteLabelName);
  const location = text(copy.keepRoomLabelName);
  return {
    branch: branch || location,
    location,
    call_number: (copy.callNumber ?? "").trim().replace(/\s{2,}/g, " "),
    status,
    due_date: isOnShelf(status) ? null : parseDueDate(copy.statusExpire),
    reservable: !isOnShelf(status),
  };
}

function mapIpacBook(record: Record<string, string>): BookItem | undefined {
  const id = text(record.sid);
  const title = text(record.title);
  if (!id || !title) {
    return undefined;
  }
  return {
    bib_id: id,
    title,
    author: text(record.author),
    publisher: text(record.publisher),
    pub_year: pickYear(record.pubyear),
    isbn: firstIsbn(record.isbn ?? record.a_isbn),
    url: bookUrl(id),
    total_copies: 0,
    available_copies: 0,
    reservation_count: 0,
  };
}

interface Session {
  cookie: string;
  csrf: string;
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

function parseError(pageUrl: string): CatalogError {
  return new CatalogError(
    "PARSE_ERROR",
    `${LABEL}的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。`,
    pageUrl,
  );
}

/**
 * 國資圖 WebPAC 要先開一次首頁，拿 HYSESSION cookie 和頁面裡的 csrfToken，
 * GraphQL 才會回資料。cookie 或 token 失效時回 403，重拿一次再試。
 */
export class IpacHttp implements IpacTransport {
  private readonly limiter = new RateLimiter(300);
  private readonly cache = new TtlCache(8 * 60_000);
  private session: Session | null = null;

  graphql(query: string, variables: unknown, pageUrl: string): Promise<RawIpacResponse> {
    const body = JSON.stringify({ query, variables });
    return this.cache.getOrLoad(body, async () => {
      try {
        return await this.post(body, pageUrl);
      } catch (error) {
        if (error instanceof CatalogError && error.message.includes("HTTP 403")) {
          this.session = null;
          return this.post(body, pageUrl);
        }
        throw error;
      }
    });
  }

  private async post(body: string, pageUrl: string): Promise<RawIpacResponse> {
    const session = await this.ensureSession(pageUrl);
    const response = await this.fetch(
      `${ORIGIN}/api/HyLibWS/graphql`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: session.cookie,
          "X-CSRF-Token": session.csrf,
        },
        body,
      },
      pageUrl,
    );
    try {
      return JSON.parse(response.body) as RawIpacResponse;
    } catch {
      throw parseError(pageUrl);
    }
  }

  private async ensureSession(pageUrl: string): Promise<Session> {
    if (this.session) {
      return this.session;
    }
    const response = await this.fetch(`${ORIGIN}/`, { method: "GET" }, pageUrl);
    const cookie = cookieValue(response.setCookies, "HYSESSION");
    const csrf = response.body.match(/"csrfToken":"([^"]+)"/)?.[1];
    if (!cookie || !csrf) {
      throw parseError(pageUrl);
    }
    this.session = { cookie: `HYSESSION=${cookie}`, csrf };
    return this.session;
  }

  private fetch(
    url: string,
    init: RequestInit,
    pageUrl: string,
  ): Promise<{ body: string; setCookies: string[] }> {
    return this.limiter.schedule(async () => {
      try {
        const response = await fetch(url, {
          ...init,
          headers: {
            Accept: "application/json, text/html",
            "User-Agent": USER_AGENT,
            ...(init.headers as Record<string, string> | undefined),
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const body = await response.text();
        if (response.status >= 400) {
          throw new CatalogError(
            "HTTP_ERROR",
            `${LABEL}回傳 HTTP ${response.status}，服務暫時無法使用。`,
            pageUrl,
          );
        }
        return { body, setCookies: response.headers.getSetCookie() };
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
    });
  }
}

/** 國立公共資訊圖書館（台中）的紙本館藏，回傳格式和新北市圖相同。 */
export class NlpiCatalog implements BookCatalog {
  private readonly transport: IpacTransport;
  private readonly preferredBranches: string[];

  constructor(transport?: IpacTransport, preferredBranches: readonly string[] = []) {
    this.transport = transport ?? new IpacHttp();
    this.preferredBranches = preferredBranches.map((branch) => branch.trim()).filter(Boolean);
  }

  async searchBooks(input: SearchBooksInput): Promise<SearchBooksResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeSearchKeyword(input.keyword, searchType);
    const isbnLike = /^(?:97[89]\d{10}|\d{9}[\dX])$/.test(keyword);
    const field = searchType === "all" && isbnLike ? SEARCH_FIELDS.isbn : SEARCH_FIELDS[searchType];
    const limit = input.limit ?? 5;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = searchPageUrl(field, keyword);
    if (!keyword) {
      return { total_results: 0, items: [], message: "請輸入搜尋關鍵字。" };
    }

    // 平台的 limit 可以到 100。多取一窗，讓書名完全對上的書排前面，不必換頁。
    const rows = Math.min(SEARCH_LIMIT_MAX, Math.max(SEARCH_WINDOW, offset + limit));
    const response = await this.transport.graphql(
      SEARCH_QUERY,
      {
        f: {
          searchField: [field],
          searchInput: [keyword],
          pageNo: 1,
          limit: rows,
          ...PAPER_FILTER,
        },
      },
      pageUrl,
    );
    const search = response.data?.search;
    if (!search) {
      throw parseError(pageUrl);
    }
    const total = countNumber(search.info?.total ?? undefined, 0);
    const books = byTitleMatch(
      (search.list?.values ?? [])
        .map((entry) => mapIpacBook(toRecord(entry.ref)))
        .filter((book): book is BookItem => book !== undefined),
      keyword,
      searchType,
    );
    if (total === 0 || books.length === 0) {
      return { total_results: 0, items: [], message: `國資圖查無符合「${keyword}」的紙本書目。` };
    }
    const items = books.slice(offset, offset + limit);
    if (items.length === 0) {
      return { total_results: total, items: [], message: "沒有更多書目。" };
    }

    // 搜尋結果沒有冊數，逐筆從館藏清單算出總冊數、在架冊數和預約人數。
    for (const item of items) {
      const copies = await this.fetchHoldings(item.bib_id, item.url);
      item.total_copies = copies.total;
      item.available_copies = copies.items.filter((copy) => isOnShelf(mapIpacHolding(copy).status)).length;
      item.reservation_count = reservations(copies.items);
    }
    return { total_results: total, items };
  }

  async getBookHoldings(input: BookHoldingsInput): Promise<BookHoldingsResult> {
    const bibId = input.bib_id.trim();
    const branchFilter = input.branch_filter?.trim() ?? "";
    const onlyAvailable = input.only_available ?? false;
    const pageUrl = bookUrl(bibId);

    const detail = await this.transport.graphql(DETAIL_QUERY, { id: Number(bibId) }, pageUrl);
    const view = toRecord(detail.data?.getBookDetail?.view?.list?.values?.[0]?.ref);
    const title = text(view.title).replace(/\s*\/\s*$/, "");
    const copies = await this.fetchHoldings(bibId, pageUrl);
    if (!title && copies.items.length === 0) {
      return {
        bib_id: bibId,
        title: "",
        total_copies: 0,
        available_copies: 0,
        reservation_count: 0,
        holdings: [],
        status_counts: [],
        branch_summary: [],
        earliest_due_date: null,
        message: `國資圖查無書目編號 ${bibId}。`,
      };
    }

    const holdings = sortHoldings(copies.items.map(mapIpacHolding), this.preferredBranches);
    const filtered = filterHoldings(holdings, branchFilter, onlyAvailable);
    const overview = summarizeHoldings(filtered);
    const holdingsLimit = input.holdings_limit;
    const visible = holdingsLimit == null ? filtered : filtered.slice(0, holdingsLimit);
    const omitted = filtered.length - visible.length;
    const result: BookHoldingsResult = {
      bib_id: bibId,
      title,
      total_copies: copies.total,
      available_copies: holdings.filter((holding) => isOnShelf(holding.status)).length,
      reservation_count: reservations(copies.items),
      holdings: visible,
      ...(omitted > 0 ? { holdings_omitted: omitted } : {}),
      status_counts: overview.status_counts,
      branch_summary: overview.branch_summary,
      earliest_due_date: overview.earliest_due_date,
    };
    if (this.preferredBranches.length > 0) {
      result.preferred_branches = this.preferredBranches;
    }
    if (copies.total > copies.items.length) {
      result.message = `複本太多，只整理前 ${copies.items.length} 本。`;
    } else if (filtered.length === 0) {
      result.message = emptyHoldingsMessage(branchFilter, onlyAvailable);
    }
    return result;
  }

  checkReadingList(input: ReadingListInput): Promise<ReadingListResult> {
    return checkReadingList(this, this.preferredBranches, input);
  }

  /** 國資圖的熱門借閱排行。館方沒有說明熱門度怎麼算、統計多久，只能比較同一份排行的先後。 */
  async getHotBooks(input: HotBooksInput = {}): Promise<HotBooksResult> {
    const scope = input.scope ?? "books";
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = `${ORIGIN}/`;
    const base = {
      library: "nlpi" as const,
      library_name: "國立公共資訊圖書館",
      scope,
      note:
        scope === "books"
          ? "國資圖熱門借閱，一般圖書，不含漫畫套書和雜誌。hot_score 是館方系統給的熱門度，館方沒有說明是借閱次數還是自訂分數，也沒有說明統計期間，只適合比較這份排行的先後。"
          : scope === "all"
            ? "國資圖熱門借閱，含漫畫套書和雜誌。整套漫畫或整份雜誌只算一筆書目，次數加總，所以常排在前面。hot_score 的算法和統計期間館方沒有說明。"
            : "國資圖熱門借閱的累計排行，數字遠大於近期排行，看起來是歷年累計。含漫畫套書和雜誌。館方沒有說明算法。",
    };
    if (offset >= HOT_MAX) {
      return { ...base, total: HOT_MAX, items: [], message: `館方只提供前 ${HOT_MAX} 名。` };
    }

    const rows = Math.min(HOT_MAX, offset + limit);
    const response = await this.transport.graphql(
      HOT_QUERY,
      { f: { pageNo: 1, limit: rows, hotType: HOT_TYPES[scope] } },
      pageUrl,
    );
    const list = response.data?.hotbooks;
    if (!list) {
      throw parseError(pageUrl);
    }
    const all: HotBookItem[] = [];
    for (const entry of list.list?.values ?? []) {
      const record = toRecord(entry.ref);
      const id = text(record.sid);
      const title = text(record.title);
      if (!id || !title) {
        continue;
      }
      all.push({
        rank: all.length + 1,
        bib_id: id,
        title,
        hot_score: countNumber(record.hotNum, 0),
        url: bookUrl(id),
      });
    }
    const total = countNumber(list.info?.total ?? undefined, all.length);
    const items = all.slice(offset, offset + limit);
    return {
      ...base,
      total,
      items,
      ...(items.length === 0 ? { message: total === 0 ? "館方目前沒有提供這份排行。" : "沒有更多排行。" } : {}),
    };
  }

  private async fetchHoldings(
    bibId: string,
    pageUrl: string,
  ): Promise<{ total: number; items: Array<Record<string, string>> }> {
    const marcId = Number(bibId);
    if (!Number.isSafeInteger(marcId)) {
      return { total: 0, items: [] };
    }
    const items: Array<Record<string, string>> = [];
    let total = 0;
    for (let page = 1; items.length < HOLDINGS_MAX; page += 1) {
      const response = await this.transport.graphql(
        HOLDINGS_QUERY,
        {
          h: {
            marcId,
            pageNo: page,
            limit: HOLDINGS_PAGE,
            sort: "",
            order: "",
            keepSiteId: 0,
            keepSiteIdList: "",
          },
        },
        pageUrl,
      );
      const list = response.data?.getHoldByKeepSite;
      if (!list) {
        if (page === 1 && response.data && "getHoldByKeepSite" in response.data) {
          return { total: 0, items: [] };
        }
        throw parseError(pageUrl);
      }
      total = countNumber(list.info?.total ?? undefined, 0);
      const rows = (list.list?.values ?? []).map((entry) => toRecord(entry.ref));
      items.push(...rows);
      const totalPage = countNumber(list.info?.totalPage ?? undefined, 1);
      if (rows.length === 0 || page >= totalPage) {
        break;
      }
    }
    return { total: Math.max(total, items.length), items };
  }
}

/** 書名（冒號前）完全對上的排最前面，書名開頭對上的其次，其餘維持館方順序。 */
function byTitleMatch(books: BookItem[], keyword: string, searchType: SearchType): BookItem[] {
  if (searchType !== "all" && searchType !== "title") {
    return books;
  }
  const key = keyword.toLocaleLowerCase();
  const score = (book: BookItem): number => {
    const title = book.title.toLocaleLowerCase();
    const head = title.split(/\s*[:：=]\s*/)[0] ?? title;
    if (head === key || title === key) {
      return 2;
    }
    return head.startsWith(key) ? 1 : 0;
  };
  // 只重排前 SEARCH_WINDOW 筆。範圍固定，換 offset 時才不會前後頁重複或漏掉。
  const ranked = books
    .slice(0, SEARCH_WINDOW)
    .map((book, index) => ({ book, index, score: score(book) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.book);
  return [...ranked, ...books.slice(SEARCH_WINDOW)];
}

/** 每本複本的 readBookNum 是排在這本後面的預約人數。 */
function reservations(copies: Array<Record<string, string>>): number {
  return copies.reduce((sum, copy) => sum + countNumber(copy.readBookNum, 0), 0);
}
