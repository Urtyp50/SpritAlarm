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
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",   // only when the first two are busy
];
const NOMINATIM = "https://nominatim.openstreetmap.org";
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
// E-Control answers with the stations around a point; by law only the cheapest come with a price.
async function fetchFuel(fuel) {
  const p = new URLSearchParams({ latitude: S.home.lat.toFixed(3), longitude: S.home.lon.toFixed(3), fuelType: fuel, includeClosed: "true" });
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
      distance_km: round(km(S.home.lat, S.home.lon, loc.latitude, loc.longitude), 2),
    });
  }
  return out;
}
const sortStations = (list) => list.slice().sort((a, b) =>
  (a.price == null) - (b.price == null) || (a.price || 0) - (b.price || 0) || (a.distance_km || 0) - (b.distance_km || 0));
const within = (list) => (S.radius ? list.filter((s) => s.distance_km <= S.radius) : list);
const cheapest = (list) => sortStations(list).find((s) => s.price != null && s.open) || null;

async function loadFuels() {
  if (!S.home) return;
  const fuels = Object.keys(FUEL_NAMES);
  const results = await Promise.allSettled(fuels.map(fetchFuel));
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
        const max = powers.length ? Math.max(...powers) : null;
        stations.push({
          id: `osm-${el.type || "node"}-${el.id}`, name: t.name || operator || "Ladestation", operator,
          address: [street, town].filter(Boolean).join(", ") || null, lat: round(p.lat, 6), lon: round(p.lon, 6),
          distance_km: round(d, 2), max_power_kw: max, points: count(t.capacity) || count(t["capacity:motorcar"]),
          connectors, opening_hours: t.opening_hours || null,
          fee: t.charge || { no: "kostenlos", yes: "kostenpflichtig" }[t.fee] || null,
          price_kwh, price_min, source: "openstreetmap", fast: !!(max && max >= FAST_KW),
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
      price_kwh: null, price_min: null, ...s, connectors: (s.connectors || []).map((c) => ({ power_kw: null, count: 1, ...c })),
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
// A town or address typed by hand (Austria only)
async function searchPlace() {
  const q = prompt("Ort oder Adresse in Österreich:", S.home && S.manualHome ? S.home.town || "" : "");
  if (!q || !q.trim()) return;
  const p = new URLSearchParams({ format: "jsonv2", q: q.trim(), countrycodes: "at", limit: 1, addressdetails: 1, "accept-language": "de" });
  try {
    const hit = ((await (await fetchWithin(`${NOMINATIM}/search?${p}`, {}, 8e3)).json()) || [])[0];
    if (!hit) { status(`„${q.trim()}“ nicht gefunden.`); return; }
    const a = hit.address || {};
    const town = a.city || a.town || a.village || a.municipality || q.trim();
    await setHome(Number(hit.lat), Number(hit.lon), { text: hit.display_name.split(",").slice(0, 3).join(","), town });
    S.manualHome = true;
    save();
    await refresh();
  } catch (e) { status("Ortssuche gerade nicht möglich."); }
}

// ---------------------------------------------------------------- price alarm
function alarmCandidate(list) {
  return cheapest(S.favorites.length ? list.filter(isFavorite) : list);
}
// Once per fuel, again only when the price drops further; reset when it rises above the limit.
function checkAlarms() {
  const alarms = {}, fresh = [];
  for (const f of Object.keys(FUEL_NAMES)) {
    const limit = S.limits[f] || 0;
    const best = alarmCandidate(within((S.fuels || {})[f] || []));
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
  const body = fresh.map(([f, s]) => `${FUEL_NAMES[f]} ${eur(s.price)}: ${s.name}, ${[s.address, s.city].filter(Boolean).join(", ")} · ${s.distance_km.toFixed(1).replace(".", ",")} km`).join("\n");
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
      source: "openstreetmap", fast_chargers: fast.length,
      nearest_fast_charger: fast[0] ? fast[0].name : null, nearest_fast_charger_km: fast[0] ? fast[0].distance_km : null,
      stations_with_price: priced.length, cheapest_price_kwh: priced[0] ? priced[0].price_kwh : null,
      cheapest_price_station: priced[0] ? priced[0].name : null, stations: charging,
    }));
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
  } else if (domain === "number") {
    const fuel = HASS.states[id].attributes.fuel;
    S.limits = { ...S.limits, [fuel]: Number(data.value) || 0 };
    if (S.limits[fuel]) askNotifications();
  } else if (domain === "switch") {
    const brand = HASS.states[id].attributes.brand;
    const on = S.favorites.some((f) => f.toLowerCase() === brand.toLowerCase());
    S.favorites = on ? S.favorites.filter((f) => f.toLowerCase() !== brand.toLowerCase()) : [...S.favorites, brand];
  }
  save();
  render();
  if (domain === "number" && id === "number.spritalarm_umkreis") { await loadCharging(); render(); }
}

// ----------------------------------------------------------------- rendering
let HASS = null;
let CARD = null;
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
