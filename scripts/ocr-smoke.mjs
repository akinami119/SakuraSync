/**
 * Browser smoke test for the real OCR pipeline. It runs recognizeScreenshots
 * in a real Chromium (Edge or Chrome) against fixtures/remanga-grid-*.img and
 * asserts the structural guarantees: every card produces exactly one entry,
 * no duplicates, no metadata leakage, two-line titles keep both lines, and
 * the engine emits no internal error messages.
 *
 * The reference titles below exist ONLY to report fuzzy mismatches for manual
 * review; the OCR code never sees them and they are never used to accept or
 * substitute results.
 *
 * Run: npm run test:ocr
 * Browser override: set OCR_BROWSER_PATH to a Chromium/Edge/Chrome binary.
 */
import esbuild from "esbuild";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const REFERENCE = {
  "remanga-grid-1.png": [
    "Я похитил младшую дочь клана Тан", "Возвращение бессмертного...", "Пастух-архимаг",
    "Король демонов, побеждённый...", "Гений ненавидит переработки", "Случайная любовь",
    "100 проклятий особняка Иллестон", "Бог Меча из разрушенного мира", "100-летний лучший шеф-повар",
    "Сильнейшая секта на все века", "Класс перевоспитания", "Ваше величество, о каком разводе ре...",
    "Путь удивительного небожителя", "Знаток ядов из Сычуаньского кла...", "Сок джунглей",
    "Несокрушимый божественный...", "Предел моей одержимости", "Ржавчина", "Непоколебимая воля",
    "Гениальный внук короля...", "Регрессировавший младший сын...",
  ],
  "remanga-grid-2.jpg": [
    "Однажды, Внезапно, в Сеуле", "Слёзы на увядшем цветке", "Кайдзю №. 8",
    "Руководство по выживанию в...", "Гений магической академии", "Выживание в Апокалипсисе",
    "Реинкарнация архимага из...", "Смертельно больная злодейка...", "Исцеляющий кемпинг в других...",
    "Гениальный тренер боевых искусств", "Восставший", "Бродяга", "Реинкарнатор",
    "Гений музыкального мира", "Сестра, в этой жизни королевой...", "Убийство Игрока",
    "Зов кровавой мести", "Регрессия с властью короля", "Монолог фармацевта",
    "Наращивание мышц в Чосоне", "Перерождение в принца вражеско...",
  ],
};

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".png": "image/png",
  ".jpg": "image/jpeg", ".wasm": "application/wasm", ".traineddata": "application/octet-stream",
};

function findBrowser() {
  if (process.env.OCR_BROWSER_PATH) return process.env.OCR_BROWSER_PATH;
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("No Chromium browser found. Set OCR_BROWSER_PATH to Edge/Chrome/Chromium.");
    process.exit(1);
  }

  const bundleDir = path.join(__dirname, ".ocr-smoke");
  fs.rmSync(bundleDir, { recursive: true, force: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(appDir, "src/core/ocr-image.ts")],
    bundle: true,
    format: "esm",
    alias: { "@contracts": path.join(appDir, "contracts") },
    outfile: path.join(bundleDir, "ocr.bundle.js"),
    logLevel: "silent",
  });

  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    let file;
    if (url === "/" || url === "/index.html") file = path.join(__dirname, "ocr-smoke.html");
    else if (url.startsWith("/ocr-smoke/")) file = path.join(bundleDir, url.slice(11));
    else if (url.startsWith("/fixtures/")) file = path.join(appDir, "fixtures", url.slice(10));
    else if (url.startsWith("/tesseract/")) file = path.join(appDir, "public", "tesseract", url.slice(11));
    else file = path.join(__dirname, url);
    fs.readFile(file, (err, data) => {
      if (err) { res.statusCode = 404; res.end("not found"); return; }
      res.setHeader("content-type", MIME[path.extname(file)] || "application/octet-stream");
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const failures = [];
  try {
    const page = await browser.newPage();
    const consoleMessages = [];
    page.on("console", (msg) => consoleMessages.push({ type: msg.type(), text: msg.text() }));
    page.on("pageerror", (err) => consoleMessages.push({ type: "pageerror", text: String(err) }));
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "networkidle0" });
    await page.waitForFunction("window.ocrReady === true");

    const fixtures = Object.keys(REFERENCE).map((name) => `/fixtures/${name}`);
    const docs = await page.evaluate(async (fx) => window.runOcr(fx), fixtures);

    const engineErrors = consoleMessages.filter((m) =>
      m.type === "error" && /Image too small|Line cannot be recognized|tesseract/i.test(m.text));
    if (engineErrors.length) failures.push(`Tesseract engine errors: ${engineErrors.map((m) => m.text).join(" | ")}`);
    const pageErrors = consoleMessages.filter((m) => m.type === "pageerror");
    if (pageErrors.length) failures.push(`Page errors: ${pageErrors.map((m) => m.text).join(" | ")}`);

    const allTitles = [];
    for (const doc of docs) {
      const reference = REFERENCE[doc.name];
      console.log(`\n=== ${doc.name}: ${doc.entries.length} entries (expected ${reference.length}) ===`);
      doc.entries.forEach((title, index) => console.log(`${String(index + 1).padStart(2)}. ${title}`));
      if (doc.entries.length !== reference.length) {
        failures.push(`${doc.name}: expected ${reference.length} entries, got ${doc.entries.length}`);
      }
      for (const title of doc.entries) {
        allTitles.push(title);
        if (!title || title.length < 3 || !/[\p{L}]{2}/u.test(title)) failures.push(`${doc.name}: suspicious entry "${title}"`);
        if (/^(манга|манхва|маньхуа)\b|\b(19|20)\d{2}\b/i.test(title)) failures.push(`${doc.name}: metadata leaked into "${title}"`);
        if (title.startsWith("Ман") || title.startsWith("Мань") || title.startsWith("Маня")) failures.push(`${doc.name}: probable metadata prefix in "${title}"`);
      }
      const unique = new Set(doc.entries.map((title) => title.toLowerCase()));
      if (unique.size !== doc.entries.length) failures.push(`${doc.name}: duplicate entries inside one screenshot`);
      const normalize = (value) => value.toLowerCase().replace(/ё/g, "е");
      const exact = doc.entries.filter((title) => reference.some((want) => want === title)).length;
      const fuzzy = doc.entries.filter((title) => reference.some((want) => normalize(want) === normalize(title))).length;
      const misses = doc.entries.filter((title) => !reference.some((want) => normalize(want) === normalize(title)));
      console.log(`exact matches: ${exact}/${reference.length}, with ё/e normalization: ${fuzzy}/${reference.length}`);
      if (misses.length) console.log(`manual review candidates: ${misses.join(" | ")}`);
    }
    if (new Set(allTitles.map((title) => title.toLowerCase())).size !== allTitles.length) {
      failures.push("duplicate entries across screenshots");
    }
    // Two-line titles that previously lost their second line.
    if (!docs[0].entries.some((title) => title.startsWith("Возвращение "))) {
      failures.push("two-line title regression: 'Возвращение бессмертного...' lost its second line");
    }
  } finally {
    await browser.close();
    server.close();
  }

  if (failures.length) {
    console.error("\nOCR smoke FAILED:");
    for (const failure of failures) console.error(` - ${failure}`);
    process.exit(1);
  }
  console.log("\nOCR smoke passed: 42 entries, no duplicates, no metadata leakage, clean engine console.");
}

main().catch((err) => { console.error(err); process.exit(1); });
