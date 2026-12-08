<p align="center">
  <img src="assets/icon.png" width="128" alt="館藏查詢圖示：打開的書、書籤與放大鏡">
</p>

# 臺灣公共圖書館館藏查詢（tw-library-mcp）

給 AI 助手用的 MCP server。接上之後，用平常的中文問圖書館的公開目錄就好：有沒有這本書、哪一分館在架上、索書號、最早什麼時候還、已經有多少人預約、這本書在講什麼、有沒有電子書可以借，以及最近進了什麼新書、哪些書最多人借、有什麼主題書展。

| 想做的事 | 工具 | 新北市圖 | 國資圖紙本 | 國資圖電子書 | 台灣雲端書庫 | 臺灣華文電子書庫 |
| --- | --- | :-: | :-: | :-: | :-: | :-: |
| 找書、查各分館、批次書單 | `search_books`、`get_book_holdings`、`check_reading_list` | ✓ | ✓ | | | |
| 書的簡介、目次、預約人數 | `get_book_details` | ✓ | ✓ | | | |
| 找電子書（含書內全文檢索） | `search_ebooks` | | | ✓ | ✓ | ✓ |
| 電子書的簡介、目次、授權冊數 | `get_ebook_details` | | | ✓ | ✓ | ✓ |
| 熱門排行 | `get_hot_books` | | ✓ | ✓ | ✓ | |
| 新書 | `get_new_books` | ✓ | ✓ | ✓ | ✓ | |
| 主題書展、好書書單 | `get_book_exhibitions` | | ✓ | ✓ | ✓ | |
| 分類瀏覽、雜誌最新幾期 | `browse_ebook_categories` | | | ✓ | ✓ | ✓ |
| 熱門搜尋詞 | `get_hot_keywords` | ✓ | ✓ | ✓ | | |
| 公告（閉館、施工、活動） | `get_library_news` | ✓ | ✓ | ✓ | ✓ | |
| 分館清單 | `list_branches` | ✓ | ✓ | | | |

國立公共資訊圖書館包含台中總館、黎明分館和南投中興分館；台灣雲端書庫有新北市和教育雲電子書兩個館。

只查公開目錄。登入、借閱、預約、續借和個人借閱紀錄都不在這裡。

有兩種用法：

- **本機**：在自己的電腦上用 Claude Desktop、Cursor 等客戶端，由客戶端啟動程式（stdio）。最簡單，見「本機使用」。
- **遠端**：架在主機上，手機和 claude.ai 網頁版也能連（Streamable HTTP）。見「遠端模式」。

## 本機使用

需要 Node.js 20 以上。先取得程式碼：

```bash
git clone https://github.com/malilion/tw-library-mcp.git
```

```bash
cd tw-library-mcp
```

安裝並建置：

```bash
npm install
```

```bash
npm run build
```

建置完成後，把 `dist/index.js` 的絕對路徑寫進 MCP 設定。Claude Desktop 的設定檔在 macOS 是 `~/Library/Application Support/Claude/claude_desktop_config.json`，Windows 是 `%APPDATA%\Claude\claude_desktop_config.json`。Cursor 可以用 `~/.cursor/mcp.json`，或專案裡的 `.cursor/mcp.json`。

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

把路徑換成你電腦上 `dist/index.js` 的實際位置，存檔後重新載入 MCP。之後直接在對話裡問，客戶端會自己呼叫工具。這個程式走 stdio，不要在終端機另外開著它。

`NTPC_PREFERRED_BRANCHES`（新北市圖）和 `NLPI_PREFERRED_BRANCHES`（國資圖）寫你常去的分館，用逗號、頓號或「或」分隔。這些分館會排在館藏清單前面，其他分館仍會列出。不需要就拿掉整段 `env`。

## 怎麼問

用一句話描述你要找的書和條件。例如：

- 「新北市圖有沒有《被討厭的勇氣》？哪幾館在架上？」
- 「ISBN 9789861755267 的索書號是什麼，板橋或總館借得到嗎？」
- 「出版者是方智、主題跟習慣有關的書，先給我五本。」
- 「這份書單幫我看在架狀況：人類大歷史、被討厭的勇氣、原子習慣。」
- 「國資圖黎明分館有沒有《被討厭的勇氣》？」
- 「《原子習慣》有電子書嗎？哪個平台現在借得到？」
- 「國資圖最近最多人借的書是哪些？現在大家都在排隊等哪些書？」
- 「新北市圖總館這個月進了哪些新書？」
- 「《原子習慣》在講什麼？新北市圖有多少人在排隊？」
- 「有沒有跟理財有關的電子書書展？」
- 「今周刊最新幾期在台灣雲端書庫借得到嗎？」
- 「三重五常分館這幾天有沒有開？」
- 「哪些電子書裡有提到 ETF？」

第一句會先搜尋，再拿書目編號查各分館。第二句可以用 ISBN 對上同一本書，並只看你點名的分館。第三句用出版者或主題縮小範圍。第四句一次查多本，某一本查不到，其他本仍會繼續。第五句改查國資圖紙本。第六句同時查各電子書平台。第七句列出國資圖的熱門借閱和熱門預約排行。後面幾句分別用到新書、書目詳情、書展、雜誌分類、公告和書內全文檢索。

## 有什麼功能

### 搜尋書目 `search_books`

用書名、作者、ISBN、出版者或主題找書。完全對上這次查詢欄位的書會排前面；同一本書有多筆重複書目時，才依實際冊數和在架冊數分先後。其餘結果維持館方順序。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN、出版者或主題 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn`、`publisher`、`subject` |
| `limit` | 否 | 回傳 1–20 筆，預設 5 |
| `offset` | 否 | 略過前面幾筆，預設 0。一次最多整理前 100 筆 |
| `library` | 否 | `ntpc` 新北市立圖書館（預設）、`nlpi` 國立公共資訊圖書館 |

每一筆包含書目編號、書名、作者、出版者、出版年、ISBN、館藏頁網址，以及總冊數、在架冊數、預約人數。看到想要的書之後，用它的 `bib_id` 查分館。`bib_id` 只在同一館有效，查分館時要帶同一個 `library`。

國資圖只列紙本，電子資源請用 `search_ebooks`。國資圖的搜尋結果沒有 ISBN；冊數、在架冊數和預約人數是逐筆查館藏算出來的，所以 `limit` 大時會慢一些。國資圖的預約人數是各複本預約人數的加總。新北市圖的搜尋結果沒有預約人數，會逐筆向館方補查。

### 查各分館 `get_book_holdings`

看同一本書在各分館的索書號、狀態、可否預約和應還日。複本很多時，先看摘要，再用 `holdings_limit` 少收一些明細。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books` 回傳的書目編號 |
| `branch_filter` | 否 | 分館名稱關鍵字。多個名稱用「或」、頓號或逗號分隔，例如 `板橋或總館` |
| `only_available` | 否 | `true` 時只列出目前在架上的複本 |
| `holdings_limit` | 否 | 明細最多幾筆，1–200。不填則列出全部符合的複本 |
| `library` | 否 | 和 `search_books` 相同 |

摘要始終涵蓋篩選後的每一本複本：

- `status_counts`：每種狀態有幾本。
- `branch_summary`：每個分館的冊數、在架冊數，以及該館借出複本的最早應還日。
- `earliest_due_date`：所有已借出複本裡最早的應還日。
- `holdings_omitted`：明細被上限截掉的筆數。

每筆複本有分館、館藏地、索書號、狀態、應還日，以及 `reservable`。`reservable` 為 true 代表館方允許預約這一本，常見於已借出或預約保留；在架上的複本通常是 false。

分館過濾和「只看在架」只影響清單與摘要。`total_copies`、`available_copies`、`reservation_count` 仍是整本書的數字。在架上的複本會排在前面；有設定常用分館時，那些分館再排得更前。

館方的「在架」「借出」「預約保留」（國資圖是「在架」「已被外借」「預約待取」）會寫成「在架上」「已借出」「預約中」。配送中、跨館轉送中、遺失處理等其他狀態保留原文。

### 批次書單 `check_reading_list`

一次查多個關鍵字，整理成同一份總表。書名、作者、ISBN 都可以。參數和上面兩個工具相同。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `titles` | 是 | 關鍵字陣列，或用換行、頓號、分號分隔的文字。一次最多 10 筆 |
| `search_type` | 否 | 和 `search_books` 相同。看起來像 ISBN 的項目會改以 ISBN 查，除非類型指定為作者 |
| `branch_filter` | 否 | 和 `get_book_holdings` 相同 |
| `only_available` | 否 | 和 `get_book_holdings` 相同 |
| `library` | 否 | 和 `search_books` 相同 |

每一列帶著對上的書目、整本書的冊數與預約人數、狀態統計、分館摘要和最早應還日。明細最多列 20 筆，其餘記在 `holdings_omitted`。某一筆逾時、改版或查無資料時，那一列自帶說明，後面的書繼續查。

### 書目詳情 `get_book_details`

用 `bib_id` 查一本紙本書的詳細書目。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books`、`get_new_books` 或 `get_hot_books` 回傳的書目編號 |
| `library` | 否 | 和 `search_books` 相同 |

回傳作者、版本、出版者、出版年、頁數、叢書、ISBN、主題詞和附註；館方有提供時另附內容簡介（`summary`）、作者介紹（`author_bio`）和目次（`contents`）。也附上總冊數、在架冊數和預約人數，新北市圖另有借出中的冊數。國資圖另附書架上相鄰的幾本書（`related_books`），通常是同主題或同作者。

國資圖的簡介和作者介紹由館方從網路書店引用，可能含有書店的宣傳文字。新北市圖的簡介來自書目的提要欄位，很多書沒有。

### 熱門排行 `get_hot_books`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 否 | `nlpi` 國資圖紙本（預設）、`nlpi_ebook` 國資圖電子書、`ebookservice_ntpc`、`ebookservice_oidc` 台灣雲端書庫、`ntpc`（只會回覆沒有排行） |
| `ranking` | 否 | 只用於 `nlpi`：`borrowed` 熱門借閱（預設）、`reserved` 熱門預約、`viewed` 熱門點閱、`reviewed` 熱門評論 |
| `period` | 否 | 只用於台灣雲端書庫：`daily`、`weekly`、`monthly`（預設） |
| `kind` | 否 | 只用於台灣雲端書庫：`book` 電子書（預設）、`magazine` 雜誌 |
| `limit` | 否 | 回傳 1–50 筆，預設 10 |
| `offset` | 否 | 略過前面幾名，預設 0。名次 `rank` 仍是整份排行的名次 |

每筆有名次、書目編號、書名、`score` 和網址。`score` 的意思每個來源不同，結果裡的 `note` 會寫清楚：

- 國資圖紙本：館方給的熱門度，沒有說明統計期間。熱門借閱裡整套漫畫或整份雜誌只算一筆，所以常排在前面；熱門預約看得出大家正在排隊等的書；熱門點閱是書目頁瀏覽次數；熱門評論只有幾十筆。館方最多給前 100 名。
- 國資圖電子書：首頁的熱門借閱，前 48 名。`score` 是上架以來的累計借閱次數，名次是平台近期的熱門順序，所以不一定照 `score` 排。
- 台灣雲端書庫：`score` 是這段期間的借閱次數。
- 新北市立圖書館沒有公開的排行。單一本書的預約人數可以用 `get_book_details` 查。

### 新書 `get_new_books`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 否 | `ntpc` 新北市圖新書通報（預設）、`nlpi` 國資圖紙本、`nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc` |
| `month` | 否 | 只用於 `ntpc`、`nlpi`：`YYYY-MM`。不填就查本月，本月還沒有資料時改查上個月 |
| `branch` | 否 | 只用於 `ntpc`：分館名稱關鍵字，例如「總館」 |
| `kind` | 否 | 只用於台灣雲端書庫：`book`（預設）或 `magazine`（各雜誌最新一期） |
| `limit`、`offset` | 否 | 回傳 1–50 筆，預設 10；一次最多整理前 100 筆 |

紙本新書附作者、出版者、出版年和 ISBN；電子書平台的新書清單多半只有書名，詳情用 `get_ebook_details`。新北市圖全市的新書通報館方要算很久，這個查詢的逾時放寬到 25 秒；指定分館會快很多。

### 主題書展 `get_book_exhibitions`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 是 | `nlpi` 國資圖館內的實體書展、`nlpi_ebook` 國資圖電子書書展、`ebookservice_ntpc` 台灣雲端書庫的主題書單 |
| `exhibition_id` | 否 | 不填就列出書展；填了就列出書展裡的書 |
| `limit`、`offset` | 否 | 查書展裡的書時用 |

書展清單有名稱、期間、書的數量和簡介。國資圖電子書有些書展底下還有子書展，這種書展本身查不到書，回傳的 `message` 會列出子書展的編號。台灣雲端書庫的書單（好書獎、閱讀節、各縣市推薦書單）是各館共用的，不一定每本新北市都有，借之前用 `get_ebook_details` 確認。

### 電子書分類瀏覽 `browse_ebook_categories`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `platform` | 是 | `nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc`、`taiwanebook` |
| `category_id` | 否 | 不填就回傳分類樹；填了就列出這個分類的書 |
| `limit`、`offset` | 否 | 查分類裡的書時用 |

台灣雲端書庫的雜誌分類底下，每個小類就是一種雜誌，查它會列出各期，最新的在前。臺灣華文電子書庫可以照分類、專集（百人千書、政府出版品）和出版年代瀏覽。

### 電子書詳情 `get_ebook_details`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `platform` | 是 | 平台代號，和取得 `id` 的地方相同 |
| `id` | 是 | `search_ebooks`、`get_new_books`、`get_hot_books` 或 `browse_ebook_categories` 回傳的書目編號 |

回傳作者、譯者、出版者、ISBN、主題、格式，以及平台有提供時的簡介、作者介紹和目次。國資圖電子書另附各館授權冊數、可借冊數、預約人數、累計借閱次數和推薦書；台灣雲端書庫的書各館不同，這個館沒有時會直接說明；臺灣華文電子書庫另附頁數、典藏機構和推薦書，網站沒有簡介。

### 熱門搜尋詞 `get_hot_keywords`、公告 `get_library_news`、分館 `list_branches`

- `get_hot_keywords`：讀者最常搜尋的詞。`sources` 可選 `ntpc`、`nlpi`（附搜尋次數）、`nlpi_ebook`（沒有次數），不填就全部查；`limit` 是每個來源幾個，1–30，預設 10。新北市圖只給前 10 名。
- `get_library_news`：最新公告。新北市圖的公告包括各分館的臨時閉館和施工；國資圖有系統維護和閉館通知；電子書平台多半是活動。`sources` 不填就全部查，`limit` 是每個來源幾則，1–10，預設 5。
- `list_branches`：分館名稱和代號，新北市圖另附郵遞區號。名稱標示閉館的館舍會帶 `closed: true`。

兩館的館藏系統都沒有開放時間，問開放時間時請看圖書館官網。

### 搜尋電子書 `search_ebooks`

一次查幾個電子書平台，每個平台各回一份結果。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN 或出版者 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn`、`publisher`、`fulltext`（書內全文） |
| `platforms` | 否 | 只查哪些平台。不填就全部查 |
| `limit` | 否 | 每個平台回傳 1–20 筆，預設 5 |
| `offset` | 否 | 每個平台略過前面幾筆，預設 0 |
| `only_available` | 否 | 只列現在借得到的書。目前只有國資圖電子書支援 |

| 平台代號 | 平台 | 借閱方式 |
| --- | --- | --- |
| `nlpi_ebook` | 國資圖電子書服務平台 | 有授權冊數和預約人數。國資圖會員都能借「全國公共圖書館(國資圖)」那份授權，縣市授權只給該縣市讀者。借期 14 天 |
| `ebookservice_ntpc` | 台灣雲端書庫@新北市 | 計次借閱，不限人數、不用排隊，所以沒有冊數。新北市圖讀者每月 10 本，借期 14 天 |
| `ebookservice_oidc` | 台灣雲端書庫@教育雲電子書 | 教育雲帳號（師生）使用。計次借閱，一次 3 本，借期 7 天 |
| `taiwanebook` | 國家圖書館臺灣華文電子書庫 | 公開授權，不用登入、不用借，書目頁直接線上閱讀。多為政府出版品與舊籍 |

每筆電子書有書目編號、書名、作者、出版者、出版年、ISBN、類型（`ebook`、`audiobook`、`magazine`）、格式、書目頁網址，以及 `total_copies`、`available_copies`、`reservation_count`、`can_borrow_now`。平台沒有提供的數字是 `null`。國資圖另附 `licenses`，列出每個圖書館的授權冊數與可借冊數；`can_borrow_now` 是一般國資圖會員現在能不能直接借。

臺灣華文電子書庫的全欄位檢索會把整個關鍵字當成一個詞組（和網站的簡易檢索相同），書名、作者、出版者、ISBN 則用網站的進階檢索。網站每頁 10 筆，偶爾回 503 或連線失敗，會自動重試兩次。

台灣雲端書庫只有書名和全欄位兩種檢索。作者、出版者、ISBN 會先用全欄位查，再在結果裡篩一次。國資圖電子書沒有單獨的類型欄位，有聲書和雜誌是從書名判斷的。

`fulltext` 比對的是電子書的內文，不是書目，適合找「書裡有提到某個概念」的書。國資圖電子書會附上內文裡對上的段落（`matched_text`）；台灣雲端書庫只回書目；臺灣華文電子書庫不支援。

某個平台查無資料時帶 `message`，連線失敗時帶 `error`，其他平台照常回傳。

HyRead 電子書還沒有接上，原因見「尚未支援」。

## 沒查到的時候

館方目錄只做關鍵字比對，不懂語意。伺服器會在給 AI 助手的說明裡要求它：先把讀者的描述拆成書上可能出現的詞；查無資料時，依序改用較短的核心詞、近義詞或中英文寫法、館方主題詞（`search_type: "subject"`，例如「搜尋引擎」「網路行銷」）、作者或出版者、另一館或電子書平台再試，並說明換了哪些詞。

查無資料仍是一次成功的查詢：清單是空的，並附上中文說明，例如查無這個關鍵字、查無這個書目編號，或你指定的分館目前沒有在架上的複本。

連線或格式出問題時，工具會回傳錯誤碼和可以手動打開的查詢網址：

| 代碼 | 意思 |
| --- | --- |
| `NETWORK_TIMEOUT` | 超過 10 秒沒有回應 |
| `HTTP_ERROR` | 圖書館主機暫時無法連線 |
| `PARSE_ERROR` | 回應格式和預期不同，多半是館方網站改版 |

## 遠端模式

同一套工具用 HTTP 提供，網址是 `/mcp`。採無狀態的 Streamable HTTP：每個請求各自處理，不保留 session。

先在本機試跑。產生一組密鑰並記下來，連線時要用：

```bash
export MCP_AUTH_TOKEN=$(openssl rand -hex 32)
```

```bash
echo $MCP_AUTH_TOKEN
```

```bash
npm run build && npm run start:http
```

服務會在 `http://0.0.0.0:8787/mcp` 等待連線。

| 環境變數 | 說明 |
| --- | --- |
| `MCP_AUTH_TOKEN` | 連線密鑰，至少 16 個字元。對外開放時必填；沒設定時只接受本機連線 |
| `PORT` | 埠號，預設 8787 |
| `HOST` | 監聽位址。有密鑰時預設 `0.0.0.0`，沒有時預設 `127.0.0.1` |
| `MCP_RATE_LIMIT_PER_CLIENT` | 每個來源 IP 每分鐘最多幾次工具呼叫，預設 30 |
| `MCP_RATE_LIMIT_GLOBAL` | 全站每分鐘最多幾次工具呼叫，預設 120 |
| `MCP_CLIENT_IP_HEADER` | 代理提供的來源 IP 標頭，例如 Fly.io 的 `fly-client-ip`。設定時優先使用 |
| `MCP_TRUST_PROXY` | 設 `1` 時從 `X-Forwarded-For` 最右邊一段取來源 IP。只在反向代理後面才開 |
| `NTPC_PREFERRED_BRANCHES`、`NLPI_PREFERRED_BRANCHES` | 網址沒帶分館參數時的預設常用分館 |

客戶端帶密鑰的方式有兩種：`Authorization: Bearer <密鑰>` 標頭，或不能自訂標頭時放在網址 `?key=<密鑰>`。放在網址的密鑰可能出現在代理或客戶端的紀錄裡，能用標頭就用標頭。

每個人的常用分館用網址參數設定：

```
https://你的主機/mcp?key=<密鑰>&ntpc_branches=板橋,總館&nlpi_branches=黎明
```

- 所有連線共用同一份館方連線、快取和排隊，人多時館方主機收到的流量不會跟著人數倍增。
- 只有工具呼叫計入限流，連線握手和列出工具不算。超過時回 HTTP 429 和 `Retry-After`。
- `/healthz` 不需要密鑰，給部署平台做健康檢查。
- 不提供 GET 串流和 session，GET `/mcp` 會回 405。
- 目前只有一組共用密鑰，適合自己和少數人使用。要開放給很多人，建議另外加上 OAuth 或 Cloudflare Access。

### 部署到 Fly.io（東京）

專案附有 `Dockerfile` 和 `fly.toml`。先安裝 [flyctl](https://fly.io/docs/flyctl/install/) 並登入：

```bash
fly auth login
```

把 `fly.toml` 裡的 `app` 改成你自己的名稱（在 Fly.io 上不能重複），然後建立 app：

```bash
fly apps create 你的app名稱
```

產生連線密鑰並先存進密碼管理器。Fly 的 secrets 設定後就看不到原文：

```bash
openssl rand -hex 32
```

```bash
fly secrets set MCP_AUTH_TOKEN=剛才產生的密鑰
```

部署。`--ha=false` 只開一台機器，因為限流計數存在記憶體裡，多台會各算各的：

```bash
fly deploy --ha=false
```

確認服務正常：

```bash
curl https://你的app名稱.fly.dev/healthz
```

連線網址是 `https://你的app名稱.fly.dev/mcp`。`fly.toml` 設定成沒人用時自動停機、有請求時再開機，所以閒置後的第一個請求會慢幾秒。要一直開著，把 `min_machines_running` 改成 `1`。

## 查詢節奏

- 直接向館方公開 API 查詢，不開啟瀏覽器。
- 同一個館方主機的請求排隊：新北市圖至少間隔 0.6 秒，國資圖 0.3 秒，國資圖電子書和台灣雲端書庫 0.4 秒，臺灣華文電子書庫 0.5 秒。
- 相同查詢在記憶體保留 8 分鐘。
- 單次請求超過 10 秒會中止；臺灣華文電子書庫的結果頁較大，放寬到 20 秒；新北市圖全市的新書通報放寬到 25 秒。

## 尚未支援

HyRead 電子書（`ebook.hyread.com.tw`、`ntpc.ebook.hyread.com.tw`、`nlpi.ebook.hyread.com.tw`）還沒有接上。HyRead 書店和國資圖的 HyRead 站有 Cloudflare 驗證，會擋程式查詢；新北市圖的 HyRead 站從開發環境連不上，無法確認它的查詢介面。國資圖電子書服務平台的書目已經涵蓋國資圖授權的電子書。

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
| `src/server.ts` | 工具定義與給 AI 助手的使用說明，兩種模式共用 |
| `src/index.ts` | stdio 入口 |
| `src/http-server.ts` | HTTP 入口：密鑰驗證、限流、網址參數 |
| `src/catalog.ts`、`src/client.ts` | 新北市立圖書館的搜尋與館藏 |
| `src/sources/nlpiIpac.ts` | 國資圖紙本的搜尋與館藏 |
| `src/sources/nlpiEbook.ts` | 國資圖電子書服務平台的搜尋 |
| `src/sources/ebookservice.ts` | 台灣雲端書庫的搜尋 |
| `src/sources/taiwanEbook.ts` | 臺灣華文電子書庫的搜尋 |
| `src/sources/ebook.ts` | 同時查多個電子書平台 |
| `src/sources/*Extras.ts` | 各來源的排行、新書、書展、分類、公告、分館和書目詳情 |
| `src/discover.ts` | 上面這些功能各自對到哪個來源 |
| `src/sources/listing.ts` | 清單類結果共用的 HTML 轉文字、截字等工具 |
| `src/http.ts` | 共用的排隊、快取、逾時與錯誤處理 |
| `src/format.ts`、`src/errors.ts`、`src/types.ts` | 文字整理、錯誤碼與共用型別 |
| `test/` | 單元測試（`npm test`） |

`ntpc-library-mcp-prd.md` 是專案剛開始、只做新北市圖時的需求文件，保留作為紀錄。

館方網站改版時，查詢可能回 `PARSE_ERROR`。遇到這種情況或其他問題，請到 [GitHub Issues](https://github.com/malilion/tw-library-mcp/issues) 回報，附上用的工具、參數和錯誤訊息。

## 版本紀錄

| 版本 | 內容 |
| --- | --- |
| 1.4.0 | 新增 `get_book_details`、`get_ebook_details`、`get_new_books`、`get_book_exhibitions`、`browse_ebook_categories`、`get_hot_keywords`、`get_library_news`、`list_branches`；`search_ebooks` 加上書內全文檢索；`get_hot_books` 改成借閱、預約、點閱、評論四種排行，並加上國資圖電子書和台灣雲端書庫。修正：國資圖排行類型原本標錯；新北市圖的預約人數原本誤用「可預約冊數」，改用館方的預約人數 |
| 1.3.0 | 新增 `get_hot_books`：國資圖熱門借閱排行 |
| 1.2.0 | 新增遠端 HTTP 模式、Dockerfile 與 Fly.io 部署設定；專案改名為 `tw-library-mcp` |
| 1.1.0 | 新增國資圖紙本館藏（`library: "nlpi"`）與 `search_ebooks`（國資圖電子書、台灣雲端書庫、臺灣華文電子書庫）；查無資料時的重試提示 |
| 1.0.0 | 新北市立圖書館館藏查詢：`search_books`、`get_book_holdings`、`check_reading_list` |
