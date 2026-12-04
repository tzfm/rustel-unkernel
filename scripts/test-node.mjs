// Boots the image in Node and checks setup, network and sound.
//
//     node scripts/test-node.mjs

import { existsSync } from "node:fs";
import { join } from "node:path";
import { createKernel, directBackend } from "unkernel/node";

const ROOT = join(import.meta.dirname, "..");
const ROOTFS = join(ROOT, "dist/distros/micro-rustel.erofs");

if (!existsSync(ROOTFS)) {
  console.error("Missing dist/distros/micro-rustel.erofs. Run: node scripts/build-rootfs.mjs");
  process.exit(1);
}

const sound = { chunks: 0, frames: 0, peak: 0 };

const vm = await createKernel({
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
    "test -s /etc/ssl/certs/ca-certificates.crt && grep -q use-vc /etc/resolv.conf && ip addr show eth0 | grep -q 10.0.2.15",
  ]);
  checks.push(["guest eth0, DNS, and CA certificates configured", netCheck.exitCode === 0]);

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

  const play = await vm.exec(
    "/usr/bin/rustel",
    [
      "play",
      "/home/user/demo.js",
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
  checks.push([`SMP kernel booted 2 CPUs (got ${vm.stats().cpus})`, vm.stats().cpus === 2]);
} finally {
  await vm.stop();
}

// A page without COOP/COEP gets one CPU.
const upVm = await createKernel({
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
    "one CPU boots and runs rustel --version",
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
