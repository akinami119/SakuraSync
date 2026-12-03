import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js");
const JSZip = require("jszip");

const sha1 = async (bytes) => {
  const { webcrypto } = await import("node:crypto");
  const digest = await webcrypto.subtle.digest("SHA-1", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const SQL = await initSqlJs({ locateFile: () => "public/sql-wasm.wasm" });
const outer = await JSZip.loadAsync(await readFile("../user-template.tmb"));
const meta = JSON.parse(await outer.file("meta.json").async("string"));
const inner = await JSZip.loadAsync(await outer.file("contents.zip").async("uint8array"));
const db = new SQL.Database(await inner.file("tachimanga.db").async("uint8array"));

// Strip every library trace, keep schema + Source + Extension tables intact.
db.run("BEGIN IMMEDIATE");
try {
  db.run("DELETE FROM Page");
  db.run("DELETE FROM Chapter");
  db.run("DELETE FROM ChapterMeta");
  db.run("DELETE FROM ChapterSync");
  db.run("DELETE FROM History");
  db.run("DELETE FROM Stats");
  db.run("DELETE FROM CategoryManga");
  db.run("DELETE FROM MangaMeta");
  db.run("DELETE FROM TrackRecord");
  db.run("DELETE FROM UpdateRecord");
  db.run("DELETE FROM Manga");
  db.run("DELETE FROM Category");
  db.run("DELETE FROM sqlite_sequence");
  db.run("COMMIT");
} catch (e) { db.run("ROLLBACK"); throw e; }

const manga = db.exec("SELECT COUNT(*) FROM Manga")[0].values[0][0];
const sources = db.exec("SELECT name FROM Source ORDER BY name")[0].values.map((r) => r[0]);
if (Number(manga) !== 0) throw new Error("library not empty");
console.log("sources kept:", sources.join(", "));

db.exec("VACUUM");
const outputDb = db.export();
db.close();
inner.file("tachimanga.db", outputDb);
const contents = await inner.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
const checksum = await sha1(contents);
const nowSeconds = Math.floor(Date.now() / 1000);
const out = new JSZip();
out.file("contents.zip", contents);
out.file("meta.json", JSON.stringify({ ...meta, size: contents.length, checksum, createAt: nowSeconds, updateAt: nowSeconds, name: "factory-template.tmb" }, null, 2));
const buffer = await out.generateAsync({ type: "uint8array", compression: "DEFLATE" });
await writeFile("public/factory-template.tmb", buffer);
console.log("factory-template.tmb:", buffer.length, "bytes, checksum:", checksum.slice(0, 12));
