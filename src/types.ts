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

export type EbookSearchType = "all" | "title" | "author" | "isbn" | "publisher";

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

/** books：一般圖書（不含漫畫套書、雜誌）；all：含漫畫套書與雜誌；cumulative：歷年累計。 */
export type HotBookScope = "books" | "all" | "cumulative";

export interface HotBooksInput {
  scope?: HotBookScope;
  limit?: number;
  offset?: number;
}

export interface HotBookItem {
  rank: number;
  bib_id: string;
  title: string;
  /** 館方系統給的熱門度。可能是借閱次數或館方自訂分數，只適合比較同一份排行的先後。 */
  hot_score: number;
  url: string;
}

export interface HotBooksResult {
  library: "nlpi";
  library_name: string;
  scope: HotBookScope;
  /** 館方這份排行的總筆數，通常是前 100 名。 */
  total: number;
  items: HotBookItem[];
  note: string;
  message?: string;
}
