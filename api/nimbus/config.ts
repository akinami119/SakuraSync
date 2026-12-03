import { readFileSync } from "node:fs";
import path from "node:path";
import seaSourcesConfig from "../sea-sources-config.json";

export type SourcesConfig = {
  senkuro: { api: string; origin: string; userAgent: string; delayMs: number; timeoutMs: number };
  shikimori: { api: string; userAgent: string; timeoutMs: number };
};

export function loadSourcesConfig(): SourcesConfig {
  const candidates = [path.resolve("config/sources.json"), path.resolve("dist/config/sources.json")];
  for (const filename of candidates) {
    try {
      return JSON.parse(readFileSync(filename, "utf8")) as SourcesConfig;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  // В single-executable сборке (SakuraSync.exe) конфиг вшит в bundle скриптом
  // build-sea.mjs; обычная поставка держит файл-пустышку {}.
  const embedded = seaSourcesConfig as { __sea?: boolean } & Partial<SourcesConfig>;
  if (embedded.__sea) return embedded as SourcesConfig;
  throw new Error("Не найден config/sources.json.");
}
