# Garmin-InReach

Tools for Garmin inReach satellite communicators (e.g. inReach Mini 2) through Garmin's
**IPC ("Portal Connect") API**, the developer API of inReach Professional accounts
(explore.garmin.com > Settings > Portal Connect).

| Folder | What |
|---|---|
| [`python-script/`](python-script/) | `inreach.py`: command-line client for the IPC Inbound API V2: last known position, history, SOS state, location requests, tracking on/off, with warnings for the traps found in use. Python 3, standard library only. |
| [`tauri-app/`](tauri-app/) | Desktop (Linux) and Android app doing the same, showing every call it makes and its answer. In progress: reading and commands work on Linux; Android next. |

## Garmin's documentation

- Developer guides (the only official material; no example code is published):
  [IPC Inbound](https://developer.garmin.com/inReach/IPC_Inbound.pdf) and
  [IPC Outbound](https://developer.garmin.com/inReach/IPC_Outbound.pdf), from the
  [inReach Portal download page](https://developer.garmin.com/inreach-portal/download/).
- Generated API reference, no login needed:
  V2 at https://ipcinbound.inreachapp.com/IPC/IPCInboundApi/docs/index.html
  (OpenAPI: `…/docs/v2.0/swagger.json`); V1 at https://explore.garmin.com/IPCInbound/docs
  (Swagger 1.2: https://explore.garmin.com/ipcinbound/api-docs/). The V1 description names the
  GPS fix status values that V2 only numbers, and lists a Configuration service
  (`DeviceConfig`, `UpdateProfile`, `SendDeltaOTA`, …) not described in the guides.
- [Service Terms for inReach Professional Service Plans](https://subscriptions.garmin.com/legal/inreach-professional)
  (Byte-Based and Flex plan types).

## Older code and other sources

- [Nick-W/InreachIPC](https://github.com/Nick-W/InreachIPC): C# library (Unlicense, last
  changed 2020), V1 API. Implements text and binary messages; location requests, tracking,
  history and last known location were planned but not implemented.
- Garmin forum thread
  ["Example of using IPC_Inbound Location.svc"](https://forums.garmin.com/outdoor-recreation/outdoor-recreation-archive/f/inreach-mini/287619/example-of-using-ipc_inbound-location-svc)
  (about 2022): no code; notes that the APIs work only with professional accounts and that
  there is no developer forum.
- Garmin forum thread on building the receiving web service for
  [IPC Outbound](https://forums.garmin.com/outdoor-recreation/inreach/f/inreach-se-explorer/209594/develop-a-web-service-to-receive-data-from-device-ipc_outbound-pdf),
  and an [Esri community thread](https://community.esri.com/es/discussion/611483/inreach-portal-connect)
  looking for sample code (none found).

## Not in this repository

API keys (`apikey.conf`) and command logs (`commands.jsonl`, which hold device IMEIs) are
gitignored. Keep them in a private folder: `inreach.py` finds `apikey.conf` beside a symlink to it.

## Tests

`tests/parity.sh` runs saved API answers (`tests/fixtures/`, IMEI replaced and positions moved
out to sea) through `inreach.py` and through the app's `interpret.ts`; both must say the same
(position lines, warnings, tracking state, commands). Needs Python 3 and Node 22.6 or later. The
fixtures are built by `tests/make_fixtures.py` from answers saved with `inreach.py --json`.

