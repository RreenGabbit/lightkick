# Lightkick

A lightweight Chrome extension that gives **kick.com** a light theme, with soft backgrounds, dark text, and Kick's green accents. A toolbar switch turns the theme on or off across open Kick tabs and remembers your choice locally.

Stream pages automatically select the highest available quality from Kick's Settings > Quality menu, preferring the higher frame rate when resolutions match. Auto and options marked as requiring login or a subscription are skipped. The extension opens Kick's Quality submenu when needed, verifies the selected option after clicking, retries while the player is starting, and checks again after player resets. Navigation and media events drive selection: when the URL changes, the previous attempt is cancelled and a reused video must load the new stream’s metadata before quality selection starts. Quality selection starts one second after the new stream’s metadata arrives. There is no immediate selection or later scheduled recheck. Navigation or a new media load cancels the old delay, and deliberate manual choices are respected. There is no recurring URL or quality polling. Failed startup attempts retry with backoff until the player accepts a quality. A deliberate manual quality choice pauses automatic selection until the next stream/source load. Kick's quality menu may briefly appear during selection and verification, without taking keyboard focus from chat.

There is no 1080p ceiling: available 1440p, 2160p, and higher options are ranked by resolution, then frame rate. Controls are revealed with centered hover events and a readiness wait; pointer and mouse press/release events support different player controls. Menu options can report selection through ARIA attributes, checked state, or player selection classes. If Escape does not close an automated menu, the extension closes it using its own settings trigger. It then clears its synthetic hover to dismiss settings labels and player controls without toggling playback. It also clears focus from the clicked sidebar channel and hides its tooltip portal, including late reopenings. A fresh sidebar hover restores normal tooltips.

On the homepage (`/`, including query strings), stream previews are paused and muted, including new carousel previews and attempts by the site to restart them. Leaving the homepage restores the video element's previous mute/autoplay settings; Kick controls when channel playback starts. These two playback features stay active even when the light theme is switched off.

Kick's 32px horizontal player inset, rounded player corners, and height-based width cap are removed at every channel size. At desktop channel sizes, Kick's 260px left rail is also narrowed to Twitch's 240px, so the player is 1340x753 instead of 1288x725 on a 1920px display. The player stays a full-width 16:9 surface and the page scrolls beneath it. Below Kick's `xl` breakpoint the rail is an overlay drawer with its own collapsed width and is left alone. Like the playback features, the sizing stays active when the light theme is switched off.

## Install in Chrome

1. Download `lightkick-v1.2.8.zip` from the [latest release](https://github.com/RreenGabbit/lightkick/releases/latest) and extract it, or use this project folder directly.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Open or refresh [Kick](https://kick.com). Light mode is enabled by default.
5. Pin **Lightkick** from Chrome's extensions menu to access its switch.

Existing Kick tabs need one refresh after installation or an extension update. Once loaded, the switch applies immediately without refreshing.

To update an unpacked installation, replace the files in the folder Chrome loads (or use this project folder), click **Reload** on Lightkick at `chrome://extensions`, and refresh Kick. The extension card and popup should show **1.2.8**.

## How it works

Requires Chrome 105 or newer for navigation events and player selectors. Uses a Manifest V3 [content script](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) at document start. Scoped CSS overrides Kick's semantic surface, text, border, and interaction colors, with compatibility rules for older components. Player controls retain dark styling; videos, thumbnails, avatars, and emotes are never inverted or filtered. CSS automatically applies to newly loaded content and client-side navigation.

Only the `storage` permission is requested. Content scripts run on `https://kick.com/*` and `https://www.kick.com/*`; unrelated subdomains are excluded. The extension makes no network requests, collects no analytics, and stores only the on/off preference locally. It does not change Kick's account settings.

Kick can change its markup and styles, so future site updates may require changes to `theme.css` or `playback.js`. Quality selection supports the desktop player's current Settings > Quality submenu and only selects options offered without access-restriction labels. Authenticated pages and every player layout cannot be guaranteed from public-page checks. A saved off preference is read asynchronously, so a brief light flash is possible during initial page loading.

## Development

The extension itself needs no installation or build step. To run browser tests:

```sh
npm ci
npx playwright install chromium
npm test
```

Package a clean, versioned extension ZIP in `dist/` with `npm run package` (requires Python 3). Tests load the real extension in Chromium against controlled Kick-style pages. They cover theme persistence and restoration, multiple tabs, dynamic content, media styling, nested Quality menu navigation, quality ranking, locked quality options, channel changes, viewer-owned menus, actual video playback suppression, Twitch-sized desktop layout, and restoring mute/autoplay settings when leaving the homepage. Regression fixtures put `id="video-player"` on the video itself, with sibling controls, and use anonymous homepage carousel videos as Kick does.

Startup regression tests deliberately ignore quality clicks, delay quality availability for 45 seconds, retain hidden stale players, and type into chat during selection. They also exercise same-element player resets and manual quality choices. These tests use real time because a page's mocked clock does not control isolated extension timers.

Additional checks cover centered hover, delayed control mounting, mouse-only settings buttons, 4K/frame-rate ranking, alternative selected-state markers, ignored Escape events, and navigation during a pending selection. Channel-page mutations do not trigger homepage video scans. Navigation tests keep the old stream playing for more than two seconds after the URL changes, send late metadata during rapid switches, use Back navigation, and retain an extension-opened menu across the transition. Additional checks verify that the first selection waits one second, navigation cancels the delay, confirmed streams stay idle for over 30 seconds, and player labels and the clicked sidebar tooltip disappear while playback continues. Kick controls the time needed to load a different channel; Lightkick waits for that load rather than acting on the old player.

To check against the real site with a currently live channel, run `npm run test:live -- https://kick.com/CHANNEL --ignore-clicks=2`. This uses a disposable logged-out Chrome for Testing profile with H.264 support, verifies the homepage preview, deliberately ignores the first two automatic quality clicks, and then checks both the selected menu option and decoded video height. It requires network access and an active stream. Live verification selected `720p60` instead of Auto with actual 1280×720 playback; that logged-out session marked `1080p60` as requiring login. Authenticated live streaming was not tested.

Run `npm run test:switch -- https://kick.com/CHANNEL` to follow an actual live sidebar link and verify quality controls are touched only after the destination stream’s metadata, the highest unlocked quality is selected, and overlays are dismissed while playback continues. This also uses a disposable logged-out profile. Live verification switched from loochy to sonicinside: quality was enforced 1.0 seconds after the destination metadata event, the selected maximum unlocked option was 720p60, and controls and tooltips were hidden while playback continued.

Independent project; not affiliated with Kick.

Interaction handling was informed by reviewing [greatsworn/Kick-Quality-Enforcer](https://github.com/greatsworn/Kick-Quality-Enforcer/blob/main/content.js). Lightkick independently ranks all available qualities and verifies the actual selected state instead of relying on a fixed preferred resolution or menu closure.
