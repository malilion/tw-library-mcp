import {
  MiracleClient,
  WEB_BASE,
  type RawBibliographicResponse,
  type RawBookListResponse,
  type RawHoldingCopy,
  type RawSearchBook,
  type RawSearchResponse,
} from "./client.js";
import { CatalogError, toErrorBody } from "./errors.js";
import {
  cleanText,
  isOnShelf,
  joinUnique,
  normalizeStatus,
  parseDueDate,
  pickIsbn,
  pickPublisher,
  pickYear,
} from "./format.js";
import type {
  BookHoldingsInput,
  BookHoldingsResult,
  BookItem,
  BranchSummary,
  HoldingItem,
  StatusCount,
  ReadingListInput,
  ReadingListItem,
  ReadingListResult,
  SearchBooksInput,
  SearchBooksResult,
  SearchType,
} from "./types.js";

/** 館方相關度會把只是提到關鍵字的書排前面，所以多取一窗再重排。 */
const SEARCH_WINDOW = 40;
const READING_LIST_LIMIT = 10;
const MAX_LISTED_HOLDINGS = 20;

const SEARCH_FIELDS: Record<Exclude<SearchType, "all">, string> = {
  // 館方進階查詢的書名索引代號是 books。
  title: "books",
  author: "author",
  isbn: "isbn_issn",
  publisher: "publisher",
  subject: "subject",
};

export function contentUrl(bibId: string): string {
  const params = new URLSearchParams({ mId: bibId });
  return `${WEB_BASE}/content?${params.toString()}`;
}

export function searchUrl(keyword: string): string {
  const params = new URLSearchParams({ m: "ss", keyword });
  return `${WEB_BASE}/searchResult?${params.toString()}`;
}

function mapBook(book: RawSearchBook): BookItem | undefined {
  const bibId = book.mId == null ? "" : String(book.mId);
  const title = cleanText(book.title);
  if (!bibId || !title) {
    return undefined;
  }
  return {
    bib_id: bibId,
    title,
    author: joinUnique(book.authors),
    publisher: pickPublisher(book.publication, book.publishers),
    pub_year: pickYear(book.year),
    isbn: pickIsbn(book.isbns),
    url: contentUrl(bibId),
    total_copies: countNumber(book.itemCount, 0),
    available_copies: countNumber(book.onshelfItemCount, 0),
    // 搜尋結果的 reserveAmount 是「可預約冊數」，不是預約人數；預約人數由 searchBooks 另外查。
    reservation_count: 0,
  };
}

export function mapHolding(copy: RawHoldingCopy): HoldingItem {
  const branch = cleanText(copy.area_name);
  const location = cleanText(copy.location_name);
  const status = normalizeStatus(copy.book_status);
  return {
    branch: branch || location,
    location,
    call_number: cleanText(copy.call_number),
    status,
    due_date: status === "在架上" ? null : parseDueDate(copy.borrowduedate),
    reservable: copy.allow_reserve === 1 || copy.allow_reserve === "1" || copy.allow_reserve === true,
  };
}

export function summarizeHoldings(holdings: HoldingItem[]): {
  status_counts: StatusCount[];
  branch_summary: BranchSummary[];
  earliest_due_date: string | null;
} {
  const statusCounts = new Map<string, number>();
  const branches = new Map<string, BranchSummary>();
  let earliestDueDate: string | null = null;

  for (const holding of holdings) {
    statusCounts.set(holding.status, (statusCounts.get(holding.status) ?? 0) + 1);
    const summary = branches.get(holding.branch) ?? {
      branch: holding.branch,
      total: 0,
      available: 0,
      earliest_due_date: null,
    };
    summary.total += 1;
    if (isOnShelf(holding.status)) {
      summary.available += 1;
    }
    if (holding.status === "已借出" && holding.due_date) {
      if (!summary.earliest_due_date || holding.due_date < summary.earliest_due_date) {
        summary.earliest_due_date = holding.due_date;
      }
      if (!earliestDueDate || holding.due_date < earliestDueDate) {
        earliestDueDate = holding.due_date;
      }
    }
    branches.set(holding.branch, summary);
  }

  return {
    status_counts: [...statusCounts.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((left, right) => right.count - left.count || left.status.localeCompare(right.status, "zh-Hant")),
    branch_summary: [...branches.values()],
    earliest_due_date: earliestDueDate,
  };
}

function branchKeywords(branchFilter: string): string[] {
  return branchFilter
    .split(/\s*(?:或|、|，|,|\/|\|)\s*/)
    .map((part) => part.trim().toLocaleLowerCase())
    .filter((part) => part.length > 0);
}

export function filterHoldings(
  holdings: HoldingItem[],
  branchFilter: string,
  onlyAvailable: boolean,
): HoldingItem[] {
  const keywords = branchKeywords(branchFilter);
  return holdings.filter((holding) => {
    if (onlyAvailable && !isOnShelf(holding.status)) {
      return false;
    }
    if (keywords.length === 0) {
      return true;
    }
    const branch = holding.branch.toLocaleLowerCase();
    const location = holding.location.toLocaleLowerCase();
    return keywords.some((keyword) => branch.includes(keyword) || location.includes(keyword));
  });
}

function matchesBranch(holding: HoldingItem, keyword: string): boolean {
  const branch = holding.branch.toLocaleLowerCase();
  const location = holding.location.toLocaleLowerCase();
  return branch.includes(keyword) || location.includes(keyword);
}

export function sortHoldings(holdings: HoldingItem[], preferredBranches: string[] = []): HoldingItem[] {
  const keywords = preferredBranches.map((branch) => branch.trim().toLocaleLowerCase()).filter(Boolean);
  return holdings
    .map((holding, index) => {
      const preferred = keywords.findIndex((keyword) => matchesBranch(holding, keyword));
      return {
        holding,
        index,
        preferred: preferred === -1 ? keywords.length : preferred,
        shelf: isOnShelf(holding.status) ? 0 : 1,
      };
    })
    .sort(
      (left, right) =>
        left.preferred - right.preferred || left.shelf - right.shelf || left.index - right.index,
    )
    .map((entry) => entry.holding);
}

export function readPreferredBranches(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(/\s*(?:或|、|，|,|\/|\||\n)\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function collectTitles(value: string | string[]): string[] {
  const parts = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const part of parts) {
    for (const piece of part.split(/\r?\n|[、；;]/)) {
      const isbn = isbnToken(piece);
      const title = isbn ?? normalizeSearchKeyword(piece, "title");
      const key = title.toLocaleLowerCase();
      if (!title || seen.has(key)) {
        continue;
      }
      seen.add(key);
      titles.push(title);
    }
  }
  return titles;
}

export function isbnToken(keyword: string): string | undefined {
  const compact = keyword.trim().replace(/[\s-]/g, "");
  if (/^(?:97[89]\d{10}|\d{9}[\dXx])$/.test(compact)) {
    return compact.toUpperCase();
  }
  return undefined;
}

export function normalizeSearchKeyword(keyword: string, searchType: SearchType): string {
  const trimmed = keyword
    .trim()
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, "")
    .trim();
  const isbn = isbnToken(trimmed);
  if (isbn && (searchType === "isbn" || searchType === "all")) {
    return isbn;
  }
  return trimmed;
}

function titleHead(title: string): string {
  return title.split(/[:：=]/)[0]?.trim() ?? title;
}

function fieldValues(values: Array<string | null | undefined> | undefined): string[] {
  return (values ?? []).map((value) => cleanText(value).toLocaleLowerCase()).filter(Boolean);
}

/**
 * 依這次查詢的欄位計分，不把冊數加成套到每一種檢索。
 * 2 是該欄位完全對上，1 是部分對上，0 沿用館方順序。
 * 只有完全對上的重複書目，才用冊數與在架數分出先後。
 */
function matchScore(book: RawSearchBook, keyword: string, searchType: SearchType): number {
  const key = keyword.trim().toLocaleLowerCase();
  if (!key) {
    return 0;
  }
  const title = cleanText(book.title).toLocaleLowerCase();
  const head = titleHead(title);
  const authors = fieldValues(book.authors);
  const isbn = pickIsbn(book.isbns).toLocaleLowerCase();
  const compactKey = key.replace(/[\s-]/g, "");
  const titleExact = head === key || title === key;
  const titlePrefix = head.startsWith(key) || title.startsWith(key);
  const authorExact = authors.some((author) => author === key);
  const authorPartial = authors.some((author) => author.includes(key));
  const isbnExact = isbn !== "" && isbn === compactKey;

  if (searchType === "isbn") {
    return isbnExact ? 2 : 0;
  }
  if (searchType === "author") {
    if (authorExact) {
      return 2;
    }
    return authorPartial ? 1 : 0;
  }
  if (searchType === "title") {
    if (titleExact) {
      return 2;
    }
    return titlePrefix ? 1 : 0;
  }
  if (searchType === "publisher") {
    const publishers = fieldValues(book.publishers);
    const publication = cleanText(book.publication).toLocaleLowerCase();
    if (publishers.some((publisher) => publisher === key) || publication === key) {
      return 2;
    }
    if (publishers.some((publisher) => publisher.includes(key)) || publication.includes(key)) {
      return 1;
    }
    return 0;
  }
  if (searchType === "subject") {
    return 0;
  }
  if (titleExact || authorExact || isbnExact) {
    return 2;
  }
  if (titlePrefix || authorPartial) {
    return 1;
  }
  return 0;
}

function byRelevance(books: RawSearchBook[], keyword: string, searchType: SearchType): RawSearchBook[] {
  return books
    .map((book, index) => ({ book, index, score: matchScore(book, keyword, searchType) }))
    .sort((left, right) => {
      if (left.score !== right.score) {
        return right.score - left.score;
      }
      if (left.score < 2) {
        return left.index - right.index;
      }
      const copies = countNumber(right.book.itemCount, 0) - countNumber(left.book.itemCount, 0);
      if (copies !== 0) {
        return copies;
      }
      const onShelf =
        countNumber(right.book.onshelfItemCount, 0) - countNumber(left.book.onshelfItemCount, 0);
      if (onShelf !== 0) {
        return onShelf;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.book);
}

export function countNumber(value: number | string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

interface CatalogSource {
  search(body: unknown, pageUrl: string): Promise<RawSearchResponse>;
  bibliographic(bibId: string, pageUrl: string): Promise<RawBibliographicResponse>;
  bookList(bibId: string, pageUrl: string): Promise<RawBookListResponse>;
}

export class Catalog {
  private readonly client: CatalogSource;
  private readonly preferredBranches: string[];

  constructor(client?: CatalogSource, preferredBranches: readonly string[] = []) {
    this.client = client ?? new MiracleClient();
    this.preferredBranches = preferredBranches.map((branch) => branch.trim()).filter(Boolean);
  }

  async searchBooks(input: SearchBooksInput): Promise<SearchBooksResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeSearchKeyword(input.keyword, searchType);
    const limit = input.limit ?? 5;
    const offset = Math.max(0, input.offset ?? 0);
    const fetchRows = Math.min(100, Math.max(SEARCH_WINDOW, offset + limit));
    const pageUrl = searchUrl(keyword);

    if (!keyword) {
      return {
        total_results: 0,
        items: [],
        message: "請輸入搜尋關鍵字。",
      };
    }

    const response =
      searchType === "all"
        ? await this.client.search(
            {
              searchsQuerys: [],
              q: keyword,
              type: "1",
              start: 1,
              rows: fetchRows,
              facet: false,
              fqs: [],
              lang: "zh_TW",
              facetOrders: ["relevance", "des"],
            },
            pageUrl,
          )
        : await this.client.search(
            {
              searchsQuerys: [
                {
                  fildType: SEARCH_FIELDS[searchType],
                  keyword,
                  condition: "and",
                },
              ],
              start: 1,
              rows: fetchRows,
              facet: false,
              fqs: [],
              lang: "zh_TW",
              facetOrders: ["relevance", "des"],
            },
            pageUrl,
          );

    const payload = response.serach;
    if (!payload) {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }

    const books = payload.bookinfo;
    const statusCode = Number(payload.statusCode);
    if (
      Number.isFinite(statusCode) &&
      statusCode !== 0 &&
      (books == null || (Array.isArray(books) && books.length === 0))
    ) {
      return {
        total_results: 0,
        items: [],
        message: `查無符合「${keyword}」的書目。`,
      };
    }
    if (!Array.isArray(books)) {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }

    const ranked = byRelevance(books, keyword, searchType)
      .map((book) => mapBook(book))
      .filter((book): book is BookItem => book !== undefined);
    const items = ranked.slice(offset, offset + limit);
    const total = countNumber(payload.total, ranked.length);

    if (ranked.length === 0) {
      return {
        total_results: 0,
        items: [],
        message: `查無符合「${keyword}」的書目。`,
      };
    }
    if (items.length === 0) {
      return {
        total_results: total,
        items: [],
        message:
          total > fetchRows
            ? `目前一次最多整理前 ${fetchRows} 筆，請縮小 offset。`
            : "沒有更多書目。",
      };
    }

    // 搜尋結果沒有預約人數，逐筆從 BOOKLIST 補上。查不到時維持 0。
    for (const item of items) {
      try {
        const list = await this.client.bookList(item.bib_id, item.url);
        item.reservation_count = countNumber(list.bookList?.resultList?.[0]?.rankAmount, 0);
      } catch {
        // 預約人數只是補充資訊，失敗時不影響搜尋結果。
      }
    }

    return {
      total_results: total,
      items,
    };
  }

  async getBookHoldings(input: BookHoldingsInput): Promise<BookHoldingsResult> {
    const bibId = input.bib_id.trim();
    const branchFilter = input.branch_filter?.trim() ?? "";
    const onlyAvailable = input.only_available ?? false;
    const pageUrl = contentUrl(bibId);
    const bibliographic = await this.client.bibliographic(bibId, pageUrl);
    const bib = bibliographic.bibliographic;

    const title = cleanText(bib?.title);
    const rawItems = bib?.items ?? [];
    if (!bib || Number(bib.statusCode) !== 0 || (!title && rawItems.length === 0)) {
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
        message: `查無書目編號 ${bibId}。`,
      };
    }

    const holdings = sortHoldings(
      rawItems.map((copy) => mapHolding(copy)),
      this.preferredBranches,
    );
    const bookList = await this.client.bookList(bibId, pageUrl);
    const summary = bookList.bookList?.resultList?.[0];
    const onShelfCount = holdings.filter((holding) => isOnShelf(holding.status)).length;
    const filtered = filterHoldings(holdings, branchFilter, onlyAvailable);
    const overview = summarizeHoldings(filtered);
    const holdingsLimit = input.holdings_limit;
    const visible = holdingsLimit == null ? filtered : filtered.slice(0, holdingsLimit);
    const omitted = filtered.length - visible.length;
    const result: BookHoldingsResult = {
      bib_id: bibId,
      title,
      total_copies: countNumber(summary?.itemAmount, countNumber(bib.queryCount, holdings.length)),
      available_copies: countNumber(summary?.shelfAmount, onShelfCount),
      // 館方網頁把 rankAmount 標成「預約人數」；reserveAmount 是可預約冊數。
      reservation_count: countNumber(summary?.rankAmount, 0),
      holdings: visible,
      ...(omitted > 0 ? { holdings_omitted: omitted } : {}),
      status_counts: overview.status_counts,
      branch_summary: overview.branch_summary,
      earliest_due_date: overview.earliest_due_date,
    };
    if (this.preferredBranches.length > 0) {
      result.preferred_branches = this.preferredBranches;
    }

    if (filtered.length === 0) {
      result.message = emptyHoldingsMessage(branchFilter, onlyAvailable);
    }
    return result;
  }

  checkReadingList(input: ReadingListInput): Promise<ReadingListResult> {
    return checkReadingList(this, this.preferredBranches, input);
  }
}

/** 能查書目和分館館藏的館藏目錄。新北市圖和國資圖都實作這個介面。 */
export interface BookCatalog {
  searchBooks(input: SearchBooksInput): Promise<SearchBooksResult>;
  getBookHoldings(input: BookHoldingsInput): Promise<BookHoldingsResult>;
}

export async function checkReadingList(
  catalog: BookCatalog,
  preferredBranches: string[],
  input: ReadingListInput,
): Promise<ReadingListResult> {
  const queries = collectTitles(input.titles);
  if (queries.length === 0) {
    return {
      preferred_branches: preferredBranches,
      items: [],
      message: "請輸入至少一個書名。",
    };
  }
  if (queries.length > READING_LIST_LIMIT) {
    return {
      preferred_branches: preferredBranches,
      items: [],
      message: `一次最多查詢 ${READING_LIST_LIMIT} 本書，請分成幾次。`,
    };
  }

  const items: ReadingListItem[] = [];
  for (const query of queries) {
    items.push(await readingListItem(catalog, query, input));
  }
  return { preferred_branches: preferredBranches, items };
}

async function readingListItem(
  catalog: BookCatalog,
  query: string,
  input: ReadingListInput,
): Promise<ReadingListItem> {
  const blank = (message?: string): ReadingListItem => ({
    query,
    bib_id: "",
    title: "",
    author: "",
    publisher: "",
    pub_year: "",
    isbn: "",
    url: "",
    total_copies: 0,
    available_copies: 0,
    reservation_count: 0,
    holdings: [],
    status_counts: [],
    branch_summary: [],
    earliest_due_date: null,
    ...(message ? { message } : {}),
  });

  try {
    const searchType = input.search_type ?? "all";
    const found = await catalog.searchBooks({
      keyword: query,
      search_type: isbnToken(query) && searchType !== "author" ? "isbn" : searchType,
      limit: 1,
    });
    const book = found.items[0];
    if (!book) {
      return blank(found.message ?? `查無符合「${query}」的書目。`);
    }

    const holdings = await catalog.getBookHoldings({
      bib_id: book.bib_id,
      branch_filter: input.branch_filter,
      only_available: input.only_available,
    });
    const listed = holdings.holdings.slice(0, MAX_LISTED_HOLDINGS);
    const omitted = holdings.holdings.length - listed.length;
    let message = holdings.message;
    if (omitted > 0) {
      const note = `另有 ${omitted} 筆館藏未列入總表。`;
      message = message ? `${message} ${note}` : note;
    }

    return {
      query,
      bib_id: book.bib_id,
      title: holdings.title || book.title,
      author: book.author,
      publisher: book.publisher,
      pub_year: book.pub_year,
      isbn: book.isbn,
      url: book.url,
      total_copies: holdings.total_copies,
      available_copies: holdings.available_copies,
      reservation_count: holdings.reservation_count,
      holdings: listed,
      ...(omitted > 0 ? { holdings_omitted: omitted } : {}),
      status_counts: holdings.status_counts,
      branch_summary: holdings.branch_summary,
      earliest_due_date: holdings.earliest_due_date,
      ...(message ? { message } : {}),
    };
  } catch (error) {
    const body = toErrorBody(error);
    return { ...blank(body.error.message), error: body.error };
  }
}

export function emptyHoldingsMessage(branchFilter: string, onlyAvailable: boolean): string {
  if (branchFilter && onlyAvailable) {
    return `查無「${branchFilter}」目前在架上的館藏。`;
  }
  if (branchFilter) {
    return `查無符合「${branchFilter}」的分館館藏。`;
  }
  if (onlyAvailable) {
    return "目前沒有在架上的館藏。";
  }
  return "查無分館館藏。";
}
