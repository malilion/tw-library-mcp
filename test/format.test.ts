import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CatalogError, toErrorBody } from "../src/errors.ts";
import {
  cleanText,
  isOnShelf,
  joinUnique,
  normalizeStatus,
  parseDueDate,
  pickIsbn,
  pickPublisher,
  pickYear,
} from "../src/format.ts";
import { filterHoldings, mapHolding, sortHoldings, summarizeHoldings } from "../src/catalog.ts";

describe("format", () => {
  it("cleans titles and publishers from the catalog", () => {
    assert.equal(
      cleanText("原子習慣 : 細微改變帶來巨大成就的實證法則 / "),
      "原子習慣 : 細微改變帶來巨大成就的實證法則",
    );
    assert.equal(cleanText("方智出版社股份有限公司, "), "方智出版社股份有限公司");
    assert.equal(cleanText("Atomic &amp; habits"), "Atomic & habits");
  });

  it("joins unique authors and picks an ISBN and year", () => {
    assert.equal(joinUnique(["克利爾", " 克利爾 ", "蔡世偉", ""]), "克利爾、蔡世偉");
    assert.equal(
      joinUnique(["克利爾", "克利爾(Clear, James)", "蔡世偉", "凌網科技股份有限公司"]),
      "克利爾(Clear, James)、蔡世偉、凌網科技股份有限公司",
    );
    assert.equal(pickIsbn(["9789861755267(平裝) : NT$330"]), "9789861755267");
    assert.equal(pickYear("2026.08[271刷]"), "2026");
    assert.equal(pickPublisher("方智出版社股份有限公司, ", []), "方智出版社股份有限公司");
  });

  it("normalizes shelf status and due dates", () => {
    assert.equal(normalizeStatus("在架"), "在架上");
    assert.equal(normalizeStatus("借出"), "已借出");
    assert.equal(normalizeStatus("預約保留"), "預約中");
    assert.equal(normalizeStatus("配送中"), "配送中");
    assert.equal(isOnShelf("在架上"), true);
    assert.equal(parseDueDate("2026/12/12"), "2026-12-12");
    assert.equal(parseDueDate(""), null);
    assert.equal(parseDueDate("尚未設定"), null);
  });
});

describe("holdings filter", () => {
  const holdings = [
    mapHolding({
      area_name: "鶯歌分館",
      location_name: "一般書區",
      call_number: "177.2 4041",
      book_status: "在架",
      borrowduedate: "",
    }),
    mapHolding({
      area_name: "新北市立圖書館總館",
      location_name: "6F 一般書區",
      call_number: "177.2 4041",
      book_status: "借出",
      borrowduedate: "2026/12/20",
    }),
  ];

  it("maps a copy into the public holding shape", () => {
    assert.deepEqual(holdings[0], {
      branch: "鶯歌分館",
      location: "一般書區",
      call_number: "177.2 4041",
      status: "在架上",
      due_date: null,
      reservable: false,
    });
    assert.equal(
      mapHolding({
        area_name: "總館",
        book_status: "借出",
        borrowduedate: "2026/12/01",
        allow_reserve: 1,
      }).reservable,
      true,
    );
    assert.equal(holdings[1]?.due_date, "2026-12-20");
    assert.equal(holdings[1]?.status, "已借出");
  });

  it("filters by branch keyword and on-shelf status", () => {
    assert.equal(filterHoldings(holdings, "鶯歌", false).length, 1);
    assert.equal(filterHoldings(holdings, "總館", true).length, 0);
    assert.equal(filterHoldings(holdings, "", true)[0]?.branch, "鶯歌分館");
    assert.deepEqual(
      filterHoldings(holdings, "鶯歌或總館", false).map((holding) => holding.branch),
      ["鶯歌分館", "新北市立圖書館總館"],
    );
    assert.equal(sortHoldings([holdings[1], holdings[0]])[0]?.status, "在架上");
    const summary = summarizeHoldings(holdings);
    assert.equal(summary.earliest_due_date, "2026-12-20");
    assert.deepEqual(summary.branch_summary[0], {
      branch: "鶯歌分館",
      total: 1,
      available: 1,
      earliest_due_date: null,
    });
    assert.equal(sortHoldings([holdings[0], holdings[1]], ["總館"])[0]?.branch, "新北市立圖書館總館");
  });
});

describe("errors", () => {
  it("turns catalog failures into the documented error body", () => {
    const body = toErrorBody(
      new CatalogError("NETWORK_TIMEOUT", "向新北市立圖書館查詢超過 10 秒沒有回應，請稍後再試。", "https://example.test"),
    );
    assert.equal(body.error.code, "NETWORK_TIMEOUT");
    assert.equal(body.error.url, "https://example.test");
  });
});
