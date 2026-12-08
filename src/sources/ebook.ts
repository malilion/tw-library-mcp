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
  return normalizeSearchKeyword(keyword, searchType === "fulltext" ? "title" : searchType);
}

export function isIsbn(keyword: string): boolean {
  return /^(?:97[89]\d{10}|\d{9}[\dX])$/.test(keyword);
}

/**
 * 書名和關鍵字的接近程度：3 開頭對上，2 含整個關鍵字，1 含每個詞，0 其他。
 * 平台的相關度常把只在簡介或作者名提到關鍵字的書排前面，用這個分數再排一次。
 */
export function titleScore(title: string, keyword: string): number {
  const name = title.toLocaleLowerCase();
  const key = keyword.trim().toLocaleLowerCase();
  if (!key) {
    return 0;
  }
  if (name.startsWith(key)) {
    return 3;
  }
  if (name.includes(key)) {
    return 2;
  }
  const words = key.split(/\s+/).filter(Boolean);
  return words.length > 1 && words.every((word) => name.includes(word)) ? 1 : 0;
}

/** 依 titleScore 穩定排序，同分維持平台原本的順序。 */
export function rankByTitle<T>(items: T[], keyword: string, titleOf: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index, score: titleScore(titleOf(item), keyword) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.item);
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
