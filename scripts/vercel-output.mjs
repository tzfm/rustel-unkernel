// Stages a Vercel Build Output API v3 directory at dist/vercel/.vercel/output
// containing the full-viewport studio UI, vendored browser modules, content-hashed
// the stock unkernel kernel and micro-rustel.erofs, and COOP/COEP headers for SMP.
//
//     node scripts/vercel-output.mjs

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const ROOTFS = join(ROOT, "dist/distros/micro-rustel.erofs");
const VENDOR_UNKERNEL = join(ROOT, "node_modules/unkernel/dist");
const TARGET = join(ROOT, "dist/vercel");
const OUTPUT = join(TARGET, ".vercel/output");
const STATIC = join(OUTPUT, "static");

if (!existsSync(ROOTFS)) {
  console.error("Missing dist/distros/micro-rustel.erofs. Run: node scripts/build-rootfs.mjs");
  process.exit(1);
}
for (const req of ["web.mjs", "_chunks/core.mjs", "unkernel.wasm"]) {
  if (!existsSync(join(VENDOR_UNKERNEL, req))) {
    console.error(`Missing node_modules/unkernel/dist/${req}. Run: npm ci --ignore-scripts`);
    process.exit(1);
  }
}

function shortHash(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex").slice(0, 12);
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

// Content-hashed immutable rootfs image
const rootfsHash = shortHash(ROOTFS);
const rootfsName = `micro-rustel.${rootfsHash}.erofs`;
mkdirSync(join(STATIC, "distros"), { recursive: true });
copyFileSync(ROOTFS, join(STATIC, "distros", rootfsName));

// Content-hashed immutable stock kernel and the browser SDK modules
const kernelSrc = join(VENDOR_UNKERNEL, "unkernel.wasm");
const kernelName = `unkernel.${shortHash(kernelSrc)}.wasm`;
// node.mjs and cli-imports.mjs serve the Node entry only.
copyFiltered(
  join(VENDOR_UNKERNEL, "_chunks"),
  join(STATIC, "vendor/unkernel/_chunks"),
  (name) => name.endsWith(".mjs") && name !== "node.mjs" && name !== "cli-imports.mjs",
);
copyFileSync(kernelSrc, join(STATIC, "vendor/unkernel", kernelName));
copyFileSync(join(VENDOR_UNKERNEL, "web.mjs"), join(STATIC, "vendor/unkernel/web.mjs"));

// Rewrite staged app.mjs to point at the content-hashed immutable kernel & rootfs URLs.
const stagedAppPath = join(STATIC, "app.mjs");
const stagedApp = readFileSync(stagedAppPath, "utf8")
  .replaceAll("/vendor/unkernel/unkernel.wasm", `/vendor/unkernel/${kernelName}`)
  .replaceAll("/distros/micro-rustel.erofs", `/distros/${rootfsName}`);
writeFileSync(stagedAppPath, stagedApp);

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
      src: "^/(distros|vendor/unkernel)/.*\\.[0-9a-f]{12}\\.(wasm|erofs)$",
      headers: {
        "Cache-Control": "public, max-age=31536000, immutable",
      },
      continue: true,
    },
    {
      handle: "filesystem",
    },
  ],
};

writeFileSync(join(OUTPUT, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
console.log(`Staged dist/vercel/.vercel/output (${kernelName}, ${rootfsName})`);
