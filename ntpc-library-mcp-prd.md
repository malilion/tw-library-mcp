# 新北市立圖書館館藏查詢 MCP Server — 產品需求文件 (PRD)

| 項目 | 內容 |
| :--- | :--- |
| **專案名稱** | `ntpc-library-mcp`（新北市立圖書館館藏查詢 MCP Server） |
| **文件版本** | v1.0 (MVP) |
| **目標平台** | 支援 MCP 協定的 AI 客戶端（Claude Desktop、Cursor、Claude Code 等） |
| **資料來源** | 新北市立圖書館館藏查詢系統（WebPAC / ToRead，`webpac.tphcc.gov.tw`） |

---

## 1. 專案背景與目標

### 1.1 問題痛點
目前想確認新北市立圖書館是否有特定書籍、以及附近分館是否在架上，必須手動開啟網頁、輸入關鍵字、點進書目明細並逐一展開分館清單，流程繁瑣且無法直接與日常閱讀清單或 AI 對話整合。

### 1.2 專案目標
建立一個本地端運行的 **MCP (Model Context Protocol) Server**，將新北市立圖書館的公開館藏查詢功能封裝為標準化 AI 工具，讓使用者能透過自然語言直接查詢書目、確認各分館在架狀態與預約人數。

### 1.3 MVP 範圍界定
* **包含（In-Scope）**：
  * 公開書目關鍵字檢索（書名、作者、ISBN、全欄位）
  * 單一書目各分館館藏狀態與索書號查詢
  * 依分館名稱關鍵字或「僅限在架上」進行結果過濾
* **不包含（Out-of-Scope）**：
  * 讀者帳號登入與驗證碼處理
  * 線上預約／續借／取消預約
  * 查詢個人借閱紀錄與逾期狀態
  * 電子書平台（HyRead／台灣雲端書庫）整合

---

## 2. 使用者故事（User Stories）

1. **快速查書**：身為讀者，我想直接問 AI「新北圖書館有沒有《原子習慣》？」，AI 能列出符合的書目、作者與出版年份，讓我確認版本。
2. **確認特定分館在架狀態**：身為讀者，我想問「這本書在鶯歌分館或總館現在架上有沒有書？索書號是多少？」，AI 能直接回傳該分館的狀態（在架上／已借出／預約中）與索書號，省去手動翻找數十個分館的時間。
3. **評估預約等待成本**：身為讀者，當書本已被借出時，我想知道目前的「預約人數」與「總館藏冊數」，以決定要預約還是直接購買。

---

## 3. 功能需求規格（MCP Tools 設計）

### 3.1 Tool 1：`search_books`
用於根據關鍵字搜尋新北市立圖書館館藏書目清單。

#### Input Schema

| 參數名稱 | 型別 | 必填 | 預設值 | 說明 |
| :--- | :--- | :---: | :---: | :--- |
| `keyword` | `string` | 是 | - | 搜尋關鍵字（書名、作者、ISBN 等） |
| `search_type` | `enum` | 否 | `all` | 檢索類型：`all`、`title`（書名）、`author`（作者）、`isbn` |
| `limit` | `number` | 否 | `5` | 回傳筆數上限，範圍 `1`–`20` |

#### Output Schema（JSON 範例）

```json
{
  "total_results": 12,
  "items": [
    {
      "bib_id": "1234567",
      "title": "原子習慣：細微改變帶來巨大成就的實證法則",
      "author": "詹姆斯‧克利爾 (James Clear) 著；蔡世偉譯",
      "publisher": "方智",
      "pub_year": "2019",
      "isbn": "9789861755267",
      "url": "https://webpac.tphcc.gov.tw/toread/opac/bibliographic_view/1234567"
    }
  ]
}
```

---

### 3.2 Tool 2：`get_book_holdings`
用於根據 `bib_id` 取得該書在各分館的詳細館藏與借閱狀態。

#### Input Schema

| 參數名稱 | 型別 | 必填 | 預設值 | 說明 |
| :--- | :--- | :---: | :---: | :--- |
| `bib_id` | `string` | 是 | - | 由 `search_books` 取得的書目編號 |
| `branch_filter` | `string` | 否 | `""` | 分館名稱關鍵字過濾（如 `"鶯歌"`、`"總館"`），留空則回傳全部 |
| `only_available` | `boolean` | 否 | `false` | 是否僅回傳「目前在架上」的館藏 |

#### Output Schema（JSON 範例）

```json
{
  "bib_id": "1234567",
  "title": "原子習慣：細微改變帶來巨大成就的實證法則",
  "total_copies": 45,
  "available_copies": 6,
  "reservation_count": 12,
  "holdings": [
    {
      "branch": "鶯歌分館",
      "location": "一般書區",
      "call_number": "177.2 4041",
      "status": "在架上",
      "due_date": null
    },
    {
      "branch": "新北市立圖書館總館",
      "location": "6F 一般書區",
      "call_number": "177.2 4041",
      "status": "已借出",
      "due_date": "2026-12-20"
    }
  ]
}
```

---

## 4. 非功能性需求與異常處理

### 4.1 效能與友善爬蟲機制
* **回應時間**：單次查詢應在 **3 秒內**完成（採用直接 HTTP 請求解析，避免啟動瀏覽器的效能開銷）。
* **請求節流（Rate Limiting）**：程式內建請求間隔限制（每秒最多 1–2 次請求），避免短時間內對圖書館伺服器造成負擔。
* **短期快取（In-Memory Cache）**：對相同 `keyword` 或 `bib_id` 的查詢結果快取 5–10 分鐘，減少重複抓取。

### 4.2 異常與錯誤處理

| 錯誤代碼 | 觸發情境 | 預期行為 |
| :--- | :--- | :--- |
| `NO_RESULTS` | 查無符合條件的書目或分館館藏 | 回傳空陣列與明確提示訊息，不拋出未處理例外 |
| `PARSE_ERROR` | 網站改版導致 HTML Selector 或 JSON 結構解析失敗 | 回傳結構化錯誤訊息並附帶原始查詢網址，方便使用者手動查看 |
| `NETWORK_TIMEOUT` | 請求超過 10 秒無回應 | 中止請求並回傳友善逾時提示 |
| `HTTP_ERROR` | 圖書館主機回傳 4xx / 5xx 狀態碼 | 記錄狀態碼並提示服務暫時無法連線 |

---

## 5. 技術架構與選型建議

```text
[ AI Client (Claude Desktop / Cursor / Claude Code) ]
                       │
                 MCP over stdio
                       ▼
           [ ntpc-library-mcp Server ]
              ├── Tool: search_books
              ├── Tool: get_book_holdings
              ├── Rate Limiter & TTL Cache
              └── Scraper / HTTP Client Layer
                       │
                  HTTPS Request
                       ▼
    [ 新北市立圖書館 WebPAC (webpac.tphcc.gov.tw) ]
```

* **通訊協定**：MCP over `stdio`（本地端標準輸入輸出，最容易接入各大 AI 客戶端）。
* **開發語言（二選一）**：
  * **TypeScript 路線**：`@modelcontextprotocol/sdk` + `fetch` + `cheerio`（適合 Node.js 生態系，打包成 `npx` 指令方便分發）。
  * **Python 路線**：`FastMCP` (`mcp`) + `httpx` + `BeautifulSoup4`（開發速度快，適合快速驗證爬蟲邏輯）。
* **備案機制**：若實際探勘發現館藏明細由複雜 JS 動態渲染或有額外 Token 驗證，抓取層可替換為 `Playwright`（Headless 模式），對外暴露的 MCP Tool 介面維持不變。

---

## 6. 開發里程碑（Roadmap）

1. **Phase 1 — 網站探勘與爬蟲驗證**
   * 使用瀏覽器開發者工具（F12）分析 `webpac.tphcc.gov.tw` 的搜尋端點與館藏明細 HTML/API 結構。
   * 撰寫獨立測試腳本，驗證關鍵字搜尋與分館狀態解析正確性。
2. **Phase 2 — MCP Server MVP 實作**
   * 建立專案並實作 `search_books` 與 `get_book_holdings` 兩個工具。
   * 加上錯誤處理、Timeout、Rate Limiter 與基礎記憶體快取。
3. **Phase 3 — 客戶端串接與測試**
   * 整合至本地 AI 客戶端（如 Claude Desktop、Cursor 或 Claude Code），測試多輪自然語言查詢情境。
4. **Phase 4 — 進階擴充（Optional）**
   * 支援常用分館預設清單（透過環境變數設定，優先顯示特定區域分館）。
   * 支援批次書單查詢（一次丟入多本書名，整理成在架狀態總表）。
