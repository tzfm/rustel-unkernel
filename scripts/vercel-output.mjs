// Stages a Vercel Build Output API v3 directory at dist/vercel/.vercel/output
// containing the web UI, vendored browser modules, micro-rustel.erofs, and
// COOP/COEP headers required for SMP SharedArrayBuffer support.
//
//     node scripts/vercel-output.mjs

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const ROOTFS = join(ROOT, "dist/distros/micro-rustel.erofs");
const TARGET = join(ROOT, "dist/vercel");
const OUTPUT = join(TARGET, ".vercel/output");
const STATIC = join(OUTPUT, "static");

if (!existsSync(ROOTFS)) {
  console.error("Missing dist/distros/micro-rustel.erofs. Run: node scripts/build-rootfs.mjs");
  process.exit(1);
}

function copyFiltered(srcDir, dstDir, filter) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dst = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyFiltered(src, dst, filter);
    } else if (filter(entry.name)) {
      copyFileSync(src, dst);
    }
  }
}

rmSync(TARGET, { recursive: true, force: true });
mkdirSync(STATIC, { recursive: true });

// Web frontend
copyFiltered(join(ROOT, "web"), STATIC, () => true);

// Rootfs image
mkdirSync(join(STATIC, "distros"), { recursive: true });
copyFileSync(ROOTFS, join(STATIC, "distros/micro-rustel.erofs"));

// Minimal unkernel browser runtime (minified DoH-enabled SDK from tzfm/unkernel)
const VENDOR_UNKERNEL = join(ROOT, "dist/vendor/unkernel");
if (!existsSync(join(VENDOR_UNKERNEL, "web.mjs"))) {
  console.error("Missing dist/vendor/unkernel/web.mjs. Run: node scripts/fetch-sdk.mjs");
  process.exit(1);
}
mkdirSync(join(STATIC, "vendor/unkernel/_chunks"), { recursive: true });
copyFileSync(join(VENDOR_UNKERNEL, "unkernel.wasm"), join(STATIC, "vendor/unkernel/unkernel.wasm"));
copyFileSync(join(VENDOR_UNKERNEL, "web.mjs"), join(STATIC, "vendor/unkernel/web.mjs"));
copyFileSync(
  join(VENDOR_UNKERNEL, "_chunks/core.mjs"),
  join(STATIC, "vendor/unkernel/_chunks/core.mjs"),
);

// @wterm/dom + @wterm/core runtime assets
copyFiltered(
  join(ROOT, "node_modules/@wterm/dom/dist"),
  join(STATIC, "vendor/wterm-dom/dist"),
  (name) => name.endsWith(".js"),
);
mkdirSync(join(STATIC, "vendor/wterm-dom/src"), { recursive: true });
copyFileSync(
  join(ROOT, "node_modules/@wterm/dom/src/terminal.css"),
  join(STATIC, "vendor/wterm-dom/src/terminal.css"),
);
copyFiltered(
  join(ROOT, "node_modules/@wterm/core/dist"),
  join(STATIC, "vendor/wterm-core/dist"),
  (name) => name.endsWith(".js"),
);

const config = {
  version: 3,
  routes: [
    {
      src: "^/(.*)$",
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
      continue: true,
    },
    {
      src: "^/(distros|vendor)/.*$",
      headers: {
        "Cache-Control": "public, max-age=3600",
      },
      continue: true,
    },
    {
      handle: "filesystem",
    },
  ],
};

writeFileSync(join(OUTPUT, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
console.log("Staged dist/vercel/.vercel/output");
