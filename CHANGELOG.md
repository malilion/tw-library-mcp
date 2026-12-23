# 版本紀錄

## 1.4.1

- 13 個工具都明確標上四個提示：`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`。
- zod 升級到 4.6.7（GHSA-mrhx-c7xc-m3w5），hono 升級到 4.13.28（GHSA-fchq-xxfc-3c5m）。
- README 加上 M8ven Score 徽章。

## 1.4.0

- 新增 `get_book_details`、`get_ebook_details`、`get_new_books`、`get_book_exhibitions`、`browse_ebook_categories`、`get_hot_keywords`、`get_library_news`、`list_branches`。
- `search_ebooks` 加上書內全文檢索（`search_type: "fulltext"`）。
- `get_hot_books` 改成借閱、預約、點閱、評論四種排行，並加上國資圖電子書和台灣雲端書庫。
- 修正：國資圖排行類型原本標錯；新北市圖的預約人數原本誤用「可預約冊數」，改用館方的預約人數。

## 1.3.0

- 新增 `get_hot_books`：國資圖熱門借閱排行。

## 1.2.0

- 新增遠端 HTTP 模式、Dockerfile 與 Fly.io 部署設定。
- 專案改名為 `tw-library-mcp`。

## 1.1.0

- 新增國資圖紙本館藏（`library: "nlpi"`）。
- 新增 `search_ebooks`：國資圖電子書、台灣雲端書庫、臺灣華文電子書庫。
- 查無資料時的重試提示。

## 1.0.0

- 新北市立圖書館館藏查詢：`search_books`、`get_book_holdings`、`check_reading_list`。
