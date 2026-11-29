// Verifies a running rustel-unkernel URL (local or https://vm.rustel.cc/) in
// silent headless Chrome over DevTools Protocol, optionally capturing a PNG
// screenshot once rustel studio reaches the alternate screen.
//
//     node scripts/verify-live.mjs --url https://vm.rustel.cc/ [--screenshot out.png]

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const EXIT_MS = 1500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (process.platform === "darwin") {
    return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  }
  return "google-chrome";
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
  if (alive()) signal("SIGKILL");
}

async function waitForDevToolsPort(profileDir, timeoutMs = 15_000) {
  const portFile = join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(portFile)) {
      const lines = readFileSync(portFile, "utf8").trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (port > 0) return port;
    }
    await sleep(50);
  }
  throw new Error("Chrome DevToolsActivePort did not appear");
}

function createCdp(wsUrl) {
  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];
  const networkTransfers = [];
  const ws = new WebSocket(wsUrl);
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (e) => reject(new Error(e.message || "CDP WebSocket error")));
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(
        msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          "exception",
      );
    } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
      consoleErrors.push(msg.params.entry.text);
    } else if (msg.method === "Network.responseReceived") {
      const { requestId, response } = msg.params;
      networkTransfers.push({
        requestId,
        url: response.url,
        status: response.status,
        encoding:
          response.headers?.["content-encoding"] || response.headers?.["Content-Encoding"] || "",
        encodedBytes: 0,
      });
    } else if (msg.method === "Network.loadingFinished") {
      const item = networkTransfers.find((x) => x.requestId === msg.params.requestId);
      if (item) item.encodedBytes = msg.params.encodedDataLength || 0;
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    ready,
    send,
    close: () => ws.close(),
    consoleErrors,
    pageErrors,
    networkTransfers,
  };
}

const { values: options } = parseArgs({
  allowNegative: true,
  options: {
    url: { type: "string", default: "https://vm.rustel.cc/" },
    screenshot: { type: "string" },
    wisp: { type: "boolean", default: true },
  },
});

const profile = mkdtempSync(join(tmpdir(), "rustel-unkernel-live-"));
let child;
let cdp;

try {
  const flags = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--window-size=1440,900",
    "--remote-debugging-port=0",
    ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
    `--user-data-dir=${profile}`,
    "about:blank",
  ];
  child = spawn(resolveChrome(), flags, { detached: true, stdio: "ignore" });
  const port = await waitForDevToolsPort(profile);
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error("No Chrome page target found");
  }

  cdp = createCdp(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Network.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await cdp.send("Page.navigate", { url: options.url });

  const evalJson = async (expression) => {
    const res = await cdp.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };

  // Wait up to 60s for rustel studio to boot to alt-screen.
  const deadline = Date.now() + 60_000;
  let snap = null;
  while (Date.now() < deadline) {
    snap = await evalJson("window.__rustelUnkernel?.snapshot?.() ?? null");
    if (snap?.phase === "error") {
      throw new Error(`Boot error: ${(snap.errors || []).join("; ")}`);
    }
    if (typeof snap?.altScreenMs === "number" && snap.altScreenMs > 0) {
      break;
    }
    await sleep(150);
  }
  if (!snap?.altScreenMs) {
    throw new Error(`Timed out waiting for rustel studio alt-screen: ${JSON.stringify(snap)}`);
  }

  // Give studio a brief moment to finish initial frame render, then send a trusted click + Ctrl+Enter.
  await sleep(500);
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 400,
    y: 400,
    button: "left",
    clickCount: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 400,
    y: 400,
    button: "left",
    clickCount: 1,
  });
  await sleep(150);
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    modifiers: 2, // Ctrl
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    modifiers: 2,
  });

  // Wait for ALSA -> AudioWorklet playback chunks to flow.
  const audioDeadline = Date.now() + 6000;
  while (Date.now() < audioDeadline) {
    const s = await evalJson("window.__rustelUnkernel?.snapshot?.()");
    if ((s?.soundStats?.chunks ?? 0) > 10 && s?.audioState === "running") break;
    await sleep(150);
  }
  await sleep(500);

  if (options.screenshot) {
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(options.screenshot, Buffer.from(shot.data, "base64"));
  }

  // Test Linux Shell tab & Wisp HTTPS rolandtr909 inside the live booted VM.
  const extra = await evalJson(`(async () => {
    const app = window.__rustelUnkernel;
    const out = {};
    await app.openShell();
    const t0 = performance.now();
    while (!app.shellPty && performance.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 50));
    if (app.shellPty) {
      await new Promise((r) => setTimeout(r, 200));
      await app.shellPty.write("echo LIVE_SHELL_OK && uname -r\\r");
      const t1 = performance.now();
      while (!app.shellOutput.includes("LIVE_SHELL_OK") && performance.now() - t1 < 8000) {
        await new Promise((r) => setTimeout(r, 50));
      }
      out.shellOk = app.shellOutput.includes("LIVE_SHELL_OK");
    } else {
      out.shellOk = false;
    }
    app.tabStudioBtn.click();

    if (${options.wisp ? "true" : "false"} && app.netEnabled) {
      const wt0 = performance.now();
      await app.vm.exec("sh", ["-c", 'printf \\'s("bd*4").bank("rolandtr909")\\\\n\\' > /tmp/tr909.js']);
      const r = await app.vm.exec(
        "/usr/bin/rustel",
        ["render", "/tmp/tr909.js", "-o", "/tmp/tr909.wav", "--duration", "1", "--no-update-check"],
        { user: "user", timeout: 45000, env: { HOME: "/home/user", SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt" } },
      );
      const wav = await app.vm.exec("cat", ["/tmp/tr909.wav"], { encoding: "buffer", timeout: 10000 });
      let peak = 0;
      if (wav.exitCode === 0 && wav.stdout.byteLength > 44) {
        const dv = new DataView(wav.stdout.buffer, wav.stdout.byteOffset + 44, wav.stdout.byteLength - 44);
        for (let i = 0; i + 1 < dv.byteLength; i += 2) {
          const v = Math.abs(dv.getInt16(i, true));
          if (v > peak) peak = v;
        }
      }
      out.wispFetchMs = +(performance.now() - wt0).toFixed(1);
      out.wispExitCode = r.exitCode;
      out.wispPeak = peak;
      out.wispStderr = r.stderr.slice(0, 300);
      out.wispOk = r.exitCode === 0 && peak > 100 && !r.stderr.includes("sample_failed") && !r.stderr.includes("voice_refused");
    } else {
      out.wispOk = true;
    }
    out.snapshot = app.snapshot();
    return out;
  })()`);

  const finalSnap = extra.snapshot;
  const totalWireBytes = cdp.networkTransfers
    .filter((t) => t.url.startsWith(new URL(options.url).origin))
    .reduce((sum, t) => sum + (t.encodedBytes || 0), 0);

  const report = {
    url: options.url,
    totalWireBytes,
    totalWireMiB: +(totalWireBytes / 1048576).toFixed(2),
    transfers: cdp.networkTransfers
      .filter((t) => t.url.startsWith(new URL(options.url).origin) && t.encodedBytes > 10000)
      .map((t) => ({
        path: new URL(t.url).pathname,
        status: t.status,
        encoding: t.encoding,
        encodedBytes: t.encodedBytes,
      })),
    consoleErrors: cdp.consoleErrors,
    pageErrors: cdp.pageErrors,
    failedRequests: cdp.networkTransfers
      .filter((t) => t.status >= 400)
      .map((t) => ({ url: t.url, status: t.status })),
    ...extra,
  };

  console.log(JSON.stringify(report, null, 2));

  const checks = [
    ["cross-origin isolated", finalSnap?.isolated === true],
    ["worker mode active", finalSnap?.worker === true],
    [
      "VM running with >=2 CPUs",
      finalSnap?.phase === "running" && (finalSnap?.actualCpus ?? 0) >= 2,
    ],
    [
      "rustel studio reached alt-screen",
      typeof finalSnap?.altScreenMs === "number" && finalSnap.altScreenMs > 0,
    ],
    [
      "AudioWorklet running",
      finalSnap?.audioState === "running" && finalSnap?.audioStats?.mode === "worklet",
    ],
    [
      `ALSA PCM chunks > 0 (got ${finalSnap?.soundStats?.chunks ?? 0})`,
      (finalSnap?.soundStats?.chunks ?? 0) > 0,
    ],
    ["Linux Shell tab responds cleanly", extra.shellOk === true],
    [
      `Wisp HTTPS rolandtr909 OK (${extra.wispFetchMs ?? "?"} ms, peak ${extra.wispPeak ?? 0})`,
      extra.wispOk === true,
    ],
    [
      "zero VM/page/console errors",
      (finalSnap?.errors?.length ?? 0) === 0 &&
        cdp.pageErrors.length === 0 &&
        cdp.consoleErrors.length === 0,
    ],
  ];

  let failed = false;
  for (const [name, ok] of checks) {
    console.log(`${ok ? "pass" : "FAIL"}  live: ${name}`);
    if (!ok) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
} finally {
  cdp?.close();
  if (child?.pid !== undefined) {
    await endGroup(child, child.pid);
  }
  rmSync(profile, { recursive: true, force: true });
}
