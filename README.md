# 新北市立圖書館館藏查詢 MCP Server

把新北市立圖書館的公開館藏查詢接成 MCP 工具。用自然語言就能查書目、各分館在架狀態、索書號和預約人數。

這個伺服器只查公開目錄，不登入讀者帳號，也不能預約、續借或看借閱紀錄。

## 工具

`search_books` 用關鍵字查書目。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN 或其他關鍵字 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn` |
| `limit` | 否 | 回傳 1–20 筆，預設 5 |

`get_book_holdings` 用書目編號查各分館複本。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books` 回傳的書目編號 |
| `branch_filter` | 否 | 分館名稱關鍵字。多個分館用「或」或頓號，例如 `鶯歌或總館` |
| `only_available` | 否 | `true` 時只回傳目前在架上的複本 |

查無資料時回傳空陣列和說明。網站改版、逾時或主機錯誤時回傳 `PARSE_ERROR`、`NETWORK_TIMEOUT` 或 `HTTP_ERROR`，並附上可手動打開的查詢網址。

## 安裝

需要 Node.js 20 以上。

```bash
npm install
npm run build
```

在 Cursor 或 Claude Desktop 的 MCP 設定加入：

```json
{
  "mcpServers": {
    "ntpc-library": {
      "command": "node",
      "args": ["/absolute/path/to/ntpc-library-mcp/dist/index.js"]
    }
  }
}
```

把路徑換成這份專案 `dist/index.js` 的絕對路徑。

## 行為

- 直接打館方公開的館藏查詢 API，不啟動瀏覽器。
- 搜尋結果會把書名最接近、而且館內實際有冊數的書目排在前面。
- 分館過濾可以一次寫多個名稱，例如 `鶯歌或總館`。總冊數、在架冊數和預約人數仍是整本書的數字。
- 在架上的複本會排在各分館清單前面。
- 每次請求至少間隔 0.6 秒。
- 相同查詢在記憶體保留 8 分鐘。
- 單次請求超過 10 秒會中止並回報逾時。

館藏狀態會把館方的「在架」「借出」「預約保留」寫成「在架上」「已借出」「預約中」。其他狀態保留館方原文，例如配送中、跨館轉送中。

## 開發

```bash
npm test
npm run build
```
