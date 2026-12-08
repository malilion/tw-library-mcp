import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalog } from "../src/catalog.ts";
import { CatalogError } from "../src/errors.ts";
import { Discovery } from "../src/discover.ts";
import { EBOOKSERVICE_SITES } from "../src/sources/ebookservice.ts";
import { EbookserviceDiscovery } from "../src/sources/ebookserviceExtras.ts";
import { clip, isoDate, stripHtml, yearMonth } from "../src/sources/listing.ts";
import type { RawNlpiSearchResponse } from "../src/sources/nlpiEbook.ts";
import { NlpiEbookDiscovery, flattenToc } from "../src/sources/nlpiEbookExtras.ts";
import type { RawIpacResponse } from "../src/sources/nlpiIpac.ts";
import { NlpiDiscovery } from "../src/sources/nlpiIpacExtras.ts";
import { NtpcDiscovery, type NtpcApi } from "../src/sources/ntpcExtras.ts";
import { TaiwanEbookDiscovery, parseTaiwanEbookDetail } from "../src/sources/taiwanEbookExtras.ts";

function kv(record: Record<string, string>) {
  return { ref: Object.entries(record).map(([key, value]) => ({ key, value })) };
}

function ntpcApi(overrides: Partial<NtpcApi> & { calls?: Array<{ path: string; body: unknown }> } = {}): NtpcApi {
  const calls = overrides.calls ?? [];
  return {
    async call<T>(_method: "GET" | "POST", path: string, body: unknown): Promise<T> {
      calls.push({ path, body });
      if (path === "/findPhysicalLocationAndPostalCode") {
        return {
          returnItems: {
            items: [
              { locationId: "35", locationCode: "TA", locationName: "板橋分館[重建閉館]", postalCode: "220" },
              { locationId: "36", locationCode: "TB", locationName: "總館", postalCode: "220" },
            ],
          },
        } as T;
      }
      if (path === "/NewBookSearchPageRecordsWithSort") {
        const month = (body as { month: string }).month;
        return {
          newBookSearchPageRecordsWithSort:
            month === "12"
              ? { count: "0", listNewBook: [], statusCode: "90" }
              : {
                  count: "2",
                  listNewBook: [
                    {
                      bibId: "1227077",
                      title: "三國爭霸帥翻天. 1 / ",
                      author: ["羅貫中, 1330-1400"],
                      publisher: "野人文化股份有限公司, ;遠足文化, ",
                      publishYear: ["2026"],
                      isbn: ["9786267880456"],
                    },
                    { bibId: "", title: "沒有編號" },
                  ],
                },
        } as T;
      }
      if (path.startsWith("/apiGateway/jsonNtclCategorization/app")) {
        return {
          pageUtil: { rowCount: 34 },
          item: [
            {
              title: "【三重五常分館】公共安全檢查改善工程公告",
              description: "<p>12月14日<strong>施工</strong>&nbsp;敬請見諒</p>",
              link: "https://www.library.ntpc.gov.tw//singlehtml/Info?cntId=abc",
              pubDate: "Tue, 08 Dec 2026 01:44:44 GMT",
            },
          ],
        } as T;
      }
      if (path.startsWith("/NewWebPac/getTopHotKeywords")) {
        return { hotKeywords: { hotKeywords: [{ keyword: "名偵探柯南", count: 25201 }, { keyword: "小妖怪", count: 22254 }] } } as T;
      }
      throw new Error(`unexpected ${path}`);
    },
    async bibliographic() {
      return {
        bibliographic: {
          title: "哈利波特之母",
          briefBib: {
            record: [
              { caption: "書名", value: "哈利波特之母 : J.K.羅琳 / " },
              { caption: "ISBN", value: "9786269655038(平裝) :  NT$340" },
              { caption: "作者", value: "管家琪, 1960-" },
              { caption: "版本", value: "初版" },
              { caption: "出版者", value: "大好文化企業社, " },
              { caption: "出版年", value: "2022.10" },
              { caption: "面頁冊數", value: "263面 : 圖 ; 21公分" },
              { caption: "提要註", value: "英國當代作家J. K. 羅琳, 是一位非常傳奇的作家." },
              { caption: "標題", value: "傳記" },
              { caption: "標題", value: "作家" },
            ],
          },
        },
      };
    },
    async bookList() {
      return {
        bookList: { resultList: [{ itemAmount: 35, shelfAmount: 1, borrowAmount: 28, reserveAmount: 31, rankAmount: 342 }] },
      };
    },
    ...overrides,
  };
}

describe("新北市立圖書館：新書、公告、分館和詳情", () => {
  it("falls back to last month when this month has no new books", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const discovery = new NtpcDiscovery(ntpcApi({ calls }));
    const result = await discovery.newBooks({ limit: 5 }, new Date("2026-12-08T03:00:00Z"));
    const months = calls.filter((call) => call.path === "/NewBookSearchPageRecordsWithSort").map((call) => (call.body as { month: string }).month);
    assert.deepEqual(months, ["12", "11"]);
    assert.equal(result.list_name, "2026 年 11 月新書通報");
    assert.equal(result.total, 2);
    assert.deepEqual(result.items[0], {
      id: "1227077",
      title: "三國爭霸帥翻天. 1",
      url: "https://webpac.ntpclib.gov.tw/Miracle_rwd/content?mId=1227077",
      author: "羅貫中, 1330-1400",
      publisher: "野人文化股份有限公司",
      pub_year: "2026",
      isbn: "9786267880456",
    });
  });

  it("filters new books by branch and explains unknown branches", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const discovery = new NtpcDiscovery(ntpcApi({ calls }));
    const result = await discovery.newBooks({ month: "2026-11", branch: "總館" });
    const body = calls.find((call) => call.path === "/NewBookSearchPageRecordsWithSort")?.body as { locationId: string };
    assert.equal(body.locationId, "36");
    assert.match(result.list_name, /總館/);

    const missing = await discovery.newBooks({ month: "2026-11", branch: "火星" });
    assert.equal(missing.items.length, 0);
    assert.match(missing.message ?? "", /list_branches/);
  });

  it("lists branches and marks closed ones", async () => {
    const result = await new NtpcDiscovery(ntpcApi()).branches();
    assert.deepEqual(result.branches[0], { id: "35", code: "TA", name: "板橋分館[重建閉館]", postal_code: "220", closed: true });
    assert.equal(result.branches[1].closed, undefined);
  });

  it("strips HTML from announcements and fixes double slashes", async () => {
    const result = await new NtpcDiscovery(ntpcApi()).news(5);
    assert.equal(result.total, 34);
    assert.deepEqual(result.items[0], {
      title: "【三重五常分館】公共安全檢查改善工程公告",
      date: "2026-12-08",
      summary: "12月14日 施工 敬請見諒",
      url: "https://www.library.ntpc.gov.tw/singlehtml/Info?cntId=abc",
    });
  });

  it("reads the brief record and the holds queue", async () => {
    const result = await new NtpcDiscovery(ntpcApi()).bookDetails("1110355");
    assert.equal(result.title, "哈利波特之母 : J.K.羅琳");
    assert.equal(result.isbn, "9786269655038");
    assert.equal(result.publisher, "大好文化企業社");
    assert.equal(result.pub_year, "2022");
    assert.deepEqual(result.subjects, ["傳記", "作家"]);
    assert.equal(result.summary, "英國當代作家J. K. 羅琳, 是一位非常傳奇的作家.");
    assert.equal(result.total_copies, 35);
    assert.equal(result.on_loan_copies, 28);
    // rankAmount 是預約人數；reserveAmount 是可預約冊數，不能拿來當預約人數。
    assert.equal(result.reservation_count, 342);
  });

  it("reports a missing record without throwing", async () => {
    const api = ntpcApi({
      async bibliographic() {
        return { bibliographic: { statusCode: 1 } };
      },
    });
    const result = await new NtpcDiscovery(api).bookDetails("1");
    assert.equal(result.title, "");
    assert.match(result.message ?? "", /查無書目編號 1/);
  });

  it("returns hot keywords with counts", async () => {
    const result = await new NtpcDiscovery(ntpcApi()).hotKeywords(1);
    assert.deepEqual(result.keywords, [{ keyword: "名偵探柯南", count: 25201 }]);
  });

  it("fills search results with the holds queue instead of reservable copies", async () => {
    const api = ntpcApi();
    const catalog = new Catalog({
      async search() {
        return { serach: { statusCode: 0, total: 1, bookinfo: [{ mId: 7, title: "原子習慣", itemCount: 35, onshelfItemCount: 1, reserveAmount: 31 }] } };
      },
      bibliographic: api.bibliographic as never,
      bookList: api.bookList as never,
    });
    const result = await catalog.searchBooks({ keyword: "原子習慣" });
    assert.equal(result.items[0].reservation_count, 342);
  });
});

describe("國資圖紙本：新書、書展、公告和詳情", () => {
  it("asks for the month in newarrivals and falls back when empty", async () => {
    const seen: unknown[] = [];
    const discovery = new NlpiDiscovery({
      async graphql(_query: string, variables: unknown): Promise<RawIpacResponse> {
        seen.push(variables);
        const month = (variables as { f: { filterValue: string[] } }).f.filterValue[1];
        const rows = month === "202612" ? [] : [kv({ sid: "836720", title: "#我的100天ChatGPT挑戰", author: "大塚亞美著", pubyear2: "2026", isbn: "9786269302529" })];
        return { data: { newarrivals: { info: { total: rows.length }, list: { values: rows } } } };
      },
    });
    const result = await discovery.newBooks({}, new Date("2026-12-01T00:00:00Z"));
    assert.deepEqual(
      seen.map((entry) => (entry as { f: { filterValue: string[] } }).f.filterValue),
      [
        ["webpac.dataType.book", "202612"],
        ["webpac.dataType.book", "202611"],
      ],
    );
    assert.equal(result.items[0].id, "836720");
    assert.equal(result.items[0].pub_year, "2026");
  });

  it("combines detail, copy counts and shelf neighbours", async () => {
    const discovery = new NlpiDiscovery({
      async graphql(query: string): Promise<RawIpacResponse> {
        if (query.includes("getBookDetail")) {
          return {
            data: {
              getBookDetail: {
                values: [
                  { key: "bookdesc", value: "<p>東野圭吾：我希望讀者…</p>" },
                  { key: "authordesc", value: "東野圭吾1958年生於日本大阪市" },
                  { key: "bookImg", value: "https://example.com/cover.jpg" },
                ],
                view: {
                  list: {
                    values: [
                      kv({
                        title: "解憂雜貨店",
                        author2: "東野圭吾 ; 王蘊潔",
                        imprint: "臺北市 :皇冠文化,2020[民109]",
                        a_isbn: "9789573335535(精裝) :",
                        subject: "日本小說",
                        note: "譯自 : ナミヤ雑貨店の奇蹟",
                        description: "347面 ;22公分",
                        edition: " ",
                      }),
                    ],
                  },
                },
              },
            },
          };
        }
        if (query.includes("getHoldInfo")) {
          return { data: { getHoldInfo: { data: '{"books":2,"onshelf":1,"titlereserve":3}' } } };
        }
        return {
          data: {
            getNearbyByMarcId: {
              list: { values: [kv({ sid: "745195", title: "解憂雜貨店" }), kv({ sid: "2283", title: "麒麟之翼", author: "東野圭吾著" })] },
            },
          },
        };
      },
    });
    const result = await discovery.bookDetails("745195");
    assert.equal(result.title, "解憂雜貨店");
    assert.equal(result.pub_year, "2020");
    assert.equal(result.isbn, "9789573335535");
    assert.equal(result.summary, "東野圭吾：我希望讀者…");
    assert.equal(result.author_bio, "東野圭吾1958年生於日本大阪市");
    assert.equal(result.edition, undefined);
    assert.equal(result.total_copies, 2);
    assert.equal(result.available_copies, 1);
    assert.equal(result.reservation_count, 3);
    assert.deepEqual(result.related_books, [{ id: "2283", title: "麒麟之翼", author: "東野圭吾著" }]);
  });

  it("sorts announcements by date, newest first", async () => {
    const discovery = new NlpiDiscovery({
      async graphql(): Promise<RawIpacResponse> {
        return {
          data: {
            getNewsData: {
              newsItem: [
                { news: { id: "33", title: "舊公告", begindate: "2025/04/21" }, keepsite: { name: "總館" } },
                { news: { id: "34", title: "系統維護", begindate: "2026/11/07", enddate: "2026/11/09" }, keepsite: { name: "總館" } },
              ],
            },
          },
        };
      },
    });
    const result = await discovery.news(5);
    assert.equal(result.items[0].title, "系統維護");
    assert.equal(result.items[0].date, "2026-11-07");
    assert.equal(result.items[0].url, "https://ipac.nlpi.edu.tw/news/newsDetail?id=34");
  });
});

describe("國資圖電子書：排行、書展、分類和詳情", () => {
  function transport(handler: (query: string, variables: unknown) => unknown) {
    return {
      async graphql(query: string, variables: unknown): Promise<RawNlpiSearchResponse> {
        return handler(query, variables) as RawNlpiSearchResponse;
      },
    };
  }

  it("lists sub-exhibitions when a parent exhibition has no books itself", async () => {
    const discovery = new NlpiEbookDiscovery(
      transport((query) =>
        query.includes("search(")
          ? { data: { search: { info: { total: 0 }, data: [] } } }
          : { data: { exhibition: { data: [{ id: 191, name: "國美館｜陳貺怡館長精選好書", bookCount: 14 }] } } },
      ),
    );
    const result = await discovery.exhibitionBooks("198");
    assert.equal(result.items.length, 0);
    assert.match(result.message ?? "", /191 國美館｜陳貺怡館長精選好書（14 本）/);
  });

  it("pages presets with 48 books a page", async () => {
    const seen: unknown[] = [];
    const books = Array.from({ length: 48 }, (_, index) => ({ id: String(index + 1), title: `書 ${index + 1}` }));
    const discovery = new NlpiEbookDiscovery(
      transport((_query, variables) => {
        seen.push(variables);
        const pageNo = (variables as { form: { pageNo: number } }).form.pageNo;
        return { data: { search: { info: { total: 100 }, data: pageNo === 1 ? books : [{ id: "49", title: "書 49" }] } } };
      }),
    );
    const result = await discovery.newBooks(3, 46);
    assert.deepEqual(
      seen.map((entry) => (entry as { form: { pageNo: number; pageSize: number } }).form),
      [
        { preset: "newbooks", pageNo: 1, pageSize: 48 },
        { preset: "newbooks", pageNo: 2, pageSize: 48 },
      ],
    );
    assert.deepEqual(
      result.items.map((item) => item.id),
      ["47", "48", "49"],
    );
  });

  it("flattens the table of contents to two levels", () => {
    const toc = JSON.stringify([
      { label: "第一章 薪水凍漲", level: 1, children: [{ label: "1-1 存錢", level: 2, children: [{ label: "太深", level: 3 }] }] },
      { label: "第二章", level: 1, children: [] },
    ]);
    assert.equal(flattenToc(toc), "第一章 薪水凍漲\n  1-1 存錢\n第二章");
    assert.equal(flattenToc("not json"), "");
  });

  it("builds book details with licences, statistics and related books", async () => {
    const discovery = new NlpiEbookDiscovery(
      transport(() => ({
        data: {
          book: {
            id: "44932",
            title: "我畢業五年, 用ETF賺到400萬",
            author: "PG財經筆記著",
            subjects: "投資 ; 基金",
            extendedSubjects: ["股票投資", "投資"],
            bookDesc: "第一段<br>第二段",
            statistics: { clickCount: 15833, borrowCount: 730 },
            status: { canBorrow: true },
            authorization: {
              reservations: 0,
              libraryLicenses: [
                { libraryCode: "376583200E", libraryName: "新竹市", licensedCopies: 1, availableCopies: 1 },
                { libraryCode: "A09110000E", libraryName: "全國公共圖書館(國資圖)", licensedCopies: 8, availableCopies: 5 },
              ],
            },
            yourMayAlsoLike: [{ id: "59891", title: "私募爽賺時代" }],
          },
        },
      })),
    );
    const result = await discovery.bookDetails("44932");
    assert.deepEqual(result.subjects, ["投資", "基金", "股票投資"]);
    assert.equal(result.summary, "第一段 第二段");
    assert.equal(result.borrow_count, 730);
    assert.equal(result.licenses?.[0].library, "全國公共圖書館(國資圖)");
    assert.deepEqual(result.related_books, [{ id: "59891", title: "私募爽賺時代" }]);
  });

  it("reports an unknown book", async () => {
    const discovery = new NlpiEbookDiscovery(transport(() => ({ data: { book: null } })));
    const result = await discovery.bookDetails("0");
    assert.match(result.message ?? "", /查無書目編號 0/);
  });
});

describe("台灣雲端書庫：排行、分類、書展和詳情", () => {
  const site = EBOOKSERVICE_SITES[0];

  it("ranks popular books with borrow counts", async () => {
    const urls: string[] = [];
    const discovery = new EbookserviceDiscovery(site, {
      async json<T>(url: string): Promise<T> {
        urls.push(url);
        return { success: true, payload: { books: [{ ranking: "1", bookId: "b1", title: "精準表達", count: 21 }] } } as T;
      },
    });
    const result = await discovery.hotBooks({ period: "weekly", kind: "magazine" });
    assert.equal(urls[0], "https://www.ebookservice.tw/api/1.00/popular/web/nt/magazine/weekly");
    assert.deepEqual(result.items[0], { rank: 1, id: "b1", title: "精準表達", score: 21, url: "https://www.ebookservice.tw/nt/book/b1" });
  });

  it("validates category ids and pages category books", async () => {
    const urls: string[] = [];
    const discovery = new EbookserviceDiscovery(site, {
      async json<T>(url: string): Promise<T> {
        urls.push(url);
        return { success: true, payload: { total: 596, books: [{ bookId: "a", title: "今周刊第1563期" }, { bookId: "b", title: "今周刊第1562期" }] } } as T;
      },
    });
    const bad = await discovery.categoryBooks("文學");
    assert.match(bad.message ?? "", /TCL9/);
    assert.equal(urls.length, 0);
    const result = await discovery.categoryBooks("TCL439", 1, 1);
    assert.equal(urls[0], "https://www.ebookservice.tw/api/1.00/category-books/web/nt/TCL439/2/1");
    assert.equal(result.total, 596);
    assert.deepEqual(result.items.map((item) => item.title), ["今周刊第1562期"]);
  });

  it("says when the library does not have a book", async () => {
    const discovery = new EbookserviceDiscovery(EBOOKSERVICE_SITES[1], {
      async json<T>(): Promise<T> {
        return { success: false, error: { status: 100 } } as T;
      },
    });
    const result = await discovery.bookDetails("x");
    assert.equal(result.title, "");
    assert.match(result.message ?? "", /沒有這本書/);
  });

  it("treats a 503 for an unknown exhibition as not found", async () => {
    const discovery = new EbookserviceDiscovery(site, {
      async json<T>(_url: string, pageUrl: string): Promise<T> {
        throw new CatalogError("HTTP_ERROR", "台灣雲端書庫回傳 HTTP 503，服務暫時無法使用。", pageUrl);
      },
    });
    const result = await discovery.exhibitionBooks("9999");
    assert.equal(result.message, "平台查無書展 9999。");
  });

  it("maps book details", async () => {
    const discovery = new EbookserviceDiscovery(site, {
      async json<T>(): Promise<T> {
        return {
          success: true,
          payload: {
            bookId: "b1",
            bookTitle: "有想法卻說不到位？",
            articleAuthor: "荒木俊哉",
            translator: "許展寧",
            publishDate: "2026-08-27T00:00:00.000Z",
            isbn: "9786264314107",
            pageLayout: "prePaginated",
            intro: "＼日本熱銷／\n每天3分鐘",
            toc: "第1章　表達\n\n01. 關鍵",
            publisher: "采實文化",
            series: "翻轉學",
            categories: [{ parent: "商業理財", child: "職場生涯" }],
            rentable: true,
          },
        } as T;
      },
    });
    const result = await discovery.bookDetails("b1");
    assert.equal(result.pub_year, "2026");
    assert.deepEqual(result.subjects, ["商業理財", "職場生涯"]);
    assert.deepEqual(result.formats, ["固定版面"]);
    assert.equal(result.contents, "第1章 表達\n01. 關鍵");
    assert.equal(result.can_borrow_now, true);
  });
});

describe("臺灣華文電子書庫：分類和詳情", () => {
  const detailHtml = `
    <footer><h2>聯絡我們</h2></footer>
    <h2>
      2013設計戰國策
      <a class="ui inline teal label" href="#inline_report">問題回報</a>
    </h2>
    <div class="col"><h4>作　　者:</h4></div>
    <div class="col">教育部高教司主辦</div>
    <div class="col"><h4>出　版　地:</h4></div>
    <div class="col">臺北市</div>
    <div class="col"><h4>出　版　者: </h4></div>
    <div class="col">教育部</div>
    <div class="col"><h4>出　版　年:</h4></div>
    <div class="col">2013</div>
    <div class="col"><h4>版　　次:</h4></div>
    <div class="col">不詳</div>
    <div class="col"><h4>國際書號:</h4></div>
    <div class="col">9789860365115</div>
    <div class="col"><h4>典藏機構:</h4></div>
    <div class="col">國家圖書館</div>
    <h2>推薦圖書:</h2>
    <a href="https://taiwanebook.ncl.edu.tw/zh-tw/book/PTHS-003825"><img alt="唐石經考正"></a>`;

  it("parses the labelled fields and skips 不詳", () => {
    const parsed = parseTaiwanEbookDetail(detailHtml);
    assert.equal(parsed.title, "2013設計戰國策");
    assert.equal(parsed.fields["作者"], "教育部高教司主辦");
    assert.equal(parsed.fields["版次"], undefined);
    assert.deepEqual(parsed.related, [{ id: "PTHS-003825", title: "唐石經考正" }]);
  });

  it("builds details from the page", async () => {
    const discovery = new TaiwanEbookDiscovery({
      async page() {
        return detailHtml;
      },
    });
    const result = await discovery.bookDetails("NCL-9910002020");
    assert.equal(result.publisher, "臺北市：教育部");
    assert.equal(result.isbn, "9789860365115");
    assert.equal(result.holding_institution, "國家圖書館");
  });

  it("encodes time slugs and rejects unknown categories", async () => {
    const urls: string[] = [];
    const discovery = new TaiwanEbookDiscovery({
      async page(url: string) {
        urls.push(url);
        return "<div>總共 4258 筆</div>";
      },
    });
    const unknown = await discovery.categoryBooks("mars");
    assert.match(unknown.message ?? "", /沒有「mars」/);
    await discovery.categoryBooks("1951+", 2, 0);
    assert.equal(urls[0], "https://taiwanebook.ncl.edu.tw/zh-tw/time/1951%2B/maintitle/asc/grid?page=1");
  });
});

describe("Discovery 彙整", () => {
  it("keeps other sources when one fails", async () => {
    const failing = async (): Promise<never> => {
      throw new CatalogError("NETWORK_TIMEOUT", "逾時", "https://example.com/");
    };
    const discovery = new Discovery({
      ntpc: ntpcApi(),
      nlpi: { graphql: failing },
      nlpiEbook: { graphql: failing },
      ebookservice: { json: failing },
      taiwanEbook: { page: failing },
    });
    const results = await discovery.hotKeywords(["ntpc", "nlpi"], 2);
    assert.equal(results[0].keywords.length, 2);
    assert.equal(results[1].error?.code, "NETWORK_TIMEOUT");
  });

  it("explains that NTPC has no public ranking", async () => {
    const discovery = new Discovery({
      ntpc: ntpcApi(),
      nlpi: { graphql: async () => ({}) },
      nlpiEbook: { graphql: async () => ({}) },
      ebookservice: { json: async <T>() => ({}) as T },
      taiwanEbook: { page: async () => "" },
    });
    const result = await discovery.hotBooks({ source: "ntpc" });
    assert.equal(result.items.length, 0);
    assert.match(result.message ?? "", /沒有公開的借閱排行/);
  });
});

describe("清單小工具", () => {
  it("formats months in Taiwan time", () => {
    // UTC 12/31 18:00 已經是台灣的 1/1。
    assert.equal(yearMonth(new Date("2026-12-31T18:00:00Z")), "2027-01");
    assert.equal(yearMonth(new Date("2026-01-10T00:00:00Z"), -1), "2025-12");
  });

  it("cleans dates, HTML and long text", () => {
    assert.equal(isoDate("2026/1/5"), "2026-01-05");
    assert.equal(isoDate("Tue, 08 Dec 2026 20:00:00 GMT"), "2026-12-09");
    assert.equal(stripHtml("<p>a<br>b&nbsp;c</p><script>x()</script>"), "a b c");
    assert.equal(clip("abcdef", 3), "abc…");
  });
});
