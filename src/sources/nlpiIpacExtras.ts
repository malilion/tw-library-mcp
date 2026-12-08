import { countNumber } from "../catalog.js";
import { pickYear } from "../format.js";
import type {
  BookDetailsResult,
  BookListResult,
  BranchesResult,
  ExhibitionsResult,
  HotKeywordsResult,
  ListedBook,
  NewsResult,
  NlpiRanking,
  RelatedBook,
} from "../types.js";
import {
  DETAIL_QUERY,
  ORIGIN,
  bookUrl,
  firstIsbn,
  parseError,
  text,
  toRecord,
  type IpacTransport,
} from "./nlpiIpac.js";
import { clip, stripHtml, yearMonth } from "./listing.js";

const NAME = "國立公共資訊圖書館";

type KeyValues = Array<{ key?: string | null; value?: string | null }>;

interface RawRows {
  info?: { total?: number | string | null } | null;
  list?: { values?: Array<{ ref?: KeyValues | null }> | null } | null;
}

const LIST_FIELDS = `info { total } list { values { ref { key value } } }`;

/** 館方排行頁的分類：1 熱門借閱、2 熱門預約、3 熱門點閱、4 熱門評論。 */
const RANKINGS: Record<NlpiRanking, { hotType: number; label: string; note: string }> = {
  borrowed: {
    hotType: 1,
    label: "熱門借閱",
    note: "國資圖的熱門借閱排行。整套漫畫或整份雜誌只算一筆，所以常排在前面。score 是館方給的熱門度，館方沒有說明統計期間。",
  },
  reserved: {
    hotType: 2,
    label: "熱門預約",
    note: "國資圖的熱門預約排行，看得出現在大家排隊等的書。score 是館方給的數字，館方沒有說明統計期間。",
  },
  viewed: {
    hotType: 3,
    label: "熱門點閱",
    note: "國資圖書目頁的點閱排行，是網頁瀏覽次數，不是借閱次數，數字通常是累計的。",
  },
  reviewed: {
    hotType: 4,
    label: "熱門評論",
    note: "國資圖讀者評論、評分最多的書。評論的人很少，整份排行通常只有幾十筆。",
  },
};

/** 館方排行最多給前 100 名。 */
const HOT_MAX = 100;

function rows(list: RawRows | null | undefined): Array<Record<string, string>> {
  return (list?.list?.values ?? []).map((entry) => toRecord(entry.ref));
}

function listedBook(record: Record<string, string>): ListedBook | undefined {
  const id = text(record.sid);
  const title = text(record.title).replace(/\s*\/\s*$/, "");
  if (!id || !title) {
    return undefined;
  }
  const book: ListedBook = { id, title, url: bookUrl(id) };
  const author = text(record.author);
  const publisher = text(record.publisher);
  const year = pickYear(record.pubyear2 ?? record.pubyear);
  const isbn = firstIsbn(record.isbn ?? record.a_isbn);
  if (author) book.author = author;
  if (publisher) book.publisher = publisher;
  if (year) book.pub_year = year;
  if (isbn) book.isbn = isbn;
  return book;
}

function present(value: string | undefined): string {
  const clean = text(value);
  return clean === "" ? "" : clean;
}

/** 國資圖紙本館藏的排行、新書、書展、公告和書目詳情。 */
export class NlpiDiscovery {
  private readonly transport: IpacTransport;

  constructor(transport: IpacTransport) {
    this.transport = transport;
  }

  private async query<T>(query: string, variables: unknown, pageUrl: string, field: string): Promise<T> {
    const response = await this.transport.graphql(query, variables, pageUrl);
    const data = response.data as Record<string, unknown> | null | undefined;
    if (!data || !(field in data)) {
      throw parseError(pageUrl);
    }
    return data[field] as T;
  }

  async hotBooks(input: { ranking?: NlpiRanking; limit?: number; offset?: number }): Promise<BookListResult & { ranking: NlpiRanking }> {
    const ranking = input.ranking ?? "borrowed";
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const spec = RANKINGS[ranking];
    const pageUrl = `${ORIGIN}/hotRanking`;
    const base = {
      source: "nlpi" as const,
      source_name: NAME,
      list_name: spec.label,
      ranking,
      page_url: pageUrl,
      note: spec.note,
    };
    if (offset >= HOT_MAX) {
      return { ...base, total: HOT_MAX, items: [], message: `館方只提供前 ${HOT_MAX} 名。` };
    }
    const list = await this.query<RawRows | null>(
      `query hotbooks($f: HotBookForm){ hotbooks(Input:$f){ ${LIST_FIELDS} } }`,
      { f: { pageNo: 1, limit: Math.min(HOT_MAX, offset + limit), hotType: spec.hotType } },
      pageUrl,
      "hotbooks",
    );
    const all: ListedBook[] = [];
    for (const record of rows(list)) {
      const book = listedBook(record);
      if (book) {
        all.push({ rank: all.length + 1, ...book, score: countNumber(record.hotNum, 0) });
      }
    }
    const total = countNumber(list?.info?.total ?? undefined, all.length);
    const items = all.slice(offset, offset + limit);
    return {
      ...base,
      total,
      items,
      ...(items.length === 0 ? { message: total === 0 ? "館方目前沒有這份排行。" : "沒有更多排行。" } : {}),
    };
  }

  /** 新到館的紙本書。month 是 YYYY-MM；沒給就查本月，本月還沒有資料時改查上個月。 */
  async newBooks(input: { month?: string; limit?: number; offset?: number }, now = new Date()): Promise<BookListResult> {
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const months = input.month ? [input.month] : [yearMonth(now, 0), yearMonth(now, -1)];
    const pageUrl = `${ORIGIN}/newArrivals`;
    let result: BookListResult | undefined;
    for (const month of months) {
      const list = await this.query<RawRows | null>(
        `query newarrivals($f: SearchForm){ newarrivals(Input:$f){ ${LIST_FIELDS} } }`,
        {
          f: {
            pageNo: 1,
            limit: Math.min(100, offset + limit),
            filterField: ["ExecCode", "NewBooksBegin"],
            filterValue: ["webpac.dataType.book", month.replace("-", "")],
          },
        },
        pageUrl,
        "newarrivals",
      );
      const books = rows(list)
        .map(listedBook)
        .filter((book): book is ListedBook => book !== undefined);
      const total = countNumber(list?.info?.total ?? undefined, books.length);
      const items = books.slice(offset, offset + limit);
      result = {
        source: "nlpi",
        source_name: NAME,
        list_name: `${month.replace("-", " 年 ")} 月新書（紙本）`,
        total,
        items,
        page_url: pageUrl,
        note: "依館方新書通報的到館月份，排序是館方的書名順序。一次最多整理前 100 筆。",
        ...(items.length === 0 ? { message: total === 0 ? `國資圖 ${month} 沒有新書資料。` : "沒有更多新書。" } : {}),
      };
      if (total > 0) {
        break;
      }
    }
    return result as BookListResult;
  }

  async exhibitions(): Promise<ExhibitionsResult> {
    const pageUrl = `${ORIGIN}/exhibition`;
    const data = await this.query<{
      exhibitionsList?: Array<{
        id?: string | null;
        name?: string | null;
        note?: string | null;
        exhibitionStartDate?: string | null;
        exhibitionExpireDate?: string | null;
      }> | null;
    } | null>(
      `{ getRedisExhibitionList { exhibitionsList { id name note exhibitionStartDate exhibitionExpireDate } } }`,
      {},
      pageUrl,
      "getRedisExhibitionList",
    );
    const exhibitions = (data?.exhibitionsList ?? [])
      .filter((item) => item.id && item.name)
      .map((item) => ({
        id: String(item.id),
        name: text(item.name ?? ""),
        ...(item.exhibitionStartDate ? { start_date: item.exhibitionStartDate.replace(/\//g, "-") } : {}),
        ...(item.exhibitionExpireDate ? { end_date: item.exhibitionExpireDate.replace(/\//g, "-") } : {}),
        ...(item.note ? { description: clip(stripHtml(item.note), 200) } : {}),
      }));
    return {
      source: "nlpi",
      source_name: NAME,
      exhibitions,
      page_url: pageUrl,
      note: "國資圖館內的實體主題書展。用 exhibition_id 查書展裡的書。",
      ...(exhibitions.length === 0 ? { message: "國資圖目前沒有公開的書展。" } : {}),
    };
  }

  async exhibitionBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/exhibitionDetail/${encodeURIComponent(id)}`;
    const list = await this.query<RawRows | null>(
      `query search($f: SearchForm){ search(Input:$f){ ${LIST_FIELDS} } }`,
      { f: { exhId: id, pageNo: 1, limit: Math.min(100, offset + limit) } },
      pageUrl,
      "search",
    );
    const books = rows(list)
      .map(listedBook)
      .filter((book): book is ListedBook => book !== undefined);
    const total = countNumber(list?.info?.total ?? undefined, books.length);
    const items = books.slice(offset, offset + limit);
    return {
      source: "nlpi",
      source_name: NAME,
      list_name: `書展 ${id} 的書`,
      total,
      items,
      page_url: pageUrl,
      note: "要看在架狀況，用 id 當 bib_id、library=nlpi 呼叫 get_book_holdings。",
      ...(items.length === 0 ? { message: total === 0 ? `國資圖查無書展 ${id}，或這個書展沒有書。` : "沒有更多書。" } : {}),
    };
  }

  async news(limit = 5): Promise<NewsResult> {
    const pageUrl = `${ORIGIN}/news`;
    const data = await this.query<{
      newsItem?: Array<{
        news?: { id?: string | null; title?: string | null; begindate?: string | null; enddate?: string | null; datacontent?: string | null } | null;
        keepsite?: { name?: string | null } | null;
      }> | null;
    } | null>(
      `query getNewsData($f: NewsForm){ getNewsData(Input:$f){ newsItem { news { id title begindate enddate datacontent } keepsite { name } } } }`,
      { f: { pageNo: 1, limit: Math.max(limit, 20), sort: "begindate", order: "desc" } },
      pageUrl,
      "getNewsData",
    );
    // 館方照公告編號排，不是照日期；這裡改成最新的在前。
    const items = (data?.newsItem ?? [])
      .filter((entry) => entry.news?.title)
      .sort((left, right) => (right.news?.begindate ?? "").localeCompare(left.news?.begindate ?? ""))
      .slice(0, limit)
      .map((entry) => {
        const news = entry.news ?? {};
        const summary = clip(stripHtml(news.datacontent ?? ""), 200);
        return {
          title: text(news.title ?? ""),
          ...(news.begindate ? { date: news.begindate.replace(/\//g, "-") } : {}),
          ...(news.enddate ? { end_date: news.enddate.replace(/\//g, "-") } : {}),
          ...(entry.keepsite?.name ? { branch: text(entry.keepsite.name) } : {}),
          ...(summary ? { summary } : {}),
          ...(news.id ? { url: `${ORIGIN}/news/newsDetail?id=${encodeURIComponent(news.id)}` } : {}),
        };
      });
    return { source: "nlpi", source_name: NAME, total: null, items, page_url: pageUrl };
  }

  async hotKeywords(limit = 10): Promise<HotKeywordsResult> {
    const data = await this.query<{ hotkeyList?: Array<{ keyVal?: string | null; count?: number | null }> | null } | null>(
      `{ getHotKeys { hotkeyList { keyVal count } } }`,
      {},
      `${ORIGIN}/`,
      "getHotKeys",
    );
    return {
      source: "nlpi",
      source_name: NAME,
      keywords: (data?.hotkeyList ?? [])
        .filter((item) => item.keyVal)
        .slice(0, limit)
        .map((item) => ({ keyword: text(item.keyVal ?? ""), ...(typeof item.count === "number" ? { count: item.count } : {}) })),
      note: "國資圖館藏查詢的熱門搜尋詞，count 是搜尋次數，館方沒有說明統計期間。",
    };
  }

  async branches(): Promise<BranchesResult> {
    const data = await this.query<Array<{ id?: number | string | null; code?: string | null; name?: string | null }> | null>(
      `{ getKeepsite { id code name } }`,
      {},
      `${ORIGIN}/`,
      "getKeepsite",
    );
    return {
      library: "nlpi",
      library_name: NAME,
      branches: (data ?? [])
        .filter((item) => item.id != null && item.name)
        .map((item) => {
          const name = text(item.name ?? "");
          return {
            id: String(item.id),
            ...(item.code ? { code: item.code } : {}),
            name,
            ...(/關閉|閉館/.test(name) ? { closed: true } : {}),
          };
        }),
      note: "總館在台中市南區五權南路 100 號，電話 (04)2262-5100。館方系統沒有提供開放時間；臨時閉館會公告在 get_library_news。",
    };
  }

  async bookDetails(bibId: string): Promise<BookDetailsResult> {
    const pageUrl = bookUrl(bibId);
    const marcId = Number(bibId);
    const detail = await this.transport.graphql(DETAIL_QUERY, { id: marcId }, pageUrl);
    const raw = detail.data?.getBookDetail;
    const view = toRecord(raw?.view?.list?.values?.[0]?.ref);
    const values = toRecord(raw?.values);
    const title = present(view.title || values.title).replace(/\s*\/\s*$/, "");
    if (!title) {
      return {
        library: "nlpi",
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
        message: `國資圖查無書目編號 ${bibId}。`,
      };
    }

    const counts = await this.holdCounts(marcId, pageUrl);
    const related = await this.nearby(marcId, pageUrl);
    const imprint = present(view.imprint);
    const result: BookDetailsResult = {
      library: "nlpi",
      bib_id: bibId,
      title,
      author: present(view.author2 || values.author),
      publisher: imprint,
      pub_year: pickYear(imprint),
      isbn: firstIsbn(view.a_isbn),
      subjects: present(view.subject)
        .split(/\s*;\s*/)
        .filter(Boolean),
      notes: [present(view.note), present(view.awards) && `得獎：${present(view.awards)}`].filter(Boolean),
      total_copies: counts?.books ?? null,
      available_copies: counts?.onshelf ?? null,
      reservation_count: counts?.titlereserve ?? null,
      url: pageUrl,
    };
    const optional: Array<[keyof BookDetailsResult, string]> = [
      ["edition", present(view.edition)],
      ["physical_description", present(view.description)],
      ["series", present(view.series3).replace(/[\s;]+$/, "")],
      ["summary", clip(stripHtml(values.bookdesc ?? ""), 1500)],
      ["author_bio", clip(stripHtml(values.authordesc ?? ""), 800)],
      ["contents", clip(present(view.contents), 1500)],
      ["cover_url", (values.bookImg ?? "").trim()],
    ];
    for (const [key, value] of optional) {
      if (value) {
        (result as unknown as Record<string, unknown>)[key] = value;
      }
    }
    if (related.length > 0) {
      result.related_books = related;
      result.related_books_note = "書架上排在附近的書（索書號相近），通常是同主題或同作者。";
    }
    if (values.bookdesc) {
      result.message = "簡介和作者介紹由館方從網路書店引用，可能含有書店的宣傳文字。";
    }
    return result;
  }

  private async holdCounts(
    marcId: number,
    pageUrl: string,
  ): Promise<{ books: number; onshelf: number; titlereserve: number } | undefined> {
    try {
      const info = await this.query<{ data?: string | null } | null>(
        `query getHoldInfo($m: Int){ getHoldInfo(marcId:$m){ success data } }`,
        { m: marcId },
        pageUrl,
        "getHoldInfo",
      );
      const parsed = JSON.parse(info?.data ?? "{}") as Record<string, unknown>;
      return {
        books: countNumber(parsed.books as number, 0),
        onshelf: countNumber(parsed.onshelf as number, 0),
        titlereserve: countNumber(parsed.titlereserve as number, 0),
      };
    } catch {
      return undefined;
    }
  }

  private async nearby(marcId: number, pageUrl: string): Promise<RelatedBook[]> {
    try {
      const list = await this.query<RawRows | null>(
        `query getNearbyByMarcId($m: Int){ getNearbyByMarcId(marcId:$m){ ${LIST_FIELDS} } }`,
        { m: marcId },
        pageUrl,
        "getNearbyByMarcId",
      );
      return rows(list)
        .map(listedBook)
        .filter((book): book is ListedBook => book !== undefined && book.id !== String(marcId))
        .slice(0, 5)
        .map((book) => ({ id: book.id, title: book.title, ...(book.author ? { author: book.author } : {}) }));
    } catch {
      return [];
    }
  }
}
