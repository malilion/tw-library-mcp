import { cleanText, pickYear } from "../format.js";
import type {
  BookListResult,
  CategoriesResult,
  CategoryNode,
  EbookDetailsResult,
  ExhibitionsResult,
  HotKeywordsResult,
  ListedBook,
  NewsResult,
  RelatedBook,
} from "../types.js";
import { clip, isoDate, stripHtml } from "./listing.js";
import {
  LABEL,
  ORIGIN,
  bookUrl,
  cleanTitle,
  firstIsbn,
  mapNlpiBook,
  parseError,
  type NlpiEbookTransport,
  type RawNlpiBook,
} from "./nlpiEbook.js";

/** 平台每頁最多 48 筆，再多也只回 48 筆。 */
const PAGE_SIZE = 48;

const LIST_BOOK_FIELDS = "id title author publisher pubyear isbn statistics { borrowCount }";

interface RawListBook {
  id?: string | number | null;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  pubyear?: string | null;
  isbn?: string | null;
  statistics?: { borrowCount?: number | null; clickCount?: number | null } | null;
}

interface RawSearch {
  info?: { total?: number | null } | null;
  data?: RawListBook[] | null;
}

interface RawTopic {
  id?: number | string | null;
  label?: string | null;
  children?: RawTopic[] | null;
}

interface RawExhibition {
  id?: number | string | null;
  name?: string | null;
  note?: string | null;
  exhibitionStartDate?: string | null;
  exhibitionExpireDate?: string | null;
  bookCount?: number | null;
  subTopicCount?: number | null;
}

interface RawTocEntry {
  label?: string | null;
  level?: number | null;
  children?: RawTocEntry[] | null;
}

function listedBook(book: RawListBook, withScore = false): ListedBook | undefined {
  const id = book.id == null ? "" : String(book.id);
  const title = cleanTitle(book.title);
  if (!id || !title) {
    return undefined;
  }
  const item: ListedBook = { id, title, url: bookUrl(id) };
  const author = cleanText(book.author);
  const publisher = cleanText(book.publisher);
  const year = pickYear(book.pubyear);
  const isbn = firstIsbn(book.isbn);
  if (author) item.author = author;
  if (publisher) item.publisher = publisher;
  if (year) item.pub_year = year;
  if (isbn) item.isbn = isbn;
  if (withScore && typeof book.statistics?.borrowCount === "number") {
    item.score = book.statistics.borrowCount;
  }
  return item;
}

function related(list: Array<{ id?: string | number | null; title?: string | null }> | null | undefined): RelatedBook[] {
  return (list ?? [])
    .filter((book) => book.id != null && book.title)
    .slice(0, 5)
    .map((book) => ({ id: String(book.id), title: cleanTitle(book.title) }));
}

/** 把目次的樹狀 JSON 攤平成一段文字，只取前兩層。 */
export function flattenToc(json: string | null | undefined): string {
  if (!json) {
    return "";
  }
  let entries: RawTocEntry[];
  try {
    entries = JSON.parse(json) as RawTocEntry[];
  } catch {
    return "";
  }
  const lines: string[] = [];
  const walk = (list: RawTocEntry[] | null | undefined, depth: number): void => {
    for (const entry of list ?? []) {
      const label = cleanText(entry.label);
      if (label) {
        lines.push(depth > 0 ? `  ${label}` : label);
      }
      if (depth < 1) {
        walk(entry.children, depth + 1);
      }
    }
  };
  walk(Array.isArray(entries) ? entries : [], 0);
  return lines.join("\n");
}

/** 國資圖電子書服務平台的排行、新書、書展、主題分類、公告和書目詳情。 */
export class NlpiEbookDiscovery {
  private readonly transport: NlpiEbookTransport;

  constructor(transport: NlpiEbookTransport) {
    this.transport = transport;
  }

  private async query<T>(query: string, variables: unknown, pageUrl: string, field: string): Promise<T> {
    const response = await this.transport.graphql(query, variables, pageUrl);
    const data = response.data as Record<string, unknown> | null | undefined;
    if (!data || !(field in data) || ((response.errors ?? []).length > 0 && data[field] == null)) {
      throw parseError(pageUrl);
    }
    return data[field] as T;
  }

  /** 用平台的預設清單（新書、主題、書展）取一頁。 */
  private async presetList(
    form: Record<string, unknown>,
    limit: number,
    offset: number,
    pageUrl: string,
  ): Promise<{ total: number; books: ListedBook[] }> {
    const books: ListedBook[] = [];
    let total = 0;
    const firstPage = Math.floor(offset / PAGE_SIZE) + 1;
    const lastPage = Math.floor((offset + limit - 1) / PAGE_SIZE) + 1;
    for (let pageNo = firstPage; pageNo <= lastPage; pageNo += 1) {
      const result = await this.query<RawSearch | null>(
        `query s($form: SearchForm!){ search(form:$form){ info { total } data { ${LIST_BOOK_FIELDS} } } }`,
        { form: { ...form, pageNo, pageSize: PAGE_SIZE } },
        pageUrl,
        "search",
      );
      total = Number(result?.info?.total ?? 0) || 0;
      const data = result?.data ?? [];
      books.push(...data.map((book) => listedBook(book)).filter((book): book is ListedBook => book !== undefined));
      if (data.length < PAGE_SIZE) {
        break;
      }
    }
    const skip = offset - (firstPage - 1) * PAGE_SIZE;
    return { total, books: books.slice(skip, skip + limit) };
  }

  /** 首頁的熱門借閱，平台只給前 48 名。 */
  async hotBooks(limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/hotbooks?lendableOnly=true`;
    const home = await this.query<{ hotBooks?: RawListBook[] | null } | null>(
      `query h($id: Int!){ home { hotBooks(id:$id){ ${LIST_BOOK_FIELDS} } } }`,
      { id: 0 },
      pageUrl,
      "home",
    );
    const all = (home?.hotBooks ?? [])
      .map((book) => listedBook(book, true))
      .filter((book): book is ListedBook => book !== undefined)
      .map((book, index) => ({ rank: index + 1, ...book }));
    const items = all.slice(offset, offset + limit);
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      list_name: "熱門借閱",
      total: all.length,
      items,
      page_url: pageUrl,
      note: "平台首頁的熱門借閱，最多前 48 名。名次是平台近期的熱門順序；score 是這本書上架以來的累計借閱次數，所以不一定照 score 排。",
      ...(items.length === 0 ? { message: all.length === 0 ? "平台目前沒有熱門排行。" : "沒有更多排行。" } : {}),
    };
  }

  async newBooks(limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/newbooks`;
    const { total, books } = await this.presetList({ preset: "newbooks" }, limit, offset, pageUrl);
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      list_name: "新進電子書",
      total,
      items: books,
      page_url: pageUrl,
      note: "平台的新書清單，最多 100 本。要看可借冊數，用 id 呼叫 get_ebook_details。",
      ...(books.length === 0 ? { message: total === 0 ? "平台目前沒有新書清單。" : "沒有更多新書。" } : {}),
    };
  }

  async exhibitions(): Promise<ExhibitionsResult> {
    const pageUrl = `${ORIGIN}/exhibitions`;
    const result = await this.query<{ data?: RawExhibition[] | null } | null>(
      `query e($form: ExhibitionForm!){ exhibition(form:$form){ data { id name note exhibitionStartDate exhibitionExpireDate bookCount subTopicCount } } }`,
      { form: { pageNo: 1, pageSize: 50 } },
      pageUrl,
      "exhibition",
    );
    const exhibitions = (result?.data ?? []).filter((item) => item.id != null && item.name).map(exhibitionItem);
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      exhibitions,
      page_url: pageUrl,
      note: "電子書主題書展。sub_exhibition_count 大於 0 的書展底下還有子書展，要用子書展的 id 才查得到書。",
      ...(exhibitions.length === 0 ? { message: "平台目前沒有書展。" } : {}),
    };
  }

  async exhibitionBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/exhibitions/${encodeURIComponent(id)}`;
    const exhId = Number(id);
    const base = { source: "nlpi_ebook" as const, source_name: LABEL, list_name: `書展 ${id} 的書`, page_url: pageUrl };
    if (!Number.isSafeInteger(exhId)) {
      return { ...base, total: 0, items: [], message: `書展編號「${id}」格式不對，應該是數字。` };
    }
    const { total, books } = await this.presetList({ preset: "exhibitionBooks", exhId }, limit, offset, pageUrl);
    if (total > 0) {
      return {
        ...base,
        total,
        items: books,
        ...(books.length === 0 ? { message: "沒有更多書。" } : {}),
      };
    }
    // 上層書展本身沒有書，書都在子書展裡。
    const children = await this.query<{ data?: RawExhibition[] | null } | null>(
      `query e($form: ExhibitionForm!){ exhibition(form:$form){ data { id name bookCount subTopicCount } } }`,
      { form: { exhibitionID: exhId, pageNo: 1, pageSize: 50 } },
      pageUrl,
      "exhibition",
    );
    const subs = (children?.data ?? []).filter((item) => item.id != null && item.name);
    return {
      ...base,
      total: 0,
      items: [],
      message:
        subs.length > 0
          ? `這個書展的書放在子書展裡，請改用子書展的 id 查：${subs
              .map((item) => `${item.id} ${cleanText(item.name)}（${item.bookCount ?? "?"} 本）`)
              .join("；")}`
          : `平台查無書展 ${id}，或這個書展沒有書。`,
    };
  }

  async categories(): Promise<CategoriesResult> {
    const pageUrl = `${ORIGIN}/`;
    const topics = await this.query<RawTopic[] | null>(
      `{ topicCategories { id label children { id label children { id label } } } }`,
      {},
      pageUrl,
      "topicCategories",
    );
    const toNode = (topic: RawTopic): CategoryNode => {
      const children = (topic.children ?? []).filter((child) => child.id != null && child.label).map(toNode);
      return { id: String(topic.id), name: cleanText(topic.label), ...(children.length > 0 ? { children } : {}) };
    };
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      categories: (topics ?? []).filter((topic) => topic.id != null && topic.label).map(toNode),
      note: "大類和小類的 id 都可以拿來查書。",
    };
  }

  async categoryBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/topicbooks/${encodeURIComponent(id)}`;
    const tbId = Number(id);
    const base = { source: "nlpi_ebook" as const, source_name: LABEL, list_name: `主題分類 ${id}`, page_url: pageUrl };
    if (!Number.isSafeInteger(tbId)) {
      return { ...base, total: 0, items: [], message: `分類編號「${id}」格式不對，應該是數字。先不帶 category_id 查分類清單。` };
    }
    const { total, books } = await this.presetList({ preset: "topicbooks", tbId }, limit, offset, pageUrl);
    return {
      ...base,
      total,
      items: books,
      ...(books.length === 0 ? { message: total === 0 ? `平台查無分類 ${id}，或這個分類沒有書。` : "沒有更多書。" } : {}),
    };
  }

  async news(limit = 5): Promise<NewsResult> {
    const pageUrl = `${ORIGIN}/news`;
    const result = await this.query<{
      info?: { total?: number | null } | null;
      data?: Array<{ id?: string | null; title?: string | null; shortContent?: string | null; startTime?: string | null; endTime?: string | null }> | null;
    } | null>(
      `query n($form: NewsForm!){ news(form:$form){ info { total } data { id title shortContent startTime endTime } } }`,
      { form: { pageNo: 1, pageSize: limit } },
      pageUrl,
      "news",
    );
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      total: typeof result?.info?.total === "number" ? result.info.total : null,
      items: (result?.data ?? [])
        .filter((item) => item.title)
        .slice(0, limit)
        .map((item) => {
          const summary = clip(stripHtml(item.shortContent), 200);
          const date = isoDate(item.startTime);
          const end = isoDate(item.endTime);
          return {
            title: cleanText(item.title),
            ...(date ? { date } : {}),
            ...(end ? { end_date: end } : {}),
            ...(summary ? { summary } : {}),
            ...(item.id ? { url: `${ORIGIN}/news/${encodeURIComponent(item.id)}` } : {}),
          };
        }),
      page_url: pageUrl,
    };
  }

  async hotKeywords(limit = 10): Promise<HotKeywordsResult> {
    const home = await this.query<{ hotkeys?: Array<{ keyword?: string | null }> | null } | null>(
      `{ home { hotkeys { keyword } } }`,
      {},
      `${ORIGIN}/`,
      "home",
    );
    return {
      source: "nlpi_ebook",
      source_name: LABEL,
      keywords: (home?.hotkeys ?? [])
        .filter((item) => item.keyword)
        .slice(0, limit)
        .map((item) => ({ keyword: cleanText(item.keyword) })),
      note: "平台首頁的熱門搜尋詞，沒有次數。",
    };
  }

  async bookDetails(id: string): Promise<EbookDetailsResult> {
    const pageUrl = bookUrl(id);
    const book = await this.query<
      | (RawNlpiBook & {
          subjects?: string | null;
          extendedSubjects?: string[] | null;
          series2?: string | null;
          bookDesc?: string | null;
          authorDesc?: string | null;
          tableOfContentData?: string | null;
          statistics?: { clickCount?: number | null; borrowCount?: number | null } | null;
          yourMayAlsoLike?: Array<{ id?: string | null; title?: string | null }> | null;
          similarNewBooks?: Array<{ id?: string | null; title?: string | null }> | null;
        })
      | null
    >(
      `query b($id: String!){ book(id:$id){ id title author publisher isbn pubyear doFileTypes subjects extendedSubjects series2
        bookDesc authorDesc tableOfContentData statistics { clickCount borrowCount }
        status { canBorrow canReserve }
        authorization { reservations libraryLicenses { libraryCode libraryName formats licensedCopies availableCopies voiceEnabled } }
        yourMayAlsoLike { id title } } }`,
      { id },
      pageUrl,
      "book",
    );
    const mapped = book ? mapNlpiBook(book) : undefined;
    if (!book || !mapped) {
      return {
        platform: "nlpi_ebook",
        platform_name: LABEL,
        id,
        title: "",
        author: "",
        publisher: "",
        pub_year: "",
        isbn: "",
        subjects: [],
        formats: [],
        can_borrow_now: null,
        url: pageUrl,
        message: `${LABEL}查無書目編號 ${id}。`,
      };
    }
    const subjects = [
      ...new Set([
        ...cleanText(book.subjects)
          .split(/\s*;\s*/)
          .filter(Boolean),
        ...(book.extendedSubjects ?? []).map((subject) => cleanText(subject)).filter(Boolean),
      ]),
    ];
    const result: EbookDetailsResult = {
      platform: "nlpi_ebook",
      platform_name: LABEL,
      id: mapped.id,
      title: mapped.title,
      author: mapped.author,
      publisher: mapped.publisher,
      pub_year: mapped.pub_year,
      isbn: mapped.isbn,
      subjects,
      formats: mapped.formats,
      can_borrow_now: mapped.can_borrow_now,
      reservation_count: mapped.reservation_count,
      licenses: mapped.licenses,
      url: pageUrl,
      note: "國資圖會員都能借「全國公共圖書館(國資圖)」那一份授權；縣市授權只給該縣市的讀者。borrow_count 是上架以來的累計借閱次數。",
    };
    const series = cleanText(book.series2).replace(/[\s;]+$/, "");
    const summary = clip(stripHtml(book.bookDesc), 1500);
    const bio = clip(stripHtml(book.authorDesc), 800);
    const contents = clip(flattenToc(book.tableOfContentData), 1500);
    if (series) result.series = series;
    if (summary) result.summary = summary;
    if (bio) result.author_bio = bio;
    if (contents) result.contents = contents;
    if (typeof book.statistics?.borrowCount === "number") result.borrow_count = book.statistics.borrowCount;
    if (typeof book.statistics?.clickCount === "number") result.view_count = book.statistics.clickCount;
    const also = related(book.yourMayAlsoLike);
    if (also.length > 0) result.related_books = also;
    return result;
  }
}

function exhibitionItem(item: RawExhibition) {
  const start = isoDate(item.exhibitionStartDate);
  const end = isoDate(item.exhibitionExpireDate);
  const description = clip(stripHtml(item.note), 200);
  return {
    id: String(item.id),
    name: cleanText(item.name),
    ...(start ? { start_date: start } : {}),
    ...(end ? { end_date: end } : {}),
    ...(typeof item.bookCount === "number" ? { book_count: item.bookCount } : {}),
    ...(item.subTopicCount ? { sub_exhibition_count: item.subTopicCount } : {}),
    ...(description ? { description } : {}),
  };
}
