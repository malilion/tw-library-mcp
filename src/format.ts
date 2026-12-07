const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** 館方狀態對應到讀者比較好懂的說法。其餘狀態保留原文。 */
const STATUS_LABELS: Record<string, string> = {
  在架: "在架上",
  在架上: "在架上",
  借出: "已借出",
  已借出: "已借出",
  預約保留: "預約中",
  預約中: "預約中",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const codePoint =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : whole;
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

export function cleanText(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return decodeEntities(value)
    .replace(/\s+/g, " ")
    .replace(/\s*\/\s*$/, "")
    .replace(/[,，]\s*$/, "")
    .trim();
}

function isShorterAlias(shorter: string, longer: string): boolean {
  if (longer.length <= shorter.length || !longer.startsWith(shorter)) {
    return false;
  }
  return /^\s*\(/.test(longer.slice(shorter.length));
}

export function joinUnique(values: Array<string | null | undefined> | undefined): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const value of values ?? []) {
    const text = cleanText(value);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    names.push(text);
  }
  return names
    .filter((name) => !names.some((other) => isShorterAlias(name, other)))
    .join("、");
}

export function pickIsbn(values: Array<string | null | undefined> | undefined): string {
  for (const value of values ?? []) {
    if (!value) {
      continue;
    }
    const compact = value.toUpperCase().replace(/-/g, "");
    const match = compact.match(/\d{13}|\d{9}[\dX]/);
    if (match) {
      return match[0];
    }
  }
  return "";
}

export function pickYear(value: string | null | undefined): string {
  return value?.match(/\d{4}/)?.[0] ?? "";
}

export function pickPublisher(
  publication: string | null | undefined,
  publishers: Array<string | null | undefined> | undefined,
): string {
  const fromPublication = cleanText(publication);
  if (fromPublication) {
    return fromPublication;
  }
  return joinUnique(publishers);
}

export function normalizeStatus(status: string | null | undefined): string {
  const text = cleanText(status);
  if (!text) {
    return "狀態不明";
  }
  return STATUS_LABELS[text] ?? text;
}

export function isOnShelf(status: string): boolean {
  return status === "在架上";
}

export function parseDueDate(value: string | null | undefined): string | null {
  const text = cleanText(value);
  if (!text) {
    return null;
  }
  const match = text.match(/^(\d{4})[/.\\-](\d{1,2})[/.\\-](\d{1,2})/);
  if (!match) {
    return null;
  }
  const year = match[1];
  const month = match[2].padStart(2, "0");
  const day = match[3].padStart(2, "0");
  return `${year}-${month}-${day}`;
}
