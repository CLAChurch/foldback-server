Development preview of Foldback Server. See the README and changelog for implemented features and limits.

This release adds optional ProPresenter video timing. Check **Video** on a running-order item, choose the matching clip from a ProPresenter media playlist, and Foldback will use its playback position. If the clip stops matching or the connection drops, timing returns to the item's original Planning Center Live start and planned duration.

The producer menu now opens separate pages for **Service preview**, **Campus setup**, **Connections**, **Updates**, and **Password**. **Updates** always shows the installed version and a button to check for a newer application package.

Select a service type, plan and specific service time. The server follows PCO item advances, skips and backtracking; refreshes running-order edits, per-service lengths and names; preserves original starts through restarts; and marks last-known data stale while reconnecting. It never advances or writes a PCO service.

**Campus validation remains required.** The ProPresenter video connector uses the presentation layer and a producer-confirmed clip link. Automated checks and browser testing use invented API fixtures.

**Updating an existing server.** Use the release tag with `sudo foldback-update --install TAG`. The offline update uses `foldback-update`, `update.json`, the versioned update archive and `SHA256SUMS`. Existing 0.2.0 installations need the one-time bootstrap in the [update guide](https://github.com/CLAChurch/foldback-server/blob/main/docs/UPDATES.md).

[Corporate Codex Markdown handoff](https://github.com/CLAChurch/foldback-server/blob/main/docs/CORPORATE-HANDOFF.md)

**Fresh USB installation.** Download the versioned `-debian13-amd64.iso` and `ISO-SHA256SUMS`. Verify the ISO checksum and follow `USB-INSTRUCTIONS.txt`. Preserve the matching sources, checksums and notices when redistributing the image.
