// Injected by scripts/test-browser.mjs during automated browser verification.
// Drives the app exclusively through window.__rustelUnkernel.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const result = { ua: navigator.userAgent, error: null };
  try {
    const deadline = performance.now() + 40_000;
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

    await sleep(800);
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
    await sleep(500);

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

    result.snapshot = app.snapshot();
    result.dropExitCode = query.exitCode;
    result.dropStdout = query.stdout;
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
