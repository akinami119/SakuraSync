import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * Local AI sidecar for SakuraSync. A stock llama.cpp `llama-server.exe` (CPU
 * build, MIT license) runs SmolVLM2-2.2B-Instruct (Apache-2.0, Q8) as a child
 * process. SakuraSync talks to it over 127.0.0.1, so a model crash or OOM
 * kills only the sidecar — the main app silently falls back to plain OCR.
 * No Python, no CUDA, no API keys; everything downloads once and then works
 * offline.
 */

export type AiState = "off" | "downloading" | "starting" | "ready" | "error";

export type AiStatus = {
  state: AiState;
  ramMB: number;
  dataDir: string;
  modelName: string;
  /** Bytes still to download (0 when everything is on disk). */
  pendingBytes: number;
  /** Bytes of model + engine already installed. */
  installedBytes: number;
  download?: { file: string; done: number; total: number };
  error?: string;
  serverRunning: boolean;
  unsupported?: boolean;
};

export type AiTitleVerdict = { action: "ok" } | { action: "fix"; title: string };

export type AiCardVerdict = { readable: boolean; title?: string };

const MODEL_NAME = "SmolVLM2-2.2B-Instruct (Q8)";
const MODEL_FILES = [
  "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/main/SmolVLM2-2.2B-Instruct-Q8_0.gguf",
  "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/main/mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
] as const;
const ENGINE_RELEASES_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10";
const ENGINE_ASSET_PATTERN = /^llama-b\d+-bin-win-cpu-x64\.zip$/;
const USER_AGENT = "SakuraSync/1.0 (local AI sidecar installer)";
// Rough expected sizes for the UI progress hint (the real numbers come from
// the download's content-length header).
const EXPECTED_BYTES = {
  [path.basename(MODEL_FILES[0])]: 1_928_000_000,
  [path.basename(MODEL_FILES[1])]: 593_000_000,
};

function dataDir(): string {
  if (process.env.SAKURASYNC_DATA_DIR) return process.env.SAKURASYNC_DATA_DIR;
  if (process.env.NIMBUS_DATA_DIR) return process.env.NIMBUS_DATA_DIR;
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const dir = path.join(base, "SakuraSync");
    const legacy = path.join(base, "Nimbus");
    // One-time rename from the Nimbus-era data directory so the downloaded
    // model and engine survive the rebrand without a second download.
    try {
      if (!existsSync(dir) && existsSync(legacy)) renameSync(legacy, dir);
    } catch { return legacy; }
    return dir;
  }
  return path.join(os.homedir(), ".sakurasync");
}

function binDir(): string { return path.join(dataDir(), "engine"); }
function modelsDir(): string { return path.join(dataDir(), "models"); }
function modelPath(): string { return path.join(modelsDir(), "SmolVLM2-2.2B-Instruct-Q8_0.gguf"); }
function mmprojPath(): string { return path.join(modelsDir(), "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf"); }

function dirBytes(dir: string): number {
  try {
    return readdirSync(dir, { recursive: true })
      .filter((name) => typeof name === "string")
      .reduce((sum, name) => {
        try {
          const stats = statSync(path.join(dir, name));
          return stats.isFile() ? sum + stats.size : sum;
        } catch { return sum; }
      }, 0);
  } catch { return 0; }
}

let state: AiState = "off";
let lastError = "";
let downloadProgress: { file: string; done: number; total: number } | undefined;
let installPromise: Promise<void> | undefined;
let server: ChildProcess | undefined;
let serverPort = 0;
let serverStartPromise: Promise<void> | undefined;

async function findServerExe(): Promise<string | undefined> {
  const search = (dir: string): string | undefined => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return undefined; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = search(full);
        if (found) return found;
      } else if (entry.name.toLowerCase() === "llama-server.exe") return full;
    }
    return undefined;
  };
  return search(binDir());
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error("Нет свободного порта"))));
    });
  });
}

async function downloadFile(url: string, target: string, label: string): Promise<void> {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT }, redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Загрузка ${label}: HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length") || 0);
  downloadProgress = { file: label, done: 0, total };
  const partial = `${target}.part`;
  mkdirSync(path.dirname(target), { recursive: true });
  const writer = createWriteStream(partial);
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      downloadProgress = { file: label, done: downloadProgress.done + value.length, total };
      if (!writer.write(value)) await new Promise<void>((resolve) => writer.once("drain", () => resolve()));
    }
    await new Promise<void>((resolve, reject) => writer.end((error?: Error | null) => (error ? reject(error) : resolve())));
    const { renameSync } = await import("node:fs");
    renameSync(partial, target);
  } catch (error) {
    writer.destroy();
    rmSync(partial, { force: true });
    throw error;
  }
}

async function extractZip(archive: string, target: string): Promise<void> {
  mkdirSync(target, { recursive: true });
  const commands: [string, string[]][] = process.platform === "win32"
    ? [["tar", ["-xf", archive, "-C", target]],
      ["powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath "${archive}" -DestinationPath "${target}" -Force`]]]
    : [["unzip", ["-o", archive, "-d", target]]];
  let last = new Error("Не удалось распаковать движок");
  for (const [command, args] of commands) {
    const code = await new Promise<number>((resolve) => {
      const child = spawn(command, args, { stdio: "ignore" });
      child.once("error", () => resolve(-1));
      child.once("exit", (value) => resolve(value ?? -1));
    });
    if (code === 0) return;
    last = new Error(`Распаковка через ${command} завершилась с кодом ${code}`);
  }
  throw last;
}

async function engineAssetUrl(): Promise<string> {
  const response = await fetch(ENGINE_RELEASES_API, { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error(`GitHub releases: HTTP ${response.status}`);
  const releases = await response.json() as Array<{ assets?: Array<{ name: string; browser_download_url: string }> }>;
  for (const release of releases) {
    const asset = (release.assets || []).find((item) => ENGINE_ASSET_PATTERN.test(item.name));
    if (asset) return asset.browser_download_url;
  }
  throw new Error("Не найдена Windows CPU-сборка llama.cpp");
}

async function install(): Promise<void> {
  if (installPromise) return installPromise;
  installPromise = (async () => {
    lastError = "";
    try {
      if (process.platform !== "win32") throw new Error("AI-движок пока собран только под Windows");
      state = "downloading";
      downloadProgress = undefined;
      if (!(await findServerExe())) {
        const url = await engineAssetUrl();
        const archive = path.join(binDir(), "llama-cpu.zip");
        await downloadFile(url, archive, "llama.cpp (движок)");
        await extractZip(archive, binDir());
        rmSync(archive, { force: true });
        if (!(await findServerExe())) throw new Error("В архиве движка нет llama-server.exe");
      }
      if (!existsSync(modelPath())) await downloadFile(MODEL_FILES[0], modelPath(), "SmolVLM2-2.2B (модель)");
      if (!existsSync(mmprojPath())) await downloadFile(MODEL_FILES[1], mmprojPath(), "SmolVLM2 vision (mmproj)");
      downloadProgress = undefined;
      state = "ready";
    } catch (error) {
      downloadProgress = undefined;
      lastError = error instanceof Error ? error.message : String(error);
      state = "error";
      // AI is optional: a failed install must never block OCR, so the error is
      // reported through status instead of crashing the pipeline.
    } finally {
      installPromise = undefined;
    }
  })();
  return installPromise;
}

async function waitForHealth(port: number, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch { /* still loading */ }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  throw new Error("AI-движок не отвечает после загрузки модели");
}

async function ensureServer(): Promise<number> {
  if (server && serverPort) return serverPort;
  if (serverStartPromise) return serverStartPromise.then(() => serverPort);
  serverStartPromise = (async () => {
    const exe = await findServerExe();
    if (!exe || !existsSync(modelPath()) || !existsSync(mmprojPath())) throw new Error("AI не установлен");
    serverPort = await freePort();
    const threads = Math.max(1, Math.min(4, os.cpus().length));
    server = spawn(exe, [
      "-m", modelPath(), "--mmproj", mmprojPath(),
      "--host", "127.0.0.1", "--port", String(serverPort),
      "-c", "2048", "-ngl", "0", "--threads", String(threads), "--no-webui",
    ], { stdio: "ignore" });
    server.once("exit", () => { server = undefined; serverPort = 0; });
    state = "starting";
    try {
      await waitForHealth(serverPort, Date.now() + 120_000);
      state = "ready";
    } catch (error) {
      server.kill();
      server = undefined;
      serverPort = 0;
      throw error;
    }
  })();
  try {
    await serverStartPromise;
  } finally {
    serverStartPromise = undefined;
  }
  return serverPort;
}

function stopServer(): void {
  if (server) { server.kill(); server = undefined; serverPort = 0; }
}

async function chat(messages: unknown[], maxTokens: number, timeoutMs: number): Promise<string> {
  const port = await ensureServer();
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, temperature: 0, max_tokens: maxTokens, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`AI ответил HTTP ${response.status}`);
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("Пустой ответ AI");
  return content;
}

/** Tolerant JSON extraction: small VLMs sometimes wrap JSON in prose. */
export function parseAiJson(text: string): Record<string, unknown> | undefined {
  const match = /\{[^{}]*\}/s.exec(text);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

export async function verifyTitle(title: string): Promise<AiTitleVerdict> {
  // Single user turn: small instruct models echo system prompts back. No JSON
  // either — the contract is "OK" or the corrected title alone.
  const content = await chat([
    { role: "user", content: `Название тайтла манги распознано OCR как «${title}». Если название выглядит нормально — ответь одним словом OK. Если видишь явные ошибки OCR (посторонние символы, склейки слов, перепутанные буквы) — напиши только исправленное название, без пояснений. Не дописывай обрезанное название и не выдумывай данные.` },
  ], 200, 60_000);
  const cleaned = content.replace(/^["«»"]+|["«»"]+$/g, "").trim();
  if (!cleaned || /^ok\b/iu.test(cleaned)) return { action: "ok" };
  return { action: "fix", title: cleaned };
}

export async function verifyCard(imageDataUrl: string): Promise<AiCardVerdict> {
  const content = await chat([
    { role: "user", content: [
      { type: "text", text: "На изображении — название тайтла из каталога манги, разрезанное на 3 перекрывающиеся строки для удобства чтения. Прочитай самый крупный текст и ответь только названием, одной строкой. Игнорируй цифры, счётчики глав, даты и слова вроде «Начать» и «Манхва». Если названия не видно — ответь UNREADABLE." },
      { type: "image_url", image_url: { url: imageDataUrl } },
    ] },
  ], 200, 180_000);
  if (/unreadable/i.test(content)) return { readable: false };
  return { readable: true, title: content.replace(/^["«]|["»]$/g, "").trim() };
}

export async function aiStatus(): Promise<AiStatus> {
  const installedBytes = dirBytes(modelsDir()) + dirBytes(binDir());
  const ready = existsSync(modelPath()) && existsSync(mmprojPath()) && Boolean(await findServerExe());
  if (state === "off" && ready) state = "ready";
  if (state === "ready" && !ready) state = "off";
  const pendingBytes = Object.entries(EXPECTED_BYTES)
    .filter(([name]) => !existsSync(path.join(modelsDir(), name)))
    .reduce((sum, [, size]) => sum + size, 0);
  return {
    state,
    ramMB: Math.round(os.totalmem() / 1024 / 1024),
    dataDir: dataDir(),
    modelName: MODEL_NAME,
    pendingBytes,
    installedBytes,
    download: downloadProgress,
    error: lastError || undefined,
    serverRunning: Boolean(server),
    unsupported: process.platform !== "win32" ? true : undefined,
  };
}

export async function aiInstall(): Promise<AiStatus> {
  // Fire-and-forget: the download takes minutes, progress arrives via aiStatus
  // polling. install() itself is idempotent and never throws.
  void install();
  return aiStatus();
}

export async function aiRemove(): Promise<AiStatus> {
  stopServer();
  rmSync(dataDir(), { recursive: true, force: true });
  state = "off";
  lastError = "";
  downloadProgress = undefined;
  return aiStatus();
}

export async function aiStop(): Promise<AiStatus> {
  stopServer();
  if (state === "starting" || state === "ready") state = "ready";
  return aiStatus();
}
