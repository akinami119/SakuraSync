import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseCsvLibrary, parseJsonLibrary, parseTextLibrary } from "../src/core/parsers";
import { mergeLibraries } from "../src/core/merge";
import { buildTmb, readTmb } from "../src/core/tmb";
import { decideTitleAction } from "../src/core/ai-fix";
import { parseAiJson } from "./nimbus/ai";
import { createEntry, hasLargeDiscrepancy, sortCategories, type MatchResult, type SourceManga } from "@contracts/nimbus";
import { readMihonBackup, writeMihonBackup } from "../src/core/mihon";
import { cleanGridTitle, entriesFromOcr } from "../src/core/ocr";
import protobuf from "protobufjs";
import { ungzip } from "pako";

const manualManga: SourceManga = {
  source: "Senkuro",
  sourceId: "1452500215874655811",
  id: "TUFOR0E6TEST",
  slug: "test-title",
  title: "Тестовый тайтл",
  titles: ["Тестовый тайтл", "Test title"],
  url: "TUFOR0E6TEST,,test-title",
  realUrl: "https://senkuro.me/manga/test-title",
  isNsfw: false,
  chapters: [1, 2, 3].map((number) => ({
    id: `Q0hBUFRFUjpURVNU${number}`, slug: String(1000 + number), number, volume: 1,
    name: `Тест ${number}`, createdAt: `2026-01-0${number}T00:00:00Z`,
  })),
};

describe("input parsers and merge", () => {
  it("parses wrapped text records and categories", () => {
    const entries = parseTextLibrary("== Категория: Читаю 1 из 2 ==\n1. Длинное\nназвание [12/40]\n2. Второй тайтл 3/8");
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ title: "Длинное название", category: "Читаю", read: 12, total: 40 });
    expect(entries[1]).toMatchObject({ read: 3, total: 8 });
  });

  it("parses JSON and semicolon CSV", () => {
    expect(parseJsonLibrary('[{"title":"Альмарк","read":10,"total":58}]')[0]?.title).toBe("Альмарк");
    const csv = parseCsvLibrary("категория;название;прочитано;всего\nЧитаю;Ао Аши;211;396");
    expect(csv[0]).toMatchObject({ title: "Ао Аши", read: 211, total: 396 });
  });

  it("reads the supplied 446-title JSON and the supplied 30-row report without inventing results", async () => {
    const library = await readFile(new URL("../fixtures/library.json", import.meta.url), "utf8");
    const report = await readFile(new URL("../fixtures/report.csv", import.meta.url), "utf8");
    const entries = parseJsonLibrary(library);
    expect(entries).toHaveLength(446);
    expect(new Set(entries.map((entry) => entry.category)).size).toBeGreaterThanOrEqual(6);
    expect(parseCsvLibrary(report)).toHaveLength(30);
  });

  it("keeps independent OCR lines separate and preserves numbered wrapped titles", () => {
    const plain = entriesFromOcr("Библиотека\nАльмарк 10/58\nАо Аши 211 / 396", "screen.png");
    expect(plain.map((entry) => [entry.title, entry.read, entry.total])).toEqual([["Альмарк", 10, 58], ["Ао Аши", 211, 396]]);
    expect(plain[0]?.origins[0]?.source).toBe("OCR · screen.png");
    const numbered = entriesFromOcr("1. Длинное\nназвание [12/40]\n2. Второй тайтл 3/8", "list.png");
    expect(numbered.map((entry) => entry.title)).toEqual(["Длинное название", "Второй тайтл"]);
  });

  it("removes card metadata and OCR artifacts without losing multiline titles", () => {
    expect(cleanGridTitle("Манхва 2026\nЯ похитил младшую\nдочь клана Тан")).toBe("Я похитил младшую дочь клана Тан");
    expect(cleanGridTitle("Манхва 2025\n100 проклятий\nособняка Иллестон\n| ©")).toBe("100 проклятий особняка Иллестон");
    expect(cleanGridTitle("Манга 1998\nБродяга")).toBe("Бродяга");
    expect(cleanGridTitle("Манхва 20265\nВозвращение бессмертного...")).toBe("Возвращение бессмертного...");
    expect(cleanGridTitle("Манхва\n100 проклятий особняка Иллестон")).toBe("100 проклятий особняка Иллестон");
  });

  it("repairs mechanical OCR confusions without guessing titles", () => {
    // № glyph read as Cyrillic "Мо" — fixed only when a number follows.
    expect(cleanGridTitle("Кайдзю Мо. 8")).toBe("Кайдзю №. 8");
    expect(cleanGridTitle("Кайдзю Мо. В")).toBe("Кайдзю Мо. В");
    // A lone trailing letter after an ellipsis is a card-frame artifact.
    expect(cleanGridTitle("Ваше величество, о\nкаком разводе ре...   у")).toBe("Ваше величество, о каком разводе ре...");
    expect(cleanGridTitle("Исцеляющий\nкемпинг в других...    у")).toBe("Исцеляющий кемпинг в других...");
    // A real title never ends with a bare comma or semicolon.
    expect(cleanGridTitle("100-летний\nлучший шеф-повар   ,")).toBe("100-летний лучший шеф-повар");
    // Internal punctuation and legitimate short words must survive.
    expect(cleanGridTitle("Сестра, в этой\nжизни королевой...")).toBe("Сестра, в этой жизни королевой...");
    expect(cleanGridTitle("Однажды,\nВнезапно, в Сеуле")).toBe("Однажды, Внезапно, в Сеуле");
  });

  it("orders categories canonically: bookmarks first, customs next, Сортировка last", () => {
    expect(sortCategories(["Сортировка", "Прочитано", "Читаю"])).toEqual(["Читаю", "Прочитано", "Сортировка"]);
    expect(sortCategories(["Моя подборка", "В планах", "Читаю", "18+", "Сортировка"])).toEqual(["Читаю", "В планах", "18+", "Моя подборка", "Сортировка"]);
    expect(sortCategories(["Любимое", "Буду читать"])).toEqual(["Буду читать", "Любимое"]);
    expect(sortCategories([])).toEqual([]);
  });

  it("AI suggestion policy: every plausible fix stays a user-confirmed suggestion", () => {
    // Stray OCR artifact removed: plausible fix, but never applied silently.
    expect(decideTitleAction("Бродяга | ©", "Бродяга")).toEqual({ type: "suggest", title: "Бродяга" });
    // Punctuation/case-only cleanup is also a suggestion; exact match is ignored.
    expect(decideTitleAction("Бродяга", "бродяга")).toEqual({ type: "suggest", title: "бродяга" });
    expect(decideTitleAction("Бродяга", "Бродяга")).toEqual({ type: "ignore" });
    // A longer rewrite is plausible → suggestion.
    const longer = decideTitleAction("Перерождение в принца вражеско...", "Перерождение в принца вражеского королевства");
    expect(longer.type).toBe("suggest");
    // A completely different title is never suggested.
    expect(decideTitleAction("Бродяга", "Атака титанов").type).toBe("ignore");
  });

  it("parses AI JSON answers tolerantly", () => {
    expect(parseAiJson('{"fix":"Бродяга"}')).toEqual({ fix: "Бродяга" });
    expect(parseAiJson('Вот ответ: {"ok":true} надеюсь помог')).toEqual({ ok: true });
    expect(parseAiJson("не json вовсе")).toBeUndefined();
    expect(parseAiJson('{"fix":')).toBeUndefined();
  });

  it("deduplicates alternatives and keeps larger progress with provenance", () => {
    const first = createEntry({ title: "Test title", read: 2, total: 8, category: "Сортировка" });
    const second = createEntry({ title: "Тестовый тайтл", altTitles: ["Test title"], read: 5, total: 10, category: "Читаю" });
    const [merged] = mergeLibraries([[first], [second]]);
    expect(mergeLibraries([[first], [second]])).toHaveLength(1);
    expect(merged.read).toBe(5);
    expect(merged.total).toBe(10);
    expect(merged.origins).toHaveLength(2);
  });
});

describe("Mihon protobuf backup", () => {
  it("roundtrips numbered progress, history, category order and exact Senkuro URLs", async () => {
    const lastReadAt = Date.UTC(2026, 0, 3, 12, 30);
    const entry = createEntry({ title: "Тестовый тайтл", category: "Читаю", read: 2, total: 3, readChapters: [1, 3], history: { lastReadAt, lastChapter: 3, readDuration: 4200 } });
    const match: MatchResult = { entryId: entry.id, status: "matched", selected: manualManga, candidates: [manualManga], strategy: "byNumbers", resolved: true };
    const written = writeMihonBackup([entry], { [entry.id]: match }, ["Читаю"]);
    const buffer = await written.blob.arrayBuffer();
    const [restored] = readMihonBackup(buffer);
    expect(written.added).toBe(1);
    expect(restored).toMatchObject({ title: "Тестовый тайтл", category: "Читаю", read: 2, total: 3, readChapters: [1, 3] });
    expect(restored.history).toEqual({ lastReadAt, readDuration: 4200 });

    const root = protobuf.parse(`syntax = "proto3";
      message Backup { repeated BackupManga backupManga = 1; }
      message BackupManga { int64 source = 1; string url = 2; int64 dateAdded = 13; repeated BackupChapter chapters = 16; repeated BackupHistory history = 104; }
      message BackupChapter { string url = 1; bool read = 4; float chapterNumber = 9; }
      message BackupHistory { string url = 1; int64 lastRead = 2; }`).root;
    const type = root.lookupType("Backup");
    const decoded = type.toObject(type.decode(ungzip(new Uint8Array(buffer))), { longs: String }) as { backupManga: Array<{ source: string; dateAdded: string; chapters: Array<{ url: string; read: boolean }>; history: Array<{ url: string; lastRead: string }> }> };
    expect(decoded.backupManga[0]?.source).toBe("1452500215874655811");
    expect(Number(decoded.backupManga[0]?.dateAdded)).toBeGreaterThan(1_000_000_000_000);
    expect(decoded.backupManga[0]?.chapters.map((chapter) => Boolean(chapter.read))).toEqual([true, false, true]);
    expect(decoded.backupManga[0]?.chapters[0]?.url).toBe("TUFOR0E6TEST,,test-title,,Q0hBUFRFUjpURVNU1,,1001");
    expect(decoded.backupManga[0]?.history[0]).toMatchObject({ url: "TUFOR0E6TEST,,test-title,,Q0hBUFRFUjpURVNU3,,1003", lastRead: String(lastReadAt) });
  });

  it("refuses unresolved large discrepancies", () => {
    const entry = createEntry({ title: "Тест", read: 100, total: 100 });
    const match: MatchResult = { entryId: entry.id, status: "matched", selected: manualManga, candidates: [manualManga], strategy: "firstN", resolved: false };
    expect(() => writeMihonBackup([entry], { [entry.id]: match }, ["Сортировка"])).toThrow(/очереди расхождений/);
  });
});

describe("TMB backup", () => {
  it("builds, reopens, verifies and appends without replacing categories", async () => {
    const bytes = await readFile(new URL("../fixtures/template.tmb", import.meta.url));
    const template = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const original = await readTmb(template, "template.tmb");
    expect(original.checksumValid).toBe(true);
    expect(original.sources.some((source) => source.name === "Senkuro" && source.id === "1452500215874655811")).toBe(true);

    const entry = createEntry({ title: "Тестовый тайтл", category: "Читаю", read: 2, total: 3 });
    const match: MatchResult = { entryId: entry.id, status: "matched", selected: manualManga, candidates: [manualManga], strategy: "firstN", resolved: true };
    const built = await buildTmb({
      template, templateName: "template.tmb", entries: [entry], matches: { [entry.id]: match },
      categories: [{ original: "Читаю", name: "Читаю" }], mode: "new", outputName: "test.tmb",
    });
    expect(built.report).toMatchObject({ added: 1, chapters: 3, readChapters: 2, integrity: "ok" });
    const reopened = await readTmb(built.buffer, "test.tmb");
    expect(reopened.checksumValid).toBe(true);
    expect(reopened.entries[0]).toMatchObject({ title: "Тестовый тайтл", read: 2, total: 3, category: "Читаю" });

    const appended = await buildTmb({
      template: built.buffer, templateName: "test.tmb", entries: [entry], matches: { [entry.id]: match },
      categories: [{ original: "Читаю", name: "Читаю" }], mode: "append", outputName: "append.tmb",
    });
    expect(appended.report.added).toBe(0);
    expect(appended.report.merged).toBe(1);
    const appendedRead = await readTmb(appended.buffer);
    expect(appendedRead.entries).toHaveLength(1);
  }, 30_000);

  it("queues significant chapter discrepancies", () => {
    const entry = createEntry({ title: "Тест", read: 200, total: 200 });
    expect(hasLargeDiscrepancy(entry, manualManga)).toBe(true);
  });
});
