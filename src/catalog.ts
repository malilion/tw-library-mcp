import {
  MiracleClient,
  WEB_BASE,
  type RawBibliographicResponse,
  type RawBookListResponse,
  type RawHoldingCopy,
  type RawSearchBook,
  type RawSearchResponse,
} from "./client.js";
import { CatalogError } from "./errors.js";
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
  HoldingItem,
  SearchBooksInput,
  SearchBooksResult,
  SearchType,
} from "./types.js";

/** 館方相關度會把只是提到關鍵字的書排前面，所以多取一窗再重排。 */
const SEARCH_WINDOW = 40;

const SEARCH_FIELDS: Record<Exclude<SearchType, "all">, string> = {
  // 館方進階查詢的書名索引代號是 books。
  title: "books",
  author: "author",
  isbn: "isbn_issn",
};

function contentUrl(bibId: string): string {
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

export function sortHoldings(holdings: HoldingItem[]): HoldingItem[] {
  return holdings
    .map((holding, index) => ({ holding, index, shelf: isOnShelf(holding.status) ? 0 : 1 }))
    .sort((left, right) => left.shelf - right.shelf || left.index - right.index)
    .map((entry) => entry.holding);
}

export function normalizeSearchKeyword(keyword: string, searchType: SearchType): string {
  const trimmed = keyword
    .trim()
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, "")
    .trim();
  const compact = trimmed.replace(/[\s-]/g, "");
  const looksLikeIsbn = /^(?:97[89]\d{10}|\d{9}[\dXx])$/.test(compact);
  if (looksLikeIsbn && (searchType === "isbn" || searchType === "all")) {
    return compact.toUpperCase();
  }
  return trimmed;
}

function titleHead(title: string): string {
  return title.split(/[:：=]/)[0]?.trim() ?? title;
}

function rankSearchBook(book: RawSearchBook, keyword: string): number {
  const title = cleanText(book.title).toLocaleLowerCase();
  const key = keyword.trim().toLocaleLowerCase();
  const head = titleHead(title);
  let score = 0;
  if (key && (head === key || title === key)) {
    score += 1000;
  } else if (key && (head.startsWith(key) || title.startsWith(key))) {
    score += 100;
  }
  if (countNumber(book.itemCount, 0) > 0) {
    score += 40;
  }
  if (countNumber(book.onshelfItemCount, 0) > 0) {
    score += 10;
  }
  return score;
}

function byUsefulness(books: RawSearchBook[], keyword: string): RawSearchBook[] {
  return books
    .map((book, index) => ({ book, index, score: rankSearchBook(book, keyword) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.book);
}

function countNumber(value: number | string | undefined, fallback: number): number {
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

  constructor(client?: CatalogSource) {
    this.client = client ?? new MiracleClient();
  }

  async searchBooks(input: SearchBooksInput): Promise<SearchBooksResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeSearchKeyword(input.keyword, searchType);
    const limit = input.limit ?? 5;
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
              rows: SEARCH_WINDOW,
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
              rows: SEARCH_WINDOW,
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

    const items = byUsefulness(books, keyword)
      .map((book) => mapBook(book))
      .filter((book): book is BookItem => book !== undefined)
      .slice(0, limit);

    if (items.length === 0) {
      return {
        total_results: 0,
        items: [],
        message: `查無符合「${keyword}」的書目。`,
      };
    }

    return {
      total_results: countNumber(payload.total, items.length),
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
        message: `查無書目編號 ${bibId}。`,
      };
    }

    const holdings = sortHoldings(rawItems.map((copy) => mapHolding(copy)));
    const bookList = await this.client.bookList(bibId, pageUrl);
    const summary = bookList.bookList?.resultList?.[0];
    const onShelfCount = holdings.filter((holding) => isOnShelf(holding.status)).length;
    const filtered = filterHoldings(holdings, branchFilter, onlyAvailable);
    const result: BookHoldingsResult = {
      bib_id: bibId,
      title,
      total_copies: countNumber(summary?.itemAmount, countNumber(bib.queryCount, holdings.length)),
      available_copies: countNumber(summary?.shelfAmount, onShelfCount),
      reservation_count: countNumber(summary?.reserveAmount, 0),
      holdings: filtered,
    };

    if (filtered.length === 0) {
      result.message = emptyHoldingsMessage(branchFilter, onlyAvailable);
    }
    return result;
  }
}

function emptyHoldingsMessage(branchFilter: string, onlyAvailable: boolean): string {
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
