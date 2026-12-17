// Quick actions on global hotkeys (Windows, macOS, Linux). The work happens in the actions service (:7703); this
// file captures the screen, reads the selection through the clipboard (restored afterwards) and pastes results.
//   Ctrl+Alt+S  Summarize what is on screen (or the selected text / a selected YouTube link)
//   Ctrl+Alt+P  Proofread the selected text in place
//   Ctrl+Alt+R  Magic Reply: draft a reply in your voice into the focused reply box (never sent)
//   Ctrl+Alt+V  Voice: start / stop dictation, the words are typed where the cursor is
//   Ctrl+Alt+T  Take Over: Sidekick finishes what you are doing on screen
//   Ctrl+Alt+Esc STOP every running Sidekick task
// The overnight pass also resumes here when the computer is idle and plugged in.
import { BrowserWindow, Notification, clipboard, desktopCapturer, globalShortcut, ipcMain, powerMonitor, screen, systemPreferences } from "electron";
import { join } from "path";

const ACTIONS = "http://127.0.0.1:7703";
const MEMORY = "http://127.0.0.1:7701";
const MAX_EDGE = 1600;

export const HOTKEYS = {
  summarize: "Control+Alt+S",
  proofread: "Control+Alt+P",
  reply: "Control+Alt+R",
  dictate: "Control+Alt+V",
  takeover: "Control+Alt+T",
  stop: "Control+Alt+Escape",
} as const;

/** A shortcut the way this computer writes it: ⌃⌥V on a Mac, Ctrl+Alt+V elsewhere. */
const keys = (accel: string) => process.platform === "darwin"
  ? accel.replace("Control+", "⌃").replace("Alt+", "⌥").replace("Escape", "⎋")
  : accel.replace("Control", "Ctrl").replace("Escape", "Esc");

export const TAKEOVER_INSTRUCTION =
  "Finish this for me. Look at the screen, work out the task I am in the middle of (a form, an application, an email, a document), and complete it using what you know about me. Stop and ask before anything that sends, submits, pays or deletes.";

export interface QuickDeps {
  /** Show the Ask window and hand it a quick-action message. */
  toAsk: (msg: QuickMessage) => void;
  rendererUrl: (hash: string) => string | null;
  preload: string;
}
export type QuickMessage =
  | { kind: "status"; title: string; text: string }
  | { kind: "result"; title: string; text: string }
  | { kind: "error"; title: string; text: string }
  | { kind: "run"; instruction: string; mode?: "desktop" | "browser" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function notify(title: string, body: string) {
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
}

async function post<T>(base: string, path: string, body: unknown, timeoutMs = 90_000): Promise<T> {
  const r = await fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `${path} failed (${r.status})`);
  return j;
}

/** PNG (base64) of the display under the mouse, long edge at most 1600 px. */
async function captureScreen(): Promise<string> {
  if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") === "denied") {
    throw new Error("Northstar needs Screen Recording permission (System Settings → Privacy & Security).");
  }
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const w = d.size.width * d.scaleFactor, h = d.size.height * d.scaleFactor;
  const k = Math.min(1, MAX_EDGE / Math.max(w, h));
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(w * k), height: Math.round(h * k) } });
  const src = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error("Could not capture the screen.");
  return src.thumbnail.toPNG().toString("base64");
}

// Electron 45's clipboard is the async, web-style API: items keep every format (text, HTML, images).
type SavedClipboard = Electron.ClipboardItem[];
async function saveClipboard(): Promise<SavedClipboard> {
  try {
    return await clipboard.read();
  } catch {
    return [];
  }
}
async function restoreClipboard(s: SavedClipboard) {
  try {
    if (s.length) await clipboard.write(s);
    else clipboard.clear();
  } catch { /* the user's clipboard could not be restored; nothing else to do */ }
}

/** The selected text in the frontmost app (via a copy shortcut), or "" when nothing is selected. Clipboard restored. */
async function copySelection(): Promise<string> {
  const saved = await saveClipboard();
  const marker = `northstar-${Date.now()}`;
  await clipboard.writeText(marker);
  try {
    await sleep(120); // let the user release the hotkey's modifier keys first
    await post(ACTIONS, "/quick/keys", { combo: "copy" }, 5000);
    for (let i = 0; i < 12; i++) {
      await sleep(40);
      const t = await clipboard.readText();
      if (t !== marker) return t;
    }
    return "";
  } finally {
    await restoreClipboard(saved);
  }
}

/** Put text where the cursor is (paste), then put the user's clipboard back. */
async function pasteText(text: string): Promise<void> {
  const saved = await saveClipboard();
  await clipboard.writeText(text);
  await sleep(60);
  try {
    await post(ACTIONS, "/quick/keys", { combo: "paste" }, 5000);
    await sleep(500);
  } finally {
    await restoreClipboard(saved);
  }
}

const YOUTUBE = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\/\S+$/i;

// ---------------------------------------------------------------- actions
let busy = false;
async function guard(label: string, fn: () => Promise<void>, onError: (msg: string) => void) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onError(/fetch failed|ECONNREFUSED/.test(msg) ? "The Northstar services are not running." : msg);
    console.warn(`[quick] ${label}:`, msg);
  } finally {
    busy = false;
  }
}

async function summarize(deps: QuickDeps) {
  await guard("summarize", async () => {
    const selection = (await copySelection()).trim();
    const image = await captureScreen();
    const url = YOUTUBE.test(selection) ? selection : undefined;
    deps.toAsk({ kind: "status", title: "Summarize", text: url ? "Reading the video transcript…" : "Reading what is on screen…" });
    const r = await post<{ summary: string }>(ACTIONS, "/quick/summarize", { image, text: url ? "" : selection, url });
    deps.toAsk({ kind: "result", title: "Summary", text: r.summary });
  }, (m) => deps.toAsk({ kind: "error", title: "Summarize", text: m }));
}

async function proofread() {
  await guard("proofread", async () => {
    const text = await copySelection();
    if (!text.trim()) { notify("Proofread", `Select some text first, then press ${keys(HOTKEYS.proofread)}.`); return; }
    const r = await post<{ text: string; changed: boolean }>(ACTIONS, "/quick/proofread", { text });
    if (!r.changed) { notify("Proofread", "Looks good. Nothing to fix."); return; }
    await pasteText(r.text);
  }, (m) => notify("Proofread", m));
}

async function magicReply() {
  await guard("reply", async () => {
    const image = await captureScreen();
    notify("Magic Reply", "Drafting your reply…");
    const r = await post<{ draft: string; note: string | null }>(ACTIONS, "/quick/reply", { image });
    if (!r.draft) throw new Error("No draft came back.");
    await pasteText(r.draft);
    notify("Magic Reply", r.note ? `Draft ready, not sent. ${r.note}` : "Draft ready. Read it, edit it, then send it yourself.");
  }, (m) => notify("Magic Reply", m));
}

// ---------------------------------------------------------------- dictation (hidden window records the mic)
let dictWin: BrowserWindow | null = null;
let recording = false;

function dictationWindow(deps: QuickDeps): BrowserWindow {
  if (dictWin && !dictWin.isDestroyed()) return dictWin;
  dictWin = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, width: 10, height: 10,
    webPreferences: { preload: deps.preload, sandbox: false, backgroundThrottling: false },
  });
  const url = deps.rendererUrl("#dictation");
  if (url) dictWin.loadURL(url);
  else dictWin.loadFile(join(__dirname, "../renderer/index.html"), { hash: "dictation" });
  dictWin.on("closed", () => { dictWin = null; recording = false; });
  return dictWin;
}

async function toggleDictation(deps: QuickDeps) {
  const w = dictationWindow(deps);
  const sendCmd = (cmd: "start" | "stop") => {
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", () => w.webContents.send("ns:dictation", cmd));
    else w.webContents.send("ns:dictation", cmd);
  };
  if (!recording) {
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("microphone") !== "granted") {
      const ok = await systemPreferences.askForMediaAccess("microphone").catch(() => false);
      if (!ok) { notify("Voice", "Northstar needs microphone access for dictation."); return; }
    }
    recording = true;
    sendCmd("start");
    notify("Listening…", `Speak, then press ${keys(HOTKEYS.dictate)} again to type it.`);
  } else {
    recording = false;
    sendCmd("stop");
  }
}

function onDictationResult() {
  ipcMain.on("ns:dictation-result", async (_e, payload: { audio?: string; mime?: string; error?: string }) => {
    recording = false;
    if (payload?.error || !payload?.audio) { notify("Voice", payload?.error ?? "No audio was recorded."); return; }
    await guard("dictate", async () => {
      const r = await post<{ text: string }>(ACTIONS, "/quick/transcribe", { audio: payload.audio, mime: payload.mime });
      if (!r.text) { notify("Voice", "I did not catch any words."); return; }
      await pasteText(r.text);
    }, (m) => notify("Voice", m));
  });
}

// ---------------------------------------------------------------- Sidekick: take over + STOP
export async function stopAll(): Promise<number> {
  try {
    const r = await post<{ stopped: string[] }>(ACTIONS, "/runs/stop-all", {}, 5000);
    notify("Stopped", r.stopped.length ? `Stopped ${r.stopped.length} Sidekick task${r.stopped.length > 1 ? "s" : ""}.` : "Nothing was running.");
    return r.stopped.length;
  } catch {
    notify("Stopped", "The actions service is not running.");
    return 0;
  }
}

// ---------------------------------------------------------------- overnight: resume while idle and plugged in
const IDLE_SECONDS = 10 * 60;
let lastIdleTry = 0;
function watchIdle() {
  setInterval(() => {
    if (powerMonitor.isOnBatteryPower()) return;
    if (powerMonitor.getSystemIdleTime() < IDLE_SECONDS) return;
    if (Date.now() - lastIdleTry < 20 * 60_000) return;
    lastIdleTry = Date.now();
    post(MEMORY, "/overnight/run", { reason: "idle" }, 5000).catch(() => { /* memory not running */ });
  }, 60_000);
}

export async function analyzeNow(): Promise<void> {
  try {
    const r = await post<{ started?: boolean }>(MEMORY, "/overnight/run", { reason: "manual" }, 5000);
    notify("Analyze now", r.started ? "Reading your chosen folders and preparing notes and morning cards." : "Already running.");
  } catch {
    notify("Analyze now", "The memory service is not running.");
  }
}

export function registerQuickActions(deps: QuickDeps): string[] {
  onDictationResult();
  watchIdle();
  const map: [string, () => void][] = [
    [HOTKEYS.summarize, () => void summarize(deps)],
    [HOTKEYS.proofread, () => void proofread()],
    [HOTKEYS.reply, () => void magicReply()],
    [HOTKEYS.dictate, () => void toggleDictation(deps)],
    [HOTKEYS.takeover, () => deps.toAsk({ kind: "run", instruction: TAKEOVER_INSTRUCTION, mode: "desktop" })],
    [HOTKEYS.stop, () => void stopAll()],
  ];
  const failed: string[] = [];
  for (const [accel, fn] of map) {
    try {
      if (!globalShortcut.register(accel, fn)) failed.push(accel);
    } catch {
      failed.push(accel);
    }
  }
  if (failed.length) console.warn("[quick] hotkeys already taken by another app:", failed.join(", "));
  return failed;
}
