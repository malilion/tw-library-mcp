export type SearchType = "all" | "title" | "author" | "isbn" | "publisher" | "subject";

export interface BookItem {
  bib_id: string;
  title: string;
  author: string;
  publisher: string;
  pub_year: string;
  isbn: string;
  url: string;
  total_copies: number;
  available_copies: number;
  reservation_count: number;
}

export interface SearchBooksResult {
  total_results: number;
  items: BookItem[];
  message?: string;
}

export interface HoldingItem {
  branch: string;
  location: string;
  call_number: string;
  status: string;
  due_date: string | null;
  reservable: boolean;
}

export interface StatusCount {
  status: string;
  count: number;
}

export interface BranchSummary {
  branch: string;
  total: number;
  available: number;
  earliest_due_date: string | null;
}

export interface BookHoldingsResult {
  bib_id: string;
  title: string;
  total_copies: number;
  available_copies: number;
  reservation_count: number;
  holdings: HoldingItem[];
  holdings_omitted?: number;
  status_counts: StatusCount[];
  branch_summary: BranchSummary[];
  earliest_due_date: string | null;
  preferred_branches?: string[];
  message?: string;
}

export interface ReadingListItem {
  query: string;
  bib_id: string;
  title: string;
  author: string;
  publisher: string;
  pub_year: string;
  isbn: string;
  url: string;
  total_copies: number;
  available_copies: number;
  reservation_count: number;
  holdings: HoldingItem[];
  holdings_omitted?: number;
  status_counts: StatusCount[];
  branch_summary: BranchSummary[];
  earliest_due_date: string | null;
  message?: string;
  error?: {
    code: "PARSE_ERROR" | "NETWORK_TIMEOUT" | "HTTP_ERROR";
    message: string;
    url?: string;
  };
}

export interface ReadingListInput {
  titles: string | string[];
  search_type?: SearchType;
  branch_filter?: string;
  only_available?: boolean;
}

export interface ReadingListResult {
  preferred_branches: string[];
  items: ReadingListItem[];
  message?: string;
}

export interface SearchBooksInput {
  keyword: string;
  search_type?: SearchType;
  limit?: number;
  offset?: number;
}

export interface BookHoldingsInput {
  bib_id: string;
  branch_filter?: string;
  only_available?: boolean;
  holdings_limit?: number;
}

export type EbookPlatform =
  | "nlpi_ebook"
  | "ebookservice_ntpc"
  | "ebookservice_oidc"
  | "taiwanebook";

/** fulltext 是書內全文檢索：比對電子書內文，不是書目。 */
export type EbookSearchType = "all" | "title" | "author" | "isbn" | "publisher" | "fulltext";

export type EbookKind = "ebook" | "audiobook" | "magazine";

export interface EbookLicense {
  /** 授權給哪個圖書館或讀者群。 */
  library: string;
  total: number | null;
  available: number | null;
}

export interface EbookItem {
  platform: EbookPlatform;
  id: string;
  title: string;
  author: string;
  publisher: string;
  pub_year: string;
  isbn: string;
  kind: EbookKind;
  formats: string[];
  url: string;
  /** 全部授權冊數。平台沒給時為 null。 */
  total_copies: number | null;
  /** 目前可借冊數。平台沒給時為 null。 */
  available_copies: number | null;
  reservation_count: number | null;
  /** 一般讀者現在能不能直接借。平台沒給時為 null。 */
  can_borrow_now: boolean | null;
  licenses?: EbookLicense[];
  /** 書內全文檢索時，內文裡對上的片段。 */
  matched_text?: string;
}

export interface EbookSourceResult {
  platform: EbookPlatform;
  platform_name: string;
  total_results: number;
  items: EbookItem[];
  search_url: string;
  note?: string;
  message?: string;
  error?: {
    code: "PARSE_ERROR" | "NETWORK_TIMEOUT" | "HTTP_ERROR";
    message: string;
    url?: string;
  };
}

export interface EbookSearchInput {
  keyword: string;
  search_type?: EbookSearchType;
  limit?: number;
  offset?: number;
  only_available?: boolean;
}

export interface SearchEbooksResult {
  keyword: string;
  results: EbookSourceResult[];
}

/** 錯誤的共用格式，和 toErrorBody 相同。 */
export interface SourceError {
  code: "PARSE_ERROR" | "NETWORK_TIMEOUT" | "HTTP_ERROR";
  message: string;
  url?: string;
}

/** 書單、排行、新書和分類瀏覽共用的來源代號。 */
export type ListSource = "ntpc" | "nlpi" | EbookPlatform;

/** 書單裡的一本書。各來源給的欄位不同，沒有的就不列。 */
export interface ListedBook {
  /** 排行名次，只有排行榜才有。 */
  rank?: number;
  /** 紙本是 bib_id，電子書是平台的書目編號。 */
  id: string;
  title: string;
  author?: string;
  publisher?: string;
  pub_year?: string;
  isbn?: string;
  /** 排行的數字，例如借閱次數或館方的熱門度。 */
  score?: number;
  url: string;
}

export interface BookListResult {
  source: ListSource;
  source_name: string;
  /** 這份清單是什麼，例如「熱門借閱」「2026 年 12 月新書」。 */
  list_name: string;
  /** 清單總筆數。來源沒給時為 null。 */
  total: number | null;
  items: ListedBook[];
  page_url: string;
  note?: string;
  message?: string;
  error?: SourceError;
}

/** 國資圖紙本排行：借閱、預約、點閱、評論。 */
export type NlpiRanking = "borrowed" | "reserved" | "viewed" | "reviewed";

/** 台灣雲端書庫的排行期間。 */
export type RankingPeriod = "daily" | "weekly" | "monthly";

export interface HotBooksInput {
  source?: ListSource;
  ranking?: NlpiRanking;
  period?: RankingPeriod;
  kind?: "book" | "magazine";
  limit?: number;
  offset?: number;
}

export interface NewBooksInput {
  source?: ListSource;
  /** YYYY-MM。新北市圖和國資圖用，預設本月。 */
  month?: string;
  /** 新北市圖分館名稱。 */
  branch?: string;
  kind?: "book" | "magazine";
  limit?: number;
  offset?: number;
}

export interface KeywordItem {
  keyword: string;
  count?: number;
}

export interface HotKeywordsResult {
  source: ListSource;
  source_name: string;
  keywords: KeywordItem[];
  note?: string;
  error?: SourceError;
}

export interface NewsItem {
  title: string;
  date?: string;
  end_date?: string;
  branch?: string;
  summary?: string;
  url?: string;
}

export interface NewsResult {
  source: ListSource;
  source_name: string;
  total: number | null;
  items: NewsItem[];
  page_url: string;
  error?: SourceError;
}

export interface ExhibitionItem {
  id: string;
  name: string;
  start_date?: string;
  end_date?: string;
  book_count?: number;
  /** 底下還有子書展時的數量。這種書展要用子書展的 id 才查得到書。 */
  sub_exhibition_count?: number;
  description?: string;
}

export interface ExhibitionsResult {
  source: ListSource;
  source_name: string;
  exhibitions: ExhibitionItem[];
  page_url: string;
  note?: string;
  message?: string;
}

export interface CategoryNode {
  id: string;
  name: string;
  children?: CategoryNode[];
}

export interface CategoriesResult {
  source: ListSource;
  source_name: string;
  categories: CategoryNode[];
  note?: string;
}

export interface BranchItem {
  id: string;
  code?: string;
  name: string;
  postal_code?: string;
  /** 名稱裡標示閉館或臨時櫃台關閉時為 true。 */
  closed?: boolean;
}

export interface BranchesResult {
  library: "ntpc" | "nlpi";
  library_name: string;
  branches: BranchItem[];
  note?: string;
}

export interface RelatedBook {
  id: string;
  title: string;
  author?: string;
}

export interface BookDetailsResult {
  library: "ntpc" | "nlpi";
  bib_id: string;
  title: string;
  author: string;
  other_authors?: string;
  edition?: string;
  publisher: string;
  pub_year: string;
  physical_description?: string;
  series?: string;
  isbn: string;
  subjects: string[];
  notes: string[];
  summary?: string;
  author_bio?: string;
  contents?: string;
  cover_url?: string;
  total_copies: number | null;
  available_copies: number | null;
  /** 正在借出的冊數。 */
  on_loan_copies?: number | null;
  /** 排隊預約的人數。 */
  reservation_count: number | null;
  related_books?: RelatedBook[];
  related_books_note?: string;
  url: string;
  message?: string;
}

export interface EbookDetailsResult {
  platform: EbookPlatform;
  platform_name: string;
  id: string;
  title: string;
  author: string;
  translator?: string;
  publisher: string;
  pub_year: string;
  isbn: string;
  series?: string;
  subjects: string[];
  formats: string[];
  summary?: string;
  author_bio?: string;
  contents?: string;
  pages?: string;
  holding_institution?: string;
  borrow_count?: number;
  view_count?: number;
  can_borrow_now: boolean | null;
  reservation_count?: number | null;
  licenses?: EbookLicense[];
  related_books?: RelatedBook[];
  url: string;
  note?: string;
  message?: string;
}
