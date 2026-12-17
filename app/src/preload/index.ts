// Bridge between Electron main and the renderer. The "Shell" sub-agent owns this file.
import { contextBridge, ipcRenderer } from "electron";
import type { QuickMessage } from "../main/quick";
import type { AskPlace } from "../renderer/src/askPlace";
import { agents } from "./agents";
import { call, starship } from "./starship";
import type { AppSettings, Permission } from "../main/settings";

type General = AppSettings & { openAtLogin: boolean; version: string };
type Permissions = Record<Permission, boolean> & { appName: string };

const api = {
  platform: process.platform,
  // The main window is created hidden: its pages start loading (and scanning) only once it is shown.
  mainVisible: (): boolean => ipcRenderer.sendSync("ns:main-visible"),
  onMainShown: (cb: () => void) => { ipcRenderer.on("ns:main-shown", cb); return () => { ipcRenderer.removeListener("ns:main-shown", cb); }; },
  // macOS full screen hides the window buttons
  onFullScreen: (cb: (on: boolean) => void) => {
    const h = (_e: unknown, on: boolean) => cb(on);
    ipcRenderer.on("ns:full-screen", h); return () => ipcRenderer.removeListener("ns:full-screen", h);
  },
  onCommandBar: (cb: () => void) => { ipcRenderer.on("ns:command-bar", cb); return () => ipcRenderer.removeListener("ns:command-bar", cb); },
  onDraftHotkey: (cb: () => void) => { ipcRenderer.on("ns:draft", cb); return () => ipcRenderer.removeListener("ns:draft", cb); },
  setBadge: (n: number) => ipcRenderer.send("ns:badge", n),
  notify: (title: string, body: string) => ipcRenderer.send("ns:notify", { title, body }),
  openExternal: (url: string) => ipcRenderer.send("ns:open", url),
  onPopIn: (cb: (o: { x: number; y: number }) => void) => {
    const h = (_e: unknown, o: { x: number; y: number }) => cb(o);
    ipcRenderer.on("ns:pop-in", h); return () => ipcRenderer.removeListener("ns:pop-in", h);
  },
  onPopOut: (cb: (o: { x: number; y: number }) => void) => {
    const h = (_e: unknown, o: { x: number; y: number }) => cb(o);
    ipcRenderer.on("ns:pop-out", h); return () => ipcRenderer.removeListener("ns:pop-out", h);
  },
  poppedOut: () => ipcRenderer.send("ns:popped-out"),
  // The window's own background, seen for a moment while it opens or resizes
  setTheme: (theme: "dark" | "light") => ipcRenderer.send("ns:theme", theme),
  winClose: () => ipcRenderer.send("ns:win-close"),
  winMin: () => ipcRenderer.send("ns:win-min"),
  winMax: () => ipcRenderer.send("ns:win-max"),
  // Floating bubble
  bubbleMove: (x: number, y: number) => ipcRenderer.send("ns:bubble-move", x, y),
  bubbleClick: () => ipcRenderer.send("ns:bubble-click"),
  bubbleCommand: () => ipcRenderer.send("ns:bubble-command"),
  // Ask window (small text window under the bubble)
  askToggle: () => ipcRenderer.send("ns:ask-toggle"),
  askHide: () => ipcRenderer.send("ns:ask-hide"),
  /** The chat box is drawn inside a see-through window: where it belongs comes from the app, where it is goes back. */
  onAskPlace: (cb: (p: AskPlace) => void) => { const h = (_e: unknown, p: AskPlace) => cb(p); ipcRenderer.on("ns:ask-place", h); ipcRenderer.send("ns:ask-ready"); return () => { ipcRenderer.removeListener("ns:ask-place", h); }; },
  askCard: (r: { x: number; y: number; width: number; height: number }, held: boolean) => ipcRenderer.send("ns:ask-card", r, held),
  askKeep: (box: AskPlace["box"]) => ipcRenderer.send("ns:ask-keep", box),
  askDisplay: (box: AskPlace["box"], at: { x: number; y: number }) => ipcRenderer.send("ns:ask-display", box, at),
  onAskShown: (cb: () => void) => { ipcRenderer.on("ns:ask-shown", cb); return () => ipcRenderer.removeListener("ns:ask-shown", cb); },
  onAskBlur: (cb: () => void) => { ipcRenderer.on("ns:ask-blur", cb); return () => ipcRenderer.removeListener("ns:ask-blur", cb); },
  // Whether the main window is open (shown and not minimized)
  mainOpen: (): boolean => ipcRenderer.sendSync("ns:main-open"),
  onMainOpen: (cb: (open: boolean) => void) => { const h = (_e: unknown, o: boolean) => cb(o); ipcRenderer.on("ns:main-open", h); return () => { ipcRenderer.removeListener("ns:main-open", h); }; },
  // Maximize: open the main window on a given screen
  openMain: (screen?: string) => ipcRenderer.send("ns:open-main", screen),
  // Camera notch widget
  notchExpand: () => ipcRenderer.send("ns:notch-expand"),
  notchCollapse: () => ipcRenderer.send("ns:notch-collapse"),
  notchOpenMain: (screen: string) => ipcRenderer.send("ns:notch-open-main", screen),
  // Collapsed size, and whether the widget sits behind a real MacBook camera notch
  notchGeometry: (): { hardware: boolean; width: number; height: number } => ipcRenderer.sendSync("ns:notch-geometry"),
  onNotchGeometry: (cb: (g: { hardware: boolean; width: number; height: number }) => void) => {
    const h = (_e: unknown, g: { hardware: boolean; width: number; height: number }) => cb(g);
    ipcRenderer.on("ns:notch-geometry", h); return () => ipcRenderer.removeListener("ns:notch-geometry", h);
  },
  // Quick actions (Summarize results, Take Over) shown in the Ask window
  onQuick: (cb: (msg: QuickMessage) => void) => {
    const h = (_e: unknown, m: QuickMessage) => cb(m);
    ipcRenderer.on("ns:quick", h); return () => ipcRenderer.removeListener("ns:quick", h);
  },
  // Hidden dictation window: main says start/stop, the window answers with the recording
  onDictation: (cb: (cmd: "start" | "stop") => void) => {
    const h = (_e: unknown, c: "start" | "stop") => cb(c);
    ipcRenderer.on("ns:dictation", h); return () => ipcRenderer.removeListener("ns:dictation", h);
  },
  // Settings > General and Mac permissions
  settings: {
    get: (): Promise<General> => call("ns:settings-get"),
    set: (patch: Partial<Pick<General, "askShortcut" | "floatingLogo" | "openAtLogin" | "askBox">>): Promise<General> => call("ns:settings-set", patch),
  },
  permissions: {
    status: (): Promise<Permissions | null> => call("ns:permissions"),
    request: (kind: Permission): Promise<Permissions | null> => call("ns:permission-request", kind),
    reveal: () => { void call("ns:reveal-app"); },
  },
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("ns:pick-folder"),
  dictationResult: (r: { audio?: string; mime?: string; error?: string }) => ipcRenderer.send("ns:dictation-result", r),
  onNavigate: (cb: (screen: string) => void) => {
    const h = (_e: unknown, s: string) => cb(s);
    ipcRenderer.on("ns:navigate", h); return () => ipcRenderer.removeListener("ns:navigate", h);
  },
};

contextBridge.exposeInMainWorld("northstar", api);
contextBridge.exposeInMainWorld("starship", starship);
contextBridge.exposeInMainWorld("agents", agents);
export type NorthstarBridge = typeof api;
