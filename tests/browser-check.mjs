// Loaded by scripts/test-browser.mjs. Drives the app through window.__rustelUnkernel.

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

    const rect = app.termEl.getBoundingClientRect();
    const splash = document.getElementById("splash");
    result.fullViewport =
      document.querySelector("header") === null &&
      Math.round(rect.left) === 0 &&
      Math.round(rect.top) === 0 &&
      Math.abs(rect.width - window.innerWidth) <= 1 &&
      Math.abs(rect.height - window.innerHeight) <= 1 &&
      (splash === null || splash.classList.contains("done"));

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

    const audioWaitEnd = performance.now() + 4000;
    while (performance.now() < audioWaitEnd) {
      if ((app.vm?.stats?.()?.sound?.chunks ?? 0) > 0) break;
      await sleep(100);
    }
    await sleep(600);

    // Open the Reference column (Ctrl+F) and step onto Examples and Generator.
    await app.pty.write("\x06");
    const refOpenEnd = performance.now() + 5000;
    while (performance.now() < refOpenEnd && !app.termEl.innerText.includes("search:")) {
      await sleep(100);
    }
    await app.pty.write("\x1b[Z");
    const exEnd = performance.now() + 5000;
    let hasExamples = false;
    while (performance.now() < exEnd) {
      if (app.termEl.innerText.includes("PARTS")) {
        hasExamples = true;
        break;
      }
      await sleep(100);
    }
    await app.pty.write("\x1b[Z");
    const genEnd = performance.now() + 5000;
    let hasGen = false;
    while (performance.now() < genEnd) {
      const screen = app.termEl.innerText;
      if (screen.includes("Glassy pulse") && screen.includes("Generate")) {
        hasGen = true;
        break;
      }
      await sleep(100);
    }
    result.hasGeneratorTab = hasGen;
    result.hasExamplesTab = hasExamples;
    await app.pty.write("\x1b");
    await sleep(300);

    // 0.1 s of a 220 Hz sine as a mono 16-bit WAV.
    const frames = 4800;
    const wav = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (at, word) => {
      for (let i = 0; i < word.length; i += 1) wav.setUint8(at + i, word.charCodeAt(i));
    };
    text(0, "RIFF");
    wav.setUint32(4, 36 + frames * 2, true);
    text(8, "WAVEfmt ");
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, 48000, true);
    wav.setUint32(28, 96000, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    text(36, "data");
    wav.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i += 1) {
      wav.setInt16(44 + i * 2, Math.sin((i * 2 * Math.PI * 220) / 48000) * 20000, true);
    }
    const file = new File([wav.buffer], "user_drop.wav", { type: "audio/wav" });
    await app.addDroppedFiles([file]);
    const importEnd = performance.now() + 8000;
    while (performance.now() < importEnd && !app.termEl.innerText.includes("imported")) {
      await sleep(100);
    }
    result.dropImported = app.termEl.innerText.includes("imported");

    // rustel render leaves hw:0,0 to the running studio.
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
