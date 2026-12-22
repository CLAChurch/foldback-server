# Changelog

## 0.6.9 — ProPresenter slide picker

- Browse ProPresenter presentation playlists and choose the presentation whose slides you want to link to Planning Center items.
- Load the active presentation’s slides when the focused presentation endpoint is unavailable and the active deck can be verified.

## 0.6.8 — Planned service finish

- Base **To end on time** on the selected PCO gathering’s scheduled start and the planned lengths of included service items.
- Budget pre-service items against the scheduled start and show the timer’s target in **Timer diagnostics**.

## 0.6.7 — Planning Center duration recovery

- Keep Planning Center Live in sync when an individual cue has an unusable duration.
- Reuse the last known length for the same cue and gathering or the base plan length when available. Identify cues with fallback durations in the producer panel.
- Show a dash on timers that depend on an unknown duration and retain the cue in the running order.

## 0.6.6 — Producer tools and timing fixes

- Add **Tools** with connection checks for Planning Center, ProPresenter, and Grass Valley T2, plus a downloadable log of recent activity.
- Add **Take over and advance** to start the next cached cue locally when Planning Center Live misses a transition.
- Keep recorded Live durations from replacing planned lengths for finished cues in the running order.
- Limit the pre-service **To end on time** clock to the scheduled start and show the scheduled finish and later planned time in **Timer diagnostics**.

## 0.6.5 — Slide control modes and update notices

- Add a **Slide linking** tab when a Planning Center gathering and ProPresenter connection are selected. Link catalog slides or the active slide to running-order items and review link coverage in one place.
- Choose **PCO Live control**, **Hybrid control**, or **ProPresenter control**. Full ProPresenter control requires links for every included item. A new linked slide can advance only the verified next item of the armed gathering.
- Check for application updates daily at 2 a.m. on the campus clock. A blue dot beside **Updates** indicates an available package. Review its changelog before choosing to install.

## 0.6.4 — ProPresenter cue setup and video timing

- Add a ProPresenter slide and PCO running-order item selector under **Arm for this gathering**.
- Separate saving slide links from confirming live advancement. Verify the selected slide on the presentation layer when ProPresenter cannot supply its ID in the slide list.
- Read slide lists returned in either of ProPresenter’s presentation response shapes and accept slide status with longer notes. When a playlist presentation is unavailable by ID, verify the active presentation matches before using its slide list.
- Accept valid ProPresenter playback lengths and positions in either supported representation. Timer diagnostics identify mismatched clip IDs and missing playback positions.
- Add **Test timing** to linked ProPresenter video items so producers can check the saved link while another item is current.
- Show the estimate hint beside an unlinked ProPresenter source and remove it once a clip is linked.
- Follow a uniquely linked pre-service video during the scheduled pre-service block while PCO Live is waiting.
- Keep matched video timing active when Planning Center edits the current cue’s start or planned duration.

## 0.6.3 — ProPresenter library picker

- Load named ProPresenter libraries and filter playlists by the presentations they reference.
- Refresh playlist choices in the picker and report unavailable catalogs while keeping the other source selectable.

## 0.6.2 — Staged application updates

- Offer the next required intermediate release in the producer panel when a future app update declares a prerequisite.
- Enforce prerequisite versions before installing from GitHub or offline. Each step has its own health check and rollback point.
- Keep this update compatible with the v0.4.4 updater for a direct upgrade.

## 0.6.1 — Secure Boot and Planning Center folders

- Group the producer’s Planning Center service-type picker by the folder hierarchy from Services.
- Use Debian’s signed shim, GRUB and kernel for Secure Boot on the x86-64 USB installer and new disk installations. Keep legacy BIOS boot available.

## 0.6.0 — Final alpha installer and app update

- Package pre-service checks, local takeover, timer diagnostics, slide links, armed PCO Live advancement, update protection, and rehearsal preview in one appliance release.
- Include the scheduled-start guard and first-cue buffer in the app update and the matching Debian 13 ISO.

## 0.5.9 — Buffered first ProPresenter cue

- Compare the first post-start slide with a recent pre-start observation so an armed gathering can catch a newly activated next cue at the scheduled start. Keep held rehearsal slides from advancing PCO.

## 0.5.8 — Slide cues wait for service time

- Ignore rehearsal slide changes before the selected gathering’s scheduled start. A slide already on screen at start time becomes the baseline for future cue changes.

## 0.5.7 — Rehearsal preview

- Give producers a separate rehearsal tab for stepping through a copy of the selected order, reviewing video and slide links, and testing stage messages and text overflow.

## 0.5.6 — In-service update protection

- Keep update checks available during a live gathering. Require explicit maintenance confirmation to install from the producer panel during Planning Center Live or local takeover.
- Recheck service state before the appliance updater stops Foldback.

## 0.5.5 — ProPresenter cues and PCO Live

- Start the current item’s local timer on its linked ProPresenter slide.
- Optionally arm one-step advancement when a new linked slide matches the confirmed next item in the selected PCO Live gathering.

## 0.5.4 — ProPresenter slide links

- Link the active ProPresenter presentation-layer slide to a running-order item for later cue-based timing.

## 0.5.3 — Timer diagnostics

- Show the active timer source, playback fallback reason, and projected finish variance in the producer panel.

## 0.5.2 — Local takeover

- Run the cached Planning Center order locally during an outage, then preview and confirm a return to PCO Live.

## 0.5.1 — Pre-service check and countdown

- Add a producer pre-service check for the selected gathering, first cue, last Planning Center sync, stage display connections, and video items that need a source or linked clip.
- Count down to the first included pre-service cue on the stage display and producer preview. Use the scheduled gathering start when there are no included pre-service cues.

## 0.5.0 — Stage messages and playback timing

- Add producer stage messages over the NOW section with manual clearing, next-item clearing, and 1-, 2-, or 5-minute expiry.
- Show pre-service Planning Center items scheduled for the selected gathering, and keep post-service items out of the running order.
- Browse regular ProPresenter presentation playlists alongside Media Bin playlists and match presentation entries by their media ID.

- Add a read-only Grass Valley T2 AMP timer for linked clips, with fallback to the running-order timer.

## 0.4.4 — Install updates from the producer panel

- Install newly published app updates from the Updates page using the verified appliance updater.

## 0.4.3 — ProPresenter video timing and producer pages

- Give Service preview, Campus setup, Connections, Updates and Password their own producer pages, with menu access on desktop and mobile.

- Add optional read-only ProPresenter video timing. Producers can link a presentation-layer clip to a video item and use its playback position for the stage countdown, with the original-start estimate available as a fallback.

## 0.4.2 — Planning Center countdown fix

- Recover planned durations from the plan item and selected service offset when Planning Center returns a zero-filled item-time length. This corrects item remaining time, time available and projected finish while retaining intentional zero-length items.
- Add an authenticated **Check for updates** button to the control panel. It shows the installed version, the newest available app package and the appliance console command.

## 0.4.1 — PCO recovery fix

- Keep an already selected service eligible for automatic recovery after a manual Services connection test fails during an outage. New selections still require successful verification, and changing credentials/organization still invalidates the old selection.
- Add a regression check for the diagnostic/recovery interaction and update the downloadable corporate handoff.

## 0.4.0 — PCO Live development preview

- Add authenticated service-type/plan/service-time catalogs and a control-panel picker with a saved selection and service-type default.
- Implement server-side read-only Live polling, per-service ItemTime durations/exclusions, original-start recovery, waiting/completion states and handling for skips, retakes and later edits.
- Resolve Person assignments and team positions against the selected gathering's roster; support the selected Person-note fallback without exposing unrelated staff notes or raw roster fields.
- Add bounded pagination, API version pinning, rate-header pacing, Retry-After handling, exponential retry, stale warnings and cancellation on shutdown.
- Continue synchronization after producer logout and restore it on restart. Keep sample controls separate and preserve video overrides/context through unrelated plan changes.
- Add integration/browser coverage, PCO operating guidance and a self-contained corporate Codex handoff.

The integration is implemented and tested against invented API records. Real church-account/campus validation and ProPresenter playback remain pending. The USB ISO remains version 0.2.0; this is an application update.

## 0.3.0 — Development preview

- Publish as **Foldback Server**, with installation, contribution, security, release and recovery documentation.
- Add manual GitHub/offline application updates with checksum and archive checks, compatibility validation, unprivileged application tests, private backups, atomic code selection and a health check.
- Add automatic restoration after failed startup, manual rollback retaining current settings, optional snapshot restoration and interrupted-transaction recovery.
- Add a versioned `/api/health` endpoint, updater transaction tests and CI/prerelease packaging workflows.
- Preserve per-installation settings, passwords, Planning Center credentials and TLS identity across app updates.

This release does not implement real PCO Live synchronization or ProPresenter playback. The existing 0.2.0 ISO remains a separate download; no newly validated 0.3.0 ISO is implied.

## 0.2.0 — Initial appliance preview

- Add the Debian 13 amd64 offline USB installer, BIOS/UEFI boot paths, local console setup, unique hostname/TLS identity, automatic server startup and optional direct-TV kiosk.
- Implement password pairing, producer control panel, sample-service timing, durable settings/starts and read-only display updates.
- Add optional per-install Planning Center OAuth/personal-token setup and Services-access verification using fake-provider tests.
- Validate offline installation, disk-erasure cancellation, installed-disk boot, output-mode switching and state retention in virtual machines.
