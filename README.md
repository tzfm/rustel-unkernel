# rustel-unkernel

Boot [rustel](https://github.com/tzfm/rustel) studio edge-to-edge in your browser inside a micro-Linux Wasm VM on stock [unkernel](https://github.com/pithings/unkernel), with live ALSA-to-Web-Audio playback, Wisp HTTPS online sample banks, and drag-and-drop `/samples` over 9p.

This repository powers [vm.rustel.cc](https://vm.rustel.cc/). For a small, low-memory browser studio built directly on WebAssembly, use [rustel-webapp](https://github.com/tzfm/rustel-webapp).

## Quick start

You need Node 24 and Chrome 137+ or Firefox 153+ (WebAssembly JSPI is required).

```sh
npm ci --ignore-scripts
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
| unkernel.wasm (stock, Linux 7.3 + aarch64 kwemu JIT, 2-3 CPUs)       |
|   |-- rootfs: dist/distros/micro-rustel.erofs (zstd-15, 13.7 MiB)    |
|   |   |-- /usr/bin/rustel v0.1.10 (lean studio build) + busybox      |
|   |   |-- /etc/micro-sysinit (vm.overcommit_memory=1)                |
|   |   |-- /etc/asound.conf (pcm.!default -> plug:hw:0,0)             |
|   |-- /samples: host MemoryFs over 9P2000.L                          |
|   |-- /dev/snd/pcmC0D0p -> kwsnd -> AudioWorklet (48 kHz)            |
|   |-- eth0 -> kwnet -> Wisp TLS, DNS over TCP (online sample banks)  |
+----------------------------------------------------------------------+
```

Key browser optimizations:

1. Stock kernel. The page loads `unkernel.wasm` from the `unkernel` npm package without patches (`12.2 MiB` raw, `3.7 MiB` brotli). The SDK applies the kernel's SMP patch when `cpus` is above 1.
2. Lean `rustel` rootfs (`micro-rustel.erofs`). It is built with `--no-default-features --features studio,extensions,themes,opus` (`opt-level="s"` globally, `opt-level=3` on the audio and DSP crates), the base's BusyBox, pruned ALSA card configs, `zstd` level 15 with 128 KiB pclusters, and a `KWDISTRO` prefetch header, so the browser downloads the whole `13.7 MiB` image in one cacheable HTTP request.
3. Immutable content-hashed assets. The Vercel deploy output hashes the `.wasm` and `.erofs` file names and serves them with `Cache-Control: public, max-age=31536000, immutable`.
4. Worker mode. The VM runs off the main thread (`worker: true`), so the terminal and Web Audio do not wait for the guest.

Three guest settings make `rustel` run cleanly inside `unkernel`:

1. `vm.overcommit_memory=1` in `/etc/micro-sysinit`. The `rustel` transpiler reserves a 256 MiB parser thread stack (`PARSE_STACK_BYTES`), which fails under default Linux overcommit rules on guests at or below 256 MiB.
2. `/etc/asound.conf` routing `pcm.!default` directly to `plug:hw:0,0`. The `unkernel` kernel disables `CONFIG_SND_PCM_TIMER`, so the default ALSA `dmix` plugin fails with a timer error.
3. `/etc/resolv.conf` with `nameserver 1.1.1.1` and `options use-vc`. Wisp has no DNS, so the SDK answers every name with a placeholder in `198.18.0.0/15`. The `rustel` sample fetcher refuses that range. DNS over TCP goes through Wisp like any connection and returns real addresses.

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
| Wire download (brotli) | ~17.6 MiB (0 B cached) | ~1.37 MiB | Lean aarch64 `rustel` ELF inside a 13.7 MiB EROFS plus the 3.7 MiB stock kernel |
| Boot to studio (local Chrome) | ~0.85 s | Instant | Streaming Wasm compile + Linux 7.3 boot + EROFS mount |
| Browser support | Chrome 137+, Firefox 153+, Safari 27+ | Modern Chrome and Firefox | `unkernel` requires WebAssembly JSPI |
| Fidelity | Full Linux `rustel studio` TUI binary | Dedicated browser editor and engine | Full terminal studio runs inside Linux |

## Verification

```sh
sh scripts/gate
```

The gate runs Biome, checks for local path leaks, builds `dist/distros/micro-rustel.erofs` if missing, boots the image on 2 CPUs and on 1 CPU in Node (`overcommit_memory`, `/etc/asound.conf`, 9p sample queries, and silent ALSA PCM playback), and verifies the live page in silent headless Firefox.

Run `node scripts/test-browser.mjs --browser chrome` to run the same silent browser verification in headless Chrome, or `node scripts/verify-live.mjs --url https://vm.rustel.cc/` to verify a deployed instance.

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
