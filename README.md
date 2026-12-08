<p align="center">
  <img src="assets/icon.png" width="128" alt="館藏查詢圖示：打開的書、書籤與放大鏡">
</p>

# 新北市立圖書館館藏查詢

這是給 AI 助手用的 MCP server。接上之後，用平常的中文問新北市立圖書館的公開目錄就好：有沒有這本書、哪一分館在架上、索書號、最早什麼時候還、已經有多少人預約。

伺服器只查公開目錄。登入、預約、續借和個人借閱都不在這裡。

## 怎麼接上

需要 Node.js 20 以上。

```bash
npm install
npm run build
```

建置完成後，把 `dist/index.js` 的絕對路徑寫進 MCP 設定。Claude Desktop 的檔案在 macOS 是 `~/Library/Application Support/Claude/claude_desktop_config.json`。Cursor 可以用 `~/.cursor/mcp.json`，或專案裡的 `.cursor/mcp.json`。

```json
{
  "mcpServers": {
    "ntpc-library": {
      "command": "node",
      "args": ["/absolute/path/to/ntpc-library-mcp/dist/index.js"],
      "env": {
        "NTPC_PREFERRED_BRANCHES": "板橋,總館"
      }
    }
  }
}
```

把路徑換成你這台電腦上的 `dist/index.js`。存檔後重新載入 MCP。之後直接在對話裡問，客戶端會自己呼叫工具。這個程式走 stdio，不要在終端機另外開著它等結果。

`NTPC_PREFERRED_BRANCHES` 用逗號、頓號或「或」寫你常去的分館。這些分館會排在館藏清單前面，其他分館仍會出現。不需要就拿掉整段 `env`。

## 怎麼問

用一句話描述你要找的書和條件。例如：

- 「新北市圖有沒有《被討厭的勇氣》？哪幾館在架上？」
- 「ISBN 9789861755267 的索書號是什麼，板橋或總館借得到嗎？」
- 「出版者是方智、主題跟習慣有關的書，先給我五本。」
- 「這份書單幫我看在架狀況：人類大歷史、被討厭的勇氣、原子習慣。」

第一句會先搜尋，再拿書目編號查各分館。第二句可以用 ISBN 對上同一本書，並只看你點名的分館。第三句用出版者或主題縮小範圍。第四句一次查多本，某一本查不到，其他本仍會繼續。

## 有什麼功能

### 搜尋書目 `search_books`

用書名、作者、ISBN、出版者或主題找書。完全對上這次查詢欄位的書會排前面；同一本書有多筆重複書目時，才依實際冊數和在架冊數分先後。其餘結果維持館方順序。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN、出版者或主題 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn`、`publisher`、`subject` |
| `limit` | 否 | 回傳 1–20 筆，預設 5 |
| `offset` | 否 | 略過前面幾筆，預設 0。一次最多整理前 100 筆 |

每一筆包含書目編號、書名、作者、出版者、出版年、ISBN、館藏頁網址，以及總冊數、在架冊數、預約人數。看到想要的書之後，用它的 `bib_id` 查分館。

### 查各分館 `get_book_holdings`

看同一本書在各分館的索書號、狀態、可否預約和應還日。複本很多時，先看摘要，再用 `holdings_limit` 少收一些明細。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books` 回傳的書目編號 |
| `branch_filter` | 否 | 分館名稱關鍵字。多個名稱用「或」、頓號或逗號分隔，例如 `板橋或總館` |
| `only_available` | 否 | `true` 時只列出目前在架上的複本 |
| `holdings_limit` | 否 | 明細最多幾筆，1–200。不填則列出全部符合的複本 |

摘要始終涵蓋篩選後的每一本複本：

- `status_counts`：每種狀態有幾本。
- `branch_summary`：每個分館的冊數、在架冊數，以及該館借出複本的最早應還日。
- `earliest_due_date`：所有已借出複本裡最早的應還日。
- `holdings_omitted`：明細被上限截掉的筆數。

每筆複本有分館、館藏地、索書號、狀態、應還日，以及 `reservable`。`reservable` 為 true 代表館方允許預約這一本，常見於已借出或預約保留；在架上的複本通常是 false。

分館過濾和「只看在架」只影響清單與摘要。`total_copies`、`available_copies`、`reservation_count` 仍是整本書的數字。在架上的複本會排在前面；有設定常用分館時，那些分館再排得更前。

館方的「在架」「借出」「預約保留」會寫成「在架上」「已借出」「預約中」。配送中、跨館轉送中、遺失處理等其他狀態保留原文。

### 批次書單 `check_reading_list`

一次查多個關鍵字，整理成同一份總表。書名、作者、ISBN 都可以。參數和上面兩個工具相同。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `titles` | 是 | 關鍵字陣列，或用換行、頓號、分號分隔的文字。一次最多 10 筆 |
| `search_type` | 否 | 和 `search_books` 相同。看起來像 ISBN 的項目會改以 ISBN 查，除非類型指定為作者 |
| `branch_filter` | 否 | 和 `get_book_holdings` 相同 |
| `only_available` | 否 | 和 `get_book_holdings` 相同 |

每一列帶著對上的書目、整本書的冊數與預約人數、狀態統計、分館摘要和最早應還日。明細最多列 20 筆，其餘記在 `holdings_omitted`。某一筆逾時、改版或查無資料時，那一列自帶說明，後面的書繼續查。

## 沒查到的時候

查無資料仍是一次成功的查詢：清單是空的，並附上中文說明，例如查無這個關鍵字、查無這個書目編號，或你指定的分館目前沒有在架上的複本。

連線或格式出問題時，工具會回傳錯誤碼和可以手動打開的查詢網址：

| 代碼 | 意思 |
| --- | --- |
| `NETWORK_TIMEOUT` | 超過 10 秒沒有回應 |
| `HTTP_ERROR` | 圖書館主機暫時無法連線 |
| `PARSE_ERROR` | 回應格式和預期不同，多半是館方網站改版 |

## 查詢節奏

- 直接向館方公開 API 查詢，不開啟瀏覽器。
- 每次請求至少間隔 0.6 秒。
- 相同查詢在記憶體保留 8 分鐘。
- 單次請求超過 10 秒會中止。

## 開發

```bash
npm test
npm run build
```

`npm start` 會以 MCP stdio 模式等待客戶端。日常使用請從上面的 MCP 設定啟動。
