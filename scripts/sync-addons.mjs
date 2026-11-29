// Brings the copy of sigNIMA-addon's protocols that the installer holds up to
// date: `npm run addons`. It copies them from ../sigNIMA-addon when that is
// beside this repository, or else fetches them from its main branch on GitHub,
// each checked against its SHA-256 in index.json. sigNIMA installs this copy
// on its first start, and updates from GitHub after that.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "addons");
const BESIDE = join(ROOT, "..", "sigNIMA-addon");
const RAW = "https://raw.githubusercontent.com/nimaltd/sigNIMA-addon/main/";

const local = existsSync(join(BESIDE, "index.json"));
const read = async (path) => {
  if (local) return readFileSync(join(BESIDE, path));
  const response = await fetch(RAW + path);
  if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
};

const indexBytes = await read("index.json");
const index = JSON.parse(indexBytes.toString("utf8"));
if (index.format !== "sigNIMA addons" || !Array.isArray(index.protocols)) throw new Error("index.json is not sigNIMA-addon's");
rmSync(OUT, { recursive: true, force: true });
for (const protocol of index.protocols) {
  const bytes = await read(protocol.file);
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== protocol.sha256) throw new Error(`${protocol.file}: its SHA-256 is not index.json's`);
  const path = join(OUT, protocol.file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}
writeFileSync(join(OUT, "index.json"), indexBytes);
console.log(`${index.protocols.length} protocols from ${local ? BESIDE : RAW}`);
