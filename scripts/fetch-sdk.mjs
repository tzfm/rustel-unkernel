// Downloads and SHA-256-verifies the minified, DoH-enabled browser SDK from
// tzfm/unkernel into dist/vendor/unkernel/.
//
//     node scripts/fetch-sdk.mjs [--force]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const CACHE_DIR = join(ROOT, ".cache");
const OUT_DIR = join(ROOT, "dist/vendor/unkernel");

const SDK_TAG = "rustel-sdk-v1";
const SDK_ARCHIVE = "unkernel-rustel-web-sdk.tar.gz";
const SDK_URL = `https://github.com/tzfm/unkernel/releases/download/${SDK_TAG}/${SDK_ARCHIVE}`;
const SDK_SHA256 = "a269181aeb0eb49402895ec903f472fcca75ac889ed48ab39296028fa2710f91";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function ensureCached(url, filename, expectedSha) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const target = join(CACHE_DIR, filename);
  if (existsSync(target)) {
    if (sha256File(target) === expectedSha) return target;
    rmSync(target, { force: true });
  }
  console.log(`Downloading ${url}...`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`failed to download ${url}: HTTP ${response.status}`);
  }
  const tmp = `${target}.tmp`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp));
    const got = sha256File(tmp);
    if (got !== expectedSha) {
      throw new Error(`SHA-256 mismatch for ${filename}: got ${got}, expected ${expectedSha}`);
    }
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return target;
}

const { values: options } = parseArgs({
  options: {
    force: { type: "boolean", default: false },
  },
});

const stampPath = join(OUT_DIR, ".sdk-sha256");
const ready =
  !options.force &&
  existsSync(join(OUT_DIR, "web.mjs")) &&
  existsSync(join(OUT_DIR, "_chunks/core.mjs")) &&
  existsSync(join(OUT_DIR, "unkernel.wasm")) &&
  existsSync(stampPath) &&
  readFileSync(stampPath, "utf8").trim() === SDK_SHA256;

if (ready) {
  console.log("Browser SDK ready: dist/vendor/unkernel/");
  process.exit(0);
}

const archive = await ensureCached(SDK_URL, SDK_ARCHIVE, SDK_SHA256);
rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });
execFileSync("tar", ["-xzf", archive, "-C", OUT_DIR], { stdio: "inherit" });
copyFileSync(
  join(ROOT, "node_modules/unkernel/dist/unkernel.wasm"),
  join(OUT_DIR, "unkernel.wasm"),
);
const stamp = createWriteStream(stampPath);
stamp.end(`${SDK_SHA256}\n`);
console.log("Prepared dist/vendor/unkernel/");
