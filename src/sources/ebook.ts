import { CatalogError, toErrorBody } from "../errors.js";
import { normalizeSearchKeyword } from "../catalog.js";
import type {
  EbookPlatform,
  EbookSearchInput,
  EbookSearchType,
  EbookSourceResult,
  SearchEbooksResult,
} from "../types.js";

export interface EbookSource {
  readonly platform: EbookPlatform;
  readonly name: string;
  search(input: EbookSearchInput): Promise<EbookSourceResult>;
}

export function normalizeEbookKeyword(keyword: string, searchType: EbookSearchType): string {
  return normalizeSearchKeyword(keyword, searchType);
}

export function isIsbn(keyword: string): boolean {
  return /^(?:97[89]\d{10}|\d{9}[\dX])$/.test(keyword);
}

export interface SearchEbooksOptions extends EbookSearchInput {
  platforms?: EbookPlatform[];
}

/** 同時查多個電子書平台。某個平台出錯時，該平台帶 error，其他平台照常回傳。 */
export class EbookCatalog {
  private readonly sources: EbookSource[];

  constructor(sources: EbookSource[]) {
    this.sources = sources;
  }

  get platforms(): EbookPlatform[] {
    return this.sources.map((source) => source.platform);
  }

  async search(options: SearchEbooksOptions): Promise<SearchEbooksResult> {
    const wanted = options.platforms && options.platforms.length > 0 ? new Set(options.platforms) : null;
    const chosen = this.sources.filter((source) => !wanted || wanted.has(source.platform));
    const input: EbookSearchInput = {
      keyword: options.keyword,
      search_type: options.search_type,
      limit: options.limit,
      offset: options.offset,
      only_available: options.only_available,
    };
    const results = await Promise.all(
      chosen.map(async (source): Promise<EbookSourceResult> => {
        try {
          return await source.search(input);
        } catch (error) {
          const body = toErrorBody(error);
          return {
            platform: source.platform,
            platform_name: source.name,
            total_results: 0,
            items: [],
            search_url: error instanceof CatalogError && error.url ? error.url : "",
            error: body.error,
          };
        }
      }),
    );
    return { keyword: options.keyword.trim(), results };
  }
}
