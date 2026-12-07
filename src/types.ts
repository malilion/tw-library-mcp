export type SearchType = "all" | "title" | "author" | "isbn";

export interface BookItem {
  bib_id: string;
  title: string;
  author: string;
  publisher: string;
  pub_year: string;
  isbn: string;
  url: string;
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
}

export interface BookHoldingsResult {
  bib_id: string;
  title: string;
  total_copies: number;
  available_copies: number;
  reservation_count: number;
  holdings: HoldingItem[];
  message?: string;
}

export interface SearchBooksInput {
  keyword: string;
  search_type?: SearchType;
  limit?: number;
}

export interface BookHoldingsInput {
  bib_id: string;
  branch_filter?: string;
  only_available?: boolean;
}
