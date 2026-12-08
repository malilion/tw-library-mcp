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
