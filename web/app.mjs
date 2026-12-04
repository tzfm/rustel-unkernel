import { WTerm } from "@wterm/dom";
import { checkSupport, createAudioOut, createKernel } from "unkernel/web";
import { createBootScreen } from "./boot-screen.mjs";
import { createOsc52Reader } from "./osc52.mjs";
import { hashFromScore, scoreFromHash, scoreName } from "./share-link.mjs";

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

// A bracketed paste, which the studio always has on. A stray ESC could end
// the paste early, so none goes through.
function pasteText(text) {
  state.pty?.write(`\x1b[200~${text.replaceAll("\x1b", "")}\x1b[201~`).catch(() => {});
}

// A file dropped on a terminal arrives as its pasted path, and the studio
// imports it. The page copies the file into the VM first.
async function addDroppedFiles(files) {
  if (!state.pty) return flashToast("Wait for the studio to start");
  const write = 'mkdir -p /home/user/drops && cat > "$0"';
  const paths = [];
  for (const file of files) {
    const path = `/home/user/drops/${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    try {
      const input = new Uint8Array(await file.arrayBuffer());
      await state.vm.exec("sh", ["-c", write, path], { user: "user", input });
      paths.push(path);
    } catch {
      flashToast(`Could not read ${file.name}`);
    }
  }
  if (paths.length > 0) pasteText(paths.join("\n"));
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
  await addDroppedFiles([...(event.dataTransfer?.files || [])]);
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
      .then(pasteText)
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

// The hash this tab wrote itself. A reload with it is no new share link.
const OWN_HASH_KEY = "rustel-vm.hash";
const ownHash = {
  get() {
    try {
      return sessionStorage.getItem(OWN_HASH_KEY);
    } catch {
      return null;
    }
  },
  set(hash) {
    try {
      sessionStorage.setItem(OWN_HASH_KEY, hash);
    } catch {}
  },
};

// The score the studio opens: a shared link's score, else the last one, else the demo.
async function studioScore(vm) {
  const shared = location.hash !== ownHash.get();
  const text = shared ? await scoreFromHash(location.hash) : null;
  if (location.hash.startsWith("#r=")) flashToast("Open #r= links on app.rustel.cc");
  if (text === null) {
    const last = lastScore.get();
    const kept = last && (await vm.exec("test", ["-e", last], { user: "user" })).exitCode === 0;
    return kept ? last : "/home/user/demo.js";
  }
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

// The studio's edits live in the VM. Each save makes its score the newest in
// the set's folder, and the link in the address bar follows that score.
function followSaves(vm, folder) {
  const newest = 'f=$(ls -t "$0"/*.strudel "$0"/*.js 2>/dev/null | head -n 1) && cat "$f"';
  let shown = null;
  const check = async () => {
    const found = await vm.exec("sh", ["-c", newest, folder], { user: "user" });
    if (found.exitCode !== 0 || found.stdout === shown) return;
    shown = found.stdout;
    const hash = await hashFromScore(shown);
    ownHash.set(hash);
    history.replaceState(null, "", location.pathname + location.search + hash);
  };
  setInterval(() => check().catch(() => {}), 3000);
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
    });
    state.vm = vm;
    state.bootMs = +(performance.now() - state.t0).toFixed(1);
    boot.booting({ cpus: vm.stats().cpus, memoryMiB: memMiB, bootMs: state.bootMs });

    const scorePath = mode === "studio" ? await studioScore(vm) : null;
    const spawnArgs =
      mode === "probe"
        ? ["studio", "--probe-terminal"]
        : mode === "play"
          ? [
              "play",
              "/home/user/demo.js",
              "--buffer-frames",
              bufferFrames,
              "--duration",
              "4",
              "--no-update-check",
            ]
          : [
              "studio",
              scorePath,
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
    if (scorePath) followSaves(vm, scorePath.slice(0, scorePath.lastIndexOf("/")));
    boot.starting();
    term.focus();

    const reader = pty.output.getReader();
    const decoder = new TextDecoder();
    const readCopies = createOsc52Reader((copied) => {
      navigator.clipboard.writeText(copied).catch(() => flashToast("The browser blocked the copy"));
    });
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        readCopies(text);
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
