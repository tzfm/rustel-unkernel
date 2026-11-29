// Builds dist/distros/micro-rustel.erofs inside an unkernel Debian VM.
// Uses the lean arm64 rustel build (studio + extensions + themes + opus;
// omits desktop video decoders, Hydra GPU stack, VST3, gamepad, and serial),
// deduplicates busybox against the initramfs lower layer, packs with
// EROFS zstd-15 (128 KiB clusters), and stamps the 136-byte KWDISTRO header
// with prefetch=size so browsers stream the entire image in one HTTP GET.
//
//     node scripts/build-rootfs.mjs [--force] [--out PATH]

import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { createKernel, directBackend, fetchDistro, nodeFs } from "unkernel/node";

const ROOT = join(import.meta.dirname, "..");
const CACHE_DIR = join(ROOT, ".cache");
const DEFAULT_OUT = join(ROOT, "dist/distros/micro-rustel.erofs");

const RUSTEL_VERSION = "0.1.10";
const RUSTEL_TARBALL = `rustel_lean_v${RUSTEL_VERSION}_linux_arm64.tar.gz`;
const RUSTEL_URL = `https://github.com/tzfm/rustel-unkernel/releases/download/lean-rustel-v${RUSTEL_VERSION}-s/${RUSTEL_TARBALL}`;
const RUSTEL_SHA256 = "275ad5e6134ce0015a5c2cc95a0999ac405b3173bb4c635adfd9004c0d2c9316";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Writes the 136-byte unkernel KWDISTRO header into the unused first 1024 bytes
 * before the EROFS superblock. Setting prefetch = size tells HttpBase to fetch
 * the entire image in one cacheable streaming GET instead of serial 256 KiB
 * Range requests.
 */
function stampDistroHeader(filePath, distroName, imageId) {
  const bytes = readFileSync(filePath);
  const size = bytes.byteLength;
  const header = new Uint8Array(136);
  const dv = new DataView(header.buffer);
  for (let i = 0; i < 8; i += 1) header[i] = "KWDISTRO".charCodeAt(i);
  dv.setUint32(8, 1, true);
  dv.setUint32(12, 136, true);
  dv.setBigUint64(16, BigInt(size), true);
  dv.setBigUint64(24, BigInt(size), true);
  const enc = new TextEncoder();
  header.set(enc.encode(distroName).subarray(0, 31), 32);
  header.set(enc.encode(imageId).subarray(0, 63), 64);
  dv.setBigUint64(128, 0n, true);
  bytes.set(header, 0);
  writeFileSync(filePath, bytes);
}

async function ensureRustelTarball() {
  mkdirSync(CACHE_DIR, { recursive: true });
  const target = join(CACHE_DIR, RUSTEL_TARBALL);
  if (existsSync(target)) {
    const hash = sha256File(target);
    if (hash === RUSTEL_SHA256) return target;
    rmSync(target, { force: true });
  }

  console.log(`Downloading ${RUSTEL_URL}...`);
  const response = await fetch(RUSTEL_URL, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`failed to download ${RUSTEL_URL}: HTTP ${response.status}`);
  }
  const tmp = `${target}.tmp`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp));
    const hash = sha256File(tmp);
    if (hash !== RUSTEL_SHA256) {
      throw new Error(`SHA-256 mismatch for ${RUSTEL_TARBALL}: got ${hash}`);
    }
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return target;
}

const { values: options } = parseArgs({
  options: {
    force: { type: "boolean", default: false },
    out: { type: "string" },
  },
});

const outPath = options.out ? resolve(options.out) : DEFAULT_OUT;
if (existsSync(outPath) && !options.force) {
  const bytes = statSync(outPath).size;
  console.log(`Rootfs ready: ${relative(ROOT, outPath)} (${(bytes / 1048576).toFixed(2)} MiB)`);
  process.exit(0);
}

await ensureRustelTarball();
const debianPath = await fetchDistro("debian", {
  onProgress: (p) => {
    if (p.stage === "done") {
      console.log(`Debian base: ${p.cached ? "cached" : "downloaded"}`);
    }
  },
});

const outDir = dirname(outPath);
const outName = basename(outPath);
const tmpName = `${outName}.tmp`;
mkdirSync(outDir, { recursive: true });

console.log("Booting unkernel Debian builder VM...");
const vm = await createKernel({
  distro: debianPath,
  memoryMiB: 768,
  cpus: 2,
  net: directBackend(),
  mounts: {
    "/cache": { fs: nodeFs(CACHE_DIR), readOnly: true },
    "/out": { fs: nodeFs(outDir) },
  },
});

const imageId = `micro-rustel-lean-v${RUSTEL_VERSION}`;

const buildScript = `
set -eu
export DEBIAN_FRONTEND=noninteractive

sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \\
  ca-certificates erofs-utils libasound2t64 libdbus-1-3 libsystemd0 libcap2

rm -rf /tmp/rustel-extract /tmp/micro-root /tmp/micro-rustel.erofs
mkdir -p /tmp/rustel-extract
tar -xzf "/cache/${RUSTEL_TARBALL}" -C /tmp/rustel-extract
RUSTEL_BIN=$(find /tmp/rustel-extract -type f -name rustel | head -n 1)
if [ -z "$RUSTEL_BIN" ]; then
  echo "rustel binary not found in archive" >&2
  exit 1
fi

ROOT=/tmp/micro-root
mkdir -p \\
  "$ROOT/bin" "$ROOT/sbin" "$ROOT/dev" "$ROOT/proc" "$ROOT/sys" "$ROOT/run" \\
  "$ROOT/tmp" "$ROOT/etc/ssl/certs" "$ROOT/home/user" "$ROOT/root" "$ROOT/samples" \\
  "$ROOT/usr/bin" "$ROOT/usr/sbin" "$ROOT/usr/lib" "$ROOT/usr/local/sbin" \\
  "$ROOT/usr/share/alsa/pcm" "$ROOT/lib/aarch64-linux-gnu"
chmod 1777 "$ROOT/tmp"

# Reuse busybox from the custom initramfs lower layer (/run/kw-lower/bin/busybox).
ln -s /run/kw-lower/bin/busybox "$ROOT/bin/busybox"
for a in sh ash ls cat echo mkdir rmdir mount umount chmod chown sysctl sleep ps pidof grep head tail free env stty true false test rm cp mv ln hostname ip ifconfig route nslookup ping wget vi less find xargs wc sort uniq tr sed awk cut df du top clear id uname date touch tar gzip gunzip which basename dirname readlink nproc dd; do
  ln -s busybox "$ROOT/bin/$a"
done
for a in init poweroff reboot halt; do
  ln -s ../bin/busybox "$ROOT/sbin/$a"
done

cp "$RUSTEL_BIN" "$ROOT/usr/bin/rustel"
chmod 755 "$ROOT/usr/bin/rustel"

cp -L /lib/ld-linux-aarch64.so.1 "$ROOT/lib/ld-linux-aarch64.so.1"
for lib in libc.so.6 libm.so.6 libgcc_s.so.1 libasound.so.2 libdbus-1.so.3 libsystemd.so.0 libcap.so.2 libresolv.so.2 libnss_dns.so.2 libnss_files.so.2; do
  if [ -e "/lib/aarch64-linux-gnu/$lib" ]; then
    cp -L "/lib/aarch64-linux-gnu/$lib" "$ROOT/lib/aarch64-linux-gnu/$lib"
  fi
done

cp -L /etc/ssl/certs/ca-certificates.crt "$ROOT/etc/ssl/certs/ca-certificates.crt"

# Only include the minimal ALSA config needed for plug:hw:0,0 (omit 100+ unused hardware card definitions).
cp -L /usr/share/alsa/alsa.conf "$ROOT/usr/share/alsa/alsa.conf"
for f in default.conf dmix.conf; do
  [ -e "/usr/share/alsa/pcm/$f" ] && cp -L "/usr/share/alsa/pcm/$f" "$ROOT/usr/share/alsa/pcm/$f"
done
cat > "$ROOT/etc/asound.conf" << 'ALSAEOF'
pcm.!default {
  type plug
  slave.pcm "hw:0,0"
}
ctl.!default {
  type hw
  card 0
}
ALSAEOF

printf 'root:x:0:0:root:/root:/bin/sh\\nuser:x:1000:1000:user:/home/user:/bin/sh\\n' > "$ROOT/etc/passwd"
printf 'root:x:0:\\ntty:x:5:\\naudio:x:29:root,user\\nuser:x:1000:\\n' > "$ROOT/etc/group"
printf '127.0.0.1 localhost\\n' > "$ROOT/etc/hosts"
printf 'rustel-micro\\n' > "$ROOT/etc/hostname"
printf 'passwd: files\\ngroup: files\\nhosts: files dns\\n' > "$ROOT/etc/nsswitch.conf"
printf 'nameserver 10.0.2.3\\n' > "$ROOT/etc/resolv.conf"

cat > "$ROOT/home/user/demo.js" << 'SCOREEOF'
// rustel studio — press Ctrl+Enter to play
// Online banks (rolandtr909, hh, oh, gm_piano) load automatically.
// Drop .wav/.mp3/.ogg files onto the window to mount them under /samples.
setcps(0.55)
stack(
  note("c3 e3 g3 b3 a3 g3 e3 d3").s("sawtooth").lpf(1400).gain(0.35),
  note("c2 ~ g2 ~ a2 ~ f2 ~").s("triangle").gain(0.45)
)
SCOREEOF

echo "micro" > "$ROOT/usr/lib/kw-distro"
echo "${imageId}" > "$ROOT/usr/lib/kw-image"

cat > "$ROOT/etc/inittab" << 'INITTABEOF'
::sysinit:/etc/micro-sysinit
::respawn:/usr/bin/kwbox tty serve
::ctrlaltdel:/sbin/reboot
::shutdown:/usr/lib/kw/shutdown
INITTABEOF

cat > "$ROOT/etc/micro-sysinit" << 'SYSEOF'
#!/bin/sh
echo 1 > /proc/sys/vm/overcommit_memory
mkdir -p /dev/pts /dev/shm /run/lock /samples /home/user/.rustel /home/user/.config
mountpoint -q /dev/pts || mount -t devpts -o gid=5,mode=620,ptmxmode=666 devpts /dev/pts 2>/dev/null || true
mountpoint -q /dev/shm || mount -t tmpfs -o nosuid,nodev,mode=1777 tmpfs /dev/shm 2>/dev/null || true
[ -e /dev/fd ] || ln -s /proc/self/fd /dev/fd
hostname rustel-micro 2>/dev/null || true
ip link set lo up 2>/dev/null || true
if [ -d /sys/class/net/eth0 ]; then
  ip link set eth0 up 2>/dev/null || true
  ip addr add 10.0.2.15/24 dev eth0 2>/dev/null || true
  ip route add default via 10.0.2.2 dev eth0 2>/dev/null || true
fi
chmod 0666 /dev/snd/* 2>/dev/null || true
chown -R 1000:1000 /home/user 2>/dev/null || true
SYSEOF
chmod 755 "$ROOT/etc/micro-sysinit"

du -sh "$ROOT" "$ROOT/usr/bin/rustel" "$ROOT/lib/aarch64-linux-gnu" "$ROOT/usr/share/alsa"
mkfs.erofs -zzstd,level=15 -C131072 -L kwroot /tmp/micro-rustel.erofs "$ROOT"
cp /tmp/micro-rustel.erofs "/out/${tmpName}"
ls -lh /tmp/micro-rustel.erofs
`;

let exitCode = 1;
try {
  const result = await vm.exec("sh", ["-c", buildScript], { timeout: 300_000 });
  exitCode = result.exitCode ?? 1;
  if (result.stdout.trim()) console.log(result.stdout.trim());
  if (result.stderr.trim()) console.error(result.stderr.trim());
  await vm.sync();
} finally {
  await vm.stop();
}

const tmpOut = join(outDir, tmpName);
if (exitCode !== 0 || !existsSync(tmpOut)) {
  rmSync(tmpOut, { force: true });
  process.exit(exitCode || 1);
}
stampDistroHeader(tmpOut, "micro", imageId);
renameSync(tmpOut, outPath);
const bytes = statSync(outPath).size;
console.log(`Built ${relative(ROOT, outPath)} (${(bytes / 1048576).toFixed(2)} MiB)`);
