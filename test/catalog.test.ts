import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalog, collectTitles, readPreferredBranches } from "../src/catalog.ts";
import { CatalogError } from "../src/errors.ts";
import type {
  RawBibliographicResponse,
  RawBookListResponse,
  RawSearchResponse,
} from "../src/client.ts";

interface CatalogSource {
  search(body: unknown, pageUrl: string): Promise<RawSearchResponse>;
  bibliographic(bibId: string, pageUrl: string): Promise<RawBibliographicResponse>;
  bookList(bibId: string, pageUrl: string): Promise<RawBookListResponse>;
}

function source(overrides: Partial<CatalogSource>): CatalogSource {
  return {
    async search() {
      throw new Error("unexpected search");
    },
    async bibliographic() {
      throw new Error("unexpected bibliographic");
    },
    async bookList() {
      throw new Error("unexpected bookList");
    },
    ...overrides,
  };
}

describe("catalog results", () => {
  it("treats status 90 without bookinfo as no results", async () => {
    const catalog = new Catalog(
      source({
        async search() {
          return { serach: { statusCode: 90, message: "沒有取得資料！" } };
        },
      }),
    );
    const result = await catalog.searchBooks({ keyword: "不存在的書" });
    assert.equal(result.total_results, 0);
    assert.deepEqual(result.items, []);
    assert.equal(result.message, "查無符合「不存在的書」的書目。");
  });

  it("treats a blank bibliographic shell as a missing bib", async () => {
    const catalog = new Catalog(
      source({
        async bibliographic() {
          return { bibliographic: { statusCode: 0, title: "", queryCount: 0 } };
        },
      }),
    );
    const result = await catalog.getBookHoldings({ bib_id: "1" });
    assert.equal(result.message, "查無書目編號 1。");
    assert.equal(result.total_copies, 0);
    assert.deepEqual(result.holdings, []);
  });

  it("ranks the closest title that actually has copies first", async () => {
    let requested: { q?: string; rows?: number } | undefined;
    const catalog = new Catalog(
      source({
        async search(body) {
          requested = body as { q?: string; rows?: number };
          return {
            serach: {
              statusCode: 0,
              total: 3,
              bookinfo: [
                { mId: 1, title: "百億行銷與原子習慣", itemCount: 8, year: "2021" },
                {
                  mId: 2,
                  title: "原子習慣 : 細微改變帶來巨大成就的實證法則 / ",
                  itemCount: 0,
                  year: "2019",
                },
                {
                  mId: 3,
                  title: "原子習慣 : 細微改變帶來巨大成就的實證法則 / ",
                  itemCount: 165,
                  onshelfItemCount: 8,
                  year: "2019",
                },
              ],
            },
          };
        },
      }),
    );

    const result = await catalog.searchBooks({ keyword: "《原子習慣》", limit: 2 });
    assert.deepEqual(
      result.items.map((item) => item.bib_id),
      ["3", "2"],
    );
    assert.equal(result.total_results, 3);
    assert.equal(requested?.q, "原子習慣");
    assert.equal(requested?.rows, 40);
  });

  it("does not promote high-copy books during an author search", async () => {
    const catalog = new Catalog(
      source({
        async search() {
          return {
            serach: {
              statusCode: 0,
              total: 2,
              bookinfo: [
                { mId: 1, title: "甲書", authors: ["克利爾(Clear, James)"], itemCount: 1 },
                { mId: 2, title: "乙書", authors: ["克利爾(Clear, James)"], itemCount: 200 },
              ],
            },
          };
        },
      }),
    );
    const result = await catalog.searchBooks({
      keyword: "克利爾",
      search_type: "author",
      limit: 2,
    });
    assert.deepEqual(
      result.items.map((item) => item.bib_id),
      ["1", "2"],
    );
  });

  it("returns copy counts and can skip ahead", async () => {
    let rows = 0;
    const catalog = new Catalog(
      source({
        async search(body) {
          rows = (body as { rows?: number }).rows ?? 0;
          return {
            serach: {
              statusCode: 0,
              total: 2,
              bookinfo: [
                { mId: 1, title: "甲書", itemCount: 3, onshelfItemCount: 1, reserveAmount: 2 },
                { mId: 2, title: "乙書", itemCount: 4, onshelfItemCount: 0, reserveAmount: 0 },
              ],
            },
          };
        },
      }),
    );
    const page = await catalog.searchBooks({ keyword: "書", limit: 1, offset: 1 });
    assert.equal(page.items[0]?.bib_id, "2");
    assert.equal(page.items[0]?.total_copies, 4);
    assert.equal(page.total_results, 2);
    assert.equal(rows, 40);
  });

  it("limits holding details without shrinking the branch summary", async () => {
    const catalog = new Catalog(
      source({
        async bibliographic() {
          return {
            bibliographic: {
              statusCode: 0,
              title: "原子習慣",
              queryCount: 2,
              items: [
                {
                  area_name: "總館",
                  location_name: "6F",
                  call_number: "1",
                  book_status: "借出",
                  borrowduedate: "2026/12/20",
                  allow_reserve: 1,
                },
                {
                  area_name: "鶯歌分館",
                  location_name: "開架",
                  call_number: "2",
                  book_status: "在架",
                  borrowduedate: "",
                  allow_reserve: 0,
                },
              ],
            },
          };
        },
        async bookList() {
          return { bookList: { resultList: [{ itemAmount: 2, shelfAmount: 1, reserveAmount: 0 }] } };
        },
      }),
    );
    const result = await catalog.getBookHoldings({ bib_id: "9", holdings_limit: 1 });
    assert.equal(result.holdings.length, 1);
    assert.equal(result.holdings[0]?.branch, "鶯歌分館");
    assert.equal(result.holdings[0]?.status, "在架上");
    assert.equal(result.holdings[0]?.reservable, false);
    assert.equal(result.holdings_omitted, 1);
    assert.equal(result.branch_summary.length, 2);
    assert.equal(result.earliest_due_date, "2026-12-20");
    assert.equal(result.branch_summary.find((row) => row.branch === "總館")?.earliest_due_date, "2026-12-20");
    assert.deepEqual(
      result.status_counts.map((row) => `${row.status}:${row.count}`).sort(),
      ["在架上:1", "已借出:1"],
    );
  });

  it("keeps book-level totals when several branches are requested", async () => {
    const catalog = new Catalog(
      source({
        async bibliographic() {
          return {
            bibliographic: {
              statusCode: 0,
              title: "原子習慣",
              queryCount: 3,
              items: [
                {
                  area_name: "總館",
                  location_name: "6F 一般書區",
                  call_number: "177.2 4041",
                  book_status: "借出",
                  borrowduedate: "2026/12/20",
                },
                {
                  area_name: "五股分館",
                  location_name: "開架閱覽",
                  call_number: "176.74 8573",
                  book_status: "在架",
                  borrowduedate: "",
                },
                {
                  area_name: "鶯歌分館",
                  location_name: "一般書區",
                  call_number: "177.2 4041",
                  book_status: "借出",
                  borrowduedate: "2026/12/01",
                },
              ],
            },
          };
        },
        async bookList() {
          return {
            bookList: {
              resultList: [{ itemAmount: 165, shelfAmount: 8, reserveAmount: 31, rankAmount: 147 }],
            },
          };
        },
      }),
    );

    const filtered = await catalog.getBookHoldings({
      bib_id: "999377",
      branch_filter: "鶯歌或總館",
    });
    assert.deepEqual(
      filtered.holdings.map((holding) => holding.branch),
      ["總館", "鶯歌分館"],
    );
    assert.equal(filtered.total_copies, 165);
    assert.equal(filtered.available_copies, 8);
    assert.equal(filtered.reservation_count, 147);

    const all = await catalog.getBookHoldings({ bib_id: "999377" });
    assert.equal(all.holdings[0]?.branch, "五股分館");
    assert.equal(all.holdings[0]?.status, "在架上");
  });

  it("puts preferred branches ahead of on-shelf copies elsewhere", async () => {
    const catalog = new Catalog(
      source({
        async bibliographic() {
          return {
            bibliographic: {
              statusCode: 0,
              title: "原子習慣",
              queryCount: 2,
              items: [
                {
                  area_name: "五股分館",
                  location_name: "開架閱覽",
                  call_number: "176.74 8573",
                  book_status: "在架",
                  borrowduedate: "",
                },
                {
                  area_name: "總館",
                  location_name: "6F 一般書區",
                  call_number: "177.2 4041",
                  book_status: "借出",
                  borrowduedate: "2026/12/20",
                },
              ],
            },
          };
        },
        async bookList() {
          return { bookList: { resultList: [{ itemAmount: 2, shelfAmount: 1, reserveAmount: 0 }] } };
        },
      }),
      ["總館"],
    );
    const result = await catalog.getBookHoldings({ bib_id: "999377" });
    assert.equal(result.holdings[0]?.branch, "總館");
    assert.deepEqual(result.preferred_branches, ["總館"]);
  });
});

describe("reading list", () => {
  it("parses branch settings and title lists", () => {
    assert.deepEqual(readPreferredBranches("鶯歌, 總館\n板橋"), ["鶯歌", "總館", "板橋"]);
    assert.deepEqual(collectTitles("《原子習慣》、原子習慣\n978-986-175-526-7"), [
      "原子習慣",
      "9789861755267",
    ]);
  });

  it("summarizes a list and keeps going when one title is missing", async () => {
    const searches: Array<{ keyword?: string; fildType?: string }> = [];
    const catalog = new Catalog(
      source({
        async search(body) {
          const request = body as {
            q?: string;
            searchsQuerys?: Array<{ keyword?: string; fildType?: string }>;
          };
          const keyword = request.q ?? request.searchsQuerys?.[0]?.keyword;
          searches.push({ keyword, fildType: request.searchsQuerys?.[0]?.fildType });
          if (keyword === "沒有這本書") {
            return { serach: { statusCode: 90, message: "沒有取得資料！" } };
          }
          if (keyword === "9789861755267") {
            return {
              serach: {
                statusCode: 0,
                total: 1,
                bookinfo: [
                  {
                    mId: 9,
                    title: "原子習慣 : 細微改變",
                    itemCount: 1,
                    authors: ["克利爾"],
                    isbns: ["9789861755267"],
                    year: "2019",
                  },
                ],
              },
            };
          }
          throw new CatalogError("NETWORK_TIMEOUT", "逾時");
        },
        async bibliographic() {
          return {
            bibliographic: {
              statusCode: 0,
              title: "原子習慣",
              queryCount: 2,
              items: [
                {
                  area_name: "總館",
                  location_name: "6F",
                  call_number: "176.74 8573",
                  book_status: "在架",
                  borrowduedate: "",
                },
                {
                  area_name: "五股分館",
                  location_name: "開架",
                  call_number: "176.74 8573",
                  book_status: "借出",
                  borrowduedate: "2026/12/12",
                },
              ],
            },
          };
        },
        async bookList() {
          return {
            bookList: { resultList: [{ itemAmount: 165, shelfAmount: 8, reserveAmount: 147 }] },
          };
        },
      }),
      ["總館"],
    );

    const result = await catalog.checkReadingList({
      titles: ["原子習慣", "沒有這本書", "978-986-175-526-7"],
      search_type: "author",
      branch_filter: "總館",
    });
    assert.deepEqual(result.preferred_branches, ["總館"]);
    assert.equal(result.items[0]?.bib_id, "");
    assert.equal(result.items[0]?.error?.code, "NETWORK_TIMEOUT");
    assert.equal(result.items[1]?.message, "查無符合「沒有這本書」的書目。");
    assert.equal(result.items[2]?.bib_id, "9");
    assert.deepEqual(
      result.items[2]?.holdings.map((holding) => holding.branch),
      ["總館"],
    );
    assert.equal(result.items[2]?.total_copies, 165);
    assert.equal(searches[0]?.fildType, "author");
    assert.equal(searches[2]?.fildType, "author");

    const unfiltered = await catalog.checkReadingList({ titles: ["9789861755267"] });
    assert.equal(searches.at(-1)?.fildType, "isbn_issn");
    assert.deepEqual(
      unfiltered.items[0]?.holdings.map((holding) => holding.branch),
      ["總館", "五股分館"],
    );

    const tooMany = await catalog.checkReadingList({
      titles: Array.from({ length: 11 }, (_, index) => `書${index}`),
    });
    assert.equal(tooMany.items.length, 0);
    assert.match(tooMany.message ?? "", /10/);
  });
});
