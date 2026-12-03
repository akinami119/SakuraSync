/**
 * Builds SakuraSync.exe — a self-contained Windows single-executable application
 * (Node SEA). The production bundle (npm run build) must exist first:
 *
 *   npm run build
 *   npm run build:exe
 *
 * The script embeds dist/public + config/sources.json as SEA assets, bundles
 * api/sea-main.ts, generates the SEA blob, and injects it into a copy of the
 * local Node binary with postject. The result is dist/SakuraSync.exe.
 *
 * It runs the same Node that executes this script — use Node 22 or newer.
 */
import { execFileSync } from "node:child_process";
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");
const distDir = path.join(appDir, "dist");
const publicDir = path.join(distDir, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".traineddata": "application/octet-stream",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function collectFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else out.push(full);
  }
  return out;
}

const publicFiles = collectFiles(publicDir);
const assets = {};
const mimeManifest = {};
for (const file of publicFiles) {
  const urlPath = "/" + path.relative(publicDir, file).split(path.sep).join("/");
  assets[urlPath] = file;
  mimeManifest[urlPath] = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}
// Конфиг источников тоже вшивается (см. api/nimbus/config.ts — SEA fallback).
assets["/config/sources.json"] = path.join(distDir, "config", "sources.json");
fs.writeFileSync(path.join(appDir, "api/sea-assets-manifest.json"), JSON.stringify(mimeManifest, null, 2));

console.log(`SEA assets: ${Object.keys(assets).length} files`);

// Вшиваем конфиг источников в bundle (fallback читается из api/nimbus/config.ts).
const sourcesConfig = JSON.parse(fs.readFileSync(path.join(distDir, "config", "sources.json"), "utf8"));
fs.writeFileSync(path.join(appDir, "api/sea-sources-config.json"), JSON.stringify({ __sea: true, ...sourcesConfig }, null, 2));
esbuild.buildSync({
  entryPoints: [path.join(appDir, "api/sea-main.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path.join(distDir, "sea-main.js"),
  external: [],
  logLevel: "silent",
});

const seaConfigPath = path.join(distDir, "sea-config.json");
fs.writeFileSync(seaConfigPath, JSON.stringify({
  main: "sea-main.js",
  output: "sea-prep.blob",
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
  assets,
}, null, 2));

const nodeBinary = process.env.SAKURASYNC_SEA_NODE ?? process.env.NIMBUS_SEA_NODE ?? process.execPath;
execFileSync(nodeBinary, ["--experimental-sea-config", "sea-config.json"], { cwd: distDir, stdio: "inherit" });

const exePath = path.join(distDir, "SakuraSync.exe");
fs.copyFileSync(nodeBinary, exePath);
execFileSync(nodeBinary, [
  path.join(appDir, "node_modules/postject/dist/cli.js"),
  exePath,
  "NODE_SEA_BLOB",
  path.join(distDir, "sea-prep.blob"),
  "--sentinel-fuse",
  "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
], { cwd: distDir, stdio: "inherit" });

console.log(`Готово: ${exePath}`);
