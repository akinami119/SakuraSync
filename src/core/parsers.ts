import Papa from "papaparse";
import { createEntry, type LibraryEntry } from "@contracts/nimbus";

const CATEGORY_HEADER = /^\s*==\s*(?:Категория|Category)\s*:\s*(.+?)(?:\s+\d+\s+из\s+\d+)?\s*==\s*$/i;
const TEXT_ITEM = /^\s*(?:\d+[.)]\s*|[-*•]\s*)?(.+?)(?:\s*[\[(\[]\s*(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*[\])\]]|\s+(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?))?\s*$/;

export function parseTextLibrary(text: string): LibraryEntry[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const entries: LibraryEntry[] = [];
  let category = "Сортировка";
  let pending = "";

  const consume = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const match = value.match(TEXT_ITEM);
    if (!match?.[1]) return;
    const title = match[1].replace(/\s+/g, " ").trim();
    if (!title || CATEGORY_HEADER.test(title)) return;
    entries.push(createEntry({
      title,
      category,
      read: Number(match[2] || match[4] || 0),
      total: Number(match[3] || match[5] || 0),
    }));
  };

  for (const line of lines) {
    const header = line.match(CATEGORY_HEADER);
    if (header) {
      consume(pending);
      pending = "";
      category = header[1].trim();
      continue;
    }
    if (/^\s*\d+[.)]\s*/.test(line) || /^\s*[-*•]\s+/.test(line)) {
      consume(pending);
      pending = line.trim();
      continue;
    }
    if (!line.trim()) {
      consume(pending);
      pending = "";
      continue;
    }
    pending = pending ? `${pending} ${line.trim()}` : line.trim();
  }
  consume(pending);
  return entries;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (typeof item === "string") return item;
      const record = asRecord(item);
      return String(record.content || record.name || record.title || "").trim();
    }).filter(Boolean);
  }
  if (typeof value === "string") return value.split(/[|;]/).map((item) => item.trim()).filter(Boolean);
  return [];
}

export function parseJsonLibrary(text: string): LibraryEntry[] {
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  const root = asRecord(parsed);
  const list = Array.isArray(parsed) ? parsed : (root.entries || root.library || root.manga);
  if (!Array.isArray(list)) throw new Error("В JSON не найден массив тайтлов.");
  return list.map(asRecord).filter((item) => String(item.title || item.name || item.russian || "").trim()).map((item) => {
    const manga = asRecord(item.manga);
    const title = String(item.title || item.name || item.russian || manga.russian || manga.name || "").trim();
    const altTitles = [
      ...stringList(item.altTitles || item.alternativeNames || item.alternative_titles),
      ...stringList(item.alt_titles),
      String(manga.name || "").trim(),
      String(manga.russian || "").trim(),
    ].filter((name) => name && name !== title);
    return createEntry({
      title,
      category: String(item.category || item.folder || item.status || "Сортировка"),
      read: Number(item.read ?? item.chapters ?? item.chapters_read ?? 0),
      total: Number(item.total ?? item.total_chapters ?? manga.chapters ?? 0),
      altTitles: [...new Set(altTitles)],
      truncated: Boolean(item.truncated),
      site: item.site ? String(item.site) : undefined,
      slug: item.slug ? String(item.slug) : undefined,
      url: item.url ? String(item.url) : (manga.url ? String(manga.url) : undefined),
      isNsfw: Boolean(item.isNsfw || item.is_nsfw),
    });
  });
}

function findColumn(row: Record<string, unknown>, names: string[]): unknown {
  const entries = Object.entries(row);
  const match = entries.find(([key]) => names.includes(key.toLowerCase().trim().replace(/^\uFEFF/, "")));
  return match?.[1];
}

export function parseCsvLibrary(text: string): LibraryEntry[] {
  const result = Papa.parse<Record<string, unknown>>(text.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.trim(),
  });
  if (result.errors.some((error) => error.type === "Delimiter")) {
    throw new Error("Не удалось определить разделитель CSV.");
  }
  return result.data.map((row) => {
    const title = String(findColumn(row, ["title", "name", "название", "название remanga", "manga"]) || "").trim();
    if (!title) return null;
    const alt = String(findColumn(row, ["alt_titles", "alternative", "альтернативные названия"]) || "");
    return createEntry({
      title,
      category: String(findColumn(row, ["category", "категория", "folder", "status"]) || "Сортировка"),
      read: Number(findColumn(row, ["read", "прочитано", "chapters", "chapters_read"]) || 0),
      total: Number(findColumn(row, ["total", "всего", "всего(remanga)", "total_chapters"]) || 0),
      altTitles: alt.split(/[|;]/).map((item) => item.trim()).filter(Boolean),
      truncated: /[…‥]|\.\.\.$/.test(title),
      site: String(findColumn(row, ["site", "сайт", "source"]) || "") || undefined,
      url: String(findColumn(row, ["url", "ссылка"]) || "") || undefined,
    });
  }).filter((entry): entry is LibraryEntry => Boolean(entry));
}

export function parseDelimitedFile(name: string, text: string): LibraryEntry[] {
  const extension = name.toLowerCase().split(".").pop();
  if (extension === "json") return parseJsonLibrary(text);
  if (extension === "csv") return parseCsvLibrary(text);
  return parseTextLibrary(text);
}
