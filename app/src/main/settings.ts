// App settings (Settings > General and Mac permissions), ported from Starship: the chat box shortcut, the floating logo,
// opening at login, and the macOS permissions only the person can grant. Stored in settings.json in the app's data folder.
import { app, desktopCapturer, shell, systemPreferences } from "electron";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export interface AppSettings {
  askShortcut: string;                       // Electron accelerator, e.g. "Control+Space"
  floatingLogo: boolean;
  logoSpot?: { x: number; y: number };          // the same on the window being used: 0 is its left or top edge, 1 the other
  logoPos: { x: number; y: number } | null;  // where the logo was dragged to
  askBox: AskBox;
}
/** The chat box, once the person has moved or resized it. `pin` is the middle of its top edge, so it stays put when Quick
 *  View makes it wider. Missing parts are automatic: under the logo, as tall as its content. */
export interface AskBox { pin?: { x: number; y: number }; chat?: { width: number; /** Missing while only the bar was made wider: as tall as its content. */ height?: number }; view?: { width: number; height: number } }
const DEFAULTS: AppSettings = { askShortcut: "Control+Space", floatingLogo: true, logoPos: null, askBox: {} };
const file = () => join(app.getPath("userData"), "settings.json");

export function getSettings(): AppSettings {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(file(), "utf8")) }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch };
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}

// ---------- open at login ----------
// A packaged app is an ordinary login item. Run from source on a Mac, the "app" macOS sees is Electron itself, so a small
// LaunchAgent starts Northstar and its services the way `npm run dev:all` does. It takes effect at the next login.
const AGENT = "com.northstar.login";
const agentFile = () => join(homedir(), "Library/LaunchAgents", `${AGENT}.plist`);
const fromSource = () => process.platform === "darwin" && !app.isPackaged;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const opensAtLogin = () => (fromSource() ? existsSync(agentFile()) : app.getLoginItemSettings().openAtLogin);
export function setOpenAtLogin(on: boolean, root: string) {
  if (!fromSource()) { app.setLoginItemSettings({ openAtLogin: on }); return; }
  if (!on) { rmSync(agentFile(), { force: true }); return; }
  const log = join(homedir(), "Library/Logs/Northstar-launcher.log");
  const command = `cd '${root.replace(/'/g, `'\\''`)}' && exec npm run dev:all`;
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
  writeFileSync(agentFile(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT}</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>-lc</string><string>${xml(command)}</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`);
}

// ---------- macOS permissions ----------
// Only the person can grant these, in System Settings. Northstar can check them, ask macOS to show its prompt, and open the right page.
const PANES = { fullDisk: "Privacy_AllFiles", screen: "Privacy_ScreenCapture", accessibility: "Privacy_Accessibility" } as const;
export type Permission = keyof typeof PANES;
const appPath = () => process.execPath.replace(/\/Contents\/MacOS\/.*$/, "");

export function permissions() {
  if (process.platform !== "darwin") return null;
  let fullDisk = false;
  try { closeSync(openSync(join(homedir(), "Library/Application Support/com.apple.TCC/TCC.db"), "r")); fullDisk = true; } catch { /* readable only with Full Disk Access */ }
  return { fullDisk, screen: systemPreferences.getMediaAccessStatus("screen") === "granted", accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    appName: appPath().split("/").pop()!.replace(/\.app$/, "") };
}
export async function requestPermission(kind: Permission) {
  if (!PANES[kind]) throw new Error("Unknown permission.");
  // Asking for screen sources makes macOS show its prompt and list the app.
  if (kind === "screen") await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
  if (kind === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
  await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PANES[kind]}`);
  return permissions();
}
export const revealApp = () => shell.showItemInFolder(appPath());
