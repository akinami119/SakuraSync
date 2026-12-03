import protobuf from "protobufjs";
import { gzip, ungzip } from "pako";
import { createEntry, hasLargeDiscrepancy, type LibraryEntry, type MatchResult, type SourceChapter, type SourceManga } from "@contracts/nimbus";

// Field numbers and restore semantics follow Mihon v0.21.3's official backup models.
const SCHEMA = `
syntax = "proto3";
message Backup {
  repeated BackupManga backupManga = 1;
  repeated BackupCategory backupCategories = 2;
  repeated BackupSource backupSources = 101;
}
message BackupManga {
  int64 source = 1;
  string url = 2;
  string title = 3;
  string artist = 4;
  string author = 5;
  string description = 6;
  repeated string genre = 7;
  int32 status = 8;
  string thumbnailUrl = 9;
  int64 dateAdded = 13;
  int32 viewer = 14;
  repeated BackupChapter chapters = 16;
  repeated int64 categories = 17;
  bool favorite = 100;
  int32 chapterFlags = 101;
  int32 viewer_flags = 103;
  repeated BackupHistory history = 104;
  int32 updateStrategy = 105;
  int64 favoriteModifiedAt = 107;
  repeated string excludedScanlators = 108;
  string notes = 110;
  bool initialized = 111;
  bytes memo = 112;
  int64 nextUpdate = 113;
}
message BackupChapter {
  string url = 1;
  string name = 2;
  string scanlator = 3;
  bool read = 4;
  bool bookmark = 5;
  int64 lastPageRead = 6;
  int64 dateFetch = 7;
  int64 dateUpload = 8;
  float chapterNumber = 9;
  int64 sourceOrder = 10;
  bytes memo = 13;
}
message BackupCategory {
  string name = 1;
  int64 order = 2;
  int64 id = 3;
  int64 flags = 100;
}
message BackupHistory {
  string url = 1;
  int64 lastRead = 2;
  int64 readDuration = 3;
}
message BackupSource {
  string name = 1;
  int64 sourceId = 2;
}
`;

const root = protobuf.parse(SCHEMA).root;
const Backup = root.lookupType("Backup");

type ProtoManga = {
  source: string | number;
  url: string;
  title: string;
  chapters?: ProtoChapter[];
  categories?: Array<string | number>;
  history?: Array<{ lastRead?: string | number; readDuration?: string | number }>;
};
type ProtoChapter = { read?: boolean; chapterNumber?: number; dateUpload?: string | number };
type ProtoBackup = {
  backupManga?: ProtoManga[];
  backupCategories?: Array<{ name: string; order?: string | number }>;
};

function longNumber(value: string | number | undefined): number {
  return Number(value || 0);
}

export function readMihonBackup(buffer: ArrayBuffer): LibraryEntry[] {
  const bytes = new Uint8Array(buffer);
  const decoded = Backup.toObject(Backup.decode(ungzip(bytes)), { longs: String, defaults: false }) as ProtoBackup;
  const categories = new Map((decoded.backupCategories || []).map((category, index) => [Number(category.order ?? index), category.name]));
  return (decoded.backupManga || []).filter((manga) => manga.title && manga.url).map((manga) => {
    const chapters = manga.chapters || [];
    const read = chapters.filter((chapter) => chapter.read);
    const history = [...(manga.history || [])].sort((a, b) => longNumber(b.lastRead) - longNumber(a.lastRead))[0];
    return createEntry({
      title: manga.title,
      category: categories.get(Number(manga.categories?.[0] ?? -1)) || "Сортировка",
      read: read.length,
      total: chapters.length,
      readChapters: read.map((chapter) => Number(chapter.chapterNumber || 0)),
      url: manga.url,
      site: String(manga.source),
      history: history ? {
        lastReadAt: longNumber(history.lastRead),
        readDuration: longNumber(history.readDuration),
      } : undefined,
      origins: [{ source: "Mihon", value: manga.title, read: read.length, total: chapters.length }],
    });
  });
}

function chapterUrl(manga: SourceManga, chapter: SourceChapter): string {
  if (chapter.url) return chapter.url;
  if (manga.source === "Senkuro") {
    const numericSlug = /^\d+$/.test(chapter.slug) ? chapter.slug : chapter.slug || chapter.id;
    return `${manga.id},,${manga.slug},,${chapter.id},,${numericSlug}`;
  }
  return `${manga.url},,${chapter.id},,${chapter.slug}`;
}

export function writeMihonBackup(entries: LibraryEntry[], matches: Record<string, MatchResult>, categories: string[]): { blob: Blob; added: number } {
  const categoryOrder = new Map(categories.map((name, index) => [name, index]));
  const now = Date.now();
  const sourcePayload = new Map<string, { name: string; sourceId: string }>();
  const mangaPayload = entries.flatMap((entry) => {
    const match = matches[entry.id];
    const manga = match?.selected;
    if (!manga || match.strategy === "skip") return [];
    if (hasLargeDiscrepancy(entry, manga) && !match.resolved) {
      throw new Error(`«${entry.title}»: сначала выберите действие в очереди расхождений.`);
    }
    sourcePayload.set(manga.sourceId, { name: manga.source, sourceId: manga.sourceId });
    const chapters = manga.chapters.map((chapter, index) => ({
      url: chapterUrl(manga, chapter),
      name: `${chapter.volume || 1}. Глава ${chapter.number}${chapter.name ? ` ${chapter.name}` : ""}`,
      read: match.strategy === "allRead" || (match.strategy === "byNumbers" && entry.readChapters.length
        ? entry.readChapters.some((number) => Math.abs(number - chapter.number) < 0.0001)
        : index < entry.read),
      chapterNumber: chapter.number,
      sourceOrder: index + 1,
      dateUpload: chapter.createdAt ? Date.parse(chapter.createdAt) : 0,
      dateFetch: now,
    }));
    const historyChapter = entry.history?.lastChapter != null
      ? chapters.find((chapter) => Math.abs(chapter.chapterNumber - Number(entry.history?.lastChapter)) < 0.0001 && chapter.read)
      : [...chapters].reverse().find((chapter) => chapter.read);
    return [{
      source: manga.sourceId,
      url: manga.url,
      title: manga.title,
      thumbnailUrl: manga.cover || "",
      dateAdded: now,
      favorite: true,
      initialized: false,
      categories: [categoryOrder.get(entry.category) ?? 0],
      chapters,
      history: entry.history?.lastReadAt && historyChapter ? [{
        url: historyChapter.url,
        lastRead: entry.history.lastReadAt,
        readDuration: entry.history.readDuration || 0,
      }] : [],
    }];
  });
  const payload = {
    backupManga: mangaPayload,
    backupCategories: categories.map((name, index) => ({ name, order: index, id: index })),
    backupSources: [...sourcePayload.values()],
  };
  const message = Backup.fromObject(payload);
  const error = Backup.verify(message);
  if (error) throw new Error(`Ошибка схемы Mihon: ${error}`);
  const compressed = new Uint8Array(gzip(Backup.encode(message).finish(), { level: 6 }));
  return { blob: new Blob([compressed.buffer], { type: "application/gzip" }), added: mangaPayload.length };
}
