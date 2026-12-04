// The boot screen: a progress bar fed by the SDK's boot stages.

// Where each stage puts the bar, in percent.
const STAGE_PERCENT = {
  worker: 2,
  compile: 48,
  compiled: 60,
  memory: 62,
  instantiate: 64,
  start: 68,
};
const DOWNLOAD_FROM = 2;
const DOWNLOAD_TO = 45;
// Linux mounts the rustel image and starts init. The SDK reports nothing
// here, so the bar eases towards this mark until rustel starts.
const BOOT_CEILING = 92;

const mb = (bytes) => (bytes / 1048576).toFixed(1);

export function createBootScreen(root) {
  const fill = root.querySelector(".boot-fill");
  const stats = root.querySelector(".boot-stats");
  let percent = 0;
  let creep = 0;

  const show = (value) => {
    percent = Math.max(percent, Math.min(100, value));
    fill.style.width = `${percent}%`;
  };

  return {
    // For createKernel({ onProgress }).
    progress(p) {
      if (p.stage === "download" && p.what === "kernel") {
        const share = p.total > 0 ? p.loaded / p.total : 0;
        show(DOWNLOAD_FROM + share * (DOWNLOAD_TO - DOWNLOAD_FROM));
        stats.textContent = p.total > 0 ? `kernel ${mb(p.loaded)} of ${mb(p.total)} MB` : "";
      } else if (p.stage in STAGE_PERCENT) {
        show(STAGE_PERCENT[p.stage]);
      }
    },
    booting({ cpus, memoryMiB, bootMs }) {
      show(STAGE_PERCENT.start);
      const up = (bootMs / 1000).toFixed(1);
      stats.textContent = `${cpus} CPUs · ${memoryMiB} MB RAM · kernel up in ${up} s`;
      creep = setInterval(() => show(percent + (BOOT_CEILING - percent) * 0.04), 120);
    },
    starting() {
      clearInterval(creep);
      show(95);
    },
    done() {
      show(100);
      root.classList.add("done");
      setTimeout(() => {
        root.hidden = true;
      }, 220);
    },
    fail(message) {
      clearInterval(creep);
      root.classList.remove("done");
      root.classList.add("error");
      root.hidden = false;
      stats.textContent = message;
    },
  };
}
