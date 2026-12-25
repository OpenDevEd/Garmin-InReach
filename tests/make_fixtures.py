#!/usr/bin/env python3
"""Build the test fixtures in tests/fixtures/ from real API answers, made safe to publish.

    python3 tests/make_fixtures.py RAW_DIR

RAW_DIR holds answers saved with inreach.py --json (never committed):
  history.json   inreach.py --json history --start 2026-12-24 --end 2026-12-25
  last.json      inreach.py --json last
  commands.jsonl the command log

Sanitising: every IMEI becomes FAKE_IMEI, and every position is moved by one offset so that the
first fix lands at TARGET (North Sea), which keeps distances and timings. The offset depends on
the raw data and is not stored. Cases marked "reconstructed" rebuild what was
seen on 24 Dec 2026 (notes in RESUME/README) where the answer itself was not saved.
"""
import copy
import datetime as dt
import json
import os
import sys

FAKE_IMEI = 300000000000001
# Every position is moved so that the first fix in the raw history lands here (open sea). The
# offset is worked out from the raw data each time and never written down, so the published
# positions cannot be shifted back.
TARGET = (54.5, 3.0)
DLAT = DLON = 0.0


def ms(iso_utc_ms):
    return f"/Date({iso_utc_ms})/"


def clean(obj):
    """Replace IMEIs and shift coordinates, anywhere in an API answer."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k == "imei":
                out[k] = [FAKE_IMEI for _ in v] if isinstance(v, list) else FAKE_IMEI
            elif k == "coordinate" and isinstance(v, dict) and v.get("latitude") not in (None, 0):
                out[k] = {"latitude": round(v["latitude"] + DLAT, 6),
                          "longitude": round(v["longitude"] + DLON, 6)}
            else:
                out[k] = clean(v)
        return out
    if isinstance(obj, list):
        return [clean(x) for x in obj]
    return obj


def at(items, stamp_ms):
    return next(x for x in items if x["timestamp"] == ms(stamp_ms))


def main(raw):
    global DLAT, DLON
    raw_hist = json.load(open(os.path.join(raw, "history.json")))["historyItems"]
    first = min((x for x in raw_hist if (x.get("coordinate") or {}).get("latitude") not in (None, 0)),
                key=lambda x: x["timestamp"])
    DLAT = TARGET[0] - first["coordinate"]["latitude"]
    DLON = TARGET[1] - first["coordinate"]["longitude"]
    hist = clean({"historyItems": raw_hist})["historyItems"]
    last = clean(json.load(open(os.path.join(raw, "last.json"))))
    cmds = [clean(json.loads(l)) for l in open(os.path.join(raw, "commands.jsonl")) if l.strip()]
    hist.sort(key=lambda x: x["timestamp"])
    tz = "Europe/Berlin"
    fx = {}

    # 1. The whole day of 24 Dec, as the API showed it at 16:49 and after: tracking ON, 14400 s,
    #    last report 16:44:45, and nothing since (checked at 19:13).
    fx["day-2026-12-24"] = {
        "description": "Real history of 24 Dec 2026 (sanitised), last known 16:44:45, tracking as "
                       "the API showed it from 16:49 (on, 14400 s), read at 19:13.",
        "now": "2026-12-24T19:13:00+01:00", "tz": tz,
        "last": last, "history": {"historyItems": hist},
        "tracking": {"devices": [{"imei": FAKE_IMEI, "tracking": True, "interval": 14400,
                                  "lastReport": "2026-12-24T15:44:45"}]},
        "commands": [c for c in cmds if c["time"] < "2026-12-25"],
    }

    # 2. 15:06:59, a message check: history has a record without a fix (status 1, 0/0, -422 m),
    #    and last known shows that time with the 12:31 fix's coordinates (reconstructed).
    fix1231 = at(hist, 1798111860000)
    contact = next(x for x in hist if x["gpsFixStatus"] == 1)
    lk = copy.deepcopy(fix1231)
    lk["timestamp"] = contact["timestamp"]
    fx["contact-without-fix"] = {
        "description": "Reconstructed: message check at 15:06:59 shows in last known with the "
                       "12:31 coordinates; history has the contact without a fix.",
        "now": "2026-12-24T15:08:00+01:00", "tz": tz,
        "last": {"locations": [lk]},
        "history": {"historyItems": [x for x in hist if x["timestamp"] <= contact["timestamp"]]},
        "tracking": {"devices": [{"imei": FAKE_IMEI, "tracking": False, "interval": 600,
                                  "lastReport": "2026-12-24T14:06:59"}]},
        "commands": [],
    }

    # 3. The same, read before the contact reached history: identical to an older fix.
    fx["same-as-older-fix"] = {
        "description": "Reconstructed: as contact-without-fix, but history does not have the "
                       "contact yet.",
        "now": "2026-12-24T15:08:00+01:00", "tz": tz,
        "last": {"locations": [lk]},
        "history": {"historyItems": [x for x in hist if x["timestamp"] < contact["timestamp"]]},
        "tracking": {"devices": []}, "commands": [],
    }

    # 4. 11:32 on 24 Dec: last known had a new time (11:31:15) with the previous day's
    #    coordinates; history already had the 11:31:00 fix at the new place (reconstructed).
    first = hist[0]
    lk4 = copy.deepcopy(first)
    lk4["timestamp"] = ms(1798108275000)                       # 11:31:15 CET
    lk4["coordinate"] = {"latitude": round(first["coordinate"]["latitude"] - 0.12, 6),
                         "longitude": round(first["coordinate"]["longitude"] + 0.05, 6)}
    fx["new-time-old-place"] = {
        "description": "Reconstructed: last known shows a new time with an older place; history "
                       "has a fix 15 s earlier somewhere else.",
        "now": "2026-12-24T11:32:00+01:00", "tz": tz,
        "last": {"locations": [lk4]}, "history": {"historyItems": [first]},
        "tracking": {"devices": []}, "commands": [],
    }

    # 5. A day later: old fix, tracking off.
    fx["next-day"] = {
        "description": "Real last known and tracking as read on 25 Dec 2026 (sanitised).",
        "now": "2026-12-25T18:00:00+01:00", "tz": tz,
        "last": last, "history": {"historyItems": hist},
        "tracking": {"devices": [{"imei": FAKE_IMEI, "tracking": False, "interval": 600,
                                  "lastReport": "2026-12-24T15:44:45"}]},
        "commands": cmds,
    }

    # 6. Synthetic: a drive with tracking every 10 min (moving, headings, speeds, a 2D fix and an
    #    unknown fix status), tracking on and up to date.
    base, t0 = hist[0], 1798200000000
    drive = []
    for i, (dla, dlo, speed, course, fix) in enumerate(
            [(0, 0, 0, 0, 4), (0.010, 0.012, 48, 37, 4), (0.021, 0.030, 61, 48, 3),
             (0.021, 0.030, 0, 0, 0), (0.035, 0.061, 72, 63, 4)]):
        p = copy.deepcopy(base)
        p.update(timestamp=ms(t0 + i * 600000), speed=speed, course=course, gpsFixStatus=fix,
                 altitude=20 + i)
        p["coordinate"] = {"latitude": round(base["coordinate"]["latitude"] + dla, 6),
                           "longitude": round(base["coordinate"]["longitude"] + dlo, 6)}
        drive.append(p)
    fx["synthetic-drive"] = {
        "description": "Synthetic: five points 10 min apart while driving, with a 2D fix and a "
                       "fix status 0; tracking on, last report 4 min before now.",
        "now": "2026-12-25T13:44:00+01:00", "tz": tz,      # points 13:00 to 13:40 CET
        "last": {"locations": [drive[-1]]}, "history": {"historyItems": drive},
        "tracking": {"devices": [{"imei": FAKE_IMEI, "tracking": True, "interval": 600,
                                  "lastReport": "2026-12-25T12:40:00"}]},
        "commands": [{"time": "2026-12-25T11:58:00+00:00", "path": "Tracking/Tracking",
                      "body": {"devices": [{"imei": FAKE_IMEI, "tracking": True, "interval": 600}]},
                      "answer": None, "source": "tauri-app"}],
    }

    # 7. The same drive read 1 h 20 min after the last point: tracking on, points missing.
    fx["tracking-late"] = dict(copy.deepcopy(fx["synthetic-drive"]), now="2026-12-25T15:00:00+01:00",
                               description="Synthetic: the drive read at 15:00, 80 min after the last "
                                           "point, tracking still on every 600 s.")

    # 8-11. The 24 Dec tracking test seen at different moments (history and commands up to then):
    #    16:34 accepted, 16:40 confirmed, 17:30 stopped (the 14400 s evening), 18:14 not applied.
    def upto(now_iso, desc, tracking):
        now_ms = int(dt.datetime.fromisoformat(now_iso).timestamp() * 1000)
        items = [x for x in hist if int(x["timestamp"][6:-2]) <= now_ms]
        return {"description": desc, "now": now_iso, "tz": tz,
                "last": {"locations": [items[-1]]}, "history": {"historyItems": items},
                "tracking": {"devices": [dict(tracking, imei=FAKE_IMEI)]},
                "commands": [c for c in cmds
                             if dt.datetime.fromisoformat(c["time"]).timestamp() * 1000 <= now_ms]}
    fx["track-accepted"] = upto("2026-12-24T16:34:00+01:00", "24 Dec 16:34: track on sent 16:33, no point yet.",
                                {"tracking": True, "interval": 600, "lastReport": "2026-12-24T15:31:00"})
    fx["track-confirmed"] = upto("2026-12-24T16:40:00+01:00", "24 Dec 16:40: first point 16:34:45.",
                                 {"tracking": True, "interval": 600, "lastReport": "2026-12-24T15:34:45"})
    fx["track-stopped"] = upto("2026-12-24T17:30:00+01:00", "24 Dec 17:30: two points, then none; API shows 14400 s.",
                               {"tracking": True, "interval": 14400, "lastReport": "2026-12-24T15:44:45"})
    fx["track-not-applied"] = upto("2026-12-24T18:14:40+01:00", "24 Dec 18:14: track on sent 17:47, no point.",
                                   {"tracking": True, "interval": 600, "lastReport": "2026-12-24T15:44:45"})

    # 12-15. Tracking changed elsewhere (synthetic, on the drive): Garmin shows ON with no command
    #    from here; ON after our off; off after our on; points after our off while Garmin shows off.
    drive_fx = fx["synthetic-drive"]
    on_cmd = drive_fx["commands"][0]
    off_cmd = dict(copy.deepcopy(on_cmd), time="2026-12-25T12:10:00+00:00")   # 13:10 CET
    off_cmd["body"]["devices"][0]["tracking"] = False
    def variant(desc, commands, tracking):
        return dict(copy.deepcopy(drive_fx), description=desc, commands=commands,
                    tracking={"devices": [dict(tracking, imei=FAKE_IMEI)]})
    fx["on-elsewhere-no-command"] = variant("Synthetic: Garmin shows tracking ON; no command from here.", [],
                                            {"tracking": True, "interval": 600, "lastReport": "2026-12-25T12:40:00"})
    fx["on-elsewhere-after-off"] = variant("Synthetic: our last command was OFF; Garmin shows ON.", [on_cmd, off_cmd],
                                           {"tracking": True, "interval": 600, "lastReport": "2026-12-25T12:40:00"})
    fx["off-elsewhere"] = variant("Synthetic: our last command was ON; Garmin shows off.", [on_cmd],
                                  {"tracking": False, "interval": 600, "lastReport": "2026-12-25T12:40:00"})
    fx["off-points"] = variant("Synthetic: our last command was OFF, Garmin shows off, points still came.",
                               [on_cmd, off_cmd], {"tracking": False, "interval": 600, "lastReport": "2026-12-25T12:40:00"})

    out = os.path.join(os.path.dirname(os.path.realpath(__file__)), "fixtures")
    os.makedirs(out, exist_ok=True)
    for name, f in fx.items():
        with open(os.path.join(out, name + ".json"), "w") as fh:
            json.dump(f, fh, indent=1)
            fh.write("\n")
    print(f"{len(fx)} fixtures written to {out}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
