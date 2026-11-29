// Boots dist/distros/micro-rustel.erofs in Node and verifies guest setup,
// live 9p MemoryFs samples, and silent ALSA PCM playback.
//
//     node scripts/test-node.mjs

import { existsSync } from "node:fs";
import { join } from "node:path";
import { createKernel, directBackend, MemoryFs } from "unkernel/node";

const ROOT = join(import.meta.dirname, "..");
const ROOTFS = join(ROOT, "dist/distros/micro-rustel.erofs");
const KERNEL_SMP = join(ROOT, "dist/vendor/unkernel/unkernel-rustel-smp.wasm");
const KERNEL_UP = join(ROOT, "dist/vendor/unkernel/unkernel-rustel-up.wasm");

if (!existsSync(ROOTFS)) {
  console.error("Missing dist/distros/micro-rustel.erofs. Run: node scripts/build-rootfs.mjs");
  process.exit(1);
}
if (!existsSync(KERNEL_SMP) || !existsSync(KERNEL_UP)) {
  console.error("Missing custom rustel kernels. Run: node scripts/fetch-sdk.mjs");
  process.exit(1);
}

function makeKickWav(freqStart = 180, freqEnd = 50) {
  const rate = 48000;
  const frames = Math.floor(rate * 0.2);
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
    const freq = freqEnd + (freqStart - freqEnd) * Math.exp(-t * 30);
    phase += (2 * Math.PI * freq) / rate;
    const env = Math.exp(-t * 18);
    dv.setInt16(44 + i * 2, Math.round(Math.sin(phase) * env * 28000), true);
  }
  return new Uint8Array(buf);
}

const sampleFs = new MemoryFs({
  pockick: { "kick0.wav": makeKickWav(180, 50) },
});

const sound = { chunks: 0, frames: 0, peak: 0 };

const vm = await createKernel({
  kernel: KERNEL_SMP,
  distro: ROOTFS,
  cpus: 2,
  memoryMiB: 192,
  net: directBackend(),
  sound: {
    rate: 48000,
    onChunk: (chunk) => {
      sound.chunks += 1;
      sound.frames += chunk.frames;
      if (chunk.format.format === 2) {
        const dv = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
        for (let i = 0; i < chunk.data.byteLength; i += 2) {
          const v = Math.abs(dv.getInt16(i, true));
          if (v > sound.peak) sound.peak = v;
        }
      }
      return Math.round(0.06 * chunk.format.rate);
    },
  },
  mounts: {
    "/samples": { fs: sampleFs, readOnly: true },
  },
});

const checks = [];
try {
  const overcommit = await vm.exec("cat", ["/proc/sys/vm/overcommit_memory"]);
  checks.push([
    "vm.overcommit_memory is 1",
    overcommit.exitCode === 0 && overcommit.stdout.trim() === "1",
  ]);

  const asound = await vm.exec("cat", ["/etc/asound.conf"]);
  checks.push([
    "/etc/asound.conf routes default PCM to plug:hw:0,0",
    asound.exitCode === 0 && asound.stdout.includes('slave.pcm "hw:0,0"'),
  ]);

  const netCheck = await vm.exec("sh", [
    "-c",
    "test -s /etc/ssl/certs/ca-certificates.crt && grep -q 10.0.2.3 /etc/resolv.conf && ip addr show eth0 | grep -q 10.0.2.15",
  ]);
  checks.push(["guest eth0, DNS, and CA certificates configured", netCheck.exitCode === 0]);

  // Verify live HTTPS sample bank fetching (rolandtr909 via rustls + CA certs).
  await vm.exec("sh", ["-c", `printf 's("bd*4").bank("rolandtr909")\\n' > /tmp/tr909.js`]);
  const onlinePlay = await vm.exec(
    "/usr/bin/rustel",
    ["play", "/tmp/tr909.js", "--buffer-frames", "1024", "--duration", "2", "--no-update-check"],
    {
      user: "user",
      timeout: 45_000,
      env: {
        HOME: "/home/user",
        SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
      },
    },
  );
  checks.push([
    "online bank rolandtr909 fetches over HTTPS and plays",
    onlinePlay.exitCode === 0 && !onlinePlay.stderr.includes("unknown bank"),
  ]);

  // Write a sample after boot to mirror drag-and-drop into /samples over 9p.
  sampleFs.writeFile("/dropped/hat0.wav", makeKickWav(800, 300));
  const query = await vm.exec(
    "/usr/bin/rustel",
    [
      "query",
      "-e",
      'samples("local:"); s("dropped")',
      "--allow-local-samples",
      "/samples",
      "--no-update-check",
    ],
    { user: "user", timeout: 20_000 },
  );
  checks.push([
    "9p MemoryFs dropped sample resolves in rustel query",
    query.exitCode === 0 && query.stdout.includes("1 event"),
  ]);

  const play = await vm.exec(
    "/usr/bin/rustel",
    [
      "play",
      "/home/user/demo.js",
      "--allow-local-samples",
      "/samples",
      "--buffer-frames",
      "1024",
      "--duration",
      "2",
      "--no-update-check",
    ],
    { user: "user", timeout: 30_000 },
  );
  checks.push(["rustel play exits 0", play.exitCode === 0]);
  checks.push([`ALSA PCM chunks > 0 (got ${sound.chunks})`, sound.chunks > 0]);
  checks.push([`ALSA PCM peak > 0 (got ${sound.peak})`, sound.peak > 0]);
  checks.push([`custom SMP kernel booted 2 CPUs (got ${vm.stats().cpus})`, vm.stats().cpus === 2]);
} finally {
  await vm.stop();
}

// Verify custom UP kernel (used as non-COI single-CPU fallback) also boots cleanly.
const upVm = await createKernel({
  kernel: KERNEL_UP,
  distro: ROOTFS,
  cpus: 1,
  memoryMiB: 192,
});
try {
  const upCheck = await upVm.exec("/usr/bin/rustel", ["--version"], {
    user: "user",
    timeout: 15_000,
  });
  checks.push([
    "custom UP kernel boots and runs rustel --version",
    upCheck.exitCode === 0 && upCheck.stdout.includes("rustel"),
  ]);
} finally {
  await upVm.stop();
}

let failed = false;
for (const [name, ok] of checks) {
  console.log(`${ok ? "pass" : "FAIL"}  node: ${name}`);
  if (!ok) failed = true;
}
process.exitCode = failed ? 1 : 0;
