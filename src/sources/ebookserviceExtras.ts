import { CatalogError } from "../errors.js";
import { cleanText, pickYear } from "../format.js";
import type {
  BookListResult,
  CategoriesResult,
  CategoryNode,
  EbookDetailsResult,
  ExhibitionsResult,
  ListedBook,
  NewsResult,
  RankingPeriod,
} from "../types.js";
import type { EbookserviceSite } from "./ebookservice.js";
import { clip } from "./listing.js";

const ORIGIN = "https://www.ebookservice.tw";
const API_BASE = `${ORIGIN}/api/1.00`;
const LABEL = "台灣雲端書庫";

/** 一般 GET JSON 連線，測試時可以換成假的。 */
export interface JsonTransport {
  json<T>(url: string, pageUrl: string): Promise<T>;
}

interface Envelope<T> {
  success?: boolean;
  payload?: T | null;
  error?: { status?: number | string } | null;
}

interface RawListedBook {
  ranking?: string | number | null;
  bookId?: string | null;
  title?: string | null;
  count?: number | null;
}

interface RawCategory {
  id?: string | null;
  name?: string | null;
  nodes?: RawCategory[] | null;
}

const PERIOD_LABELS: Record<RankingPeriod, string> = {
  daily: "日排行",
  weekly: "週排行",
  monthly: "月排行",
};

/** 台灣雲端書庫的排行、新書、分類、書展、公告和書目詳情。每個館別一個。 */
export class EbookserviceDiscovery {
  private readonly site: EbookserviceSite;
  private readonly http: JsonTransport;

  constructor(site: EbookserviceSite, http: JsonTransport) {
    this.site = site;
    this.http = http;
  }

  private bookUrl(id: string): string {
    return `${ORIGIN}/${this.site.domain}/book/${encodeURIComponent(id)}`;
  }

  /** 取 payload；查無資料（status 100）時回傳 undefined。 */
  private async payload<T>(path: string, pageUrl: string): Promise<T | undefined> {
    const body = await this.http.json<Envelope<T>>(`${API_BASE}${path}`, pageUrl);
    if (body.success === true && body.payload != null) {
      return body.payload;
    }
    if (String(body.error?.status ?? "") === "100") {
      return undefined;
    }
    throw new CatalogError(
      "PARSE_ERROR",
      `${LABEL}的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。`,
      pageUrl,
    );
  }

  private listed(books: RawListedBook[] | null | undefined, withRank = false): ListedBook[] {
    return (books ?? [])
      .filter((book) => book.bookId && book.title)
      .map((book, index) => ({
        ...(withRank ? { rank: Number(book.ranking) || index + 1 } : {}),
        id: String(book.bookId),
        title: cleanText(book.title),
        ...(withRank && typeof book.count === "number" ? { score: book.count } : {}),
        url: this.bookUrl(String(book.bookId)),
      }));
  }

  async hotBooks(input: { period?: RankingPeriod; kind?: "book" | "magazine"; limit?: number; offset?: number }): Promise<BookListResult & { period: RankingPeriod }> {
    const period = input.period ?? "monthly";
    const kind = input.kind ?? "book";
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const payload = await this.payload<{ books?: RawListedBook[] | null }>(
      `/popular/web/${this.site.siteId}/${kind}/${period}`,
      pageUrl,
    );
    const all = this.listed(payload?.books, true);
    const items = all.slice(offset, offset + limit);
    return {
      source: this.site.platform,
      source_name: this.site.name,
      list_name: `${kind === "magazine" ? "雜誌" : "電子書"}熱門借閱${PERIOD_LABELS[period]}`,
      period,
      total: all.length,
      items,
      page_url: pageUrl,
      note: "score 是這段期間的借閱次數。台灣雲端書庫是計次借閱，不用排隊。",
      ...(items.length === 0 ? { message: all.length === 0 ? "平台目前沒有這份排行。" : "沒有更多排行。" } : {}),
    };
  }

  async newBooks(input: { kind?: "book" | "magazine"; limit?: number; offset?: number }): Promise<BookListResult> {
    const kind = input.kind ?? "book";
    const limit = input.limit ?? 10;
    const offset = Math.max(0, input.offset ?? 0);
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const payload = await this.payload<{ books?: RawListedBook[] | null }>(
      `/new-arrival/web/${this.site.siteId}/${kind}`,
      pageUrl,
    );
    const all = this.listed(payload?.books);
    const items = all.slice(offset, offset + limit);
    return {
      source: this.site.platform,
      source_name: this.site.name,
      list_name: kind === "magazine" ? "最新一期雜誌" : "新進電子書",
      total: all.length,
      items,
      page_url: pageUrl,
      note: "平台的新書清單，最新的排前面，最多 100 筆。清單只有書名，作者和出版者要用 id 呼叫 get_ebook_details。",
      ...(items.length === 0 ? { message: all.length === 0 ? "平台目前沒有新書清單。" : "沒有更多新書。" } : {}),
    };
  }

  async categories(): Promise<CategoriesResult> {
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const payload = await this.payload<{ book?: RawCategory[] | null; magazine?: RawCategory[] | null }>(
      `/categories/web/${this.site.siteId}`,
      pageUrl,
    );
    const toNode = (category: RawCategory): CategoryNode => {
      const children = (category.nodes ?? []).filter((node) => node.id && node.name).map(toNode);
      return { id: String(category.id), name: cleanText(category.name), ...(children.length > 0 ? { children } : {}) };
    };
    const books = (payload?.book ?? []).filter((node) => node.id && node.name).map(toNode);
    const magazines = (payload?.magazine ?? []).filter((node) => node.id && node.name).map(toNode);
    return {
      source: this.site.platform,
      source_name: this.site.name,
      categories: [
        { id: "book", name: "電子書", children: books },
        { id: "magazine", name: "雜誌", children: magazines },
      ],
      note: "大類和小類的 id 都可以拿來查書（book、magazine 這兩個最上層不行）。雜誌的小類就是一種雜誌，查它會列出各期，最新的排前面。",
    };
  }

  async categoryBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const base = { source: this.site.platform, source_name: this.site.name, list_name: `分類 ${id}`, page_url: pageUrl };
    if (!/^TCL\d+$/.test(id)) {
      return { ...base, total: 0, items: [], message: `分類編號「${id}」格式不對，應該像 TCL9。先不帶 category_id 查分類清單。` };
    }
    const size = Math.min(200, offset + limit);
    const payload = await this.payload<{ books?: RawListedBook[] | null; total?: number | null }>(
      `/category-books/web/${this.site.siteId}/${id}/${size}/1`,
      pageUrl,
    );
    const all = this.listed(payload?.books);
    const total = typeof payload?.total === "number" ? payload.total : all.length;
    const items = all.slice(offset, offset + limit);
    return {
      ...base,
      total,
      items,
      note: "清單只有書名，作者和出版者要用 id 呼叫 get_ebook_details。",
      ...(items.length === 0 ? { message: total === 0 ? `平台查無分類 ${id}，或這個分類沒有書。` : "沒有更多書。" } : {}),
    };
  }

  async exhibitions(): Promise<ExhibitionsResult> {
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const payload = await this.payload<{ themes?: Array<{ id?: number | string | null; title?: string | null; intro?: string | null }> | null }>(
      "/exhibition-themes/web",
      pageUrl,
    );
    const exhibitions = (payload?.themes ?? [])
      .filter((theme) => theme.id != null && theme.title)
      .map((theme) => {
        const description = clip(cleanText(theme.intro), 200);
        return { id: String(theme.id), name: cleanText(theme.title), ...(description ? { description } : {}) };
      });
    return {
      source: this.site.platform,
      source_name: this.site.name,
      exhibitions,
      page_url: pageUrl,
      note: "台灣雲端書庫各館共用的主題書單，例如好書獎、閱讀節書單。書單裡的書不一定每個館都有，借之前用 get_ebook_details 確認。",
      ...(exhibitions.length === 0 ? { message: "平台目前沒有書展。" } : {}),
    };
  }

  async exhibitionBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const base = { source: this.site.platform, source_name: this.site.name, list_name: `書展 ${id} 的書`, page_url: pageUrl };
    if (!/^\d+$/.test(id)) {
      return { ...base, total: 0, items: [], message: `書展編號「${id}」格式不對，應該是數字。` };
    }
    let payload: { books?: RawListedBook[] | null } | undefined;
    try {
      payload = await this.payload<{ books?: RawListedBook[] | null }>(`/theme-books/web/${id}`, pageUrl);
    } catch (error) {
      // 不存在的書展編號會回 503「系統更新中」。
      if (error instanceof CatalogError && error.code === "HTTP_ERROR" && /503/.test(error.message)) {
        return { ...base, total: 0, items: [], message: `平台查無書展 ${id}。` };
      }
      throw error;
    }
    const all = this.listed(payload?.books);
    const items = all.slice(offset, offset + limit);
    return {
      ...base,
      total: all.length,
      items,
      note: "書單各館共用，不一定每本這個館都有，借之前用 get_ebook_details 確認。",
      ...(items.length === 0 ? { message: all.length === 0 ? `書展 ${id} 沒有書。` : "沒有更多書。" } : {}),
    };
  }

  async news(limit = 5): Promise<NewsResult> {
    const pageUrl = `${ORIGIN}/${this.site.domain}/`;
    const payload = await this.payload<{
      news?: Array<{ subject?: string | null; content?: string | null; contentType?: string | null }> | null;
    }>(`/news/web/${this.site.siteId}`, pageUrl);
    const news = payload?.news ?? [];
    return {
      source: this.site.platform,
      source_name: this.site.name,
      total: news.length,
      items: news
        .filter((item) => item.subject)
        .slice(0, limit)
        .map((item) => {
          const content = cleanText(item.content);
          const isLink = /^https?:\/\//.test(content);
          return {
            title: cleanText(item.subject),
            ...(isLink ? { url: content } : content ? { summary: clip(content, 200) } : {}),
          };
        }),
      page_url: pageUrl,
    };
  }

  async bookDetails(id: string): Promise<EbookDetailsResult> {
    const pageUrl = this.bookUrl(id);
    const book = await this.payload<{
      bookId?: string | null;
      bookTitle?: string | null;
      articleAuthor?: string | null;
      pictureAuthor?: string | null;
      translator?: string | null;
      publishDate?: string | null;
      isbn?: string | null;
      eisbn?: string | null;
      pageLayout?: string | null;
      intro?: string | null;
      toc?: string | null;
      hasAudio?: boolean | null;
      publisher?: string | null;
      series?: string | null;
      categories?: Array<{ parent?: string | null; child?: string | null }> | null;
      rentable?: boolean | null;
    }>(`/book/web/${this.site.siteId}/${encodeURIComponent(id)}`, pageUrl);
    if (!book?.bookTitle) {
      return {
        platform: this.site.platform,
        platform_name: this.site.name,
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
        message: `${this.site.name}沒有這本書（書目編號 ${id}）。台灣雲端書庫各館的書不同，這本可能只在別的館。`,
      };
    }
    const authors = [book.articleAuthor, book.pictureAuthor].map((name) => cleanText(name)).filter(Boolean);
    const subjects = [
      ...new Set(
        (book.categories ?? []).flatMap((category) =>
          [category.parent, category.child].map((name) => cleanText(name)).filter(Boolean),
        ),
      ),
    ];
    const formats = [
      book.pageLayout === "prePaginated" ? "固定版面" : book.pageLayout === "reflowable" ? "流動版面" : "",
      book.hasAudio ? "有聲" : "",
    ].filter(Boolean);
    const result: EbookDetailsResult = {
      platform: this.site.platform,
      platform_name: this.site.name,
      id: String(book.bookId ?? id),
      title: cleanText(book.bookTitle),
      author: authors.join("、"),
      publisher: cleanText(book.publisher),
      pub_year: pickYear(book.publishDate),
      isbn: cleanText(book.isbn) || cleanText(book.eisbn),
      subjects,
      formats,
      can_borrow_now: typeof book.rentable === "boolean" ? book.rentable : null,
      url: pageUrl,
      note: this.site.note,
    };
    const translator = cleanText(book.translator);
    const series = cleanText(book.series);
    const summary = clip(cleanText(book.intro), 1500);
    const contents = clip((book.toc ?? "").replace(/　/g, " ").replace(/\n{2,}/g, "\n").trim(), 1500);
    if (translator) result.translator = translator;
    if (series) result.series = series;
    if (summary) result.summary = summary;
    if (contents) result.contents = contents;
    return result;
  }
}
