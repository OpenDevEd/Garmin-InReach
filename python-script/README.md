# inreach.py

A command-line client for the Garmin inReach **IPC Inbound API, V2**
(https://ipcinbound.inreachapp.com/api), the "Portal Connect" API of inReach Professional
accounts. Python 3, standard library only. Started December 2026.

- **Free reads** (GET): last known position, history, SOS state, open location requests,
  tracking interval. They read Garmin's servers and send nothing to the device, so they cost
  nothing and work while the device is off or indoors (IPC Inbound guide v3.1.4, "Costs").
- **Charged commands** (POST): `locate` (ask the device for a fix, then wait for the answer) and
  `track on/off/interval`. They ask before sending; `--dry-run` shows the request only.
- **Warnings** (`!` lines) for the traps found in use: see "Things to know" below.

`./inreach.py --help` has the full reference.

```
./inreach.py status               # all free checks at once, with warnings
./inreach.py last                 # last known position, its age, OpenStreetMap link
./inreach.py sos                  # emergency state
./inreach.py tracking             # tracking on/off, interval, last report
./inreach.py pending              # location requests still waiting for the device
./inreach.py history --start 2026-12-20 [--end ...]   # long ranges can time out: --timeout 90
    # each point: plus code, course as compass point (N, NNE, ...), and a 4th line with time,
    # distance and heading since the previous point (avg speed for gaps up to 3 h)
./inreach.py raw Location/LastKnownLocation IMEI=...  # any GET, as JSON
./inreach.py --json last          # JSON instead of text
```

## Command log

The API keeps no list of commands sent, and `pending` only says whether a request is open now.
So `inreach.py` appends every command it sends (`locate`, `track`) to a log: time (UTC), path,
body and Garmin's answer. The log is state, not config, so by default it is
`$XDG_STATE_HOME/garmin/commands.jsonl` (`~/.local/state/garmin/commands.jsonl` when
`XDG_STATE_HOME` is unset; the folder is made when needed). Elsewhere: `$INREACH_COMMAND_LOG`, or
`command_log=PATH` in the config (the variable wins). `history` shows these in place (`>> … sent: location request`), the time from the last
command to each later record, and at the end what is open NOW (location request, tracking
interval). The log holds device IMEIs: keep it out of public repositories.

## Config

First found of: `--config FILE`, `$INREACH_CONF`, `apikey.conf` beside each
**symlink** on the way to the script (so a private folder can hold a symlink to `inreach.py` plus
its own `apikey.conf`; chains such as `~/bin/inreach` → private → repo work),
`apikey.conf` beside the script, `~/.config/garmin/apikey.conf`. `key=value` lines:

- `key=`: V2 API key, made at explore.garmin.com > Settings > Portal Connect > V2 Setup > New API
  Key (sent as `X-API-Key`). Keys expire (6 months by default); at most three at a time.
- `expires_ddmmyyyy=`: optional; a warning is printed from 14 days before.
- `imei=`: device IMEI(s), comma-separated (or `--imei`).
- `url=`: optional, the V2 Inbound URL shown on the Portal Connect page.
- `command_log=`: optional path of the command log (see Command log).

Never commit `apikey.conf` or `commands.jsonl`.

## Things to know (the tool warns with `!` lines)

Learnt in use; each one is checked by the tool where it can be. Warnings go to stdout, or to
stderr with `--json`.

1. **A newer timestamp is not proof of a new position: contacts without a GPS fix.** When the
   device makes contact without a position (e.g. a message check, or just after switching on),
   history records it with `gpsFixStatus` 1, latitude/longitude 0/0 and altitude -422 (the API's
   minimum), and "last known position" shows that contact's **time** with the **last real
   fix's coordinates** (seen twice on 24 Dec 2026: 11:31:15 and 15:06:59). The tool shows such
   records as "contact without a GPS fix", leaves them out of distances, and `last`/`status`/
   `locate` say which real fix the position comes from.
2. **A location request may be answered with a fix the device already had** (24 Dec: fix taken
   about 40 s before the request). `locate` says how long before or after the request the fix was
   taken and warns when it is from before.
3. **Requests stay open up to 5 days.** If the device has no sky view, it answers when it next
   has one, possibly much later, and that answer is charged. `pending`, `status` and `locate` warn
   when a request is open; `locate` warns before sending a second one.
4. **Old fixes:** a fix older than 30 min may not be where the device is; speed and course belong
   to the fix, not to now.
5. **Tracking state:** `GET Tracking/Tracking` gives `tracking` (on/off), `interval` and
   `lastReport` (UTC, no zone marker). `tracking` warns when tracking is on but the last report is
   older than twice the interval plus 5 min (points missing), and when the interval is over an
   hour: on 24 Dec 2026 the API showed 14400 s after two points at 600 s, although nobody set it,
   and no further points came. The device's own screen then said tracking live since 16:34, last
   point 16:44, all points sent, interval 10 min. One possible cause (not confirmed): the device
   slows tracking when it is not moving.
   **Accepted is not applied:** Garmin's tracking state is what it stored, not what the device
   does (a `track on` at 17:47 was accepted and never applied). `tracking` and `status` therefore
   check the last tracking command against history: *accepted* (no point yet, within interval +
   5 min), *device confirmed* (a point after it), *points stopped* (none for interval + 5 min
   after the last), *not applied* (no point within interval + 5 min). A manual message check on
   the device makes it fetch commands.
6. **The plan may hold tracking to its own interval** (usually 10 min on our Flex plan) even if
   Garmin accepts a shorter one; `track on` reminds you to check the spacing in `history`.
   Tracking stays on until `track off`, and each point is charged.
7. **SOS:** Garmin refuses tracking commands while the device is in SOS (HTTP 500); `track`
   refuses first. During an SOS the device tracks by itself (1 min for 10 min, then 10 min, per
   Garmin, 23 Dec 2026).
8. **Reading is free; commands cost.** All GETs (`last`, `status`, `history`, `pending`, `sos`,
   `tracking`) cost nothing; `locate` and `track` go to the device and are charged.
9. **History can be slow:** long ranges time out (`--timeout`); the checks above use 3 days and
   give up after 15 s, and say so.
10. **A fix arrived before our request** (24 Dec 2026, 11:31:00, tracking off, our request at
    11:31:57, shortly after the device was taken outdoors). Possible causes: an older location
    request still open (requests stay open 5 days) and answered once the device saw the sky,
    e.g. one made from the explore.garmin.com map or an app, which the API's `pending` may not
    show (on 23 Dec about 21:00 `pending` said "not pending"); switching on; or a Messenger sync.
    Not known whether it was charged.
11. **A request can take up to about an hour.** 24 Dec 2026: request at 11:48:22, fix at 12:31:00,
    cleared by 12:34:30; the fix came exactly 60 min after the 11:31:00 fix, so the Mini
    probably contacts the satellite once an hour (with tracking off) and a request waits for
    that. The first request that day was answered within 4 min, just after switching on. Check
    the device's message-check interval; for an emergency use a long `locate --wait 70`.

## Notes

- Timestamps come back as `/Date(ms)/` (V1 style) even from V2, despite the V2 docs saying ISO.
- Without `IMEI` the API answers HTTP 500, not 4xx.
- **gpsFixStatus** 0-5 = unknown, no fix, fix, 2D fix, 3D fix, DGPS fix. V2 gives only numbers;
  the names come from the V1 API description
  (https://explore.garmin.com/ipcinbound/api-docs/V1/Location.svc), in the same order. The tool
  prints the name, and warns for unknown / no fix / 2D.
- Course is reported in 16 steps of 22.5° (so the compass point is as precise as the data); speed
  in steps of 1-8 km/h (V1 description, Device Limits in the guide).
- **Timestamp ahead of coordinates (seen 24 Dec 2026):** at 11:32 CET `last` showed a new
  timestamp (11:31:15) with the coordinates, altitude, speed and course of the previous fix
  (23 Dec 14:47). A few minutes later the same timestamp came with the new coordinates
  (a few metres from the previous fix); `history` lists that fix at 11:31:00. So Garmin's server can show a new
  fix's time with the old fix's position for a while: a newer timestamp alone is not proof of a
  new position. `locate` counts a change of timestamp **or** coordinates.
- **The device may answer a request with the fix it already has:** the request sent at 11:31:57
  cleared within about 4 minutes, but no fix newer than 11:31:15 appeared (the Mini had just been
  taken outdoors). `locate` waits until the request is no longer pending, then shows the latest
  position and how long before or after the request it was taken.
- `POST Location/LocationRequest` returned a start and expiry date (expiry **5 days** later),
  but `GET Location/LocationRequest` returns `pending: true` with both dates `null`.
- Docs: guide https://developer.garmin.com/inReach/IPC_Inbound.pdf; OpenAPI at
  https://ipcinbound.inreachapp.com/IPC/IPCInboundApi/docs/v2.0/swagger.json.

## Device commands (charged; device must be on with sky view)

Written 23 Dec 2026, **not yet tested against the device** (only `--dry-run` and a fake API). Each
asks before sending; `--yes` skips the question, `--dry-run` prints the request and sends nothing.
Without a terminal and without `--yes` they refuse.

```
./inreach.py locate [--wait 15] [--every 30] [--no-wait]
    # last position at once, then POST Location/LocationRequest {"imei":[...]},
    # then polls (free) until the request is no longer pending; shows positions
    # arriving meanwhile; exit 0 answered, 3 still pending at --wait, 4 cleared without a newer position
./inreach.py track on [-i 600]     # POST Tracking/Tracking, interval 30-65535 s
./inreach.py track off
./inreach.py track interval 120    # POST Tracking/Interval
```

To check in the first real test: that the camelCase bodies from the OpenAPI file are accepted (the
PDF's examples use `IMEI`/`Devices`/`Imei`), what `locate` answers with, how long the fix takes,
whether `tracking` then shows the new interval, and what each command costs.

## Found in the V1 API description (24 Dec 2026)

- **No call cancels a location request** (V1 or V2): only send and "is one pending?". An open
  request is answered (and charged) when the device next has sky view, or expires after 5 days.
- V1 has a **Configuration service** not described in the PDF guide
  (https://explore.garmin.com/ipcinbound/api-docs/V1/Configuration.svc): `DeviceConfig` (GET: list
  of settings that can be set; POST: push settings to IMEIs), `UpdateProfile` ("add the profile to
  the given IMEIs and update it with these settings"), `SendDeltaOTA` ("send all outstanding
  deltas"), `ConfigStatus`, `IncompleteConfigs`, `ResendExpired`, `ResendConfigsById`,
  `CancelExpired`. Possibly the machinery of the "Satellite Network Profile Sync" (inference from
  the names). V1 needs the IPC user name and password from Portal Connect (V1 Setup), not set
  yet. A safe first look: the `DeviceConfig` GET, which sends nothing to the device.

See the repository README for older code and other sources.

## Not built yet

- Outbound (Garmin pushes events to our URL): needs a public HTTPS endpoint.
