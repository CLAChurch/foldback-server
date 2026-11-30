## Foldback Server v0.6.1 — Secure Boot and Planning Center folders

- The producer’s **Choose a service to follow** picker groups service types by their Planning Center folder path. Choose the service type, then the plan and gathering time.
- The Debian 13 amd64 installer uses Debian’s signed boot chain for the USB and new disk installations. Legacy BIOS boot remains available. Secure Boot requires firmware that trusts the Microsoft third-party UEFI CA used by Debian’s shim.

Existing appliances can install the service-picker update from **Updates → Check for updates → Install update** outside service time. The app update leaves the existing EFI bootloader in place.

For a fresh installation, download the ISO and verify it with **ISO-SHA256SUMS**. The release includes the matching source and build archives.
