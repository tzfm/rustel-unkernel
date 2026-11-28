// Injected by scripts/test-browser.mjs during automated browser verification.
// Drives the app exclusively through window.__rustelUnkernel.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const result = { ua: navigator.userAgent, error: null };
  try {
    const deadline = performance.now() + 45_000;
    while (!window.__rustelUnkernel && performance.now() < deadline) {
      await sleep(50);
    }
    const app = window.__rustelUnkernel;
    if (!app) throw new Error("window.__rustelUnkernel did not initialize");

    while (app.altScreenMs === null && app.phase !== "error" && performance.now() < deadline) {
      await sleep(100);
    }
    if (app.phase === "error") {
      throw new Error(`VM error: ${app.errors.join("; ")}`);
    }
    if (app.altScreenMs === null) {
      throw new Error("rustel studio did not reach alternate screen before timeout");
    }

    await sleep(600);
    app.audio?.resume();
    app.term?.focus();
    await sleep(150);

    // Send Ctrl+Enter to evaluate and play the starter score.
    const keyTarget = app.termEl.querySelector("textarea, input, [tabindex]") || app.termEl;
    keyTarget.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    // Wait up to 4 seconds for ALSA -> Web Audio chunks to flow.
    const audioWaitEnd = performance.now() + 4000;
    while (performance.now() < audioWaitEnd) {
      if ((app.vm?.stats?.()?.sound?.chunks ?? 0) > 0) break;
      await sleep(100);
    }
    await sleep(600);

    // Simulate dropping a local WAV sample into /samples over 9p and verify rustel reads it.
    const file = new File([app.makeKickWav(240, 60)], "user_drop.wav", { type: "audio/wav" });
    await app.addDroppedFiles([file]);
    const query = await app.vm.exec(
      "/usr/bin/rustel",
      [
        "query",
        "-e",
        'samples("local:"); s("user_drop")',
        "--allow-local-samples",
        "/samples",
        "--no-update-check",
      ],
      { user: "user", timeout: 15_000 },
    );
    result.dropExitCode = query.exitCode;
    result.dropStdout = query.stdout;

    // Verify Linux Shell tab opens and executes a command cleanly.
    await app.openShell();
    const shellWait = performance.now() + 8000;
    while (!app.shellPty && performance.now() < shellWait) {
      await sleep(50);
    }
    if (!app.shellPty) throw new Error("Linux Shell PTY failed to start");
    await sleep(250);
    await app.shellPty.write("echo SHELL_TAB_OK && nproc\r");
    const markerEnd = performance.now() + 8000;
    while (!app.shellOutput.includes("SHELL_TAB_OK") && performance.now() < markerEnd) {
      await sleep(50);
    }
    result.shellOk = app.shellOutput.includes("SHELL_TAB_OK");
    // Switch back to Studio tab.
    app.tabStudioBtn.click();

    // Verify online sample bank fetch over Wisp HTTPS when networking is enabled.
    // Use `rustel render` so we don't contend with the running studio's ALSA hw:0,0 handle.
    if (app.netEnabled) {
      const wispT0 = performance.now();
      await app.vm.exec("sh", ["-c", `printf 's("bd*4").bank("rolandtr909")\\n' > /tmp/tr909.js`]);
      const online = await app.vm.exec(
        "/usr/bin/rustel",
        ["render", "/tmp/tr909.js", "-o", "/tmp/tr909.wav", "--duration", "1", "--no-update-check"],
        {
          user: "user",
          timeout: 45_000,
          env: {
            HOME: "/home/user",
            SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
          },
        },
      );
      // Read the rendered WAV directly and compute its PCM16 peak to verify non-silent audio.
      const wav = await app.vm.exec("cat", ["/tmp/tr909.wav"], {
        encoding: "buffer",
        timeout: 10_000,
      });
      let peak = 0;
      if (wav.exitCode === 0 && wav.stdout.byteLength > 44) {
        const dv = new DataView(
          wav.stdout.buffer,
          wav.stdout.byteOffset + 44,
          wav.stdout.byteLength - 44,
        );
        for (let i = 0; i + 1 < dv.byteLength; i += 2) {
          const v = Math.abs(dv.getInt16(i, true));
          if (v > peak) peak = v;
        }
      }
      result.wispFetchMs = +(performance.now() - wispT0).toFixed(1);
      result.wispExitCode = online.exitCode;
      result.wispWavBytes = wav.stdout.byteLength;
      result.wispPeak = peak;
      result.wispStderr = online.stderr.slice(0, 500);
      const netStats = app.vm?.stats?.()?.net;
      result.wispOk =
        online.exitCode === 0 &&
        result.wispWavBytes > 44 &&
        peak > 100 &&
        (netStats?.tcpOpened ?? 0) > 0 &&
        !online.stderr.includes("sample_failed") &&
        !online.stderr.includes("voice_refused") &&
        !online.stderr.includes("unknown bank");
    } else {
      result.wispOk = true;
    }

    result.snapshot = app.snapshot();
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    result.snapshot = window.__rustelUnkernel?.snapshot?.() ?? null;
  }

  await fetch("/__test_result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(result),
  }).catch(() => {});
}

void run();
