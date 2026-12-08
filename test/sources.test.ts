import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CatalogError } from "../src/errors.ts";
import { EbookCatalog, type EbookSource } from "../src/sources/ebook.ts";
import {
  EBOOKSERVICE_SITES,
  EbookserviceSource,
  type RawEbookserviceSearch,
} from "../src/sources/ebookservice.ts";
import { NlpiEbookSource, type RawNlpiSearchResponse } from "../src/sources/nlpiEbook.ts";
import { NlpiCatalog, type RawIpacResponse } from "../src/sources/nlpiIpac.ts";
import { NlpiDiscovery } from "../src/sources/nlpiIpacExtras.ts";

function kv(record: Record<string, string>) {
  return { ref: Object.entries(record).map(([key, value]) => ({ key, value })) };
}

describe("國資圖電子書服務平台", () => {
  const book = {
    id: "39183",
    title: "原子習慣  : 細微改變帶來巨大成就的實證法則",
    author: "詹姆斯.克利爾作",
    publisher: "方智",
    isbn: "9789861755267 ; 9861755268",
    pubyear: "2019[民108]",
    doFileTypes: "PDF、EPUB",
    status: { canBorrow: false, canReserve: true },
    authorization: {
      reservations: 12,
      libraryLicenses: [
        { libraryCode: "376472400E", libraryName: "彰化縣所轄公共圖書館", licensedCopies: 3, availableCopies: 1 },
        { libraryCode: "A09110000E", libraryName: "全國公共圖書館(國資圖)", licensedCopies: 33, availableCopies: 0 },
      ],
    },
  };

  it("puts the national licence first and sums copies", async () => {
    const source = new NlpiEbookSource({
      async graphql(): Promise<RawNlpiSearchResponse> {
        return { data: { result: { data: [book], info: { total: 1, isNotFound: false } } } };
      },
    });
    const result = await source.search({ keyword: "原子習慣" });
    const item = result.items[0];
    assert.equal(item.title, "原子習慣 : 細微改變帶來巨大成就的實證法則");
    assert.equal(item.isbn, "9789861755267");
    assert.equal(item.pub_year, "2019");
    assert.deepEqual(item.formats, ["PDF", "EPUB"]);
    assert.equal(item.licenses?.[0].library, "全國公共圖書館(國資圖)");
    assert.equal(item.total_copies, 36);
    assert.equal(item.available_copies, 1);
    assert.equal(item.reservation_count, 12);
    assert.equal(item.can_borrow_now, false);
    assert.equal(item.url, "https://ebook.nlpi.edu.tw/book/39183");
  });

  it("keeps fuzzy results even when isNotFound is true", async () => {
    const source = new NlpiEbookSource({
      async graphql(): Promise<RawNlpiSearchResponse> {
        return { data: { result: { data: [book], info: { total: 106, isNotFound: true } } } };
      },
    });
    const result = await source.search({ keyword: "ChatGPT SEO" });
    assert.equal(result.total_results, 106);
    assert.equal(result.items.length, 1);
  });

  it("searches an ISBN keyword in the ISBN field", async () => {
    let field: unknown;
    const source = new NlpiEbookSource({
      async graphql(_query, variables): Promise<RawNlpiSearchResponse> {
        field = (variables as { form: { searchField: string[] } }).form.searchField[0];
        return { data: { result: { data: [], info: { total: 0, isNotFound: true } } } };
      },
    });
    const result = await source.search({ keyword: "978-986-137-195-5" });
    assert.equal(field, "ISBN");
    assert.equal(result.items.length, 0);
    assert.match(result.message ?? "", /查無/);
  });

  it("marks audiobooks and magazines by title", async () => {
    const source = new NlpiEbookSource({
      async graphql(): Promise<RawNlpiSearchResponse> {
        return {
          data: {
            result: {
              data: [
                { ...book, id: "1", title: "斜槓族的13個原子習慣[有聲書-純朗讀]" },
                { ...book, id: "2", title: "青少年雜誌期刊 第97期" },
              ],
              info: { total: 2 },
            },
          },
        };
      },
    });
    const result = await source.search({ keyword: "x" });
    assert.deepEqual(
      result.items.map((item) => item.kind),
      ["audiobook", "magazine"],
    );
  });
});

describe("台灣雲端書庫", () => {
  const site = EBOOKSERVICE_SITES.find((entry) => entry.siteId === "nt")!;
  const hits: RawEbookserviceSearch = {
    success: true,
    payload: {
      hits: {
        found: 3,
        hit: [
          { id: "a", fields: { title: "哈佛大學的思辯溝通術", creators: ["徐輔賢（Bo *#*Seo*%*）"], type: "10" } },
          {
            id: "b",
            fields: {
              title: "*#*SEO*%*白話文&#33;",
              creators: ["邱韜誠"],
              publisher: "城邦",
              isbn: ["9786267149683"],
              type: "10",
              layout: "2",
              publish_date: "2023/01/05",
            },
          },
          { id: "c", fields: { title: "經理人 189期", creators: ["經理人編輯部"], type: "20" } },
        ],
      },
    },
  };

  it("cleans highlights, maps kinds and ranks title matches first", async () => {
    const source = new EbookserviceSource(site, {
      async search() {
        return hits;
      },
    });
    const result = await source.search({ keyword: "SEO", limit: 3 });
    assert.equal(result.items[0].title, "SEO白話文!");
    assert.equal(result.items[0].pub_year, "2023");
    assert.deepEqual(result.items[0].formats, ["流動版面"]);
    assert.equal(result.items[0].url, "https://www.ebookservice.tw/nt/book/b");
    assert.equal(result.items[0].total_copies, null);
    assert.equal(result.items[1].author, "徐輔賢（Bo Seo）");
    assert.equal(result.items[2].kind, "magazine");
  });

  it("filters author searches locally", async () => {
    const source = new EbookserviceSource(site, {
      async search() {
        return hits;
      },
    });
    const result = await source.search({ keyword: "邱韜誠", search_type: "author" });
    assert.deepEqual(
      result.items.map((item) => item.id),
      ["b"],
    );
    assert.equal(result.total_results, 1);
  });

  it("treats success:false as a format error", async () => {
    const source = new EbookserviceSource(site, {
      async search() {
        return { success: false, error: { status: 100 } };
      },
    });
    await assert.rejects(source.search({ keyword: "x" }), (error: unknown) => {
      return error instanceof CatalogError && error.code === "PARSE_ERROR";
    });
  });
});

describe("search_ebooks 彙整", () => {
  it("keeps other platforms when one fails", async () => {
    const ok: EbookSource = {
      platform: "nlpi_ebook",
      name: "好的平台",
      async search() {
        return { platform: "nlpi_ebook", platform_name: "好的平台", total_results: 0, items: [], search_url: "" };
      },
    };
    const broken: EbookSource = {
      platform: "ebookservice_ntpc",
      name: "壞的平台",
      async search() {
        throw new CatalogError("NETWORK_TIMEOUT", "逾時", "https://example.invalid/");
      },
    };
    const catalog = new EbookCatalog([ok, broken]);
    const result = await catalog.search({ keyword: "x" });
    assert.equal(result.results.length, 2);
    assert.equal(result.results[1].error?.code, "NETWORK_TIMEOUT");
    assert.equal(result.results[1].search_url, "https://example.invalid/");

    const only = await catalog.search({ keyword: "x", platforms: ["nlpi_ebook"] });
    assert.deepEqual(
      only.results.map((entry) => entry.platform),
      ["nlpi_ebook"],
    );
  });
});

describe("國資圖紙本館藏", () => {
  const copies = [
    { keepSiteLabelName: "總館", keepRoomLabelName: "5樓", callNumber: " 177.3 8566  c.1 ", bookStatusLabelName: "在架", statusExpire: "", readBookNum: "0" },
    { keepSiteLabelName: "黎明分館", keepRoomLabelName: "書庫", callNumber: "177.3 8566 c.2", bookStatusLabelName: "已被外借", statusExpire: "2026-12-20", readBookNum: "2" },
    { keepSiteLabelName: "總館", keepRoomLabelName: "5樓", callNumber: "177.3 8566 c.3", bookStatusLabelName: "已被外借", statusExpire: "2026-12-15", readBookNum: "1" },
  ];

  function transport(searchRows: Array<Record<string, string>>) {
    return {
      async graphql(query: string): Promise<RawIpacResponse> {
        if (query.includes("search(")) {
          return { data: { search: { info: { total: searchRows.length }, list: { values: searchRows.map(kv) } } } };
        }
        if (query.includes("getHoldByKeepSite")) {
          return {
            data: {
              getHoldByKeepSite: { info: { total: copies.length, totalPage: 1 }, list: { values: copies.map(kv) } },
            },
          };
        }
        return { data: { getBookDetail: { view: { list: { values: [kv({ title: "被討厭的勇氣 /" })] } } } } };
      },
    };
  }

  it("ranks the exact title first and fills copy counts", async () => {
    const catalog = new NlpiCatalog(
      transport([
        { sid: "597160", title: "被討厭的勇氣. 二部曲完結篇", author: "岸見一郎", pubyear: "2017" },
        { sid: "625620", title: "被討厭的勇氣 : 自我啟發之父「阿德勒」的教導", author: "岸見一郎", pubyear: "2014[民103]" },
      ]),
    );
    const result = await catalog.searchBooks({ keyword: "被討厭的勇氣", limit: 1 });
    assert.equal(result.items[0].bib_id, "625620");
    assert.equal(result.items[0].pub_year, "2014");
    assert.equal(result.items[0].total_copies, 3);
    assert.equal(result.items[0].available_copies, 1);
    assert.equal(result.items[0].reservation_count, 3);
    assert.equal(result.items[0].url, "https://ipac.nlpi.edu.tw/bookDetail/625620");
  });

  it("maps statuses and summarizes branches", async () => {
    const catalog = new NlpiCatalog(transport([]), ["黎明"]);
    const result = await catalog.getBookHoldings({ bib_id: "625620" });
    assert.equal(result.title, "被討厭的勇氣");
    assert.equal(result.holdings[0].branch, "黎明分館");
    assert.equal(result.holdings[0].status, "已借出");
    assert.equal(result.holdings[1].call_number, "177.3 8566 c.1");
    assert.equal(result.holdings[1].status, "在架上");
    assert.equal(result.earliest_due_date, "2026-12-15");
    assert.deepEqual(result.preferred_branches, ["黎明"]);

    const filtered = await catalog.getBookHoldings({ bib_id: "625620", branch_filter: "黎明", only_available: true });
    assert.equal(filtered.holdings.length, 0);
    assert.equal(filtered.total_copies, 3);
    assert.equal(filtered.message, "查無「黎明」目前在架上的館藏。");
  });

  it("reports an empty search", async () => {
    const catalog = new NlpiCatalog(transport([]));
    const result = await catalog.searchBooks({ keyword: "不存在的書" });
    assert.equal(result.total_results, 0);
    assert.equal(result.message, "國資圖查無符合「不存在的書」的紙本書目。");
  });
});

describe("臺灣華文電子書庫", () => {
  const page = `
    <span>第 1 - 2 筆，總共 <b>2</b> 筆資訊</span>
    <div class="ui divided items">
      <div class="item">
        <div class="content">
          <a class="header"
             href="https://taiwanebook.ncl.edu.tw/zh-tw/book/NTUL-9900007230">台灣史 </a>
          <div class="meta">
            <span class="author">馬銳籌著</span><br>
            <span class="date">1949</span><br>
            <span
              class="publisher">不詳</span><br>
          </div>
        </div>
      </div>
      <div class="item">
        <div class="content">
          <a class="header" href="https://taiwanebook.ncl.edu.tw/zh-tw/book/GOV-1">雲林&amp;民俗</a>
          <span class="author">林茂賢</span><span class="date">2008</span>
          <span class="publisher">雲林縣政府文化處</span><span class="publisher">雲林縣</span>
        </div>
      </div>
    </div>`;

  it("builds the same queries as the website", async () => {
    const { buildQuery } = await import("../src/sources/taiwanEbook.ts");
    assert.equal(buildQuery("台灣", "all"), '"台灣"');
    assert.equal(buildQuery("馬銳籌", "author"), "Creator_s:*馬銳籌*");
    assert.equal(buildQuery("9789570000000", "all"), "ISBN_s:*9789570000000*");
    assert.equal(buildQuery('台灣"史*', "title"), "MainTitle_s:*台灣 史*");
  });

  it("parses the result list", async () => {
    const { TaiwanEbookSource } = await import("../src/sources/taiwanEbook.ts");
    let requested = "";
    const source = new TaiwanEbookSource({
      async page(url) {
        requested = url;
        return page;
      },
    });
    const result = await source.search({ keyword: "馬銳籌", search_type: "author" });
    assert.equal(
      requested,
      `https://taiwanebook.ncl.edu.tw/zh-tw/search/all/${encodeURIComponent("Creator_s:*馬銳籌*")}/all/asc/grid/1`,
    );
    assert.equal(result.total_results, 2);
    assert.equal(result.items[0].id, "NTUL-9900007230");
    assert.equal(result.items[0].title, "台灣史");
    assert.equal(result.items[0].publisher, "");
    assert.equal(result.items[0].pub_year, "1949");
    assert.equal(result.items[0].can_borrow_now, true);
    assert.equal(result.items[1].title, "雲林&民俗");
    assert.equal(result.items[1].publisher, "雲林縣政府文化處");
  });

  it("reports no results", async () => {
    const { TaiwanEbookSource } = await import("../src/sources/taiwanEbook.ts");
    const source = new TaiwanEbookSource({
      async page() {
        return "<div>檢索結果 查無資料</div>";
      },
    });
    const result = await source.search({ keyword: "SEO" });
    assert.equal(result.total_results, 0);
    assert.equal(result.message, "臺灣華文電子書庫查無符合「SEO」的電子書。");
  });
});

describe("國資圖熱門排行", () => {
  function hotTransport(rows: Array<Record<string, string>>, seen: unknown[] = []) {
    return {
      async graphql(_query: string, variables: unknown): Promise<RawIpacResponse> {
        seen.push(variables);
        return { data: { hotbooks: { info: { total: 100 }, list: { values: rows.map(kv) } } } };
      },
    };
  }
  const rows = [
    { sid: "801268", title: "納瓦爾寶典 : 從白手起家到財務自由", hotNum: "172" },
    { sid: "833555", title: "隨他們去", hotNum: "153" },
    { sid: "805506", title: "Rewire神經可塑性", hotNum: "137" },
  ];

  it("maps rankings to the site's hotType and ranks entries", async () => {
    const seen: unknown[] = [];
    const discovery = new NlpiDiscovery(hotTransport(rows, seen));
    const result = await discovery.hotBooks({});
    assert.deepEqual(seen[0], { f: { pageNo: 1, limit: 10, hotType: 1 } });
    assert.equal(result.ranking, "borrowed");
    assert.equal(result.list_name, "熱門借閱");
    assert.equal(result.total, 100);
    assert.deepEqual(result.items[0], {
      rank: 1,
      id: "801268",
      title: "納瓦爾寶典 : 從白手起家到財務自由",
      url: "https://ipac.nlpi.edu.tw/bookDetail/801268",
      score: 172,
    });

    await discovery.hotBooks({ ranking: "reserved", limit: 5 });
    await discovery.hotBooks({ ranking: "viewed", limit: 5 });
    await discovery.hotBooks({ ranking: "reviewed", limit: 5 });
    assert.deepEqual(
      seen.slice(1).map((entry) => (entry as { f: { hotType: number } }).f.hotType),
      [2, 3, 4],
    );
  });

  it("keeps overall ranks when offset is used", async () => {
    const discovery = new NlpiDiscovery(hotTransport(rows));
    const result = await discovery.hotBooks({ limit: 1, offset: 1 });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].rank, 2);
    assert.equal(result.items[0].id, "833555");
  });

  it("stops past the top 100", async () => {
    const discovery = new NlpiDiscovery({
      async graphql(): Promise<RawIpacResponse> {
        throw new Error("should not be called");
      },
    });
    const result = await discovery.hotBooks({ offset: 100 });
    assert.equal(result.items.length, 0);
    assert.equal(result.message, "館方只提供前 100 名。");
  });

  it("treats a missing list as a format error", async () => {
    const discovery = new NlpiDiscovery({
      async graphql(): Promise<RawIpacResponse> {
        return { data: {} };
      },
    });
    await assert.rejects(discovery.hotBooks({}), (error: unknown) => {
      return error instanceof CatalogError && error.code === "PARSE_ERROR";
    });
  });
});
