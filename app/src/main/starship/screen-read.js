// screen-read.js - what the owner is looking at, for the Northstar assistant's screen_read tool
// (dashboard-agent.js). macOS only. It never opens, clicks or types anything:
//  1. the front window that is not Northstar's (Quick Ask and the Northstar window are skipped), from
//     the window list, which macOS keeps in front-to-back order;
//  2. a screenshot of just that window (needs the Screen Recording permission), made small enough for the model;
//  3. for a web browser, the tab's address and title (AppleScript; macOS asks once to let Northstar
//     control the browser) and the page text: from the tab itself when the browser allows
//     JavaScript from Apple Events, else a plain background download of the address (pages behind
//     a sign-in only show in the screenshot).
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const run = (cmd, args, ms = 6000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: ms, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) reject(new Error(String(stderr || err.message).trim().slice(0, 300)));
    else resolve(String(stdout));
  });
});

// Front-to-back on-screen windows (kCGWindowListOptionOnScreenOnly | ExcludeDesktopElements = 17).
const WINDOW_LIST = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation');
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0));
const out = [];
for (let i = 0; i < list.count && out.length < 60; i++) {
  const w = list.objectAtIndex(i);
  const g = (k) => { const v = w.objectForKey(k); return (v && !v.isNil()) ? ObjC.unwrap(v) : null; };
  const b = w.objectForKey('kCGWindowBounds');
  out.push({ id: g('kCGWindowNumber'), pid: g('kCGWindowOwnerPID'), app: g('kCGWindowOwnerName') || '', title: g('kCGWindowName') || '',
    layer: g('kCGWindowLayer'), alpha: g('kCGWindowAlpha'), w: ObjC.unwrap(b.objectForKey('Width')), h: ObjC.unwrap(b.objectForKey('Height')) });
}
JSON.stringify(out);`;

const SKIP_APPS = new Set(['Window Server', 'Dock', 'Control Center', 'SystemUIServer', 'Notification Center',
  'Wallpaper', 'Screenshot', 'screencaptureui', 'Spotlight', 'TextInputMenuAgent', 'Northstar', 'Electron']);

async function frontWindow() {
  const wins = JSON.parse(await run('osascript', ['-l', 'JavaScript', '-e', WINDOW_LIST]));
  return wins.find((w) => w.layer === 0 && w.alpha > 0 && w.w >= 300 && w.h >= 200
    && w.pid !== process.pid && !SKIP_APPS.has(w.app)) || null;
}

// Browsers that answer AppleScript for their front tab.
const CHROMIUM = ['Google Chrome', 'Google Chrome Canary', 'Brave Browser', 'Microsoft Edge', 'Chromium', 'Arc', 'Vivaldi', 'Opera'];
const isBrowser = (app) => CHROMIUM.includes(app) || app === 'Safari';

async function browserTab(app) {
  const script = app === 'Safari'
    ? 'tell application "Safari" to get {URL, name} of front document'
    : `tell application "${app}" to get {URL, title} of active tab of front window`;
  const out = (await run('osascript', ['-e', script])).trim();
  const i = out.indexOf(', ');
  return { url: i >= 0 ? out.slice(0, i) : out, title: i >= 0 ? out.slice(i + 2) : '' };
}

async function tabText(app) {
  const js = 'document.body ? document.body.innerText : ""';
  const script = app === 'Safari'
    ? `tell application "Safari" to do JavaScript "${js}" in front document`
    : `tell application "${app}" to execute active tab of front window javascript "${js.replace(/"/g, '\\"')}"`;
  return (await run('osascript', ['-e', script], 5000)).trim();
}

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

async function download(url) {
  if (!/^https?:\/\//i.test(url)) return '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Northstar' } });
    if (!res.ok) return '';
    return htmlToText(await res.text());
  } catch { return ''; } finally { clearTimeout(timer); }
}

async function screenshot(id) {
  const file = path.join(os.tmpdir(), `northstar-screen-${process.pid}-${Date.now()}.jpg`);
  try {
    await run('screencapture', ['-x', '-o', `-l${id}`, '-t', 'jpg', file], 8000);
    await run('sips', ['-Z', '1600', file], 8000).catch(() => {});          // small enough for the model
    const data = fs.readFileSync(file);
    return data.length > 2000 ? data.toString('base64') : '';
  } finally { fs.rm(file, { force: true }, () => {}); }
}

// -> { text, image? } for the tool. canCapture: whether Northstar has Screen Recording.
async function readScreen({ canCapture = true } = {}) {
  if (process.platform !== 'darwin') return { text: 'Reading the screen only works on a Mac.' };
  const win = await frontWindow();
  if (!win) return { text: 'There is no window open behind Northstar right now: nothing on the screen to read.' };
  const lines = [`Front app: ${win.app}${win.title ? `\nWindow: ${win.title}` : ''}`];
  if (isBrowser(win.app)) {
    let tab = null;
    try { tab = await browserTab(win.app); } catch (err) {
      lines.push(`Could not read the browser tab (${err.message}). If macOS asked whether Northstar may control ${win.app}, allow it in System Settings > Privacy & Security > Automation.`);
    }
    if (tab) {
      lines.push(`Tab: ${tab.title}\nAddress: ${tab.url}`);
      let text = '';
      let from = '';
      try { text = await tabText(win.app); from = 'the open tab'; } catch { /* JavaScript from Apple Events is off */ }
      if (!text) { text = await download(tab.url); from = 'a background download of the address (it may differ from what they see if the page needs a sign-in)'; }
      lines.push(text ? `Page text, from ${from}:\n${text.slice(0, 14000)}` : 'The page text could not be read (it likely needs a sign-in); use the screenshot.');
    }
  }
  let image = '';
  if (!canCapture) {
    lines.push('No screenshot: Northstar does not have Screen Recording permission. Tell the owner to turn it on in System Settings > Privacy & Security > Screen Recording, then ask again.');
  } else {
    try { image = await screenshot(win.id); } catch (err) { lines.push(`The screenshot failed: ${err.message}`); }
    if (image) lines.push('A screenshot of that window is attached.');
  }
  return image ? { text: lines.join('\n\n'), image: { data: image, mimeType: 'image/jpeg' } } : { text: lines.join('\n\n') };
}

module.exports = { readScreen, frontWindow };
