// SpritAlarm sidebar panel. Plain web component, no build step.

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d) =>
  v == null ? "–" : Number(v).toLocaleString("de-AT", { minimumFractionDigits: d, maximumFractionDigits: d });
const euro = (v) => (v == null ? "–" : `€ ${num(v, 3)}`);
const km = (v) => (v == null ? "" : `${num(v, 1)} km`);
const route = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(lat)},${encodeURIComponent(lon)}`;

const BRAND_CLASS = {
  OMV: "omv", Avanti: "avanti", BP: "bp", Shell: "shell", Eni: "eni", JET: "jet", "Turmöl": "turmoel",
  Genol: "genol", Avia: "avia", IQ: "iq", SOCAR: "socar", Diskont: "diskont",
};
// Logos are loaded from each brand's own website; if one fails, the coloured text badge is shown.
const BRAND_LOGO = {
  "OMV": "https://www.omv.at/de/apple-icon?501ffb4766b99abf",
  "Avanti": "https://www.avanti.at/de/apple-icon?501ffb4766b99abf",
  "BP": "https://www.bp.com/apple-icon.png?9d70f173904839e3",
  "Shell": "https://www.shell.at/etc.clientlibs/amidala/clientlibs/theme-base/resources/favicon/apple-touch-icon.png",
  "Eni": "https://www.eni.com/content/dam/enicom/images/favicons/favicon-96x96.png",
  "JET": "https://www.jet-austria.at/assets/favicon/apple-icon-180x180.png",
  "Turmöl": "https://xn--turml-mua.at/assets/favicons/apple-touch-icon.cbfef3ef.png",
  "Genol": "https://www.genol.at/wp-content/uploads/2018/01/genol-logo-300x118.jpg",
  "Avia": "https://www.avia.at/sites/www.avia.at/apple-touch-icon.png",
  "IQ": "https://iqcard.at/wp-content/uploads/2021/09/iqcard-logo.png",
  "SOCAR": "https://www.socarenergy.at/includes/socar_header_logo.png"
};
// E-Control day codes; FE = public holiday
const DAYS = ["SO", "MO", "DI", "MI", "DO", "FR", "SA"];

const FUEL_SORTS = {
  price: { label: "Preis", fn: (a, b) => (a.price ?? 1e9) - (b.price ?? 1e9) || (a.distance_km ?? 0) - (b.distance_km ?? 0) },
  distance: { label: "Entfernung", fn: (a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9) },
};
const CHARGE_SORTS = {
  distance: { label: "Entfernung", fn: (a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9) },
  price: { label: "Preis pro kWh", fn: (a, b) => (a.price_kwh ?? 1e9) - (b.price_kwh ?? 1e9) || (a.distance_km ?? 0) - (b.distance_km ?? 0) },
};
const POWER_STEPS = [0, 11, 50, 150];
// "0,59 €/kWh · 0,10 €/min" from the parsed prices, or null
const chargePrice = (s) =>
  [s.price_kwh != null ? `${num(s.price_kwh, 2)} €/kWh` : null, s.price_min != null ? `${num(s.price_min, 2)} €/min` : null]
    .filter(Boolean)
    .join(" · ") || null;
// ad hoc charging badge: yes (with how to pay), no, or nothing when unknown
const adhocBadge = (s) =>
  s.adhoc === true
    ? `<span class="adhoc a-yes" title="Laden ohne Vertrag oder Ladekarte${s.adhoc_via?.length ? `: ${esc(s.adhoc_via.join(", "))}` : ""}">A-H</span>`
    : s.adhoc === false
      ? `<span class="adhoc a-no" title="Laut Daten nur mit Ladekarte oder Vertrag">A-H</span>`
      : "";

class SpritAlarmPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._data = null;
    this._error = null;
    this._loading = false;
    this._state = { tab: "fuel", fuel: null, q: "", onlyFavorites: false, sort: "price", chargeSort: "distance", power: 0, onlyAdhoc: false };
    try {
      Object.assign(this._state, JSON.parse(localStorage.getItem("spritalarm-panel") || "{}"));
    } catch (e) {
      /* ignore */
    }
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._load();
    const menu = this.shadowRoot.querySelector("ha-menu-button");
    if (menu) menu.hass = hass;
  }

  set narrow(narrow) {
    this._narrow = narrow;
    const menu = this.shadowRoot.querySelector("ha-menu-button");
    if (menu) menu.narrow = narrow;
  }

  set panel(panel) {
    this._panel = panel;
  }

  connectedCallback() {
    this._render();
    this._timer = setInterval(() => this._load(true), 5 * 60 * 1000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
  }

  async _load(silent = false) {
    if (!this._hass) return;
    if (!silent) {
      this._loading = true;
      this._render();
    }
    try {
      this._data = await this._hass.callWS({ type: "spritalarm/data" });
      this._error = null;
    } catch (err) {
      this._error = err?.message || String(err);
    }
    this._loading = false;
    this._render();
  }

  async _refresh() {
    this._loading = true;
    this._render();
    try {
      await this._hass.callService("spritalarm", "refresh", {});
    } catch (err) {
      this._error = err?.message || String(err);
    }
    await this._load();
  }

  _set(patch) {
    Object.assign(this._state, patch);
    try {
      localStorage.setItem("spritalarm-panel", JSON.stringify(this._state));
    } catch (e) {
      /* ignore */
    }
    this._render();
  }

  _fuel() {
    const fuels = Object.keys(this._data?.fuel_names || {});
    return fuels.includes(this._state.fuel) ? this._state.fuel : fuels[0];
  }

  _today(hours) {
    const code = DAYS[new Date().getDay()];
    const h = (hours || []).find((x) => x.day === code);
    if (!h) return "";
    if (h.from === "00:00" && (h.to === "24:00" || h.to === "00:00")) return "heute 0–24 Uhr";
    return `heute ${esc(h.from)}–${esc(h.to)} Uhr`;
  }

  _fuelCard(s) {
    const hasPrice = s.price != null;
    const pay = [s.payment?.cash ? "bar" : null, s.payment?.debitCard ? "Bankomat" : null, s.payment?.creditCard ? "Kreditkarte" : null]
      .filter(Boolean)
      .join(" · ");
    const limit = this._data.limits?.[s.fuel];
    return `
      <article class="card ${s.alarm ? "match" : ""} ${s.open ? "" : "closed"}">
        <div class="body">
          <div class="top">
            <span class="store ${s.brand ? `b-${BRAND_CLASS[s.brand] || "x"}` : ""}">${esc(s.brand || "Tankstelle")}</span>
            ${s.alarm ? `<span class="alarm" title="Unter deinem Alarm von ${euro(limit)}">🔔 Alarm</span>` : ""}
            ${s.favorite ? `<span class="fav" title="Lieblingstankstelle">★ Favorit</span>` : ""}
            ${s.open ? "" : `<span class="shut">geschlossen</span>`}
            ${BRAND_LOGO[s.brand] ? `<span class="blogo" title="${esc(s.brand)}"><img src="${esc(BRAND_LOGO[s.brand])}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>` : ""}
          </div>
          <h3>${esc(s.name)}</h3>
          <div class="pkg">${esc([s.address, [s.postal_code, s.city].filter(Boolean).join(" ")].filter(Boolean).join(", "))}</div>
          <div class="crate">
            <span class="label">${esc(this._data.fuel_names[s.fuel] || s.fuel)}</span>
            ${hasPrice ? `<span class="now">${euro(s.price)}</span><span class="unit">pro Liter</span>` : `<span class="na">kein Preis gemeldet</span>`}
          </div>
          <div class="pl">${[
            s.route_km != null ? `nach ${num(s.route_km, 0)} km · ${num(s.detour_km, 1)} km Umweg` : km(s.distance_km),
            this._today(s.opening_hours),
          ].filter(Boolean).join(" · ")}</div>
          ${pay ? `<div class="cond">Zahlung: ${pay}</div>` : ""}
          <div class="foot">
            <span>${hasPrice ? "" : "E-Control meldet nur die günstigsten"}</span>
            <a href="${route(s.lat, s.lon)}" target="_blank" rel="noopener noreferrer">Route ↗</a>
          </div>
        </div>
      </article>`;
  }

  _chargeCard(s) {
    const kw = s.max_power_kw;
    const tier = !kw ? "slow" : kw >= 150 ? "hpc" : kw >= 50 ? "fast" : "ac";
    const plugs = (s.connectors || [])
      .map((c) => `<li>${c.count > 1 ? `${c.count}× ` : ""}${esc(c.type)}${c.power_kw ? ` · ${num(c.power_kw, 0)} kW` : ""}</li>`)
      .join("");
    return `
      <article class="card">
        <div class="body">
          <div class="top">
            <span class="kw k-${tier}">⚡ ${kw ? `${num(kw, 0)} kW` : "Leistung ?"}</span>
            ${s.fast ? `<span class="fav">Schnelllader</span>` : ""}
            ${adhocBadge(s)}
            ${chargePrice(s) ? `<span class="cprice">${chargePrice(s)}</span>` : ""}
          </div>
          <h3>${esc(s.name)}</h3>
          <div class="pkg">${esc([s.operator && s.operator !== s.name ? s.operator : null, s.address].filter(Boolean).join(" · "))}</div>
          ${plugs ? `<ul class="plugs">${plugs}</ul>` : ""}
          <div class="pl">${[km(s.distance_km), s.points ? `${s.points} ${s.points === 1 ? "Ladepunkt" : "Ladepunkte"}` : null].filter(Boolean).join(" · ")}</div>
          ${s.adhoc && s.adhoc_via?.length ? `<div class="cond">Ad-hoc laden: ${esc(s.adhoc_via.join(", "))}</div>` : ""}
          ${s.opening_hours ? `<div class="cond">Geöffnet: ${esc(s.opening_hours)}</div>` : ""}
          ${s.fee && s.fee !== chargePrice(s) ? `<div class="cond">Kosten: ${esc(s.fee)}</div>` : ""}
          <div class="foot">
            <span>${s.source === "openchargemap" ? "Open Charge Map" : "OpenStreetMap"}</span>
            <a href="${route(s.lat, s.lon)}" target="_blank" rel="noopener noreferrer">Route ↗</a>
          </div>
        </div>
      </article>`;
  }

  // Commuter mode: stations along the route, cheapest first
  _commuteTab(data) {
    const c = data.commute;
    const fuel = this._fuel();
    const names = data.fuel_names || {};
    const needle = this._state.q.trim().toLowerCase();
    const all = c.fuels?.[fuel] || [];
    const list = all
      .filter((s) => !needle || `${s.name} ${s.brand ?? ""} ${s.address} ${s.city}`.toLowerCase().includes(needle))
      .sort((a, b) => (a.price == null) - (b.price == null) || (a.price || 0) - (b.price || 0) || a.detour_km - b.detour_km);
    const best = list.find((s) => s.price != null && s.open);
    const home = (data.fuels?.[fuel] || []).filter((s) => s.price != null && s.open).sort((a, b) => a.price - b.price)[0];
    const saving = best && home ? Math.round((home.price - best.price) * 1000) / 10 : null;
    return `
      <section class="stats">
        <div><span class="n">${best ? euro(best.price) : "–"}</span><span>billigster ${esc(names[fuel] || "")} unterwegs${best ? ` · ${esc(best.name)}, nach ${num(best.route_km, 0)} km` : ""}</span></div>
        <div><span class="n">${saving == null ? "–" : `${num(saving, 1)} ct`}</span><span>${saving == null || saving >= 0 ? "billiger als im Umkreis zuhause" : "teurer als im Umkreis zuhause"}</span></div>
        <div><span class="n">${c.distance_km != null ? `${num(c.distance_km, 0)} km` : "–"}</span><span>${esc(c.from || "?")} → ${esc(c.to || "?")}${c.duration_min ? ` · ${c.duration_min} min` : ""}${c.avoid_motorways ? " · ohne Autobahn" : ""}</span></div>
        <div><span class="n">${all.length}</span><span>Tankstellen mit höchstens ${num(c.max_detour_km, 1)} km Umweg</span></div>
      </section>
      <section class="filters">
        <div class="chips">
          ${Object.entries(names)
            .map(([k, v]) => `<button data-fuel="${esc(k)}" class="${fuel === k ? "on" : ""}">${esc(v)}</button>`)
            .join("")}
        </div>
        <input id="q" type="search" placeholder="Marke, Name oder Ort suchen…" value="${esc(this._state.q)}">
      </section>
      <div class="hint">
        Route: OpenStreetMap (FOSSGIS) · Umweg = hin und zurück von der Strecke · Umweg ändern mit der Entität „Umweg Pendelstrecke“
        oder unter Einstellungen → Geräte & Dienste → SpritAlarm → Konfigurieren
      </div>
      <section class="grid">
        ${list.length ? list.map((s) => this._fuelCard(s)).join("") : `<div class="empty">${c.distance_km == null ? "Strecke wird berechnet …" : "Keine Tankstelle auf der Strecke."}</div>`}
      </section>`;
  }

  _fuelTab(data) {
    const fuel = this._fuel();
    const names = data.fuel_names || {};
    const { q, onlyFavorites, sort } = this._state;
    const needle = q.trim().toLowerCase();
    const all = data.fuels?.[fuel] || [];
    const list = all
      .filter((s) => !onlyFavorites || s.favorite)
      .filter((s) => !needle || `${s.name} ${s.brand ?? ""} ${s.address} ${s.city}`.toLowerCase().includes(needle))
      .sort(FUEL_SORTS[sort]?.fn || FUEL_SORTS.price.fn);
    const priced = all.filter((s) => s.price != null);
    const best = priced.find((s) => s.open) || priced[0];
    const avg = priced.length ? priced.reduce((t, s) => t + s.price, 0) / priced.length : null;
    const limits = Object.entries(data.limits || {}).filter(([, v]) => v);
    return `
      <section class="stats">
        <div><span class="n">${best ? euro(best.price) : "–"}</span><span>billigster ${esc(names[fuel] || "")}${best ? ` · ${esc(best.name)}` : ""}</span></div>
        <div><span class="n">${avg != null ? euro(avg) : "–"}</span><span>Ø im Umkreis (${priced.length} mit Preis)</span></div>
        <div><span class="n">${all.length}</span><span>Tankstellen${data.radius_km ? ` im Umkreis ${num(data.radius_km, 0)} km` : ""}</span></div>
        <div><span class="n small">${esc(this._updated())}</span><span>zuletzt geprüft</span></div>
      </section>
      <section class="filters">
        <div class="chips">
          ${Object.entries(names)
            .map(([k, v]) => `<button data-fuel="${esc(k)}" class="${fuel === k ? "on" : ""}">${esc(v)}</button>`)
            .join("")}
        </div>
        <input id="q" type="search" placeholder="Marke, Name oder Ort suchen…" value="${esc(q)}">
        <select id="sort">
          ${Object.entries(FUEL_SORTS)
            .map(([k, v]) => `<option value="${k}" ${sort === k ? "selected" : ""}>${v.label}</option>`)
            .join("")}
        </select>
        <label class="toggle"><input id="only" type="checkbox" ${onlyFavorites ? "checked" : ""}> nur Lieblingstankstellen</label>
      </section>
      <div class="hint">
        Alarm bei: ${
          limits.length ? limits.map(([f, v]) => `${esc(names[f] || f)} ≤ ${euro(v)}`).join(", ") : "keinem Preis"
        }${data.favorite_brands?.length ? ` · nur ${esc(data.favorite_brands.join(", "))}` : " · alle Marken"}
        · Preise von E-Control, nur die günstigsten Tankstellen melden einen Preis · Preise dürfen nur um 12 Uhr steigen
        · ändern unter Einstellungen → Geräte & Dienste → SpritAlarm → Konfigurieren
      </div>
      <section class="grid">
        ${list.length ? list.map((s) => this._fuelCard(s)).join("") : `<div class="empty">Keine passende Tankstelle gefunden.</div>`}
      </section>`;
  }

  _chargeTab(data) {
    if (!data.charging_enabled) {
      return `<div class="banner">Ladestationen sind aus. Einschalten unter Einstellungen → Geräte & Dienste → SpritAlarm → Konfigurieren.</div>`;
    }
    const { q, power, chargeSort, onlyAdhoc } = this._state;
    const needle = q.trim().toLowerCase();
    const all = data.charging || [];
    const list = all
      .filter((s) => (s.max_power_kw || 0) >= power)
      .filter((s) => !onlyAdhoc || s.adhoc === true)
      .filter((s) => !needle || `${s.name} ${s.operator ?? ""} ${s.address ?? ""}`.toLowerCase().includes(needle))
      .sort(CHARGE_SORTS[chargeSort]?.fn || CHARGE_SORTS.distance.fn);
    const fast = all.filter((s) => s.fast);
    const cheapest = all.filter((s) => s.price_kwh != null).sort(CHARGE_SORTS.price.fn)[0];
    return `
      <section class="stats">
        <div><span class="n">${all.length}</span><span>Ladestationen${data.radius_km ? ` im Umkreis ${num(data.radius_km, 0)} km` : ""}</span></div>
        <div><span class="n">${fast.length}</span><span>Schnelllader ab 50 kW</span></div>
        <div><span class="n">${fast[0] ? km(fast[0].distance_km) : "–"}</span><span>nächster Schnelllader${fast[0] ? ` · ${esc(fast[0].name)}` : ""}</span></div>
        <div><span class="n">${cheapest ? `${num(cheapest.price_kwh, 2)} €` : "–"}</span><span>günstigster Preis pro kWh${cheapest ? ` · ${esc(cheapest.name)}` : ""}</span></div>
      </section>
      <section class="filters">
        <div class="chips">
          ${POWER_STEPS.map(
            (p) => `<button data-power="${p}" class="${power === p ? "on" : ""}">${p ? `ab ${p} kW` : "Alle"}</button>`,
          ).join("")}
          <button id="adhoc" class="${onlyAdhoc ? "on" : ""}" title="Nur Stationen, an denen laut Daten ohne Vertrag geladen werden kann">Ad-hoc (${all.filter((s) => s.adhoc === true).length})</button>
        </div>
        <input id="q" type="search" placeholder="Betreiber, Name oder Ort suchen…" value="${esc(q)}">
        <select id="csort">
          ${Object.entries(CHARGE_SORTS)
            .map(([k, v]) => `<option value="${k}" ${chargeSort === k ? "selected" : ""}>${v.label}</option>`)
            .join("")}
        </select>
      </section>
      <div class="hint">
        Quelle: ${data.charging_source === "openchargemap" ? "Open Charge Map" : "OpenStreetMap"} · einmal pro Tag aktualisiert ·
        Belegung, Ladepreise und Ad-hoc-Laden sind nicht bei jeder Station bekannt
      </div>
      <section class="grid">
        ${list.length ? list.map((s) => this._chargeCard(s)).join("") : `<div class="empty">Keine passende Ladestation gefunden.</div>`}
      </section>`;
  }

  _updated() {
    return this._data?.updated
      ? new Date(this._data.updated).toLocaleString("de-AT", { dateStyle: "short", timeStyle: "short" })
      : "–";
  }

  _render() {
    const root = this.shadowRoot;
    const focused = root.activeElement?.id;
    const caret = root.activeElement?.selectionStart;
    const data = this._data;
    const errors = Object.entries(data?.errors || {});
    const label = (k) => (k === "charging" ? "Ladestationen" : data?.fuel_names?.[k] || k);
    const tab = this._state.tab;

    root.innerHTML = `
      <style>${STYLE}</style>
      <div class="toolbar">
        <ha-menu-button></ha-menu-button>
        <div class="title">⛽ SpritAlarm</div>
        <button class="refresh" ${this._loading ? "disabled" : ""} title="Jetzt aktualisieren">
          ${this._loading ? "Lädt…" : "↻ Aktualisieren"}
        </button>
      </div>
      <main>
        ${this._error ? `<div class="banner err">Fehler: ${esc(this._error)}</div>` : ""}
        ${
          data && !data.configured
            ? `<div class="banner">SpritAlarm ist noch nicht eingerichtet. Einstellungen → Geräte & Dienste → Integration hinzufügen → SpritAlarm.</div>`
            : ""
        }
        ${errors.map(([k, v]) => `<div class="banner warn"><b>${esc(label(k))}:</b> ${esc(v)}</div>`).join("")}
        ${
          data?.configured
            ? `
          <nav class="tabs">
            <button data-tab="fuel" class="${tab === "fuel" ? "on" : ""}">⛽ Tanken</button>
            ${data.commute ? `<button data-tab="commute" class="${tab === "commute" ? "on" : ""}">🚗 Unterwegs</button>` : ""}
            <button data-tab="charge" class="${tab === "charge" ? "on" : ""}">⚡ Laden</button>
            ${data.start_address ? `<span class="start">📍 ${esc(data.start_address)}</span>` : ""}
          </nav>
          ${tab === "charge" ? this._chargeTab(data) : tab === "commute" && data.commute ? this._commuteTab(data) : this._fuelTab(data)}
          <footer>Spritpreise: E-Control Spritpreisrechner. Ladestationen und Karte: © OpenStreetMap-Mitwirkende${
            data.charging_source === "openchargemap" ? ", Open Charge Map" : ""
          }${data.version ? ` · SpritAlarm ${esc(data.version)}` : ""
          }. Angaben ohne Gewähr.</footer>`
            : !data && !this._error
              ? `<div class="empty">Lädt…</div>`
              : ""
        }
      </main>`;

    const menu = root.querySelector("ha-menu-button");
    if (menu) {
      menu.hass = this._hass;
      menu.narrow = this._narrow;
    }
    root.querySelector(".refresh")?.addEventListener("click", () => this._refresh());
    // a logo that does not load is hidden; the coloured brand badge stays
    root.querySelectorAll(".blogo img").forEach((img) => {
      const fail = () => img.parentElement.remove();
      if (img.complete && !img.naturalWidth) fail(); else img.addEventListener("error", fail, { once: true });
    });
    root.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => this._set({ tab: b.dataset.tab, q: "" })));
    root.querySelectorAll("[data-fuel]").forEach((b) => b.addEventListener("click", () => this._set({ fuel: b.dataset.fuel })));
    root.querySelectorAll("[data-power]").forEach((b) =>
      b.addEventListener("click", () => this._set({ power: Number(b.dataset.power) })),
    );
    root.querySelector("#q")?.addEventListener("input", (e) => this._set({ q: e.target.value }));
    root.querySelector("#sort")?.addEventListener("change", (e) => this._set({ sort: e.target.value }));
    root.querySelector("#adhoc")?.addEventListener("click", () => this._set({ onlyAdhoc: !this._state.onlyAdhoc }));
    root.querySelector("#csort")?.addEventListener("change", (e) => this._set({ chargeSort: e.target.value }));
    root.querySelector("#only")?.addEventListener("change", (e) => this._set({ onlyFavorites: e.target.checked }));

    if (focused) {
      const el = root.getElementById(focused);
      if (el) {
        el.focus();
        if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret);
      }
    }
  }
}

const STYLE = `
  :host { display:block; min-height:100vh; background:var(--primary-background-color); color:var(--primary-text-color);
    font-family:var(--paper-font-body1_-_font-family, Roboto, system-ui, sans-serif); }
  .toolbar { display:flex; align-items:center; gap:8px; height:var(--header-height,56px); padding:0 12px;
    background:var(--app-header-background-color, var(--primary-color)); color:var(--app-header-text-color, #fff);
    position:sticky; top:0; z-index:2; }
  .title { font-size:20px; flex:1; }
  .refresh { background:transparent; color:inherit; border:1px solid currentColor; border-radius:18px; padding:6px 14px;
    font:inherit; cursor:pointer; }
  .refresh:disabled { opacity:.6; cursor:default; }
  main { max-width:1200px; margin:0 auto; padding:16px; }
  .banner { padding:10px 14px; border-radius:8px; margin-bottom:10px; background:var(--card-background-color);
    border-left:4px solid var(--primary-color); }
  .banner.warn { border-color:var(--warning-color,#ffa600); }
  .banner.err { border-color:var(--error-color,#db4437); }
  .tabs { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:14px; }
  .tabs button { border:1px solid var(--divider-color); background:var(--card-background-color); color:var(--primary-text-color);
    border-radius:18px; padding:8px 16px; cursor:pointer; font:inherit; font-size:15px; font-weight:500; }
  .tabs button.on { background:var(--primary-color); color:var(--text-primary-color,#fff); border-color:var(--primary-color); }
  .tabs .start { margin-left:auto; color:var(--secondary-text-color); font-size:13px; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin-bottom:16px; }
  .stats div { background:var(--card-background-color); border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:4px;
    box-shadow:var(--ha-card-box-shadow,none); border:1px solid var(--divider-color); }
  .stats .n { font-size:26px; font-weight:600; font-variant-numeric:tabular-nums; }
  .stats .n.small { font-size:16px; }
  .stats span:last-child { color:var(--secondary-text-color); font-size:13px; }
  .filters { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:8px; }
  .chips { display:flex; flex-wrap:wrap; gap:6px; }
  .chips button { border:1px solid var(--divider-color); background:var(--card-background-color); color:var(--primary-text-color);
    border-radius:16px; padding:6px 12px; cursor:pointer; font:inherit; font-size:14px; }
  .chips button.on { background:var(--primary-color); color:var(--text-primary-color,#fff); border-color:var(--primary-color); }
  input[type=search], select { font:inherit; font-size:14px; padding:7px 10px; border-radius:8px; border:1px solid var(--divider-color);
    background:var(--card-background-color); color:var(--primary-text-color); }
  input[type=search] { flex:1; min-width:160px; }
  .toggle { display:flex; gap:6px; align-items:center; font-size:14px; }
  .hint { color:var(--secondary-text-color); font-size:12px; margin:4px 0 14px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(250px,1fr)); gap:14px; }
  .card { display:flex; flex-direction:column; background:var(--card-background-color); border-radius:12px; overflow:hidden;
    border:1px solid var(--divider-color); box-shadow:var(--ha-card-box-shadow,none); }
  .card.match { border:2px solid var(--warning-color,#ffa600); }
  .card.closed { opacity:.65; }
  .body { padding:12px 14px; display:flex; flex-direction:column; gap:4px; flex:1; }
  .top { display:flex; gap:6px; flex-wrap:wrap; align-items:flex-start; }
  .blogo { margin-left:auto; width:40px; height:40px; box-sizing:border-box; padding:3px; border-radius:10px; overflow:hidden; background:#fff;
           box-shadow:0 0 0 1px var(--divider-color); display:flex; align-items:center; justify-content:center; }
  .blogo img { width:100%; height:100%; object-fit:contain; display:block; }
  .store, .alarm, .fav, .shut, .kw { font-size:11px; font-weight:600; padding:2px 8px; border-radius:10px; text-transform:uppercase; letter-spacing:.3px; }
  .store { background:var(--secondary-background-color); }
  .b-omv { background:#0b4ea2; color:#fff; } .b-avanti { background:#e30613; color:#fff; } .b-bp { background:#007f3e; color:#fff; }
  .b-shell { background:#f2c200; color:#222; } .b-eni { background:#f5c400; color:#222; } .b-jet { background:#ffcc00; color:#222; }
  .b-turmoel { background:#0a3d7a; color:#fff; } .b-genol { background:#00843d; color:#fff; } .b-avia { background:#d32f2f; color:#fff; }
  .b-iq { background:#6a1b9a; color:#fff; } .b-socar { background:#0093d0; color:#fff; } .b-diskont { background:#455a64; color:#fff; }
  .alarm { background:var(--warning-color,#ffa600); color:#222; }
  .fav { background:var(--secondary-background-color); color:var(--secondary-text-color); }
  .shut { background:var(--error-color,#db4437); color:#fff; }
  .cprice { margin-left:auto; font-size:14px; font-weight:700; color:var(--primary-text-color); }
  .adhoc { font-size:10px; font-weight:800; padding:2px 7px 2px 6px; border-radius:4px; letter-spacing:.5px; }
  .a-yes { background:#1565c0; color:#fff; box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.85), 0 0 0 1px #1565c0; }
  .a-no { color:var(--secondary-text-color); box-shadow:inset 0 0 0 1px var(--divider-color); text-decoration:line-through; font-weight:700; }
  .kw { color:#fff; } .k-hpc { background:#1b5e20; } .k-fast { background:#2e7d32; } .k-ac { background:#689f38; } .k-slow { background:#78909c; }
  h3 { margin:4px 0 0; font-size:16px; line-height:1.25; }
  .pkg { color:var(--secondary-text-color); font-size:13px; }
  .crate { display:flex; align-items:baseline; gap:8px; margin-top:4px; flex-wrap:wrap; }
  .crate .label { font-size:12px; color:var(--secondary-text-color); text-transform:uppercase; letter-spacing:.3px; }
  .now { font-size:22px; font-weight:700; color:var(--primary-color); font-variant-numeric:tabular-nums; }
  .unit { font-size:12px; color:var(--secondary-text-color); }
  .na { font-size:14px; color:var(--secondary-text-color); }
  .pl { font-size:13px; }
  .cond { font-size:12px; color:var(--secondary-text-color); }
  .plugs { margin:4px 0 0; padding-left:18px; font-size:13px; }
  .foot { margin-top:auto; padding-top:8px; display:flex; justify-content:space-between; gap:8px; font-size:12px; color:var(--secondary-text-color); }
  .foot a { color:var(--primary-color); text-decoration:none; white-space:nowrap; }
  .empty { padding:40px; text-align:center; color:var(--secondary-text-color); grid-column:1/-1; }
  footer { margin:24px 0 8px; font-size:12px; color:var(--secondary-text-color); text-align:center; }
  @media (max-width:600px) { main { padding:12px 16px; } .grid { grid-template-columns:1fr; } .tabs .start { margin-left:0; width:100%; } }
`;

customElements.define("spritalarm-panel", SpritAlarmPanel);
