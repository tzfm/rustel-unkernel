// Runs the micro-Linux studio page in silent headless Firefox or Chrome.
//
//     node scripts/test-browser.mjs [--browser firefox|chrome] [--net 1|0]
//
// Audio output is strictly muted (media.volume_scale=0.0 in Firefox,
// --mute-audio in Chrome). The browser runs in its own process group and the
// entire group is terminated before exit.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT, startServer } from "./serve.mjs";

const TIMEOUT_MS = 120_000;
const EXIT_MS = 1500;
const ROOTFS = join(ROOT, "dist/distros/micro-rustel.erofs");
const CHECK_SCRIPT = join(ROOT, "tests/browser-check.mjs");
const INDEX_HTML = join(ROOT, "web/index.html");

const FIREFOX_PREFS = {
  "media.volume_scale": "0.0",
  "media.autoplay.default": 0,
  "browser.shell.checkDefaultBrowser": false,
  "browser.aboutwelcome.enabled": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "startup.homepage_welcome_url": "about:blank",
  "startup.homepage_welcome_url.additional": "",
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.reportingpolicy.firstRun": false,
  "browser.tabs.warnOnClose": false,
  "browser.sessionstore.resume_from_crash": false,
  "app.update.enabled": false,
};

function writeFirefoxProfile(profile) {
  const lines = Object.entries(FIREFOX_PREFS).map(
    ([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`,
  );
  const prefsPath = join(profile, "user.js");
  writeFileSync(prefsPath, `${lines.join("\n")}\n`);
  if (!readFileSync(prefsPath, "utf8").includes('user_pref("media.volume_scale", "0.0");')) {
    throw new Error("Firefox test profile failed to set media.volume_scale to 0.0");
  }
}

function resolveBrowserBin(browser) {
  if (browser === "chrome") {
    if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
    if (process.platform === "darwin") {
      return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    }
    return "google-chrome";
  }
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  if (
    process.platform === "darwin" &&
    existsSync("/Applications/Firefox.app/Contents/MacOS/firefox")
  ) {
    return "/Applications/Firefox.app/Contents/MacOS/firefox";
  }
  return "firefox";
}

async function endGroup(child, pid) {
  const alive = () => child.exitCode === null && child.signalCode === null;
  const signal = (name) => {
    try {
      process.kill(-pid, name);
    } catch {
      // Group already exited.
    }
  };
  signal("SIGTERM");
  if (alive()) {
    await once(child, "exit", { signal: AbortSignal.timeout(EXIT_MS) }).catch(() => undefined);
  }
  if (alive()) {
    signal("SIGKILL");
  }
}

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "firefox" },
    net: { type: "string", default: "1" },
  },
});

const browser = options.browser;
if (browser !== "firefox" && browser !== "chrome") {
  console.error("usage: node scripts/test-browser.mjs [--browser firefox|chrome] [--net 1|0]");
  process.exit(2);
}
const checkNet = options.net !== "0";

if (!existsSync(ROOTFS)) {
  console.error("Missing dist/distros/micro-rustel.erofs. Run: node scripts/build-rootfs.mjs");
  process.exit(1);
}

let resolveResult;
const arrived = new Promise((resolve) => {
  resolveResult = resolve;
});

const checkJs = readFileSync(CHECK_SCRIPT, "utf8");
const patchedHtml = readFileSync(INDEX_HTML, "utf8").replace(
  "</body>",
  '    <script type="module" src="/__browser_check.mjs"></script>\n  </body>',
);

const running = await startServer({
  host: "127.0.0.1",
  port: 0,
  intercept: async (req, res, url, sec) => {
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, { ...sec, "Content-Type": "text/html; charset=utf-8" });
      res.end(patchedHtml);
      return true;
    }
    if (req.method === "GET" && url.pathname === "/__browser_check.mjs") {
      res.writeHead(200, { ...sec, "Content-Type": "text/javascript; charset=utf-8" });
      res.end(checkJs);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/__test_result") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString("utf8");
      res.writeHead(204, sec);
      res.end();
      resolveResult(JSON.parse(body));
      return true;
    }
    return false;
  },
});

const profile = mkdtempSync(join(tmpdir(), `rustel-unkernel-${browser}-`));
let child;
let timer;
let result;

try {
  const url = checkNet ? `${running.origin}/` : `${running.origin}/?net=0`;
  const bin = resolveBrowserBin(browser);
  if (browser === "chrome") {
    const flags = [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
      `--user-data-dir=${profile}`,
      url,
    ];
    child = spawn(bin, flags, { detached: true, stdio: "ignore" });
  } else {
    writeFirefoxProfile(profile);
    child = spawn(bin, ["--no-remote", "--new-instance", "--profile", profile, "--headless", url], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, MOZ_DISABLE_UPDATE_PROCESSING: "1" },
    });
  }

  const failed = new Promise((_, reject) => child.on("error", reject));
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out after ${TIMEOUT_MS / 1000} s`)),
      TIMEOUT_MS,
    );
  });
  result = await Promise.race([arrived, failed, timeout]);
} catch (err) {
  result = { error: err instanceof Error ? err.message : String(err), snapshot: null };
} finally {
  clearTimeout(timer);
  if (child?.pid !== undefined) {
    await endGroup(child, child.pid);
  }
  rmSync(profile, { recursive: true, force: true });
  await running.close();
}

const snap = result.snapshot;
const checks = [
  ["no test error", result.error === null],
  ["cross-origin isolated", snap?.isolated === true],
  ["worker mode active", snap?.worker === true],
  ["VM reached running phase", snap?.phase === "running"],
  ["boot time recorded", typeof snap?.bootMs === "number" && snap.bootMs > 0],
  [
    "rustel studio reached alt-screen",
    typeof snap?.altScreenMs === "number" && snap.altScreenMs > 0,
  ],
  ["zero VM or page errors", Array.isArray(snap?.errors) && snap.errors.length === 0],
  [
    `ALSA sound chunks > 0 (got ${snap?.soundStats?.chunks ?? 0})`,
    (snap?.soundStats?.chunks ?? 0) > 0,
  ],
  [
    "9p dropped sample resolved in rustel query",
    result.dropExitCode === 0 && String(result.dropStdout || "").includes("1 event"),
  ],
  ["full-viewport zero-chrome UI", result.fullViewport === true],
  ...(checkNet
    ? [
        [
          `Wisp HTTPS bank rolandtr909 loaded (${result.wispFetchMs ?? "?"} ms)`,
          result.wispOk === true,
        ],
      ]
    : []),
];

console.log(JSON.stringify(result, null, 2));
let failed = false;
for (const [name, ok] of checks) {
  console.log(`${ok ? "pass" : "FAIL"}  ${browser}: ${name}`);
  if (!ok) failed = true;
}
process.exitCode = failed ? 1 : 0;
