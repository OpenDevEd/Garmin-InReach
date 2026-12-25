// What the app makes of Garmin's answers. A port of the interpretation in
// python-script/inreach.py: keep the two in step (same rules, same wording where possible).
// No I/O here: plain functions on the API's JSON, so they can be tested on saved answers.

export const FIX_STATUS: Record<number, string> = {
  0: "unknown", 1: "no fix", 2: "fix", 3: "2D fix", 4: "3D fix", 5: "DGPS fix",
};
export const EMERGENCY: Record<number, string> = { 0: "none", 1: "heightened risk", 2: "EMERGENCY" };
export const COMMAND_NAMES: Record<string, string> = {
  "Location/LocationRequest": "location request",
  "Tracking/Tracking": "tracking",
  "Tracking/Interval": "tracking interval",
};

export interface Coordinate { latitude?: number | null; longitude?: number | null }
export interface Position {
  imei?: number;
  timestamp?: string;
  coordinate?: Coordinate;
  altitude?: number | null;
  speed?: number | null;
  course?: number | null;
  gpsFixStatus?: number | null;
  textMessage?: string;
}
export interface CommandEntry {
  time: string;
  path: string;
  body: any;
  answer?: any;
  source?: string;
  note?: string;
}

/** Garmin's times: "/Date(ms)/" (V1 style, still used by V2) or ISO 8601; no zone means UTC. */
export function parseTime(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^\\?\/Date\((-?\d+)([+-]\d{4})?\)\\?\/$/.exec(s);
  if (m) return new Date(Number(m[1]));
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

export function age(t: Date | null, now = new Date()): string {
  if (!t) return "unknown age";
  const s = Math.floor((now.getTime() - t.getTime()) / 1000);
  if (s < 0) return "in the future?";
  for (const [unit, n] of [["d", 86400], ["h", 3600], ["min", 60]] as const) {
    if (s >= n) return `${Math.floor(s / n)} ${unit} ago`;
  }
  return `${s} s ago`;
}

/** Local time, e.g. 2026-12-24 16:31:00 CET. */
export function local(t: Date | null): string {
  if (!t) return "-";
  const p = (n: number) => String(n).padStart(2, "0");
  const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" })
    .formatToParts(t).find((x) => x.type === "timeZoneName")?.value ?? "";
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ` +
    `${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())} ${zone}`;
}

export function duration(sec: number): string {
  sec = Math.floor(Math.abs(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (d) return `${d} d ${h} h ${m} min`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s} s`;
  return `${s} s`;
}

export function coords(p: Position | null | undefined): [number | null, number | null] {
  const c = p?.coordinate ?? {};
  return [c.latitude ?? null, c.longitude ?? null];
}

export function samePlace(a: Position, b: Position, eps = 1e-5): boolean {
  const [la, lo] = coords(a), [lb, lob] = coords(b);
  return la !== null && lo !== null && lb !== null && lob !== null &&
    Math.abs(la - lb) < eps && Math.abs(lo - lob) < eps;
}

/** A record with a real position. A contact without a GPS fix (e.g. a message check) comes as
 *  gpsFixStatus 1, latitude/longitude 0/0, altitude -422 (seen 24 Dec 2026). */
export function isFix(p: Position | null | undefined): boolean {
  const [la, lo] = coords(p);
  return la !== null && !(la === 0 && lo === 0) && p?.gpsFixStatus !== 1;
}

const OLC = "23456789CFGHJMPQRVWX";
/** Open Location Code ("plus code"), 10 digits (about 14 x 14 m). */
export function plusCode(lat: number, lon: number): string {
  lat = Math.min(Math.max(lat, -90), 90);
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  let la = Math.floor(Math.round((lat + 90) * 2.5e7) / 3125);
  let lo = Math.floor(Math.round((lon + 180) * 8.192e6) / 1024);
  la = Math.min(la, 180 * 8000 - 1);
  const digits: string[] = [];
  for (let i = 0; i < 5; i++) {
    digits.push(OLC[lo % 20], OLC[la % 20]);
    la = Math.floor(la / 20);
    lo = Math.floor(lo / 20);
  }
  const code = digits.reverse().join("");
  return code.slice(0, 8) + "+" + code.slice(8);
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export function compass(deg: number): string {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** Great-circle distance in km and initial bearing in degrees from a to b. */
export function distanceBearing(a: [number, number], b: [number, number]): [number, number] {
  const r = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a[0] * r, a[1] * r, b[0] * r, b[1] * r];
  const h = Math.sin((la2 - la1) / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(lo2 - lo1) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
  return [km, ((Math.atan2(y, x) / r) + 360) % 360];
}

export function mapLink(c: Coordinate | undefined): string {
  if (!c || c.latitude == null || c.longitude == null) return "";
  const la = c.latitude.toFixed(6), lo = c.longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=16/${la}/${lo}`;
}

/** A warning and the rule it comes from, so the app can show why it says what it says. */
export interface Warning { text: string; rule: string }

/** Warnings about one position, given recent history if available (as inreach.py). */
export function positionWarnings(p: Position, hist: Position[] | null, now = new Date()): Warning[] {
  const out: Warning[] = [];
  const t = parseTime(p.timestamp);
  const [lat] = coords(p);
  if (!t) out.push({ text: "no timestamp: the age of this position is unknown", rule: "timestamp missing" });
  if (lat === null) out.push({ text: "no coordinate in this record", rule: "coordinate missing" });
  const f = p.gpsFixStatus;
  if (f === 0 || f === 1) {
    out.push({ text: `GPS fix status '${FIX_STATUS[f]}': this position may not be a real fix`,
      rule: "gpsFixStatus 0 or 1" });
  } else if (f === 3) {
    out.push({ text: "2D fix: fewer satellites, altitude unreliable, position less accurate",
      rule: "gpsFixStatus 3" });
  }
  if (t) {
    const mins = (now.getTime() - t.getTime()) / 60000;
    if (mins > 24 * 60) {
      out.push({ text: `this fix is ${age(t, now)}: the device has not reported since (off, indoors, ` +
        "no sky view, or tracking off); it is not where the device is now", rule: "fix older than 24 h" });
    } else if (mins > 30) {
      out.push({ text: `this fix is ${age(t, now)}: if the device has moved since, it is elsewhere`,
        rule: "fix older than 30 min" });
    }
    if (mins > 10 && (p.speed ?? 0) > 0) {
      out.push({ text: "speed and course belong to that fix, not to now", rule: "speed > 0 on a fix older than 10 min" });
    }
  }
  if (hist && t && lat !== null) {
    const ht = (x: Position) => parseTime(x.timestamp);
    const items = hist.filter((x) => (x.imei == null || x.imei === p.imei) && ht(x));
    const near = items.filter((x) => Math.abs(ht(x)!.getTime() - t.getTime()) <= 90_000);
    const nearFix = near.filter(isFix);
    const fixes = items.filter(isFix).sort((a, b) => ht(a)!.getTime() - ht(b)!.getTime());
    const lastFix = [...fixes].reverse().find((x) => samePlace(x, p));
    if (near.length && !nearFix.length) {
      const when = lastFix ? ` at ${local(ht(lastFix))} (${age(ht(lastFix), now)})` : "";
      out.push({ text: `at ${local(t)} the device made contact WITHOUT a GPS fix (e.g. a message check): ` +
        `the time is that contact, the position is from the last real fix${when}`,
        rule: "history has a record within 90 s of this time, but none with a fix (status 1, 0/0)" });
    } else if (nearFix.length && !nearFix.some((x) => samePlace(x, p))) {
      const [la, lo] = coords(nearFix[0]);
      out.push({ text: `history has a DIFFERENT position for this time (${la!.toFixed(6)}, ${lo!.toFixed(6)} ` +
        `at ${local(ht(nearFix[0]))}); check again in a few minutes`,
        rule: "history fix within 90 s at another place (server showed new time with old coordinates)" });
    } else if (!near.length && lastFix && ht(lastFix)!.getTime() < t.getTime() - 90_000 &&
        (["altitude", "speed", "course"] as const).every((k) => lastFix[k] === p[k])) {
      out.push({ text: `same position, altitude, speed and course as the fix at ${local(ht(lastFix))}: ` +
        "probably a contact without a GPS fix (not yet in history), shown with the old position; " +
        "check again in a few minutes", rule: "identical to an older fix, not in history yet" });
    }
  }
  return out;
}

/** Facts about one position, as lines (inreach.py show_position). */
export function positionLines(p: Position, prev?: Position | null, delta = false, now = new Date()): string[] {
  const t = parseTime(p.timestamp);
  const c = p.coordinate ?? {};
  const lat = c.latitude ?? null, lon = c.longitude ?? null;
  const lines = [`IMEI ${p.imei}: ${local(t)} (${age(t, now)})`];
  if (lat !== null && !isFix(p)) {
    lines.push("contact without a GPS fix: no position in this record");
    if (delta && prev) {
      const pt = parseTime(prev.timestamp);
      if (t && pt) lines.push(`since previous fix: +${duration((t.getTime() - pt.getTime()) / 1000)}`);
    }
    return lines;
  }
  if (lat !== null && lon !== null) {
    const extra: string[] = [];
    if (p.altitude != null) extra.push(`altitude ${p.altitude} m`);
    if (p.speed != null) extra.push(`speed ${p.speed} km/h = ${(p.speed / 3.6).toFixed(1)} m/s`);
    if (p.course != null) extra.push(`course ${p.course}°=${compass(p.course)}`);
    if (p.gpsFixStatus != null) {
      extra.push(p.gpsFixStatus in FIX_STATUS ? `GPS: ${FIX_STATUS[p.gpsFixStatus]}`
        : `GPS fix status ${p.gpsFixStatus} (not documented)`);
    }
    lines.push(`${lat.toFixed(6)}, ${lon.toFixed(6)}  ${plusCode(lat, lon)}` +
      (extra.length ? `  (${extra.join(", ")})` : ""));
    if (delta) {
      const pc = prev?.coordinate ?? {};
      const pt = parseTime(prev?.timestamp);
      if (!prev || pc.latitude == null || pc.longitude == null) {
        lines.push("first point in this range");
      } else {
        const [km, brg] = distanceBearing([pc.latitude, pc.longitude], [lat, lon]);
        const secs = t && pt ? (t.getTime() - pt.getTime()) / 1000 : null;
        const parts = [secs !== null ? `+${duration(secs)}` : "time unknown",
          km >= 0.1 ? `${km.toFixed(2)} km` : `${(km * 1000).toFixed(0)} m`];
        if (km * 1000 >= 20) parts.push(`heading ${brg.toFixed(0)}°=${compass(brg)}`);
        if (secs && secs > 0 && secs <= 3 * 3600 && km * 1000 >= 20) {
          parts.push(`avg ${(km / (secs / 3600)).toFixed(1)} km/h`);
        }
        lines.push("since previous: " + parts.join(", "));
      }
    }
  } else {
    lines.push("no coordinate");
  }
  if (p.textMessage) lines.push(`message: ${p.textMessage}`);
  return lines;
}

export function describeCommand(e: CommandEntry): string {
  const b = e.body ?? {};
  if (e.path === "Tracking/Tracking") {
    const d = (b.devices ?? [{}])[0];
    return `tracking ${d.tracking ? `ON every ${d.interval} s` : "OFF"}`;
  }
  if (e.path === "Tracking/Interval") return `tracking interval ${(b.devices ?? [{}])[0].interval} s`;
  return (COMMAND_NAMES[e.path] ?? e.path) + (e.note ? ` (${e.note})` : "");
}

export function commandImeis(e: CommandEntry): Set<number> {
  const b = e.body ?? {};
  if ("imei" in b) return new Set(b.imei);
  return new Set((b.devices ?? []).map((d: any) => d.imei));
}

/** Tracking state from GET Tracking/Tracking, with what it means. The API gives tracking (on/off),
 *  interval and lastReport; a lastReport much older than the interval means points are missing
 *  (seen 24 Dec 2026: on, 600 s, last report 16:44, nothing for hours). */
export function trackingFacts(d: { tracking?: boolean; interval?: number; lastReport?: string },
                              now = new Date()): { lines: string[]; warnings: Warning[] } {
  const last = parseTime(d.lastReport);
  const lines = [`tracking ${d.tracking ? "ON" : "off"}, interval ${d.interval ?? "?"} s` +
    (last ? `, last report ${local(last)} (${age(last, now)})` : ", no last report")];
  const warnings: Warning[] = [];
  if (d.tracking && d.interval && last) {
    const late = (now.getTime() - last.getTime()) / 1000;
    if (late > 2 * d.interval + 300) {
      warnings.push({
        text: `tracking is on every ${duration(d.interval)}, but the last report was ${duration(late)} ago: ` +
          "points are missing (device off, no sky view, or the device has not applied the setting)",
        rule: "tracking on and lastReport older than 2 × interval + 5 min",
      });
    }
  }
  if (d.tracking && d.interval && d.interval > 3600) {
    warnings.push({ text: `interval ${duration(d.interval)}, not set from here. On 24 Dec 2026 this appeared ` +
      "after two points while the device stood still; one possible cause (not confirmed): the device slows " +
      "tracking when it is not moving", rule: "interval > 1 h" });
  }
  return { lines, warnings };
}

/** What became of the last tracking command: accepted by Garmin, confirmed by the device (a point
 *  after it), points stopped, or not applied (no point within interval + 5 min). Garmin's
 *  tracking state shows what it stored, not what the device does (seen 24 Dec 2026: a command at
 *  17:47 accepted, the device never applied it), so only points prove that tracking runs. */
export interface CommandCheck { state: string; line: string; warnings: Warning[] }
const TRACK_PATHS = ["Tracking/Tracking", "Tracking/Interval"];
export function lastTrackingCommand(cmds: CommandEntry[], imei: number): CommandEntry | null {
  const mine = cmds.filter((e) => TRACK_PATHS.includes(e.path) && commandImeis(e).has(imei) && parseTime(e.time));
  mine.sort((a, b) => parseTime(a.time)!.getTime() - parseTime(b.time)!.getTime());
  return mine.length ? mine[mine.length - 1] : null;
}

export function trackingCommandCheck(cmd: CommandEntry | null, imei: number, hist: Position[] | null,
                                     now = new Date(), garmin?: { tracking?: boolean } | null): CommandCheck | null {
  const elsewhere = "switched on elsewhere (on the device or on explore.garmin.com)";
  if (!cmd) {
    return garmin?.tracking
      ? { state: "on-elsewhere", line: "Garmin shows tracking ON, but no tracking command was sent from here or from " +
          `inreach.py: ${elsewhere}`, warnings: [] }
      : null;
  }
  if (hist === null) return null;
  const tc = parseTime(cmd.time)!;
  const dev = ((cmd.body ?? {}).devices ?? []).find((d: any) => d.imei === imei) ?? {};
  const on = cmd.path === "Tracking/Interval" ? true : !!dev.tracking;
  const n: number = dev.interval ?? 600;
  const what = `${describeCommand(cmd)} at ${local(tc)}`;
  const after = hist.filter((x) => (x.imei == null || x.imei === imei) && isFix(x) && parseTime(x.timestamp)!.getTime() > tc.getTime())
    .map((x) => parseTime(x.timestamp)!).sort((a, b) => a.getTime() - b.getTime());
  const since = (now.getTime() - tc.getTime()) / 1000;
  const grace = n + 300;
  if (!on) {
    if (garmin?.tracking) {
      return { state: "on-elsewhere", line: `${what}, but Garmin now shows tracking ON: ${elsewhere}, or Garmin has ` +
        "not taken the off", warnings: [] };
    }
    const late = after.filter((t) => t.getTime() > tc.getTime() + grace * 1000);
    return late.length
      ? { state: "off-points", line: `${what}: points still arrive (last ${local(late[late.length - 1])})`,
          warnings: [{ text: "points came after the off command and its grace time: either the device has not " +
            `received the off (a manual message check makes it fetch commands), or tracking was ${elsewhere}`,
            rule: "tracking off, a fix later than command + interval + 5 min" }] }
      : { state: "off", line: `${what}: no points since (the API cannot confirm off any other way)`, warnings: [] };
  }
  if (garmin && garmin.tracking === false) {
    return { state: "off-elsewhere", line: `${what}, but Garmin now shows tracking off: switched off elsewhere ` +
      "(on the device or on explore.garmin.com)", warnings: [] };
  }
  if (!after.length) {
    if (since <= grace) {
      return { state: "accepted", line: `${what}: accepted by Garmin, not yet confirmed by the device ` +
        `(first point expected within about ${duration(grace)})`, warnings: [] };
    }
    return { state: "not-applied", line: `${what}: no point since (${duration(since)} ago)`,
      warnings: [{ text: `no point since the command, ${duration(since)} ago: the device has probably not received ` +
        "or applied it (seen 24 Dec 2026). A manual message check on the device makes it fetch commands",
        rule: "tracking on, no fix within interval + 5 min of the command" }] };
  }
  const first = after[0], last = after[after.length - 1];
  const line = `${what}: device confirmed, first point ${local(first)} (${duration((first.getTime() - tc.getTime()) / 1000)} ` +
    `after the command), ${after.length} point(s) since, last ${local(last)}`;
  const gap = (now.getTime() - last.getTime()) / 1000;
  if (gap > grace) {
    return { state: "stopped", line, warnings: [{ text: `points stopped: none for ${duration(gap)}, although the ` +
      `interval is ${duration(n)} (seen 24 Dec 2026, after two points)`,
      rule: "tracking on, last fix after the command older than interval + 5 min" }] };
  }
  return { state: "confirmed", line, warnings: [] };
}

/** A change in Garmin's tracking state between two reads, in words, or null. */
export function trackingChange(before: { tracking?: boolean; interval?: number }, after: { tracking?: boolean; interval?: number },
                               t0: Date, t1: Date, cmds: CommandEntry[], imei: number): string | null {
  if (!!before.tracking === !!after.tracking && before.interval === after.interval) return null;
  const st = (d: { tracking?: boolean; interval?: number }) => d.tracking ? `ON ${d.interval} s` : "off";
  const ours = cmds.filter((e) => TRACK_PATHS.includes(e.path) && commandImeis(e).has(imei) && parseTime(e.time) &&
    parseTime(e.time)!.getTime() > t0.getTime() - 60e3 && parseTime(e.time)!.getTime() <= t1.getTime() + 60e3);
  const cause = ours.length
    ? `after ${ours.map((e) => `${describeCommand(e)} (${e.source ?? "inreach.py"}) at ${local(parseTime(e.time))}`).join(", ")}`
    : "no command from here or from inreach.py: changed on the device, on explore.garmin.com, or by Garmin";
  return `Tracking changed between ${local(t0)} and ${local(t1)}: ${st(before)} → ${st(after)}; ${cause}`;
}
