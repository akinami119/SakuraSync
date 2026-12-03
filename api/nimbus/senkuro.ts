import {
  chapterNumber,
  compareSourceFreshness,
  entryTitles,
  hasLargeDiscrepancy,
  normalizeTitle,
  titleSimilarity,
  type LibraryEntry,
  type MatchResult,
  type SourceChapter,
  type SourceManga,
} from "@contracts/nimbus";
import { loadSourcesConfig } from "./config";

const Q_SEARCH = `query searchTachiyomiManga($query: String, $offset: Int) {
  mangaTachiyomiSearch(query: $query, offset: $offset) {
    mangas { id slug originalName { lang content } titles { lang content }
      alternativeNames { lang content } cover { original { url } } }
  }
}`;
const Q_CHAPTERS = `query fetchTachiyomiChapters($mangaId: ID!) {
  mangaTachiyomiChapters(mangaId: $mangaId) {
    message
    chapters { id slug branchId name teamIds number volume createdAt updatedAt }
    teams { id slug name }
  }
}`;

type Name = { lang?: string; content?: string };
type ApiManga = {
  id: string;
  slug: string;
  originalName?: Name;
  titles?: Name[];
  alternativeNames?: Name[];
  cover?: { original?: { url?: string } };
};
type ApiChapter = {
  id: string;
  slug: string;
  branchId?: string;
  name?: string;
  number?: string | number;
  volume?: string | number;
  createdAt?: string;
  updatedAt?: string;
};

const searchCache = new Map<string, ApiManga[]>();
const chapterCache = new Map<string, SourceChapter[]>();
let lastRequest = 0;

function names(manga: ApiManga): string[] {
  return [...(manga.titles || []), ...(manga.alternativeNames || []), manga.originalName]
    .map((name) => name?.content?.trim() || "").filter(Boolean);
}

function displayTitle(manga: ApiManga): string {
  return manga.titles?.find((name) => name.lang?.toUpperCase() === "RU")?.content
    || names(manga)[0] || manga.slug;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function throttle(milliseconds: number): Promise<void> {
  const wait = Math.max(0, lastRequest + milliseconds - Date.now());
  if (wait) await delay(wait);
  lastRequest = Date.now();
}

async function graphql(operationName: string, query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
  const config = loadSourcesConfig().senkuro;
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await throttle(config.delayMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await fetch(config.api, {
        method: "POST",
        headers: {
          "User-Agent": config.userAgent,
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: config.origin,
          Referer: config.origin,
        },
        body: JSON.stringify({ operationName, query, variables }),
        signal: controller.signal,
      });
      const body = await response.text();
      if (response.status === 403 || /DDoS-Guard|Cloudflare|geoblocked/i.test(body)) {
        throw new Error("Senkuro ограничил доступ к API (DDoS-Guard). Попробуйте позже или импортируйте список/бэкап; защита не обходится.");
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Senkuro временно недоступен: HTTP ${response.status}.`);
        if (attempt < 2) {
          await delay(800 * (attempt + 1));
          continue;
        }
      }
      if (!response.ok) throw new Error(`Senkuro: HTTP ${response.status}.`);
      const payload = JSON.parse(body) as { data?: Record<string, unknown>; errors?: unknown };
      if (!payload.data) throw new Error(`Senkuro GraphQL: ${JSON.stringify(payload.errors || "пустой ответ").slice(0, 300)}`);
      return payload.data;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (/DDoS-Guard|GraphQL|HTTP 4\d\d/.test(lastError.message) && !/HTTP 429/.test(lastError.message)) break;
      if (attempt < 2) await delay(800 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("Senkuro не ответил.");
}

async function search(query: string): Promise<ApiManga[]> {
  const key = normalizeTitle(query);
  const cached = searchCache.get(key);
  if (cached) return cached;
  const data = await graphql("searchTachiyomiManga", Q_SEARCH, { query, offset: 0 });
  const payload = data.mangaTachiyomiSearch as { mangas?: ApiManga[] } | undefined;
  const mangas = payload?.mangas || [];
  searchCache.set(key, mangas);
  return mangas;
}

function pickBranch(chapters: SourceChapter[]): SourceChapter[] {
  const branches = new Map<string, SourceChapter[]>();
  chapters.forEach((chapter) => {
    const key = chapter.branchId || "default";
    branches.set(key, [...(branches.get(key) || []), chapter]);
  });
  const best = [...branches.values()].sort((a, b) => b.length - a.length)[0] || [];
  return best.sort((a, b) => a.number - b.number || dateValue(a) - dateValue(b));
}

function dateValue(chapter: SourceChapter): number {
  return Date.parse(chapter.createdAt || "") || 0;
}

async function chapters(mangaId: string): Promise<SourceChapter[]> {
  const cached = chapterCache.get(mangaId);
  if (cached) return cached;
  const data = await graphql("fetchTachiyomiChapters", Q_CHAPTERS, { mangaId });
  const payload = data.mangaTachiyomiChapters as { chapters?: ApiChapter[] } | undefined;
  const result = pickBranch((payload?.chapters || []).map((chapter) => ({
    id: String(chapter.id), slug: String(chapter.slug), number: chapterNumber(chapter.number),
    volume: chapterNumber(chapter.volume) || 1, name: chapter.name || "", branchId: chapter.branchId,
    createdAt: chapter.createdAt, updatedAt: chapter.updatedAt,
  })));
  chapterCache.set(mangaId, result);
  return result;
}

function toSourceManga(manga: ApiManga, sourceId: string, chapterList: SourceChapter[], matchedBy: string[]): SourceManga {
  return {
    source: "Senkuro", sourceId, id: manga.id, slug: manga.slug, title: displayTitle(manga),
    titles: [...new Set([displayTitle(manga), ...names(manga)])],
    cover: manga.cover?.original?.url,
    url: `${manga.id},,${manga.slug}`,
    realUrl: `https://senkuro.me/manga/${manga.slug}`,
    isNsfw: false,
    chapters: chapterList,
    matchedBy,
  };
}

type ShikimoriManga = { id: number; name?: string; russian?: string; english?: string; synonyms?: string[] };

// Shikimori is used as an independent title dictionary. It does not supply
// chapters for the Tachimanga backup; chapter records still come from the
// selected installed Senkuro extension.
const shikimoriCache = new Map<string, string[]>();
const anilistCache = new Map<string, string[]>();

async function anilistAliases(query: string): Promise<string[]> {
  const key = normalizeTitle(query);
  const cached = anilistCache.get(key);
  if (cached) return cached;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "SakuraSync/0.1" },
      body: JSON.stringify({
        query: "query ($search: String) { Page(perPage: 10) { media(search: $search, type: MANGA) { title { romaji english native userPreferred } synonyms } } }",
        variables: { search: query },
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`AniList: HTTP ${response.status}.`);
    const payload = await response.json() as { data?: { Page?: { media?: Array<{ title?: { romaji?: string; english?: string; native?: string; userPreferred?: string }; synonyms?: string[] }> } } };
    const aliases = [...new Set((payload.data?.Page?.media || []).flatMap((item) => [
      item.title?.romaji, item.title?.english, item.title?.native, item.title?.userPreferred, ...(item.synonyms || []),
    ]).filter((value): value is string => Boolean(value?.trim())))];
    anilistCache.set(key, aliases);
    return aliases;
  } finally {
    clearTimeout(timer);
  }
}

async function shikimoriAliases(query: string): Promise<string[]> {
  const key = normalizeTitle(query);
  const cached = shikimoriCache.get(key);
  if (cached) return cached;
  const config = loadSourcesConfig().shikimori;
  const url = `${config.api}/mangas?search=${encodeURIComponent(query)}&limit=10`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(config.timeoutMs, 7000));
  try {
    const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": config.userAgent }, signal: controller.signal });
    if (!response.ok) throw new Error(`Shikimori: HTTP ${response.status}.`);
    const data = await response.json() as ShikimoriManga[];
    const aliases = [...new Set(data.flatMap((item) => [item.russian, item.name, item.english, ...(item.synonyms || [])])
      .filter((value): value is string => Boolean(value?.trim())))];
    shikimoriCache.set(key, aliases);
    return aliases;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveSenkuro(entry: LibraryEntry, sourceId: string): Promise<MatchResult> {
  try {
    const originalQueries = entryTitles(entry).map((title) => title.replace(/[…‥]+$/, "").trim()).filter(Boolean);
    const lookupQueries = originalQueries.slice(0, 2);
    const aliasResults = await Promise.allSettled(lookupQueries.flatMap((query) => [shikimoriAliases(query), anilistAliases(query)]));
    const crossSourceAliases = aliasResults.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    const lookupSources = ["Senkuro"];
    if (aliasResults.some((result, index) => index % 2 === 0 && result.status === "fulfilled" && result.value.length)) lookupSources.push("Shikimori");
    if (aliasResults.some((result, index) => index % 2 === 1 && result.status === "fulfilled" && result.value.length)) lookupSources.push("AniList");
    const queries = [...new Set([...originalQueries, ...crossSourceAliases])].slice(0, 18);
    const searchQueries = [...new Set([originalQueries[0], ...crossSourceAliases, ...originalQueries.slice(1)])].filter((query): query is string => Boolean(query)).slice(0, 5);
    const found = new Map<string, ApiManga>();
    for (const query of searchQueries) {
      (await search(query)).forEach((manga) => found.set(manga.id, manga));
    }
    const scored = [...found.values()].map((manga) => {
      const candidateNames = names(manga);
      let score = Math.max(0, ...queries.map((query) => Math.max(0, ...candidateNames.map((name) => titleSimilarity(query, name)))));
      const exact = candidateNames.some((name) => queries.some((query) => normalizeTitle(name) === normalizeTitle(query)));
      const prefix = entry.truncated && candidateNames.some((name) => queries.some((query) => normalizeTitle(name).startsWith(normalizeTitle(query))));
      if (exact) score = 1;
      else if (prefix) score = Math.max(score, 0.97);
      return { manga, score };
    }).filter((candidate) => candidate.score >= 0.88)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) {
      return { entryId: entry.id, status: "not_found", candidates: [], strategy: entry.readChapters.length ? "byNumbers" : "firstN", resolved: false };
    }
    const candidates: SourceManga[] = [];
    for (const candidate of scored.slice(0, 6)) {
      const chapterList = await chapters(candidate.manga.id);
      candidates.push(toSourceManga(candidate.manga, sourceId, chapterList, lookupSources));
    }
    candidates.sort((a, b) => {
      const aScore = scored.find((item) => item.manga.id === a.id)?.score || 0;
      const bScore = scored.find((item) => item.manga.id === b.id)?.score || 0;
      if (aScore !== bScore) return bScore - aScore;
      const aDistance = Math.abs(a.chapters.length - entry.total) / Math.max(entry.total, 1);
      const bDistance = Math.abs(b.chapters.length - entry.total) / Math.max(entry.total, 1);
      if (Math.abs(aDistance - bDistance) > 0.03) return aDistance - bDistance;
      return compareSourceFreshness(a, b);
    });
    // Fully OCR-detected titles (no trailing "…") whose top candidate matches
    // an entry title exactly are safe to carry over without a manual check.
    // Truncated titles and chapter-count discrepancies stay unconfirmed and
    // land in the Questions queue for an explicit decision.
    const exactMatch = candidates[0].titles.some((title) => queries.some((query) => normalizeTitle(title) === normalizeTitle(query)));
    const confirmed = !entry.truncated && exactMatch && !hasLargeDiscrepancy(entry, candidates[0]);
    return {
      entryId: entry.id, status: "matched", selected: candidates[0], candidates,
      strategy: entry.readChapters.length ? "byNumbers" : "firstN", resolved: false, confirmed,
    };
  } catch (error) {
    return {
      entryId: entry.id, status: "error", candidates: [],
      error: error instanceof Error ? error.message : String(error),
      strategy: entry.readChapters.length ? "byNumbers" : "firstN", resolved: false, confirmed: false,
    };
  }
}
