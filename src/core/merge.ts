import { createEntry, entryTitles, normalizeTitle, type LibraryEntry } from "@contracts/nimbus";

export function mergeLibraries(groups: LibraryEntry[][]): LibraryEntry[] {
  const merged: LibraryEntry[] = [];
  const keys = new Map<string, string>();

  for (const group of groups) {
    for (const input of group) {
      const entry = createEntry(input);
      const entryKeys = entryTitles(entry).map(normalizeTitle).filter(Boolean);
      const existingId = entryKeys.map((key) => keys.get(key)).find(Boolean);
      const existingIndex = existingId ? merged.findIndex((item) => item.id === existingId) : -1;
      if (existingIndex < 0) {
        merged.push(entry);
        entryKeys.forEach((key) => keys.set(key, entry.id));
        continue;
      }

      const current = merged[existingIndex];
      const preferIncoming = entry.read > current.read
        || (entry.read === current.read && entry.total > current.total);
      const combinedTitles = [...new Set([...entryTitles(current), ...entryTitles(entry)])];
      const title = current.truncated && !entry.truncated ? entry.title : current.title;
      const next: LibraryEntry = {
        ...current,
        title,
        truncated: current.truncated && entry.truncated,
        read: Math.max(current.read, entry.read),
        total: Math.max(current.total, entry.total),
        readChapters: [...new Set([...current.readChapters, ...entry.readChapters])].sort((a, b) => a - b),
        altTitles: combinedTitles.filter((name) => name !== title),
        category: preferIncoming && current.category === "Сортировка" ? entry.category : current.category,
        site: current.site || entry.site,
        slug: current.slug || entry.slug,
        url: current.url || entry.url,
        isNsfw: current.isNsfw || entry.isNsfw,
        history: (entry.history?.lastReadAt || 0) > (current.history?.lastReadAt || 0) ? entry.history : current.history,
        origins: [...current.origins, ...entry.origins],
      };
      merged[existingIndex] = next;
      entryKeys.forEach((key) => keys.set(key, current.id));
    }
  }
  return merged;
}

export function categoryOrder(entries: LibraryEntry[]): string[] {
  return [...new Set(entries.map((entry) => entry.category || "Сортировка"))];
}
