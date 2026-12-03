import type { LibraryEntry } from "@contracts/nimbus";
import { parseTextLibrary } from "./parsers";

export type OcrDocument = {
  id: string;
  name: string;
  previewUrl: string;
  text: string;
  entries: LibraryEntry[];
  /** JPEG crops of suspicious (truncated) title bands, keyed by normalized title, for optional AI re-check. */
  aiCrops?: Record<string, string>;
};

const IGNORE = /^(закладки|библиотека|читаю|буду читать|отложено|любимое|поиск|назад|глав|глава|прочитано|все|обновить|подробнее|sakurasync)$/i;
const CATEGORY_HEADER = /^\s*==\s*(?:Категория|Category)\s*:\s*(.+?)(?:\s+\d+\s+из\s+\d+)?\s*==\s*$/i;
const METADATA_YEAR = /\b(?:19|20)\d{2}\b/;
const CARD_METADATA = /^(?:(?:манхва|маньхуа|манга|manhwa|manga)(?:\s+(?:19|20)\d{2,3})?|(?:19|20)\d{2,3})$/i;

function withOcrOrigin(entry: LibraryEntry, filename: string, category?: string): LibraryEntry {
  return {
    ...entry,
    category: category || entry.category,
    origins: [{ source: `OCR · ${filename}`, value: entry.title, read: entry.read, total: entry.total }],
  };
}

export function entriesFromOcr(text: string, filename: string): LibraryEntry[] {
  // Numbered screenshots may contain wrapped titles, so the regular text parser
  // is still useful there. Plain screenshot lines are independent titles and
  // must never be joined into one record merely because they have no bullets.
  if (/^\s*(?:\d+[.)]|[-*•])\s+/m.test(text)) {
    return parseTextLibrary(text).filter((entry) => !IGNORE.test(entry.title)).map((entry) => withOcrOrigin(entry, filename));
  }

  const entries: LibraryEntry[] = [];
  let category = "Сортировка";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const header = line.match(CATEGORY_HEADER);
    if (header) {
      category = header[1].trim();
      continue;
    }
    const cleaned = line.replace(/^\d+[.)]\s*/, "").trim();
    if (cleaned.length < 3 || !/[\p{L}]/u.test(cleaned) || IGNORE.test(cleaned) || /^\d+\s*\/\s*\d+$/.test(cleaned)) continue;
    const [entry] = parseTextLibrary(line);
    if (entry && !IGNORE.test(entry.title)) entries.push(withOcrOrigin(entry, filename, category));
  }
  return entries;
}

export function cleanGridTitle(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line
    .replace(/[|_\\]+/g, " ")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{N}….,!?():;№%-]+$/u, "")
    .replace(/\s+/g, " ")
    .trim()).filter((line) => {
      if (!line || !/[\p{L}]{2}/u.test(line)) return false;
      if (CARD_METADATA.test(line) || (METADATA_YEAR.test(line) && line.length < 28)) return false;
      return !IGNORE.test(line);
    });
  const joined = lines.join(" ").replace(/\s+([.,!?;:])/g, "$1").trim();
  // OCR confusions that are safe to repair mechanically, without guessing
  // titles: the № glyph is read as Cyrillic "Мо", a trailing lone letter is a
  // corner/edge artifact of the card frame, and no real title ends with a
  // bare comma or semicolon.
  return joined
    .replace(/(^|\s)Мо\.(?=\s*\d)/, "$1№.")
    .replace(/(?<=\.\.\.)\s+\p{L}(?=$)/u, "")
    .replace(/[,;]+$/, "")
    .trim();
}
