/* SpritAlarm web app: the Home Assistant dashboard card (spritalarm-card.js) outside Home Assistant.
 *
 * Fuel prices come straight from the Spritpreisrechner of E-Control, charging stations from
 * OpenStreetMap (Overpass). This file plays the part of Home Assistant for the card: it builds
 * the entity states the card reads and handles the actions it sends (radius, price alarms, brand
 * switches, filters). Settings stay in this browser. Like the integration, the position is rounded
 * before it is sent anywhere: about 100 m for E-Control and the address, ~1 km for the charging box.
 */
"use strict";

const STORE_KEY = "spritalarm-pwa";
const ECONTROL = "https://api.e-control.at/sprit/1.0/search/gas-stations/by-address";
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];   // only without the nightly file (data/charging-at.json)
const NOMINATIM = "https://nominatim.openstreetmap.org";
// Commuter mode (same as sources/commute.py of the integration)
const ROUTING = "https://routing.openstreetmap.de/routed-car/route/v1/driving";
// "Autobahn vermeiden": OSRM cannot leave motorways out, Valhalla (also FOSSGIS) can
const VALHALLA = "https://valhalla1.openstreetmap.de/route";
const STEP_KM = 5, MAX_SAMPLES = 30, KEEP_OFFSET_KM = 2.5, ROUTE_MAX_AGE = 7 * 864e5;
const FUEL_NAMES = { DIE: "Diesel", SUP: "Super 95", GAS: "CNG" };
const BRANDS = ["OMV", "Avanti", "BP", "Shell", "Eni", "JET", "Turmöl", "Genol", "Avia", "IQ", "SOCAR", "Diskont"];
const FAST_KW = 50;
const CHARGING_FALLBACK_KM = 5;
const DAY = 864e5;
const REFRESH_MS = 15 * 60e3;   // E-Control updates prices at most every few minutes

const $ = (id) => document.getElementById(id);
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

// ------------------------------------------------------------------ settings
const defaults = {
  home: null, useLocation: true, manualHome: false, radius: 10, limits: {}, favorites: [],
  filter: "", fuel: "Diesel", alarmState: {}, fuels: null, updated: null, errors: {}, charging: null,
  // commuter mode: {from: {text, lat, lon, name}, to: {...}, detour: km, avoidMotorways}; route and stations in commuteData
  commute: null, commuteData: null,
};
function load() {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(STORE_KEY) || "{}") }; } catch (e) { return { ...defaults }; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (e) { /* private mode */ }
}
const S = load();

// --------------------------------------------------------------- brand match
// 'Turmöl Steyr' matches 'Turmöl'; every word of a brand must appear as a word (like the integration)
const words = (t) => String(t || "").toLowerCase().match(/[0-9a-zäöüß]+/g) || [];
function matchesBrand(name, brands) {
  const have = new Set(words(name));
  return brands.some((b) => { const w = words(b); return w.length && w.every((x) => have.has(x)); });
}
const brandOf = (name) => brandNames().find((b) => matchesBrand(name, [b])) || null;
const brandNames = () => BRANDS.concat(S.favorites.filter((f) => !BRANDS.some((b) => b.toLowerCase() === f.toLowerCase())));
const isFavorite = (s) => S.favorites.length > 0 && matchesBrand(s.name, S.favorites);

function km(lat1, lon1, lat2, lon2) {
  const r = (x) => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

// Servers are sometimes slow: never wait for them for long
async function fetchWithin(url, options, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...options, signal: ctrl.signal }); } finally { clearTimeout(timer); }
}

// ------------------------------------------------------------- fuel prices
// E-Control answers with the ten stations around a point; by law only the cheapest five come
// with a price. Distances are from home, also when asking about another point.
async function fetchFuel(fuel, at = S.home, from = at) {
  const p = new URLSearchParams({ latitude: at.lat.toFixed(3), longitude: at.lon.toFixed(3), fuelType: fuel, includeClosed: "true" });
  const resp = await fetchWithin(`${ECONTROL}?${p}`, { headers: { Accept: "application/json" } }, 20e3);
  if (!resp.ok) throw new Error(`E-Control ${resp.status}`);
  const data = await resp.json();
  const out = [];
  for (const raw of Array.isArray(data) ? data : []) {
    const loc = raw.location || {};
    if (typeof loc.latitude !== "number" || typeof loc.longitude !== "number" || raw.id == null) continue;
    const price = ((raw.prices || []).find((x) => x.fuelType === fuel && x.amount) || {}).amount;
    const name = String(raw.name || "").split(/\s+/).filter(Boolean).join(" ");
    out.push({
      id: Number(raw.id), name,
      address: String(loc.address || "").trim(), city: [loc.postalCode, String(loc.city || "").trim()].filter(Boolean).join(" "),
      lat: round(loc.latitude, 6), lon: round(loc.longitude, 6),
      open: !!raw.open, price: price != null ? Number(price) : null,
      distance_km: round(km(from.lat, from.lon, loc.latitude, loc.longitude), 2),
    });
  }
  return out;
}
const sortStations = (list) => list.slice().sort((a, b) =>
  (a.price == null) - (b.price == null) || (a.price || 0) - (b.price || 0) || (a.distance_km || 0) - (b.distance_km || 0));
const within = (list) => (S.radius ? list.filter((s) => s.distance_km <= S.radius) : list);
const cheapest = (list) => sortStations(list).find((s) => s.price != null && s.open) || null;

// Which stations get a price depends on the point asked about: one that is not among the
// cheapest five around home can be among them around a point next to it. So E-Control is asked
// around home and around a ring of points about it (like the integration), and a price found
// anywhere wins.
const RING_POINTS = 6;
function probePoints(home, radius) {
  const d = radius ? Math.min(Math.max(radius * 0.7, 1.5), 4) : 3;
  const dlat = d / 111.32, dlon = d / (111.32 * Math.max(Math.cos((home.lat * Math.PI) / 180), 0.1));
  return Array.from({ length: RING_POINTS }, (_, i) => {
    const a = (2 * Math.PI * i) / RING_POINTS;
    return { lat: home.lat + dlat * Math.cos(a), lon: home.lon + dlon * Math.sin(a) };
  });
}
function mergeStations(batches) {
  const byId = new Map();
  for (const s of batches.flat()) {
    const have = byId.get(s.id);
    if (!have) byId.set(s.id, s); else if (have.price == null && s.price != null) have.price = s.price;
  }
  return sortStations([...byId.values()]);
}
async function fetchFuelAround(fuel) {
  const home = await fetchFuel(fuel);   // must work; a ring point only adds prices
  const ring = probePoints(S.home, S.radius), batches = [home];
  for (let i = 0; i < ring.length; i += 3) {   // three at a time, to go easy on E-Control
    batches.push(...await Promise.all(ring.slice(i, i + 3).map((p) => fetchFuel(fuel, p, S.home).catch(() => []))));
  }
  return mergeStations(batches);
}

async function loadFuels() {
  if (!S.home) return;
  const fuels = Object.keys(FUEL_NAMES);
  const results = await Promise.allSettled(fuels.map((f) => fetchFuelAround(f)));
  const next = {}, errors = {};
  results.forEach((r, i) => {
    const f = fuels[i];
    if (r.status === "fulfilled") next[f] = r.value;
    else { errors[f] = String(r.reason && r.reason.message || r.reason); if (S.fuels && S.fuels[f]) next[f] = S.fuels[f]; }
  });
  if (Object.keys(errors).length === fuels.length) {
    status(S.fuels ? "Keine Verbindung zur E-Control – zeige die zuletzt geladenen Preise." : "E-Control gerade nicht erreichbar.");
    return;
  }
  S.fuels = next;
  S.errors = S.errors && S.errors.charging ? { ...errors, charging: S.errors.charging } : errors;
  S.updated = new Date().toISOString();
  status("");
  save();
}

// ---------------------------------------------------------- charging (OSM)
const OSM_SOCKETS = {
  type2_combo: "CCS", type2: "Typ 2", type2_cable: "Typ 2 (Kabel)", chademo: "CHAdeMO", type1_combo: "CCS (Typ 1)",
  type1: "Typ 1", tesla_supercharger: "Tesla", tesla_supercharger_ccs: "Tesla (CCS)", schuko: "Schuko",
  cee_blue: "CEE blau", cee_red_16a: "CEE rot 16 A", cee_red_32a: "CEE rot 32 A",
};
function powerKw(value) {
  let best = null;
  for (const m of String(value || "").toLowerCase().matchAll(/(\d+(?:[.,]\d+)?)\s*(kw|w|kva)?/g)) {
    let n = parseFloat(m[1].replace(",", "."));
    if (m[2] === "w" || (!m[2] && n > 1000)) n /= 1000;
    best = best == null ? n : Math.max(best, n);
  }
  return best == null ? null : round(best, 1);
}
// '0,59 €/kWh; 0,10 €/min' -> lowest price per kWh and per minute
function chargePrice(text) {
  const NUM = "(\\d+(?:[.,]\\d+)?)", CUR = "(?:€|eur(?:o|os)?)", PER = "\\s*(?:/|per|pro|je)\\s*", UNIT = "(kwh|min(?:ute|uten)?)\\b";
  const res = [new RegExp(NUM + "\\s*" + CUR + PER + UNIT, "g"), new RegExp(CUR + "\\s*" + NUM + PER + UNIT, "g"), new RegExp(NUM + "\\s*ct" + PER + UNIT, "g")];
  const found = {};
  res.forEach((rx, i) => {
    for (const m of String(text || "").toLowerCase().matchAll(rx)) {
      const v = parseFloat(m[1].replace(",", ".")) / (i === 2 ? 100 : 1);
      const key = m[2] === "kwh" ? "kwh" : "min";
      if (v > 0 && v < (key === "kwh" ? 5 : 2)) found[key] = Math.min(found[key] ?? v, v);
    }
  });
  return [found.kwh ?? null, found.min ?? null];
}
const count = (v) => { const m = /^\d+/.exec(String(v || "")); return m ? Number(m[0]) : null; };
// Ad hoc charging (no contract, no charging card) from the payment tags, as in sources/charging.py:
// [true|false|null, ["Kreditkarte", ...]]. "no" counts only for the first group (cash "no" is common).
const ADHOC_TAGS = {
  "payment:credit_cards": "Kreditkarte", "payment:visa": "Kreditkarte", "payment:mastercard": "Kreditkarte",
  "payment:debit_cards": "Bankomatkarte", "payment:maestro": "Bankomatkarte", "authentication:debit_card": "Bankomatkarte",
  "payment:cards": "Karte", "payment:contactless": "kontaktlos", "payment:visa_contactless": "kontaktlos",
  "payment:mastercard_contactless": "kontaktlos", "payment:apple_pay": "kontaktlos", "payment:google_pay": "kontaktlos",
  "authentication:contactless": "kontaktlos", "payment:qr_code": "QR-Code/Web", "payment:paypal": "QR-Code/Web",
};
const ADHOC_TAGS_YES_ONLY = { "payment:cash": "bar", "payment:coins": "bar", "authentication:none": "ohne Anmeldung" };
function adhocOf(t) {
  const via = [];
  let saidNo = false;
  for (const [table, noCounts] of [[ADHOC_TAGS, true], [ADHOC_TAGS_YES_ONLY, false]]) {
    for (const [k, label] of Object.entries(table)) {
      const v = String(t[k] || "").toLowerCase();
      if (v === "yes" && !via.includes(label)) via.push(label);
      else if (v === "no" && noCounts) saidNo = true;
    }
  }
  if (/ad[\s-]?hoc/i.test(["charge", "description", "note", "payment:note"].map((k) => t[k] || "").join(" ")) && !via.includes("Ad-hoc")) via.push("Ad-hoc");
  return via.length ? [true, via] : [saidNo ? false : null, via];
}

// Stations within the radius, nearest first. First from the nightly file next to the app
// (all of Austria, built by GitHub Actions: nothing about the position leaves the phone),
// only without it live from Overpass. A failure keeps the stations loaded before.
async function loadCharging() {
  if (!S.home) return;
  const radius = S.radius || CHARGING_FALLBACK_KM;
  const key = `${S.home.lat.toFixed(3)},${S.home.lon.toFixed(3)},${radius}`;
  if (S.charging && S.charging.key === key && Date.now() - S.charging.time < DAY) return;
  if (await loadChargingFile(key, radius)) return;
  const lat = round(S.home.lat, 2), lon = round(S.home.lon, 2);
  const dlat = (radius + 2) / 111.32, dlon = (radius + 2) / (111.32 * Math.max(Math.cos((lat * Math.PI) / 180), 0.1));
  const bbox = [lat - dlat, lon - dlon, lat + dlat, lon + dlon].map((v) => v.toFixed(4)).join(",");
  const query = `[out:json][timeout:30];nwr["amenity"="charging_station"](${bbox});out center tags;`;
  let why = "";
  for (const url of OVERPASS) {
    try {
      const resp = await fetchWithin(url, { method: "POST", body: new URLSearchParams({ data: query }) }, 25e3);
      if (!resp.ok) { why = `HTTP ${resp.status}`; continue; }
      const stations = [];
      for (const el of (await resp.json()).elements || []) {
        const t = el.tags || {}, p = el.lat != null ? el : el.center || {};
        if (p.lat == null || ["private", "no"].includes(t.access)) continue;
        const d = km(S.home.lat, S.home.lon, p.lat, p.lon);
        if (d > radius) continue;
        const connectors = Object.entries(OSM_SOCKETS).filter(([k]) => t[`socket:${k}`] && t[`socket:${k}`] !== "no")
          .map(([k, label]) => ({ type: label, power_kw: powerKw(t[`socket:${k}:output`]), count: count(t[`socket:${k}`]) || 1 }));
        const powers = connectors.map((c) => c.power_kw).concat([powerKw(t["charging_station:output"]), powerKw(t.maxpower)]).filter(Boolean);
        const street = [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" ");
        const town = [t["addr:postcode"], t["addr:city"]].filter(Boolean).join(" ");
        const operator = t.operator || t.network || t.brand || null;
        const [price_kwh, price_min] = chargePrice(t.charge);
        const [adhoc, adhoc_via] = adhocOf(t);
        const max = powers.length ? Math.max(...powers) : null;
        stations.push({
          id: `osm-${el.type || "node"}-${el.id}`, name: t.name || operator || "Ladestation", operator,
          address: [street, town].filter(Boolean).join(", ") || null, lat: round(p.lat, 6), lon: round(p.lon, 6),
          distance_km: round(d, 2), max_power_kw: max, points: count(t.capacity) || count(t["capacity:motorcar"]),
          connectors, opening_hours: t.opening_hours || null,
          fee: t.charge || { no: "kostenlos", yes: "kostenpflichtig" }[t.fee] || null,
          price_kwh, price_min, adhoc, adhoc_via, source: "openstreetmap", fast: !!(max && max >= FAST_KW),
        });
      }
      stations.sort((a, b) => a.distance_km - b.distance_km);
      S.charging = { key, time: Date.now(), stations };
      delete S.errors.charging;
      save();
      return;
    } catch (e) { why = e.name === "AbortError" ? "keine Antwort" : e.message; /* next mirror */ }
  }
  S.errors = { ...S.errors, charging: `OpenStreetMap gerade nicht erreichbar (${why})` };
  save();
}

async function loadChargingFile(key, radius) {
  let data;
  try {
    const resp = await fetchWithin("data/charging-at.json", {}, 20e3);
    if (!resp.ok) return false;
    data = await resp.json();
  } catch (e) { return false; }
  const stations = [];
  for (const s of data.stations || []) {
    const d = km(S.home.lat, S.home.lon, s.lat, s.lon);
    if (d > radius) continue;
    stations.push({
      operator: null, address: null, max_power_kw: null, points: null, opening_hours: null, fee: null,
      price_kwh: null, price_min: null, adhoc: null, adhoc_via: [], ...s, connectors: (s.connectors || []).map((c) => ({ power_kw: null, count: 1, ...c })),
      distance_km: round(d, 2), source: "openstreetmap", fast: !!(s.max_power_kw && s.max_power_kw >= FAST_KW),
    });
  }
  stations.sort((a, b) => a.distance_km - b.distance_km);
  S.charging = { key, time: Date.now(), stations, updated: data.updated };
  delete S.errors.charging;
  save();
  return true;
}

// ------------------------------------------------------------------ location
async function reverse(lat, lon) {
  const p = new URLSearchParams({ format: "jsonv2", lat: lat.toFixed(3), lon: lon.toFixed(3), zoom: 17, addressdetails: 1, "accept-language": "de" });
  try {
    const a = ((await (await fetchWithin(`${NOMINATIM}/reverse?${p}`, {}, 8e3)).json()) || {}).address || {};
    const street = a.road || a.pedestrian || a.hamlet;
    const town = a.city || a.town || a.village || a.municipality;
    return { text: [street, [a.postcode, town].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "Aktueller Standort", town };
  } catch (e) { return { text: "Aktueller Standort", town: null }; }
}
function position() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { maximumAge: 10 * 60e3, timeout: 10e3 });
  });
}
async function setHome(lat, lon, where) {
  S.home = { lat: round(lat, 3), lon: round(lon, 3), address: where.text, town: where.town };
  S.fuels = null;     // other place: old prices do not apply
  S.alarmState = {};
  save();
}
// Device position as start point (unless a place was chosen by hand). False when there is none.
async function locate(force) {
  if (!S.useLocation || (S.manualHome && !force)) return false;
  const pos = await position();
  if (!pos) {
    status(S.home ? "" : "Standort nicht freigegeben: oben „Ort“ wählen.");
    return false;
  }
  const lat = pos.coords.latitude, lon = pos.coords.longitude;
  if (!S.home || S.manualHome || km(S.home.lat, S.home.lon, lat, lon) >= 0.3) {   // less than 300 m: keep it
    await setHome(lat, lon, await reverse(lat, lon));
    S.manualHome = false;
    save();
    return true;
  }
  return false;
}
// An address typed by hand, searched in Austria only (OpenStreetMap Nominatim)
async function geocode(q) {
  const p = new URLSearchParams({ format: "jsonv2", q: q.trim(), countrycodes: "at", limit: 1, addressdetails: 1, "accept-language": "de" });
  return ((await (await fetchWithin(`${NOMINATIM}/search?${p}`, {}, 8e3)).json()) || [])[0] || null;
}
// A town or address typed by hand as start point
async function searchPlace() {
  const q = prompt("Ort oder Adresse in Österreich:", S.home && S.manualHome ? S.home.town || "" : "");
  if (!q || !q.trim()) return;
  try {
    const hit = await geocode(q);
    if (!hit) { status(`„${q.trim()}“ nicht gefunden.`); return; }
    const a = hit.address || {};
    const town = a.city || a.town || a.village || a.municipality || q.trim();
    await setHome(Number(hit.lat), Number(hit.lon), { text: hit.display_name.split(",").slice(0, 3).join(","), town });
    S.manualHome = true;
    save();
    await refresh();
  } catch (e) { status("Ortssuche gerade nicht möglich."); }
}

// ------------------------------------------------------------- commuter mode
// Route from the OSRM server of FOSSGIS (without motorways: Valhalla), E-Control every 5 km along it, each station with
// its km along the way and the detour there and back. Start and destination go out rounded.
async function setCommute() {
  const c = S.commute || {};
  const from = prompt("Pendelstrecke – Start (z. B. „Linz, Hauptplatz“).\nLeer lassen = Pendler-Modus aus.", c.from ? c.from.text : (S.home ? S.home.address : ""));
  if (from === null) return;
  if (!from.trim()) { S.commute = null; S.commuteData = null; save(); CARD_RESET(); render(); return; }
  const to = prompt("Pendelstrecke – Ziel (z. B. „Steyr, Werkstraße 1“):", c.to ? c.to.text : "");
  if (!to || !to.trim()) return;
  status("Strecke wird gesucht …");
  try {
    const [a, b] = await Promise.all([geocode(from), geocode(to)]);
    if (!a || !b) { status(`„${(!a ? from : to).trim()}“ nicht gefunden.`); return; }
    // "Stadtplatz, Steyr": street and town, the town last (the card shows "Linz → Steyr")
    const place = (hit) => {
      const ad = hit.address || {}, street = ad.road || ad.pedestrian || ad.square || ad.hamlet;
      const town = ad.city || ad.town || ad.village || ad.municipality;
      return { lat: Number(hit.lat), lon: Number(hit.lon), name: town ? [street, town].filter(Boolean).join(", ") : hit.display_name.split(", ").slice(0, 3).join(", ") };
    };
    S.commute = { from: { text: from.trim(), ...place(a) }, to: { text: to.trim(), ...place(b) }, detour: (S.commute && S.commute.detour) ?? 2,
      avoidMotorways: !!(S.commute && S.commute.avoidMotorways) };
    S.commuteData = null;
    save();
    CARD_RESET();
    render();
    await loadCommute();
    status("");
    render();
  } catch (e) { status("Strecke gerade nicht abrufbar."); }
}

function routeKm(points) { let t = 0; for (let i = 1; i < points.length; i++) t += km(...points[i - 1], ...points[i]); return t; }
function samplePoints(points) {
  const step = Math.max(STEP_KM, routeKm(points) / (MAX_SAMPLES - 1));
  const out = [points[0]];
  let acc = 0, next = step;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = km(...a, ...b);
    while (d > 0 && acc + d >= next) { const t = (next - acc) / d; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); next += step; }
    acc += d;
  }
  if (km(...out[out.length - 1], ...points[points.length - 1]) > 0.5) out.push(points[points.length - 1]);
  const seen = new Set();
  return out.map(([la, lo]) => [round(la, 3), round(lo, 3)]).filter((p) => !seen.has(p.join()) && seen.add(p.join()));
}
// [km from the route, km along the route]
function locateOnRoute(points, lat, lon) {
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;
  let best = Infinity, along = 0, acc = 0;
  for (let i = 1; i < points.length; i++) {
    const ax = (points[i - 1][1] - lon) * kx, ay = (points[i - 1][0] - lat) * ky;
    const bx = (points[i][1] - lon) * kx, by = (points[i][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay, seg2 = dx * dx + dy * dy;
    const t = seg2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / seg2)) : 0;
    const d = Math.hypot(ax + dx * t, ay + dy * t), seg = Math.sqrt(seg2);
    if (d < best) { best = d; along = acc + seg * t; }
    acc += seg;
  }
  return [best, along];
}
async function loadRoute() {
  const c = S.commute;
  const key = [c.from.lat, c.from.lon, c.to.lat, c.to.lon].map((v) => v.toFixed(3)).join(",") + (c.avoidMotorways ? ";no-motorway" : "");
  const d = S.commuteData;
  if (d && d.key === key && d.route && Date.now() - d.routeTime < ROUTE_MAX_AGE) return d.route;
  let coords, distance, duration;
  if (c.avoidMotorways) {
    const q = { locations: [{ lat: round(c.from.lat, 3), lon: round(c.from.lon, 3) }, { lat: round(c.to.lat, 3), lon: round(c.to.lon, 3) }],
      costing: "auto", costing_options: { auto: { use_highways: 0 } }, directions_type: "none", units: "kilometers" };
    const data = await (await fetchWithin(`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(q))}`, {}, 20e3)).json();
    const t = data.trip;
    if (!t || t.status !== 0 || !t.legs || !t.legs.length) throw new Error("Keine Route ohne Autobahn gefunden");
    coords = t.legs.flatMap((l) => decodePolyline(l.shape || ""));
    distance = t.summary.length; duration = t.summary.time;
  } else {
    const url = `${ROUTING}/${c.from.lon.toFixed(3)},${c.from.lat.toFixed(3)};${c.to.lon.toFixed(3)},${c.to.lat.toFixed(3)}?overview=full&geometries=geojson&steps=false`;
    const data = await (await fetchWithin(url, {}, 20e3)).json();
    if (data.code !== "Ok" || !data.routes || !data.routes.length) throw new Error("Keine Route gefunden");
    const r = data.routes[0];
    coords = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    distance = r.distance / 1000; duration = r.duration;
  }
  const points = [];
  for (const [lat, lon] of coords) {
    const p = [round(lat, 5), round(lon, 5)];
    if (!points.length || km(...points[points.length - 1], ...p) >= 0.05) points.push(p);
  }
  const last = coords[coords.length - 1];
  if (last && points[points.length - 1].join() !== [round(last[0], 5), round(last[1], 5)].join()) points.push([round(last[0], 5), round(last[1], 5)]);
  const route = { points, distance_km: round(distance, 1), duration_min: Math.round(duration / 60) };
  S.commuteData = { key, route, routeTime: Date.now(), fuels: d && d.key === key ? d.fuels : null };
  return route;
}
// encoded polyline (Valhalla: 6 decimals) -> [[lat, lon], ...]
function decodePolyline(text, precision = 6) {
  const out = [], f = 10 ** precision;
  let i = 0, lat = 0, lon = 0;
  while (i < text.length) {
    for (const isLat of [true, false]) {
      let shift = 0, result = 0, b;
      do { b = text.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (isLat) lat += delta; else lon += delta;
    }
    out.push([lat / f, lon / f]);
  }
  return out;
}
async function loadCommute() {
  if (!S.commute) return;
  try {
    const route = await loadRoute();
    const samples = samplePoints(route.points);
    const fuels = ["DIE", "SUP"].concat(within((S.fuels || {}).GAS || []).length ? ["GAS"] : []);
    const out = {};
    for (const f of fuels) {
      const batches = [];
      for (let i = 0; i < samples.length; i += 4) {   // four at a time, to go easy on E-Control
        batches.push(...await Promise.all(samples.slice(i, i + 4).map(([lat, lon]) => fetchFuel(f, { lat, lon }).catch(() => []))));
      }
      const byId = new Map();
      for (const s of batches.flat()) {
        const have = byId.get(s.id);
        if (!have) byId.set(s.id, s); else if (have.price == null && s.price != null) have.price = s.price;
      }
      out[f] = [...byId.values()].map((s) => {
        const [offset, along] = locateOnRoute(route.points, s.lat, s.lon);
        return { ...s, route_km: round(along, 1), detour_km: round(2 * offset, 1), distance_km: null, offset };
      }).filter((s) => s.offset <= KEEP_OFFSET_KM).map(({ offset, ...s }) => s).sort((a, b) => a.route_km - b.route_km);
    }
    if (!Object.values(out).some((l) => l.length) && S.commuteData.fuels) throw new Error("E-Control gerade nicht erreichbar");
    S.commuteData.fuels = out;
    delete S.errors.commute;
  } catch (e) {
    S.errors = { ...S.errors, commute: `Pendelstrecke: ${e.name === "AbortError" ? "keine Antwort" : e.message}` };
  }
  save();
}
const commuteStations = (f) => (S.commute && S.commuteData && S.commuteData.fuels ? S.commuteData.fuels[f] || [] : [])
  .filter((s) => s.detour_km <= (S.commute.detour ?? 2) + 1e-9);

// ---------------------------------------------------------------- price alarm
function alarmCandidate(list) {
  return cheapest(S.favorites.length ? list.filter(isFavorite) : list);
}
// Once per fuel, again only when the price drops further; reset when it rises above the limit.
function checkAlarms() {
  const alarms = {}, fresh = [];
  for (const f of Object.keys(FUEL_NAMES)) {
    const limit = S.limits[f] || 0;
    const best = alarmCandidate(within((S.fuels || {})[f] || []).concat(commuteStations(f)));
    if (!limit || !best || best.price > limit + 1e-9) { if (!S.errors[f]) delete S.alarmState[f]; continue; }
    alarms[f] = best.id;
    const last = S.alarmState[f];
    if (!last || best.price < last.price - 1e-9) { S.alarmState[f] = { price: best.price, station: best.id }; fresh.push([f, best]); }
  }
  if (fresh.length) { save(); announce(fresh); }
  return alarms;
}
const eur = (v) => (v == null ? "?" : `€ ${v.toFixed(3).replace(".", ",")}`);
async function announce(fresh) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const [f0, s0] = fresh[0];
  const title = fresh.length === 1 ? `⛽ ${FUEL_NAMES[f0]} um ${eur(s0.price)}` : `⛽ ${fresh.length} Preis-Alarme`;
  const where = (s) => (s.route_km != null ? `auf der Strecke nach ${Math.round(s.route_km)} km, Umweg ${s.detour_km.toFixed(1).replace(".", ",")} km`
    : `${s.distance_km.toFixed(1).replace(".", ",")} km`);
  const body = fresh.map(([f, s]) => `${FUEL_NAMES[f]} ${eur(s.price)}: ${s.name}, ${[s.address, s.city].filter(Boolean).join(", ")} · ${where(s)}`).join("\n");
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { body, icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "spritalarm" });
  } catch (e) {
    try { new Notification(title, { body, icon: "icons/icon-192.png" }); } catch (e2) { /* not supported */ }
  }
}
async function askNotifications() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  try { await Notification.requestPermission(); } catch (e) { /* not supported here */ }
}

// ------------------------------------------- Home Assistant for the card
function entity(id, key, state, attributes) {
  return { reg: { entity_id: id, platform: "spritalarm", translation_key: key },
           st: { entity_id: id, state: state == null ? "unknown" : String(state), attributes, last_updated: S.updated || new Date().toISOString() } };
}
const slug = (t) => words(t).join("_").replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "ss");

function buildHass() {
  const fuels = Object.keys(FUEL_NAMES).filter((f) => f !== "GAS" || within((S.fuels || {}).GAS || []).length);
  const alarms = checkAlarms();
  const inRadius = Object.fromEntries(fuels.map((f) => [f, sortStations(within((S.fuels || {})[f] || []))]));
  const list = [];
  list.push(entity("sensor.spritalarm_tankstellen", "stations", S.fuels ? new Set(Object.values(inRadius).flat().map((s) => s.id)).size : null, {
    radius_km: S.radius || null,
    start_address: S.home ? S.home.address : "Standort nicht freigegeben",
    errors: S.errors || {},
    alarms: Object.fromEntries(Object.entries(alarms).map(([f, id]) => [FUEL_NAMES[f], id])),
    fuel_names: Object.fromEntries(fuels.map((f) => [f, FUEL_NAMES[f]])),
    fuels: Object.fromEntries(fuels.map((f) => [f, inRadius[f].map((s) => ({
      ...s, brand: brandOf(s.name), favorite: isFavorite(s), alarm: alarms[f] === s.id,
    }))])),
  }));
  for (const f of fuels) {
    const best = cheapest(inRadius[f]);
    list.push(entity(`sensor.spritalarm_bester_preis_${slug(FUEL_NAMES[f])}`, "best_price", best ? best.price : null, {
      fuel: f, fuel_name: FUEL_NAMES[f], limit: S.limits[f] || null,
      ...(best ? { station: best.name, address: [best.address, best.city].filter(Boolean).join(", "), distance_km: best.distance_km,
                   latitude: best.lat, longitude: best.lon, alarm: alarms[f] === best.id } : {}),
    }));
    list.push(entity(`number.spritalarm_alarm_unter_${slug(FUEL_NAMES[f])}_preis`, "limit", S.limits[f] || 0, { fuel: f, fuel_name: FUEL_NAMES[f] }));
  }
  // always there (the card looks its entities up only once); 'unknown' until OpenStreetMap answers
  const charging = S.charging ? S.charging.stations.filter((s) => !S.radius || s.distance_km <= S.radius) : [];
  {
    const fast = charging.filter((s) => (s.max_power_kw || 0) >= FAST_KW);
    const priced = charging.filter((s) => s.price_kwh != null).sort((a, b) => a.price_kwh - b.price_kwh || a.distance_km - b.distance_km);
    list.push(entity("sensor.spritalarm_ladestationen", "charging", S.charging ? charging.length : null, {
      source: "openstreetmap", fast_chargers: fast.length, adhoc_stations: charging.filter((s) => s.adhoc).length,
      nearest_fast_charger: fast[0] ? fast[0].name : null, nearest_fast_charger_km: fast[0] ? fast[0].distance_km : null,
      stations_with_price: priced.length, cheapest_price_kwh: priced[0] ? priced[0].price_kwh : null,
      cheapest_price_station: priced[0] ? priced[0].name : null, stations: charging,
    }));
  }
  if (S.commute) {
    const d = S.commuteData || {}, r = d.route || {};
    const on = Object.fromEntries(fuels.map((f) => [f, commuteStations(f)]));
    const homeBest = (f) => cheapest(inRadius[f]);
    const best = (l) => l.filter((s) => s.price != null && s.open).sort((a, b) => a.price - b.price || a.detour_km - b.detour_km)[0] || null;
    list.push(entity("sensor.spritalarm_tankstellen_auf_der_pendelstrecke", "commute", d.fuels ? new Set(Object.values(on).flat().map((s) => s.id)).size : null, {
      from: S.commute.from.name, to: S.commute.to.name, distance_km: r.distance_km ?? null, duration_min: r.duration_min ?? null,
      max_detour_km: S.commute.detour ?? 2, avoid_motorways: !!S.commute.avoidMotorways,
      best: Object.fromEntries(fuels.filter((f) => best(on[f])).map((f) => [f, best(on[f]).id])),
      fuels: Object.fromEntries(fuels.map((f) => [f, on[f].map((s) => ({ ...s, brand: brandOf(s.name), favorite: isFavorite(s), alarm: alarms[f] === s.id }))])),
    }));
    for (const f of fuels) {
      const b = best(on[f]), h = homeBest(f);
      list.push(entity(`sensor.spritalarm_bester_preis_unterwegs_${slug(FUEL_NAMES[f])}`, "commute_best_price", b ? b.price : null, {
        fuel: f, fuel_name: FUEL_NAMES[f],
        ...(b ? { station: b.name, route_km: b.route_km, detour_km: b.detour_km, latitude: b.lat, longitude: b.lon,
                  saving_cent: h ? round((h.price - b.price) * 100, 1) : null } : {}),
      }));
    }
    list.push(entity("number.spritalarm_umweg_pendelstrecke", "commute_detour", S.commute.detour ?? 2, {}));
    list.push(entity("switch.spritalarm_autobahn_vermeiden", "avoid_motorways", S.commute.avoidMotorways ? "on" : "off", {}));
  }
  list.push(entity("text.spritalarm_filter", "filter", S.filter, {}));
  const options = fuels.map((f) => FUEL_NAMES[f]);
  if (!options.includes(S.fuel)) S.fuel = options[0];
  list.push(entity("select.spritalarm_spritsorte", "fuel_filter", S.fuel, {
    options, fuel: Object.keys(FUEL_NAMES).find((f) => FUEL_NAMES[f] === S.fuel),
  }));
  list.push(entity("number.spritalarm_umkreis", "radius", S.home ? S.radius : 0, { start_address: S.home ? S.home.address : null }));
  const all = Object.values(inRadius).flat();
  brandNames().forEach((b) => {
    const on = S.favorites.some((f) => f.toLowerCase() === b.toLowerCase());
    list.push(entity(`switch.spritalarm_alarm_${slug(b)}`, "brand", on ? "on" : "off", {
      brand: b, friendly_name: b, stations: new Set(all.filter((s) => matchesBrand(s.name, [b])).map((s) => s.id)).size,
    }));
  });
  return {
    entities: Object.fromEntries(list.map((e) => [e.reg.entity_id, e.reg])),
    states: Object.fromEntries(list.map((e) => [e.st.entity_id, e.st])),
    config: S.home ? { latitude: S.home.lat, longitude: S.home.lon, location_name: "Startpunkt" } : { location_name: "Startpunkt" },
    themes: { darkMode: matchMedia("(prefers-color-scheme: dark)").matches },
    callService,
  };
}

async function callService(domain, service, data) {
  const id = data.entity_id || "";
  if (domain === "text") S.filter = data.value || "";
  else if (domain === "select") S.fuel = data.option;
  else if (domain === "number" && id === "number.spritalarm_umkreis") {
    S.radius = Math.max(0, Math.round(Number(data.value) || 0));
    if (!S.home) { status("Für den Umkreis zuerst einen Standort wählen."); }
  } else if (domain === "number" && id === "number.spritalarm_umweg_pendelstrecke") {
    S.commute = { ...S.commute, detour: Math.max(0, Math.min(5, Number(data.value) || 0)) };
  } else if (domain === "number") {
    const fuel = HASS.states[id].attributes.fuel;
    S.limits = { ...S.limits, [fuel]: Number(data.value) || 0 };
    if (S.limits[fuel]) askNotifications();
  } else if (domain === "switch" && id === "switch.spritalarm_autobahn_vermeiden") {
    S.commute = { ...S.commute, avoidMotorways: service === "turn_on" || (service === "toggle" && !S.commute.avoidMotorways) };
  } else if (domain === "switch") {
    const brand = HASS.states[id].attributes.brand;
    const on = S.favorites.some((f) => f.toLowerCase() === brand.toLowerCase());
    S.favorites = on ? S.favorites.filter((f) => f.toLowerCase() !== brand.toLowerCase()) : [...S.favorites, brand];
  }
  save();
  render();
  if (domain === "number" && id === "number.spritalarm_umkreis") { await loadCharging(); render(); }
  if (id === "switch.spritalarm_autobahn_vermeiden") { status("Strecke wird neu berechnet …"); await loadCommute(); status(""); render(); }
}

// ----------------------------------------------------------------- rendering
let HASS = null;
let CARD = null;
// the card looks its entities up only once: after switching the commuter mode on or off it must look again
function CARD_RESET() { if (CARD) CARD._ids = false; }
function status(text) { $("status").textContent = text || ""; }
function render() {
  HASS = buildHass();
  if (!CARD) {
    CARD = document.createElement("spritalarm-card");
    CARD.setConfig({ title: "SpritAlarm", max_rows: 40, max_charging: 6 });
    $("card").appendChild(CARD);
  }
  try { CARD.hass = HASS; } catch (e) { console.error(e); }  // a drawing error must not stop the app
  const upd = S.updated ? new Date(S.updated) : null;
  $("updated").textContent = upd ? `Stand ${upd.toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" })}` : "";
  $("loc").textContent = S.home && !S.manualHome ? `📍 ${S.home.town || "Standort"}` : "📍 Standort";
  $("place").textContent = S.home && S.manualHome ? `🔎 ${S.home.town || "Ort"}` : "🔎 Ort";
  $("loc").classList.toggle("on", !!(S.home && !S.manualHome));
  $("place").classList.toggle("on", !!(S.home && S.manualHome));
  $("loc").title = S.home ? `Startpunkt: ${S.home.address}` : "Aktuellen Standort verwenden";
  $("commute").textContent = S.commute ? `🚗 ${S.commute.to.name.split(", ").slice(-1)[0]}` : "🚗 Strecke";
  $("commute").classList.toggle("on", !!S.commute);
  $("commute").title = S.commute ? `Pendelstrecke: ${S.commute.from.text} → ${S.commute.to.text}` : "Pendelstrecke festlegen: Tankstellen auf dem Weg";
}

let busy = null;
async function refresh() {
  if (busy) return busy;
  busy = (async () => {
    if (!S.home) { render(); return; }
    await loadFuels();
    render();            // prices at once ...
    await loadCharging(); // ... charging stations follow
    render();
    if (S.commute) { await loadCommute(); render(); }   // ... and the stations on the way
  })();
  try { await busy; } finally { busy = null; }
}

async function start() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  $("version").textContent = `Version ${document.documentElement.dataset.version || "dev"}`;
  render();   // the last prices at once
  if (!S.manualHome) {
    status(S.useLocation && navigator.geolocation && !S.home ? "Standort wird gesucht …" : "");
    await locate();
  }
  await refresh();
  listen();
}

function listen() {
  $("loc").addEventListener("click", async () => {
    S.useLocation = true;
    status("Standort wird gesucht …");
    if (await locate(true) || S.home) { status(""); await refresh(); }
    askNotifications();
  });
  $("place").addEventListener("click", searchPlace);
  $("commute").addEventListener("click", setCommute);
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    const moved = await locate();
    if (moved || !S.updated || Date.now() - new Date(S.updated) > 60e3) await refresh();
  });
  setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
  pullToRefresh();
}

// pull down at the top of the page to load the prices again
function pullToRefresh() {
  const ind = $("ptr");
  const GO = 64, MAX = 96;
  let y0 = null, pull = 0, spinning = false;
  const move = (px, animate) => {
    ind.style.transition = animate ? "transform .2s, opacity .2s" : "none";
    ind.style.transform = `translate(-50%, ${px - 48}px)`;
    ind.style.opacity = String(Math.min(1, px / GO));
    ind.firstElementChild.style.transform = spinning ? "" : `rotate(${px * 4}deg)`;
  };
  const reset = () => { y0 = null; ind.classList.remove("ready"); move(0, true); };
  window.addEventListener("touchstart", (e) => {
    if (spinning || window.scrollY > 0 || e.touches.length !== 1) return;
    y0 = e.touches[0].clientY;
    pull = 0;
  }, { passive: true });
  window.addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    if (window.scrollY > 0) return reset();
    pull = Math.min(MAX, Math.max(0, e.touches[0].clientY - y0) * 0.5);
    ind.classList.toggle("ready", pull >= GO);
    move(pull, false);
  }, { passive: true });
  window.addEventListener("touchcancel", reset);
  window.addEventListener("touchend", async () => {
    if (y0 === null) return;
    y0 = null;
    if (pull < GO) return reset();
    spinning = true;
    ind.classList.add("spin");
    move(GO, true);
    try { await locate(); await refresh(); } finally {
      spinning = false;
      ind.classList.remove("spin", "ready");
      move(0, true);
    }
  });
}
start();
