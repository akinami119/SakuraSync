import { createEntry, type LibraryEntry } from "@contracts/nimbus";
import { loadSourcesConfig } from "./config";

export type SiteName = "Shikimori" | "MangaLib" | "HentaiLib" | "MangaBuff" | "Senkuro";
export type ParsedProfile = { site: SiteName; id: string; nickname?: string };

export interface SiteAdapter {
  parseProfileUrl(url: string): ParsedProfile | undefined;
  fetchLibrary(profile: ParsedProfile): Promise<LibraryEntry[]>;
}

export function parseProfileUrl(value: string): ParsedProfile {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname;
  let match: RegExpMatchArray | null;
  if (/^shikimori\.(one|io|me)$/.test(host)) {
    match = path.match(/^\/?(?:users\/)?([^/]+)/i);
    if (match?.[1]) return { site: "Shikimori", id: match[1], nickname: /^\d+$/.test(match[1]) ? undefined : match[1] };
  }
  if (["mangalib.org", "mangalib.me"].includes(host) && (match = path.match(/\/user\/(\d+)/i))) return { site: "MangaLib", id: match[1] };
  if (["hentailib.me", "hentailib.org"].includes(host) && (match = path.match(/\/user\/(\d+)/i))) return { site: "HentaiLib", id: match[1] };
  if (host === "mangabuff.ru" && (match = path.match(/\/users\/(\d+)/i))) return { site: "MangaBuff", id: match[1] };
  if (["senkuro.com", "senkuro.me"].includes(host) && (match = path.match(/\/users\/([^/]+)/i))) return { site: "Senkuro", id: match[1], nickname: match[1] };
  throw new Error("Ссылка не распознана. Поддерживаются профили Shikimori, MangaLib, HentaiLib, MangaBuff и Senkuro.");
}

async function requestJson(url: string, userAgent: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": userAgent }, signal: controller.signal,
    });
    const body = await response.text();
    if (response.status === 403 || /DDoS-Guard|Cloudflare|geoblocked/i.test(body)) {
      throw new Error("Сайт ограничил доступ защитой от автоматических запросов. Загрузите экспорт, текст или скриншоты; обход защиты не выполняется.");
    }
    if (!response.ok) throw new Error(`Сайт ответил HTTP ${response.status}.`);
    return JSON.parse(body) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

const SHIKIMORI_CATEGORIES: Record<string, string> = {
  planned: "Буду читать", watching: "Читаю", rewatching: "Перечитываю",
  completed: "Прочитано", on_hold: "Отложено", dropped: "Брошено",
};

type ShikimoriRate = {
  status: string;
  chapters: number;
  updated_at: string;
  manga?: { id: number; name: string; russian?: string; chapters?: number; url?: string };
};

async function fetchShikimori(profile: ParsedProfile): Promise<LibraryEntry[]> {
  const config = loadSourcesConfig().shikimori;
  const userUrl = `${config.api}/users/${encodeURIComponent(profile.id)}${profile.nickname ? "?is_nickname=1" : ""}`;
  const user = await requestJson(userUrl, config.userAgent, config.timeoutMs) as { id: number; nickname: string };
  const rates = await requestJson(`${config.api}/users/${user.id}/manga_rates?limit=5000&censored=false`, config.userAgent, config.timeoutMs) as ShikimoriRate[];
  return rates.filter((rate) => rate.manga).map((rate) => createEntry({
    title: rate.manga!.russian || rate.manga!.name,
    altTitles: [rate.manga!.name, rate.manga!.russian || ""].filter(Boolean),
    category: SHIKIMORI_CATEGORIES[rate.status] || "Сортировка",
    read: Number(rate.chapters) || 0,
    total: Number(rate.manga!.chapters) || 0,
    site: "Shikimori",
    slug: String(rate.manga!.id),
    url: rate.manga!.url ? `https://shikimori.one${rate.manga!.url}` : undefined,
    history: { lastReadAt: Date.parse(rate.updated_at) || undefined },
    origins: [{ source: `Shikimori · ${user.nickname}`, value: rate.manga!.russian || rate.manga!.name, read: rate.chapters, total: rate.manga!.chapters || 0 }],
  }));
}

export const siteAdapters: Record<SiteName, SiteAdapter> = {
  Shikimori: { parseProfileUrl, fetchLibrary: fetchShikimori },
  MangaLib: {
    parseProfileUrl,
    fetchLibrary: async () => { throw new Error("MangaLib не вернул проверенный публичный список. Загрузите экспорт, текст или скриншоты."); },
  },
  HentaiLib: {
    parseProfileUrl,
    fetchLibrary: async () => { throw new Error("HentaiLib не вернул проверенный публичный список. Загрузите экспорт, текст или скриншоты."); },
  },
  MangaBuff: {
    parseProfileUrl,
    fetchLibrary: async () => { throw new Error("MangaBuff требует проверки доступа в браузере. Загрузите экспорт, текст или скриншоты."); },
  },
  Senkuro: {
    parseProfileUrl,
    fetchLibrary: async () => { throw new Error("Публичный экспорт закладок Senkuro не подтверждён. Загрузите список или скриншоты."); },
  },
};
