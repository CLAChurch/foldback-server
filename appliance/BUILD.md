# Building and sharing the appliance

Build in an isolated **Debian 13 (trixie) amd64 VM**, as root, with at least
4 GB RAM, 40 GB free disk, and internet access. Building modifies that VM and
downloads signed Debian packages and corresponding sources; it does not write
to campus disks. Hardware acceleration is helpful but not required.

Mount this source checkout read-only at `/source`, and an empty output directory
at `/out`, or set `FOLDBACK_SOURCE` and `FOLDBACK_OUTPUT` to equivalent absolute
paths. Enable signed Debian source repositories alongside the binary
repositories in the VM so the build can download matching Linux kernel sources.
Then run:

```sh
bash /source/appliance/build-in-vm.sh
```

The build uses Debian live-build, `trixie`, `trixie-updates`, and
`trixie-security`, **main only**, with package signature verification enabled.
No proprietary firmware or non-free packages are requested. All runtime
dependencies, including the kernel, Node, network tools, and minimal X/Chromium
renderer, are inside the resulting squashfs. Installation copies that filesystem
offline, creates fresh disk UUIDs, and installs both BIOS and UEFI bootloaders.
UEFI Secure Boot uses Debian’s signed shim, GRUB and kernel. The installer writes
the signed loaders to the new disk’s EFI system partition, including the standard
x86-64 fallback path. Legacy BIOS boot remains available. Firmware must trust
the Microsoft third-party UEFI CA used by Debian’s shim.

Live-build generates separate matching Debian-source and build-configuration
archives after the binary ISO. The wrapper also adds the full unsigned Linux
kernel source corresponding to the signed kernel; signing-wrapper sources alone
are insufficient. A finalization step sets a five-second BIOS/UEFI boot-menu
timeout and updates the internal payload checksums while replaying the hybrid
boot metadata.
The build also emits the complete app/appliance source archive, package list,
MIT licence, third-party notice, USB instructions, and SHA256 checksums. Keep and
share those files together. The ISO itself is an aggregate with individual
package licences, not a relicensing of Debian/Linux/Chromium under MIT.

The app is checked under Debian's own security-maintained Node 20.19 package
during the chroot build. The build stops if the app or disk-safety tests fail.
`/opt/foldback/APPLIANCE-TEST-RESULTS.txt` records those results in the image;
`/opt/foldback/DEBIAN-PACKAGES.tsv` records installed binary/source versions.

Builds use the current stable/security archive contents, so a later rebuild may
contain newer security fixes. Keep the emitted package/source manifests with
each release. To change the app, modify the source and rebuild a fresh VM/work
directory. Set `FOLDBACK_WORK` to an empty absolute directory to keep build state
separate from any previous build.

Release validation must include inspecting El Torito/MBR/EFI boot metadata,
booting the ISO in a VM, checking cancellation before disk writes, installing
to an empty virtual disk, removing the ISO, rebooting from that disk, and testing
the server and kiosk. VM checks do not establish HDMI/DisplayPort or Wi-Fi
compatibility with a particular HP/Lenovo device; those remain hardware tests.

The automated host-side test is `appliance/test-vm.py <iso>`, with `QEMU_DIR`
pointing to a QEMU installation (containing `bin` and `share/qemu`) and optionally
`XORRISO` pointing to xorriso. It creates new disposable QCOW2 files only and
never accepts a physical disk. It boots the ISO as a USB disk in BIOS and UEFI,
then uses an isolated serial console for an offline install. Validation results
are written to `artifacts/release/VM-VALIDATION.txt`.
Pass `--kvm` on a Linux host with access to `/dev/kvm` to speed up validation.
Pass `--version VERSION` to require the installed app to report that version.
For a release ISO, also pass `--secure-boot-code` and `--secure-boot-vars`
with the matching Microsoft-enrolled OVMF files from Debian’s `ovmf` package
(`OVMF_CODE_4M.ms.fd` and `OVMF_VARS_4M.ms.fd`). The test checks that the
kernel reports Secure Boot enabled on both the USB and installed disk.
After all checks pass, the validator records the installed version and tested ISO
checksum for release packaging. See [the release process](../docs/UPDATES.md#maintainer-release-process).
