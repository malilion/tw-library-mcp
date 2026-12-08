# 工具參考

每個工具的參數與回傳內容。概覽請看 [README](../README.md)。

- [紙本館藏](#紙本館藏)：`search_books`、`get_book_holdings`、`check_reading_list`、`get_book_details`
- [電子書](#電子書)：`search_ebooks`、`get_ebook_details`、`browse_ebook_categories`
- [探索](#探索)：`get_hot_books`、`get_new_books`、`get_book_exhibitions`、`get_hot_keywords`、`get_library_news`、`list_branches`
- [查無資料與錯誤](#查無資料與錯誤)

紙本工具的 `library` 參數：`ntpc` 新北市立圖書館（預設）、`nlpi` 國立公共資訊圖書館。電子書平台代號見 [`search_ebooks`](#搜尋電子書-search_ebooks)。

## 紙本館藏

### 搜尋書目 `search_books`

用書名、作者、ISBN、出版者或主題找書。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN、出版者或主題 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn`、`publisher`、`subject` |
| `limit` | 否 | 1–20 筆，預設 5 |
| `offset` | 否 | 略過前面幾筆，預設 0。最多整理前 100 筆 |
| `library` | 否 | `ntpc`（預設）或 `nlpi` |

每筆有書目編號（`bib_id`）、書名、作者、出版者、出版年、ISBN、館藏頁網址，以及總冊數、在架冊數、預約人數。`bib_id` 只在同一館有效。

- 排序：完全對上查詢欄位的書排前面；同一本書有多筆重複書目時，依冊數和在架冊數排。其餘維持館方順序。
- 國資圖只列紙本，沒有 ISBN；冊數和預約人數逐筆查館藏算出，`limit` 大時較慢。預約人數是各複本的加總。
- 新北市圖的搜尋結果沒有預約人數，會逐筆向館方補查。

### 查各分館 `get_book_holdings`

同一本書在各分館的索書號、狀態、可否預約和應還日。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books` 回傳的書目編號 |
| `branch_filter` | 否 | 分館名稱關鍵字，多個用「或」、頓號或逗號分隔，例如 `板橋或總館` |
| `only_available` | 否 | `true` 時只列在架上的複本 |
| `holdings_limit` | 否 | 明細最多幾筆，1–200。不填列出全部 |
| `library` | 否 | 和取得 `bib_id` 時相同 |

摘要涵蓋篩選後的每一本複本：

- `status_counts`：各狀態幾本。
- `branch_summary`：各分館的冊數、在架冊數和最早應還日。
- `earliest_due_date`：已借出複本裡最早的應還日。
- `holdings_omitted`：明細被截掉的筆數。

每筆複本有分館、館藏地、索書號、狀態、應還日和 `reservable`（館方是否允許預約這一本；在架的通常是 false）。

- 篩選只影響清單與摘要；`total_copies`、`available_copies`、`reservation_count` 仍是整本書的數字。
- 在架的複本排前面，設定的常用分館再更前。
- 狀態統一寫成「在架上」「已借出」「預約中」，其他狀態（配送中、遺失處理等）保留原文。

### 批次書單 `check_reading_list`

一次查多本書，整理成一份總表。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `titles` | 是 | 關鍵字陣列，或用換行、頓號、分號分隔的文字，最多 10 筆 |
| `search_type` | 否 | 同 `search_books`。像 ISBN 的項目自動改用 ISBN 查（指定作者時除外） |
| `branch_filter`、`only_available` | 否 | 同 `get_book_holdings` |
| `library` | 否 | `ntpc`（預設）或 `nlpi` |

每列有對上的書目、冊數、預約人數、狀態統計、分館摘要和最早應還日，明細最多 20 筆。某一本出錯或查無資料時，那一列自帶說明，其他書照常查。

### 書目詳情 `get_book_details`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `bib_id` | 是 | `search_books`、`get_new_books` 或 `get_hot_books` 回傳的書目編號 |
| `library` | 否 | `ntpc`（預設）或 `nlpi` |

回傳作者、版本、出版者、出版年、頁數、叢書、ISBN、主題詞、附註，以及冊數和預約人數。館方有提供時另附簡介（`summary`）、作者介紹（`author_bio`）、目次（`contents`）。

- 新北市圖另有借出中冊數；簡介來自書目提要欄位，很多書沒有。
- 國資圖另附書架上相鄰的書（`related_books`）；簡介引用自網路書店，可能含宣傳文字。

## 電子書

### 搜尋電子書 `search_ebooks`

一次查多個平台，每個平台各回一份結果。

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `keyword` | 是 | 書名、作者、ISBN 或出版者 |
| `search_type` | 否 | `all`（預設）、`title`、`author`、`isbn`、`publisher`、`fulltext`（書內全文） |
| `platforms` | 否 | 只查哪些平台，不填全部查 |
| `limit` | 否 | 每個平台 1–20 筆，預設 5 |
| `offset` | 否 | 每個平台略過幾筆，預設 0 |
| `only_available` | 否 | 只列現在借得到的書，目前只有國資圖電子書支援 |

| 平台代號 | 平台 | 借閱方式 |
| --- | --- | --- |
| `nlpi_ebook` | 國資圖電子書服務平台 | 有授權冊數和預約。國資圖會員可借「全國公共圖書館(國資圖)」授權，縣市授權限該縣市讀者。借期 14 天 |
| `ebookservice_ntpc` | 台灣雲端書庫@新北市 | 計次借閱，不用排隊。新北市圖讀者每月 10 本，借期 14 天 |
| `ebookservice_oidc` | 台灣雲端書庫@教育雲電子書 | 教育雲帳號（師生）使用，一次 3 本，借期 7 天 |
| `taiwanebook` | 國家圖書館臺灣華文電子書庫 | 公開授權，免登入直接線上閱讀。多為政府出版品與舊籍 |

每筆有書目編號、書名、作者、出版者、出版年、ISBN、類型（`ebook`、`audiobook`、`magazine`）、格式、網址，以及 `total_copies`、`available_copies`、`reservation_count`、`can_borrow_now`（平台沒提供時為 `null`）。國資圖另附各館授權明細 `licenses`。

- `fulltext` 比對內文而非書目。國資圖附上對上的段落（`matched_text`）；台灣雲端書庫只回書目；臺灣華文電子書庫不支援。
- 台灣雲端書庫只有書名和全欄位檢索，其他欄位先用全欄位查再篩選。
- 國資圖電子書的有聲書、雜誌類型由書名判斷。
- 臺灣華文電子書庫偶爾回 503，會自動重試兩次。
- 某個平台查無資料時帶 `message`，連線失敗帶 `error`，不影響其他平台。

### 電子書詳情 `get_ebook_details`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `platform` | 是 | 平台代號，和取得 `id` 的地方相同 |
| `id` | 是 | `search_ebooks`、`get_new_books`、`get_hot_books` 或 `browse_ebook_categories` 回傳的編號 |

回傳作者、譯者、出版者、ISBN、主題、格式，以及平台有提供時的簡介、作者介紹、目次。

- 國資圖電子書：另附各館授權冊數、可借冊數、預約人數、累計借閱次數和推薦書。
- 台灣雲端書庫：這個館沒有這本書時會直接說明。
- 臺灣華文電子書庫：另附頁數、典藏機構和推薦書，沒有簡介。

### 分類瀏覽 `browse_ebook_categories`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `platform` | 是 | `nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc`、`taiwanebook` |
| `category_id` | 否 | 不填回傳分類樹；填了列出該分類的書 |
| `limit`、`offset` | 否 | 列書時用 |

台灣雲端書庫的雜誌小類就是一種雜誌，查它會列出各期（最新在前）。臺灣華文電子書庫可依分類、專集（百人千書、政府出版品）和出版年代瀏覽。

## 探索

### 熱門排行 `get_hot_books`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 否 | `nlpi`（預設）、`nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc`；`ntpc` 只會回覆沒有排行 |
| `ranking` | 否 | 只用於 `nlpi`：`borrowed` 借閱（預設）、`reserved` 預約、`viewed` 點閱、`reviewed` 評論 |
| `period` | 否 | 只用於台灣雲端書庫：`daily`、`weekly`、`monthly`（預設） |
| `kind` | 否 | 只用於台灣雲端書庫：`book`（預設）、`magazine` |
| `limit` | 否 | 1–50 筆，預設 10 |
| `offset` | 否 | 略過前面幾名；`rank` 仍是整份排行的名次 |

每筆有名次、書目編號、書名、`score` 和網址。`score` 的意思因來源而異，結果的 `note` 會說明：

- 國資圖紙本：館方熱門度，未說明統計期間，最多前 100 名。借閱排行裡整套漫畫或雜誌算一筆，常排前面；預約排行看得出大家在排隊等的書。
- 國資圖電子書：首頁熱門借閱前 48 名。`score` 是累計借閱次數，名次是近期熱門順序，兩者不一定一致。
- 台灣雲端書庫：`score` 是該期間的借閱次數。
- 新北市圖沒有公開排行，單本預約人數用 `get_book_details` 查。

### 新書 `get_new_books`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 否 | `ntpc` 新書通報（預設）、`nlpi`、`nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc` |
| `month` | 否 | 只用於 `ntpc`、`nlpi`：`YYYY-MM`。不填查本月，本月沒資料時改查上月 |
| `branch` | 否 | 只用於 `ntpc`：分館名稱關鍵字，例如「總館」 |
| `kind` | 否 | 只用於台灣雲端書庫：`book`（預設）或 `magazine`（各雜誌最新一期） |
| `limit`、`offset` | 否 | 1–50 筆，預設 10；最多整理前 100 筆 |

紙本新書附作者、出版者、出版年和 ISBN；電子書新書多半只有書名，詳情用 `get_ebook_details`。新北市圖全市新書通報很慢，逾時放寬到 25 秒，指定分館會快很多。

### 主題書展 `get_book_exhibitions`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 是 | `nlpi` 實體書展、`nlpi_ebook` 電子書書展、`ebookservice_ntpc` 台灣雲端書庫主題書單 |
| `exhibition_id` | 否 | 不填列出書展；填了列出書展裡的書 |
| `limit`、`offset` | 否 | 列書時用 |

書展清單有名稱、期間、書的數量和簡介。國資圖電子書的部分書展底下只有子書展，`message` 會列出子書展編號。台灣雲端書庫的書單各館共用，借之前用 `get_ebook_details` 確認新北市有沒有。

### 熱門搜尋詞 `get_hot_keywords`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `sources` | 否 | `ntpc`、`nlpi`（附搜尋次數）、`nlpi_ebook`，不填全部查 |
| `limit` | 否 | 每個來源 1–30 個，預設 10。新北市圖只給前 10 名 |

### 公告 `get_library_news`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `sources` | 否 | `ntpc`、`nlpi`、`nlpi_ebook`、`ebookservice_ntpc`、`ebookservice_oidc`，不填全部查 |
| `limit` | 否 | 每個來源 1–10 則，預設 5 |

新北市圖的公告包括各分館臨時閉館和施工；國資圖有系統維護和閉館通知；電子書平台多半是活動。兩館系統都沒有開放時間，請看圖書館官網。

### 分館 `list_branches`

| 參數 | 必填 | 說明 |
| --- | --- | --- |
| `library` | 否 | `ntpc`（預設）或 `nlpi` |

列出分館名稱和代號，新北市圖另附郵遞區號。閉館的館舍帶 `closed: true`。

## 查無資料與錯誤

館方目錄只做關鍵字比對。伺服器給 AI 助手的說明會要求它：先把描述拆成書上可能出現的詞；查無資料時，依序改用較短的核心詞、近義詞或中英文寫法、主題詞（`search_type: "subject"`）、作者或出版者、另一館或電子書平台再試，並說明換了哪些詞。

查無資料算成功：清單為空並附中文說明。連線或格式出問題時，回傳錯誤碼和可手動打開的查詢網址：

| 代碼 | 意思 |
| --- | --- |
| `NETWORK_TIMEOUT` | 超過逾時沒有回應（一般 10 秒） |
| `HTTP_ERROR` | 圖書館主機暫時無法連線 |
| `PARSE_ERROR` | 回應格式和預期不同，多半是館方網站改版 |

### 查詢節奏

- 直接呼叫館方公開 API，不開瀏覽器。
- 同一主機的請求排隊：新北市圖間隔 0.6 秒，國資圖 0.3 秒，國資圖電子書和台灣雲端書庫 0.4 秒，臺灣華文電子書庫 0.5 秒。
- 相同查詢快取 8 分鐘。
- 逾時 10 秒；臺灣華文電子書庫 20 秒；新北市圖全市新書通報 25 秒。
