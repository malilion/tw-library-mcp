export type ErrorCode =
  | "NO_RESULTS"
  | "PARSE_ERROR"
  | "NETWORK_TIMEOUT"
  | "HTTP_ERROR";

export interface ToolErrorBody {
  error: {
    code: Exclude<ErrorCode, "NO_RESULTS">;
    message: string;
    url?: string;
  };
}

export class CatalogError extends Error {
  readonly code: Exclude<ErrorCode, "NO_RESULTS">;
  readonly url?: string;

  constructor(
    code: Exclude<ErrorCode, "NO_RESULTS">,
    message: string,
    url?: string,
  ) {
    super(message);
    this.name = "CatalogError";
    this.code = code;
    this.url = url;
  }
}

export function toErrorBody(error: unknown): ToolErrorBody {
  if (error instanceof CatalogError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...(error.url ? { url: error.url } : {}),
      },
    };
  }

  return {
    error: {
      code: "HTTP_ERROR",
      message: "查詢時發生未預期的錯誤，請稍後再試。",
    },
  };
}
