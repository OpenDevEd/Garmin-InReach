# inReach app (Tauri)

A desktop and Android app for the Garmin inReach IPC Inbound API (V2), doing what
[`../python-script/inreach.py`](../python-script/) does, and showing every call it makes.

Status: step 1 of 4 (reading only, Linux). Commands (location request, tracking) come next.

## What it shows

- **Status**: last known position (with the same warnings as `inreach.py`, e.g. a contact
  without a GPS fix), tracking (on/off, interval, last report), open location request, SOS.
  Each box links to the calls it came from.
- **History** for a date range, with the commands sent from this app and from `inreach.py`
  shown in place, and the time from the last command to each record.
- **Raw GET**: any API path, the answer as it came.
- **Settings**: API key, IMEI(s), API address, key expiry date.
- **Console**: every call, free or charged, newest first. Open one to see the URL, the headers
  (key masked: last 4 characters), the body sent, the answer as received, the time taken, and
  the same call as `curl`. Each warning names the rule that produced it.

Reads are free and are sent without asking. Commands (next step) are charged: the app will show
the exact request, offer a dry run, and send only after confirmation. The Rust side refuses any
POST except the three command paths, and any unconfirmed one.

## Files it uses

| What | Desktop | Android |
|---|---|---|
| Config (`key=`, `imei=`, `url=`, `expires_ddmmyyyy=`) | `$INREACH_CONF`, else `~/.config/garmin/apikey.conf` (shared with `inreach.py`) | app's config folder |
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
