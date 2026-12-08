import { CatalogError } from "./errors.js";

export const USER_AGENT = "ntpc-library-mcp/1.1";
export const REQUEST_TIMEOUT_MS = 10_000;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/**
 * 對同一個館方主機的請求排隊。
 * 下一個請求會等前一個結束，並補足最短間隔。
 */
export class RateLimiter {
  private tail: Promise<void> = Promise.resolve();
  private readonly minIntervalMs: number;

  constructor(minIntervalMs: number) {
    this.minIntervalMs = minIntervalMs;
  }

  schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const started = Date.now();
      try {
        return await task();
      } finally {
        const remaining = this.minIntervalMs - (Date.now() - started);
        if (remaining > 0) {
          await sleep(remaining);
        }
      }
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

interface CacheEntry {
  expires: number;
  value: unknown;
}

/** 簡單的時效快取，重複查同一筆時不再打館方主機。 */
export class TtlCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number, maxEntries = 500) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  async getOrLoad<T>(key: string, load: () => Promise<T>): Promise<T> {
    const cached = this.entries.get(key);
    if (cached && cached.expires > Date.now()) {
      return cached.value as T;
    }
    const value = await load();
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, { expires: Date.now() + this.ttlMs, value });
    return value;
  }
}

export interface SourceRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** 出錯時給讀者改用瀏覽器開啟的網址。 */
  pageUrl: string;
}

/**
 * 一個館方主機的連線：排隊、快取、逾時與錯誤訊息都在這裡。
 * label 是錯誤訊息裡的服務名稱，例如「國立公共資訊圖書館館藏查詢」。
 */
export class SourceHttp {
  private readonly limiter: RateLimiter;
  private readonly cache: TtlCache;
  private readonly label: string;
  private readonly retries: number;
  private readonly timeoutMs: number;

  constructor(
    label: string,
    options: { minIntervalMs?: number; cacheTtlMs?: number; retries?: number; timeoutMs?: number } = {},
  ) {
    this.label = label;
    this.retries = options.retries ?? 0;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.limiter = new RateLimiter(options.minIntervalMs ?? 600);
    this.cache = new TtlCache(options.cacheTtlMs ?? 8 * 60_000);
  }

  text(request: SourceRequest): Promise<string> {
    const key = `${request.method ?? "GET"} ${request.url} ${request.body ?? ""}`;
    return this.cache.getOrLoad(key, () => this.fetchWithRetry(request));
  }

  /** 連線失敗（例如主機偶爾給錯憑證）和 502、503、504 重試；逾時和其他 HTTP 錯誤不重試。 */
  private async fetchWithRetry(request: SourceRequest): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.fetchText(request);
      } catch (error) {
        const retryable =
          error instanceof CatalogError &&
          error.code === "HTTP_ERROR" &&
          (error.message.startsWith("目前無法連線") || /HTTP 50[234]/.test(error.message));
        if (!retryable || attempt >= this.retries) {
          throw error;
        }
      }
    }
  }

  async json<T>(request: SourceRequest): Promise<T> {
    const text = await this.text(request);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw this.parseError(request.pageUrl);
    }
  }

  parseError(pageUrl: string): CatalogError {
    return new CatalogError(
      "PARSE_ERROR",
      `${this.label}的回應格式與預期不同，可能是網站改版。請改以瀏覽器開啟查詢頁。`,
      pageUrl,
    );
  }

  private fetchText(request: SourceRequest): Promise<string> {
    return this.limiter.schedule(async () => {
      try {
        const response = await fetch(request.url, {
          method: request.method ?? "GET",
          headers: {
            Accept: "application/json, text/plain, */*",
            "User-Agent": USER_AGENT,
            ...request.headers,
          },
          body: request.body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await response.text();
        if (response.status >= 400) {
          throw new CatalogError(
            "HTTP_ERROR",
            `${this.label}回傳 HTTP ${response.status}，服務暫時無法使用。`,
            request.pageUrl,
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
            `向${this.label}查詢超過 ${Math.round(this.timeoutMs / 1000)} 秒沒有回應，請稍後再試。`,
            request.pageUrl,
          );
        }
        throw new CatalogError("HTTP_ERROR", `目前無法連線到${this.label}。`, request.pageUrl);
      }
    });
  }
}
