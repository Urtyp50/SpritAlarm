/* Small stand-ins for the Home Assistant elements the card uses (own file: the page allows no inline scripts). */
"use strict";
const MDI_CSS = "https://cdn.jsdelivr.net/npm/@mdi/font@7.4.47/css/materialdesignicons.min.css";
const MDI_SRI = "sha384-HphS8cQyN+eYiJ5PMbzShG6qZdRtvHPVLPkYb8JwMkmNgaIxrFVDhQe3jIbq3EZ2";
customElements.define("ha-icon", class extends HTMLElement {
  static get observedAttributes() { return ["icon"]; }
  connectedCallback() { this.r(); }
  attributeChangedCallback() { this.r(); }
  r() { const n = (this.getAttribute("icon") || "").replace("mdi:", "").replace(/[^a-z0-9-]/g, ""); this.innerHTML = `<i class="mdi mdi-${n}"></i>`; }
});
customElements.define("ha-card", class extends HTMLElement {});
// the card draws in a shadow root: give it the icon font too
const attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (options) {
  const root = attach.call(this, options);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = MDI_CSS;
  link.integrity = MDI_SRI;   // the CDN can only deliver exactly this file
  link.crossOrigin = "anonymous";
  setTimeout(() => root.prepend(link), 0);
  return root;
};
