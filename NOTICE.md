# Notices

This repo is AGPL-3.0-or-later. See [LICENSE](LICENSE).

| Part | License | Where |
| --- | --- | --- |
| [rustel](https://github.com/tzfm/rustel) | AGPL-3.0-or-later | `/usr/bin/rustel` in the image |
| [unkernel](https://github.com/pithings/unkernel) SDK | MIT | the page |
| `unkernel.wasm` (Linux and BusyBox) | GPL-2.0-only | the page, and BusyBox in the image |
| unkernel logo (`web/unkernel.svg`) | MIT | the boot screen |
| [@wterm/dom](https://github.com/nicolo-ribaudo/wterm), @wterm/core | Apache-2.0 | the terminal |
| Debian libraries (glibc, libasound2, libdbus, libsystemd, libcap) | LGPL-2.1, GPL-2.0, MIT | the image |

If you host the page:

1. Serve `unkernel.wasm` and `micro-rustel.erofs` as separate files.
2. Link to the source of rustel and of this repo (AGPL-3.0 section 13).
3. Link to the source of `unkernel.wasm`, BusyBox and the Debian libraries.
