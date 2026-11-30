## Foldback Server v0.6.2 — Staged application updates

- When a future update requires an intermediate release, the producer panel offers the next required step. Each installation completes its health check before the next step is offered.
- The appliance updater enforces prerequisite versions for GitHub and offline packages. This release can be installed directly from v0.4.4.

On an existing appliance, open **Updates → Check for updates → Install update** outside service time. A direct v0.4.4 upgrade and rollback were tested in a disposable appliance VM.

For a fresh installation, download the Debian 13 amd64 ISO and verify it with **ISO-SHA256SUMS**. The ISO retains BIOS, UEFI and Secure Boot support. The matching source and build archives are included.
