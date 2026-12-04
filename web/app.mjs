import { WTerm } from "@wterm/dom";
import { checkSupport, createAudioOut, createKernel, MemoryFs } from "unkernel/web";
import { createBootScreen } from "./boot-screen.mjs";
import { scoreFromHash, scoreName } from "./share-link.mjs";

const PUBLIC_WISP_RELAYS = ["wss://wisp.mercurywork.shop/", "wss://anura.pro/"];

const params = new URLSearchParams(location.search);
const defaultCpus = crossOriginIsolated
  ? Math.min(3, Math.max(2, (navigator.hardwareConcurrency || 4) - 1))
  : 1;
const requestedCpus = Number(params.get("cpus") || defaultCpus);
const requestedWorker = params.has("worker") ? params.get("worker") !== "0" : crossOriginIsolated;
const memMiB = Number(params.get("mem") || 192);
const bufferFrames = params.get("buf") || "2048";
const mode = params.get("mode") || "studio";
const enableNet = params.get("net") !== "0";
const customWisp = params.get("wisp");

const termEl = document.getElementById("term");
const boot = createBootScreen(document.getElementById("splash"));
const audioToastEl = document.getElementById("audio-toast");
const sampleToastEl = document.getElementById("sample-toast");
const dropOverlay = document.getElementById("drop-overlay");

export function makeKickWav(freqStart = 180, freqEnd = 48) {
  const rate = 48000;
  const frames = Math.floor(rate * 0.22);
  const dataBytes = frames * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i += 1) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, dataBytes, true);
  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    const t = i / rate;
    const freq = freqEnd + (freqStart - freqEnd) * Math.exp(-t * 28);
    phase += (2 * Math.PI * freq) / rate;
    const env = Math.exp(-t * 16);
    dv.setInt16(44 + i * 2, Math.round(Math.sin(phase) * env * 28000), true);
  }
  return new Uint8Array(buf);
}

const sampleFs = new MemoryFs({
  pockick: { "kick0.wav": makeKickWav() },
});

let sampleToastTimer = null;
function flashToast(message) {
  sampleToastEl.textContent = message;
  sampleToastEl.hidden = false;
  if (sampleToastTimer !== null) clearTimeout(sampleToastTimer);
  sampleToastTimer = setTimeout(() => {
    sampleToastEl.hidden = true;
    sampleToastTimer = null;
  }, 2600);
}

async function addDroppedFiles(files) {
  const added = [];
  for (const file of files) {
    const clean = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const stem =
      clean
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, "") || "dropped";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const guestPath = `/${stem}/${clean}`;
    sampleFs.writeFile(guestPath, bytes);
    added.push({ bank: stem, guestPath: `/samples${guestPath}`, bytes: bytes.length });
  }
  return added;
}

let dragDepth = 0;
addEventListener("dragenter", (event) => {
  if (event.dataTransfer?.types?.includes("Files")) {
    event.preventDefault();
    dragDepth += 1;
    dropOverlay.classList.add("show");
  }
});
addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types?.includes("Files")) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
});
addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.remove("show");
});
addEventListener("drop", async (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.remove("show");
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length > 0) {
    const added = await addDroppedFiles(files);
    flashToast(`Added ${added.map((a) => a.guestPath).join(", ")}`);
  }
});

// Read by the browser tests.
const state = {
  phase: "checking",
  t0: performance.now(),
  bootMs: null,
  altScreenMs: null,
  audioState: "idle",
  netEnabled: enableNet,
  errors: [],
  vm: null,
  pty: null,
  term: null,
  audio: null,
  termEl,
  sampleFs,
  makeKickWav,
  addDroppedFiles,
  snapshot() {
    const st = state.vm?.stats?.() || null;
    const ast = state.audio?.stats?.() || null;
    return {
      phase: state.phase,
      isolated: crossOriginIsolated,
      worker: requestedWorker,
      netEnabled: state.netEnabled,
      requestedCpus,
      actualCpus: st?.cpus ?? null,
      memMiB,
      bootMs: state.bootMs,
      altScreenMs: state.altScreenMs,
      audioState: state.audioState,
      audioStats: ast,
      soundStats: st?.sound ?? null,
      netStats: st?.net ?? null,
      errors: state.errors,
    };
  },
};
window.__rustelUnkernel = state;

addEventListener("error", (event) => {
  if (event.filename && !event.filename.startsWith(location.origin)) return;
  state.errors.push(event.message || String(event.error || "window error"));
});
addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  state.errors.push(reason instanceof Error ? reason.message : String(reason));
});

const term = new WTerm(termEl, {
  scrollbackLines: 0,
  cursorBlink: true,
  onData: (data) => {
    state.pty?.write(data).catch(() => {});
  },
  onBinary: (data) => {
    state.pty?.write(data).catch(() => {});
  },
  onResize: (cols, rows) => {
    const cell = Number.parseFloat(termEl.style.getPropertyValue("--term-cell-width")) || 8;
    const row = Number.parseFloat(termEl.style.getPropertyValue("--term-row-height")) || 17;
    state.pty?.resize(cols, rows, Math.round(cols * cell), Math.round(rows * row));
  },
});
state.term = term;

let resizeScheduled = false;
const scheduleFit = () => {
  if (resizeScheduled) return;
  resizeScheduled = true;
  requestAnimationFrame(() => {
    resizeScheduled = false;
    term.fit();
  });
};
addEventListener("resize", scheduleFit);
if (typeof ResizeObserver === "function") {
  new ResizeObserver(scheduleFit).observe(termEl);
}

// A Mac's Ctrl+V is no paste key, so the browser sends no paste event.
// The studio's paste chord then takes the browser clipboard, as Cmd+V does.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
addEventListener(
  "keydown",
  (event) => {
    if (!isMac || !event.ctrlKey || event.metaKey || event.altKey || event.key !== "v") return;
    event.preventDefault();
    event.stopPropagation();
    navigator.clipboard
      .readText()
      .then((text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        termEl
          .querySelector("textarea")
          ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));
      })
      .catch(() => {});
  },
  true,
);

// The studio saves its last set only on a clean quit, and closing the tab
// is not one. So the page keeps the last score it opened.
const LAST_SCORE_KEY = "rustel-vm.score";
const lastScore = {
  get() {
    try {
      return localStorage.getItem(LAST_SCORE_KEY);
    } catch {
      return null;
    }
  },
  set(path) {
    try {
      localStorage.setItem(LAST_SCORE_KEY, path);
    } catch {}
  },
};

// The score the studio opens: a shared link's score, else the last one, else the demo.
async function studioScore(vm) {
  const text = await scoreFromHash(location.hash);
  if (location.hash.startsWith("#r=")) flashToast("Open #r= links on app.rustel.cc");
  if (text === null) {
    const last = lastScore.get();
    const kept = last && (await vm.exec("test", ["-e", last], { user: "user" })).exitCode === 0;
    return kept ? last : "/home/user/demo.js";
  }
  history.replaceState(null, "", location.pathname + location.search);
  const stem = scoreName(text);
  for (let n = 1; ; n += 1) {
    const path = `/home/user/links/${n === 1 ? stem : `${stem}-${n}`}.strudel`;
    const old = await vm.exec("cat", [path], { user: "user" });
    if (old.exitCode !== 0) {
      const write = 'mkdir -p /home/user/links && cat > "$1"';
      await vm.exec("sh", ["-c", write, "sh", path], { user: "user", input: text });
    } else if (old.stdout !== text) {
      continue;
    }
    lastScore.set(path);
    return path;
  }
}

const kernelUrl = new URL("/vendor/unkernel/unkernel.wasm", location.href).href;
const distroUrl = new URL("/distros/micro-rustel.erofs", location.href).href;

await term.init();
term.fit();

const support = await checkSupport();
if (!support.ok) {
  state.phase = "error";
  const msg = support.problems.join("; ");
  state.errors.push(msg);
  boot.fail(`Browser unsupported: ${msg}`);
} else {
  const audio = createAudioOut({
    onChange: (nextState) => {
      state.audioState = nextState;
      audioToastEl.hidden = nextState !== "waiting";
    },
  });
  state.audio = audio;

  // Browsers start audio only after a click or key press.
  const unlockAudio = () => {
    audio.resume();
    audioToastEl.hidden = true;
    if (audio.stats().state === "running") {
      removeEventListener("pointerdown", unlockAudio, true);
      removeEventListener("keydown", unlockAudio, true);
      removeEventListener("touchstart", unlockAudio, true);
    }
  };
  addEventListener("pointerdown", unlockAudio, true);
  addEventListener("keydown", unlockAudio, true);
  addEventListener("touchstart", unlockAudio, true);
  audioToastEl.addEventListener("click", () => {
    unlockAudio();
    term.focus();
  });

  state.phase = "booting";

  // One tab keeps the data disk with your sets. Another tab runs without saving.
  const keepsData = await new Promise((resolve) => {
    if (!navigator.locks) return resolve(true);
    navigator.locks.request("rustel-vm-data", { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock ? new Promise(() => {}) : undefined;
    });
  });
  if (!keepsData) flashToast("rustel is open in another tab. This tab does not save.");
  const disks = keepsData
    ? [{ kind: "data", template: "bundled", backend: requestedWorker ? "opfs" : "idb" }]
    : [];

  const wispUrls = customWisp ? [customWisp] : PUBLIC_WISP_RELAYS;
  const net = enableNet ? { kind: "net", backend: { kind: "wisp", servers: wispUrls } } : undefined;

  const guestEnv = {
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    HOME: "/home/user",
    SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
  };

  try {
    const vm = await createKernel({
      kernel: kernelUrl,
      distro: distroUrl,
      worker: requestedWorker,
      cpus: requestedCpus,
      memoryMiB: memMiB,
      sound: audio,
      net,
      onProgress: boot.progress,
      disks,
      mounts: {
        "/samples": { fs: sampleFs, readOnly: true },
      },
    });
    state.vm = vm;
    state.bootMs = +(performance.now() - state.t0).toFixed(1);
    boot.booting();

    const scorePath = mode === "studio" ? await studioScore(vm) : null;
    const spawnArgs =
      mode === "probe"
        ? ["studio", "--probe-terminal"]
        : mode === "play"
          ? [
              "play",
              "/home/user/demo.js",
              "--allow-local-samples",
              "/samples",
              "--buffer-frames",
              bufferFrames,
              "--duration",
              "4",
              "--no-update-check",
            ]
          : [
              "studio",
              scorePath,
              "--allow-local-samples",
              "/samples",
              "--buffer-frames",
              bufferFrames,
              "--no-save-session",
              "--no-update-check",
            ];

    const pty = await vm.spawn("/usr/bin/rustel", spawnArgs, {
      cols: term.cols,
      rows: term.rows,
      user: "user",
      env: guestEnv,
    });
    state.pty = pty;
    state.phase = "running";
    boot.starting();
    term.focus();

    const reader = pty.output.getReader();
    const decoder = new TextDecoder();
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (state.altScreenMs === null && text.includes("\x1b[?1049h")) {
          state.altScreenMs = +(performance.now() - state.t0).toFixed(1);
          boot.done();
          term.focus();
        }
        term.write(value);
      }
    })().catch((err) => state.errors.push(String(err)));
  } catch (err) {
    state.phase = "error";
    const msg = err instanceof Error ? err.message : String(err);
    state.errors.push(msg);
    boot.fail(`Startup error: ${msg}`);
  }
}
