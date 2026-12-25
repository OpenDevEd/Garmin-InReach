# inReach app (Tauri)

A desktop and Android app for the Garmin inReach IPC Inbound API (V2), doing what
[`../python-script/inreach.py`](../python-script/) does, and showing every call it makes.

Status: step 2 of 4 (Linux): reading and commands. Next: same results as inreach.py on saved
answers (step 3), then Android (step 4).

## What it shows

- **Home** (opens first): a simplified screen. The last position with its time and the map; a
  **Request location** button that, after confirming, waits with no time limit until Garmin
  answers (checks every 30 s, free; Check now; Stop waiting, which leaves the request with
  Garmin), or waits for a request that is already open; and one button to switch tracking on
  (every 10 min) or off, after confirming. Tracking shows Garmin's stored state and, separately,
  what became of the last command (accepted, device confirmed, points stopped, not applied), as
  only points prove that the device applied it; it also notices tracking switched on or off
  elsewhere (on the device or explore.garmin.com) and changes between reads, which also go to the
  console as notes. Buttons open the last position in OpenStreetMap or Google Maps, and on
  Android in any map app (geo:). Home refreshes itself every 3 min while open (free). Every call
  is in the console.
- **Status**: last known position (with the same warnings as `inreach.py`, e.g. a contact
  without a GPS fix) on a map, tracking (on/off, interval, last report), open location request,
  SOS. Each box links to the calls it came from.
- **History** for a date range, with the commands sent from this app and from `inreach.py`
  shown in place, and the time from the last command to each record; above it, a map of the
  track (numbered points, the last in red; records without a fix are left out).
- **Raw GET**: any API path, the answer as it came.
- **Settings**: API key, IMEI(s), API address, key expiry date. Without a key or IMEI the app
  opens here with a set-up prompt.
- **Console**: every call, free or charged, newest first. Open one to see the URL, the headers
  (key masked: last 4 characters), the body sent, the answer as received, the time taken, and
  the same call as `curl`. Each warning names the rule that produced it.
- **Commands** (charged): location request and tracking (on, off, interval). Each runs free
  checks first (as `inreach.py`: last position, SOS, open request, tracking state), then shows
  the exact request. **Dry run** puts it in the console without sending; **Send…** asks once
  more before sending. After a location request the app polls (2 free calls each time, every
  30 s by default) until the request clears, shows each check, and can stop waiting (the request
  stays with Garmin). After a tracking command it reads the state back.

Reads are free and are sent without asking. The Rust side refuses any POST except the three
command paths, and any that is not confirmed. Errors in the app itself appear in a red banner.

Maps use Leaflet (bundled) and tiles from tile.openstreetmap.org, which sees the area shown. Tile
requests are not Garmin calls and are not in the console.

## Files it uses

| What | Desktop | Android |
|---|---|---|
| Config (`key=`, `imei=`, `url=`, `expires_ddmmyyyy=`) | `$INREACH_CONF`, else `~/.config/garmin/apikey.conf` (shared with `inreach.py`) | the app's private config folder (only the app can read it) |
| Commands sent | `$INREACH_COMMAND_LOG`, `command_log=`, else `$XDG_STATE_HOME/garmin/commands.jsonl` (shared with `inreach.py`, same format) | app's data folder |
| Every call | `$XDG_STATE_HOME/garmin/calls.jsonl` | app's data folder |

The logs hold device IMEIs and positions: keep them out of public repositories.

## Build

Needs Rust, Node and, on Linux, WebKitGTK 4.1 (see the
[Tauri prerequisites](https://tauri.app/start/prerequisites/)).

```
npm install
npm run tauri dev                          # run with live reload
npx tauri build --debug --no-bundle        # binary in src-tauri/target/debug/inreach-app
```

## Layout

- `src-tauri/src/lib.rs`: HTTP calls, the key, config, both logs. Small on purpose.
- `src/interpret.ts`: what the app makes of Garmin's answers. A port of the interpretation in
  `inreach.py` (same rules); plain functions, no I/O.
- `src/main.ts`, `index.html`, `src/styles.css`: screens and console.
