# WebStyle — development files

The extension itself is in `../WebStyle` (load it via chrome://extensions → Load unpacked).

## How it's put together

Each feature keeps to its own files, so one can be changed without touching the others:

- `content/autoplay-main.js`, `content/autoplay.js` — autoplay blocking (from Autoplay Stopper 2.1.1): the page-world engine, and its isolated-world half.
- `content/animations.js` — stops endless animations while they're out of view. Follows the Autoplay setting.
- `content/popups.js` — popup blocking and unfreezing pages. The wording rules are at the top of the file.
- `css/`, and "Text styles" in `background.js` — font overrides.
- `shared/settings.js` — what the settings are, how they're stored, and how a site's settings are worked out. `content/config.js` reads them for the content scripts.
- `popup/` — the popover (`icons.js` is the on-disk favicon cache); `import/` — the import window; `shared/format.js` — the backup file format.

## tools/

- `make_icons.swift` — renders the icons: `swift tools/make_icons.swift ../WebStyle/icons`

## test-harness/ (Python 3 stdlib only; drives /Applications/Chromium.app over the DevTools Protocol)

Run from `test-harness/`. Each run uses a throwaway headless Chromium profile and local servers; downloads stay inside the profile.

- `python3 run_tests.py ../../WebStyle ../test-site` — settings, the upgrade from 1.0, text styles, the popover, favicons, a 10,000-site list, backup and restore, and a browser restart
- `python3 popup_blocking_tests.py ../../WebStyle [name filter...]` — popups that must be closed, and dialogs that must be left alone
- `python3 autoplay_tests.py "$PWD/../../WebStyle" "$PWD/../test-site/autoplay"` — autoplay blocking (`autoplay_manual_tests.py`: playback started by hand; `autoplay_audit_tests.py`: attempts to get around it)
- `SHOTS=<dir> python3 popup_realsites.py ../../WebStyle <seconds> <url>...` — opens live sites with popups allowed and then blocked, says what was closed, and saves screenshots to compare (`MODES=block` for just the second half)

`stylus-2026-11-09-12-28.json` is your Stylus backup. Nothing uses it anymore: 2.0 no longer imports Stylus files.
