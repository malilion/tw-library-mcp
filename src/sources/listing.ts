import { cleanText, decodeEntities } from "../format.js";

/** 把 HTML 轉成一行純文字。 */
export function stripHtml(html: string | null | undefined): string {
  return cleanText(
    decodeEntities(
      (html ?? "")
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " "),
    ),
  );
}

/** 截到 max 個字，超過時加上「…」。 */
export function clip(value: string, max: number): string {
  const clean = value.trim();
  return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean;
}

/** 台灣時間的年月 YYYY-MM，shift 是往前或往後幾個月。 */
export function yearMonth(now: Date, shift = 0): string {
  const taipei = new Date(now.getTime() + 8 * 3_600_000);
  const total = taipei.getUTCFullYear() * 12 + taipei.getUTCMonth() + shift;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** 把日期時間字串整理成 YYYY-MM-DD；認不出來就原樣回傳。 */
export function isoDate(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  if (!text) {
    return "";
  }
  const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : yearMonthDay(parsed);
}

function yearMonthDay(date: Date): string {
  const taipei = new Date(date.getTime() + 8 * 3_600_000);
  return taipei.toISOString().slice(0, 10);
}
