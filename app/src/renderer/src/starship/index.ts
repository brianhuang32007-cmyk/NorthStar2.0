// The Starship pages (plain DOM, one object per page in window.NorthstarPages) and what they need from the app.
// Each page builds its DOM once and returns the same node afterwards, so switching tabs keeps its state.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { answerAsk, listAsks } from "@/asks";
import "./css/tokens.css";
import "./css/dashboard.css";
import "./css/calendar.css";
import "./css/inbox.css";
import "./css/work.css";
import "./css/search.css";
import "./css/calendar-compose.css";
import "./css/calendar-chat.css";
import "./css/look.css";
import "./css/calendar-detail.css";
import "./css/inbox-compose.css";
import "./css/suggest-cards.css";
import "./css/light.css";
import "./css/host.css";
import "./css/quick-view.css";
import "./icons.js";
import "./pages/suggest-cards.js";
import "./pages/dashboard.js";
import "./pages/calendar-compose.js";
import "./pages/calendar-chat.js";
import "./pages/calendar-detail.js";
import "./pages/calendar.js";
import "./pages/inbox-compose.js";
import "./pages/inbox.js";
import "./pages/work.js";
import "./pages/search.js";

export const TABS = ["dashboard", "calendar", "inbox", "work", "search"] as const;
export type Tab = (typeof TABS)[number];
export const isTab = (s: string): s is Tab => (TABS as readonly string[]).includes(s);

const w = window as any;
w.marked = marked;
w.DOMPurify = DOMPurify; // the pages clean every email and AI answer with it before showing HTML

type Child = Node | string | number | null | undefined | false | Child[];
function h(tag: string, props?: Record<string, any> | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag) as any;
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "html") el.innerHTML = value; // only ever given sanitized HTML
    else if (key === "value") el.value = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of (children as any[]).flat(Infinity) as Child[]) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

let toastTimer = 0;
function toast(message: string, isError = false) {
  document.querySelectorAll(".ss-toast").forEach((t) => t.remove());
  const el = h("div", { class: "ss-toast", role: isError ? "alert" : "status" }, message);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), isError ? 6000 : 4000);
}

export { h, toast };                                      // the Agents tab (src/agents) builds its page the same way

const stores: Partial<Record<Tab, Record<string, unknown>>> = {};
const asks = { list: listAsks, answer: answerAsk };

// The Save button on search results and emails: keeps the thing in the Editor tab, pressed again removes it.
let savedIds = new Map<string, string>(); // web address -> id in saved.json
function paintSave(b: HTMLElement) {
  const on = savedIds.has(b.dataset.save!);
  b.setAttribute("aria-pressed", String(on));
  b.lastElementChild!.textContent = on ? "Saved" : "Save";
}
async function loadSaved() {
  const items: { id: string; url: string }[] = await window.starship!.saved.list().catch(() => []);
  savedIds = new Map(items.filter(i => i.url).map(i => [i.url, i.id]));
  for (const s of Object.values(stores)) (s?.root as HTMLElement | undefined)?.querySelectorAll<HTMLElement>("[data-save]").forEach(paintSave);
}
if (window.starship) { void loadSaved(); window.starship.onSavedChanged(() => void loadSaved()); }

function saveButton(item: { kind: string; title: string; detail?: string; url: string; source?: string }, className: string): HTMLElement | null {
  let url: string;
  try { url = new URL(item.url).toString(); } catch { return null; }
  const b = h("button", { type: "button", class: className, "data-save": url, title: "Keep it in Editor", onclick: () => {
    const id = savedIds.get(url);
    (id ? window.starship!.saved.remove(id) : window.starship!.saved.add(item)).catch((e: Error) => toast(e.message));
  } }, w.NorthstarIcons.get("bookmark"), h("span"));
  paintSave(b);
  return b;
}

// Quick View's Inbox fits on one toolbar row: Compose moves in front of the menus, and the AI category chips become one
// drop-down. The chips stay (hidden) and the drop-down clicks them, so the Inbox page's own logic does the filtering.
function compactInbox(root: HTMLElement) {
  if (!root || root.dataset.qvCompact) return;
  const row = root.querySelector('.ss-inb-bar-row');
  const chips = root.querySelector('.ss-inb-filters');
  if (!row || !chips) return;
  root.dataset.qvCompact = '1';
  const compose = root.querySelector('.ss-inb-compose');
  if (compose) row.prepend(compose);
  const text = h('span', { class: 'ss-inb-drop-text' });
  const menu = h('div', { class: 'ss-inb-menu qv-cat-menu', role: 'menu', hidden: true });
  const chevron = row.querySelector('.ss-inb-drop svg:last-child');
  const btn = h('button', { type: 'button', class: 'ss-inb-drop qv-cat-drop', 'aria-haspopup': 'menu', 'aria-label': 'Category',
    onclick: (e: Event) => { e.stopPropagation(); paintMenu(); menu.hidden = !menu.hidden; } },
    w.NorthstarIcons.get('sparkle'), text, chevron ? chevron.cloneNode(true) : null);
  const parts = (chip: any) => ({ name: [...chip.childNodes].filter((n: any) => n.nodeType === 3).map((n: any) => n.textContent).join('').trim(),
    count: chip.querySelector('.ss-inb-filter-count')?.textContent || '', on: chip.classList.contains('ss-inb-chip-on'), off: chip.disabled });
  function paintLabel() {
    const on = [...chips!.children].find((c) => c.classList.contains('ss-inb-chip-on')) || chips!.children[0];
    if (!on) return;
    const p = parts(on);
    text.textContent = p.count ? `${p.name} · ${p.count}` : p.name;
    (btn as HTMLButtonElement).disabled = [...chips!.children].every((c: any) => c.disabled);
  }
  function paintMenu() {
    menu.replaceChildren(...[...chips!.children].map((chip: any) => {
      const p = parts(chip);
      return h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(p.on), class: 'ss-inb-menu-item', disabled: p.off,
        onclick: (e: Event) => { e.stopPropagation(); chip.click(); menu.hidden = true; paintLabel(); } },
        h('span', { class: 'qv-cat-item' }, h('span', null, p.name), h('small', null, p.count)), chip.title ? h('small', null, chip.title) : null);
    }));
  }
  const wrap = h('div', { class: 'ss-inb-dropwrap' }, btn, menu);
  row!.insertBefore(wrap, row!.querySelector('.ss-inb-ainote'));
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && !wrap.contains(e.target as Node)) menu.hidden = true; });
  new MutationObserver(paintLabel).observe(chips, { subtree: true, attributes: true, childList: true, characterData: true });
  paintLabel();
}

/** The same page in Quick View (the chat box window has its own copies). */
export function renderQuickPage(tab: Tab, opts: { name: () => string; go: (tab: Tab) => void }): Node {
  const node = renderPage(tab, opts) as HTMLElement;
  if (tab === "inbox") compactInbox(node);
  return node;
}
export function refreshPage(tab: Tab) {
  const s = stores[tab] as { reload?: () => void; root?: HTMLElement } | undefined;
  if (s?.reload) s.reload(); else s?.root?.querySelector<HTMLElement>(".ss-inb-refresh")?.click();
}

export function renderPage(tab: Tab, opts: { name: () => string; go: (tab: Tab) => void }): Node {
  const store = (stores[tab] ??= {});
  return w.NorthstarPages[tab].render({ h, toast, store, saveButton, asks, api: window.starship, icon: (name: string) => w.NorthstarIcons.get(name), get name() { return opts.name(); }, go: opts.go });
}
