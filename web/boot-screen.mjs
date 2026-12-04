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

const mib = (bytes) => (bytes / 1048576).toFixed(1);

export function createBootScreen(root) {
  const fill = root.querySelector(".boot-fill");
  const step = root.querySelector(".boot-step");
  let percent = 0;
  let creep = 0;

  const show = (value, text) => {
    percent = Math.max(percent, Math.min(100, value));
    fill.style.width = `${percent}%`;
    if (text) step.textContent = text;
  };

  return {
    // For createKernel({ onProgress }).
    progress(p) {
      if (p.stage === "download" && p.what === "kernel") {
        const share = p.total > 0 ? p.loaded / p.total : 0;
        const size =
          p.total > 0 ? ` · ${mib(p.loaded)} of ${mib(p.total)} MB` : ` · ${mib(p.loaded)} MB`;
        show(
          DOWNLOAD_FROM + share * (DOWNLOAD_TO - DOWNLOAD_FROM),
          `Downloading the Linux kernel${size}`,
        );
      } else if (p.stage === "compile") {
        show(STAGE_PERCENT.compile, "Compiling the kernel");
      } else if (p.stage in STAGE_PERCENT) {
        show(STAGE_PERCENT[p.stage]);
      }
    },
    booting() {
      show(STAGE_PERCENT.start, "Booting Linux");
      creep = setInterval(() => show(percent + (BOOT_CEILING - percent) * 0.04), 120);
    },
    starting() {
      clearInterval(creep);
      show(95, "Starting rustel studio");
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
      step.textContent = message;
    },
  };
}
