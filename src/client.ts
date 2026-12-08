import { createCipheriv, createDecipheriv } from "node:crypto";
import { CatalogError } from "./errors.js";
import { RateLimiter, isTimeout, USER_AGENT } from "./http.js";

const ORIGIN = "https://webpac.ntpclib.gov.tw";
export const WEB_BASE = `${ORIGIN}/Miracle_rwd`;
const API_BASE = `${ORIGIN}/MiracleRwdApi`;

/** 公開網頁前端用來簽署請求的固定金鑰，不是讀者帳號憑證。 */
const SIGN_KEY = "000000000nanjing";
const SIGN_IV = "VmH5Ed54WGRNt1YQ";

const REQUEST_TIMEOUT_MS = 10_000;
const MIN_INTERVAL_MS = 600;
const CACHE_TTL_MS = 8 * 60_000;
const KEY_TTL_MS = 5 * 60_000;

export interface RawSearchBook {
  mId?: number | string;
  title?: string;
  authors?: string[];
  publishers?: string[];
  publication?: string;
  year?: string;
  isbns?: string[];
  itemCount?: number | string;
  onshelfItemCount?: number | string;
  reserveAmount?: number | string;
}

export interface RawSearchResponse {
  serach?: {
    statusCode?: number | string;
    total?: number | string;
    bookinfo?: RawSearchBook[];
    message?: string;
  };
}

export interface RawHoldingCopy {
  area_name?: string;
  location_name?: string;
  call_number?: string;
  book_status?: string;
  borrowduedate?: string;
  allow_reserve?: number | string | boolean;
}

export interface RawBibliographicResponse {
  bibliographic?: {
    statusCode?: number | string;
    title?: string;
    queryCount?: number | string;
    items?: RawHoldingCopy[];
    message?: string;
  };
}

export interface RawBookListResponse {
  bookList?: {
    statusCode?: number | string;
    resultList?: Array<{
      itemAmount?: number | string;
      shelfAmount?: number | string;
      reserveAmount?: number | string;
      borrowAmount?: number | string;
      /** 預約人數（館方網頁標成「預約人數 / Holds」）。 */
      rankAmount?: number | string;
    }>;
    message?: string;
  };
}

interface EncryptionKeys {
  key: string;
  iv: string;
  expires: number;
}

interface CacheEntry {
  expires: number;
  value: unknown;
}

function requestNonce(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    const value = character === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function signRequest(): string {
  const plain = `${Date.now()},${requestNonce()}`;
  const cipher = createCipheriv(
    "aes-128-cbc",
    Buffer.from(SIGN_KEY, "utf8"),
    Buffer.from(SIGN_IV, "utf8"),
  );
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString(
    "base64",
  );
  return Buffer.from(encrypted, "utf8").toString("base64");
}

function encryptBody(plain: string, key: string, iv: string): string {
  const cipher = createCipheriv(
    "aes-128-cbc",
    Buffer.from(key, "utf8"),
    Buffer.from(iv, "utf8"),
  );
  return Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
}

function decryptBody(payload: string, key: string, iv: string): string {
  const decipher = createDecipheriv(
    "aes-128-cbc",
    Buffer.from(key, "utf8"),
    Buffer.from(iv, "utf8"),
  );
  return Buffer.concat([
    decipher.update(Buffer.from(payload, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export class MiracleClient {
  private readonly limiter = new RateLimiter(MIN_INTERVAL_MS);
  private readonly cache = new Map<string, CacheEntry>();
  private keys: EncryptionKeys | null = null;

  async search(body: unknown, pageUrl: string): Promise<RawSearchResponse> {
    const path = "q" in (body as object) ? "/simpleSerach" : "/advancedSearch";
    return this.cachedPost<RawSearchResponse>(path, body, pageUrl);
  }

  async bibliographic(bibId: string, pageUrl: string): Promise<RawBibliographicResponse> {
    return this.cachedPost<RawBibliographicResponse>(
      "/CatGetBibByBibId",
      {
        langId: 4,
        bibId,
        locations: "",
        itemStatus: "",
        recordsPerpage: "",
        page: "",
        year: "",
        volumeNumber: "",
      },
      pageUrl,
    );
  }

  async bookList(bibId: string, pageUrl: string): Promise<RawBookListResponse> {
    return this.cachedPost<RawBookListResponse>(
      "/BOOKLIST",
      {
        langId: 4,
        orderBy: "volumeNumber",
        sortBy: "DESC",
        itemsPerPage: "10",
        currentPage: "1",
        isNotPagging: false,
        mId: bibId,
        yearAndVolumeNumber: "",
      },
      pageUrl,
    );
  }

  /**
   * 其他公開 API。POST 和搜尋一樣加密；GET 直接帶查詢字串，回應是一般 JSON。都有快取。
   */
  async call<T>(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    pageUrl: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    if (method === "POST") {
      return this.cachedPost<T>(path, body, pageUrl, timeoutMs);
    }
    const cacheKey = `GET ${path}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      return cached.value as T;
    }
    const text = await this.request("GET", path, undefined, pageUrl, timeoutMs);
    let value: T;
    try {
      value = JSON.parse(text) as T;
    } catch {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }
    this.cache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  private async cachedPost<T>(
    path: string,
    body: unknown,
    pageUrl: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const cacheKey = `${path}:${JSON.stringify(body)}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      return cached.value as T;
    }

    const value = await this.post<T>(path, body, pageUrl, timeoutMs);
    this.cache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  private async post<T>(
    path: string,
    body: unknown,
    pageUrl: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const keys = await this.encryptionKeys(pageUrl);
    const encrypted = encryptBody(JSON.stringify(body), keys.key, keys.iv);
    const text = await this.request("POST", path, encrypted, pageUrl, timeoutMs);
    try {
      return this.decode<T>(text, keys);
    } catch (error) {
      if (error instanceof CatalogError) {
        throw error;
      }
      this.keys = null;
      const refreshed = await this.encryptionKeys(pageUrl);
      const again = encryptBody(JSON.stringify(body), refreshed.key, refreshed.iv);
      const retried = await this.request("POST", path, again, pageUrl, timeoutMs);
      try {
        return this.decode<T>(retried, refreshed);
      } catch (retryError) {
        if (retryError instanceof CatalogError) {
          throw retryError;
        }
        throw new CatalogError(
          "PARSE_ERROR",
          "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
          pageUrl,
        );
      }
    }
  }

  private decode<T>(text: string, keys: EncryptionKeys): T {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("empty response");
    }
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      return JSON.parse(trimmed) as T;
    }

    const payload = trimmed.startsWith('"') ? (JSON.parse(trimmed) as string) : trimmed;
    const plain = decryptBody(payload, keys.key, keys.iv);
    return JSON.parse(plain) as T;
  }

  private async encryptionKeys(pageUrl: string): Promise<EncryptionKeys> {
    if (this.keys && this.keys.expires > Date.now()) {
      return this.keys;
    }

    const text = await this.request("GET", "/NewWebPac/isEncryption", undefined, pageUrl);
    let parsed: {
      aesKey?: { secretKey?: string; iv?: string };
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }

    const secretKey = parsed.aesKey?.secretKey;
    const iv = parsed.aesKey?.iv;
    if (!secretKey || !iv) {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }

    const key = Buffer.from(secretKey, "base64").toString("utf8");
    const decodedIv = Buffer.from(iv, "base64").toString("utf8");
    const keyBytes = Buffer.byteLength(key);
    if (![16, 24, 32].includes(keyBytes) || Buffer.byteLength(decodedIv) !== 16) {
      throw new CatalogError(
        "PARSE_ERROR",
        "館藏網站的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。",
        pageUrl,
      );
    }

    this.keys = { key, iv: decodedIv, expires: Date.now() + KEY_TTL_MS };
    return this.keys;
  }

  private request(
    method: "GET" | "POST",
    path: string,
    body: string | undefined,
    pageUrl: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<string> {
    return this.limiter.schedule(async () => {
      try {
        const response = await fetch(`${API_BASE}${path}`, {
          method,
          headers: {
            Accept: "application/json, text/plain, */*",
            "User-Agent": USER_AGENT,
            Referer: `${WEB_BASE}/`,
            "Api-Sign": signRequest(),
            "Api-Sign-Key": "1",
            Language: "4",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        if (response.status >= 400) {
          this.keys = null;
          throw new CatalogError(
            "HTTP_ERROR",
            `圖書館主機回傳 HTTP ${response.status}，服務暫時無法連線。`,
            pageUrl,
          );
        }
        return text;
      } catch (error) {
        if (error instanceof CatalogError) {
          throw error;
        }
        if (isTimeout(error)) {
          throw new CatalogError(
            "NETWORK_TIMEOUT",
            `向新北市立圖書館查詢超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應，請稍後再試。`,
            pageUrl,
          );
        }
        throw new CatalogError(
          "HTTP_ERROR",
          "目前無法連線到新北市立圖書館館藏查詢服務。",
          pageUrl,
        );
      }
    });
  }
}
