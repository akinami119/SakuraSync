/**
 * Single-executable entry point for the Windows SakuraSync.exe build.
 *
 * The normal production server (api/boot.ts) reads its static files from
 * dist/public on disk. The SEA build embeds those files into the executable
 * as Node SEA assets instead, so SakuraSync.exe is fully self-contained: it needs
 * no node_modules, no dist folder and no environment variables. Double-click
 * starts the local server and opens the app in the default browser; closing
 * the console window stops it.
 */
import { exec } from "node:child_process";
import mimeManifest from "./sea-assets-manifest.json";

// Avoid env.required() throwing for OAuth/MySQL variables: the user scenario
// never needs them, and api/boot.ts only serves from disk in production mode.
// The SEA entry serves embedded assets itself.
if (!process.env.NODE_ENV) process.env.NODE_ENV = "development";

const MIME_FALLBACK = "application/octet-stream";
const mimeByPath = mimeManifest as Record<string, string>;

async function main() {
  const sea = await import("node:sea");

  const readAsset = (path: string): ArrayBuffer | null => {
    try {
      return sea.getAsset(path) ?? null;
    } catch {
      return null;
    }
  };

  const { default: app } = await import("./boot");

  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    if (c.req.path.startsWith("/api/")) return next();
    let path = c.req.path;
    if (path === "/") path = "/index.html";
    let buffer = readAsset(path);
    let mime = mimeByPath[path];
    if (!buffer && !path.includes(".")) {
      // SPA fallback: client-side routes get index.html.
      buffer = readAsset("/index.html");
      mime = mimeByPath["/index.html"];
    }
    if (!buffer) return c.notFound();
    return new Response(buffer, { headers: { "content-type": mime ?? MIME_FALLBACK } });
  });

  const { serve } = await import("@hono/node-server");
  const port = Number.parseInt(process.env.PORT || "3000");
  const url = `http://localhost:${port}/`;
  serve({ fetch: app.fetch, port }, () => {
    console.log(`SakuraSync запущен на ${url}`);
    // Открыть приложение в браузере по умолчанию. Ошибка запуска браузера не
    // критична — адрес уже выведен в консоль.
    exec(`start "" "${url}"`, () => undefined);
  });
}

void main();
