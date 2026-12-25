// inReach app: screens and console. All text from Garmin is set with textContent, never as HTML.
import * as api from "./api";
import type { CallRecord, Config } from "./api";
import { $, busy, card, curlFor, errorOf, h, isoDay, lines, pretty, warnList } from "./ui";
import type { Child } from "./ui";
import { setupCommands } from "./commands";
import { mapOf } from "./map";
import { setupHome } from "./home";
import {
  CommandEntry, EMERGENCY, Position, commandImeis, describeCommand, duration, isFix, local,
  mapLink, parseTime, positionLines, positionWarnings, trackingFacts,
} from "./interpret";


let config: Config | null = null;
const imei = () => config?.imei ?? "";

// ------------------------------------------------------------------ console

const records = new Map<number, CallRecord>();

function renderCall(r: CallRecord): HTMLElement {
  const t = new Date(r.time);
  const ok = !r.error && !r.dry_run;
  const outcome = r.dry_run ? "dry run, not sent"
    : r.error ? r.error : `${r.status} · ${r.duration_ms} ms`;
  const summary = h("summary", {},
    h("span", { class: "cid" }, `#${r.id}`), " ",
    h("span", { class: "ctime" }, t.toLocaleTimeString("en-GB")), " ",
    h("span", { class: `cmethod ${r.charged ? "charged" : ""}` }, r.method), " ",
    h("span", { class: "cpath" }, r.path), " ",
    h("span", { class: ok ? "cok" : r.dry_run ? "cdry" : "cerr" }, "→ " + outcome),
    r.charged && !r.dry_run ? h("span", { class: "badge charged" }, "charged") : null);
  const dl = h("dl", {},
    h("dt", {}, "URL"), h("dd", {}, h("code", {}, r.url)),
    h("dt", {}, "Headers"), h("dd", {}, h("code", {}, r.headers.map(([k, v]) => `${k}: ${v}`).join("\n"))),
    r.body != null ? h("dt", {}, "Body sent") : null,
    r.body != null ? h("dd", {}, h("pre", {}, JSON.stringify(r.body, null, 2))) : null,
    h("dt", {}, "Answer"),
    h("dd", {}, r.dry_run ? "(nothing sent)" : h("pre", {}, pretty(r) || "(empty body)")),
    r.error ? h("dt", {}, "Error") : null, r.error ? h("dd", { class: "cerr" }, r.error) : null,
    r.log_errors.length ? h("dt", {}, "Log problems") : null,
    r.log_errors.length ? h("dd", { class: "cerr" }, r.log_errors.join("\n")) : null,
    h("dt", {}, "As curl"), h("dd", {}, h("pre", {}, curlFor(r))));
  return h("details", { class: "call", id: `call-${r.id}` }, summary, dl);
}

api.onCall((r) => {
  records.set(r.id, r);
  const list = $("console-list");
  list.prepend(renderCall(r));
  $("console-count").textContent = `${records.size} call(s) this session`;
});

/** A link to a call in the console ("from #12"). */
function needConfig(target: HTMLElement): boolean {
  if (!config?.key_set || !imei()) {
    target.replaceChildren(h("p", { class: "cerr" },
      "No API key or IMEI yet: add them under Settings."));
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ Status

async function refreshStatus() {
  const out = $("status-out");
  if (!needConfig(out)) return;
  const btn = $("status-refresh") as HTMLButtonElement;
  busy(btn, true, "Reading…");
  out.replaceChildren(h("p", { class: "muted" }, "Reading 5 things from Garmin (free)…"));
  const today = new Date();
  const [last, hist, sos, pend, trk] = await Promise.all([
    api.get("Location/LastKnownLocation", { IMEI: imei() }),
    api.get("Location/History", { IMEIs: imei(),
      Start: isoDay(new Date(today.getTime() - 3 * 86400e3)), End: isoDay(new Date(today.getTime() + 86400e3)) }, 15),
    api.get("Emergency/State", { IMEI: imei() }),
    api.get("Location/LocationRequest", { IMEI: imei() }),
    api.get("Tracking/Tracking", { IMEI: imei() }),
  ]);
  busy(btn, false, "Refresh (free)");
  const histItems: Position[] | null = hist.error ? null : (hist.response_json?.historyItems ?? []);
  const cards: HTMLElement[] = [];

  // Last position
  const locs: Position[] = last.response_json?.locations ?? [];
  cards.push(card("Last known position", [last, hist],
    errorOf(last) ? h("p", { class: "cerr" }, errorOf(last)) : null,
    !errorOf(last) && !locs.length ? h("p", {}, "no position known") : null,
    ...locs.flatMap((p) => [lines(positionLines(p)),
      isFix(p) ? h("a", { href: mapLink(p.coordinate), target: "_blank" }, "open in OpenStreetMap") : null,
      warnList(positionWarnings(p, histItems))]),
    mapOf(locs),
    histItems === null ? warnList([{ text: "could not compare with history (Garmin slow): a newer " +
      "timestamp alone does not prove a new position", rule: "history call failed" }]) : null));

  // Tracking
  const tdevs = trk.response_json?.devices ?? [];
  cards.push(card("Tracking", [trk],
    errorOf(trk) ? h("p", { class: "cerr" }, errorOf(trk)) : null,
    ...tdevs.flatMap((d: any) => { const f = trackingFacts(d); return [lines([`IMEI ${d.imei}: ` + f.lines[0]]), warnList(f.warnings)]; })));

  // Location request
  const pdevs = pend.response_json?.devices ?? [];
  const cmds: CommandEntry[] = await api.commandsRead().catch(() => []);
  cards.push(card("Location request", [pend],
    errorOf(pend) ? h("p", { class: "cerr" }, errorOf(pend)) : null,
    ...pdevs.flatMap((d: any) => {
      const sent = cmds.filter((e) => e.path === "Location/LocationRequest" && commandImeis(e).has(d.imei)).pop();
      const st = parseTime(sent?.time);
      return [lines([`IMEI ${d.imei}: ${d.pending ? "OPEN" : "none open"}` +
        (d.pending && st ? ` (last sent from here ${local(st)})` : "")]),
        d.pending ? warnList([{ text: "requests stay open up to 5 days; the device answers when it next makes " +
          "contact (seen: at its hourly xx:31 fix), and that answer is charged", rule: "pending = true" }]) : null];
    })));

  // SOS
  const sdevs = sos.response_json?.devices ?? [];
  cards.push(card("SOS", [sos],
    errorOf(sos) ? h("p", { class: "cerr" }, errorOf(sos)) : null,
    ...sdevs.map((d: any) => h("div", { class: d.state ? "cerr big" : "" },
      `IMEI ${d.imei}: ${EMERGENCY[d.state] ?? d.state}`))));

  out.replaceChildren(h("p", { class: "muted" }, `Read at ${local(new Date())}.`), ...cards);
}

// ------------------------------------------------------------------ History

async function loadHistory() {
  const out = $("history-out");
  if (!needConfig(out)) return;
  const start = ($("hist-start") as HTMLInputElement).value;
  const end = ($("hist-end") as HTMLInputElement).value;
  const btn = $("history-load") as HTMLButtonElement;
  busy(btn, true, "Reading…");
  const hist = await api.get("Location/History", { IMEIs: imei(), Start: start, End: end }, 60);
  const [pend, trk] = await Promise.all([
    api.get("Location/LocationRequest", { IMEI: imei() }),
    api.get("Tracking/Tracking", { IMEI: imei() })]);
  busy(btn, false, "Show (free)");
  if (hist.error) { out.replaceChildren(card("History", [hist], h("p", { class: "cerr" }, hist.error))); return; }

  const items: Position[] = hist.response_json?.historyItems ?? [];
  const lo = new Date(start + "T00:00:00Z").getTime() - 14 * 3600e3;
  const hi = new Date(end + "T00:00:00Z").getTime() + 14 * 3600e3;
  const wanted = new Set(imei().split(",").filter(Boolean).map(Number));
  const allCmds: CommandEntry[] = await api.commandsRead().catch(() => []);
  const cmds = allCmds.filter((e) => {
    const t = parseTime(e.time)?.getTime() ?? NaN;
    return t >= lo && t <= hi && [...commandImeis(e)].some((i) => wanted.has(i));
  });
  type Row = { t: number; kind: 0 | 1; x: any };
  const rows: Row[] = [
    ...items.map((x) => ({ t: parseTime(x.timestamp)?.getTime() ?? 0, kind: 0 as const, x })),
    ...cmds.map((e) => ({ t: parseTime(e.time)!.getTime(), kind: 1 as const, x: e })),
  ].sort((a, b) => a.t - b.t || a.kind - b.kind);

  const list = h("div", { class: "history" });
  const prev = new Map<number | undefined, Position>();
  let lastCmd: Row | null = null;
  for (const r of rows) {
    if (r.kind === 1) {
      list.append(h("div", { class: "hcmd" }, `>> ${local(new Date(r.t))}  sent: ${describeCommand(r.x)}` +
        `  (${r.x.source ?? "inreach.py"})`));
      lastCmd = r;
      continue;
    }
    const p: Position = r.x;
    const ls = positionLines(p, prev.get(p.imei) ?? null, true);
    if (lastCmd) ls.push(`after the last command (${describeCommand(lastCmd.x)}): +${duration((r.t - lastCmd.t) / 1000)}`);
    list.append(h("div", { class: isFix(p) ? "hpos" : "hpos nofix" }, lines(ls)));
    if (isFix(p)) prev.set(p.imei, p);
  }
  const now: Child[] = [];
  for (const d of pend.response_json?.devices ?? []) now.push(h("div", {}, `NOW: location request ${d.pending ? "OPEN" : "none open"} for IMEI ${d.imei}`));
  for (const d of trk.response_json?.devices ?? []) {
    const f = trackingFacts(d);
    now.push(h("div", {}, `NOW: ${f.lines[0]}`), warnList(f.warnings));
  }
  out.replaceChildren(card(`History ${start} to ${end}: ${items.length} record(s), ${cmds.length} command(s) sent`,
    [hist, pend, trk], mapOf(items, { track: true, height: 400 }), list, h("div", { class: "now" }, ...now)));
}

// ------------------------------------------------------------------ Raw GET

async function rawGet() {
  const out = $("raw-out");
  const path = ($("raw-path") as HTMLInputElement).value.trim();
  const params: Record<string, string> = {};
  for (const l of ($("raw-params") as HTMLTextAreaElement).value.split("\n")) {
    const i = l.indexOf("=");
    if (i > 0) params[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace("$IMEI", imei());
  }
  const r = await api.get(path, params);
  out.replaceChildren(card(`GET ${path}`, [r], r.error ? h("p", { class: "cerr" }, r.error) : null,
    h("pre", {}, pretty(r) || "(empty body)")));
}

// ------------------------------------------------------------------ Settings

function expiryWarning(c: Config): string | null {
  const m = /^(\d\d)(\d\d)(\d{4})$/.exec(c.expires_ddmmyyyy);
  if (!m) return null;
  const exp = new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00`);
  const days = Math.floor((exp.getTime() - Date.now()) / 86400e3);
  if (days < 0) return `the API key expired on ${m[1]}.${m[2]}.${m[3]}`;
  if (days <= 14) return `the API key expires in ${days} day(s), on ${m[1]}.${m[2]}.${m[3]}`;
  return null;
}

function renderSettings() {
  const c = config!;
  $("settings-info").replaceChildren(h("dl", {},
    h("dt", {}, "Config read from"), h("dd", {}, c.path || "(none found)"),
    h("dt", {}, "Searched, in order"), h("dd", {}, h("code", {}, c.searched.join("\n"))),
    h("dt", {}, "Saved to"), h("dd", {}, c.save_path),
    h("dt", {}, "API key"), h("dd", {}, c.key_set ? c.key_masked : "(not set)"),
    h("dt", {}, "Commands sent (log)"), h("dd", {}, c.command_log),
    h("dt", {}, "Every call (log)"), h("dd", {}, c.call_log)));
  ($("set-imei") as HTMLInputElement).value = c.imei;
  ($("set-url") as HTMLInputElement).value = c.url;
  ($("set-expires") as HTMLInputElement).value = c.expires_ddmmyyyy;
  ($("set-key") as HTMLInputElement).value = "";
  const w = expiryWarning(c);
  $("key-warning").textContent = w ? "! " + w : "";
  $("setup-prompt").hidden = c.key_set && !!c.imei;
  $("device").textContent = c.imei ? `IMEI ${c.imei}` : "no device set";
}

async function saveSettings(e: Event) {
  e.preventDefault();
  const msg = $("settings-msg");
  try {
    config = await api.configSet({
      key: ($("set-key") as HTMLInputElement).value,
      imei: ($("set-imei") as HTMLInputElement).value,
      url: ($("set-url") as HTMLInputElement).value,
      expires_ddmmyyyy: ($("set-expires") as HTMLInputElement).value,
    });
    renderSettings();
    msg.className = "cok";
    msg.textContent = `Saved to ${config.save_path}.`;
    if (config.key_set && config.imei && !homeShown) { homeShown = true; tab("home"); $("home-refresh").click(); }
  } catch (err) {
    msg.className = "cerr";
    msg.textContent = String(err);
  }
}

// ------------------------------------------------------------------ layout

let statusRead = false;
let homeShown = false;
function tab(name: string) {
  if (name === "status" && !statusRead && config?.key_set && config.imei) { statusRead = true; refreshStatus(); }
  document.querySelectorAll<HTMLElement>(".view").forEach((v) => (v.hidden = v.id !== `view-${name}`));
  document.querySelectorAll<HTMLElement>("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
}

// Errors in the app itself are shown, never swallowed.
function showError(msg: string) {
  const b = document.getElementById("errors");
  if (b) b.append(h("div", {}, `${new Date().toLocaleTimeString("en-GB")} app error: ${msg}`));
}
window.addEventListener("error", (e) => showError(`${e.message} (${e.filename}:${e.lineno})`));
window.addEventListener("unhandledrejection", (e) => showError(String((e as PromiseRejectionEvent).reason)));

window.addEventListener("DOMContentLoaded", async () => {
  document.querySelectorAll<HTMLElement>("nav button").forEach((b) => b.addEventListener("click", () => tab(b.dataset.tab!)));
  $("status-refresh").addEventListener("click", refreshStatus);
  $("history-load").addEventListener("click", loadHistory);
  $("raw-go").addEventListener("click", rawGet);
  $("settings-form").addEventListener("submit", saveSettings);
  $("console-clear").addEventListener("click", () => $("console-list").replaceChildren());
  const today = new Date();
  ($("hist-start") as HTMLInputElement).value = isoDay(new Date(today.getTime() - 86400e3));
  ($("hist-end") as HTMLInputElement).value = isoDay(new Date(today.getTime() + 86400e3));
  setupCommands({ imei, baseUrl: () => config?.url ?? "", ready: needConfig });
  setupHome({ imei, ready: needConfig });
  config = await api.configGet();
  renderSettings();
  $("device").textContent = config.imei ? `IMEI ${config.imei}` : "no device set";
  const w = expiryWarning(config);
  if (w) $("banner").textContent = "! " + w;
  if (config.key_set && config.imei) { homeShown = true; tab("home"); $("home-refresh").click(); } else tab("settings");
});
