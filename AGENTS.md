# iSee website updates

Publish all iSee updates only to chandarren8486/iSee-Tactile-Braille-Reader at https://github.com/chandarren8486/iSee-Tactile-Braille-Reader. The website is https://chandarren8486.github.io/iSee-Tactile-Braille-Reader/. Use the exact repository URL even if an account nickname differs. ItzCap2011/iSee-Tactile is the read-only legacy comparison source.

- Two ChatGPT chats share this repository. Fetch main and the configured publishing branch, if separate, before editing and again before publishing. Start from the latest remote files and integrate changes if branches have diverged. Preserve edits from other sessions. Publish only the intended changed paths.
- Keep source/src/index.html and the published index.html in sync. The 3D intro lives in reader-tour/. Preserve its stylesheet, script and replay button when rebuilding. Keep the existing speech and narration settings unless the user asks for a change.
- Check the relevant simulator and video controls. Publish fast-forward updates with an expected head SHA for each branch. If another update lands, fetch, merge, and retest before retrying.
