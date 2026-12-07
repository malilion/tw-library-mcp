import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalog } from "../src/catalog.ts";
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
              resultList: [{ itemAmount: 165, shelfAmount: 8, reserveAmount: 147 }],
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
});
