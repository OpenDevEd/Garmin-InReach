// What the app (tauri-app/src/interpret.ts) makes of a fixture, as JSON; compared with
// interpret_py.py by parity.sh.
//
//   TZ=Europe/Berlin node --experimental-strip-types tests/interpret_ts.mts tests/fixtures/NAME.json
import { readFileSync } from "node:fs";
import * as I from "../tauri-app/src/interpret.ts";

const fx = JSON.parse(readFileSync(process.argv[2], "utf8"));
const now = new Date(fx.now);
const hist: I.Position[] = fx.history.historyItems;

const out = {
  last: (fx.last.locations ?? []).map((p: I.Position) => ({
    lines: I.positionLines(p, null, false, now),
    warnings: I.positionWarnings(p, hist, now).map((w) => w.text),
  })),
  history: [] as string[][],
  tracking: (fx.tracking.devices ?? []).map((d: any) => {
    const f = I.trackingFacts(d, now);
    return { line: f.lines[0], warnings: f.warnings.map((w) => w.text) };
  }),
  commands: fx.commands.map((e: I.CommandEntry) => I.describeCommand(e)),
};
const prev = new Map<number | undefined, I.Position>();
for (const x of [...hist].sort((a, b) => I.parseTime(a.timestamp)!.getTime() - I.parseTime(b.timestamp)!.getTime())) {
  out.history.push(I.positionLines(x, prev.get(x.imei) ?? null, true, now));
  if (I.isFix(x)) prev.set(x.imei, x);
}
console.log(JSON.stringify(out, null, 1));
