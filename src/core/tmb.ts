import JSZip from "jszip";
import initSqlJs, { type Database, type SqlValue } from "sql.js";

const isNodeRuntime = typeof process !== "undefined" && Boolean(process.versions?.node);
const sqlWasmUrl = isNodeRuntime ? `${process.cwd()}/public/sql-wasm.wasm` : "/sql-wasm.wasm";
import {
  createEntry,
  hasLargeDiscrepancy,
  type BackupSource,
  type BackupSummary,
  type BuildReport,
  type LibraryEntry,
  type MatchResult,
  type SourceChapter,
  type SourceManga,
} from "@contracts/nimbus";

let sqlReady: ReturnType<typeof initSqlJs> | undefined;

type Row = Record<string, SqlValue>;
type CategoryMapping = { original: string; name: string };
type BuildOptions = {
  template: ArrayBuffer;
  templateName: string;
  entries: LibraryEntry[];
  matches: Record<string, MatchResult>;
  categories: CategoryMapping[];
  mode: "new" | "append";
  outputName: string;
};

export type BuildResult = {
  blob: Blob;
  buffer: ArrayBuffer;
  report: BuildReport;
};

let SQLModule: Awaited<ReturnType<typeof initSqlJs>> | undefined;

async function database(bytes?: Uint8Array): Promise<Database> {
  sqlReady ||= initSqlJs({ locateFile: () => sqlWasmUrl });
  SQLModule = await sqlReady;
  return new SQLModule.Database(bytes);
}

async function sha1(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-1", copy.buffer);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function rows(db: Database, query: string, params: SqlValue[] = []): Row[] {
  const statement = db.prepare(query);
  try {
    statement.bind(params);
    const result: Row[] = [];
    while (statement.step()) result.push(statement.getAsObject());
    return result;
  } finally {
    statement.free();
  }
}

function text(value: SqlValue | undefined): string {
  return value == null ? "" : String(value);
}

function numeric(value: SqlValue | undefined): number {
  return Number(value) || 0;
}

function optionalText(value: SqlValue | undefined): string | undefined {
  const result = text(value);
  return result || undefined;
}

function assertIntegrity(db: Database): void {
  const integrity = rows(db, "PRAGMA integrity_check").map((row) => text(Object.values(row)[0])).join("; ");
  if (integrity !== "ok") throw new Error(`Ошибка целостности SQLite: ${integrity}`);
  const foreign = rows(db, "PRAGMA foreign_key_check");
  if (foreign.length) throw new Error(`Нарушены внешние ключи SQLite: ${foreign.length}`);
}

async function unpack(buffer: ArrayBuffer): Promise<{ root: JSZip; inner: JSZip; meta: Row; bytes: Uint8Array; checksumValid: boolean }> {
  const root = await JSZip.loadAsync(buffer);
  const contentsFile = root.file("contents.zip");
  const metaFile = root.file("meta.json");
  if (!contentsFile || !metaFile) throw new Error("В TMB отсутствуют contents.zip или meta.json.");
  const bytes = await contentsFile.async("uint8array");
  const meta = JSON.parse(await metaFile.async("string")) as Row;
  const digest = await sha1(bytes);
  const checksumValid = text(meta.checksum).toLowerCase() === digest && numeric(meta.size) === bytes.length;
  const inner = await JSZip.loadAsync(bytes);
  if (!inner.file("tachimanga.db")) throw new Error("В contents.zip отсутствует tachimanga.db.");
  return { root, inner, meta, bytes, checksumValid };
}

export async function readTmb(buffer: ArrayBuffer, name = "backup.tmb"): Promise<BackupSummary> {
  const unpacked = await unpack(buffer);
  const dbBytes = await unpacked.inner.file("tachimanga.db")!.async("uint8array");
  const db = await database(dbBytes);
  try {
    assertIntegrity(db);
    const sources = rows(db, `SELECT CAST(s.id AS TEXT) AS id, s.name, s.lang, s.extension,
      s.is_nsfw, COALESCE(e.is_installed, 0) AS installed
      FROM Source s LEFT JOIN Extension e ON e.id = s.extension ORDER BY s.name`).map((row): BackupSource => ({
        id: text(row.id), name: text(row.name), lang: text(row.lang), extension: numeric(row.extension),
        isNsfw: Boolean(numeric(row.is_nsfw)), installed: Boolean(numeric(row.installed)),
      }));
    const sourceNames = new Map(sources.map((source) => [source.id, source]));
    const categories = new Map<string, string>();
    rows(db, `SELECT CAST(id AS TEXT) AS id, name FROM Category WHERE is_delete = 0 ORDER BY "order", id`)
      .forEach((row) => categories.set(text(row.id), text(row.name)));
    const mangaCategories = new Map<string, string[]>();
    rows(db, `SELECT CAST(category AS TEXT) AS category, CAST(manga AS TEXT) AS manga FROM CategoryManga`)
      .forEach((row) => {
        const category = categories.get(text(row.category));
        if (!category) return;
        const list = mangaCategories.get(text(row.manga)) || [];
        list.push(category);
        mangaCategories.set(text(row.manga), list);
      });
    const histories = new Map<string, Row>();
    rows(db, `SELECT CAST(manga_id AS TEXT) AS manga_id, last_read_at, read_duration,
      CAST(last_chapter_id AS TEXT) AS last_chapter_id FROM History WHERE is_delete = 0 ORDER BY last_read_at`)
      .forEach((row) => histories.set(text(row.manga_id), row));
    const chapters = new Map<string, Row[]>();
    rows(db, `SELECT CAST(id AS TEXT) AS id, CAST(manga AS TEXT) AS manga, chapter_number,
      read, last_read_at, source_order FROM Chapter ORDER BY manga, source_order, chapter_number`)
      .forEach((row) => {
        const list = chapters.get(text(row.manga)) || [];
        list.push(row);
        chapters.set(text(row.manga), list);
      });
    const entries = rows(db, `SELECT CAST(m.id AS TEXT) AS id, m.url, m.title, m.thumbnail_url,
      m.real_url, CAST(m.source AS TEXT) AS source FROM Manga m
      WHERE m.source != 0 AND m.in_library = 1 ORDER BY m.in_library_at, m.id`).map((row) => {
        const mangaId = text(row.id);
        const chapterRows = chapters.get(mangaId) || [];
        const readRows = chapterRows.filter((chapter) => numeric(chapter.read) === 1);
        const history = histories.get(mangaId);
        const lastReadAt = numeric(history?.last_read_at);
        return createEntry({
          title: text(row.title),
          category: mangaCategories.get(mangaId)?.[0] || "Сортировка",
          read: readRows.length,
          total: chapterRows.length,
          readChapters: readRows.map((chapter) => numeric(chapter.chapter_number)),
          site: sourceNames.get(text(row.source))?.name || text(row.source),
          url: optionalText(row.real_url) || optionalText(row.url),
          history: history ? {
            lastReadAt: lastReadAt > 10_000_000_000 ? lastReadAt : lastReadAt * 1000,
            readDuration: numeric(history.read_duration),
          } : undefined,
          origins: [{ source: "Tachimanga", value: text(row.title), read: readRows.length, total: chapterRows.length }],
        });
      });
    return {
      name,
      version: numeric(unpacked.meta.version),
      checksumValid: unpacked.checksumValid,
      sources,
      entries,
      existingCount: entries.length,
      buffer,
    };
  } finally {
    db.close();
  }
}


function numberLabel(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value).replace(".", ",");
}

function dateMs(value?: string): number {
  const parsed = value ? Date.parse(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function sourceChapterUrl(manga: SourceManga, chapter: SourceChapter): string {
  if (chapter.url) return chapter.url;
  if (manga.source === "Senkuro") {
    const numericSlug = /^\d+$/.test(chapter.slug) ? chapter.slug : chapter.slug || chapter.id;
    return `${manga.id},,${manga.slug},,${chapter.id},,${numericSlug}`;
  }
  return `${manga.url},,${chapter.id},,${chapter.slug}`;
}

function sourceChapterName(chapter: SourceChapter): string {
  const volume = chapter.volume || 1;
  const suffix = chapter.name.trim();
  return `${volume}. Глава ${numberLabel(chapter.number)}${suffix ? ` ${suffix}` : ""}`;
}

function clearLibrary(db: Database): void {
  const references = [
    ["Chapter", "manga"], ["History", "manga_id"], ["Stats", "manga_id"],
    ["CategoryManga", "manga"], ["MangaMeta", "manga_ref"], ["ChapterSync", "manga_id"],
    ["TrackRecord", "manga_id"], ["UpdateRecord", "manga_id"],
  ] as const;
  const existing = new Set(rows(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => text(row.name)));
  const condition = `source != 0 AND url NOT IN ('Left to right', 'Right to left', 'Top to bottom')`;
  db.run("BEGIN IMMEDIATE");
  try {
    if (existing.has("Page")) {
      const pageColumns = new Set(rows(db, "PRAGMA table_info(Page)").map((row) => text(row.name)));
      if (pageColumns.has("chapter")) db.run(`DELETE FROM Page WHERE chapter IN (SELECT id FROM Chapter WHERE manga IN (SELECT id FROM Manga WHERE ${condition}))`);
    }
    for (const [table, column] of references) {
      if (!existing.has(table)) continue;
      const columns = new Set(rows(db, `PRAGMA table_info(${table})`).map((row) => text(row.name)));
      if (columns.has(column)) db.run(`DELETE FROM ${table} WHERE ${column} IN (SELECT id FROM Manga WHERE ${condition})`);
    }
    db.run(`DELETE FROM Manga WHERE ${condition}`);
    db.run("DELETE FROM CategoryManga");
    db.run("DELETE FROM Category");
    db.run("COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}

function insertedId(db: Database): string {
  return text(rows(db, "SELECT CAST(last_insert_rowid() AS TEXT) AS id")[0]?.id);
}

function ensureCategories(db: Database, mappings: CategoryMapping[], append: boolean): Map<string, string> {
  const result = new Map<string, string>();
  const now = Date.now();
  mappings.forEach((mapping, index) => {
    const name = mapping.name.trim() || mapping.original;
    let existing = rows(db, "SELECT CAST(id AS TEXT) AS id FROM Category WHERE name = ? AND is_delete = 0", [name])[0];
    if (!existing) {
      db.run(`INSERT INTO Category(name, "order", is_default, uuid, create_at, update_at, is_delete, dirty, commit_id)
        VALUES (?, ?, 0, ?, ?, ?, 0, 1, 0)`, [name, index + 1, crypto.randomUUID(), now, now]);
      existing = { id: insertedId(db) };
    }
    result.set(mapping.original, text(existing.id));
    if (append) db.run('UPDATE Category SET "order" = ?, dirty = 1, update_at = ? WHERE id = ?', [index + 1, now, text(existing.id)]);
  });
  return result;
}

function markRead(entry: LibraryEntry, chapter: SourceChapter, index: number, strategy: MatchResult["strategy"]): boolean {
  if (strategy === "allRead") return true;
  if (strategy === "byNumbers" && entry.readChapters.length) {
    return entry.readChapters.some((number) => Math.abs(number - chapter.number) < 0.0001);
  }
  return index < entry.read;
}

function insertManga(db: Database, manga: SourceManga, nowSeconds: number, nowMs: number): string {
  db.run(`INSERT INTO Manga(url, title, initialized, status, thumbnail_url, thumbnail_url_last_fetched,
    in_library, default_category, in_library_at, source, real_url, last_fetched_at,
    chapters_last_fetched_at, update_strategy, last_download_at, create_at, update_at, dirty, commit_id, memo)
    VALUES (?, ?, 0, 0, ?, 0, 1, 1, ?, ?, ?, 0, ?, 'ALWAYS_UPDATE', 0, ?, ?, 1, 0, '{}')`, [
    manga.url, manga.title, manga.cover || null, nowSeconds, manga.sourceId, manga.realUrl || null,
    nowSeconds, nowMs, nowMs,
  ]);
  return insertedId(db);
}

function insertChapters(db: Database, entry: LibraryEntry, manga: SourceManga, mangaId: string, nowSeconds: number, nowMs: number, strategy: MatchResult["strategy"]): { total: number; read: number; lastReadChapterId: string } {
  let read = 0;
  let lastReadChapterId = "";
  manga.chapters.forEach((chapter, index) => {
    const isRead = markRead(entry, chapter, index, strategy);
    if (isRead) {
      read += 1;
      lastReadChapterId = "";
    }
    db.run(`INSERT INTO Chapter(url, name, date_upload, chapter_number, scanlator, read, bookmark,
      last_page_read, last_read_at, fetched_at, source_order, real_url, is_downloaded, page_count,
      manga, create_at, update_at, dirty, commit_id, memo)
      VALUES (?, ?, ?, ?, NULL, ?, 0, 0, ?, ?, ?, ?, 0, -1, ?, 0, ?, 1, 0, '{}')`, [
      sourceChapterUrl(manga, chapter), sourceChapterName(chapter), dateMs(chapter.createdAt), chapter.number,
      isRead ? 1 : 0, isRead ? nowSeconds : 0, nowSeconds, index + 1, chapter.realUrl || null,
      mangaId, isRead ? nowMs : 0,
    ]);
    if (isRead) lastReadChapterId = insertedId(db);
  });
  return { total: manga.chapters.length, read, lastReadChapterId };
}

function insertHistory(db: Database, entry: LibraryEntry, mangaId: string, lastReadChapterId: string, nowMs: number): void {
  const history = entry.history;
  if (!history?.lastReadAt) return;
  const seconds = Math.floor(history.lastReadAt / 1000);
  db.run(`INSERT INTO History(create_at, update_at, is_delete, manga_id, last_chapter_id,
    last_read_at, dirty, commit_id, last_chapter_name, read_duration, sync_buff)
    VALUES (?, ?, 0, ?, ?, ?, 1, 0, NULL, ?, ?)`, [
    nowMs, nowMs, mangaId, lastReadChapterId || null, seconds,
    history.readDuration || 0, history.readDuration || 0,
  ]);
  if (history.readDuration) {
    const day = Number(new Date(history.lastReadAt).toISOString().slice(0, 10).replaceAll("-", ""));
    db.run(`INSERT INTO Stats(create_at, update_at, is_delete, dirty, commit_id, day, manga_id, read_duration)
      VALUES (?, ?, 0, 1, 0, ?, ?, ?)`, [nowMs, nowMs, day, mangaId, history.readDuration]);
  }
}

function existingReadCount(db: Database, mangaId: string): number {
  return numeric(rows(db, "SELECT COUNT(*) AS count FROM Chapter WHERE manga = ? AND read = 1", [mangaId])[0]?.count);
}

function mergeExistingProgress(db: Database, entry: LibraryEntry, manga: SourceManga, mangaId: string, strategy: MatchResult["strategy"]): { read: number; chapters: number } {
  const existingChapters = rows(db, `SELECT CAST(id AS TEXT) AS id, url, chapter_number, source_order
    FROM Chapter WHERE manga = ? ORDER BY source_order, chapter_number`, [mangaId]);
  const byUrl = new Map(manga.chapters.map((chapter) => [sourceChapterUrl(manga, chapter), chapter]));
  let read = 0;
  existingChapters.forEach((chapter, index) => {
    const remote = byUrl.get(text(chapter.url));
    const shouldRead = remote
      ? markRead(entry, remote, Math.max(0, numeric(chapter.source_order) - 1), strategy)
      : index < entry.read;
    if (shouldRead) {
      db.run("UPDATE Chapter SET read = 1, last_read_at = CASE WHEN last_read_at = 0 THEN ? ELSE last_read_at END, dirty = 1 WHERE id = ?", [Math.floor(Date.now() / 1000), text(chapter.id)]);
      read += 1;
    }
  });
  return { read, chapters: existingChapters.length };
}

export async function buildTmb(options: BuildOptions): Promise<BuildResult> {
  const unpacked = await unpack(options.template);
  const dbBytes = await unpacked.inner.file("tachimanga.db")!.async("uint8array");
  const db = await database(dbBytes);
  const report: BuildReport = {
    added: 0, merged: 0, skipped: 0, chapters: 0, readChapters: 0,
    categories: options.categories.length, integrity: "", checksum: "", size: 0,
  };
  try {
    assertIntegrity(db);
    if (options.mode === "new") clearLibrary(db);
    const categoryIds = ensureCategories(db, options.categories, options.mode === "append");
    const nowSeconds = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();
    db.run("BEGIN IMMEDIATE");
    try {
      for (const entry of options.entries) {
        const match = options.matches[entry.id];
        const manga = match?.selected;
        if (!manga || match.strategy === "skip") {
          report.skipped += 1;
          continue;
        }
        if (hasLargeDiscrepancy(entry, manga) && !match.resolved) {
          throw new Error(`«${entry.title}»: сначала выберите действие в очереди расхождений.`);
        }
        const sourceExists = rows(db, "SELECT 1 AS present FROM Source WHERE id = ?", [manga.sourceId])[0];
        if (!sourceExists) throw new Error(`В шаблоне отсутствует источник ${manga.source}.`);
        const duplicate = rows(db, `SELECT CAST(id AS TEXT) AS id FROM Manga WHERE url = ? AND source = ?
          UNION SELECT CAST(id AS TEXT) AS id FROM Manga WHERE source = ? AND url IN
          (SELECT url FROM Manga WHERE source = ?) AND title = ? LIMIT 1`, [manga.url, manga.sourceId, manga.sourceId, manga.sourceId, manga.title])[0];
        if (duplicate) {
          const mangaId = text(duplicate.id);
          const before = existingReadCount(db, mangaId);
          if (entry.read > before || match.strategy === "allRead") {
            const merged = mergeExistingProgress(db, entry, manga, mangaId, match.strategy);
            report.readChapters += Math.max(0, merged.read - before);
            report.chapters += merged.chapters;
          }
          report.merged += 1;
          continue;
        }
        const mangaId = insertManga(db, manga, nowSeconds, nowMs);
        const inserted = insertChapters(db, entry, manga, mangaId, nowSeconds, nowMs, match.strategy);
        const categoryId = categoryIds.get(entry.category);
        if (categoryId) db.run("INSERT INTO CategoryManga(category, manga) VALUES (?, ?)", [categoryId, mangaId]);
        insertHistory(db, entry, mangaId, inserted.lastReadChapterId, nowMs);
        report.added += 1;
        report.chapters += inserted.total;
        report.readChapters += inserted.read;
      }
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
    assertIntegrity(db);
    report.integrity = "ok";
    const outputDb = db.export();
    unpacked.inner.file("tachimanga.db", outputDb);
    const contents = await unpacked.inner.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const checksum = await sha1(contents);
    unpacked.root.file("contents.zip", contents);
    unpacked.root.file("meta.json", JSON.stringify({
      ...unpacked.meta,
      size: contents.length,
      checksum,
      createAt: nowSeconds,
      updateAt: nowSeconds,
      name: options.outputName,
    }, null, 2));
    const blob = await unpacked.root.generateAsync({ type: "blob", compression: "DEFLATE", mimeType: "application/zip" });
    const buffer = await blob.arrayBuffer();
    const reopened = await readTmb(buffer, options.outputName);
    if (!reopened.checksumValid) throw new Error("Повторная проверка контрольной суммы не прошла.");
    report.checksum = checksum;
    report.size = contents.length;
    return { blob, buffer, report };
  } finally {
    db.close();
  }
}


export type TemplateExtension = {
  pkgName: string;
  apkName: string;
  name: string;
  versionName: string;
  versionCode: number;
  lang: string;
  nsfw: boolean;
  iconUrl: string;
};

/**
 * Synchronizes the Extension catalog inside the template database with the
 * keiyoushi index. Versions and icons of existing rows are refreshed, new
 * catalog rows are appended (not installed), catalog entries that disappeared
 * from keiyoushi are removed only when they are not installed. The source
 * rows of installed extensions are left untouched.
 */
export async function refreshTemplateExtensions(template: BackupSummary, extensions: TemplateExtension[]): Promise<{ template: BackupSummary; updated: number; added: number; removed: number }> {
  const unpacked = await unpack(template.buffer);
  const dbBytes = await unpacked.inner.file("tachimanga.db")!.async("uint8array");
  const db = await database(dbBytes);
  const counters = { updated: 0, added: 0, removed: 0 };
  try {
    assertIntegrity(db);
    const now = Date.now();
    const nowSeconds = Math.floor(now / 1000);
    const repo = rows(db, "SELECT CAST(id AS TEXT) AS id FROM Repo WHERE LOWER(name) LIKE '%keiyoushi%' AND deleted = 0 LIMIT 1")[0];
    const repoId = repo ? Number(text(repo.id)) : 0;
    const existing = new Map(rows(db, "SELECT CAST(id AS TEXT) AS id, pkg_name, is_installed FROM Extension")
      .map((row) => [text(row.pkg_name), { id: text(row.id), installed: Boolean(numeric(row.is_installed)) }]));
    const seen = new Set<string>();
    db.run("BEGIN IMMEDIATE");
    try {
      for (const extension of extensions) {
        seen.add(extension.pkgName);
        const current = existing.get(extension.pkgName);
        if (current) {
          db.run(`UPDATE Extension SET apk_name = ?, version_name = ?, version_code = ?, icon_url = ?, lang = ?,
            is_nsfw = ?, update_at = ?, dirty = 1 WHERE id = ?`, [
            extension.apkName, extension.versionName, extension.versionCode, extension.iconUrl, extension.lang,
            extension.nsfw ? 1 : 0, now, current.id,
          ]);
          counters.updated += 1;
        } else {
          db.run(`INSERT INTO Extension(apk_name, icon_url, name, pkg_name, version_name, version_code, lang, is_nsfw,
            is_installed, repo_id, apk_url, content_warning, create_at, update_at, dirty, commit_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?, ?, 1, 0)`, [
            extension.apkName, extension.iconUrl, extension.name, extension.pkgName, extension.versionName,
            extension.versionCode, extension.lang, extension.nsfw ? 1 : 0, repoId, extension.nsfw ? 1 : 0, now, now,
          ]);
          counters.added += 1;
        }
      }
      const stale = [...existing.entries()].filter(([pkg, row]) => !seen.has(pkg) && !row.installed);
      for (const [, row] of stale) {
        db.run("DELETE FROM Extension WHERE id = ? AND is_installed = 0", [row.id]);
        counters.removed += 1;
      }
      if (repo) db.run("UPDATE Repo SET last_meta_refresh_at = ?, update_at = ?, dirty = 1 WHERE id = ?", [nowSeconds, now, text(repo.id)]);
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
    assertIntegrity(db);
    const outputDb = db.export();
    unpacked.inner.file("tachimanga.db", outputDb);
    const contents = await unpacked.inner.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const checksum = await sha1(contents);
    unpacked.root.file("contents.zip", contents);
    unpacked.root.file("meta.json", JSON.stringify({ ...unpacked.meta, size: contents.length, checksum, updateAt: nowSeconds }, null, 2));
    const buffer = await unpacked.root.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    const reopened = await readTmb(buffer, template.name);
    if (!reopened.checksumValid) throw new Error("Повторная проверка контрольной суммы не прошла.");
    return { template: reopened, ...counters };
  } finally {
    db.close();
  }
}
