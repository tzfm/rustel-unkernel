# rustel-unkernel

rustel studio in the browser, on a small Linux VM.

Live at https://vm.rustel.cc/

The page runs the real `rustel` Linux binary on [unkernel](https://github.com/pithings/unkernel). Sound goes from ALSA to Web Audio. Online sample banks load over Wisp.

## Run it

You need Node 24 and Chrome 137+ or Firefox 153+.

```sh
npm ci --ignore-scripts
npm run build:rootfs
npm run dev
```

Open http://127.0.0.1:8787/ and press Ctrl+Enter.

## Your samples

Drop `.wav`, `.mp3` or `.ogg` files on the page. `kick.wav` shows up as `/samples/kick/kick.wav`.

```js
samples("local:")
s("kick")
```

Run `samples("local:")` again after you drop more files.

## Saving

Your sets stay in this browser between visits. A second tab runs without saving.

## Share links

Put `vm.rustel.cc` in place of `app.rustel.cc` in a link with `#z=` or `#code=`. The score is saved in `~/links` and opens. `#r=` links only open on app.rustel.cc.

## Guest setup

- `vm.overcommit_memory=1`. The parser reserves a 256 MiB stack.
- ALSA default is `plug:hw:0,0`. The kernel has no PCM timer, so dmix fails.
- DNS goes over TCP to 1.1.1.1. Wisp DNS gives 198.18.x.x addresses, and rustel refuses them.

## URL options

| Option | Default | What it does |
| --- | --- | --- |
| `cpus` | 2 or 3 | Guest CPUs |
| `mem` | 192 | Guest RAM in MiB |
| `buf` | 2048 | ALSA buffer in frames |
| `worker` | 1 | Run the VM in a worker |
| `net` | 1 | Wisp networking. 0 is offline |
| `wisp` | public relays | Your own `wss://` relay |

## Check

```sh
sh scripts/gate
```

Lint, Node VM checks and a muted headless Firefox run.

## Deploy

Every push to `main` deploys to Vercel from GitHub Actions.

## License

AGPL-3.0-or-later. See [NOTICE.md](NOTICE.md).
