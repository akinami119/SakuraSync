export type KeiyoushiExtension = {
  pkgName: string;
  apkName: string;
  name: string;
  versionName: string;
  versionCode: number;
  lang: string;
  nsfw: boolean;
  iconUrl: string;
};

const INDEX_URL = "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json";
const CACHE_TTL_MS = 30 * 60 * 1000;

let cache: { at: number; extensions: KeiyoushiExtension[] } | undefined;

type RawExtension = {
  name?: string;
  packageName?: string;
  resources?: { apkUrl?: string; iconUrl?: string };
  versionCode?: string | number;
  versionName?: string;
  contentWarning?: string;
  sources?: { language?: string }[];
};

function apkNameFromUrl(url: string | undefined, pkg: string): string {
  if (url) {
    const tail = url.split("/").pop();
    if (tail) return tail;
  }
  return `${pkg}.apk`;
}

/** Fetches the keiyoushi extension catalog and normalizes it for the template
 * refresh. Cached server-side for 30 minutes; a stale cache is returned when
 * GitHub is unreachable so the app keeps working offline. */
export async function fetchKeiyoushiExtensions(): Promise<{ extensions: KeiyoushiExtension[]; cachedAt: number; fromCache: boolean }> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return { extensions: cache.extensions, cachedAt: cache.at, fromCache: true };
  }
  try {
    const response = await fetch(INDEX_URL, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`index.json: HTTP ${response.status}`);
    const payload = await response.json() as { extensionList?: { extensions?: RawExtension[] } };
    const raw = payload.extensionList?.extensions;
    if (!Array.isArray(raw) || !raw.length) throw new Error("index.json: пустой список расширений");
    const extensions: KeiyoushiExtension[] = raw.flatMap((item) => {
      const pkgName = String(item.packageName || "").trim();
      if (!pkgName) return [];
      const sources = Array.isArray(item.sources) ? item.sources : [];
      const lang = sources[0]?.language || "all";
      return [{
        pkgName,
        apkName: apkNameFromUrl(item.resources?.apkUrl, pkgName),
        name: String(item.name || pkgName),
        versionName: String(item.versionName || "0"),
        versionCode: Number(item.versionCode) || 0,
        lang,
        nsfw: item.contentWarning === "CONTENT_WARNING_NSFW",
        iconUrl: String(item.resources?.iconUrl || ""),
      }];
    });
    cache = { at: Date.now(), extensions };
    return { extensions, cachedAt: cache.at, fromCache: false };
  } catch (error) {
    if (cache) return { extensions: cache.extensions, cachedAt: cache.at, fromCache: true };
    throw error instanceof Error ? error : new Error(String(error));
  }
}
