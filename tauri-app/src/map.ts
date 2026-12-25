// Maps (Leaflet, bundled; tiles from OpenStreetMap). Only real fixes are drawn: contacts without a
// GPS fix (status 1, 0/0) are left out, as in History.
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Position, isFix, local, parseTime, plusCode } from "./interpret";
import { h } from "./ui";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** The note shown under every map: tiles are not Garmin calls and are not in the console. */
function note(): HTMLElement {
  return h("p", { class: "muted small" }, "Map tiles come from tile.openstreetmap.org, which sees the area shown. " +
    "They are not calls to Garmin, so they are not in the console.");
}

function popup(p: Position, n?: number): HTMLElement {
  const t = parseTime(p.timestamp);
  const c = p.coordinate!;
  return h("div", {},
    h("strong", {}, (n ? `#${n}  ` : "") + local(t)), h("br"),
    `${c.latitude!.toFixed(6)}, ${c.longitude!.toFixed(6)}  ${plusCode(c.latitude!, c.longitude!)}`, h("br"),
    `altitude ${p.altitude ?? "?"} m, speed ${p.speed ?? "?"} km/h, GPS status ${p.gpsFixStatus ?? "?"}`);
}

function base(el: HTMLElement): L.Map {
  const m = L.map(el, { zoomControl: true, attributionControl: true });
  L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(m);
  return m;
}

/** A map element for the given positions: one point, or a track with numbered points.
 *  Leaflet needs the element in the page before it can draw, so this returns a box and draws
 *  once it is attached. */
export function mapOf(positions: Position[], opts: { track?: boolean; height?: number } = {}): HTMLElement | null {
  const fixes = positions.filter(isFix)
    .sort((a, b) => parseTime(a.timestamp)!.getTime() - parseTime(b.timestamp)!.getTime());
  if (!fixes.length) return null;
  const box = h("div", { class: "map", style: `height: ${opts.height ?? 320}px` });
  const wrap = h("div", {}, box, note());
  const draw = () => {
    const m = base(box);
    const ll = fixes.map((p) => L.latLng(p.coordinate!.latitude!, p.coordinate!.longitude!));
    if (opts.track && fixes.length > 1) {
      L.polyline(ll, { color: "#1d5c8c", weight: 3, opacity: 0.8 }).addTo(m);
    }
    fixes.forEach((p, i) => {
      const lastOne = i === fixes.length - 1;
      L.circleMarker(ll[i], {
        radius: lastOne ? 8 : 5, weight: 2, color: lastOne ? "#b3261e" : "#1d5c8c",
        fillColor: lastOne ? "#b3261e" : "#ffffff", fillOpacity: 0.9,
      }).bindPopup(popup(p, opts.track ? i + 1 : undefined)).addTo(m);
    });
    if (ll.length === 1) m.setView(ll[0], 15);
    else m.fitBounds(L.latLngBounds(ll), { padding: [30, 30], maxZoom: 17 });
  };
  // Draw when the box is in the document (and visible).
  const obs = new MutationObserver(() => {
    if (box.isConnected) { obs.disconnect(); requestAnimationFrame(draw); }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  return wrap;
}
