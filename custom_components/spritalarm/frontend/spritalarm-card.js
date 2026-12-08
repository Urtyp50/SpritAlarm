/* spritalarm-card — günstigste Tankstellen, E-Ladestationen und Preis-Alarm, im Stil der bieralarm-card */
const SA_BRAND = {
  "OMV": "#0b4ea2", "Avanti": "#e30613", "BP": "#007f3e", "Shell": "#f2c200", "Eni": "#f5c400", "JET": "#ffcc00",
  "Turmöl": "#0a3d7a", "Genol": "#00843d", "Avia": "#d32f2f", "IQ": "#6a1b9a", "SOCAR": "#0093d0", "Diskont": "#455a64"
};
const SA_DARK_TEXT = new Set(["Shell", "Eni", "JET"]);
// Logos are loaded from each brand's own website; if one fails, the coloured text badge is shown.
const SA_LOGO = {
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
const SA_ACCENT = "#e65100";
const SA_GREEN = "#2e7d32";

class SpritAlarmCard extends HTMLElement {
  static getStubConfig() { return { title: "SpritAlarm" }; }

  setConfig(cfg) {
    this._cfg = Object.assign({
      // Entity ids are found automatically (platform spritalarm); set them only to override.
      title: "SpritAlarm", subtitle: "Spritpreise & Ladestationen",
      stations: null, charging: null, filter: null, fuel_filter: null, radius: null, commute: null, commute_detour: null, avoid_motorways: null,
      map: true,
      max_rows: 10,
      max_charging: 6,
      max_commute: 8,      // stations on the way (commuter mode)
      brand_logos: true,   // false = only coloured text badges
      logos: {}            // override, e.g. { "OMV": "/local/omv.png" }
    }, cfg || {});
    if (!this._sr) this._sr = this.attachShadow({ mode: "open" });
    this._built = false;
  }
  getCardSize() { return 14; }
  set hass(h) {
    this._hass = h;
    if (!this._ids) this._find();
    if (!this._built) this._build();
    this._render();
  }

  // Look the SpritAlarm entities up by their translation key, so renamed ids still work.
  _find() {
    const reg = Object.values(this._hass.entities || {}).filter((e) => e.platform === "spritalarm");
    if (!reg.length) return;
    const by = (domain, key) => (reg.find((e) => e.entity_id.startsWith(domain + ".") && e.translation_key === key) || {}).entity_id || null;
    const all = (domain, key) => reg.filter((e) => e.entity_id.startsWith(domain + ".") && e.translation_key === key).map((e) => e.entity_id);
    const C = this._cfg;
    C.stations = C.stations || by("sensor", "stations");
    C.charging = C.charging || by("sensor", "charging");
    C.filter = C.filter || by("text", "filter");
    C.fuel_filter = C.fuel_filter || by("select", "fuel_filter");
    C.radius = C.radius || by("number", "radius");
    C.commute = C.commute || by("sensor", "commute");
    C.commute_detour = C.commute_detour || by("number", "commute_detour");
    C.avoid_motorways = C.avoid_motorways || by("switch", "avoid_motorways");
    this._bestIds = all("sensor", "best_price");
    this._limitIds = all("number", "limit");
    this._ids = true;
  }
  _byFuel(ids, fuel) { return ids.find((id) => { const o = this._o(id); return o && o.attributes.fuel === fuel; }) || null; }
  _brandSwitches() {
    const reg = Object.values(this._hass.entities || {});
    return reg.filter((e) => e.platform === "spritalarm" && e.translation_key === "brand" && this._hass.states[e.entity_id])
      .map((e) => this._hass.states[e.entity_id]);
  }

  _o(id) { return id && this._hass ? this._hass.states[id] : null; }
  _s(id) { const o = this._o(id); return o ? o.state : null; }
  _v(id) { const o = this._o(id); if (!o) return null; const n = parseFloat(o.state); return isNaN(n) ? null : n; }
  _more(id) {
    if (!id) return;
    const e = new Event("hass-more-info", { bubbles: true, composed: true }); e.detail = { entityId: id }; this.dispatchEvent(e);
  }
  _route(lat, lon) {
    if (typeof lat !== "number" || typeof lon !== "number") return;
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, "_blank", "noopener");
  }
  _fmt(v, d) { return v === null || v === undefined ? "–" : Number(v).toLocaleString("de-AT", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  _eur(v) { return v === null || v === undefined ? "–" : "€ " + this._fmt(v, 3); }
  _esc(s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
  _pct(v, lo, hi) { return v === null || hi <= lo ? 0 : Math.max(4, Math.min(100, ((v - lo) / (hi - lo)) * 100)); }
  _short(name) { return String(name || "?").replace(/[^A-Za-zÄÖÜäöü0-9]/g, "").slice(0, 2).toUpperCase(); }

  _build() {
    this._sr.innerHTML = `
<style>
  :host { display:block; }
  ha-card { overflow:hidden; padding:0; }
  .hdr { display:flex; align-items:center; gap:12px; padding:16px 16px 12px; }
  .ic { width:44px; height:44px; border-radius:50%; display:flex; align-items:center; justify-content:center; flex:0 0 auto;
        transition:background .3s ease, color .3s ease; cursor:pointer; }
  .ic ha-icon { --mdc-icon-size:26px; }
  .ic.run ha-icon { animation:pulse 2.4s ease-in-out infinite; }
  @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:.55; } }
  .ttl { flex:1; min-width:0; }
  .nmh { font-size:1.05rem; font-weight:600; color:var(--primary-text-color); line-height:1.25; }
  .sb { font-size:.78rem; color:var(--secondary-text-color); }
  .pill { display:flex; align-items:center; gap:6px; padding:5px 10px; border-radius:14px; font-size:.78rem; font-weight:600; white-space:nowrap; }
  .dot { width:8px; height:8px; border-radius:50%; background:currentColor; }
  .ok { color:#2e7d32; background:rgba(46,125,50,.14); }
  .warn { color:#ef6c00; background:rgba(239,108,0,.16); }
  .err { color:#c62828; background:rgba(198,40,40,.16); }
  .hot { color:${SA_ACCENT}; background:rgba(230,81,0,.15); }
  .idle { color:var(--secondary-text-color); background:var(--divider-color); }
  .sec { padding:12px 16px; border-top:1px solid var(--divider-color); }
  .lbl { display:flex; align-items:baseline; gap:8px; font-size:.72rem; letter-spacing:.06em; text-transform:uppercase;
         color:var(--secondary-text-color); margin-bottom:9px; }
  .lbl span { margin-left:auto; letter-spacing:0; text-transform:none; font-variant-numeric:tabular-nums; }
  .big { display:flex; align-items:center; gap:6px; }
  .end { flex:1; min-width:0; text-align:center; cursor:pointer; }
  .end em { display:block; font-style:normal; font-size:.72rem; color:var(--secondary-text-color); }
  .end b { display:block; font-size:1.25rem; font-weight:600; font-variant-numeric:tabular-nums; line-height:1.3; color:var(--primary-text-color);
           white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .end.k b { color:${SA_ACCENT}; }
  .end.g b { color:${SA_GREEN}; }
  .end small { display:block; font-size:.72rem; color:var(--secondary-text-color); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .search { display:flex; align-items:center; gap:8px; border:1px solid var(--divider-color); border-radius:12px;
            background:var(--secondary-background-color); padding:0 10px; margin-bottom:8px; }
  .search ha-icon { --mdc-icon-size:18px; color:var(--secondary-text-color); }
  .search input { flex:1; min-width:0; border:0; outline:0; background:transparent; font:inherit; font-size:.9rem;
                  color:var(--primary-text-color); padding:9px 0; }
  .search button { border:0; background:transparent; color:var(--secondary-text-color); cursor:pointer; padding:4px; display:flex; }
  .modes { display:grid; grid-template-columns:repeat(auto-fit,minmax(72px,1fr)); gap:6px; }
  .mode { border:1px solid var(--divider-color); border-radius:12px; background:var(--secondary-background-color);
          padding:7px 4px 6px; cursor:pointer; display:flex; flex-direction:column; align-items:center; gap:3px;
          font:inherit; font-size:.74rem; color:var(--secondary-text-color); transition:all .25s ease; position:relative; }
  .mode ha-icon { --mdc-icon-size:18px; }
  .mode.on { color:${SA_ACCENT}; border-color:${SA_ACCENT}; background:rgba(230,81,0,.12); font-weight:600; }
  .mode i { font-style:normal; font-size:.66rem; opacity:.8; }
  .mode .sw { width:12px; height:12px; border-radius:4px; position:absolute; top:6px; left:6px; }
  .rows { display:flex; flex-direction:column; gap:6px; }
  .row { border-radius:12px; padding:9px 10px; background:var(--secondary-background-color); cursor:pointer; }
  .row.hit { box-shadow:inset 0 0 0 1px rgba(230,81,0,.55); }
  .row.closed { opacity:.6; }
  .tip { margin:2px 0 10px; padding:9px 12px; border-radius:12px; font-size:.84rem; line-height:1.35;
         background:rgba(46,125,50,.12); box-shadow:inset 0 0 0 1px rgba(46,125,50,.45); cursor:pointer; }
  .tip b { color:${SA_GREEN}; }
  .rtop { display:flex; align-items:center; gap:8px; }
  .st { flex:0 0 auto; min-width:34px; height:34px; box-sizing:border-box; display:flex; align-items:center; justify-content:center;
        font-size:.66rem; font-weight:700; letter-spacing:.03em; padding:0 6px; border-radius:9px; color:#fff; }
  .logo { flex:0 0 auto; width:34px; height:34px; box-sizing:border-box; padding:2px; border-radius:9px; overflow:hidden; background:#fff;
          box-shadow:0 0 0 1px var(--divider-color); display:flex; align-items:center; justify-content:center; }
  .logo img { width:100%; height:100%; object-fit:contain; display:block; }
  .logo.fail { display:none; }
  .logo.fail + .st { display:flex; }
  .st.alt { display:none; }
  .st.kw { flex-direction:column; line-height:1.05; font-size:.7rem; }
  .st.kw small { font-size:.55rem; font-weight:600; opacity:.85; }
  .nm { flex:1; min-width:0; }
  .nm b { display:block; font-size:.88rem; font-weight:600; color:var(--primary-text-color); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .nm em { display:block; font-style:normal; font-size:.72rem; color:var(--secondary-text-color); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  /* ad hoc sign: a small blue road-sign style plate */
  /* power tile with the ad hoc sign below it */
  .kwc { flex:0 0 auto; display:flex; flex-direction:column; align-items:center; gap:3px; }
  .ah { display:block; padding:0 4px; border-radius:4px;
    background:#1565c0; color:#fff; font-size:.6rem; font-weight:800; letter-spacing:.5px; line-height:1.4;
    box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.85), 0 0 0 1px #1565c0; }
  .ah.no { background:transparent; color:var(--secondary-text-color); box-shadow:inset 0 0 0 1px var(--divider-color, rgba(127,127,127,.5)); text-decoration:line-through; font-weight:700; }
  .pr { text-align:right; flex:0 0 auto; }
  .pr b { display:block; font-size:1rem; font-weight:600; font-variant-numeric:tabular-nums; color:var(--primary-text-color); }
  .pr b.na { font-size:.78rem; font-weight:500; color:var(--secondary-text-color); }
  .row.hit .pr b { color:${SA_ACCENT}; }
  .pr em { display:block; font-style:normal; font-size:.7rem; color:var(--secondary-text-color); font-variant-numeric:tabular-nums; }
  .bell { --mdc-icon-size:18px; color:${SA_ACCENT}; flex:0 0 auto; }
  .star { --mdc-icon-size:16px; color:#f9a825; flex:0 0 auto; }
  .track { position:relative; height:5px; border-radius:3px; background:var(--divider-color); margin-top:7px; }
  .track > i { display:block; height:100%; border-radius:3px; transition:width .4s ease, background .3s ease; }
  .empty { font-size:.85rem; color:var(--secondary-text-color); text-align:center; padding:10px 0; }
  .more { font-size:.75rem; color:var(--secondary-text-color); text-align:center; padding-top:6px; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:8px; }
  .tile { border-radius:12px; padding:10px; background:var(--secondary-background-color); }
  .tile em { display:block; font-style:normal; font-size:.72rem; color:var(--secondary-text-color); }
  .tile b { display:block; font-size:.9rem; font-weight:600; color:var(--primary-text-color); font-variant-numeric:tabular-nums; margin-top:2px; }
  .tile small { display:block; font-size:.7rem; color:var(--secondary-text-color); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .tile.bad { box-shadow:inset 0 0 0 1px rgba(198,40,40,.5); }
  .tile.bad b { color:#c62828; }
  .hide { display:none !important; }
  .map { position:relative; height:220px; border-radius:12px; overflow:hidden; background:var(--secondary-background-color);
         box-shadow:inset 0 0 0 1px var(--divider-color); }
  .mtiles img { position:absolute; max-width:none; user-select:none; pointer-events:none; filter:saturate(.75); }
  .mtiles.dark img { filter:invert(1) hue-rotate(180deg) brightness(.85) contrast(.9); }
  .mcirc { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
  .mpins > div { position:absolute; transform:translate(-50%,-50%); }
  .pin { height:20px; padding:0 5px; border-radius:7px; cursor:pointer; white-space:nowrap;
         box-shadow:0 1px 4px rgba(0,0,0,.35), 0 0 0 2px #fff; display:flex; align-items:center; justify-content:center;
         font-size:.62rem; font-weight:700; color:#fff; font-variant-numeric:tabular-nums; }
  .pin.best { height:24px; font-size:.72rem; z-index:3; box-shadow:0 1px 4px rgba(0,0,0,.35), 0 0 0 2px ${SA_ACCENT}; }
  .pin.np { width:12px; height:12px; padding:0; border-radius:50%; }
  .pin.lg { background:#fff !important; color:#222 !important; padding:0 5px 0 2px; gap:3px; }
  .pin.lg img { width:16px; height:16px; object-fit:contain; border-radius:4px; display:block; }
  .pin.best.lg img { width:20px; height:20px; }
  .pin.lg.np { width:20px; height:20px; padding:0; border-radius:50%; }
  .pin.lg.np img { width:15px; height:15px; }
  .pin.lg.fail img { display:none; }
  .pin { z-index:1; }
  .pin.ev { width:14px; height:14px; padding:0; border-radius:50%; background:${SA_GREEN}; z-index:0; opacity:.85;
            box-shadow:0 1px 3px rgba(0,0,0,.3), 0 0 0 1.5px #fff; }
  .pin.ev ha-icon { --mdc-icon-size:10px; }
  .pin.ev.ah-pin { box-shadow:0 0 0 2px #1565c0; }
  .home { width:30px; height:30px; border-radius:50%; background:${SA_ACCENT}; color:#fff; z-index:2;
          box-shadow:0 1px 4px rgba(0,0,0,.35), 0 0 0 3px #fff; display:flex; align-items:center; justify-content:center; }
  .home ha-icon { --mdc-icon-size:18px; }
  .mattr { position:absolute; right:0; bottom:0; font-size:.6rem; padding:1px 5px; background:rgba(255,255,255,.75); color:#333;
           border-top-left-radius:6px; }
  .moff { position:absolute; inset:0; display:none; align-items:center; justify-content:center; font-size:.82rem;
          color:var(--secondary-text-color); text-align:center; padding:0 16px; }
  .map.off .moff { display:flex; }
  .map.off .mattr, .map.off .mcirc, .map.off .mtiles, .map.off .mpins { display:none; }
  .urow { display:flex; align-items:center; gap:10px; margin-top:10px; }
  .uic { --mdc-icon-size:22px; color:${SA_ACCENT}; flex:0 0 auto; }
  .addr { flex:1; min-width:0; }
  .addr em { display:block; font-style:normal; font-size:.72rem; color:var(--secondary-text-color); }
  .addr b { display:block; font-size:.88rem; font-weight:600; color:var(--primary-text-color); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .step { display:flex; align-items:center; gap:2px; border:1px solid var(--divider-color); border-radius:12px;
          background:var(--secondary-background-color); padding:2px; flex:0 0 auto; }
  .step button { width:32px; height:32px; border:0; border-radius:10px; background:transparent; cursor:pointer;
                 color:var(--primary-text-color); display:flex; align-items:center; justify-content:center; }
  .step button:hover { background:rgba(230,81,0,.12); color:${SA_ACCENT}; }
  .step button:disabled { opacity:.35; cursor:default; background:transparent; }
  .step ha-icon { --mdc-icon-size:18px; }
  .step b { min-width:62px; text-align:center; font-size:.9rem; font-weight:600; font-variant-numeric:tabular-nums; color:var(--primary-text-color); }
  .step b.pend { color:${SA_ACCENT}; }
  .chk { display:flex; align-items:center; gap:8px; margin:8px 0 2px; font-size:.85rem; color:var(--primary-text-color); cursor:pointer; user-select:none; }
  .chk input { width:18px; height:18px; margin:0; accent-color:${SA_ACCENT}; cursor:pointer; }
  .chk.pend span { color:${SA_ACCENT}; }
  .lims .urow { margin:0 0 8px; }
  .lims { margin-bottom:10px; padding-bottom:4px; border-bottom:1px dashed var(--divider-color); }
  .lbl.tog { cursor:pointer; user-select:none; }
  .lbl.tog ha-icon { --mdc-icon-size:18px; transition:transform .25s ease; margin-left:2px; }
  .lbl.tog.open ha-icon { transform:rotate(180deg); }
  .toggle { display:flex; align-items:center; justify-content:center; gap:4px; width:100%; margin-top:8px; padding:7px;
            border:1px dashed var(--divider-color); border-radius:12px; background:transparent; cursor:pointer;
            font:inherit; font-size:.76rem; color:var(--secondary-text-color); }
  .toggle:hover { color:${SA_ACCENT}; border-color:${SA_ACCENT}; }
  .none { font-size:.82rem; color:var(--secondary-text-color); padding:2px 0 4px; }
</style>
<ha-card>
  <div class="hdr">
    <div class="ic idle" id="ic"><ha-icon id="ici" icon="mdi:gas-station"></ha-icon></div>
    <div class="ttl"><div class="nmh" id="hn"></div><div class="sb" id="hs"></div></div>
    <div class="pill idle" id="pill"><span class="dot"></span><span id="pt"></span></div>
  </div>
  <div class="sec">
    <div class="big">
      <div class="end k" id="eP"><em id="tP">Billigster Preis</em><b id="vP">–</b><small id="sP"></small></div>
      <div class="end" id="eA"><em>Ø im Umkreis</em><b id="vA">–</b><small id="sA"></small></div>
      <div class="end g" id="eC"><em>Ladestationen</em><b id="vC">–</b><small id="sC"></small></div>
    </div>
  </div>
  <div class="sec" id="secU">
    <div class="lbl">Umkreis<span id="lU"></span></div>
    <div class="map" id="map">
      <div class="mtiles" id="mt"></div>
      <svg class="mcirc" id="mc"><circle id="mcc" fill="rgba(230,81,0,.08)" stroke="${SA_ACCENT}" stroke-width="1.5" stroke-dasharray="5 4"></circle></svg>
      <div class="mpins" id="mp"></div>
      <div class="mattr">© OpenStreetMap-Mitwirkende</div>
      <div class="moff" id="moff">Umkreis aus – alle Tankstellen von E-Control werden gezeigt</div>
    </div>
    <div class="urow">
      <ha-icon class="uic" icon="mdi:home-map-marker"></ha-icon>
      <div class="addr"><em>Startpunkt</em><b id="addr">–</b></div>
      <div class="step">
        <button id="rm" title="Umkreis verkleinern"><ha-icon icon="mdi:minus"></ha-icon></button>
        <b id="rv">–</b>
        <button id="rp" title="Umkreis vergrößern"><ha-icon icon="mdi:plus"></ha-icon></button>
      </div>
    </div>
  </div>
  <div class="sec">
    <div class="lbl">Filter</div>
    <div class="search">
      <ha-icon icon="mdi:magnify"></ha-icon>
      <input id="q" type="search" placeholder="Suchen, z. B. OMV oder Steyr" autocomplete="off">
      <button id="qx" title="Suche löschen"><ha-icon icon="mdi:close"></ha-icon></button>
    </div>
    <div class="modes" id="fuels"></div>
  </div>
  <div class="sec">
    <div class="lbl">Tankstellen<span id="lA"></span></div>
    <div class="rows" id="rows"></div>
    <div class="more" id="more"></div>
  </div>
  <div class="sec hide" id="secW">
    <div class="lbl">Auf dem Weg<span id="lW"></span></div>
    <div class="urow">
      <ha-icon class="uic" icon="mdi:car-arrow-right"></ha-icon>
      <div class="addr"><em id="wR">Pendelstrecke</em><b id="wT">–</b></div>
      <div class="step">
        <button id="wm" title="Weniger Umweg"><ha-icon icon="mdi:minus"></ha-icon></button>
        <b id="wv">–</b>
        <button id="wp" title="Mehr Umweg"><ha-icon icon="mdi:plus"></ha-icon></button>
      </div>
    </div>
    <label class="chk hide" id="wA" title="Route ohne Autobahn planen"><input type="checkbox" id="wAc"><span>Autobahn vermeiden</span></label>
    <div class="tip hide" id="wTip"></div>
    <div class="rows" id="wrows"></div>
  </div>
  <div class="sec" id="secC">
    <div class="lbl">Ladestationen<span id="lC"></span></div>
    <div class="rows" id="crows"></div>
    <button class="toggle" id="bC"></button>
  </div>
  <div class="sec">
    <div class="lbl tog" id="tB">Benachrichtigen bei<span id="lB"></span><ha-icon icon="mdi:chevron-down"></ha-icon></div>
    <div class="lims" id="lims"></div>
    <div id="brands"></div>
    <button class="toggle" id="bB"></button>
  </div>
  <div class="sec hide" id="secD">
    <div class="lbl">Diagnose</div>
    <div class="tiles" id="tDi"></div>
  </div>
</ha-card>`;

    const $ = (id) => this._sr.getElementById(id);
    const C = this._cfg;
    this._el = { ic: $("ic"), ici: $("ici"), hn: $("hn"), hs: $("hs"), pill: $("pill"), pt: $("pt"),
      tP: $("tP"), vP: $("vP"), sP: $("sP"), vA: $("vA"), sA: $("sA"), vC: $("vC"), sC: $("sC"), eP: $("eP"),
      q: $("q"), qx: $("qx"), fuels: $("fuels"), lA: $("lA"), rows: $("rows"), more: $("more"),
      secC: $("secC"), lC: $("lC"), crows: $("crows"), bC: $("bC"),
      secW: $("secW"), lW: $("lW"), wR: $("wR"), wT: $("wT"), wv: $("wv"), wm: $("wm"), wp: $("wp"), wTip: $("wTip"), wrows: $("wrows"), wA: $("wA"), wAc: $("wAc"),
      lB: $("lB"), lims: $("lims"), brands: $("brands"), tB: $("tB"), bB: $("bB"),
      map: $("map"), mt: $("mt"), mc: $("mc"), mcc: $("mcc"), mp: $("mp"), moff: $("moff"), lU: $("lU"), addr: $("addr"),
      rv: $("rv"), rm: $("rm"), rp: $("rp"), secD: $("secD"), tDi: $("tDi") };
    $("ic").addEventListener("click", () => this._more(C.stations));
    try { this._open = localStorage.getItem("spritalarm-card-open") === "1"; } catch (e) { this._open = false; }
    try { this._cOpen = localStorage.getItem("spritalarm-card-charging") === "1"; } catch (e) { this._cOpen = false; }
    const flip = () => {
      this._open = !this._open;
      try { localStorage.setItem("spritalarm-card-open", this._open ? "1" : "0"); } catch (e) { /* private mode */ }
      this._render();
    };
    $("tB").addEventListener("click", flip);
    $("bB").addEventListener("click", flip);
    $("bC").addEventListener("click", () => {
      this._cOpen = !this._cOpen;
      try { localStorage.setItem("spritalarm-card-charging", this._cOpen ? "1" : "0"); } catch (e) { /* private mode */ }
      this._render();
    });
    // −/+ buttons: change locally at once, send to Home Assistant after a short pause
    this._pend = {}; this._pendT = {};
    this._stepper = (ent, lo, hi, d, digits) => {
      if (!ent) return;
      const cur = this._pend[ent] !== undefined ? this._pend[ent] : (this._v(ent) || 0);
      const f = Math.pow(10, digits);
      this._pend[ent] = Math.round(Math.max(lo, Math.min(hi, cur + d)) * f) / f;
      this._render();
      clearTimeout(this._pendT[ent]);
      this._pendT[ent] = setTimeout(() => {
        this._hass.callService("number", "set_value", { entity_id: ent, value: this._pend[ent] })
          .finally(() => { delete this._pend[ent]; this._mapSig = null; this._render(); });
      }, 1200);
    };
    $("rm").addEventListener("click", () => this._stepper(C.radius, 0, 100, -1, 0));
    $("rp").addEventListener("click", () => this._stepper(C.radius, 0, 100, 1, 0));
    $("wm").addEventListener("click", () => this._stepper(C.commute_detour, 0, 5, -0.5, 1));
    $("wp").addEventListener("click", () => this._stepper(C.commute_detour, 0, 5, 0.5, 1));
    $("wAc").addEventListener("change", (e) => {
      if (!C.avoid_motorways) return;
      const on = e.target.checked;
      this._avoidPend = on;   // shown until the switch reports the new state (the route is fetched again)
      this._hass.callService("switch", on ? "turn_on" : "turn_off", { entity_id: C.avoid_motorways })
        .catch(() => { this._avoidPend = undefined; this._render(); });
      this._render();
    });
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => { this._mapSig = null; this._render(); });
      this._ro.observe($("map"));
    }
    $("eP").addEventListener("click", () => this._more(this._byFuel(this._bestIds, this._fuel)));
    $("eA").addEventListener("click", () => this._more(C.stations));
    $("eC").addEventListener("click", () => this._more(C.charging));

    const q = this._el.q;
    q.addEventListener("input", () => {
      this._typing = q.value;
      this._render();
      clearTimeout(this._qT);
      this._qT = setTimeout(() => this._setFilter(q.value), 700);
    });
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(this._qT); this._setFilter(q.value); } });
    this._el.qx.addEventListener("click", () => { q.value = ""; this._typing = ""; clearTimeout(this._qT); this._setFilter(""); this._render(); });
    this._built = true;
  }

  _renderRadius(a, stations, charging) {
    const E = this._el, C = this._cfg;
    const no = this._o(C.radius);
    const pend = this._pend[C.radius] !== undefined;
    const r = pend ? this._pend[C.radius] : (no ? this._v(C.radius) || 0 : a.radius_km || 0);
    E.rv.textContent = r ? r + " km" : "aus";
    E.rv.classList.toggle("pend", pend);
    E.rm.disabled = !no || r <= 0;
    E.rp.disabled = !no || r >= 100;
    E.addr.textContent = a.start_address || (this._hass.config && this._hass.config.location_name) || "Zuhause";
    E.lU.textContent = pend ? "wird geändert …" : [stations.length + " Tankstellen", charging ? charging.length + " Ladestationen" : null].filter(Boolean).join(" · ");
    this._renderMap(pend ? 0 : (a.radius_km || 0), stations, charging || []);
  }

  _renderMap(radius, stations, charging) {
    const E = this._el, C = this._cfg, cfg = this._hass.config || {};
    const lat = cfg.latitude, lon = cfg.longitude;
    const show = C.map && radius > 0 && typeof lat === "number";
    E.map.classList.toggle("off", !show);
    E.moff.textContent = this._pend[C.radius] !== undefined ? "Umkreis wird geändert …" : "Umkreis aus – alle Tankstellen von E-Control werden gezeigt";
    if (!C.map) { E.map.style.display = "none"; return; }
    if (!show) return;
    const w = E.map.clientWidth || 400, h = E.map.clientHeight || 200;
    const dark = !!(this._hass.themes && this._hass.themes.darkMode);
    const cos = Math.cos(lat * Math.PI / 180);
    // continuous zoom: the radius circle fills ~84 % of the shorter side; tiles are scaled to fit
    const zf = Math.log2((156543.03 * cos * Math.min(w, h) * 0.42) / (radius * 1000));
    const z = Math.max(8, Math.min(16, Math.ceil(zf)));
    const k = Math.min(1, Math.pow(2, zf - z));   // 0.5 … 1
    const T = 256 * k;                             // on-screen tile size
    const sig = [w, h, z, k.toFixed(4), lat, lon, dark, radius,
      stations.map((s) => s.id + ":" + s.price).join(";"), charging.map((s) => s.id).join(";")].join("|");
    if (this._mapSig === sig) return;
    this._mapSig = sig;
    const n = 256 * Math.pow(2, z);
    const px = (la, lo) => {
      const sn = Math.sin(la * Math.PI / 180);
      return [(lo + 180) / 360 * n * k, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * n * k];
    };
    const [cx, cy] = px(lat, lon);
    const left = cx - w / 2, top = cy - h / 2;
    let tiles = "";
    const max = Math.pow(2, z);
    for (let tx = Math.floor(left / T); tx <= Math.floor((left + w) / T); tx++) {
      for (let ty = Math.floor(top / T); ty <= Math.floor((top + h) / T); ty++) {
        if (ty < 0 || ty >= max) continue;
        const x = ((tx % max) + max) % max;
        tiles += `<img alt="" referrerpolicy="origin" src="https://tile.openstreetmap.org/${z}/${x}/${ty}.png" style="left:${(tx * T - left).toFixed(1)}px;top:${(ty * T - top).toFixed(1)}px;width:${T.toFixed(2)}px;height:${T.toFixed(2)}px">`;
      }
    }
    E.mt.innerHTML = tiles;
    E.mt.classList.toggle("dark", dark);
    const mpp = 156543.03 * cos / Math.pow(2, z) / k;
    E.mcc.setAttribute("cx", w / 2); E.mcc.setAttribute("cy", h / 2); E.mcc.setAttribute("r", (radius * 1000) / mpp);
    const at = (la, lo) => { const [x, y] = px(la, lo); return [x - left, y - top]; };
    const inside = (x, y) => x >= -20 && y >= -20 && x <= w + 20 && y <= h + 20;
    const best = stations.find((s) => s.price !== null && s.price !== undefined && s.open);
    const ev = charging.map((s) => {
      const [x, y] = at(s.lat, s.lon);
      if (!inside(x, y)) return "";
      const tip = [s.name, s.max_power_kw ? this._fmt(s.max_power_kw, 0) + " kW" : null, s.adhoc === true ? "Ad-hoc ✓" : s.adhoc === false ? "kein Ad-hoc" : null, this._fmt(s.distance_km, 1) + " km"].filter(Boolean).join(" · ");
      return `<div class="pin ev${s.adhoc ? " ah-pin" : ""}" data-lat="${s.lat}" data-lon="${s.lon}" style="left:${x}px;top:${y}px" title="${this._esc(tip)}"><ha-icon icon="mdi:lightning-bolt"></ha-icon></div>`;
    }).join("");
    const fuel = stations.slice().reverse().map((s) => {
      const [x, y] = at(s.lat, s.lon);
      if (!inside(x, y)) return "";
      const col = SA_BRAND[s.brand] || "#546e7a";
      const txt = SA_DARK_TEXT.has(s.brand) ? "#222" : "#fff";
      const hasPrice = s.price !== null && s.price !== undefined;
      const tip = [s.name, hasPrice ? this._eur(s.price) : "kein Preis gemeldet", this._fmt(s.distance_km, 1) + " km"].join(" · ");
      const logo = this._logo(s.brand);
      const cls = "pin" + (s === best ? " best" : "") + (hasPrice ? "" : " np") + (logo ? " lg" : "");
      const img = logo ? `<img alt="" src="${this._esc(logo)}" referrerpolicy="no-referrer">` : "";
      return `<div class="${cls}" data-lat="${s.lat}" data-lon="${s.lon}" style="left:${x}px;top:${y}px;background:${col};color:${txt}" title="${this._esc(tip)}">${img}${hasPrice ? this._fmt(s.price, 3) : ""}</div>`;
    }).join("");
    E.mp.innerHTML = ev + fuel + `<div class="home" style="left:${w / 2}px;top:${h / 2}px" title="Startpunkt"><ha-icon icon="mdi:home"></ha-icon></div>`;
    E.mp.querySelectorAll(".pin").forEach((p) => p.addEventListener("click", () => this._route(parseFloat(p.dataset.lat), parseFloat(p.dataset.lon))));
    // a logo that does not load falls back to the coloured pin
    E.mp.querySelectorAll(".pin.lg img").forEach((img) => this._onFail(img, () => img.parentElement.classList.remove("lg")));
  }
  // Commuter mode: stations along the route, cheapest first, with km along the way and detour.
  _renderCommute(fuel, names, q, homePriced) {
    const E = this._el, C = this._cfg;
    const wo = this._o(C.commute);
    E.secW.classList.toggle("hide", !wo);
    if (!wo) return;
    const a = wo.attributes;
    const pend = this._pend[C.commute_detour] !== undefined;
    const detour = pend ? this._pend[C.commute_detour] : (this._v(C.commute_detour) ?? a.max_detour_km ?? 2);
    E.wv.textContent = this._fmt(detour, 1) + " km";
    E.wv.classList.toggle("pend", pend);
    E.wm.disabled = !C.commute_detour || detour <= 0;
    E.wp.disabled = !C.commute_detour || detour >= 5;
    const place = (t) => String(t || "").split(",").slice(-1)[0].trim() || "?";
    const ao = this._o(C.avoid_motorways);
    E.wA.classList.toggle("hide", !ao);
    if (ao) {
      const isOn = ao.state === "on";
      if (this._avoidPend === isOn) this._avoidPend = undefined;
      const apend = this._avoidPend !== undefined;
      E.wAc.checked = apend ? this._avoidPend : isOn;
      E.wA.classList.toggle("pend", apend);
    }
    E.wR.textContent = a.from && a.to ? place(a.from) + " → " + place(a.to) : "Pendelstrecke";
    E.wT.textContent = a.distance_km != null ? this._fmt(a.distance_km, 0) + " km · " + a.duration_min + " min" : (wo.state === "unknown" ? "wird berechnet …" : "–");
    const all = ((a.fuels || {})[fuel] || []).filter((s) => !pend || s.detour_km <= detour + 1e-9);
    const shown = all.filter((s) => !q || [s.name, s.brand, s.address, s.city].join(" ").toLowerCase().includes(q))
      .slice().sort((x, y) => (x.price == null) - (y.price == null) || (x.price || 0) - (y.price || 0) || x.detour_km - y.detour_km);
    E.lW.textContent = all.length + " Tankstellen" + (names[fuel] ? " · " + names[fuel] : "");
    const best = shown.find((s) => s.price != null && s.open);
    const home = (homePriced || []).filter((s) => s.open)[0];
    if (best) {
      const diff = home ? Math.round((home.price - best.price) * 1000) / 10 : null;
      const vs = diff == null ? "" : diff > 0 ? " – <b>" + this._fmt(diff, 1) + " Cent</b> billiger als im Umkreis" : diff < 0 ? " – im Umkreis " + this._fmt(-diff, 1) + " Cent billiger" : " – gleich wie im Umkreis";
      E.wTip.innerHTML = "Tipp: <b>" + this._esc(best.name) + "</b> um " + this._eur(best.price) + ", nach " + this._fmt(best.route_km, 0) + " km, " + this._fmt(best.detour_km, 1) + " km Umweg" + vs;
      E.wTip.onclick = () => this._route(best.lat, best.lon);
    }
    E.wTip.classList.toggle("hide", !best);
    const rows = shown.slice(0, C.max_commute);
    const sig = JSON.stringify([rows, C.brand_logos]);
    if (E.wrows._sig === sig) return;
    E.wrows._sig = sig;
    E.wrows.innerHTML = !rows.length ? `<div class="empty">${wo.state === "unknown" ? "Strecke wird berechnet …" : "Keine Tankstelle mit höchstens " + this._fmt(detour, 1) + " km Umweg."}</div>`
      : rows.map((s) => {
        const col = SA_BRAND[s.brand] || "#546e7a";
        const txt = SA_DARK_TEXT.has(s.brand) ? "#222" : "#fff";
        const logo = this._logo(s.brand);
        const meta = ["nach " + this._fmt(s.route_km, 0) + " km", s.open ? null : "geschlossen"].filter(Boolean).join(" · ");
        return `<div class="row${s === best || s.alarm ? " hit" : ""}${s.open ? "" : " closed"}" data-lat="${Number(s.lat)}" data-lon="${Number(s.lon)}" title="Route planen">
          <div class="rtop">
            ${logo ? `<span class="logo" title="${this._esc(s.brand)}"><img src="${this._esc(logo)}" alt="${this._esc(s.brand)}" loading="lazy" referrerpolicy="no-referrer"></span>` : ""}
            <span class="st${logo ? " alt" : ""}" style="background:${col};color:${txt}">${this._esc(s.brand || this._short(s.name))}</span>
            <div class="nm"><b>${this._esc(s.name)}</b><em>${this._esc(meta)}</em></div>
            ${s.alarm ? '<ha-icon class="bell" icon="mdi:bell-ring"></ha-icon>' : ""}
            <div class="pr">${s.price != null ? `<b>${this._eur(s.price)}</b>` : '<b class="na">kein Preis</b>'}<em>${this._fmt(s.detour_km, 1)} km Umweg</em></div>
          </div>
        </div>`;
      }).join("");
    Array.from(E.wrows.children).forEach((r) => r.dataset.lat && r.addEventListener("click", () => this._route(parseFloat(r.dataset.lat), parseFloat(r.dataset.lon))));
    E.wrows.querySelectorAll(".logo img").forEach((img) => this._onFail(img, () => img.parentElement.classList.add("fail")));
  }
  _logo(brand) {
    const C = this._cfg;
    return brand && C.brand_logos ? (C.logos[brand] || SA_LOGO[brand] || null) : null;
  }
  _onFail(img, fn) {
    if (img.complete && !img.naturalWidth) fn(); else img.addEventListener("error", fn, { once: true });
  }

  _setFilter(v) {
    const C = this._cfg;
    if (!this._o(C.filter)) return;
    this._hass.callService("text", "set_value", { entity_id: C.filter, value: v.trim() }).finally(() => { this._typing = null; });
  }

  _query() {
    if (this._typing !== null && this._typing !== undefined) return this._typing.trim().toLowerCase();
    const s = this._s(this._cfg.filter);
    return !s || s === "unknown" || s === "unavailable" ? "" : s.trim().toLowerCase();
  }

  _chips(el, items) {
    // Rebuild only when the set of chips changes, so clicks are not lost while rendering.
    const sig = items.map((i) => i.id + "|" + i.label + "|" + (i.sub || "") + "|" + (i.color || "")).join(";");
    if (el._sig !== sig) {
      el._sig = sig;
      el.innerHTML = items.map((it, i) =>
        `<button class="mode" data-i="${i}">${it.color ? `<span class="sw" style="background:${it.color}"></span>` : ""}<ha-icon icon="${it.icon}"></ha-icon>${this._esc(it.label)}${it.sub ? `<i>${this._esc(it.sub)}</i>` : ""}</button>`).join("");
      Array.from(el.children).forEach((b) => b.addEventListener("click", () => el._items[parseInt(b.dataset.i, 10)].click()));
    }
    el._items = items;
    Array.from(el.children).forEach((b, i) => {
      b.classList.toggle("on", !!items[i].on); b.disabled = !!items[i].disabled;
      const ic = b.querySelector("ha-icon"); if (ic && ic.getAttribute("icon") !== items[i].icon) ic.setAttribute("icon", items[i].icon);
    });
  }

  _limitRows(fuels, names) {
    const E = this._el;
    const ids = fuels.map((f) => this._byFuel(this._limitIds, f)).filter(Boolean);
    const sig = ids.join(",");
    if (E.lims._sig !== sig) {
      E.lims._sig = sig;
      E.lims.innerHTML = ids.map((id, i) => `<div class="urow">
        <ha-icon class="uic" icon="mdi:bell-ring-outline"></ha-icon>
        <div class="addr"><em>Preis-Alarm ${this._esc(names[this._o(id).attributes.fuel] || "")}</em><b data-t="${i}">–</b></div>
        <div class="step">
          <button data-m="${i}" title="Grenze senken"><ha-icon icon="mdi:minus"></ha-icon></button>
          <b data-v="${i}">–</b>
          <button data-p="${i}" title="Grenze erhöhen"><ha-icon icon="mdi:plus"></ha-icon></button>
        </div></div>`).join("");
      ids.forEach((id, i) => {
        // first + from "aus" jumps near the current best price, then ±1 cent
        const start = () => {
          const fuel = this._o(id).attributes.fuel;
          const best = this._v(this._byFuel(this._bestIds, fuel));
          return best ? Math.floor(best * 100) / 100 : 1.5;
        };
        E.lims.querySelector(`[data-m="${i}"]`).addEventListener("click", () => this._stepper(id, 0, 3, -0.01, 3));
        E.lims.querySelector(`[data-p="${i}"]`).addEventListener("click", () => {
          const cur = this._pend[id] !== undefined ? this._pend[id] : (this._v(id) || 0);
          if (!cur) { this._pend[id] = start() - 0.01; }
          this._stepper(id, 0, 3, 0.01, 3);
        });
      });
    }
    ids.forEach((id, i) => {
      const o = this._o(id);
      const pend = this._pend[id] !== undefined;
      const lim = pend ? this._pend[id] : (this._v(id) || 0);
      const v = E.lims.querySelector(`[data-v="${i}"]`), t = E.lims.querySelector(`[data-t="${i}"]`);
      v.textContent = lim ? this._eur(lim) : "aus";
      v.classList.toggle("pend", pend);
      E.lims.querySelector(`[data-m="${i}"]`).disabled = !o || lim <= 0;
      E.lims.querySelector(`[data-p="${i}"]`).disabled = !o || lim >= 3;
      t.textContent = lim ? "🔔 wenn höchstens " + this._eur(lim) + " pro Liter" : "aus";
    });
    return ids.filter((id) => (this._v(id) || 0) > 0).length;
  }

  _render() {
    if (!this._hass || !this._built) return;
    const E = this._el, C = this._cfg;
    if (!this._ids) { E.hn.textContent = C.title; E.hs.textContent = "SpritAlarm-Integration nicht gefunden"; return; }
    const so = this._o(C.stations);
    const a = so ? so.attributes : {};
    const names = a.fuel_names || {};
    const errors = a.errors || {};
    const sel = this._o(C.fuel_filter);
    const fuel = (sel && sel.attributes.fuel) || Object.keys(names)[0] || null;
    this._fuel = fuel;
    const all = (a.fuels || {})[fuel] || [];
    const co = this._o(C.charging);
    const charging = co ? (co.attributes.stations || []) : null;

    E.hn.textContent = C.title;
    const upd = so ? new Date(so.last_updated) : null;
    E.hs.textContent = C.subtitle + (a.radius_km ? " · Umkreis " + this._fmt(a.radius_km, 0) + " km" : "")
      + (upd ? " · " + upd.toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" }) : "");

    // header pill
    const alarms = Object.keys(a.alarms || {});
    const nErr = Object.keys(errors).length;
    let txt, cls;
    if (!so || so.state === "unavailable") { txt = "Keine Daten"; cls = "idle"; }
    else if (alarms.length) { txt = alarms.length === 1 ? "Alarm " + alarms[0] : alarms.length + " Alarme"; cls = "hot"; }
    else if (nErr) { txt = nErr + (nErr === 1 ? " Quelle gestört" : " Quellen gestört"); cls = "warn"; }
    else { txt = "Keine Alarme"; cls = "ok"; }
    E.pt.textContent = txt;
    E.pill.className = "pill " + cls;
    E.ic.className = "ic " + (alarms.length ? "hot run" : nErr ? "warn" : "ok");
    E.ici.setAttribute("icon", alarms.length ? "mdi:gas-station" : "mdi:gas-station-outline");

    // best price, average, charging
    const bo = this._o(this._byFuel(this._bestIds, fuel));
    E.tP.textContent = "Billigster " + (names[fuel] || "Preis");
    E.vP.textContent = bo ? this._eur(this._v(bo.entity_id)) : "–";
    E.sP.textContent = bo && bo.attributes.station ? bo.attributes.station + (bo.attributes.distance_km != null ? " · " + this._fmt(bo.attributes.distance_km, 1) + " km" : "") : "";
    const priced = all.filter((s) => s.price !== null && s.price !== undefined);
    E.vA.textContent = priced.length ? this._eur(priced.reduce((t, s) => t + s.price, 0) / priced.length) : "–";
    E.sA.textContent = all.length ? priced.length + " von " + all.length + " mit Preis" : "";
    if (co) {
      E.vC.textContent = co.state === "unknown" || co.state === "unavailable" ? "–" : co.state;
      E.sC.textContent = co.attributes.fast_chargers ? co.attributes.fast_chargers + " Schnelllader" : "keine Schnelllader";
    } else { E.vC.textContent = "aus"; E.sC.textContent = ""; }

    this._renderRadius(a, all, charging);

    // filters
    const q = this._query();
    if (this._sr.activeElement !== E.q) E.q.value = this._typing !== null && this._typing !== undefined ? this._typing : (this._s(C.filter) || "").replace(/^(unknown|unavailable)$/, "");
    E.qx.style.visibility = q ? "visible" : "hidden";
    this._chips(E.fuels, Object.keys(names).map((f) => {
      const b = this._o(this._byFuel(this._bestIds, f));
      return {
        id: f, label: names[f], icon: f === "GAS" ? "mdi:molecule-co2" : "mdi:fuel",
        sub: b && !isNaN(parseFloat(b.state)) ? "ab " + this._eur(parseFloat(b.state)) : "",
        on: f === fuel, disabled: !sel,
        click: () => this._hass.callService("select", "select_option", { entity_id: C.fuel_filter, option: names[f] })
      };
    }));

    // station rows
    const shown = all.filter((s) => !q || [s.name, s.brand, s.address, s.city].join(" ").toLowerCase().includes(q));
    E.lA.textContent = shown.length === all.length ? all.length + " gesamt" : shown.length + " von " + all.length;
    const lo = priced.length ? Math.min(...priced.map((s) => s.price)) : 0;
    const hi = priced.length ? Math.max(...priced.map((s) => s.price)) : 1;
    const rows = shown.slice(0, C.max_rows);
    const rsig = JSON.stringify([rows, q, fuel, lo, hi, C.brand_logos]);
    if (E.rows._sig !== rsig) {
      E.rows._sig = rsig;
      if (!rows.length) {
        E.rows.innerHTML = `<div class="empty">${all.length ? "Keine Tankstelle" + (q ? " für „" + this._esc(q) + "“" : "") + "." : (so ? "Keine Tankstelle im Umkreis." : "Noch keine Daten geladen.")}</div>`;
      } else {
        E.rows.innerHTML = rows.map((s) => {
          const hasPrice = s.price !== null && s.price !== undefined;
          const col = SA_BRAND[s.brand] || "#546e7a";
          const txt = SA_DARK_TEXT.has(s.brand) ? "#222" : "#fff";
          // fixed scale in cents: the cheapest sits at 25 %, 6 cents more fills the bar
          const pct = hasPrice ? this._pct(s.price, lo - 0.02, Math.max(hi, lo + 0.06)) : 0;
          const bar = s.alarm ? SA_ACCENT : pct < 45 ? "#2e7d32" : pct < 75 ? "#ef6c00" : "#8a8a8a";
          const meta = [[s.address, s.city].filter(Boolean).join(", "), s.open ? null : "geschlossen"].filter(Boolean).join(" · ");
          const logo = this._logo(s.brand);
          return `<div class="row${s.alarm || s.favorite ? " hit" : ""}${s.open ? "" : " closed"}" data-lat="${s.lat}" data-lon="${s.lon}" title="Route planen">
            <div class="rtop">
              ${logo ? `<span class="logo" title="${this._esc(s.brand)}"><img src="${this._esc(logo)}" alt="${this._esc(s.brand)}" loading="lazy" referrerpolicy="no-referrer"></span>` : ""}
              <span class="st${logo ? " alt" : ""}" style="background:${col};color:${txt}">${this._esc(s.brand || this._short(s.name))}</span>
              <div class="nm"><b>${this._esc(s.name)}</b><em>${this._esc(meta || " ")}</em></div>
              ${s.favorite ? '<ha-icon class="star" icon="mdi:star"></ha-icon>' : ""}
              ${s.alarm ? '<ha-icon class="bell" icon="mdi:bell-ring"></ha-icon>' : ""}
              <div class="pr">${hasPrice ? `<b>${this._eur(s.price)}</b>` : '<b class="na">kein Preis</b>'}<em>${this._fmt(s.distance_km, 1)} km</em></div>
            </div>
            ${hasPrice ? `<div class="track"><i style="width:${pct}%;background:${bar}"></i></div>` : ""}
          </div>`;
        }).join("");
        Array.from(E.rows.children).forEach((r) => r.dataset.lat && r.addEventListener("click", () => this._route(parseFloat(r.dataset.lat), parseFloat(r.dataset.lon))));
        E.rows.querySelectorAll(".logo img").forEach((img) => this._onFail(img, () => img.parentElement.classList.add("fail")));
      }
    }
    E.more.textContent = shown.length > rows.length ? "… und " + (shown.length - rows.length) + " weitere in der Seitenleiste SpritAlarm"
      : all.length && priced.length < all.length ? "E-Control meldet nur die Preise der günstigsten Tankstellen." : "";

    this._renderCommute(fuel, names, q, priced);

    // charging rows
    E.secC.classList.toggle("hide", !co);
    if (co) {
      const cs = (charging || []).filter((s) => !q || [s.name, s.operator, s.address].join(" ").toLowerCase().includes(q));
      const fast = co.attributes.fast_chargers || 0;
      E.lC.textContent = (cs.length === (charging || []).length ? cs.length + " gesamt" : cs.length + " von " + (charging || []).length) + (fast ? " · " + fast + " ≥ 50 kW" : "");
      const crows = this._cOpen ? cs : cs.slice(0, C.max_charging);
      const csig = JSON.stringify([crows, q]);
      if (E.crows._sig !== csig) {
        E.crows._sig = csig;
        E.crows.innerHTML = !crows.length ? `<div class="empty">${co.state === "unknown" ? "Ladestationen werden geladen …" : "Keine Ladestation im Umkreis" + (q ? " für „" + this._esc(q) + "“" : "") + "."}</div>`
          : crows.map((s) => {
            const kw = s.max_power_kw;
            const col = !kw ? "#78909c" : kw >= 150 ? "#1b5e20" : kw >= 50 ? SA_GREEN : "#689f38";
            const plugs = (s.connectors || []).map((c) => (c.count > 1 ? c.count + "× " : "") + c.type).join(", ");
            const via = s.adhoc && s.adhoc_via && s.adhoc_via.length ? s.adhoc_via.join(", ") : null;
            const sign = s.adhoc === true
              ? `<span class="ah" title="Ad-hoc laden: ohne Vertrag oder Ladekarte${via ? " · " + this._esc(via) : ""}">A-H</span>`
              : s.adhoc === false ? `<span class="ah no" title="Laut Daten nur mit Ladekarte oder Vertrag">A-H</span>` : "";
            const meta = [via, s.operator && s.operator !== s.name ? s.operator : null, plugs || null, s.fee].filter(Boolean).join(" · ");
            return `<div class="row" data-lat="${s.lat}" data-lon="${s.lon}" title="Route planen"><div class="rtop">
              <div class="kwc"><span class="st kw" style="background:${col}">${kw ? this._fmt(kw, 0) : "?"}<small>kW</small></span>${sign}</div>
              <div class="nm"><b>${this._esc(s.name)}</b><em>${this._esc(meta || s.address || " ")}</em></div>
              <div class="pr"><b>${this._fmt(s.distance_km, 1)} km</b><em>${s.price_kwh != null ? this._fmt(s.price_kwh, 2) + " €/kWh" : s.price_min != null ? this._fmt(s.price_min, 2) + " €/min" : s.points ? s.points + (s.points === 1 ? " Ladepunkt" : " Ladepunkte") : ""}</em></div>
            </div></div>`;
          }).join("");
        Array.from(E.crows.children).forEach((r) => r.dataset.lat && r.addEventListener("click", () => this._route(parseFloat(r.dataset.lat), parseFloat(r.dataset.lon))));
      }
      E.bC.classList.toggle("hide", cs.length <= C.max_charging);
      E.bC.textContent = this._cOpen ? "Weniger zeigen" : "Alle " + cs.length + " Ladestationen zeigen";
    }

    // alarms: price limits and brands
    const activeLimits = this._limitRows(Object.keys(names), names);
    const brands = this._brandSwitches();
    const on = brands.filter((b) => b.state === "on");
    E.lB.textContent = [activeLimits ? activeLimits + (activeLimits === 1 ? " Preis-Alarm" : " Preis-Alarme") : null,
      on.length ? on.map((b) => b.attributes.brand).join(", ") : "alle Marken"].filter(Boolean).join(" · ");
    const visible = brands.filter((b) => this._open || b.state === "on");
    E.tB.classList.toggle("open", !!this._open);
    E.bB.textContent = this._open ? "Nur aktive zeigen" : "Marken wählen (" + brands.length + ")";
    E.bB.classList.toggle("hide", !brands.length);
    if (!visible.length) {
      if (E.brands._sig !== "none") { E.brands._sig = "none"; E.brands.innerHTML = '<div class="none">Alle Marken zählen für den Alarm. Aufklappen, um nur bestimmte Tankstellen zu wählen.</div>'; }
    } else {
      if (E.brands._sig === "none" || !E.brands.querySelector(".modes")) { E.brands._sig = "grid"; E.brands.innerHTML = '<div class="modes"></div>'; }
      this._chips(E.brands.querySelector(".modes"), visible.map((b) => ({
        id: b.entity_id, label: b.attributes.brand || b.attributes.friendly_name,
        icon: b.state === "on" ? "mdi:bell-ring" : "mdi:bell-outline",
        color: SA_BRAND[b.attributes.brand] || null,
        sub: b.attributes.stations ? b.attributes.stations + " in der Nähe" : "",
        on: b.state === "on", disabled: b.state === "unavailable",
        click: () => this._hass.callService("switch", "toggle", { entity_id: b.entity_id })
      })));
    }

    // diagnosis only when something is wrong
    const label = (k) => k === "charging" ? "Ladestationen" : (names[k] || k);
    const diag = Object.entries(errors);
    E.secD.classList.toggle("hide", !diag.length);
    E.tDi.innerHTML = diag.map(([k, v]) => `<div class="tile bad"><em>${this._esc(label(k))}</em><b>Fehler</b><small title="${this._esc(v)}">${this._esc(v)}</small></div>`).join("");
  }
}

customElements.define("spritalarm-card", SpritAlarmCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "spritalarm-card",
  name: "SpritAlarm Card",
  description: "Günstigste Tankstellen, E-Ladestationen und Preis-Alarm"
});
