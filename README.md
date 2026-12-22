# Foldback Server

A self-hosted stage display and password-protected control panel for churches. One small Linux server runs at each campus, serving the local network and an optional directly connected TV. The display follows a fixed, readable 1920 × 1080 layout with Now, Next, notes, and four service clocks.

**Current app prerelease is v0.6.9.** It adds a ProPresenter playlist browser for linking slides to Planning Center cues. The remaining work before beta is to run the release through a full gathering on campus hardware.

[Releases and downloads](https://github.com/CLAChurch/foldback-server/releases) · [Update and rollback guide](docs/UPDATES.md) · [Roadmap](docs/NEXT.md) · [Corporate Codex handoff](docs/CORPORATE-HANDOFF.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

![Stage display following invented PCO records after reconnecting](docs/images/pco-live-preview.jpg)

*Browser verification with invented PCO records; the video estimate holds at zero until PCO advances.*

## Features and status

| Capability | Status |
| --- | --- |
| Passworded producer panel and read-only stage display | Implemented |
| Now/Next, people/notes, countdown, end-on-time and projected finish | Implemented for sample and selected PCO services |
| Independent display updates and timing after closing the panel | Implemented |
| Durable campus settings, item starts and video overrides | Implemented |
| Per-install Planning Center OAuth/token setup and Services access test | Campus personal access token read a plan on v0.4.4. OAuth account validation pending. |
| Real plan/time selection, assignments and PCO Live polling | Campus plan read confirmed on v0.4.4. Verify gathering selection, assignments and Live timing on v0.6.0. |
| ProPresenter playback telemetry | Campus connection worked on an earlier build. Verify the intended file with the v0.6.0 presentation playlist picker. |
| Grass Valley T2 playback telemetry | AMP integration tested with a simulated device. Campus hardware validation pending. |
| Direct TV kiosk and ProPresenter routing | Campus direct-monitor output worked. ProPresenter webview routing still needs validation. |
| Debian 13 amd64 offline USB install, BIOS and UEFI | USB ISO installation confirmed on the campus appliance. The v0.6.1 USB and installed disk booted in BIOS, UEFI and Secure Boot VMs. |
| Ethernet and local Wi-Fi configuration | Included; chipset compatibility must be tested |
| Browser updates, private backups and rollback | Direct v0.4.4 to v0.6.2 update and rollback verified in a VM. Campus verification is pending. |

The server works independently of the Mac or Windows machine running ProPresenter. Rendering `/display` inside an actual ProPresenter stage output still needs testing on both platforms.

## Releases

The v0.6.9 prerelease provides an app update for existing appliances. For a fresh installation, use the v0.6.2 Debian 13 amd64 ISO and then install the v0.6.9 update. The v0.5.1–v0.5.9 tags mark source milestones. The historical 0.2.0 installer is archived with the 0.3.0 release. [v0.6.9 app update](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.9) · [v0.6.2 installer](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.2) · [Update and bootstrap instructions](docs/UPDATES.md)

The tag workflow stages the application update in a GitHub draft. For releases that include an installer, maintainers validate the matching ISO and attach it with sources, checksums and notices before publishing.

## Install on a mini PC

Download an ISO and its matching `ISO-SHA256SUMS` from the releases page, verify the checksum, then follow the [USB instructions](appliance/USB-INSTRUCTIONS.txt). The image includes Debian Stable main, the kernel, networking tools, and all runtime dependencies. Use an x86-64 Intel/AMD PC; 4 GB RAM, 16 GB internal storage and an 8 GB USB are recommended starting points, pending physical testing. Installation erases the selected target disk after confirmation. No full desktop is installed; a minimal X/Chromium renderer starts for direct-TV mode. Disk installation requires an explicit disk-specific erase confirmation. Installation does not require an internet download.

The server starts automatically with a unique campus hostname and TLS identity. Use the on-screen pairing code to create its control-panel password. Wi-Fi is configured locally with `sudo nmtui`; hardware requiring proprietary firmware is outside this main-only image. See [build and redistribution notes](appliance/BUILD.md) for the matching source archives and licences.

## Run from source

Requires Node.js 20.19 or newer and npm. Python 3.11+ is needed for appliance tooling/tests, not the standalone web app. The appliance uses Debian's security-maintained Node package and tests the application under it during the image build. There are no npm runtime dependencies or build step.

```sh
git clone https://github.com/CLAChurch/foldback-server.git
cd foldback-server
npm start
```

Open <http://localhost:3210/admin>. On first startup, enter the pairing code printed in the server console (also shown on the loopback TV display), then create a password of at least 12 characters. There is no default password.

Open <http://localhost:3210/display> for the TV view. Load the sample service in the control panel to exercise the clocks and video flags. All sample actions are labelled and cannot operate a real PCO plan.

After creating a campus password, setup opens the Planning Center section. Connect your church or choose **Connect later**. You can change the connection later in **Connections**. New installations contain no church credentials or preselected service type; existing campus settings are preserved.

Starting in v0.6.1, **Choose a service to follow** groups service types by their Planning Center folder path, including nested campus folders. Pick the service type, then the plan and service time.

For access from other computers on the campus LAN:

```sh
HOST=0.0.0.0 npm start
```

Use the server's actual LAN address in place of `localhost` on those devices. Both Ethernet and Wi-Fi IP connections work at the app level. The operating system must establish the network connection; this version does not configure wireless interfaces.

For encrypted LAN access, supply a certificate and key trusted by the campus devices:

```sh
FOLDBACK_TLS_CERT=/path/to/certificate.pem FOLDBACK_TLS_KEY=/path/to/key.pem HOST=0.0.0.0 npm start
```

Without these settings, development access uses HTTP. Direct HTTPS mode sets Secure session cookies. No proxy headers are trusted.

## Updates and backups

On an appliance with the updater installed:

```sh
sudo foldback-update --repository CLAChurch/foldback-server --check
sudo foldback-update --repository CLAChurch/foldback-server --install v0.6.9
sudo foldback-update --rollback
```

`--check` reports the latest published stable release. Development prereleases require an explicit tag. Commands shown here need the corresponding release to be published first. Foldback checks for application updates daily at 2 a.m. on the campus clock and shows a blue dot beside **Updates** when a package is available. Review the changelog there before installing. Installation requires a producer or console operator and briefly restarts the server and local display. Install outside service time and sign back in afterward.

The updater validates checksums and package paths, checks Node/data-schema compatibility, runs application tests as the unprivileged service user, takes a private snapshot, switches code and checks server health. Failed startup restores the old code and snapshot. A normal manual rollback retains current campus settings and tokens; `--rollback --restore-state` deliberately restores the older snapshot instead. Backups contain secrets and stay on the appliance. Debian OS/security updates remain a separate maintenance step.

See [UPDATES.md](docs/UPDATES.md) for first-time setup on the 0.2.0 image, offline packages, recovery after interruption, backups, and creating releases.

Secure Boot support starts with the v0.6.1 installer for new installations. The producer-panel app update does not replace the bootloader on an existing appliance.

## What persists

`data/state.json` stores a salted scrypt password hash, campus settings, Planning Center credentials/tokens when configured, selected sample service, its original UTC live start, and item overrides. State changes use an atomic rename and file/directory fsync. The directory is mode 0700 and the file mode 0600. Credentials are protected by filesystem permissions, not encrypted at rest; keep backups private. Damaged state causes startup to fail instead of silently discarding a service.

Sessions expire after 12 hours, are held in memory, and require a new login after a server restart. Changing the password revokes all other sessions. Logging out or closing the control panel does not stop the server or TV view.

Environment variables: `PORT` (3210), `HOST` (127.0.0.1), `FOLDBACK_DATA_DIR` (project `data/`), `FOLDBACK_TLS_CERT`, `FOLDBACK_TLS_KEY`. The appliance also uses `FOLDBACK_CA_CERT`, `FOLDBACK_APPLIANCE=1`, and `FOLDBACK_DISPLAY_PORT=3211` for a separate, restricted loopback TV listener. That listener serves display assets/events and pairing only; admin routes are unavailable there. Planning Center secrets stay out of source control, logs, API responses, and browser display state.

## Planning Center connection setup

Use HTTPS for credential entry from another computer. Plain HTTP credential setup is only accepted from the server's own loopback address and a loopback hostname. No reverse-proxy TLS headers are trusted in this version.

**OAuth sign-in** is the default and the path for an app distributed to multiple churches. For this self-hosted implementation, each installation supplies its own registered OAuth application's Application ID and Secret. Register the exact callback URL shown in setup, then save the details and choose **Sign in with Planning Center**. The browser visits Planning Center; the app requests only the `services` scope and uses PKCE, state validation, an initiating-session check, and a separate short-lived browser-binding cookie. Tokens are stored server-side and refreshed when needed for a connection test. There is no shared developer secret bundled into the app or installer.

**Personal token · own church only** is available for an internal integration in a single Planning Center organization, with credentials belonging to that church. Enter that account's token Application ID and Secret, plus a contact email for API identification. This is not the sign-in method for a published multi-church integration.

Credentials inherit the Planning Center user's permissions. The connection test reads only `/services/v2` to verify Services access and display the organization's name. Select a service separately to test its item timing and assignments. OAuth uses Planning Center's token endpoints.

Leave both credential fields blank when saving an unchanged connection. Enter both to replace it. **Remove saved connection** clears this installation's stored credentials/tokens without revoking another campus's access. To revoke provider access, use Planning Center's developer settings.

See [Planning Center's authentication guidance](https://api.planningcenteronline.com/docs/overview/authentication). Actual OAuth registration still needs a campus test. The personal access token test on v0.4.4 confirmed access to a campus plan.

## Follow a Planning Center service

1. Connect your church in **Connections** and choose **Test connection**. OAuth uses the Services scope; each self-hosted installation supplies its own app registration. An internal single-church integration can use a personal token.
2. In **Choose a service to follow**, select the service type, plan and **specific service time**, then choose **Follow PCO Live**. Recent/upcoming plans are listed by default; optionally include the past year. Rehearsals and other times are not service choices.
3. Advance items, skip, backtrack and edit the running order **in Planning Center**. Normal synchronization reads Services. An explicitly armed slide advance can send a Next Item command. **Stop following** stops local synchronization without changing PCO and allows switching to the sample.

Live is polled about every two seconds; running-order, time and assignment snapshots refresh about every ten seconds. Timing uses the selected service's ItemTime length and original `live_start_at`. Scheduled pre-service items appear before in-service items. Headers, post-service items and items excluded from that service time are omitted. Edits and reorders preserve the active start and video flags; a genuine retake uses PCO's new start. Missing starts are never invented.

Direct Person assignments resolve from Services people. A TeamPosition resolves against that team and exact position name in the selected plan's scheduled roster, excluding declined times. Multiple matching scheduled people are listed rather than guessed. The selected Person-note field provides optional fallback; restricted roster access produces a producer warning. Only the selected Person-note category and resolved names enter display state, not unrelated staff notes or raw roster records.

The server continues polling after logout or closing the producer tab, and resumes the saved selection after restart. Waiting, non-service-item, other-service-time and completed states are explicit. During a network/permission failure it retains the last known item, keeps elapsed timing, marks data stale and backs off before retrying. Rate-limit headers pace requests and `Retry-After` blocks early retries. API pagination is bounded and cannot redirect credentials to another host. The integration uses Services API version `2018-11-01`.

The implementation is covered by invented API fixtures and browser checks. Actual church-account permissions, Live response shapes and position scheduling must still be verified in a non-production gathering before pilot deployment. See [the PCO operating/validation guide](docs/PCO-LIVE.md).

## Pre-service check

Open **Service preview → Pre-service check** to confirm the selected gathering, first cue time, last successful Planning Center sync, stage display connections, and video items that still need a link. Open or reload `/display` on each stage screen to see it listed as connected.

While waiting for the selected gathering, the stage display and preview count down to the first included pre-service cue. It is scheduled before the service start by the total included pre-service duration. If the gathering has no included pre-service cues, the timer uses the scheduled service start. The timer holds at zero until PCO Live supplies the current item and its start.

## Local takeover and timer diagnostics

When PCO Live misses a cue, choose **Service preview → Local takeover → Take over and advance** to start the next item on the stage display. Use **Take local control** during a sync outage to keep the current cue when taking over. Use **Previous item** or **Next item** to move through the cached order. Preview the current PCO item and timer before returning to Live. **Timer diagnostics** shows the timer source, playback fallback reasons, projected finish variance, and end-on-time inputs.

**Tools** shows Planning Center sync and ProPresenter and Grass Valley T2 playback status. Use **Check connection** to test a configured integration. The recent activity log includes connection tests, timing interruptions, slide control, update status and server events. The latest 200 entries stay on the server across restarts and can be downloaded from the producer panel.

**To end on time** uses the scheduled service start plus the planned lengths of the included service items. It reserves time for the rest of the order. Pre-service items budget against the scheduled start, and a main service item started early uses its budget from that start.

## Rehearse the running order

Open **Rehearsal** in the producer menu. Choose **Load selected gathering** to copy the currently selected order, or **Try sample** to practice without a PCO plan. Step through the cues, review saved video and slide links, and test stage messages and text overflow. Video timers use planned durations in rehearsal. Rehearsal state belongs to the current browser tab and clears when it is reloaded.

## Link ProPresenter slides

**Slide linking** appears in the producer menu after you select a Planning Center gathering and save the ProPresenter connection. Choose a PCO item, then use **Browse playlists** to select a presentation playlist and presentation. Select **Load slides**, choose the slide, and select **Save slide link**. You can also load the presentation currently selected in ProPresenter. **Link active slide** captures the slide currently on the presentation layer. If the catalog omits a slide ID, put the selected slide on the presentation layer so Foldback can verify it. The running-order table shows which items have links.

- **PCO Live control** leaves all advancement to the producer. Existing links can still start a local Foldback timer when their PCO item is current.
- **Hybrid control** lets the producer run the order in PCO Live and assign slide-driven transitions at selected points.
- **ProPresenter control** requires a link for every included pre-service and service item. The slide operator can advance each subsequent item once the gathering is live. If the order changes and leaves an item unlinked, Foldback returns to PCO Live control.

Start the gathering in PCO Live, then explicitly arm Hybrid or ProPresenter control. A newly activated linked slide can advance the exact next included item after Foldback verifies the gathering, the current and next PCO cues, and Live control permission. The selected gathering’s scheduled start gates slide triggers. Foldback can catch a new cue within three seconds after start if it saw a different slide within the three seconds before start. A slide held from rehearsal stays the baseline. Choose **Return to PCO Live control** to stop slide-driven advancement. Foldback also disarms if an advance cannot be confirmed. Tests use simulated PCO and ProPresenter responses.

## Connect ProPresenter video timing

1. On the ProPresenter computer, open **Settings → Network**, enable **Network**, and note its private IPv4 address and HTTP API port.
2. In Foldback, open **Connections → ProPresenter playback**, enter that address and port, choose **Save connection**, then **Test connection**.
3. Flag the matching running-order item as **Video** and select **ProPresenter**. In the clip picker, choose **Presentation playlists** as the source, then pick a named **Library**, **Playlist** and **Item**. A library shows playlists that reference at least one of its presentations. Use **All libraries** for playlists that contain only videos or other media, or switch the source to **Media Bin** to browse its own playlists. Select **Link selected video** to save the clip. For a clip attached to a slide, play it on the presentation layer and use **Link playing video**.

When the linked clip is playing or paused during that item, the display uses the clip's duration and transport position for **Video remaining**. If the clip is unavailable, unrelated or ambiguous, **Video estimate** resumes from the item's original Planning Center Live start and planned duration. **Estimate only** remains available for external players. The connection reads playback even when the producer panel is closed, and it works with either direct TV output or ProPresenter display routing. [Renewed Vision network setup](https://support.renewedvision.com/hc/en-us/articles/6024791423763-Connecting-to-ProPresenter-Control) · [ProPresenter API](https://openapi.propresenter.com/)

To check a saved link while another running-order item is current, play the intended clip in ProPresenter and click **Test timing** on the linked item. Foldback reads the matching clip and its remaining time without advancing the running order.

During the selected gathering’s scheduled pre-service block, Foldback can display **Video remaining** for a uniquely linked ProPresenter clip on a PCO pre-service item while PCO Live is waiting. The scheduled countdown is the fallback. Video playback does not advance the PCO running order.

Edits to the current PCO cue’s start time or planned duration update its fallback estimate. A fresh timing reading from the matching video continues to drive **Video remaining** through the edit.

## Connect Grass Valley T2 video timing

1. On the T2, set the playback channel to **AMP** and put it in **Remote** mode. Enable **local operations while being remote controlled** so the T2 operator can still load and play clips.
2. In Foldback, open **Connections → Grass Valley T2 playback**. Enter the T2 private IPv4 address, choose the AMP player channel shown in its manual, and set the nominal timecode frame count. Save and test the connection. Foldback connects to TCP port 3811.
3. Load a single clip on the T2. Mark the corresponding running-order item as **Video**, choose **Grass Valley T2**, and select **Link loaded T2 clip**.

The countdown reads the T2 clip ID, transport status, and timecode over AMP. It follows the linked clip and returns to the running-order estimate if usable timing is unavailable. T2 timing has been tested against a simulated AMP device. Hardware and firmware compatibility still need a check on your T2. [Grass Valley AMP Remote Control manual](https://wwwapps.grassvalley.com/docs/Manuals/iddr/t2/T2_UsersManual_AMP_E_0111_2011.pdf)

## Current behavior

To send a note to the stage, open **Service preview → Stage message**. Enter a message and click **Show on stage**. The message overlays NOW while NEXT and the clocks keep running. **Manual** is the default. Choose **Till next item**, **1 min**, **2 min**, or **5 min** for automatic clearing. **Clear** removes the message at any time.

- Landscape stage view at a fixed 1920 × 1080 reference, scaled as one canvas; locally bundled Atkinson Hyperlegible Next font under the SIL Open Font License.
- Now/Next descriptions and names, fixed clock columns, item overrun flash strictly above 10%, steady end-on-time overrun, and moving projected finish.
- Video estimates use the original live start and hold at zero. Matched ProPresenter playback follows pause and seek and holds at zero while the transport reports the matched clip at its end.
- Preview highlights text overflow; it never scrolls stage content or automatically shrinks typography.
- The display receives updates independently through a read-only event stream. On server connection loss, it retains the last state, continues elapsed timing, and shows a warning. On reconnect it synchronizes with the persisted server state.
- BC Pacific time is explicitly UTC−7 year-round, independent of the browser or host's timezone. Internal timestamps remain UTC.
- On the appliance, saved output mode and connector selection are applied by a separate system service. Direct mode starts the TV renderer; ProPresenter mode stops it while the server stays available. The unprivileged web server does not execute root commands. Network preference is saved; actual Ethernet/Wi-Fi connection configuration uses the local Linux console.

## Development and verification

```sh
npm test
python3 -m unittest discover -s appliance/tests -v
python3 tools/build-update.py --allow-dirty
```

The last command creates a local test package under ignored `artifacts/update/`. Published releases must be built from committed source without `--allow-dirty`. No dependency download or frontend compilation is required.

Tests cover the brief's clock examples, video loss/reconnection and ambiguous identity, independent person resolution, durable starts/overrides, control-panel authentication, origin rejection, login throttling, session revocation, and independent display event updates. Planning Center checks cover optional setup, credential privacy, PKCE/callback binding/replay rejection, permission failures, durable refresh-token rotation, read-only catalog/selection endpoints, per-service timing, roster resolution, skips/backtracking, edits, outages, rate limits, restart and background polling. Tests use isolated temporary data directories and fake provider responses.

See [project decisions](docs/DECISIONS.md) and [integration and appliance work](docs/NEXT.md) for the remaining production work and required hardware checks.

## Project structure

| Path | Purpose |
| --- | --- |
| `src/` | HTTP server, authentication, Planning Center setup, persistent state and timing model |
| `public/` | Producer UI, stage display and bundled font |
| `test/` | Node application/integration tests using fake provider responses |
| `appliance/` | Debian image recipe, offline installer, systemd services and hardware helpers |
| `appliance/tests/` | Disk-safety and update/recovery tests |
| `tools/build-update.py` | Application update archive and manifest builder |
| `docs/` | Decisions, integration roadmap and operations guide |
| `.github/workflows/` | CI and version-tag update releases |

Contributions are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Keep credentials, campus backups and generated VM disks out of Git and issue attachments. Please use [the security reporting guidance](SECURITY.md) for vulnerabilities.

## Licence

The original app and appliance scripts are MIT licensed; see [LICENSE](LICENSE). Debian/Linux/Chromium packages retain their individual licences, and the font retains SIL OFL 1.1. See [NOTICE](NOTICE). When sharing the release ISO, include its matching Debian source archive, app source archive, checksums, and notices. No church credentials, ProPresenter software, or Planning Center subscription are bundled.
