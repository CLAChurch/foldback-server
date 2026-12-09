# Updates, backups and recovery

Foldback Server application updates come from versioned GitHub releases. Install them outside service time because they briefly stop the server and direct display. Installation requires an operator action.

The default upstream is `CLAChurch/foldback-server`. Future stable updates can be installed with `sudo foldback-update --install latest`. Forks can supply their own `--repository OWNER/NAME`; that choice is saved after a successful online update. Public releases need no GitHub account or token on a campus server.

## Install the updater once on the 0.2.0 appliance

New image builds include `/usr/local/bin/foldback-update`. The historical 0.2.0 ISO predates it. On that appliance, log in locally as `campus-admin` and download the update assets from the **same** release. Use the v0.6.0 final alpha as the current example. [v0.6.0 release assets](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.0)

- `foldback-update`
- `update.json` and `SHA256SUMS`
- `foldback-server-VERSION-update.tar.gz`
- `CORPORATE-HANDOFF.md` and `PCO-LIVE.md`, which are listed in the update checksum file

Use a USB if the appliance is offline. In the directory containing those files:

```sh
sha256sum --check SHA256SUMS
sudo install -o root -g root -m 0755 foldback-update /usr/local/bin/foldback-update
sudo foldback-update --archive ./foldback-server-0.6.0-update.tar.gz --manifest ./update.json
```

Replace the archive version for later releases. Verify checksums before installing the root-level updater. Checksums detect corruption; obtain the package and checksum file from the intended trusted repository/release. They are not an independent signing system.

Pair the appliance and create its control-panel password before updating. The updater expects the standard Debian appliance layout and local `/var/lib/foldback` storage, not a custom data mount or a development machine. It does not install Debian or Node packages.

## Check and install future versions

Foldback checks for application updates daily at 2 a.m. on the campus clock (UTC−7 year-round). A blue dot beside **Updates** in the producer menu indicates an available package. Open **Updates** to read its changelog or use **Check for updates** to check on demand. An appliance with browser installation enabled shows **Install update**. The server and stage display briefly restart during installation. During an active Planning Center gathering or local takeover, update checks remain available. Browser installation requires **Maintenance override…** and explicit confirmation for that gathering. The appliance checks again just before restarting, so a gathering that starts while an update is preparing can stop the install. Sign in again to see the result on the Updates page.

The browser sends an authenticated request to the same verified appliance updater used from the console. It can install newer published packages from the official Foldback Server repository. The console remains available for offline updates, forks, and recovery. Schedule console updates outside service time. Browser installation is available starting with v0.4.4. An appliance on an older release needs one console update to install the browser update helper. For a failed browser installation, the helper's log is in `journalctl -u foldback-web-update.service`.

```sh
sudo foldback-update --repository CLAChurch/foldback-server --check
sudo foldback-update --repository CLAChurch/foldback-server --install v0.6.0
```

`--check` uses GitHub's latest stable release. If only prereleases exist, GitHub may return HTTP 404. Choose an explicit published tag for a development prerelease. Once a stable release exists, `--install latest` selects it. Read its release notes before running that command.

When a release requires an intermediate app update, the producer panel offers the next required release. After it installs and Foldback restarts, sign in and check again. Each update gets its own health check and rollback point. If you use the console or an offline package, the updater reports which release to install first. Offline staged packages use `--manifest ./update-v2.json`. Debian and Node prerequisites are handled separately through Debian maintenance.

The updater downloads the manifest and archive over HTTPS, validates SHA256 and archive paths, checks Node.js and data-schema compatibility, and runs syntax checks/application tests as `foldback`, not root. It stops writers before taking a private backup, installs only the application and an allowlist of appliance helpers/units, then checks the running version through `/api/health`. A failed health check restores the old application, helper files and pre-update data. The updater does not modify `/etc/foldback/server.env`, TLS keys, network connections, passwords or Planning Center credentials.

Sessions live in memory, so producers sign in again after a restart. Saved settings and original sample live-start timestamps survive. PCO Live polling resumes the persisted service-time selection and reads the original item start again after restart.

## Rollback and interruption recovery

```sh
sudo foldback-update --rollback
```

Normal rollback retains current campus data, including settings changes and refreshed PCO tokens. It refuses to run if the previous code cannot read the current data schema. To deliberately restore the pre-update data snapshot instead:

```sh
sudo foldback-update --rollback --restore-state
```

This discards data changes since that snapshot, including credential changes. Restored provider refresh tokens may need reconnecting if the provider already rotated/revoked them. Rollback supports the most recent successful update, not an unlimited interactive version history.

If an update was interrupted after switching began, run:

```sh
sudo foldback-update --recover
sudo systemctl status foldback.service
```

Recovery uses the private transaction journal to restore the previous code and snapshot; interrupted manual rollback keeps its selected data-retention behavior. Recovery is manual after power loss. A failure before switching leaves the old installation in place. Keep the backup directory until recovery succeeds.

## Layout and private backups

| Location | Purpose |
| --- | --- |
| `/opt/foldback` | Original image application; retained for initial rollback |
| `/opt/foldback-releases/` | Root-owned installed release directories |
| `/opt/foldback-current` | Atomic symlink used after the first update |
| `/etc/systemd/system/foldback.service.d/10-release.conf` | Service override pointing at the selected release |
| `/var/lib/foldback` | Live campus state, mode 0700 |
| `/var/lib/foldback-updater` | Root-only snapshots, transaction and rollback records |
| `/etc/foldback` | Campus environment and TLS identity; untouched by updates |

For a separate disaster-recovery backup, stop the server while copying its data and configuration:

```sh
sudo systemctl stop foldback.service
sudo sh -c 'umask 077; tar -C / -czf /root/foldback-private-backup.tar.gz var/lib/foldback etc/foldback'
sudo systemctl start foldback.service
```

Transfer that archive to private storage. It contains credentials and private keys; never attach it to GitHub. Restore to the same appliance layout with the `foldback` account and original ownership/permissions. Use a code version compatible with the saved schema. Old release directories and snapshots are retained; inspect space usage and retain any active release and rollback target when cleaning up.

## Debian maintenance

Application updates do not upgrade the OS, kernel, Node.js or Chromium. In a separate maintenance window:

```sh
sudo apt update
sudo apt upgrade
```

Review package changes and reboot when required. The image disables automatic package timers to avoid unplanned service-time changes.

## Maintainer release process

1. Update `package.json`, `CHANGELOG.md`, and any compatibility metadata. Run `npm test` and `python3 -m unittest discover -s appliance/tests -v`.
2. Commit the exact release source. `python3 tools/build-update.py` rejects a dirty tree; `--allow-dirty` is for local testing only.
3. Push a matching `vVERSION` tag. The workflow reruns tests, checks tag/version agreement and attaches the app-update assets to a **draft** prerelease.
4. Build the USB installer from a clean checkout of that exact tag using [BUILD.md](../appliance/BUILD.md). Run the BIOS/UEFI offline-install checks with the expected app version. On the validation host, run these commands from the repository root, with `version` set to the app version without its leading `v` and `build_dir` set to the completed VM output directory.

   ```sh
   release_dir="$PWD/artifacts/iso-release-v$version"
   python3 appliance/test-vm.py "$build_dir/foldback-server-$version-debian13-amd64.iso" --version "$version" \
     --secure-boot-code /usr/share/OVMF/OVMF_CODE_4M.ms.fd \
     --secure-boot-vars /usr/share/OVMF/OVMF_VARS_4M.ms.fd
   python3 tools/prepare-iso-release.py "$build_dir" \
     --validation artifacts/release --version "$version" --output "$release_dir"
   (cd "$release_dir" && sha256sum --check ISO-SHA256SUMS)
   ```

5. Attach the contents of that directory to the corresponding draft. Confirm all assets finished uploading, including the ISO, both checksum files, the app update, and all matching sources, then publish the prerelease.

   ```sh
   gh release upload "v$version" "$release_dir"/* --repo CLAChurch/foldback-server
   gh release view "v$version" --repo CLAChurch/foldback-server --json isDraft,assets
   gh release edit "v$version" --repo CLAChurch/foldback-server --draft=false
   ```

6. Test an offline update on the Debian appliance, state retention, startup-failure restoration, and rollback. Test physical campus hardware and integrations before promoting to stable.

### Releases that require an intermediate app update

First publish the intermediate release with the dependency-aware updater in an ordinary format 1 package. In a later release that depends on it, set `foldback.minimumInstalledVersion` in `package.json` to the intermediate release’s numeric version, such as `"0.7.0"`. The builder emits `update-v2.json` for the dependent release. Publish only that manifest for the dependent update so older panels continue to offer the intermediate release. Keep the minimum version on subsequent releases for as long as they depend on the same intermediate step.

Keep the required releases and their update assets available. Test that the panel recommends the intermediate release on an older appliance, that a direct install is refused, and that the dependent update becomes available after the intermediate restart. If the release raises the Node.js minimum, set `foldback.minimumNode` to the full version required. Arrange any Debian or Node package changes before installing the app update.

Each GitHub release asset must be smaller than 2 GiB. The preparation tool splits the Debian source archive and includes all parts, `ISO-SHA256SUMS` and `SOURCE-PARTS.txt`. Rejoin and verify before using the source archive. Never commit ISO files, VM disks, generated campus state or private backups to Git.
