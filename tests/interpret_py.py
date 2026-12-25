#!/usr/bin/env python3
"""What inreach.py makes of a fixture, as JSON (compared with interpret_ts.mts by parity.sh).

    TZ=Europe/Berlin python3 tests/interpret_py.py tests/fixtures/NAME.json
"""
import contextlib
import datetime as dt
import io
import json
import os
import sys
import types

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "python-script"))
sys.dont_write_bytecode = True
import inreach  # noqa: E402

fx = json.load(open(sys.argv[1]))
NOW = dt.datetime.fromisoformat(fx["now"])


class FixedDT(dt.datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz else NOW.astimezone()


# The fixture's "now" for every age and warning (inreach.py reads dt.datetime.now()).
inreach.dt = types.SimpleNamespace(datetime=FixedDT, timezone=dt.timezone, timedelta=dt.timedelta,
                                   date=dt.date)


def printed(f, *a, **k):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        f(*a, **k)
    # Strip indentation; drop the map link (the app shows it as a link, not a line).
    return [l.strip() for l in buf.getvalue().replace(inreach.NBSP, " ").splitlines()
            if l.strip() and not l.strip().startswith("https://")]


hist = fx["history"]["historyItems"]
out = {"last": [], "history": [], "tracking": [], "commands": []}
for p in fx["last"].get("locations") or []:
    out["last"].append({"lines": printed(inreach.show_position, p),
                        "warnings": inreach.position_warnings(p, hist)})
prev = {}
for x in sorted(hist, key=lambda x: inreach.parse_time(x["timestamp"])):
    out["history"].append(printed(inreach.show_position, x, prev.get(x.get("imei")), delta=True))
    if inreach.is_fix(x):
        prev[x.get("imei")] = x
for d in fx["tracking"].get("devices") or []:
    line, ws = inreach.tracking_facts(d, now=NOW)
    out["tracking"].append({"line": line, "warnings": ws})
out["commands"] = [inreach.describe_command(e) for e in fx["commands"]]
imeis = sorted({d["imei"] for d in fx["tracking"].get("devices") or []}
               | {p["imei"] for p in fx["last"].get("locations") or []})
out["commandCheck"] = []
for i in imeis:
    garmin = next((d for d in fx["tracking"].get("devices") or [] if d["imei"] == i), None)
    c = inreach.tracking_command_check(inreach.last_tracking_command(fx["commands"], i), i, hist, now=NOW,
                                       garmin=garmin)
    out["commandCheck"].append(c and {"state": c[0], "line": c[1], "warnings": c[2]})
print(json.dumps(out, indent=1, ensure_ascii=False))
