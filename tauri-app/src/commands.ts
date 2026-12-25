// Commands (charged): location request and tracking. Same steps as inreach.py locate / track:
// free checks first, then the exact request, then a dry run or a confirmed send, then (locate)
// polling until the request clears. Every call is in the console.
import * as api from "./api";
import type { CallRecord } from "./api";
import {
  EMERGENCY, Position, Warning, local, parseTime, positionLines, positionWarnings, trackingFacts,
} from "./interpret";
import { $, card, errorOf, h, isoDay, lines, warnList } from "./ui";
import type { Child } from "./ui";

interface Ctx { imei: () => string; baseUrl: () => string; ready: (el: HTMLElement) => boolean }
let ctx: Ctx;

const ids = () => ctx.imei().split(",").filter(Boolean).map(Number);
const stamp = () => new Date().toLocaleTimeString("en-GB");

const PENDING_NOTE = "requests stay open up to 5 days; the device answers when it next makes contact " +
  "(seen 24 Dec 2026: at its hourly xx:31 fix), and that answer is charged";
const TRACK_NOTE = "the plan may hold tracking to its own interval (usually 10 min; Flex plan) even if " +
  "Garmin accepts a shorter one: check the spacing of points in History";

// ------------------------------------------------------------------ request panel

/** Shows the exact request and offers a dry run or a confirmed send. Resolves with the call
 *  record of the real send, or null if cancelled / only dry-run. */
function requestPanel(target: HTMLElement, path: string, body: any, what: string,
                      onSent: (r: CallRecord) => void) {
  const url = `${ctx.baseUrl().replace(/\/$/, "")}/${path}`;
  const status = h("div", { class: "muted" });
  const confirmRow = h("div", { class: "confirm", hidden: true },
    h("strong", {}, `${what}: this goes to the device and is charged. Send?`), " ",
    h("button", { class: "danger", onclick: send }, "Yes, send (charged)"), " ",
    h("button", { onclick: () => { confirmRow.hidden = true; status.textContent = "Not sent."; } }, "Cancel"));
  const panel = card(`Request: ${what}`, [],
    h("div", { class: "lines" }, h("div", {}, h("span", { class: "cmethod charged" }, "POST "), h("code", {}, url))),
    h("pre", {}, JSON.stringify(body, null, 2)),
    h("div", { class: "buttons" },
      h("button", { onclick: dryRun }, "Dry run (sends nothing)"), " ",
      h("button", { class: "charged-btn", onclick: () => { confirmRow.hidden = false; } }, "Send…")),
    confirmRow, status);
  target.append(panel);

  async function dryRun() {
    const r = await api.post(path, body, { dry_run: true });
    status.replaceChildren(`Dry run at ${stamp()}: nothing sent; the request is in the console as #${r.id}.`);
  }
  async function send() {
    confirmRow.hidden = true;
    panel.querySelectorAll("button").forEach((b) => (b.disabled = true));
    status.textContent = "Sending…";
    try {
      const r = await api.post(path, body, { confirmed: true });
      status.replaceChildren(r.error ? h("span", { class: "cerr" }, `Not accepted: ${r.error} (#${r.id})`)
        : `Sent at ${local(new Date(r.time))}, HTTP ${r.status} (#${r.id}).`);
      if (r.log_errors.length) status.append(h("div", { class: "cerr" }, r.log_errors.join("; ")));
      onSent(r);
    } catch (e) {
      status.replaceChildren(h("span", { class: "cerr" }, String(e)));
    }
  }
}

// ------------------------------------------------------------------ locate

let stopWaiting = false;

async function prepareLocate() {
  const out = $("locate-out");
  if (!ctx.ready(out)) return;
  out.replaceChildren(h("p", { class: "muted" }, "Checking first (free)…"));
  const today = new Date();
  const [last, hist, sos, pend] = await Promise.all([
    api.get("Location/LastKnownLocation", { IMEI: ctx.imei() }),
    api.get("Location/History", { IMEIs: ctx.imei(), Start: isoDay(new Date(today.getTime() - 3 * 86400e3)),
      End: isoDay(new Date(today.getTime() + 86400e3)) }, 15),
    api.get("Emergency/State", { IMEI: ctx.imei() }),
    api.get("Location/LocationRequest", { IMEI: ctx.imei() }),
  ]);
  const histItems: Position[] | null = hist.error ? null : hist.response_json?.historyItems ?? [];
  const before: Position[] = last.response_json?.locations ?? [];
  const ws: Warning[] = [];
  for (const d of sos.response_json?.devices ?? []) {
    if (d.state) ws.push({ text: `IMEI ${d.imei} is in emergency state '${EMERGENCY[d.state] ?? d.state}': ` +
      "during an SOS the device tracks by itself (every 1 min for 10 min, then every 10 min, per Garmin)",
      rule: "Emergency/State != 0" });
  }
  for (const d of pend.response_json?.devices ?? []) {
    if (d.pending) ws.push({ text: `IMEI ${d.imei}: a location request is already open. ${PENDING_NOTE}; ` +
      "another request was refused on 24 Dec 2026 (requested: false)", rule: "pending = true" });
  }
  out.replaceChildren(
    card("Before the request", [last, hist, sos, pend],
      ...[last, sos, pend].filter((r) => r.error).map((r) => h("p", { class: "cerr" }, `#${r.id}: ${r.error}`)),
      ...before.flatMap((p) => [lines(positionLines(p)), warnList(positionWarnings(p, histItems))]),
      !before.length ? h("p", {}, "no position known") : null,
      warnList(ws)));
  requestPanel(out, "Location/LocationRequest", { imei: ids() }, `Location request for ${ctx.imei()}`,
    (r) => afterLocate(out, r, before));
}

function key(p: Position | undefined): string {
  const c = p?.coordinate ?? {};
  return JSON.stringify([parseTime(p?.timestamp)?.getTime() ?? null, c.latitude ?? null, c.longitude ?? null]);
}

async function afterLocate(out: HTMLElement, sent: CallRecord, beforeList: Position[]) {
  if (sent.error) return;
  const askedAt = new Date(sent.time);
  const answer: Child[] = (sent.response_json?.devices ?? []).map((d: any) =>
    h("div", { class: d.requested ? "" : "cerr" }, `IMEI ${d.imei}: ${d.requested ? "requested" : "NOT requested"}, ` +
      `started ${local(parseTime(d.startDate))}, expires ${local(parseTime(d.expirationDate))}`));
  const waitMin = Number(($("locate-wait") as HTMLInputElement).value) || 15;
  const everyS = Math.max(10, Number(($("locate-every") as HTMLInputElement).value) || 30);
  const progress = h("div", { class: "progress" });
  const stopBtn = h("button", { onclick: () => { stopWaiting = true; stopBtn.disabled = true; } },
    "Stop waiting (the request stays with Garmin)");
  out.append(card("Answer and waiting", [sent], ...answer,
    h("p", { class: "muted" }, `Waiting up to ${waitMin} min until the request is no longer pending, ` +
      `checking every ${everyS} s (2 free calls each time).`), stopBtn, progress));

  const before = new Map(beforeList.map((p) => [p.imei, p]));
  const seen = new Map(ids().map((i) => [i, key(before.get(i))]));
  const waiting = new Set(ids());
  const result = new Map<number, string>();
  const deadline = Date.now() + waitMin * 60e3;
  const relative = (p: Position) => {
    const t = parseTime(p.timestamp);
    if (!t) return "";
    const d = Math.round((t.getTime() - askedAt.getTime()) / 1000);
    return `fix taken ${Math.abs(d)} s ${d >= 0 ? "after" : "before"} the request`;
  };
  stopWaiting = false;
  while (waiting.size && Date.now() < deadline && !stopWaiting) {
    await new Promise((res) => setTimeout(res, everyS * 1000));
    if (stopWaiting) break;
    const [lastR, pendR] = await Promise.all([
      api.get("Location/LastKnownLocation", { IMEI: ctx.imei() }),
      api.get("Location/LocationRequest", { IMEI: ctx.imei() })]);
    if (lastR.error || pendR.error) {
      progress.append(h("div", { class: "cerr" }, `${stamp()} check failed: ${lastR.error ?? pendR.error} (#${lastR.id}, #${pendR.id}); trying again`));
      continue;
    }
    const now = new Map<number, Position>((lastR.response_json?.locations ?? []).map((p: Position) => [p.imei, p]));
    const pend = new Map<number, boolean>((pendR.response_json?.devices ?? []).map((d: any) => [d.imei, d.pending]));
    for (const i of [...waiting]) {
      const p = now.get(i);
      const k = key(p);
      const moved = p !== undefined && k !== seen.get(i);
      if (moved) seen.set(i, k);
      if (pend.get(i)) {
        if (moved) progress.append(h("div", {}, `${stamp()} position update for IMEI ${i} (request still pending): `,
          lines(positionLines(p!))));
        continue;
      }
      waiting.delete(i);
      if (p && k !== key(before.get(i))) {
        const t = parseTime(p.timestamp);
        const extra: Warning[] = t && t < askedAt ? [{ text: "the fix was taken BEFORE the request: the device " +
          "answered with a fix it already had (seen 24 Dec 2026), so it is as old as shown", rule: "fix time < request time" }] : [];
        const histR = await api.get("Location/History", { IMEIs: ctx.imei(),
          Start: isoDay(new Date(Date.now() - 3 * 86400e3)), End: isoDay(new Date(Date.now() + 86400e3)) }, 15);
        progress.append(h("div", { class: "answered" }, h("strong", {}, `${stamp()} request answered for IMEI ${i}:`),
          lines(positionLines(p)), h("div", {}, relative(p)),
          warnList([...positionWarnings(p, histR.error ? null : histR.response_json?.historyItems ?? []), ...extra])));
        result.set(i, "fix");
      } else {
        progress.append(h("div", {}, `${stamp()} request for IMEI ${i} is no longer pending, but the position is ` +
          "unchanged since before the request (expired, cancelled, or the device answered with the fix it already had)",
          p ? lines([...positionLines(p), relative(p)]) : null));
        result.set(i, "nofix");
      }
    }
    if (waiting.size) {
      const left = Math.max(0, Math.round((deadline - Date.now()) / 60e3));
      progress.append(h("div", { class: "muted" }, `${stamp()} still pending: ${[...waiting].join(", ")} ` +
        `(about ${left} min left; #${lastR.id}, #${pendR.id})`));
    }
  }
  stopBtn.disabled = true;
  if (waiting.size) {
    progress.append(h("div", { class: "cerr" }, stopWaiting
      ? `${stamp()} stopped waiting. ${PENDING_NOTE}; check later under Status.`
      : `${stamp()} still pending after ${waitMin} min. The device may be off, indoors or without sky view. ` +
        `${PENDING_NOTE}; check later under Status.`));
  } else {
    progress.append(h("div", { class: "cok" }, `${stamp()} done.`));
  }
}

// ------------------------------------------------------------------ tracking

async function prepareTrack() {
  const out = $("track-out");
  if (!ctx.ready(out)) return;
  const action = ($("track-action") as HTMLSelectElement).value as "on" | "off" | "interval";
  const n = Number(($("track-interval") as HTMLInputElement).value);
  if (action !== "off" && !(Number.isInteger(n) && n >= 30 && n <= 65535)) {
    out.replaceChildren(h("p", { class: "cerr" }, "The interval must be 30 to 65535 seconds."));
    return;
  }
  out.replaceChildren(h("p", { class: "muted" }, "Checking first (free)…"));
  const [sos, trk] = await Promise.all([
    api.get("Emergency/State", { IMEI: ctx.imei() }),
    api.get("Tracking/Tracking", { IMEI: ctx.imei() })]);
  const inSos = (sos.response_json?.devices ?? []).filter((d: any) => d.state === 2);
  out.replaceChildren(card("Before the command", [sos, trk],
    ...[sos, trk].filter((r) => errorOf(r)).map((r) => h("p", { class: "cerr" }, `#${r.id}: ${r.error}`)),
    ...(trk.response_json?.devices ?? []).flatMap((d: any) => {
      const f = trackingFacts(d);
      return [lines([`IMEI ${d.imei}: now ${f.lines[0]}`]), warnList(f.warnings)];
    })));
  if (inSos.length) {
    out.append(h("p", { class: "cerr big" }, `IMEI ${inSos.map((d: any) => d.imei).join(", ")} is in SOS: Garmin ` +
      "refuses tracking commands then (HTTP 500, IPC guide); the device tracks by itself during an SOS. Not offered."));
    return;
  }
  const off = n >= 30 && n <= 65535 ? n : 600;
  const [path, body, what] = action === "interval"
    ? ["Tracking/Interval", { devices: ids().map((i) => ({ imei: i, interval: n })) }, `Tracking interval ${n} s`]
    : ["Tracking/Tracking", { devices: ids().map((i) => ({ imei: i, tracking: action === "on", interval: action === "on" ? n : off })) },
      action === "on" ? `Tracking ON every ${n} s` : "Tracking OFF"];
  requestPanel(out, path, body, `${what} for ${ctx.imei()}`, async (r) => {
    if (r.error) return;
    const back = await api.get("Tracking/Tracking", { IMEI: ctx.imei() });
    out.append(card("After the command", [r, back],
      h("p", {}, "It takes effect when the device next hears from the satellite. Below: what Garmin shows now; " +
        "check again later, and the device's own tracking screen."),
      ...(back.response_json?.devices ?? []).flatMap((d: any) => {
        const f = trackingFacts(d);
        return [lines([`IMEI ${d.imei}: ${f.lines[0]}`]), warnList(f.warnings)];
      }),
      action !== "off" ? warnList([
        { text: TRACK_NOTE, rule: "tracking on or interval set" },
        { text: "tracking stays on until switched off here or with inreach.py track off (each point is charged)", rule: "tracking on" },
        { text: "on 24 Dec 2026 Garmin accepted 600 s, two points came 10 min apart, then the API showed 14400 s " +
          "and no more points: watch History", rule: "seen before" }]) : null));
  });
}

export function setupCommands(c: Ctx) {
  ctx = c;
  $("locate-prepare").addEventListener("click", prepareLocate);
  $("track-prepare").addEventListener("click", prepareTrack);
  const sync = () => {
    ($("track-interval-label") as HTMLElement).hidden = ($("track-action") as HTMLSelectElement).value === "off";
  };
  $("track-action").addEventListener("change", sync);
  sync();
}
