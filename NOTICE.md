# Third-party notices

This repository is licensed under AGPL-3.0-or-later. See [LICENSE](LICENSE).

## Components

| Component | Version | License | Role |
| --- | --- | --- | --- |
| [rustel](https://github.com/tzfm/rustel) | 0.1.10 (lean studio build) | AGPL-3.0-or-later | Pattern engine and terminal studio binary inside the guest rootfs |
| [unkernel](https://github.com/pithings/unkernel) JS SDK | 0.3.0-261202-b033dc7 | MIT | Browser and Node host runtime, 9p MemoryFs, Wisp networking, Web Audio sink |
| [unkernel.wasm](https://github.com/pithings/unkernel) | 0.3.0-261202-b033dc7 | GPL-2.0-only | Linux 7.3 kernel with the kwemu CPU, arch/wasm patches, BusyBox initramfs |
| BusyBox (from the unkernel base) | as shipped in unkernel.wasm | GPL-2.0-only | Shell and core utilities copied into the built EROFS image |
| [@wterm/dom](https://github.com/nicolo-ribaudo/wterm) and @wterm/core | 0.5.10 | Apache-2.0 | Browser terminal renderer and Wasm VT parser |
| Debian arm64 runtime libraries | Debian bookworm/trixie | LGPL-2.1, GPL-2.0, MIT | glibc, libm, libgcc_s, libasound2, libdbus, libsystemd, libcap copied into the built EROFS image |

## Distribution notes

When hosting the built page publicly:

1. Keep `unkernel.wasm` and `micro-rustel.erofs` as separate files. Executing the `rustel` user-space ELF over standard Linux syscalls relies on the Linux syscall exception.
2. Provide Corresponding Source access for `rustel` and this frontend under AGPL-3.0 section 13.
3. Provide Corresponding Source access and notices for `unkernel.wasm`, BusyBox, and the LGPL and GPL runtime libraries packaged into `micro-rustel.erofs`.
