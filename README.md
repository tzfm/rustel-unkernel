# rustel-unkernel

Boot [rustel](https://github.com/tzfm/rustel) studio directly inside a stripped micro-Linux VM in your browser using [unkernel](https://github.com/pithings/unkernel), with live ALSA-to-Web-Audio playback and drag-and-drop local `/samples` mounted over 9p.

This repository is a reproducible micro-Linux browser prototype. For a small, low-memory browser studio built directly on WebAssembly, use [rustel-webapp](https://github.com/tzfm/rustel-webapp).

## Quick start

You need Node 24 and Chrome 137+ or Firefox 153+ (WebAssembly JSPI is required).

```sh
npm ci --ignore-scripts
npm run build:rootfs
npm run dev
```

Open `http://127.0.0.1:8787/`. Click Enable Audio, then press Ctrl+Enter to evaluate and play the starter score.

## Drag and drop samples

Drop `.wav`, `.mp3`, or `.ogg` files anywhere onto the page, or click Add samples. The browser writes each file into an in-memory 9p filesystem (`MemoryFs`) mounted read-only at `/samples` inside the guest.

Each file `kick.wav` mounts at `/samples/kick/kick.wav`. Reference it in your score with:

```js
samples("local:")
s("kick")
```

After dropping new files while `rustel studio` is already open, evaluate `samples("local:")` again so `rustel` rescans `/samples`.

## How it works

```text
browser tab (COOP + COEP)
+---------------------------------------------------------------+
| @wterm/dom terminal (TrueColor, Kitty keyboard, Braille)      |
|   | vsock PTY                                                 |
|   v                                                           |
| unkernel.wasm (Linux 7.3 + aarch64 kwemu JIT, 2 CPUs)         |
|   |-- rootfs: dist/distros/micro-rustel.erofs (zstd-9, 28 MiB)|
|   |   |-- /usr/bin/rustel v0.1.10 + 8 runtime shared libs     |
|   |   |-- /etc/micro-sysinit (vm.overcommit_memory=1)         |
|   |   |-- /etc/asound.conf (pcm.!default -> plug:hw:0,0)      |
|   |-- /samples: host MemoryFs over 9P2000.L                   |
|   |-- /dev/snd/pcmC0D0p -> kwsnd -> AudioWorklet (48 kHz)     |
+---------------------------------------------------------------+
```

Two guest settings make `rustel` run cleanly inside `unkernel`:

1. `vm.overcommit_memory=1` in `/etc/micro-sysinit`. The `rustel` transpiler reserves a 256 MiB parser thread stack (`PARSE_STACK_BYTES`), which fails under default Linux overcommit rules on guests at or below 256 MiB.
2. `/etc/asound.conf` routing `pcm.!default` directly to `plug:hw:0,0`. The `unkernel` kernel disables `CONFIG_SND_PCM_TIMER`, so the default ALSA `dmix` plugin fails with a timer error.

## URL parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| `cpus` | `2` (or `1` without COOP/COEP) | Virtual CPU count |
| `mem` | `192` | Guest RAM in MiB |
| `buf` | `1024` | ALSA buffer size in frames |
| `worker` | `1` when cross-origin isolated | Run VM in a Worker (`0` forces inline UP) |
| `net` | `1` | Enable Wisp networking for online banks (`0` runs offline) |
| `wisp` | public Wisp relays | Custom `wss://` Wisp relay endpoint |
| `no-coi` | `0` | Omit COOP/COEP headers on the dev server (`1` tests 1-CPU UP mode) |

## Trade-offs against rustel-webapp

| Metric | rustel-unkernel | rustel-webapp | Cause |
| --- | --- | --- | --- |
| Wire download (brotli) | ~31 MiB | ~1.37 MiB | Monolithic 46.9 MiB aarch64 `rustel` ELF inside 27.9 MiB EROFS plus 3.4 MiB kernel |
| Browser tab RAM | 427 to 624 MB | Under 36 MB | Linux guest RAM (128 to 192 MiB) plus Wasm linear memory and kwemu JIT modules |
| DSP headroom | 22 to 53% simple synths, 85%+ with FFT reverb | Native Wasm SIMD | Emulated aarch64 execution inside Wasm |
| Browser support | Chrome 137+, Firefox 153+, Safari 27+ | Modern Chrome and Firefox | `unkernel` requires WebAssembly JSPI |
| Fidelity | Unmodified Linux `rustel studio` TUI binary | Dedicated browser editor and engine | Full terminal binary runs unmodified in Linux |

## Verification

```sh
sh scripts/gate
```

The gate runs Biome, checks for local path leaks, builds `dist/distros/micro-rustel.erofs` if missing, boots the image in Node to check `overcommit_memory`, `/etc/asound.conf`, 9p sample queries, and silent ALSA PCM playback, and verifies the live page in silent headless Firefox.

Run `node scripts/test-browser.mjs --browser chrome` to run the same silent browser verification in headless Chrome.

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
