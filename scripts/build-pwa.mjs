import { readFile, writeFile, access, mkdir, readdir } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "dist", "public");

async function copyPublic(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const item of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, item.name);
    const to = path.join(destination, item.name);
    if (item.isDirectory()) await copyPublic(from, to);
    else if (item.isFile()) await writeFile(to, await readFile(from));
  }
}

// Vite's public copy is disabled because multi-file shell copies proved
// unreliable on the project mount. Copy every local engine explicitly and
// fail the build if anything is absent.
await copyPublic(path.join(root, "public"), output);
const html = await readFile(path.join(output, "index.html"), "utf8");
const bundled = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
await Promise.all(bundled.map(async (asset) => {
  await access(path.join(output, asset.slice(1)));
}));
console.log(`SakuraSync: ${bundled.length + 1} verified local resources`);
