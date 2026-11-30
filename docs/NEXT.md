# Foldback Server roadmap

v0.6.0 is the published final alpha. Its app update and matching Debian 13 installer include all six beta priorities below. The next milestone is the campus pilot on v0.6.0. Use the acceptance checks to decide when to tag beta. [v0.6.0 release](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.0)

## First beta priorities

1. **Pre-service check and countdown (implemented in v0.5.1).** Show the selected plan and gathering time, when Planning Center last synced, which ProPresenter or T2 video items still need links, and whether a stage display is connected. Use the existing countdown area while waiting to show when the first included pre-service cue should start. For a 10:00 gathering with a five-minute pre-service opener, the clock reaches zero at 9:55. Respect the selected service time and its exclusions. Use the scheduled service start when there is no included pre-service cue.
2. **Local manual takeover (implemented in v0.5.2).** Let an authenticated producer move through the cached running order when PCO Live is unavailable. Clearly indicate local control. When PCO reconnects, preview its current item and timer before the producer explicitly hands control back. Keep the local operation read-only toward Planning Center.
3. **Timer source and diagnostics (implemented in v0.5.3).** In the producer panel, show whether the timer follows PCO Live, linked ProPresenter playback, linked Grass Valley T2 playback, local manual timing, or the running-order estimate. Explain fallbacks with specific reasons such as a different clip, a stale PCO update, or a player timeout. Show projected variance in the producer view, for example “Projected 3 minutes late,” using the existing scheduled and projected finish times.
4. **Planning Center Live and slide-triggered timing (links in v0.5.4, timing and advance in v0.5.5).** Use the Planning Center Live start by default. For an item that needs a precise start, let the producer link a specific ProPresenter slide and use its first activation during that item as the local timer start. Planning Center Live still selects the current item. Ignore slides outside the current item, keep the original start through repeated slide updates, and use the running-order estimate when the slide signal is unavailable. Keep linked video playback timing available independently. Slide cue processing begins at the selected gathering’s scheduled start. A held slide establishes the baseline. For armed advancement, a three-second buffer on each side of the scheduled start lets a newly observed exact next cue advance without waiting for a second activation.
   - **Opt-in PCO Live advance from ProPresenter.** For a service run without a dedicated producer, allow the operator to arm slide-driven advancement for the selected gathering. With verified Live control permission and fresh PCO state, send one Next Item action when a newly activated slide matches the exact next PCO item for that gathering. Confirm the result through PCO Live. A duplicate, replayed, or out-of-order cue must not advance the order. Reconcile manual advances, stale state, and uncertain command results before accepting another cue. Pilot this mode on a test gathering. [Planning Center Live API](https://api.planningcenteronline.com/docs/apps/services/versions/2018-11-01/vertices/live)
5. **In-service update protection (implemented in v0.5.6).** Keep update checks available and require a gathering-specific maintenance override for browser installation during PCO Live or local takeover. Recheck the gathering before restarting Foldback.
6. **Rehearsal preview (implemented in v0.5.7).** Step through a copy of the selected running order in a producer tab, review saved clip and slide links, and test stage messages and text overflow in the isolated stage preview.

## Follow-up priorities

- **Schedule recovery adjustments.** Evaluate whether producers need to adjust an upcoming item after trying the projected-variance cue in the pilot. Keep any adjustment producer-controlled. Defer automatic redistribution across the remaining items.

Planning Center Live remains the source of truth for the current item. PCO writes in the slide advance feature are limited to explicit, opt-in service advancement. Remote macros, chat, gear tracking, and streaming dashboards stay outside the beta scope.

The pre-service cue, slide-specific timing, and schedule-recovery ideas were reviewed against MxU's releases. [Pre-service countdown](https://feedback.getmxu.com/feedback/p/countdown-to-service-timer---add-option-to-countdown-to-pre) · [Slide-specific timing](https://feedback.getmxu.com/updates/week-of-10-26-26) · [Schedule recovery](https://feedback.getmxu.com/updates/week-of-11-23-26)

## Campus beta acceptance

Run a full rehearsal using a non-production plan on the pilot campus appliance. Compare the selected gathering and countdowns with PCO Live. Compare a PCO Live-timed item with an item that starts on a specific ProPresenter slide. Verify that intro and unrelated slides leave the linked start alone. With slide-driven PCO advance armed on the test gathering, check permissions, a matching next cue, duplicate and out-of-order cues, and a concurrent manual advance. Pause and seek linked clips on installed ProPresenter and the physical T2. Disconnect Ethernet mid-item, advance locally, reconnect, and verify that the producer can preview the PCO state and return to live sync. The producer should be able to identify the active timer source and recover from the outage from the panel.

## Planning Center account validation

**Confirmed on v0.4.4** — Graham used a personal access token with the campus Planning Center account and successfully read a plan. The v0.6.0 pilot still needs to verify Live timing, slide-driven advancement, and OAuth separately.

Implemented in 0.4.0: service-type/plan/service-time selection, persisted campus defaults, read-only Live polling, per-service item lengths/exclusions, assignments/person-note fallback, pagination, API pacing/backoff, stale state, edit reconciliation and original-start recovery. Automated and browser checks use simulated Planning Center records. The reported campus result above confirms basic plan access.

1. Connect the church account through the secure campus UI; do not place credentials in chat, Git or handoff files.
2. Use a non-production plan with two specific service times. Compare actual PCO ItemTime starts, lengths/exclusions and planned finish with the app.
3. Verify direct-person and position-based assignments, partial/declined times and the selected Person-note category against actual API responses and permissions.
4. Advance, skip, backtrack, retake and reorder/edit later items in PCO. Confirm the original active start and video override/context remain correct.
5. Close/log out of the panel, disconnect Internet, restart mid-item and complete a service. Verify the independent TV recovers the right selected gathering and start.

Follow [PCO-LIVE.md](PCO-LIVE.md) for details and account-backed acceptance checks. Planning Center Live handles normal service advances. See the slide feature for the optional advance command.

## ProPresenter

**Campus result** — Graham connected Foldback to ProPresenter on an earlier build and reported that Foldback was reading the wrong file. Retest with v0.6.0 by choosing the intended file from a presentation playlist and comparing its countdown while the clip plays, pauses, and seeks. Also confirm fallback when a different clip is playing.

- Record the installed ProPresenter version and OS at each test campus. Check the API and stage output on Mac and Windows.
- Test a stage-layout shape with a web-page fill pointing at the server's `/display` URL, following Renewed Vision's documented stage-screen support. Confirm the embedded browser loads the page and event stream, then assign that layout to the second foldback output.
- Demonstrate the stable stage URL through the actual second-foldback routing on the Mac and Windows installations. Web rendering, frame policy, and output behavior must be proven on installed versions; a browser screenshot does not prove ProPresenter compatibility.
- Link a test clip to a test plan item. Verify that the live countdown follows pause, seek and finish, and that unrelated loops, loss of connection and a PCO item change return the display to the appropriate estimate.

## Grass Valley T2

- Test AMP on Langley's physical iDDR T2. Record the model, firmware, channel, and selected timecode frame count.
- Link a clip and check its countdown while cued, playing, paused, seeking, and finished. Verify the running-order estimate when the player disconnects or loads a different clip. Check estimate-only mode as well.

## Appliance and release validation

**Campus result** — Graham installed the campus appliance from a Foldback USB ISO and confirmed stage output on a directly connected monitor. The campus ISO version is unknown. ProPresenter webview routing, connector-specific coverage, and reconnect behavior remain open.

**VM results for v0.6.0** — The ISO booted as USB in BIOS and UEFI, installed offline, and rebooted in both firmware modes with the USB removed. The existing v0.5.0 producer panel installed the v0.6.0 archive in a VM. Rollback to v0.5.0 preserved the password, campus settings, and stage message. [Installer validation results](https://github.com/CLAChurch/foldback-server/releases/download/v0.6.0/VM-VALIDATION.txt)

Remaining:

- Inventory real slim-client CPU/RAM/storage, firmware, GPU, output connectors, Ethernet and Wi-Fi chipsets. Recommended hardware remains provisional until physical testing.
- Test HDMI and DisplayPort, reconnects, Ethernet/Wi-Fi recovery, certificate trust and stage readability at a pilot campus.
- Verify the update/rollback path on physical hardware and retain the per-release test results.
- Build and verify the matching ISO and app-update package for new releases unless an app-only release is explicitly requested.
- Document tested Mac/Windows ProPresenter builds and actual second-stage-output routing.

Complete the account-backed PCO checks, physical appliance validation, ProPresenter integration and routing tests, and the T2 hardware check before replacing an operational foldback system.

## Later milestone

- **Local event plans.** Create, edit, save, and reorder a simple running order in Foldback with an event name, item titles, and planned durations. Let the producer start the event and move forward or back from the Foldback panel. Use the existing NOW/NEXT display, item timers, and stage messages for events that run without Planning Center. Keep local plans distinct from imported Planning Center gatherings.

## Longer-term roadmap (v2 candidate)

- **Resi and YouTube stream checks.** Start with a producer-only viewer for the campus livestream so the booth can confirm the feed is up. Evaluate an embedded preview and basic live status for each provider. A link to the stream can serve as the first pass where embedding is unavailable. Keep stream checks separate from the stage display and its timing.
