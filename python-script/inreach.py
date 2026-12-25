#!/usr/bin/env python3
"""inreach: Garmin inReach through the IPC Inbound API (V2).

Reading is free and never contacts the device: it reads Garmin's servers, so it
works while the device is off or indoors. Commands (locate, track) go to the
device over Iridium, are charged, and need it on with a view of the sky.

FREE (read Garmin's servers)
  status                everything at once: last position (checked), SOS,
                        open request, tracking (on/off, interval, last report),
                        with warnings
  last                  last known position, its age and a map link
  history [--start D] [--end D]
                        positions and messages (default: last 7 days), each
                        with time, distance and heading since the previous one; commands sent by
                        inreach.py shown in place (">>"), then what is open NOW
  pending               is a location request still open?
  sos                   emergency state: none / heightened risk / EMERGENCY
  tracking              tracking on/off, interval and last report, with a
                        warning when points are missing
  raw PATH [NAME=VALUE ...]
                        any GET, as JSON, e.g. raw Location/LastKnownLocation IMEI=...

CHARGED (sent to the device; asks first, --yes skips, --dry-run shows only)
  locate [--wait MIN] [--every S] [--no-wait]
                        show the last position, ask the device for a fix, then
                        wait until the request is no longer pending (default
                        15 min, checking every 30 s, free)
  track on [-i S]       tracking on, every S seconds (30-65535, default 600)
  track off             tracking off
  track interval S      change the interval only

EXAMPLES
  inreach.py status
  inreach.py history --start 2026-12-24
  inreach.py locate                     # in an emergency: where is it now?
  inreach.py track on -i 60 --yes       # then follow with: inreach.py last
  inreach.py track off
  inreach.py --json last                # JSON (warnings go to stderr)

READING A POSITION
  IMEI 30...: 2026-12-24 11:31:15 CET (9 min ago)        time of the fix, its age
    51.507351, -0.127758  9C3XGV4C+WV  (altitude 23 m,       lat, lon, plus code (~14 m),
      speed 3 km/h = 0.8 m/s, course 270°=W, GPS: 3D fix)  speed, course, GPS fix status
    https://www.openstreetmap.org/...                      map link
    since previous: +1 h 17 min, 8.29 km,                  (history only) gap, straight-
      heading 155°=SSE, avg 6.5 km/h                       line distance, direction, speed
  Course comes in 16 steps of 22.5°, so the compass point is as exact as the
  data; speed in steps of 1-8 km/h. Average speed is shown for gaps up to 3 h;
  below about 20 m the heading is left out (GPS noise).

  GPS fix status (V2 sends 0-5; names from Garmin's V1 API description, in order):
    0 unknown    not reported
    1 no fix     no position: do not trust the coordinates
    2 fix        fix, type not stated
    3 2D fix     position without reliable altitude, fewer satellites
    4 3D fix     position and altitude: the normal good fix
    5 DGPS fix   3D with differential correction: the best

WARNINGS ("!" lines), learnt in use
  - A newer timestamp is not proof of a new position: Garmin has shown a new
    fix's time with the old fix's place for a few minutes. Positions are checked
    against the last 3 days of history.
  - A request may be answered with a fix the device already had; locate says
    how long before or after the request the fix was taken.
  - Requests cannot be cancelled and stay open up to 5 days: they are answered
    (and charged) when the device next sees the sky.
  - Fixes older than 30 min may not be where the device is now.
  - The plan may hold tracking to its own interval (usually 10 min) even if a
    shorter one is accepted: check the spacing with history.
  - Tracking commands are refused while the device is in SOS; during an SOS it
    tracks by itself (1 min for 10 min, then 10 min).
  More in README.md ("Things to know").

EXIT CODES
  0 ok   1 error or not sent   3 locate: still pending when --wait ran out
  4 locate: request cleared but the position did not change

CONFIG (key=value lines), first found of: --config FILE, $INREACH_CONF,
apikey.conf beside any symlink on the way to this script (in link order),
apikey.conf beside this script, ~/.config/garmin/apikey.conf. Commands sent are
logged to $XDG_STATE_HOME/garmin/commands.jsonl (default ~/.local/state/garmin/),
or to command_log=PATH in the config, or to $INREACH_COMMAND_LOG.
  key=...                V2 API key (explore.garmin.com > Settings > Portal
                         Connect > V2 Setup > New API Key; keys expire)
  imei=...               device IMEI(s), comma-separated (or --imei)
  expires_ddmmyyyy=...   optional: warns from 14 days before the key expires
  url=...                optional, default https://ipcinbound.inreachapp.com/api
"""

import argparse
import datetime as dt
import json
import math
import shutil
import textwrap
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
DEFAULT_URL = "https://ipcinbound.inreachapp.com/api"
# GpsFixStatus: V2 gives only 0-5; the names are from the V1 API description
# (explore.garmin.com/ipcinbound/api-docs/V1/Location.svc), enum order matching 0-5.
FIX_STATUS = {0: "unknown", 1: "no fix", 2: "fix", 3: "2D fix", 4: "3D fix", 5: "DGPS fix"}
EMERGENCY = {0: "none", 1: "heightened risk", 2: "EMERGENCY"}


def load_config(path):
    # The folder of every link on the way from the path used to run the script to the script
    # itself, so a private folder can hold a symlink to this script plus its own apikey.conf
    # (and e.g. ~/bin/inreach -> private/inreach.py -> repo/inreach.py still finds it).
    link_dirs, p, seen = [], os.path.abspath(sys.argv[0]), set()
    while p not in seen:
        seen.add(p)
        link_dirs.append(os.path.dirname(p))
        if not os.path.islink(p):
            break
        p = os.path.normpath(os.path.join(os.path.dirname(p), os.readlink(p)))
    candidates = [path, os.environ.get("INREACH_CONF")] + \
        [os.path.join(d, "apikey.conf") for d in link_dirs] + \
        [os.path.join(HERE, "apikey.conf"), os.path.expanduser("~/.config/garmin/apikey.conf")]
    for c in candidates:
        if c and os.path.isfile(c):
            conf = {}
            with open(c) as fh:
                for line in fh:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        conf[k.strip()] = v.strip()
            conf["_path"] = c
            return conf
    sys.exit("inreach: no config found (apikey.conf beside the script or beside a symlink to it, "
             "~/.config/garmin/apikey.conf, $INREACH_CONF or --config)")


def warn_expiry(conf):
    exp = conf.get("expires_ddmmyyyy")
    if not exp:
        return
    try:
        d = dt.datetime.strptime(exp.replace("-", "").replace(".", "").replace("/", ""),
                                 "%d%m%Y").date()
    except ValueError:
        return
    left = (d - dt.date.today()).days
    if left < 0:
        print(f"inreach: API key expired on {d}", file=sys.stderr)
    elif left <= 14:
        print(f"inreach: API key expires in {left} days ({d})", file=sys.stderr)


class ApiError(Exception):
    pass


class Api:
    def __init__(self, conf, timeout=30):
        if not conf.get("key"):
            sys.exit(f"inreach: no key= in {conf['_path']}")
        self.key = conf["key"]
        self.base = conf.get("url", DEFAULT_URL).rstrip("/")
        self.timeout = timeout

    def get(self, path, timeout=None, **params):
        params = {k: v for k, v in params.items() if v not in (None, "")}
        url = f"{self.base}/{path.lstrip('/')}"
        if params:
            url += "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={
            "X-API-Key": self.key, "Accept": "application/json"})
        return self._send(req, path, timeout)

    def post(self, path, body):
        """Send a command. Commands go to the device over Iridium and are charged."""
        url = f"{self.base}/{path.lstrip('/')}"
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                     headers={"X-API-Key": self.key,
                                              "Accept": "application/json",
                                              "Content-Type": "application/json"})
        return self._send(req, path)

    def _send(self, req, path, timeout=None):
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
                body = r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")
            try:
                j = json.loads(detail)
                detail = j.get("Description") or j.get("Message") or detail
            except ValueError:
                pass
            raise ApiError(f"HTTP {e.code} for {path}: {detail.strip()[:500]}")
        except urllib.error.URLError as e:
            raise ApiError(f"cannot reach {self.base}: {e.reason}")
        except (TimeoutError, socket.timeout):
            raise ApiError(f"no answer from {self.base} within {timeout or self.timeout} s for"
                           f" {path} (try a shorter date range or --timeout)")
        if not body.strip():
            return None
        try:
            return json.loads(body)
        except ValueError:
            return body


def parse_time(s):
    if not s:
        return None
    m = re.fullmatch(r"\\?/Date\((-?\d+)([+-]\d{4})?\)\\?/", s)
    if m:  # V1-style JSON date, which V2 still returns: /Date(ms since 1970, UTC)/
        return dt.datetime.fromtimestamp(int(m.group(1)) / 1000, dt.timezone.utc)
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def age(t):
    if not t:
        return "unknown age"
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    s = int((dt.datetime.now(dt.timezone.utc) - t).total_seconds())
    if s < 0:
        return "in the future?"
    for unit, n in (("d", 86400), ("h", 3600), ("min", 60)):
        if s >= n:
            return f"{s // n} {unit} ago"
    return f"{s} s ago"


def local(t):
    if not t:
        return "-"
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")


def map_link(c):
    if not c or c.get("latitude") is None:
        return ""
    return (f"https://www.openstreetmap.org/?mlat={c['latitude']:.6f}"
            f"&mlon={c['longitude']:.6f}#map=16/{c['latitude']:.6f}/{c['longitude']:.6f}")


def need_imei(args, conf):
    imei = args.imei or conf.get("imei")
    if not imei:
        sys.exit("inreach: no IMEI (add imei=... to the config or use --imei)")
    return imei.replace(" ", "")


# ---------------------------------------------------------------- insights
# Things learnt about the API and the device, shown as "!" lines while the tool is used.
# Keep them factual and dated; see README "Things to know".

WARN_TO_STDERR = False
NBSP = "\u00a0"   # textwrap does not break at it; printed as a normal space


def width(stream=None):
    """Terminal width when writing to a terminal; None (no wrapping) for pipes and files."""
    stream = stream or sys.stdout
    if os.environ.get("COLUMNS", "").isdigit():
        return int(os.environ["COLUMNS"])
    return shutil.get_terminal_size((100, 24)).columns if stream.isatty() else None


def say(text, indent="", hang=None, stream=None):
    """Print text wrapped to the terminal, first line at indent, the rest at hang."""
    stream = stream or sys.stdout
    w = width(stream)
    hang = indent + "  " if hang is None else hang
    if not w or len(indent) + len(text) <= w:
        print((indent + text).replace(NBSP, " "), file=stream)
        return
    print(textwrap.fill(text, width=max(w, 40), initial_indent=indent, subsequent_indent=hang,
                        break_long_words=False, break_on_hyphens=False).replace(NBSP, " "),
          file=stream)


def keep(text):
    """Join a short phrase with non-breaking spaces so wrapping never splits it."""
    return text.replace(" ", NBSP)


def warn(msg):
    say(f"! {msg}", indent="  ", hang="    ", stream=sys.stderr if WARN_TO_STDERR else sys.stdout)


def coords(p):
    c = (p or {}).get("coordinate") or {}
    return c.get("latitude"), c.get("longitude")


def same_place(a, b, eps=1e-5):
    (la, lo), (lb, lob) = coords(a), coords(b)
    return None not in (la, lo, lb, lob) and abs(la - lb) < eps and abs(lo - lob) < eps


def recent_history(api, imei, days=3):
    """History of the last few days, or None if Garmin is slow (it is optional)."""
    try:
        data = api.get("Location/History", timeout=15, IMEIs=imei,
                       Start=(dt.date.today() - dt.timedelta(days=days)).isoformat(),
                       End=(dt.date.today() + dt.timedelta(days=1)).isoformat())
    except ApiError:
        return None
    return (data or {}).get("historyItems") or []


def is_fix(p):
    """A record with a real position. A contact without a GPS fix (e.g. a message check) comes as
    gpsFixStatus 1, latitude/longitude 0/0, altitude -422 (seen 24 Dec 2026)."""
    la, lo = coords(p)
    return la is not None and not (la == 0 and lo == 0) and (p or {}).get("gpsFixStatus") != 1


def position_warnings(p, hist=None):
    out = []
    t = parse_time(p.get("timestamp"))
    lat, _ = coords(p)
    if t is None:
        out.append("no timestamp: the age of this position is unknown")
    if lat is None:
        out.append("no coordinate in this record")
    if p.get("gpsFixStatus") in (0, 1):
        out.append(f"GPS fix status '{FIX_STATUS[p['gpsFixStatus']]}': this position may not be"
                   " a real fix")
    elif p.get("gpsFixStatus") == 3:
        out.append("2D fix: fewer satellites, altitude unreliable, position less accurate")
    if t is not None:
        if t.tzinfo is None:
            t = t.replace(tzinfo=dt.timezone.utc)
        mins = (dt.datetime.now(dt.timezone.utc) - t).total_seconds() / 60
        if mins > 24 * 60:
            out.append(f"this fix is {age(t)}: the device has not reported since (off, indoors,"
                       " no sky view, or tracking off); it is not where the device is now")
        elif mins > 30:
            out.append(f"this fix is {age(t)}: if the device has moved since, it is elsewhere")
        if mins > 10 and (p.get("speed") or 0) > 0:
            out.append("speed and course belong to that fix, not to now")
    if hist is not None and t is not None and lat is not None:
        def ht(x):
            v = parse_time(x.get("timestamp"))
            return v.replace(tzinfo=dt.timezone.utc) if v and v.tzinfo is None else v
        items = [x for x in hist if x.get("imei") in (None, p.get("imei")) and ht(x)]
        near = [x for x in items if abs((ht(x) - t).total_seconds()) <= 90]
        near_fix = [x for x in near if is_fix(x)]
        fixes = sorted((x for x in items if is_fix(x)), key=ht)
        last_fix = next((x for x in reversed(fixes) if same_place(x, p)), None)
        if near and not near_fix:
            when = f" at {local(ht(last_fix))} ({age(ht(last_fix))})" if last_fix else ""
            out.append(f"at {local(t)} the device made contact WITHOUT a GPS fix (e.g. a message"
                       f" check): the time is that contact, the position is from the last real"
                       f" fix{when}")
        elif near_fix and not any(same_place(x, p) for x in near_fix):
            la, lo = coords(near_fix[0])
            out.append(f"history has a DIFFERENT position for this time ({la:.6f}, {lo:.6f} at"
                       f" {local(ht(near_fix[0]))}); check again in a few minutes")
        elif not near and last_fix and ht(last_fix) < t - dt.timedelta(seconds=90) and all(
                last_fix.get(k) == p.get(k) for k in ("altitude", "speed", "course")):
            out.append(f"same position, altitude, speed and course as the fix at"
                       f" {local(ht(last_fix))}: probably a contact without a GPS fix (not yet in"
                       " history), shown with the old position; check again in a few minutes")
    return out


def show_position_checked(p, hist=None):
    show_position(p)
    for w in position_warnings(p, hist):
        warn(w)


def sos_states(api, imei):
    data = api.get("Emergency/State", IMEI=imei) or {}
    return {d.get("imei"): d.get("state") for d in data.get("devices") or []}


def pending_states(api, imei):
    data = api.get("Location/LocationRequest", IMEI=imei) or {}
    return {d.get("imei"): d.get("pending") for d in data.get("devices") or []}


PENDING_NOTE = ("a location request is open. Requests stay open up to 5 days (expiry seen"
                " 24 Dec 2026): the device answers when it next has sky view, possibly much later,"
                " and that answer is charged")
TRACK_NOTE = ("the plan may hold tracking to its own interval (usually 10 min; Flex plan) even"
              " if Garmin accepts a shorter one: after a few intervals, check the spacing of"
              " points with: inreach.py history --start " + dt.date.today().isoformat())


def imei_list(imei):
    try:
        return [int(x) for x in imei.split(",") if x]
    except ValueError:
        sys.exit(f"inreach: IMEIs must be numbers: {imei}")


def confirm(args, what):
    """Ask before a charged command. Returns False for --dry-run."""
    if args.dry_run:
        return False
    if args.yes:
        return True
    if not sys.stdin.isatty():
        sys.exit(f"inreach: {what} costs money; not sending without --yes (no terminal to ask)")
    ans = input(f"{what}: this is sent to the device and charged. Send? [y/N] ")
    return ans.strip().lower() in ("y", "yes")


# The API keeps no list of commands sent, so inreach.py keeps its own (path set in main by
# command_log_path): state, not config, so under $XDG_STATE_HOME, never in the public repository.
COMMAND_LOG = None
COMMAND_NAMES = {"Location/LocationRequest": "location request",
                 "Tracking/Tracking": "tracking", "Tracking/Interval": "tracking interval"}


def command_log_path(conf):
    # $INREACH_COMMAND_LOG, then command_log= in the config, then the XDG state folder.
    p = os.environ.get("INREACH_COMMAND_LOG") or conf.get("command_log")
    if not p:
        state = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
        p = os.path.join(state, "garmin", "commands.jsonl")
    return os.path.expanduser(p)


def log_command(path, body, answer):
    entry = {"time": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
             "path": path, "body": body, "answer": answer}
    try:
        os.makedirs(os.path.dirname(COMMAND_LOG) or ".", exist_ok=True)
        with open(COMMAND_LOG, "a") as fh:
            fh.write(json.dumps(entry) + "\n")
    except OSError as e:
        warn(f"could not write the command log {COMMAND_LOG}: {e} "
             "(set $INREACH_COMMAND_LOG or command_log= to log elsewhere)")


def read_commands():
    out = []
    try:
        with open(COMMAND_LOG) as fh:
            for line in fh:
                try:
                    e = json.loads(line)
                    e["_t"] = parse_time(e.get("time"))
                    if e["_t"]:
                        out.append(e)
                except ValueError:
                    pass
    except OSError:
        pass
    return out


def describe_command(e):
    name = COMMAND_NAMES.get(e.get("path"), e.get("path"))
    b = e.get("body") or {}
    if e.get("path") == "Tracking/Tracking":
        d = (b.get("devices") or [{}])[0]
        return f"tracking {'ON every %s s' % d.get('interval') if d.get('tracking') else 'OFF'}"
    if e.get("path") == "Tracking/Interval":
        return f"tracking interval {(b.get('devices') or [{}])[0].get('interval')} s"
    return name + (f" ({e['note']})" if e.get("note") else "")


def command_imeis(e):
    b = e.get("body") or {}
    if "imei" in b:
        return set(b["imei"])
    return {d.get("imei") for d in b.get("devices") or []}


def send(api, args, path, body, what):
    """POST after confirmation; with --dry-run, print the request instead."""
    if args.dry_run:
        print(f"dry run, not sent: POST {api.base}/{path}")
        print(json.dumps(body, indent=2))
        return None
    if not confirm(args, what):
        sys.exit("inreach: not sent")
    data = api.post(path, body)
    log_command(path, body, data)
    if args.json and data is not None:
        print(json.dumps(data, indent=2))
    return data


def last_positions(api, imei):
    data = api.get("Location/LastKnownLocation", IMEI=imei) or {}
    return {p.get("imei"): p for p in data.get("locations") or []}


def cmd_locate(api, args, imei):
    ids = imei_list(imei)
    before = last_positions(api, imei)
    print("Last known position (from Garmin's server):")
    if not before:
        print("  none")
    for p in before.values():
        show_position(p)
    hist = recent_history(api, imei) if before else None   # slow: after printing the position
    for p in before.values():
        for w in position_warnings(p, hist):
            warn(w)
    for i, st in sos_states(api, imei).items():
        if st:
            warn(f"IMEI {i} is in emergency state '{EMERGENCY.get(st, st)}': during an SOS the"
                 " device tracks by itself (every 1 min for 10 min, then every 10 min, per"
                 " Garmin, 23 Dec 2026); use inreach.py last")
    for i, pend in pending_states(api, imei).items():
        if pend:
            warn(f"IMEI {i}: {PENDING_NOTE}; another request may be charged again")
    body = {"imei": ids}
    asked_at = dt.datetime.now(dt.timezone.utc)
    data = send(api, args, "Location/LocationRequest", body, f"Location request for {imei}")
    if args.dry_run:
        return 0
    print(f"\nLocation request sent at {local(asked_at)}.")
    for d in (data or {}).get("devices") or []:
        state = "requested" if d.get("requested") else "NOT requested"
        print(f"  IMEI {d.get('imei')}: {state}, started {local(parse_time(d.get('startDate')))},"
              f" expires {local(parse_time(d.get('expirationDate')))}")
    if args.no_wait:
        print("Not waiting (--no-wait); check later with: inreach.py last")
        return 0

    def ts(p):
        return parse_time((p or {}).get("timestamp"))

    def key(p):
        # timestamp AND coordinates: Garmin's server has shown a new fix's timestamp with the
        # previous fix's coordinates for a while (24 Dec 2026), so either changing counts
        c = (p or {}).get("coordinate") or {}
        return (ts(p), c.get("latitude"), c.get("longitude"))

    def relative(p):
        t = ts(p)
        if not t:
            return ""
        d = int((t - asked_at).total_seconds())
        return f"  (fix taken {abs(d)} s {'after' if d >= 0 else 'before'} the request)"

    waiting = set(ids)
    seen = {i: key(before.get(i)) for i in ids}   # last (timestamp, lat, lon) shown
    deadline = time.monotonic() + args.wait * 60
    say(f"Waiting up to {args.wait} min until the request is no longer pending, checking every"
        f" {args.every} s (Ctrl-C stops waiting; the request stays with Garmin).")
    result = {}
    try:
        while waiting and time.monotonic() < deadline:
            time.sleep(args.every)
            now = last_positions(api, imei)
            pend = {d.get("imei"): d.get("pending")
                    for d in (api.get("Location/LocationRequest", IMEI=imei) or {}).get("devices") or []}
            stamp = dt.datetime.now().strftime("%H:%M:%S")
            for i in sorted(waiting):
                k = key(now.get(i))
                moved = now.get(i) is not None and k != seen[i]
                if moved:
                    seen[i] = k
                if pend.get(i):
                    if moved:  # a position arrived while the request is still open: show, keep waiting
                        print(f"  {stamp} position update for IMEI {i} (request still pending):")
                        show_position(now[i])
                    continue
                # request no longer pending: done for this device
                waiting.discard(i)
                if now.get(i) is not None and k != key(before.get(i)):
                    print(f"\n{stamp} request answered for IMEI {i}; latest position:")
                    show_position_checked(now[i], recent_history(api, imei))
                    print(relative(now[i]))
                    t = ts(now[i])
                    if t and t < asked_at:
                        warn("the fix was taken BEFORE the request: the device answered with a"
                             " fix it already had (seen 24 Dec 2026), so it is as old as shown,"
                             " not from the moment of the answer")
                    result[i] = "fix"
                else:
                    print()
                    say(f"{stamp} request for IMEI {i} is no longer pending, but the position"
                        " is unchanged since before the request (expired, cancelled, or the"
                        " device answered with the fix it already had):")
                    if now.get(i):
                        show_position(now[i])
                        print(relative(now[i]))
                    result[i] = "nofix"
            if waiting:
                left = max(0, int((deadline - time.monotonic()) / 60))
                print(f"  {stamp} still pending: {', '.join(map(str, sorted(waiting)))}"
                      f" (about {left} min left)")
    except KeyboardInterrupt:
        print("\nStopped waiting.")
        return 3
    if waiting:
        say(f"Still pending after {args.wait} min for {', '.join(map(str, sorted(waiting)))}."
            " The device may be off, indoors or without sky view.")
        warn(PENDING_NOTE + "; check with: inreach.py pending / last")
        return 3
    return 0 if all(v == "fix" for v in result.values()) else 4


def tracking_facts(d, now=None):
    """Tracking state from GET Tracking/Tracking: (line, warnings). The API gives tracking (on/off),
    interval and lastReport; a lastReport much older than the interval means points are missing
    (seen 24 Dec 2026: on, 600 s, last report 16:44, nothing for hours). Same rules as the app's
    trackingFacts (tauri-app/src/interpret.ts)."""
    now = now or dt.datetime.now(dt.timezone.utc)
    last = parse_time(d.get("lastReport"))
    if last is not None and last.tzinfo is None:
        last = last.replace(tzinfo=dt.timezone.utc)
    n = d.get("interval")
    line = (f"tracking {'ON' if d.get('tracking') else 'off'}, interval {n if n is not None else '?'} s"
            + (f", last report {local(last)} ({age(last)})" if last else ", no last report"))
    ws = []
    if d.get("tracking") and n and last:
        late = (now - last).total_seconds()
        if late > 2 * n + 300:
            ws.append(f"tracking is on every {duration(n)}, but the last report was {duration(late)}"
                      " ago: points are missing (device off, no sky view, or the device has not"
                      " applied the setting)")
    if d.get("tracking") and n and n > 3600:
        ws.append(f"interval {duration(n)}, not set from here. On 24 Dec 2026 this appeared after two"
                  " points while the device stood still; one possible cause (not confirmed): the device"
                  " slows tracking when it is not moving")
    return line, ws


TRACK_PATHS = ("Tracking/Tracking", "Tracking/Interval")


def last_tracking_command(cmds, imei):
    mine = [e for e in cmds if e.get("path") in TRACK_PATHS and imei in command_imeis(e)
            and parse_time(e.get("time"))]
    return max(mine, key=lambda e: parse_time(e["time"])) if mine else None


def tracking_command_check(cmd, imei, hist, now=None, garmin=None):
    """What became of the last tracking command: (state, line, warnings). Garmin's tracking state
    shows what it stored, not what the device does (seen 24 Dec 2026: a command at 17:47 accepted,
    the device never applied it), so only points prove that tracking runs. garmin is Garmin's
    stored state for this IMEI (GET Tracking/Tracking), used to notice tracking switched on or off
    elsewhere. Same rules as the app's trackingCommandCheck (tauri-app/src/interpret.ts)."""
    elsewhere = "switched on elsewhere (on the device or on explore.garmin.com)"
    if not cmd:
        if garmin and garmin.get("tracking"):
            return ("on-elsewhere", "Garmin shows tracking ON, but no tracking command was sent from here"
                    f" or from inreach.py: {elsewhere}", [])
        return None
    if hist is None:
        return None
    now = now or dt.datetime.now(dt.timezone.utc)
    tc = parse_time(cmd["time"])
    dev = next((d for d in (cmd.get("body") or {}).get("devices") or [] if d.get("imei") == imei), {})
    on = True if cmd["path"] == "Tracking/Interval" else bool(dev.get("tracking"))
    n = dev.get("interval") or 600
    what = f"{describe_command(cmd)} at {local(tc)}"

    def ts(x):
        t = parse_time(x.get("timestamp"))
        return t.replace(tzinfo=dt.timezone.utc) if t and t.tzinfo is None else t
    after = sorted(ts(x) for x in hist if x.get("imei") in (None, imei) and is_fix(x) and ts(x) > tc)
    since = (now - tc).total_seconds()
    grace = n + 300
    if not on:
        if garmin and garmin.get("tracking"):
            return ("on-elsewhere", f"{what}, but Garmin now shows tracking ON: {elsewhere}, or Garmin has"
                    " not taken the off", [])
        late = [t for t in after if t > tc + dt.timedelta(seconds=grace)]
        if late:
            return ("off-points", f"{what}: points still arrive (last {local(late[-1])})",
                    ["points came after the off command and its grace time: either the device has not"
                     " received the off (a manual message check makes it fetch commands), or tracking"
                     f" was {elsewhere}"])
        return ("off", f"{what}: no points since (the API cannot confirm off any other way)", [])
    if garmin is not None and garmin.get("tracking") is False:
        return ("off-elsewhere", f"{what}, but Garmin now shows tracking off: switched off elsewhere"
                " (on the device or on explore.garmin.com)", [])
    if not after:
        if since <= grace:
            return ("accepted", f"{what}: accepted by Garmin, not yet confirmed by the device (first"
                    f" point expected within about {duration(grace)})", [])
        return ("not-applied", f"{what}: no point since ({duration(since)} ago)",
                [f"no point since the command, {duration(since)} ago: the device has probably not"
                 " received or applied it (seen 24 Dec 2026). A manual message check on the device"
                 " makes it fetch commands"])
    first, last = after[0], after[-1]
    line = (f"{what}: device confirmed, first point {local(first)} ({duration((first - tc).total_seconds())}"
            f" after the command), {len(after)} point(s) since, last {local(last)}")
    gap = (now - last).total_seconds()
    if gap > grace:
        return ("stopped", line, [f"points stopped: none for {duration(gap)}, although the interval is"
                                  f" {duration(n)} (seen 24 Dec 2026, after two points)"])
    return ("confirmed", line, [])


def show_command_check(imei, hist, garmin=None):
    c = tracking_command_check(last_tracking_command(read_commands(), imei), imei, hist, garmin=garmin)
    if c:
        say(f"last tracking command: {c[1]}", indent="  ", hang="    ")
        for w in c[2]:
            warn(w)
    elif hist is None:
        warn("could not check the last tracking command against history (Garmin slow)")


def check_interval(n):
    if not 30 <= n <= 65535:
        sys.exit(f"inreach: interval must be 30-65535 s, not {n}")
    return n


def cmd_track(api, args, imei):
    ids = imei_list(imei)
    for i, st in sos_states(api, imei).items():
        if st == 2:
            sys.exit(f"inreach: IMEI {i} is in SOS: Garmin refuses tracking commands then (HTTP 500,"
                     " IPC guide); the device tracks by itself during an SOS")
    if args.action == "interval":
        if args.secs is None:
            sys.exit("inreach: track interval needs SECS")
        n = check_interval(args.secs)
        body = {"devices": [{"imei": i, "interval": n} for i in ids]}
        send(api, args, "Tracking/Interval", body, f"Tracking interval {n} s for {imei}")
        what = f"interval set to {n} s"
    else:
        on = args.action == "on"
        n = check_interval(args.interval)
        body = {"devices": [{"imei": i, "tracking": on, "interval": n} for i in ids]}
        send(api, args, "Tracking/Tracking", body,
             f"Tracking {'ON every %d s' % n if on else 'OFF'} for {imei}")
        what = f"tracking {'on, every %d s' % n if on else 'off'}"
    if not args.dry_run:
        say(f"Sent: {what}. It takes effect when the device next hears from the satellite;"
            " check with: inreach.py tracking / last")
        if args.action != "off":
            warn(TRACK_NOTE)
            warn("tracking stays on until: inreach.py track off (each point is charged)")
    return 0


OLC_ALPHABET = "23456789CFGHJMPQRVWX"


def plus_code(lat, lon):
    """Open Location Code ("plus code"), 10 digits (about 14 x 14 m), e.g. 9C3XGV4C+WV"""
    lat = min(max(lat, -90.0), 90.0)
    lon = (lon + 180.0) % 360.0 - 180.0
    # integer arithmetic as in the reference implementation (2.5e7 / 8000 = 3125, 8.192e6 / 8000 = 1024)
    la = int(round((lat + 90) * 2.5e7)) // 3125
    lo = int(round((lon + 180) * 8.192e6)) // 1024
    la = min(la, 180 * 8000 - 1)                 # lat 90 belongs to the cell below
    digits = []
    for _ in range(5):
        digits.append(OLC_ALPHABET[lo % 20])
        digits.append(OLC_ALPHABET[la % 20])
        la //= 20
        lo //= 20
    code = "".join(reversed(digits))
    return code[:8] + "+" + code[8:]


COMPASS = ("N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW")


def compass(deg):
    return COMPASS[int(round((deg % 360) / 22.5)) % 16]


def distance_bearing(a, b):
    """Great-circle distance in km and initial bearing in degrees from a to b (lat, lon)."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    km = 2 * 6371.0088 * math.asin(min(1.0, math.sqrt(h)))
    y = math.sin(lo2 - lo1) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(lo2 - lo1)
    return km, (math.degrees(math.atan2(y, x)) + 360) % 360


def duration(sec):
    sec = int(abs(sec))
    d, r = divmod(sec, 86400)
    h, r = divmod(r, 3600)
    m, s_ = divmod(r, 60)
    if d:
        return f"{d} d {h} h {m} min"
    if h:
        return f"{h} h {m} min"
    if m:
        return f"{m} min {s_} s"
    return f"{s_} s"


def show_position(p, prev=None, delta=False):
    """Print a position. With delta=True, add a 4th line: time, distance and heading since prev."""
    t = parse_time(p.get("timestamp"))
    c = p.get("coordinate") or {}
    lat, lon = c.get("latitude"), c.get("longitude")
    say(f"IMEI {p.get('imei')}: {local(t)} ({age(t)})")
    if lat is not None and not is_fix(p):
        say("contact without a GPS fix: no position in this record", indent="  ", hang="    ")
        if delta and prev is not None:
            pt = parse_time(prev.get("timestamp"))
            if t and pt:
                say(f"since previous fix: +{duration((t - pt).total_seconds())}",
                    indent="  ", hang="    ")
        return
    if lat is not None:
        extra = []
        if p.get("altitude") is not None:
            extra.append(keep(f"altitude {p['altitude']} m"))
        if p.get("speed") is not None:
            extra.append(keep(f"speed {p['speed']} km/h = {p['speed'] / 3.6:.1f} m/s"))
        if p.get("course") is not None:
            extra.append(f"course {p['course']}°={compass(p['course'])}")
        if p.get("gpsFixStatus") is not None:
            f = p["gpsFixStatus"]
            extra.append(keep(f"GPS: {FIX_STATUS[f]}") if f in FIX_STATUS
                         else f"GPS fix status {f} (not documented)")
        say(keep(f"{lat:.6f}, {lon:.6f}") + f"  {plus_code(lat, lon)}"
            + (f"  ({', '.join(extra)})" if extra else ""), indent="  ", hang="    ")
        print(f"  {map_link(c)}")
        if delta:
            pc = (prev or {}).get("coordinate") or {}
            pt = parse_time((prev or {}).get("timestamp"))
            if prev is None or pc.get("latitude") is None:
                print("  first point in this range")
            else:
                km, brg = distance_bearing((pc["latitude"], pc["longitude"]), (lat, lon))
                secs = (t - pt).total_seconds() if t and pt else None
                parts = [keep(f"+{duration(secs)}") if secs is not None else "time unknown",
                         keep(f"{km:.2f} km") if km >= 0.1 else keep(f"{km * 1000:.0f} m")]
                if km * 1000 >= 20:   # below ~20 m the heading is GPS noise
                    parts.append(keep(f"heading {brg:.0f}°={compass(brg)}"))
                if secs and 0 < secs <= 3 * 3600 and km * 1000 >= 20:   # meaningless over long gaps
                    parts.append(keep(f"avg {km / (secs / 3600):.1f} km/h"))
                say("since previous: " + ", ".join(parts), indent="  ", hang="    ")
    else:
        print("  no coordinate")
    if p.get("textMessage"):
        print(f"  message: {p['textMessage']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", help="config file (key=, imei=, url=)")
    ap.add_argument("--imei", help="IMEI(s), comma-separated; overrides imei= in the config")
    ap.add_argument("--timeout", type=int, default=30, help="seconds to wait for Garmin (default 30)")
    ap.add_argument("--json", action="store_true", help="print the API's JSON instead")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("last", help="last known position")
    sub.add_parser("sos", help="emergency state")
    sub.add_parser("tracking", help="tracking on/off, interval, last report")
    sub.add_parser("pending", help="pending location requests")
    sub.add_parser("status", help="everything free at once: position (checked), SOS, request, tracking")
    h = sub.add_parser("history", help="positions and messages between two dates",
                       description="Positions and messages between two dates (free). Each point shows"
                       " a plus code, the course as a compass point, and time, distance and heading"
                       " since the previous point. Long ranges can time out: use --timeout.")
    h.add_argument("--start", default=(dt.date.today() - dt.timedelta(days=7)).isoformat(),
                   help="start date, YYYY-MM-DD (default: 7 days ago)")
    h.add_argument("--end", default=(dt.date.today() + dt.timedelta(days=1)).isoformat(),
                   help="end date, YYYY-MM-DD (default: tomorrow)")
    lo = sub.add_parser("locate", help="ask the device for a fresh fix and wait for it (charged)",
                        description="Show the last known position, send a location request to the"
                        " device (charged), then check every --every seconds (free) until the request"
                        " is no longer pending. Requests cannot be cancelled and stay open up to"
                        " 5 days. Exit 0 answered, 3 still pending after --wait, 4 cleared without"
                        " a changed position.")
    lo.add_argument("--wait", type=int, default=15, help="minutes to wait for the fix (default 15)")
    lo.add_argument("--every", type=int, default=30, help="seconds between checks (default 30)")
    lo.add_argument("--no-wait", action="store_true", help="send the request and return")
    tr = sub.add_parser("track", help="switch tracking on/off or set its interval (charged)",
                        description="Switch tracking on or off, or change the interval (charged; each"
                        " point is charged too). The plan may hold tracking to its own interval"
                        " (usually 10 min): check the spacing with 'history'. Refused while the"
                        " device is in SOS.",
                        epilog="examples: track on -i 60 | track off | track interval 300")
    tr.add_argument("action", choices=("on", "off", "interval"))
    tr.add_argument("secs", nargs="?", type=int, help="for 'interval': seconds, 30-65535")
    tr.add_argument("-i", "--interval", type=int, default=600,
                    help="for 'on'/'off': interval in seconds, 30-65535 (default 600)")
    for c in (lo, tr):
        c.add_argument("--yes", action="store_true", help="send without asking")
        c.add_argument("--dry-run", action="store_true", help="show the request, send nothing")
    r = sub.add_parser("raw", help="any GET path, printed as JSON")
    r.add_argument("path", help="e.g. Location/LastKnownLocation")
    r.add_argument("param", nargs="*", help="NAME=VALUE query parameters")
    args = ap.parse_args()
    sys.stdout.reconfigure(line_buffering=True)   # progress shows at once, even when piped
    global WARN_TO_STDERR
    WARN_TO_STDERR = args.json                      # keep --json output clean

    conf = load_config(args.config)
    global COMMAND_LOG
    COMMAND_LOG = command_log_path(conf)
    warn_expiry(conf)
    api = Api(conf, args.timeout)

    if args.cmd == "raw":
        params = dict(p.split("=", 1) for p in args.param)
        print(json.dumps(api.get(args.path, **params), indent=2))
        return

    imei = need_imei(args, conf)
    if args.cmd == "locate":
        sys.exit(cmd_locate(api, args, imei))
    if args.cmd == "track":
        sys.exit(cmd_track(api, args, imei))
    if args.cmd == "status":
        hist = recent_history(api, imei)
        for p in last_positions(api, imei).values():
            show_position_checked(p, hist)
        sos, pend = sos_states(api, imei), pending_states(api, imei)
        trk = {d.get("imei"): d for d in
               (api.get("Tracking/Tracking", IMEI=imei) or {}).get("devices") or []}
        for i in imei_list(imei):
            line, ws = tracking_facts(trk[i]) if i in trk else ("no tracking state", [])
            say(f"IMEI {i}: SOS {EMERGENCY.get(sos.get(i), sos.get(i))}; location request"
                f" {'PENDING' if pend.get(i) else 'none'}; {line}")
            if sos.get(i):
                warn("emergency state is set")
            if pend.get(i):
                warn(PENDING_NOTE)
            for w in ws:
                warn(w)
            show_command_check(i, hist, trk.get(i))
        if hist is None:
            warn("history not checked (Garmin slow)")
        return
    if args.cmd == "last":
        data = api.get("Location/LastKnownLocation", IMEI=imei)
    elif args.cmd == "sos":
        data = api.get("Emergency/State", IMEI=imei)
    elif args.cmd == "tracking":
        data = api.get("Tracking/Tracking", IMEI=imei)
    elif args.cmd == "pending":
        data = api.get("Location/LocationRequest", IMEI=imei)
    else:
        data = api.get("Location/History", IMEIs=imei, Start=args.start, End=args.end)

    if args.json:
        print(json.dumps(data, indent=2))
        return
    data = data or {}

    if args.cmd == "last":
        locs = data.get("locations") or []
        if not locs:
            print("no position known")
        hist = recent_history(api, imei) if locs else None
        for p in locs:
            show_position_checked(p, hist)
        if locs and hist is None:
            warn("could not compare with history (Garmin slow): a newer timestamp alone does not"
                 " prove a new position")
    elif args.cmd == "sos":
        for d in data.get("devices") or []:
            print(f"IMEI {d.get('imei')}: {EMERGENCY.get(d.get('state'), d.get('state'))}")
    elif args.cmd == "tracking":
        devs = data.get("devices") or []
        hist = recent_history(api, imei, days=2) if devs else None
        for d in devs:
            line, ws = tracking_facts(d)
            print(f"IMEI {d.get('imei')}: {line}")
            for w in ws:
                warn(w)
            show_command_check(d.get("imei"), hist, d)
    elif args.cmd == "pending":
        devs = data.get("devices") or []
        if not devs:
            print("no location requests")
        for d in devs:
            state = "pending" if d.get("pending") else "not pending"
            print(f"IMEI {d.get('imei')}: {state}")
            if d.get("pending"):
                warn(PENDING_NOTE)
                if not d.get("startDate"):
                    warn("Garmin gives no start or expiry date here (only in the answer to the"
                         " request itself)")
    else:
        items = data.get("historyItems") or []
        utc = dt.timezone.utc
        lo = dt.datetime.fromisoformat(args.start).replace(tzinfo=utc) - dt.timedelta(hours=14)
        hi = dt.datetime.fromisoformat(args.end).replace(tzinfo=utc) + dt.timedelta(hours=14)
        wanted = set(imei_list(imei))
        cmds = [e for e in read_commands() if lo <= e["_t"] <= hi and command_imeis(e) & wanted]
        print(f"{len(items)} item(s) from {args.start} to {args.end}"
              + (f", and {len(cmds)} command(s) sent by inreach.py" if cmds else ""))
        rows = [(parse_time(x.get("timestamp")) or dt.datetime.min.replace(tzinfo=utc), 0, x)
                for x in items] + [(e["_t"], 1, e) for e in cmds]
        prev, last_cmd = {}, None
        for t, kind, x in sorted(rows, key=lambda r: (r[0], r[1])):
            if kind == 1:
                say(f">> {local(t)}  sent: {describe_command(x)}  ({x.get('source') or 'inreach.py'})")
                last_cmd = x
                continue
            show_position(x, prev.get(x.get("imei")), delta=True)
            if last_cmd is not None:
                say(f"after the last command ({describe_command(last_cmd)}):"
                    f" +{duration((t - last_cmd['_t']).total_seconds())}", indent="  ", hang="    ")
            if is_fix(x):            # contacts without a fix do not count as positions
                prev[x.get("imei")] = x
        # what is open now (the API keeps no list of past requests)
        pend, trk = pending_states(api, imei), {d.get("imei"): d for d in
                                               (api.get("Tracking/Tracking", IMEI=imei) or {}).get("devices") or []}
        print()
        for i in sorted(wanted):
            sent = [e for e in read_commands() if i in command_imeis(e)
                    and e.get("path") == "Location/LocationRequest"]
            if pend.get(i):
                since = (f", sent {local(sent[-1]['_t'])} ({age(sent[-1]['_t'])})" if sent else "")
                say(f"NOW: location request OPEN for IMEI {i}{since}")
            else:
                say(f"NOW: no open location request for IMEI {i}")
            if i in trk:
                line, ws = tracking_facts(trk[i])
                say(f"NOW: {line}")
                for w in ws:
                    warn(w)
            else:
                say(f"NOW: no tracking state for IMEI {i}")


if __name__ == "__main__":
    try:
        main()
    except ApiError as e:
        sys.exit(f"inreach: {e}")
    except BrokenPipeError:            # e.g. piped into head: stop quietly
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        sys.exit(1)
