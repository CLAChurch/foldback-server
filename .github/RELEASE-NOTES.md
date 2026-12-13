## Planning Center duration recovery

- An unusable cue duration no longer interrupts the entire Planning Center Live sync. Foldback uses the cue’s last known duration for that gathering or its base plan length when available.
- The producer panel identifies cues that needed a fallback. If a duration remains unknown, the cue stays in the running order and the stage display shows a dash for any clock that depends on it.

On an existing appliance, open **Updates → Check for updates → Install update** outside service time. For a fresh installation, use the [v0.6.2 installer ISO](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.2) and install this app update from **Updates** after setup.
