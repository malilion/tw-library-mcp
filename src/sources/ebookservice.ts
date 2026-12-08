import { decodeEntities, cleanText, pickYear } from "../format.js";
import { SourceHttp } from "../http.js";
import type {
  EbookItem,
  EbookKind,
  EbookPlatform,
  EbookSearchInput,
  EbookSourceResult,
} from "../types.js";
import { normalizeEbookKeyword, type EbookSource } from "./ebook.js";

const ORIGIN = "https://www.ebookservice.tw";
const API_BASE = `${ORIGIN}/api/1.00`;

export interface RawEbookserviceHit {
  id?: string | null;
  fields?: {
    title?: string | null;
    creators?: string[] | null;
    publisher?: string | null;
    isbn?: string[] | null;
    type?: string | null;
    layout?: string | null;
    year?: string | null;
    publish_date?: string | null;
  } | null;
}

export interface RawEbookserviceSearch {
  success?: boolean;
  payload?: {
    hits?: { found?: number | string | null; hit?: RawEbookserviceHit[] | null } | null;
  } | null;
  error?: { status?: number | string } | null;
}

export interface EbookserviceTransport {
  search(url: string, pageUrl: string): Promise<RawEbookserviceSearch>;
}

export interface EbookserviceSite {
  platform: EbookPlatform;
  name: string;
  /** API 用的館別代號，例如新北市是 nt。 */
  siteId: string;
  /** 網址用的館別代號，多半和 siteId 相同。 */
  domain: string;
  note: string;
}

export const EBOOKSERVICE_SITES: EbookserviceSite[] = [
  {
    platform: "ebookservice_ntpc",
    name: "台灣雲端書庫@新北市",
    siteId: "nt",
    domain: "nt",
    note: "計次借閱：同一本書不限人數，不用排隊，所以沒有冊數和預約人數。新北市立圖書館讀者每月可借 10 本，每本借期 14 天，同一本書一年最多借 4 次。",
  },
  {
    platform: "ebookservice_oidc",
    name: "台灣雲端書庫@教育雲電子書",
    siteId: "oidc",
    domain: "oidc",
    note: "教育雲帳號（師生）登入使用。計次借閱：不用排隊，所以沒有冊數和預約人數。一次最多 3 本，每本借期 7 天，不能預約。",
  },
];

const SEARCH_WINDOW = 40;

const KINDS: Record<string, EbookKind> = {
  "10": "ebook",
  "20": "magazine",
  "21": "magazine",
  "30": "ebook",
  "40": "ebook",
  "50": "magazine",
  "60": "ebook",
};

const LAYOUTS: Record<string, string> = {
  "1": "固定版面",
  "2": "流動版面",
};

class EbookserviceHttp implements EbookserviceTransport {
  private readonly http = new SourceHttp("台灣雲端書庫", { minIntervalMs: 400 });

  search(url: string, pageUrl: string): Promise<RawEbookserviceSearch> {
    return this.http.json<RawEbookserviceSearch>({ url, pageUrl });
  }
}

let sharedTransport: EbookserviceTransport | undefined;

function stripHighlights(value: string | null | undefined): string {
  return cleanText(decodeEntities((value ?? "").replace(/\*#\*|\*%\*/g, "")));
}

function firstIsbn(values: string[] | null | undefined): string {
  for (const value of values ?? []) {
    const compact = (value ?? "").replace(/[\s-]/g, "");
    if (/^(?:97[89]\d{10}|\d{9}[\dXx])$/.test(compact)) {
      return compact.toUpperCase();
    }
  }
  return "";
}

export function mapEbookserviceHit(hit: RawEbookserviceHit, site: EbookserviceSite): EbookItem | undefined {
  const id = cleanText(hit.id);
  const fields = hit.fields ?? {};
  const title = stripHighlights(fields.title);
  if (!id || !title) {
    return undefined;
  }
  const creators = [...new Set((fields.creators ?? []).map(stripHighlights).filter(Boolean))];
  const layout = LAYOUTS[cleanText(fields.layout)];
  return {
    platform: site.platform,
    id,
    title,
    author: creators.join("、"),
    publisher: stripHighlights(fields.publisher),
    pub_year: pickYear(fields.publish_date) || pickYear(fields.year),
    isbn: firstIsbn(fields.isbn),
    kind: KINDS[cleanText(fields.type)] ?? "ebook",
    formats: layout ? [layout] : [],
    url: `${ORIGIN}/${site.domain}/book/${encodeURIComponent(id)}`,
    total_copies: null,
    available_copies: null,
    reservation_count: null,
    can_borrow_now: null,
  };
}

export class EbookserviceSource implements EbookSource {
  readonly platform: EbookPlatform;
  readonly name: string;
  private readonly site: EbookserviceSite;
  private readonly transport: EbookserviceTransport;

  constructor(site: EbookserviceSite, transport?: EbookserviceTransport) {
    this.site = site;
    this.platform = site.platform;
    this.name = site.name;
    this.transport = transport ?? (sharedTransport ??= new EbookserviceHttp());
  }

  async search(input: EbookSearchInput): Promise<EbookSourceResult> {
    const searchType = input.search_type ?? "all";
    const keyword = normalizeEbookKeyword(input.keyword, searchType);
    const limit = input.limit ?? 5;
    const offset = Math.max(0, input.offset ?? 0);
    // scope 1 只比對書名；2 比對書名、作者、出版者、ISBN 和簡介。平台沒有單獨的作者或 ISBN 欄位。
    const scope = searchType === "title" ? 1 : 2;
    // 平台的相關度會把只在簡介或作者名裡提到關鍵字的書排前面，多取一窗再把書名有關鍵字的排前面。
    const pageSize = Math.min(100, Math.max(SEARCH_WINDOW, offset + limit));
    const query = new URLSearchParams({ q: keyword });
    const url = `${API_BASE}/search/web/${this.site.siteId}/${scope}/${pageSize}/1?${query.toString()}`;
    const pageQuery = new URLSearchParams({ q: keyword, scope: scope === 1 ? "title" : "metadata" });
    const pageUrl = `${ORIGIN}/${this.site.domain}/search/?${pageQuery.toString()}`;
    const base = {
      platform: this.platform,
      platform_name: this.name,
      search_url: pageUrl,
      note: this.site.note,
    };

    const response = await this.transport.search(url, pageUrl);
    if (response.success !== true || !response.payload?.hits) {
      throw new SourceHttp("台灣雲端書庫").parseError(pageUrl);
    }
    const total = Number(response.payload.hits.found ?? 0) || 0;
    if (total === 0) {
      return { ...base, total_results: 0, items: [], message: `${this.name}查無符合「${keyword}」的電子書。` };
    }
    const hits = response.payload.hits.hit ?? [];
    const relevant = byTitleMatch(
      hits.filter((hit) => matchesField(hit, keyword, searchType)),
      keyword,
      searchType,
    );
    const items = relevant
      .slice(offset, offset + limit)
      .map((hit) => mapEbookserviceHit(hit, this.site))
      .filter((item): item is EbookItem => item !== undefined);
    return {
      ...base,
      total_results: searchType === "all" || searchType === "title" ? total : relevant.length,
      items,
      ...(items.length === 0
        ? { message: `${this.name}沒有${fieldLabel(searchType)}符合「${keyword}」的電子書。` }
        : {}),
    };
  }
}

function fieldLabel(searchType: string): string {
  switch (searchType) {
    case "author":
      return "作者";
    case "publisher":
      return "出版者";
    case "isbn":
      return "ISBN ";
    default:
      return "";
  }
}

/** 平台只有書名和全欄位兩種檢索，作者、出版者、ISBN 在這裡自己再篩一次。 */
function matchesField(hit: RawEbookserviceHit, keyword: string, searchType: string): boolean {
  const key = keyword.toLocaleLowerCase();
  const fields = hit.fields ?? {};
  if (searchType === "author") {
    return (fields.creators ?? []).some((creator) =>
      stripHighlights(creator).toLocaleLowerCase().includes(key),
    );
  }
  if (searchType === "publisher") {
    return stripHighlights(fields.publisher).toLocaleLowerCase().includes(key);
  }
  if (searchType === "isbn") {
    const compact = key.replace(/[\s-]/g, "");
    return (fields.isbn ?? []).some((isbn) => isbn.replace(/[\s-]/g, "").toLocaleLowerCase() === compact);
  }
  return true;
}

function byTitleMatch(
  hits: RawEbookserviceHit[],
  keyword: string,
  searchType: string,
): RawEbookserviceHit[] {
  if (searchType !== "all" && searchType !== "title") {
    return hits;
  }
  const key = keyword.toLocaleLowerCase();
  const score = (hit: RawEbookserviceHit): number => {
    const title = stripHighlights(hit.fields?.title).toLocaleLowerCase();
    if (title.startsWith(key)) {
      return 2;
    }
    return title.includes(key) ? 1 : 0;
  };
  return hits
    .map((hit, index) => ({ hit, index, score: score(hit) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.hit);
}
