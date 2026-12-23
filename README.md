<p align="center">
  <img src="assets/icon.png" width="128" alt="館藏查詢圖示：打開的書、書籤與放大鏡">
</p>

# 臺灣公共圖書館館藏查詢（tw-library-mcp）

[![M8ven Score](https://m8ven.ai/badge/mcp/malilion-tw-library-mcp-7769eq?v=ae31b80ab76820660db016201c3ef7f9)](https://m8ven.ai/mcp/malilion-tw-library-mcp-7769eq?s=readme)

給 AI 助手用的 MCP server。接上之後用中文直接問：有沒有這本書、哪一館在架上、什麼時候還、多少人在排隊、有沒有電子書、最近有什麼新書和熱門書。

只查公開目錄，不處理登入、借閱、預約、續借和個人紀錄。

## 支援的圖書館

| 來源 | 紙本館藏 | 電子書 | 排行 | 新書 | 書展 | 公告 |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| 新北市立圖書館 | ✓ | | | ✓ | | ✓ |
| 國立公共資訊圖書館（台中總館、黎明、中興） | ✓ | | ✓ | ✓ | ✓ | ✓ |
| 國資圖電子書服務平台 | | ✓ | ✓ | ✓ | ✓ | ✓ |
| 台灣雲端書庫（新北市、教育雲） | | ✓ | ✓ | ✓ | ✓ | ✓ |
| 國家圖書館臺灣華文電子書庫 | | ✓ | | | | |

HyRead 電子書尚未支援：書店和國資圖的 HyRead 站有 Cloudflare 驗證會擋程式查詢，新北市圖的站無法從開發環境連線確認介面。

## 安裝

需要 Node.js 20 以上。

```bash
git clone https://github.com/malilion/tw-library-mcp.git
```

```bash
cd tw-library-mcp && npm install && npm run build
```

把 `dist/index.js` 的絕對路徑寫進客戶端的 MCP 設定，存檔後重新載入：

```json
{
  "mcpServers": {
    "tw-library": {
      "command": "node",
      "args": ["/absolute/path/to/tw-library-mcp/dist/index.js"],
      "env": {
        "NTPC_PREFERRED_BRANCHES": "板橋,總館",
        "NLPI_PREFERRED_BRANCHES": "黎明"
      }
    }
  }
}
```

- 設定檔位置：Claude Desktop 在 macOS 是 `~/Library/Application Support/Claude/claude_desktop_config.json`，Windows 是 `%APPDATA%\Claude\claude_desktop_config.json`；Cursor 是 `~/.cursor/mcp.json` 或專案的 `.cursor/mcp.json`。
- `env` 可省略。填了常去的分館（逗號、頓號或「或」分隔），那些分館會排在館藏清單前面。
- 程式由客戶端用 stdio 啟動，不用在終端機另外開著。

想讓手機或 claude.ai 網頁版也能用，見[遠端模式](docs/remote.md)。

## 怎麼問

- 「新北市圖有沒有《被討厭的勇氣》？哪幾館在架上？」
- 「這份書單幫我看在架狀況：人類大歷史、被討厭的勇氣、原子習慣。」
- 「《原子習慣》在講什麼？有電子書嗎？」
- 「國資圖現在大家都在排隊等哪些書？」
- 「新北市圖總館這個月進了哪些新書？」
- 「今周刊最新幾期在台灣雲端書庫借得到嗎？」
- 「三重五常分館這幾天有沒有開？」

查不到時，AI 助手會自己換關鍵字、主題詞或改查別的館再試。

## 工具

| 工具 | 用途 |
| --- | --- |
| `search_books` | 用書名、作者、ISBN、出版者或主題找紙本書 |
| `get_book_holdings` | 一本書在各分館的索書號、狀態、應還日 |
| `check_reading_list` | 一次查最多 10 本書的在架狀況 |
| `get_book_details` | 紙本書的簡介、目次、主題詞、預約人數 |
| `search_ebooks` | 同時查各電子書平台，可做書內全文檢索 |
| `get_ebook_details` | 電子書的簡介、目次、授權與可借冊數 |
| `browse_ebook_categories` | 電子書分類瀏覽、雜誌各期 |
| `get_hot_books` | 熱門借閱、預約、點閱排行 |
| `get_new_books` | 新書通報 |
| `get_book_exhibitions` | 主題書展與推薦書單 |
| `get_hot_keywords` | 熱門搜尋詞 |
| `get_library_news` | 公告：臨時閉館、施工、活動 |
| `list_branches` | 分館名稱與代號 |

參數、回傳欄位、錯誤碼和查詢節奏見[工具參考](docs/tools.md)。

## 開發

```bash
npm test
```

```bash
npm run build
```

`npm start` 以 stdio 模式啟動，`npm run start:http` 以遠端模式啟動。

| 檔案 | 內容 |
| --- | --- |
| `src/server.ts` | 工具定義與給 AI 助手的說明 |
| `src/index.ts`、`src/http-server.ts` | stdio 與 HTTP 入口 |
| `src/catalog.ts`、`src/client.ts` | 新北市立圖書館 |
| `src/sources/` | 國資圖、電子書平台；`*Extras.ts` 是排行、新書、書展等 |
| `src/discover.ts` | 探索類工具對到哪個來源 |
| `src/http.ts` | 共用的排隊、快取、逾時與錯誤處理 |
| `test/` | 單元測試 |

[`docs/ntpc-library-mcp-prd.md`](docs/ntpc-library-mcp-prd.md) 是專案初期只做新北市圖時的需求文件。版本紀錄見 [CHANGELOG](CHANGELOG.md)。

## 問題回報

館方網站改版時可能出現 `PARSE_ERROR`。遇到問題請到 [GitHub Issues](https://github.com/malilion/tw-library-mcp/issues) 回報，附上工具、參數和錯誤訊息。安全性問題請照 [SECURITY.md](SECURITY.md) 私下回報。

## 聲明

這是個人開發的非官方工具，和新北市立圖書館、國立公共資訊圖書館、國家圖書館及各電子書平台都沒有關係，也沒有得到它們的背書。

- 書目、館藏和電子書資料的權利屬於各館與平台，這個工具只是代為查詢它們公開的目錄，不保證資料正確或即時。借書前請以圖書館網站為準。
- 程式內建的請求間隔和快取是為了不增加館方主機負擔，請不要調低，也不要拿來大量抓取資料。
- 館方網站或介面改版時，查詢可能失效。

## 授權

[MIT](LICENSE)
