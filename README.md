# rustel-unkernel

Boot [rustel](https://github.com/tzfm/rustel) studio edge-to-edge in your browser inside a stripped custom micro-Linux Wasm VM built from [tzfm/unkernel](https://github.com/tzfm/unkernel), with live ALSA-to-Web-Audio playback, Wisp HTTPS online sample banks, and drag-and-drop `/samples` over 9p.

This repository powers [vm.rustel.cc](https://vm.rustel.cc/). For a small, low-memory browser studio built directly on WebAssembly, use [rustel-webapp](https://github.com/tzfm/rustel-webapp).

## Quick start

You need Node 24 and Chrome 137+ or Firefox 153+ (WebAssembly JSPI is required).

```sh
npm ci --ignore-scripts
npm run fetch:sdk
npm run build:rootfs
npm run dev
```

Open `http://127.0.0.1:8787/`. Click anywhere or press `Ctrl+Enter` to unlock browser audio and play the starter score.

## Drag and drop samples

Drop `.wav`, `.mp3`, or `.ogg` files anywhere onto the window. The browser writes each file into an in-memory 9p filesystem (`MemoryFs`) mounted read-only at `/samples` inside the guest.

Each file `kick.wav` mounts at `/samples/kick/kick.wav`. Reference it in your score with:

```js
samples("local:")
s("kick")
```

After dropping new files while `rustel studio` is already open, evaluate `samples("local:")` again so `rustel` rescans `/samples`.

## How it works

```text
browser tab (COOP + COEP, 100dvw x 100dvh)
+----------------------------------------------------------------------+
| @wterm/dom terminal (TrueColor, Kitty keyboard, Braille)             |
|   | vsock PTY                                                        |
|   v                                                                  |
| unkernel-rustel-smp.wasm (Linux 7.3 + aarch64 kwemu JIT, 2-3 CPUs)   |
|   |-- rootfs: dist/distros/micro-rustel.erofs (zstd-15, 13.1 MiB)    |
|   |   |-- /usr/bin/rustel v0.1.10 (lean studio build) + 7 shlibs     |
|   |   |-- /etc/micro-sysinit (vm.overcommit_memory=1)                |
|   |   |-- /etc/asound.conf (pcm.!default -> plug:hw:0,0)             |
|   |-- /samples: host MemoryFs over 9P2000.L                          |
|   |-- /dev/snd/pcmC0D0p -> kwsnd -> AudioWorklet (48 kHz)            |
|   |-- eth0 -> kwnet -> Wisp TLS + DoH DNS (online sample banks)      |
+----------------------------------------------------------------------+
```

Key browser optimizations:

1. **Custom stripped Linux 7.3 Wasm kernels** (`tzfm/unkernel` `rustel-v1`): Removes unused GPU/DRM, framebuffer, input, ext4, FUSE, netfilter, cgroups, namespaces, IPv6, and desktop guest utilities (`unkernel-rustel-smp.wasm` is `7.18 MiB` raw / `2.36 MiB` brotli; `unkernel-rustel-up.wasm` is `6.78 MiB` raw / `2.28 MiB` brotli). Pre-split UP/SMP binaries stream directly through `WebAssembly.compileStreaming` in parallel with terminal initialization.
2. **Lean `rustel` rootfs (`micro-rustel.erofs`)**: Built with `--no-default-features --features studio,extensions,themes,opus` (`opt-level="s"` globally, `opt-level=3` on audio/DSP crates), deduplicated BusyBox, pruned ALSA card configs, `zstd` level 15 with 128 KiB pclusters, and a `KWDISTRO` prefetch header so the browser downloads the entire `13.1 MiB` image in one cacheable HTTP request.
3. **Immutable content-hashed assets**: The Vercel deploy output hashes `.wasm` and `.erofs` filenames with `Cache-Control: public, max-age=31536000, immutable` for near-instant repeat loads.
4. **Worker-mode Wisp + DoH**: Runs the VM off the main thread (`worker: true`) with serializable Wisp relay and DoH endpoints so `rustel` resolves real public IPv4 addresses for online banks (`rolandtr909`, `hh`, `oh`, `gm_piano`, etc.).

Two guest settings make `rustel` run cleanly inside `unkernel`:

1. `vm.overcommit_memory=1` in `/etc/micro-sysinit`. The `rustel` transpiler reserves a 256 MiB parser thread stack (`PARSE_STACK_BYTES`), which fails under default Linux overcommit rules on guests at or below 256 MiB.
2. `/etc/asound.conf` routing `pcm.!default` directly to `plug:hw:0,0`. The `unkernel` kernel disables `CONFIG_SND_PCM_TIMER`, so the default ALSA `dmix` plugin fails with a timer error.

## URL parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| `cpus` | `min(3, max(2, cores - 1))` (or `1` without COOP/COEP) | Virtual CPU count |
| `mem` | `192` | Guest RAM in MiB |
| `buf` | `2048` | ALSA buffer size in frames |
| `worker` | `1` when cross-origin isolated | Run VM in a Worker (`0` forces inline UP) |
| `net` | `1` | Enable Wisp networking for online banks (`0` runs offline) |
| `wisp` | public Wisp relays | Custom `wss://` Wisp relay endpoint |
| `no-coi` | `0` | Omit COOP/COEP headers on the dev server (`1` tests 1-CPU UP mode) |

## Trade-offs against rustel-webapp

| Metric | rustel-unkernel | rustel-webapp | Cause |
| --- | --- | --- | --- |
| Wire download (brotli) | ~15.7 MiB (0 B cached) | ~1.37 MiB | Lean aarch64 `rustel` ELF inside 13.0 MiB EROFS plus 2.36 MiB custom kernel |
| Boot to studio (local Chrome) | ~0.85 s | Instant | Streaming Wasm compile + Linux 7.3 boot + EROFS mount |
| Browser support | Chrome 137+, Firefox 153+, Safari 27+ | Modern Chrome and Firefox | `unkernel` requires WebAssembly JSPI |
| Fidelity | Full Linux `rustel studio` TUI binary | Dedicated browser editor and engine | Full terminal studio runs inside Linux |

## Verification

```sh
sh scripts/gate
```

The gate runs Biome, checks for local path leaks, downloads the pinned custom SDK and kernels if missing, builds `dist/distros/micro-rustel.erofs` if missing, boots both SMP and UP images in Node (`overcommit_memory`, `/etc/asound.conf`, 9p sample queries, and silent ALSA PCM playback), and verifies the live page in silent headless Firefox.

Run `node scripts/test-browser.mjs --browser chrome` to run the same silent browser verification in headless Chrome, or `node scripts/verify-live.mjs --url https://vm.rustel.cc/` to verify a deployed instance.

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
