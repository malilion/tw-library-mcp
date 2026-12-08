import { toErrorBody } from "./errors.js";
import { EBOOKSERVICE_SITES } from "./sources/ebookservice.js";
import { EbookserviceDiscovery, type JsonTransport } from "./sources/ebookserviceExtras.js";
import type { NlpiEbookTransport } from "./sources/nlpiEbook.js";
import { NlpiEbookDiscovery } from "./sources/nlpiEbookExtras.js";
import type { IpacTransport } from "./sources/nlpiIpac.js";
import { NlpiDiscovery } from "./sources/nlpiIpacExtras.js";
import { NtpcDiscovery, type NtpcApi } from "./sources/ntpcExtras.js";
import type { TaiwanEbookTransport } from "./sources/taiwanEbook.js";
import { TaiwanEbookDiscovery } from "./sources/taiwanEbookExtras.js";
import type {
  BookDetailsResult,
  BookListResult,
  BranchesResult,
  CategoriesResult,
  EbookDetailsResult,
  EbookPlatform,
  ExhibitionsResult,
  HotBooksInput,
  HotKeywordsResult,
  ListSource,
  NewBooksInput,
  NewsResult,
  SourceError,
} from "./types.js";

export const SOURCE_NAMES: Record<ListSource, string> = {
  ntpc: "新北市立圖書館",
  nlpi: "國立公共資訊圖書館",
  nlpi_ebook: "國資圖電子書服務平台",
  ebookservice_ntpc: "台灣雲端書庫@新北市",
  ebookservice_oidc: "台灣雲端書庫@教育雲電子書",
  taiwanebook: "臺灣華文電子書庫",
};

export type HotBooksSource = "ntpc" | "nlpi" | "nlpi_ebook" | "ebookservice_ntpc" | "ebookservice_oidc";
export type NewBooksSource = HotBooksSource;
export type KeywordSource = "ntpc" | "nlpi" | "nlpi_ebook";
export type NewsSource = "ntpc" | "nlpi" | "nlpi_ebook" | "ebookservice_ntpc" | "ebookservice_oidc";
export type ExhibitionSource = "nlpi" | "nlpi_ebook" | "ebookservice_ntpc";
export type CategoryPlatform = "nlpi_ebook" | "ebookservice_ntpc" | "ebookservice_oidc" | "taiwanebook";

export interface DiscoveryBackends {
  ntpc: NtpcApi;
  nlpi: IpacTransport;
  nlpiEbook: NlpiEbookTransport;
  ebookservice: JsonTransport;
  taiwanEbook: TaiwanEbookTransport;
}

function errorOf(error: unknown): SourceError {
  return toErrorBody(error).error;
}

/** 把同時查多個來源的結果收起來；某個來源出錯時只帶 error，其他照常回傳。 */
async function settle<S extends ListSource, T>(
  sources: S[],
  run: (source: S) => Promise<T>,
  onError: (source: S, error: SourceError) => T,
): Promise<T[]> {
  return Promise.all(
    sources.map(async (source) => {
      try {
        return await run(source);
      } catch (error) {
        return onError(source, errorOf(error));
      }
    }),
  );
}

/** 排行、新書、書展、分類、公告、分館和書目詳情：每個工具對到哪個來源。 */
export class Discovery {
  private readonly ntpc: NtpcDiscovery;
  private readonly nlpi: NlpiDiscovery;
  private readonly nlpiEbook: NlpiEbookDiscovery;
  private readonly ebookservice: Record<"ebookservice_ntpc" | "ebookservice_oidc", EbookserviceDiscovery>;
  private readonly taiwanEbook: TaiwanEbookDiscovery;

  constructor(backends: DiscoveryBackends) {
    this.ntpc = new NtpcDiscovery(backends.ntpc);
    this.nlpi = new NlpiDiscovery(backends.nlpi);
    this.nlpiEbook = new NlpiEbookDiscovery(backends.nlpiEbook);
    const [ntpcSite, oidcSite] = EBOOKSERVICE_SITES;
    this.ebookservice = {
      ebookservice_ntpc: new EbookserviceDiscovery(ntpcSite, backends.ebookservice),
      ebookservice_oidc: new EbookserviceDiscovery(oidcSite, backends.ebookservice),
    };
    this.taiwanEbook = new TaiwanEbookDiscovery(backends.taiwanEbook);
  }

  async hotBooks(input: HotBooksInput & { source?: HotBooksSource }): Promise<BookListResult> {
    const source = input.source ?? "nlpi";
    switch (source) {
      case "nlpi":
        return this.nlpi.hotBooks(input);
      case "nlpi_ebook":
        return this.nlpiEbook.hotBooks(input.limit, input.offset);
      case "ebookservice_ntpc":
      case "ebookservice_oidc":
        return this.ebookservice[source].hotBooks(input);
      case "ntpc":
        return {
          source: "ntpc",
          source_name: SOURCE_NAMES.ntpc,
          list_name: "熱門借閱",
          total: null,
          items: [],
          page_url: "https://webpac.ntpclib.gov.tw/Miracle_rwd/",
          message:
            "新北市立圖書館沒有公開的借閱排行。可以改看國資圖（source=nlpi）或台灣雲端書庫@新北市（source=ebookservice_ntpc）的排行；單一本書的預約人數可以用 get_book_details 查，預約人數多代表很熱門。",
        };
    }
  }

  async newBooks(input: NewBooksInput & { source?: NewBooksSource }): Promise<BookListResult> {
    const source = input.source ?? "ntpc";
    switch (source) {
      case "ntpc":
        return this.ntpc.newBooks(input);
      case "nlpi":
        return this.nlpi.newBooks(input);
      case "nlpi_ebook":
        return this.nlpiEbook.newBooks(input.limit, input.offset);
      case "ebookservice_ntpc":
      case "ebookservice_oidc":
        return this.ebookservice[source].newBooks(input);
    }
  }

  bookDetails(library: "ntpc" | "nlpi", bibId: string): Promise<BookDetailsResult> {
    return library === "nlpi" ? this.nlpi.bookDetails(bibId) : this.ntpc.bookDetails(bibId);
  }

  ebookDetails(platform: EbookPlatform, id: string): Promise<EbookDetailsResult> {
    switch (platform) {
      case "nlpi_ebook":
        return this.nlpiEbook.bookDetails(id);
      case "ebookservice_ntpc":
      case "ebookservice_oidc":
        return this.ebookservice[platform].bookDetails(id);
      case "taiwanebook":
        return this.taiwanEbook.bookDetails(id);
    }
  }

  hotKeywords(sources: KeywordSource[], limit: number): Promise<HotKeywordsResult[]> {
    return settle(
      sources,
      (source) => {
        switch (source) {
          case "ntpc":
            return this.ntpc.hotKeywords(limit);
          case "nlpi":
            return this.nlpi.hotKeywords(limit);
          case "nlpi_ebook":
            return this.nlpiEbook.hotKeywords(limit);
        }
      },
      (source, error) => ({ source, source_name: SOURCE_NAMES[source], keywords: [], error }),
    );
  }

  news(sources: NewsSource[], limit: number): Promise<NewsResult[]> {
    return settle(
      sources,
      (source) => {
        switch (source) {
          case "ntpc":
            return this.ntpc.news(limit);
          case "nlpi":
            return this.nlpi.news(limit);
          case "nlpi_ebook":
            return this.nlpiEbook.news(limit);
          case "ebookservice_ntpc":
          case "ebookservice_oidc":
            return this.ebookservice[source].news(limit);
        }
      },
      (source, error) => ({
        source,
        source_name: SOURCE_NAMES[source],
        total: null,
        items: [],
        page_url: error.url ?? "",
        error,
      }),
    );
  }

  exhibitions(source: ExhibitionSource): Promise<ExhibitionsResult> {
    switch (source) {
      case "nlpi":
        return this.nlpi.exhibitions();
      case "nlpi_ebook":
        return this.nlpiEbook.exhibitions();
      case "ebookservice_ntpc":
        return this.ebookservice.ebookservice_ntpc.exhibitions();
    }
  }

  exhibitionBooks(source: ExhibitionSource, id: string, limit: number, offset: number): Promise<BookListResult> {
    switch (source) {
      case "nlpi":
        return this.nlpi.exhibitionBooks(id, limit, offset);
      case "nlpi_ebook":
        return this.nlpiEbook.exhibitionBooks(id, limit, offset);
      case "ebookservice_ntpc":
        return this.ebookservice.ebookservice_ntpc.exhibitionBooks(id, limit, offset);
    }
  }

  async categories(platform: CategoryPlatform): Promise<CategoriesResult> {
    switch (platform) {
      case "nlpi_ebook":
        return this.nlpiEbook.categories();
      case "ebookservice_ntpc":
      case "ebookservice_oidc":
        return this.ebookservice[platform].categories();
      case "taiwanebook":
        return this.taiwanEbook.categories();
    }
  }

  categoryBooks(platform: CategoryPlatform, id: string, limit: number, offset: number): Promise<BookListResult> {
    switch (platform) {
      case "nlpi_ebook":
        return this.nlpiEbook.categoryBooks(id, limit, offset);
      case "ebookservice_ntpc":
      case "ebookservice_oidc":
        return this.ebookservice[platform].categoryBooks(id, limit, offset);
      case "taiwanebook":
        return this.taiwanEbook.categoryBooks(id, limit, offset);
    }
  }

  branches(library: "ntpc" | "nlpi"): Promise<BranchesResult> {
    return library === "nlpi" ? this.nlpi.branches() : this.ntpc.branches();
  }
}
