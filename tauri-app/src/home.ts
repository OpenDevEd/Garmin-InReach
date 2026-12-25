// Home: a simplified screen. Last position on a map, a location request that waits with no
// time limit, and tracking on/off. Every call still goes to the console; the full screens
// (Status, History, Commands) are unchanged.
import * as api from "./api";
import type { CallRecord } from "./api";
import {
  Position, Warning, duration, isFix, lastTrackingCommand, local, parseTime, positionLines, positionWarnings,
  trackingChange, trackingCommandCheck, trackingFacts,
} from "./interpret";
import { openUrl } from "@tauri-apps/plugin-opener";
import { mapOf } from "./map";
import { $, consoleNote, h, isoDay, lines, warnList } from "./ui";

interface Ctx { imei: () => string; ready: (el: HTMLElement) => boolean }
let ctx: Ctx;

const ids = () => ctx.imei().split(",").filter(Boolean).map(Number);
const stamp = (d = new Date()) => d.toLocaleTimeString("en-GB");
const EVERY_S = 30;
const TRACK_INTERVAL = 600;
const EVERY = `every ${TRACK_INTERVAL / 60} min`;

/** A button that asks once more before doing something charged. */
function confirmButton(label: string, question: string, action: () => Promise<void>): HTMLElement {
  const btn = h("button", { class: "big-btn charged-btn" }, label);
  const row = h("div", { class: "confirm", hidden: true },
    h("strong", {}, question), " ",
    h("button", { class: "danger", onclick: async () => { row.hidden = true; btn.disabled = true; await action(); btn.disabled = false; } },
      "Yes, send (charged)"), " ",
    h("button", { onclick: () => { row.hidden = true; } }, "Cancel"));
  btn.addEventListener("click", () => { row.hidden = false; });
  return h("div", {}, btn, row);
}

// ------------------------------------------------------------------ position

const isAndroid = /Android/i.test(navigator.userAgent);

/** Links to the position in OpenStreetMap and Google Maps, and on Android a geo: link that opens
 *  any map app. Opened outside the app (system browser or map app). */
function mapLinks(p: Position): HTMLElement {
  const la = p.coordinate!.latitude!.toFixed(6), lo = p.coordinate!.longitude!.toFixed(6);
  const label = encodeURIComponent(`inReach ${local(parseTime(p.timestamp))}`);
  const links: [string, string][] = [
    ["OpenStreetMap", `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=17/${la}/${lo}`],
    ["Google Maps", `https://www.google.com/maps/search/?api=1&query=${la},${lo}`],
  ];
  if (isAndroid) links.push(["Map app (geo:)", `geo:${la},${lo}?q=${la},${lo}(${label})`]);
  return h("div", { class: "maplinks" }, ...links.map(([name, url]) =>
    h("button", { title: url, onclick: () => openUrl(url).catch((e) => consoleNote(`could not open ${url}: ${e}`)) },
      `Open in ${name}`)));
}

async function refreshPosition(): Promise<Position[]> {
  const out = $("home-position");
  if (!ctx.ready(out)) return [];
  const today = new Date();
  const [last, hist] = await Promise.all([
    api.get("Location/LastKnownLocation", { IMEI: ctx.imei() }),
    api.get("Location/History", { IMEIs: ctx.imei(), Start: isoDay(new Date(today.getTime() - 3 * 86400e3)),
      End: isoDay(new Date(today.getTime() + 86400e3)) }, 15),
  ]);
  const histItems: Position[] | null = hist.error ? null : hist.response_json?.historyItems ?? [];
  const locs: Position[] = last.response_json?.locations ?? [];
  out.replaceChildren(h("div", {},
    last.error ? h("p", { class: "cerr" }, `Could not read the position: ${last.error} (#${last.id})`) : null,
    !last.error && !locs.length ? h("p", {}, "No position known.") : null,
    ...locs.map((p) => {
      const t = parseTime(p.timestamp);
      return h("div", {},
        h("div", { class: "big" }, isFix(p) ? local(t) : `${local(t)} (contact without a GPS fix)`),
        isFix(p) ? mapLinks(p) : null,
        h("details", {}, h("summary", { class: "muted" }, "details"), lines(positionLines(p))),
        warnList(positionWarnings(p, histItems)));
    }),
    mapOf(locs, { height: 360 }),
    h("p", { class: "muted small" }, `Read at ${stamp()} (#${last.id}, #${hist.id}).`)));
  return locs;
}

// ------------------------------------------------------------------ location request

let waiting = false;
let stopFlag = false;
let checkNow: (() => void) | null = null;

function locateIdle(pendingSince?: string) {
  const box = $("home-locate");
  box.replaceChildren(
    pendingSince !== undefined
      ? h("div", {},
          h("p", {}, `A location request is already open${pendingSince ? ` (sent ${pendingSince})` : ""}. ` +
            "Sending another may be refused, and the open one is answered when the device next makes contact."),
          h("button", { class: "big-btn", onclick: () => waitFor(null) }, "Wait for its answer (free)"))
      : confirmButton("Request location", "A location request goes to the device and is charged. Send?",
          sendLocate),
    h("p", { class: "muted small" }, "Seen so far: the device answers at its next contact, often its hourly " +
      "xx:31 fix, so it can take an hour or more. This screen waits until the answer comes."));
}

async function sendLocate() {
  const r = await api.post("Location/LocationRequest", { imei: ids() }, { confirmed: true });
  if (r.error) {
    $("home-locate").prepend(h("p", { class: "cerr" }, `Not sent: ${r.error} (#${r.id})`));
    return;
  }
  const refused = (r.response_json?.devices ?? []).filter((d: any) => !d.requested);
  if (refused.length) {
    $("home-locate").prepend(h("p", { class: "cerr" }, `Garmin answered "not requested" for ` +
      `${refused.map((d: any) => d.imei).join(", ")} (#${r.id}); perhaps a request is already open.`));
    return;
  }
  waitFor(r);
}

/** Wait, with no time limit, until no request is pending; then show the new position. */
async function waitFor(sent: CallRecord | null) {
  if (waiting) return;
  waiting = true;
  stopFlag = false;
  const since = sent ? new Date(sent.time) : new Date();
  const before = new Map<number | undefined, string>();
  const key = (p?: Position) => JSON.stringify([p?.timestamp, p?.coordinate?.latitude, p?.coordinate?.longitude]);
  const status = h("div", { class: "big" });
  const detail = h("div", { class: "muted small" });
  const box = $("home-locate");
  box.replaceChildren(
    h("p", {}, sent ? `Request sent at ${stamp(since)} (#${sent.id}).` : `Waiting for the open request, from ${stamp(since)}.`),
    status, detail,
    h("div", { class: "buttons" },
      h("button", { onclick: () => checkNow?.() }, "Check now (free)"), " ",
      h("button", { onclick: () => { stopFlag = true; checkNow?.(); } }, "Stop waiting (the request stays with Garmin)")));
  const first = await api.get("Location/LastKnownLocation", { IMEI: ctx.imei() });
  for (const p of first.response_json?.locations ?? []) before.set(p.imei, key(p));

  let checks = 0;
  while (!stopFlag) {
    const mins = Math.floor((Date.now() - since.getTime()) / 60000);
    status.textContent = `Waiting for the answer: ${mins} min so far`;
    await new Promise<void>((res) => { const t = setTimeout(res, EVERY_S * 1000); checkNow = () => { clearTimeout(t); res(); }; });
    checkNow = null;
    if (stopFlag) break;
    const pend = await api.get("Location/LocationRequest", { IMEI: ctx.imei() });
    checks++;
    if (pend.error) { detail.textContent = `${stamp()} check failed: ${pend.error} (#${pend.id}); trying again`; continue; }
    const open = (pend.response_json?.devices ?? []).some((d: any) => d.pending);
    detail.textContent = `${stamp()} check ${checks}: ${open ? "still pending" : "answered"} (#${pend.id}); ` +
      `checking every ${EVERY_S} s`;
    if (!open) break;
  }
  waiting = false;
  if (stopFlag) { locateIdle(""); $("home-locate").prepend(h("p", { class: "muted" }, `Stopped waiting at ${stamp()}.`)); return; }
  const locs = await refreshPosition();
  const ws: Warning[] = [];
  const msgs = locs.map((p) => {
    const t = parseTime(p.timestamp);
    const changed = key(p) !== before.get(p.imei);
    if (!changed) ws.push({ text: "the position is the same as before the request: the device answered with the " +
      "fix it already had, or the request expired", rule: "no change after the request cleared" });
    if (t && t < since && changed) ws.push({ text: "the fix was taken BEFORE the request (seen 24 Dec 2026)", rule: "fix time < request time" });
    const d = t ? Math.round((t.getTime() - since.getTime()) / 1000) : null;
    return d === null ? "" : `fix at ${local(t)}, ${duration(d)} ${d >= 0 ? "after" : "before"} the request`;
  });
  locateIdle();
  $("home-locate").prepend(h("div", {},
    h("p", { class: "cok big" }, `Answered (noticed ${stamp()}).`), ...msgs.map((m) => h("p", {}, m)), warnList(ws)));
}

// ------------------------------------------------------------------ tracking

const lastRead = new Map<number, { dev: any; at: Date }>();
const changes: string[] = [];

async function refreshTracking() {
  const box = $("home-tracking");
  if (!ctx.ready(box)) return;
  const today = new Date();
  const [trk, sos, hist] = await Promise.all([
    api.get("Tracking/Tracking", { IMEI: ctx.imei() }),
    api.get("Emergency/State", { IMEI: ctx.imei() }),
    api.get("Location/History", { IMEIs: ctx.imei(), Start: isoDay(new Date(today.getTime() - 2 * 86400e3)),
      End: isoDay(new Date(today.getTime() + 86400e3)) }, 15)]);
  if (trk.error) { box.replaceChildren(h("p", { class: "cerr" }, `Could not read tracking: ${trk.error} (#${trk.id})`)); return; }
  const devs = trk.response_json?.devices ?? [];
  const on = devs.some((d: any) => d.tracking);
  const inSos = (sos.response_json?.devices ?? []).some((d: any) => d.state === 2);
  const facts = devs.map((d: any) => trackingFacts(d));
  // What became of our last tracking command: only points prove the device applied it.
  const cmds = await api.commandsRead().catch(() => []);
  const histItems: Position[] | null = hist.error ? null : hist.response_json?.historyItems ?? [];
  const checks = ids().map((i) => trackingCommandCheck(lastTrackingCommand(cmds, i), i, histItems, new Date(),
    devs.find((d: any) => d.imei === i) ?? null));
  // Changes in Garmin's tracking state since the previous read.
  const readAt = new Date();
  for (const d of devs) {
    const prev = lastRead.get(d.imei);
    const change = prev && trackingChange(prev.dev, d, prev.at, readAt, cmds, d.imei);
    if (change) { changes.unshift(change); consoleNote(change); }
    lastRead.set(d.imei, { dev: d, at: readAt });
  }
  const stateClass: Record<string, string> = { confirmed: "cok", accepted: "cdry", off: "", stopped: "cerr",
    "not-applied": "cerr", "off-points": "cerr", "on-elsewhere": "cdry", "off-elsewhere": "cdry" };
  box.replaceChildren(h("div", {},
    ...facts.map((f: any) => h("div", { class: "big" }, "Garmin: " + f.lines[0])),
    ...facts.map((f: any) => warnList(f.warnings)),
    ...checks.map((c) => c && h("div", {},
      h("div", { class: stateClass[c.state] ?? "" }, "Last command: " + c.line), warnList(c.warnings))),
    histItems === null ? h("p", { class: "cerr" }, `Could not check the last command against history: ${hist.error} (#${hist.id})`) : null,
    changes.length ? h("ul", { class: "warnings" }, ...changes.slice(0, 5).map((c) => h("li", {}, c))) : null,
    inSos ? h("p", { class: "cerr big" }, "The device is in SOS: it tracks by itself, and Garmin refuses tracking commands.")
      : confirmButton(on ? "Switch tracking off" : `Switch tracking on (${EVERY})`,
          on ? "Switching tracking off goes to the device and is charged. Send?"
             : `Tracking ${EVERY} goes to the device; the command and every point are charged. Send?`,
          async () => {
            const body = { devices: ids().map((i) => ({ imei: i, tracking: !on, interval: TRACK_INTERVAL })) };
            const r = await api.post("Tracking/Tracking", body, { confirmed: true });
            await refreshTracking();
            box.prepend(h("p", { class: r.error ? "cerr" : "cok" }, r.error ? `Not sent: ${r.error} (#${r.id})`
              : `Sent at ${stamp(new Date(r.time))} (#${r.id}). It takes effect when the device next hears from the satellite; ` +
                "check the device's tracking screen."));
          }),
    h("p", { class: "muted small" }, `Read at ${stamp()} (#${trk.id}, #${sos.id}, #${hist.id}). Garmin's tracking ` +
      "state is what it stored; only points prove that the device applied a command.")));
}

// ------------------------------------------------------------------ setup

export async function refreshHome() {
  if (!ctx.ready($("home-position"))) return;
  const [, pend] = await Promise.all([
    refreshPosition(),
    api.get("Location/LocationRequest", { IMEI: ctx.imei() }),
    refreshTracking()]);
  if (waiting) return;
  const open = (pend.response_json?.devices ?? []).some((d: any) => d.pending);
  if (open) {
    const cmds = await api.commandsRead().catch(() => []);
    const sent = cmds.filter((e: any) => e.path === "Location/LocationRequest").pop();
    locateIdle(sent ? local(parseTime(sent.time)) : "");
  } else {
    locateIdle();
  }
}

let refreshing = false;
const AUTO_S = 180;
async function guardedRefresh() {
  if (refreshing) return;
  refreshing = true;
  try { await refreshHome(); } finally { refreshing = false; }
  $("home-auto").textContent = `Refreshes by itself every ${AUTO_S / 60} min while this tab is open (free); last ${stamp()}.`;
}

export function setupHome(c: Ctx) {
  ctx = c;
  $("home-refresh").addEventListener("click", guardedRefresh);
  setInterval(() => {
    if (!$("view-home").hidden && !document.hidden) guardedRefresh();
  }, AUTO_S * 1000);
}
