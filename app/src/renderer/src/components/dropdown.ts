// With a drop-down open, Esc or a click elsewhere closes only its menu. Without this the same key or click also reached
// the form behind it and closed that too. The look is in dropdown.css.
import "./dropdown.css";

const openMenu = () => document.querySelector("select:open");
let swallow = false;

window.addEventListener("keydown", (e) => { if (e.key === "Escape" && openMenu()) e.stopPropagation(); }, true);
window.addEventListener("pointerdown", (e) => { const menu = openMenu(); swallow = !!menu && !menu.contains(e.target as Node); }, true);
for (const type of ["mousedown", "click"]) window.addEventListener(type, (e) => { if (swallow) { e.stopPropagation(); e.preventDefault(); } }, true);
