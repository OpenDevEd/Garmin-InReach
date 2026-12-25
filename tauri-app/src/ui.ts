// Shared display helpers. All text from Garmin is set with textContent, never as HTML.
import type { CallRecord } from "./api";
import type { Warning } from "./interpret";

export type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {},
                                                  ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}
export const $ = (id: string) => document.getElementById(id)!;
export function curlFor(r: CallRecord): string {
  const parts = [`curl -s ${r.method === "POST" ? "-X POST " : ""}'${r.url}'`,
    `-H "X-API-Key: $INREACH_KEY"`, `-H 'Accept: application/json'`];
  if (r.body != null) parts.push(`-H 'Content-Type: application/json'`, `-d '${JSON.stringify(r.body)}'`);
  return parts.join(" \\\n  ");
}

export function pretty(r: CallRecord): string {
  if (r.response_json !== null && r.response_json !== undefined) return JSON.stringify(r.response_json, null, 2);
  return r.response_text ?? "";
}

export function callRef(r: CallRecord | undefined): Child {
  if (!r) return null;
  return h("a", {
    class: "ref", href: `#call-${r.id}`, title: "show this call in the console",
    onclick: (e: Event) => {
      e.preventDefault();
      const el = document.getElementById(`call-${r.id}`) as HTMLDetailsElement | null;
      if (el) { el.open = true; el.scrollIntoView({ behavior: "smooth", block: "nearest" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1200); }
    },
  }, `#${r.id}`);
}

export function warnList(ws: Warning[]): HTMLElement | null {
  if (!ws.length) return null;
  return h("ul", { class: "warnings" }, ...ws.map((w) =>
    h("li", {}, "! " + w.text, " ", h("span", { class: "rule" }, `rule: ${w.rule}`))));
}

export function card(title: string, refs: (CallRecord | undefined)[], ...body: Child[]): HTMLElement {
  return h("section", { class: "card" },
    h("h3", {}, title, h("span", { class: "refs" }, ...refs.filter(Boolean).flatMap((r) => [" from ", callRef(r)]))),
    ...body);
}

export function lines(ls: string[]): HTMLElement {
  return h("div", { class: "lines" }, ...ls.map((l, i) => h("div", { class: i ? "sub" : "" }, l)));
}

export function errorOf(r: CallRecord): string | null {
  return r.error ?? null;
}

export function busy(btn: HTMLButtonElement, on: boolean, label?: string) {
  btn.disabled = on;
  if (label) btn.textContent = label;
}

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** A note in the console that is not an API call (e.g. a change noticed between reads). */
export function consoleNote(text: string) {
  const list = document.getElementById("console-list");
  if (list) list.prepend(h("div", { class: "cnote" }, `${new Date().toLocaleTimeString("en-GB")} note: ${text}`));
}
