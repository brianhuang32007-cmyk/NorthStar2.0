// Electron main. The "Shell" sub-agent owns this file (tray, hotkeys, notifications).
import { systemPreferences, app, BrowserWindow, dialog, shell, Tray, Menu, nativeImage, globalShortcut, ipcMain, Notification, screen } from "electron";
import { join } from "path";
import { deflateSync } from "zlib";
import { execFileSync } from "child_process";
import { watchFront } from "./front";
import { HOTKEYS, TAKEOVER_INSTRUCTION, analyzeNow, registerQuickActions, stopAll, type QuickMessage } from "./quick";
import * as starship from "./starship/index.js";
import { AGENT_STORE } from "../features";
import { getSettings, opensAtLogin, permissions, requestPermission, revealApp, saveSettings, setOpenAtLogin, type AppSettings, type AskBox, type Permission } from "./settings";

const isMac = process.platform === "darwin";
const asset = (name: string) => join(__dirname, "../../resources", name); // drawn by scripts/make-icons.cjs

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

// ---------- tiny PNG encoder (the orange Windows taskbar badge) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function circlePng(size: number, radiusFrac = 0.42, rgb: [number, number, number] = [0xe2, 0x6d, 0x45]): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2, r = size * radiusFrac;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      // 4x4 supersampling for smooth edges
      let cover = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const dx = x + (sx + 0.5) / 4 - cx, dy = y + (sy + 0.5) / 4 - cy;
        if (dx * dx + dy * dy <= r * r) cover++;
      }
      const o = row + 1 + x * 4;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2];
      raw[o + 3] = Math.round((cover / 16) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function trayIcon(): Electron.NativeImage {
  if (isMac) { // monochrome template: macOS tints it for light, dark and highlighted menu bars (@2x is picked up by name)
    const img = nativeImage.createFromPath(asset("trayTemplate.png"));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(asset("icon.png")).resize({ width: 32, height: 32, quality: "best" });
}
let overlayDot: Electron.NativeImage | null = null;
function badgeDot(): Electron.NativeImage {
  if (!overlayDot) overlayDot = nativeImage.createFromBuffer(circlePng(16, 0.45), { scaleFactor: 1 });
  return overlayDot;
}

// ---------- window ----------
// Smooth window opacity tween (Windows/macOS support setOpacity). Paired with a renderer scale animation.
let fadeTimer: NodeJS.Timeout | null = null;
function fadeWindow(w: BrowserWindow, from: number, to: number, ms: number, done?: () => void) {
  if (fadeTimer) clearInterval(fadeTimer);
  const start = Date.now();
  w.setOpacity(from);
  fadeTimer = setInterval(() => {
    if (w.isDestroyed()) { clearInterval(fadeTimer!); fadeTimer = null; return; }
    const t = Math.min(1, (Date.now() - start) / ms);
    const e = to > from ? 1 - Math.pow(1 - t, 3) : t * t * t; // easeOutCubic in, easeInCubic out
    w.setOpacity(from + (to - from) * e);
    if (t >= 1) { clearInterval(fadeTimer!); fadeTimer = null; done?.(); }
  }, 8);
}

// Zoom origin = the floating orb's center, in main-window coordinates (so the window grows out of / shrinks into the orb).
function orbOrigin() {
  if (!win || !bubble || bubble.isDestroyed()) return { x: 0, y: 0 };
  const w = win.getBounds(), b = bubble.getBounds();
  return { x: b.x + b.width / 2 - w.x, y: b.y + b.height / 2 - w.y };
}

let hiding = false;
let hideTimer: NodeJS.Timeout | null = null;
function showWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  hiding = false;
  if (win.isMinimized()) win.restore();
  if (!isMac && !win.isVisible()) win.webContents.send("ns:pop-in", orbOrigin());
  win.show();
  win.focus();
}

function finishHide() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  if (hiding && win && !win.isDestroyed()) win.hide();
  hiding = false;
}

function hideWindow() {
  const w = win;
  if (!w || w.isDestroyed() || !w.isVisible() || hiding) return;
  if (isMac) { // a full-screen window has to leave its Space first, or it leaves a black one behind
    if (w.isFullScreen()) { w.once("leave-full-screen", () => w.hide()); w.setFullScreen(false); }
    else w.hide();
    return;
  }
  hiding = true;
  w.webContents.send("ns:pop-out", orbOrigin());
  hideTimer = setTimeout(finishHide, 450); // fallback if the renderer never reports back
}

// Centered on the app's 72 px header. The renderer keeps the same corner clear (App.tsx).
const TRAFFIC_LIGHTS = { x: 22, y: 29 };

const mainOpen = () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 900, minHeight: 620,
    show: false, title: "Northstar",
    ...(isMac
      // A real Mac window: the system's own red/yellow/green buttons (top left), corners, shadow, full screen and tiling.
      ? { titleBarStyle: "hidden" as const, trafficLightPosition: TRAFFIC_LIGHTS, backgroundColor: "#000000" }
      // Elsewhere: transparent + frameless so the UI can zoom out of the orb with the desktop visible around it.
      : { frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, icon: asset("icon.png") }),
    webPreferences: { preload: join(__dirname, "../preload/index.js"), sandbox: false, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: "deny" }; });
  win.on("close", (e) => {
    if (!quitting) { e.preventDefault(); hideWindow(); }
  });
  win.on("show", () => win?.webContents.send("ns:main-shown"));
  // The chat box offers to open this window only while it is not open already.
  for (const ev of ["show", "hide", "minimize", "restore", "closed"] as const) win.on(ev as "show", () => { if (ask && !ask.isDestroyed()) ask.webContents.send("ns:main-open", mainOpen()); });
  // Full screen hides the window buttons, so the header can take their space back.
  win.on("enter-full-screen", () => win?.webContents.send("ns:full-screen", true));
  win.on("leave-full-screen", () => win?.webContents.send("ns:full-screen", false));
  win.on("closed", () => { win = null; });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, "../renderer/index.html"));
}

// ---------- floating bubble (Clicky-style: lives at the top of the screen, drag to move, click to open) ----------
// On a Mac it sits on the window being used, at the same spot on each, and moves along when another window, app or full-screen
// space comes to the front. The chat box goes with it.
let bubble: BrowserWindow | null = null;
const BUBBLE = 88, GLIDE_MS = 420;                    // as long as the chat box takes (Ask.tsx)
let logo = { x: 0, y: 0 };                             // where it is, or is gliding to
let spot = { x: 0, y: 0 };                             // the same on the window being used: 0 is its left or top edge, 1 the other
let front: Electron.Rectangle | null = null;           // that window (front.ts), null for the bare desktop
let gliding: NodeJS.Timeout | null = null;

/** Over every app, in every space, full-screen ones too. As a panel it takes clicks and typing without bringing Northstar to
 *  the front, which would leave the app (or the full-screen space) the person is in. */
const overlay: Electron.BrowserWindowConstructorOptions = { acceptFirstMouse: true, ...(process.platform === "darwin" ? { type: "panel" } : {}) };
const overEverything = (w: BrowserWindow) => w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); // the Dock icon stays

/** The visible part of the window being used, or the whole screen when there is none. */
function ground(): Electron.Rectangle {
  const wa = (front ? screen.getDisplayMatching(front) : screen.getDisplayNearestPoint(logo)).workArea;
  if (!front) return wa;
  const x = Math.max(front.x, wa.x), y = Math.max(front.y, wa.y);
  const over = { x, y, width: Math.min(front.x + front.width, wa.x + wa.width) - x, height: Math.min(front.y + front.height, wa.y + wa.height) - y };
  return over.width > BUBBLE && over.height > BUBBLE ? over : wa;
}
const between = (v: number, least: number, most: number) => Math.max(least, Math.min(v, most));
function keepSpot() {
  const over = ground();
  spot = { x: between((logo.x - over.x) / (over.width - BUBBLE), 0, 1), y: between((logo.y - over.y) / (over.height - BUBBLE), 0, 1) };
}
function stopGlide() { if (gliding) clearInterval(gliding); gliding = null; }
function glideLogo() {
  stopGlide();
  if (!bubble || bubble.isDestroyed()) return;
  const [x, y] = bubble.getPosition(), to = logo, began = Date.now();
  const still = systemPreferences.getAnimationSettings().prefersReducedMotion;
  const step = () => {
    if (!bubble || bubble.isDestroyed()) { stopGlide(); return; }
    const t = still ? 1 : Math.min(1, (Date.now() - began) / GLIDE_MS), k = t < 0.35 ? (t / 0.35) ** 2 * 0.3 : 1 - ((1 - t) / 0.65) ** 3 * 0.7;
    bubble.setBounds({ x: Math.round(x + (to.x - x) * k), y: Math.round(y + (to.y - y) * k), width: BUBBLE, height: BUBBLE });
    if (t === 1) stopGlide();
  };
  gliding = setInterval(step, 16); step();
}
/** Another window is being used, or it was moved: the logo and the chat box go there. */
function follow() {
  const over = ground(), was = logo;
  logo = { x: Math.round(over.x + spot.x * (over.width - BUBBLE)), y: Math.round(over.y + spot.y * (over.height - BUBBLE)) };
  const dx = logo.x - was.x, dy = logo.y - was.y, pin = askBox.pin;
  if (dx || dy) {
    // A chat box that was moved by hand keeps its distance from the logo, as long as it stays on the window.
    if (pin) keepAskBox({ ...askBox, pin: { x: between(pin.x + dx, over.x, over.x + over.width), y: between(pin.y + dy, over.y, over.y + over.height - BUBBLE) } });
    glideLogo();
  }
  placeAsk(undefined, true);
}

function rendererUrl(hash = "") {
  return process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL + hash : null;
}

/** Where it was dragged to, kept on screen; the first time, just right of the camera notch. */
function placeLogo() {
  const { logoPos: at, logoSpot } = getSettings();
  const wa = (at ? screen.getDisplayMatching({ ...at, width: BUBBLE, height: BUBBLE }) : screen.getPrimaryDisplay()).workArea;
  logo = at ? { x: between(at.x, wa.x, wa.x + wa.width - BUBBLE), y: between(at.y, wa.y, wa.y + wa.height - BUBBLE) } : { x: Math.round(wa.x + wa.width / 2 + 150), y: wa.y + 6 };
  if (logoSpot) spot = logoSpot; else keepSpot();
}

function createBubble() {
  bubble = new BrowserWindow({
    ...logo, width: BUBBLE, height: BUBBLE, ...overlay,
    frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true,
    webPreferences: { preload: join(__dirname, "../preload/index.js"), sandbox: false },
  });
  bubble.setAlwaysOnTop(true, "screen-saver");
  overEverything(bubble);
  const url = rendererUrl("#bubble");
  if (url) bubble.loadURL(url);
  else bubble.loadFile(join(__dirname, "../renderer/index.html"), { hash: "bubble" });
  bubble.on("closed", () => { bubble = null; });
}

// ---------- settings (Settings > General, Mac permissions) ----------
const APP_ROOT = join(__dirname, "../../.."); // northstar-ui
const settingsView = () => ({ ...getSettings(), askBox, openAtLogin: opensAtLogin(), version: app.getVersion() });

function registerAskShortcut(accel: string): boolean {
  try { return globalShortcut.register(accel, () => toggleAsk()); } catch { return false; }
}
function applySettings(patch: Partial<AppSettings> & { openAtLogin?: boolean }) {
  const now = getSettings();
  if (typeof patch.askShortcut === "string" && patch.askShortcut !== now.askShortcut) {
    let taken = false;
    try { taken = globalShortcut.isRegistered(patch.askShortcut); } catch { throw new Error("That is not a shortcut Northstar can use. Try Control or Command with a letter."); }
    if (taken) throw new Error("Northstar already uses that shortcut for something else.");
    if (!registerAskShortcut(patch.askShortcut)) throw new Error("That shortcut could not be used. Another app may have it already.");
    globalShortcut.unregister(now.askShortcut);
    saveSettings({ askShortcut: patch.askShortcut });
    rebuildTrayMenu();
  }
  if (typeof patch.floatingLogo === "boolean") {
    saveSettings({ floatingLogo: patch.floatingLogo });
    if (patch.floatingLogo) { if (!bubble || bubble.isDestroyed()) createBubble(); } else bubble?.destroy();
  }
  if (patch.askBox) { // Reset in Settings
    keepAskBox({});
    if (ask && !ask.isDestroyed()) placeAsk();
  }
  if (typeof patch.openAtLogin === "boolean") setOpenAtLogin(patch.openAtLogin, APP_ROOT);
  return settingsView();
}

// ---------- camera notch (Dynamic Island-style strip at the very top-center, under the webcam) ----------
let notch: BrowserWindow | null = null;
let notchExpanded = false;
let notchEnabled = true;
const NOTCH_COLLAPSED = { width: 220, height: 10 };
const NOTCH_EXPANDED = { width: 460, height: 88 }; // the task box and one status line (Notch.tsx)

// On a MacBook with a camera housing the widget lives in the real notch: collapsed it sits exactly behind the
// hardware cutout (invisible, hover to open), expanded it grows down out of it. Everywhere else it draws its own pill.
interface HwNotch { x: number; y: number; width: number; height: number } // screen coordinates
let hwNotch: HwNotch | null = null;
// AppKit reports the menu-bar strips left and right of the cutout; the gap between them is the notch.
const NOTCH_JXA = 'ObjC.import("AppKit");var o=[],ss=$.NSScreen.screens;for(var i=0;i<ss.count;i++){var s=ss.objectAtIndex(i),f=s.frame,' +
  'l=s.auxiliaryTopLeftArea,r=s.auxiliaryTopRightArea;o.push({w:f.size.width,h:f.size.height,lw:l.size.width,lh:l.size.height,' +
  'rx:r.origin.x-f.origin.x,rw:r.size.width})}JSON.stringify(o)';

function readHwNotch(): HwNotch | null {
  if (!isMac) return null;
  try {
    const out = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", NOTCH_JXA], { encoding: "utf8", timeout: 3000 });
    const screens = JSON.parse(out) as { w: number; h: number; lw: number; lh: number; rx: number; rw: number }[];
    const s = screens.find((v) => v.lw > 0 && v.rw > 0 && v.rx > v.lw); // screens without a cutout report empty strips
    if (!s) return null;
    const sameSize = (d: Electron.Display) => d.bounds.width === Math.round(s.w) && d.bounds.height === Math.round(s.h);
    const displays = screen.getAllDisplays();
    const d = displays.find((v) => v.internal && sameSize(v)) ?? displays.find(sameSize);
    if (!d) return null;
    return { x: d.bounds.x + Math.round(s.lw), y: d.bounds.y, width: Math.round(s.rx - s.lw), height: Math.round(s.lh) };
  } catch { return null; }
}

/** What the notch renderer needs to draw itself: the collapsed size, and whether it is hiding behind real hardware. */
function notchGeometry() {
  return {
    hardware: !!hwNotch, width: hwNotch?.width ?? NOTCH_COLLAPSED.width, height: hwNotch?.height ?? NOTCH_COLLAPSED.height,
  };
}
function sendNotchGeometry() {
  if (notch && !notch.isDestroyed()) notch.webContents.send("ns:notch-geometry", notchGeometry());
}

function notchBounds(expanded: boolean) {
  if (hwNotch) {
    if (!expanded) return { ...hwNotch };
    // The panel hangs from the top edge, centered on the cutout, with the cutout's height added on top of the content.
    const width = NOTCH_EXPANDED.width, height = NOTCH_EXPANDED.height + hwNotch.height;
    return { x: Math.round(hwNotch.x + hwNotch.width / 2 - width / 2), y: hwNotch.y, width, height };
  }
  const d = screen.getPrimaryDisplay();
  const s = expanded ? NOTCH_EXPANDED : NOTCH_COLLAPSED;
  return { x: Math.round(d.workArea.x + d.workArea.width / 2 - s.width / 2), y: d.bounds.y, width: s.width, height: s.height };
}

function createNotch() {
  notchExpanded = false;
  hwNotch = readHwNotch();
  notch = new BrowserWindow({
    ...notchBounds(false), show: false,
    // macOS: allow the window over the menu bar (y = 0), and make it a panel so opening it on hover
    // takes keyboard focus for the hand-off box without pulling the user out of the app they are in.
    ...(isMac ? { enableLargerThanScreen: true, type: "panel" } : {}),
    frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: true,
    webPreferences: { preload: join(__dirname, "../preload/index.js"), sandbox: false, backgroundThrottling: false },
  });
  notch.setAlwaysOnTop(true, "screen-saver");
  notch.setVisibleOnAllWorkspaces(true);
  notch.setIgnoreMouseEvents(false);
  if (isMac) notch.setBounds(notchBounds(false)); // the constructor clamps y below the menu bar; setBounds does not
  notch.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: "deny" }; });
  notch.once("ready-to-show", () => { if (notch && !notch.isDestroyed() && notchEnabled) notch.showInactive(); });
  const url = rendererUrl("#notch");
  if (url) notch.loadURL(url);
  else notch.loadFile(join(__dirname, "../renderer/index.html"), { hash: "notch" });
  notch.on("closed", () => { notch = null; });
}

function setNotchExpanded(expanded: boolean) {
  if (!notch || notch.isDestroyed()) return;
  notchExpanded = expanded;
  notch.setBounds(notchBounds(expanded));
  if (expanded) notch.focus();
}

function setNotchEnabled(on: boolean) {
  notchEnabled = on;
  if (on) {
    if (!notch || notch.isDestroyed()) createNotch();
    else { setNotchExpanded(false); notch.showInactive(); }
  } else if (notch && !notch.isDestroyed()) notch.hide();
}

// ---------- Ask window (the chat box under the logo) ----------
// The window is a see-through layer over the whole work area. The page draws the box in it and moves, sizes and animates it
// (Ask.tsx, askPlace.ts), so opening Quick View never resizes a window: that is what made it flash. Outside the box, the
// mouse goes to whatever is underneath.
let ask: BrowserWindow | null = null;
let askBox: AskBox = {};
let askTimer: NodeJS.Timeout | null = null;
function keepAskBox(next: AskBox) {
  askBox = next;
  if (askTimer) clearTimeout(askTimer);
  askTimer = setTimeout(() => saveSettings({ askBox }), 500); // once it has stopped moving
}
let askCard = { x: 0, y: 0, width: 0, height: 0 }, askHeld = false; // the box on the screen, and whether it is being dragged
let askOver: boolean | null = null, askWatch: NodeJS.Timeout | null = null;
function watchAskMouse() {
  if (!ask || ask.isDestroyed()) return;
  const p = screen.getCursorScreenPoint(), c = askCard;
  const over = askHeld || (p.x >= c.x && p.x < c.x + c.width && p.y >= c.y && p.y < c.y + c.height);
  if (over === askOver) return;
  askOver = over;
  if (over) ask.setIgnoreMouseEvents(false); else ask.setIgnoreMouseEvents(true, { forward: true });
}
const MAIN_SCREENS = ["dashboard", "calendar", "inbox", "work", "search", "saved", "agents", ...(AGENT_STORE ? ["store"] : []), "settings"];

/** Covers the right display, and tells the page where the box belongs on it. `at`: the pointer, while dragging. `glide`: move
 *  there smoothly, after a switch to another window. */
function placeAsk(at?: Electron.Point, glide = false) {
  if (!ask || ask.isDestroyed()) return;
  const near = (p: { x: number; y: number }) => screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) });
  const over = ground(), size = { width: BUBBLE, height: BUBBLE };
  // Without the logo, the box hangs from the top of the window.
  const anchor = bubble && !bubble.isDestroyed() ? { ...logo, ...size } : { x: Math.round(over.x + (over.width - BUBBLE) / 2), y: over.y + 10, ...size };
  const area = (at ? near(at) : askBox.pin ? near(askBox.pin) : screen.getDisplayMatching(anchor)).workArea;
  const now = ask.getBounds(), moved = now.x !== area.x || now.y !== area.y || now.width !== area.width || now.height !== area.height;
  if (moved) ask.setBounds(area);
  ask.webContents.send("ns:ask-place", { area, anchor, over, box: askBox, glide: glide && !moved && ask.isVisible() });
}

function createAsk() {
  ask = new BrowserWindow({
    ...screen.getPrimaryDisplay().workArea, show: false, ...overlay,
    frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: true,
    webPreferences: { preload: join(__dirname, "../preload/index.js"), sandbox: false, backgroundThrottling: false },
  });
  ask.setAlwaysOnTop(true, "floating"); // above normal windows, below the bubble, still takes keyboard focus
  overEverything(ask);
  ask.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: "deny" }; });
  const url = rendererUrl("#ask");
  if (url) ask.loadURL(url);
  else ask.loadFile(join(__dirname, "../renderer/index.html"), { hash: "ask" });
  // On a Mac it stays open while the person switches windows, and goes along: Esc, the logo or the shortcut close it.
  // Elsewhere, losing focus hides it, unless the click went to the bubble (its own click toggles) or a task is running
  // (the renderer decides: it only hides when idle).
  if (!isMac) ask.on("blur", () => {
    setTimeout(() => {
      if (!ask || ask.isDestroyed() || !ask.isVisible()) return;
      if (bubble && !bubble.isDestroyed() && bubble.isFocused()) return;
      ask.webContents.send("ns:ask-blur");
    }, 80);
  });
  // Where the mouse is decides who gets the clicks, only while the box is open.
  ask.on("show", () => { askOver = null; watchAskMouse(); askWatch ??= setInterval(watchAskMouse, 40); });
  const unwatch = () => { if (askWatch) clearInterval(askWatch); askWatch = null; };
  ask.on("hide", unwatch);
  ask.on("closed", () => { unwatch(); ask = null; });
}

function showAsk() {
  if (!ask || ask.isDestroyed()) createAsk();
  const a = ask!;
  const reveal = () => { if (a.isDestroyed()) return; placeAsk(); a.show(); a.focus(); a.webContents.send("ns:ask-shown"); };
  if (a.webContents.isLoading()) a.webContents.once("did-finish-load", reveal);
  else reveal();
}
function hideAsk() { if (ask && !ask.isDestroyed() && ask.isVisible()) ask.hide(); }
/** Quick actions (Summarize, Take Over) report into the Ask window. */
function toAsk(msg: QuickMessage) {
  showAsk();
  const a = ask!;
  if (a.webContents.isLoading()) a.webContents.once("did-finish-load", () => a.webContents.send("ns:quick", msg));
  else a.webContents.send("ns:quick", msg);
}
function toggleAsk() {
  if (ask && !ask.isDestroyed() && ask.isVisible()) hideAsk();
  else showAsk();
}

/** Maximize: show the main window and tell its renderer which screen to land on. */
function openMain(name: unknown) {
  const target = MAIN_SCREENS.includes(String(name)) ? String(name) : "agents";
  hideAsk();
  showWindow();
  const w = win;
  if (!w) return;
  if (w.webContents.isLoading()) w.webContents.once("did-finish-load", () => w.webContents.send("ns:navigate", target));
  else w.webContents.send("ns:navigate", target);
}

function toggleMain() {
  if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !hiding) hideWindow();
  else showWindow();
}

function send(channel: string) {
  showWindow();
  const w = win;
  if (!w) return;
  if (w.webContents.isLoading()) w.webContents.once("did-finish-load", () => w.webContents.send(channel));
  else w.webContents.send(channel);
}

function openSafe(url: unknown) {
  if (typeof url !== "string") return;
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") shell.openExternal(url);
  } catch { /* ignore invalid urls */ }
}

// ---------- macOS menu bar and Dock ----------
function createAppMenu() {
  if (!isMac) return;
  // Closing the chat box or the main window hides it; the floating logo and the notch have nothing to close.
  const closeFront = () => {
    const w = BrowserWindow.getFocusedWindow();
    if (w && w === ask) hideAsk();
    else if (w && w === win) hideWindow();
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Northstar", submenu: [
      { label: "About Northstar", role: "about" },
      { type: "separator" },
      { label: "Settings…", accelerator: "Command+,", click: () => openMain("settings") },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { label: "Hide Northstar", role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" },
      { label: "Quit Northstar", role: "quit" },
    ] },
    { label: "File", submenu: [
      { label: "Ask Northstar", accelerator: "Command+N", click: showAsk },
      { type: "separator" },
      { label: "Close Window", accelerator: "Command+W", click: closeFront },
    ] },
    { role: "editMenu" },
    { label: "View", submenu: [
      { label: "Calendar", accelerator: "Command+1", click: () => openMain("calendar") },
      { label: "Inbox", accelerator: "Command+2", click: () => openMain("inbox") },
      { label: "Plan", accelerator: "Command+3", click: () => openMain("work") },
      { label: "Dashboard", accelerator: "Command+4", click: () => openMain("dashboard") },
      { label: "Search", accelerator: "Command+5", click: () => openMain("search") },
      { label: "Editor", accelerator: "Command+6", click: () => openMain("saved") },
      { label: "Agents", accelerator: "Command+7", click: () => openMain("agents") },
      ...(AGENT_STORE ? [{ label: "Store", accelerator: "Command+8", click: () => openMain("store") }] : []),
      { type: "separator" },
      ...(app.isPackaged ? [] : [{ role: "reload" as const }, { role: "toggleDevTools" as const }, { type: "separator" as const }]),
      { role: "togglefullscreen" },
    ] },
    { role: "windowMenu" },
  ]));
  app.setAboutPanelOptions({ applicationName: "Northstar", applicationVersion: app.getVersion(), version: "" });
  // A packaged app gets its Dock icon from the bundle; in dev the bundle is Electron's own.
  if (!app.isPackaged) app.dock?.setIcon(asset("icon.png"));
}

// ---------- tray ----------
function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Northstar");
  rebuildTrayMenu();
  tray.on("click", showWindow);
}
function rebuildTrayMenu() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Northstar", click: showWindow },
    { label: "Ask Northstar", accelerator: getSettings().askShortcut, click: showAsk },
    { label: "Hand off a task", click: () => send("ns:command-bar") },
    { type: "separator" },
    { label: "Dashboard", click: () => openMain("dashboard") },
    { label: "Calendar", click: () => openMain("calendar") },
    { label: "Inbox", click: () => openMain("inbox") },
    { label: "Plan", click: () => openMain("work") },
    { label: "Search", click: () => openMain("search") },
    { label: "Editor", click: () => openMain("saved") },
    { label: "Agents", click: () => openMain("agents") },
    ...(AGENT_STORE ? [{ label: "Agent store", click: () => openMain("store") }] : []),
    { type: "separator" },
    { label: "Take over what I'm doing", accelerator: HOTKEYS.takeover, click: () => toAsk({ kind: "run", instruction: TAKEOVER_INSTRUCTION, mode: "desktop" }) },
    { label: "Stop Sidekick", accelerator: HOTKEYS.stop, click: () => void stopAll() },
    { label: "Analyze now", click: () => void analyzeNow() },
    { label: "Settings…", click: () => openMain("settings") },
    { label: "Notch widget", type: "checkbox", checked: notchEnabled, click: (item) => setNotchEnabled(item.checked) },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

// ---------- IPC ----------
let logoTimer: NodeJS.Timeout | null = null;
function registerIpc() {
  // Answers { ok, data } or { ok: false, error }, like the Starship backends, so the page can show a plain message.
  const handle = (channel: string, fn: (...args: any[]) => unknown) => ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: (err as Error).message }; }
  });
  handle("ns:settings-get", () => settingsView());
  handle("ns:settings-set", (patch) => applySettings(patch && typeof patch === "object" ? patch : {}));
  handle("ns:permissions", () => permissions());
  handle("ns:permission-request", (kind: Permission) => requestPermission(kind));
  handle("ns:reveal-app", () => revealApp());
  ipcMain.on("ns:badge", (_e, n: unknown) => {
    const count = Math.max(0, Math.floor(Number(n) || 0));
    tray?.setToolTip(count > 0 ? `Northstar · ${count} to approve` : "Northstar");
    if (isMac) app.dock?.setBadge(count > 0 ? String(count) : "");
    if (process.platform === "win32" && win && !win.isDestroyed()) {
      win.setOverlayIcon(count > 0 ? badgeDot() : null, `${count} pending`);
    }
  });
  ipcMain.on("ns:notify", (_e, payload: { title?: string; body?: string } | undefined) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: String(payload?.title ?? "Northstar"), body: String(payload?.body ?? "") });
    n.on("click", showWindow);
    n.show();
  });
  ipcMain.on("ns:open", (_e, url: unknown) => openSafe(url));
  ipcMain.on("ns:bubble-move", (_e, x: unknown, y: unknown) => {
    if (!bubble || bubble.isDestroyed()) return;
    const nx = Math.round(Number(x)), ny = Math.round(Number(y));
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      // A chat box that was moved by hand keeps its distance from the logo.
      stopGlide();
      const { x: ox, y: oy } = logo, pin = askBox.pin;
      if (pin && ask && !ask.isDestroyed() && ask.isVisible()) keepAskBox({ ...askBox, pin: { x: pin.x + nx - ox, y: pin.y + ny - oy } });
      logo = { x: nx, y: ny }; keepSpot();
      bubble.setBounds({ ...logo, width: BUBBLE, height: BUBBLE });
      if (logoTimer) clearTimeout(logoTimer);
      logoTimer = setTimeout(() => saveSettings({ logoPos: logo, logoSpot: spot }), 500); // once it has stopped moving
    }
    if (ask && !ask.isDestroyed() && ask.isVisible()) placeAsk(); // the Ask window follows the bubble
  });
  ipcMain.on("ns:bubble-click", () => toggleAsk());
  ipcMain.on("ns:ask-toggle", () => toggleAsk());
  ipcMain.on("ns:ask-hide", () => hideAsk());
  ipcMain.on("ns:theme", (_e, theme: unknown) => { if (isMac && win && !win.isDestroyed()) win.setBackgroundColor(theme === "light" ? "#f5f3ee" : "#000000"); });
  ipcMain.on("ns:main-open", (e) => { e.returnValue = mainOpen(); });
  ipcMain.on("ns:main-visible", (e) => { e.returnValue = !!win && !win.isDestroyed() && win.isVisible(); });
  // The chat box. The page asks for its place when it is ready, says where the box is, and what was changed by hand.
  ipcMain.on("ns:ask-ready", () => placeAsk());
  ipcMain.on("ns:ask-card", (_e, r: typeof askCard, held: unknown) => {
    if (![r?.x, r?.y, r?.width, r?.height].every(Number.isFinite)) return;
    askCard = r; askHeld = !!held;
    if (ask && !ask.isDestroyed() && ask.isVisible()) watchAskMouse();
  });
  ipcMain.on("ns:ask-keep", (_e, box: AskBox) => { if (box && typeof box === "object") keepAskBox(box); });
  ipcMain.on("ns:ask-display", (_e, box: AskBox, at: Electron.Point) => { // dragged onto another display
    if (![at?.x, at?.y].every(Number.isFinite)) return;
    keepAskBox(box); placeAsk(at);
  });
  ipcMain.on("ns:open-main", (_e, name: unknown) => { if (name) openMain(name); else { hideAsk(); showWindow(); } });
  ipcMain.on("ns:popped-out", () => finishHide());
  ipcMain.on("ns:win-close", () => hideWindow());
  ipcMain.on("ns:win-min", () => hideWindow());
  ipcMain.on("ns:win-max", () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on("ns:bubble-command", () => showAsk());
  ipcMain.on("ns:notch-geometry", (e) => { e.returnValue = notchGeometry(); });
  // Settings: choose a folder for local sources or the encrypted knowledge copy.
  ipcMain.handle("ns:pick-folder", async () => {
    const parent = win && !win.isDestroyed() ? win : undefined;
    const r = parent ? await dialog.showOpenDialog(parent, { properties: ["openDirectory", "createDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  ipcMain.on("ns:notch-expand", () => setNotchExpanded(true));
  ipcMain.on("ns:notch-collapse", () => setNotchExpanded(false));
  ipcMain.on("ns:notch-open-main", (_e, name: unknown) => { setNotchExpanded(false); openMain(name); });
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.setAppUserModelId("com.northstar.app");

  app.whenReady().then(() => {
    askBox = getSettings().askBox ?? {};
    registerIpc();
    starship.register({
      getWindow: () => win,
      openScreen: openMain,
      mcpPath: join(__dirname, "dashboard-mcp.js"),
      enginePath: join(__dirname, "ai-engine.js"),
      envFile: join(__dirname, "../../../.env"),
      appRoot: APP_ROOT,
    });
    createAppMenu();
    createWindow();
    placeLogo();
    if (getSettings().floatingLogo) createBubble();
    if (isMac) { const stop = watchFront((w) => { front = w; follow(); }); app.on("will-quit", stop); }
    createNotch();
    createTray();
    // Resolution change, lid closed, external display plugged in: the cutout may have moved or gone.
    const refreshNotch = () => {
      hwNotch = readHwNotch();
      if (!notch || notch.isDestroyed()) return;
      notch.setBounds(notchBounds(notchExpanded));
      sendNotchGeometry();
      follow();
    };
    screen.on("display-metrics-changed", refreshNotch);
    screen.on("display-added", refreshNotch);
    screen.on("display-removed", refreshNotch);
    registerAskShortcut(getSettings().askShortcut);
    globalShortcut.register("Control+Shift+D", () => send("ns:draft"));
    registerQuickActions({ toAsk, rendererUrl, preload: join(__dirname, "../preload/index.js") });
  });

  app.on("before-quit", () => { quitting = true; });
  app.on("activate", showWindow);
  // Keep running in the tray when all windows are closed.
  app.on("window-all-closed", () => { /* stay alive in tray */ });
  app.on("will-quit", () => { globalShortcut.unregisterAll(); });
}
