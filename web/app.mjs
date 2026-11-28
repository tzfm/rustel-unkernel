import { WTerm } from "@wterm/dom";
import { checkSupport, createAudioOut, createKernel, MemoryFs } from "unkernel/web";

const PUBLIC_WISP_RELAYS = ["wss://wisp.mercurywork.shop/", "wss://anura.pro/"];
const DOH_ENDPOINTS = ["https://cloudflare-dns.com/dns-query", "https://dns.google/resolve"];

const params = new URLSearchParams(location.search);
const requestedCpus = Number(params.get("cpus") || (crossOriginIsolated ? 2 : 1));
const requestedWorker = params.has("worker") ? params.get("worker") !== "0" : crossOriginIsolated;
const memMiB = Number(params.get("mem") || 192);
const bufferFrames = params.get("buf") || "1024";
const mode = params.get("mode") || "studio";
const enableNet = params.get("net") !== "0";
const customWisp = params.get("wisp");

const statusEl = document.getElementById("status");
const audioBtn = document.getElementById("audio-btn");
const tabStudioBtn = document.getElementById("tab-studio");
const tabShellBtn = document.getElementById("tab-shell");
const samplesPill = document.getElementById("samples-pill");
const netPill = document.getElementById("net-pill");
const metricsEl = document.getElementById("metrics");
const dropOverlay = document.getElementById("drop-overlay");
const fileInput = document.getElementById("file-input");
const termEl = document.getElementById("term");
const shellEl = document.getElementById("term-shell");

/** Synthesizes a short 48 kHz mono PCM16 kick drum WAV for the starter /samples bank. */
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

function refreshSampleSummary() {
  const banks = sampleFs.list("/");
  samplesPill.textContent = `/samples: ${banks.length} bank(s) [${banks.join(", ")}]`;
  return banks;
}
refreshSampleSummary();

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
  refreshSampleSummary();
  return added;
}

// Drag-and-drop audio files straight into the 9p-mounted /samples filesystem.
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
    statusEl.textContent = `Mounted ${added.map((a) => a.guestPath).join(", ")}`;
  }
});
fileInput.addEventListener("change", async () => {
  const files = [...(fileInput.files || [])];
  if (files.length > 0) {
    const added = await addDroppedFiles(files);
    statusEl.textContent = `Mounted ${added.map((a) => a.guestPath).join(", ")}`;
    fileInput.value = "";
  }
});

// Explicit lifecycle state for the VM and bench handle.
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
  shellTerm: null,
  shellPty: null,
  shellOutput: "",
  openShell: null,
  audio: null,
  termEl,
  shellEl,
  tabStudioBtn,
  tabShellBtn,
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
  scrollbackLines: 2000,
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
addEventListener("resize", () => {
  if (resizeScheduled) return;
  resizeScheduled = true;
  requestAnimationFrame(() => {
    resizeScheduled = false;
    if (!termEl.classList.contains("hidden")) {
      term.fit();
    } else if (state.shellTerm) {
      state.shellTerm.fit();
    }
  });
});

await term.init();
term.fit();

const support = await checkSupport();
if (!support.ok) {
  state.phase = "error";
  const msg = support.problems.join("; ");
  state.errors.push(msg);
  statusEl.textContent = `Unsupported: ${msg}`;
  term.write(`\r\nBrowser unsupported:\r\n${support.problems.join("\r\n")}\r\n`);
} else {
  const audio = createAudioOut({
    onChange: (nextState) => {
      state.audioState = nextState;
      const stats = audio.stats();
      audioBtn.textContent =
        nextState === "running"
          ? `Audio ON (${stats.sampleRate}Hz ${stats.mode})`
          : nextState === "waiting"
            ? "Click to Enable Audio"
            : `Audio: ${nextState}`;
      audioBtn.className = nextState === "running" ? "btn ok" : "btn warn";
    },
  });
  state.audio = audio;

  // Prime Web Audio on the first user gesture so pressing Ctrl+Enter starts audio immediately.
  const primeAudio = () => {
    audio.resume();
    if (audio.stats().state === "running") {
      removeEventListener("pointerdown", primeAudio, true);
      removeEventListener("keydown", primeAudio, true);
    }
  };
  addEventListener("pointerdown", primeAudio, true);
  addEventListener("keydown", primeAudio, true);

  audioBtn.addEventListener("click", () => {
    audio.resume();
    term.focus();
  });

  state.phase = "booting";
  statusEl.textContent = `booting micro-Linux (${requestedCpus} CPU, ${memMiB} MiB)...`;

  const wispUrls = customWisp ? [customWisp] : PUBLIC_WISP_RELAYS;
  // Pass a serializable NetSpec with DoH so worker mode resolves real public IPv4 addresses.
  const net = enableNet
    ? { kind: "net", backend: { kind: "wisp", servers: wispUrls, doh: DOH_ENDPOINTS } }
    : undefined;
  netPill.textContent = enableNet ? "net: wisp" : "net: off";

  const guestEnv = {
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    HOME: "/home/user",
    SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
  };

  try {
    const vm = await createKernel({
      kernel: "/vendor/unkernel/unkernel.wasm",
      distro: "/distros/micro-rustel.erofs",
      worker: requestedWorker,
      cpus: requestedCpus,
      memoryMiB: memMiB,
      sound: audio,
      net,
      mounts: {
        "/samples": { fs: sampleFs, readOnly: true },
      },
      onProgress: (progress) => {
        statusEl.textContent = `stage: ${progress.stage}`;
      },
    });
    state.vm = vm;
    state.bootMs = +(performance.now() - state.t0).toFixed(1);
    statusEl.textContent = `booted in ${state.bootMs} ms (${vm.stats().cpus} CPU)`;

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
              "/home/user/demo.js",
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
    term.focus();

    const shellDecoder = new TextDecoder();
    async function openShell() {
      termEl.classList.add("hidden");
      shellEl.classList.remove("hidden");
      tabStudioBtn.classList.remove("active");
      tabShellBtn.classList.add("active");
      if (state.shellTerm === null) {
        const shellTerm = new WTerm(shellEl, {
          scrollbackLines: 2000,
          cursorBlink: true,
          onData: (data) => {
            state.shellPty?.write(data).catch(() => {});
          },
          onBinary: (data) => {
            state.shellPty?.write(data).catch(() => {});
          },
          onResize: (cols, rows) => {
            state.shellPty?.resize(cols, rows);
          },
        });
        state.shellTerm = shellTerm;
        await shellTerm.init();
        shellTerm.fit();
        const shellPty = await vm.spawn("/bin/sh", ["-l"], {
          cols: shellTerm.cols,
          rows: shellTerm.rows,
          user: "user",
          env: guestEnv,
        });
        state.shellPty = shellPty;
        const sReader = shellPty.output.getReader();
        (async () => {
          for (;;) {
            const { done, value } = await sReader.read();
            if (done) break;
            state.shellOutput += shellDecoder.decode(value, { stream: true });
            if (state.shellOutput.length > 8192) {
              state.shellOutput = state.shellOutput.slice(-8192);
            }
            shellTerm.write(value);
          }
        })().catch(() => {});
      } else {
        state.shellTerm.fit();
      }
      state.shellTerm.focus();
    }
    state.openShell = openShell;

    tabStudioBtn.addEventListener("click", () => {
      shellEl.classList.add("hidden");
      termEl.classList.remove("hidden");
      tabShellBtn.classList.remove("active");
      tabStudioBtn.classList.add("active");
      term.fit();
      term.focus();
    });
    tabShellBtn.addEventListener("click", () => void openShell());

    const reader = pty.output.getReader();
    const decoder = new TextDecoder();
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (state.altScreenMs === null && text.includes("\x1b[?1049h")) {
          state.altScreenMs = +(performance.now() - state.t0).toFixed(1);
          statusEl.textContent = `rustel studio ready in ${state.altScreenMs} ms (${vm.stats().cpus} CPU)`;
        }
        term.write(value);
      }
    })().catch((err) => state.errors.push(String(err)));

    setInterval(() => {
      const st = vm.stats();
      const ast = audio.stats();
      metricsEl.textContent = `cpus:${st.cpus} snd:${st.sound?.chunks ?? 0}ch/${ast.underruns}xr`;
    }, 500);
  } catch (err) {
    state.phase = "error";
    const msg = err instanceof Error ? err.message : String(err);
    state.errors.push(msg);
    statusEl.textContent = `ERROR: ${msg}`;
    term.write(`\r\nBoot error: ${msg}\r\n`);
  }
}
