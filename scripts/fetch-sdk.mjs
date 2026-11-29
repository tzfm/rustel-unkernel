// Downloads and SHA-256-verifies the minified DoH-enabled browser SDK and
// pre-split stripped Linux 7.3 Wasm UP & SMP kernels from tzfm/unkernel into
// dist/vendor/unkernel/.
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
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const CACHE_DIR = join(ROOT, ".cache");
const OUT_DIR = join(ROOT, "dist/vendor/unkernel");

const ASSETS = {
  sdk: {
    file: "unkernel-rustel-web-sdk.tar.gz",
    url: "https://github.com/tzfm/unkernel/releases/download/rustel-sdk-v1/unkernel-rustel-web-sdk.tar.gz",
    sha256: "a269181aeb0eb49402895ec903f472fcca75ac889ed48ab39296028fa2710f91",
  },
  kernelSmp: {
    file: "unkernel-rustel-smp.wasm",
    url: "https://github.com/tzfm/unkernel/releases/download/rustel-v1/unkernel-rustel-smp.wasm",
    sha256: "ca79e90d00046fbf990c180b790b93e1f2e08e2c3d2b28ea73bf08e970816197",
  },
  kernelUp: {
    file: "unkernel-rustel-up.wasm",
    url: "https://github.com/tzfm/unkernel/releases/download/rustel-v1/unkernel-rustel-up.wasm",
    sha256: "ef6956f3747f045aba62fd9a660554e08ba11c331cdad2776ba9ff49037c0b2f",
  },
};

const COMBINED_STAMP = Object.values(ASSETS)
  .map((a) => `${a.file}:${a.sha256}`)
  .join("\n");

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function ensureCached({ url, file, sha256 }) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const target = join(CACHE_DIR, file);
  if (existsSync(target)) {
    if (sha256File(target) === sha256) return target;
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
    if (got !== sha256) {
      throw new Error(`SHA-256 mismatch for ${file}: got ${got}, expected ${sha256}`);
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

const stampPath = join(OUT_DIR, ".assets-stamp");
const ready =
  !options.force &&
  existsSync(join(OUT_DIR, "web.mjs")) &&
  existsSync(join(OUT_DIR, "_chunks/core.mjs")) &&
  existsSync(join(OUT_DIR, "unkernel-rustel-smp.wasm")) &&
  existsSync(join(OUT_DIR, "unkernel-rustel-up.wasm")) &&
  existsSync(stampPath) &&
  readFileSync(stampPath, "utf8").trim() === COMBINED_STAMP;

if (ready) {
  console.log("Browser SDK & tiny Rustel kernels ready: dist/vendor/unkernel/");
  process.exit(0);
}

const [sdkArchive, smpWasm, upWasm] = await Promise.all([
  ensureCached(ASSETS.sdk),
  ensureCached(ASSETS.kernelSmp),
  ensureCached(ASSETS.kernelUp),
]);

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });
execFileSync("tar", ["-xzf", sdkArchive, "-C", OUT_DIR], { stdio: "inherit" });
copyFileSync(smpWasm, join(OUT_DIR, "unkernel-rustel-smp.wasm"));
copyFileSync(upWasm, join(OUT_DIR, "unkernel-rustel-up.wasm"));
writeFileSync(stampPath, `${COMBINED_STAMP}\n`);
console.log("Prepared dist/vendor/unkernel/ (SDK + tiny UP & SMP Rustel kernels)");
