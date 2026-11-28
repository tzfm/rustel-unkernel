// Static HTTP server with Range support and COOP/COEP headers for unkernel.
//
//     node scripts/serve.mjs

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(import.meta.dirname, "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".erofs": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const MOUNTS = [
  ["/distros/", join(ROOT, "dist/distros")],
  ["/vendor/unkernel/", join(ROOT, "node_modules/unkernel/dist")],
  ["/vendor/wterm-dom/", join(ROOT, "node_modules/@wterm/dom")],
  ["/vendor/wterm-core/", join(ROOT, "node_modules/@wterm/core")],
];

function safeResolve(baseDir, relPath) {
  if (relPath.includes("\0")) return null;
  const full = resolve(baseDir, relPath);
  const rootPrefix = baseDir.endsWith("/") ? baseDir : `${baseDir}/`;
  if (full !== baseDir && !full.startsWith(rootPrefix)) return null;
  return full;
}

function resolveAsset(pathname) {
  const clean = pathname === "/" ? "/index.html" : pathname;
  for (const [prefix, dir] of MOUNTS) {
    if (clean.startsWith(prefix)) {
      return safeResolve(dir, clean.slice(prefix.length));
    }
  }
  return safeResolve(join(ROOT, "web"), clean.replace(/^\/+/, ""));
}

export function securityHeaders(noCoi) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
  if (!noCoi) {
    headers["Cross-Origin-Opener-Policy"] = "same-origin";
    headers["Cross-Origin-Embedder-Policy"] = "require-corp";
    headers["Cross-Origin-Resource-Policy"] = "same-origin";
  }
  return headers;
}

export async function startServer({ host = "127.0.0.1", port = 8787, intercept } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
      const noCoi = url.searchParams.get("no-coi") === "1";
      const sec = securityHeaders(noCoi);

      if (intercept && (await intercept(req, res, url, sec))) {
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...sec, "Content-Type": "text/plain" });
        res.end("method not allowed");
        return;
      }

      const filePath = resolveAsset(decodeURIComponent(url.pathname));
      if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
        res.writeHead(404, { ...sec, "Content-Type": "text/plain" });
        res.end("not found");
        return;
      }

      const size = statSync(filePath).size;
      const contentType = MIME[extname(filePath)] || "application/octet-stream";
      const range = req.headers.range;

      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!match) {
          res.writeHead(416, { ...sec, "Content-Range": `bytes */${size}` });
          res.end();
          return;
        }
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
          res.writeHead(416, { ...sec, "Content-Range": `bytes */${size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...sec,
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Content-Length": String(end - start + 1),
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }

      res.writeHead(200, {
        ...sec,
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(size),
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(filePath).pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain" });
      }
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, resolveListen);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const origin = `http://${host}:${actualPort}`;
  return {
    server,
    port: actualPort,
    origin,
    close: () =>
      new Promise((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "127.0.0.1";
  const running = await startServer({ host, port });
  console.log(`Serving rustel-unkernel at ${running.origin}/`);
}
