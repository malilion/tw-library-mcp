import { cleanText, decodeEntities, pickYear } from "../format.js";
import type { BookListResult, CategoriesResult, EbookDetailsResult, ListedBook, RelatedBook } from "../types.js";
import { LABEL, ORIGIN, PAGE_SIZE, parseTaiwanEbookPage, type TaiwanEbookTransport } from "./taiwanEbook.js";

/** 網站的分類、專集和年代。id 就是網址裡的代號。 */
const CATEGORIES = [
  {
    id: "category",
    name: "分類",
    children: [
      ["generalities", "總類"],
      ["philosophy-and-religion", "哲學宗教"],
      ["sciences-and-engineering", "自然科學與工程"],
      ["agriculture", "農業"],
      ["medicine-and-home-economics", "醫藥家政"],
      ["economy-and-finance", "經濟財政"],
      ["education", "教育"],
      ["society", "社會"],
      ["politics,-law-&-military", "政治法律軍事"],
      ["history-and-geography", "歷史地理"],
      ["linguistics-and-literature", "語言文學"],
      ["arts", "藝術"],
    ],
  },
  {
    id: "collection",
    name: "專集",
    children: [
      ["1000-books-by-100-people", "百人千書"],
      ["government-publications", "政府出版品"],
    ],
  },
  {
    id: "time",
    name: "出版年代",
    children: [
      ["-1910", "1910 年以前"],
      ["1911-1920", "1911–1920"],
      ["1921-1930", "1921–1930"],
      ["1931-1940", "1931–1940"],
      ["1941-1950", "1941–1950"],
      ["1951+", "1951 年以後"],
      ["Other", "其他"],
    ],
  },
] as const;

function groupOf(id: string): "category" | "collection" | "time" | undefined {
  for (const group of CATEGORIES) {
    if (group.children.some(([slug]) => slug === id)) {
      return group.id;
    }
  }
  return undefined;
}

function plain(html: string): string {
  return cleanText(decodeEntities(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")));
}

/** 書目頁的「標籤: 值」欄位。標籤裡的全形空白會拿掉，例如「作　　者」變成「作者」。 */
export function parseTaiwanEbookDetail(html: string): {
  title: string;
  fields: Record<string, string>;
  related: RelatedBook[];
} {
  // 書名是後面接著「問題回報」按鈕的那個 h2；頁尾的「聯絡我們」也是 h2。
  const title = plain(html.match(/<h2>\s*([^<]*?)\s*<a class="ui inline teal label"/)?.[1] ?? "");
  const fields: Record<string, string> = {};
  for (const match of html.matchAll(/<h4>\s*([^<:]+?)\s*:\s*<\/h4>\s*<\/div>\s*<div[^>]*>([\s\S]*?)<\/div>/g)) {
    const label = match[1].replace(/[\s　]/g, "");
    const value = plain(match[2]);
    if (label && value && value !== "不詳") {
      fields[label] = value;
    }
  }
  const related: RelatedBook[] = [];
  const tail = html.split("推薦圖書")[1] ?? "";
  for (const match of tail.matchAll(/href="[^"]*\/zh-tw\/book\/([^"/]+)"[\s\S]*?alt="([^"]*)"/g)) {
    const id = match[1];
    const name = plain(match[2]);
    if (id && name && !related.some((book) => book.id === id)) {
      related.push({ id, title: name });
    }
  }
  return { title, fields, related: related.slice(0, 5) };
}

/** 國家圖書館臺灣華文電子書庫的分類瀏覽和書目詳情。 */
export class TaiwanEbookDiscovery {
  private readonly transport: TaiwanEbookTransport;

  constructor(transport: TaiwanEbookTransport) {
    this.transport = transport;
  }

  categories(): CategoriesResult {
    return {
      source: "taiwanebook",
      source_name: LABEL,
      categories: CATEGORIES.map((group) => ({
        id: group.id,
        name: group.name,
        children: group.children.map(([id, name]) => ({ id, name })),
      })),
      note: "用小類的 id（例如 arts、government-publications、1931-1940）查書，最上層的 category、collection、time 不行。依書名排序。",
    };
  }

  async categoryBooks(id: string, limit = 10, offset = 0): Promise<BookListResult> {
    const group = groupOf(id);
    const pageUrl = `${ORIGIN}/zh-tw/${group ?? "category"}/${encodeURIComponent(id)}/maintitle/asc/grid`;
    const base = { source: "taiwanebook" as const, source_name: LABEL, list_name: `分類 ${id}`, page_url: pageUrl };
    if (!group) {
      return { ...base, total: 0, items: [], message: `沒有「${id}」這個分類。先不帶 category_id 查分類清單。` };
    }
    const firstPage = Math.floor(offset / PAGE_SIZE) + 1;
    const lastPage = Math.floor((offset + limit - 1) / PAGE_SIZE) + 1;
    const books: ListedBook[] = [];
    let total = 0;
    for (let pageNo = firstPage; pageNo <= lastPage; pageNo += 1) {
      const parsed = parseTaiwanEbookPage(await this.transport.page(`${pageUrl}?page=${pageNo}`, pageUrl));
      total = Math.max(total, parsed.total);
      books.push(
        ...parsed.items.map((item) => ({
          id: item.id,
          title: item.title,
          ...(item.author ? { author: item.author } : {}),
          ...(item.publisher ? { publisher: item.publisher } : {}),
          ...(item.pub_year ? { pub_year: item.pub_year } : {}),
          url: item.url,
        })),
      );
      if (parsed.items.length < PAGE_SIZE) {
        break;
      }
    }
    const skip = offset - (firstPage - 1) * PAGE_SIZE;
    const items = books.slice(skip, skip + limit);
    return {
      ...base,
      total,
      items,
      note: "免費線上閱讀，不用登入、不用借。",
      ...(items.length === 0 ? { message: total === 0 ? `分類 ${id} 沒有書。` : "沒有更多書。" } : {}),
    };
  }

  async bookDetails(id: string): Promise<EbookDetailsResult> {
    const pageUrl = `${ORIGIN}/zh-tw/book/${encodeURIComponent(id)}`;
    const base = {
      platform: "taiwanebook" as const,
      platform_name: LABEL,
      id,
      url: pageUrl,
    };
    if (!/^[\w.-]+$/.test(id)) {
      return {
        ...base,
        title: "",
        author: "",
        publisher: "",
        pub_year: "",
        isbn: "",
        subjects: [],
        formats: [],
        can_borrow_now: null,
        message: `書目編號「${id}」格式不對，應該像 NCL-9910002020。`,
      };
    }
    let html: string;
    try {
      html = await this.transport.page(pageUrl, pageUrl);
    } catch (error) {
      if (error instanceof Error && /HTTP 404/.test(error.message)) {
        html = "";
      } else {
        throw error;
      }
    }
    const parsed = parseTaiwanEbookDetail(html);
    if (!parsed.title) {
      return {
        ...base,
        title: "",
        author: "",
        publisher: "",
        pub_year: "",
        isbn: "",
        subjects: [],
        formats: [],
        can_borrow_now: null,
        message: `${LABEL}查無書目編號 ${id}。`,
      };
    }
    const fields = parsed.fields;
    const place = fields["出版地"];
    const result: EbookDetailsResult = {
      ...base,
      title: parsed.title,
      author: fields["作者"] ?? "",
      publisher: [place, fields["出版者"]].filter(Boolean).join("："),
      pub_year: pickYear(fields["出版年"]),
      isbn: (fields["國際書號"] ?? "").replace(/[^\dXx]/g, "").slice(0, 13),
      subjects: fields["類別"] ? fields["類別"].split(/\s+/).filter(Boolean) : [],
      formats: ["線上閱讀"],
      can_borrow_now: true,
      note: "免費線上閱讀，不用登入、不用借。網站沒有提供簡介和目次。",
    };
    if (fields["頁數"]) result.pages = fields["頁數"];
    if (fields["典藏機構"]) result.holding_institution = fields["典藏機構"];
    if (parsed.related.length > 0) result.related_books = parsed.related;
    return result;
  }
}
