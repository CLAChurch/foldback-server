## Producer tools and timing fixes

- **Tools** shows Planning Center sync and connection checks for Planning Center, ProPresenter, and Grass Valley T2. The latest 200 activity entries cover connections, timing, slide control, local control, updates, and server events. Download the log from the producer panel.
- **Take over and advance** starts the next cached cue on the stage display when Planning Center Live misses a transition. Preview the current Planning Center cue before returning to Live.
- Foldback uses the planned length when a finished Planning Center cue reports its elapsed Live time as its length. The pre-service **To end on time** clock reserves time for later pre-service cues before the scheduled service start. **Timer diagnostics** shows the scheduled finish and total time planned after the current item.

On an existing appliance, open **Updates → Check for updates → Install update** outside service time. For a fresh installation, use the [v0.6.2 installer ISO](https://github.com/CLAChurch/foldback-server/releases/tag/v0.6.2) and install this app update from **Updates** after setup.
