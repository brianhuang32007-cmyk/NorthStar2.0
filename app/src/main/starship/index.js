// The Starship workflows (Calendar, Inbox, Dashboard, Plan, Search), ported from Orbit into Northstar.
// register() wires every backend to the pages: each handler answers { ok, data } or { ok: false, error }, and
// src/preload/starship.ts exposes them as window.starship. See README.md in this folder.
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const NOTES_URL = 'http://127.0.0.1:7701/knowledge';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;                       // never leaves a half-written file behind
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Claude Code on the person's own Claude plan. Northstar never sees or stores that login.
function claudeBinary() {
  const home = os.homedir();
  return [path.join(home, '.local/bin/claude'), path.join(home, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find((c) => fs.existsSync(c)) || null;
}

// Whether Claude Code is there and logged in with a Claude plan (not an API key).
function claudeStatus() {
  const bin = claudeBinary();
  if (!bin) return Promise.resolve({ installed: false, loggedIn: false, wrongKind: false, plan: '', email: '' });
  const env = { ...process.env };
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete env[key];
  return new Promise((resolve) => {
    require('child_process').execFile(bin, ['auth', 'status'], { env, timeout: 20000 }, (_err, stdout) => {
      let info = {};
      try { info = JSON.parse(String(stdout)); } catch { /* not logged in */ }
      const onPlan = info.authMethod === 'claude.ai';
      resolve({ installed: true, loggedIn: !!info.loggedIn && onPlan, wrongKind: !!info.loggedIn && !onPlan, plan: String(info.subscriptionType || ''), email: String(info.email || '') });
    });
  });
}
// Opens Terminal on Claude Code's own login, which sends the person to their browser.
async function claudeLogin() {
  const bin = claudeBinary();
  if (!bin) throw new Error('Claude Code is not installed yet.');
  if (process.platform !== 'darwin') throw new Error('Open a terminal, run "claude auth login", then press Check again.');
  const script = path.join(app.getPath('temp'), 'northstar-connect-claude.command');
  fs.writeFileSync(script, `#!/bin/bash\nclear\necho "Connecting Northstar to your Claude account..."\necho\nunset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN\n"${bin}" auth login --claudeai\necho\necho "Done. You can close this window and go back to Northstar."\n`, { mode: 0o755 });
  const error = await shell.openPath(script);
  if (error) throw new Error(error);
  return true;
}

// What the person wrote about themselves: the notes in Profile > Files, with the About you form (profile.md) first.
// Kept by the memory service; '' while it is not running.
async function profileText() {
  const get = async (url) => { const res = await fetch(url, { signal: AbortSignal.timeout(2500) }); return res.ok ? res.json() : null; };
  try {
    const names = ((await get(NOTES_URL)) || []).map((f) => String(f.name)).sort((a, b) => (b === 'profile.md') - (a === 'profile.md')).slice(0, 20);
    const files = await Promise.all(names.map((n) => get(`${NOTES_URL}/${encodeURIComponent(n)}`).catch(() => null)));
    return files.map((f) => String((f && f.content) || '').trim().slice(0, 3000)).filter(Boolean).join('\n\n');
  } catch { return ''; }
}

function register({ getWindow, openScreen, mcpPath, enginePath, envFile, appRoot }) {
  // Started from a terminal that runs Claude Code, these would make the claude command refuse to start.
  for (const key of Object.keys(process.env)) if (/^CLAUDE(CODE$|_CODE_)/.test(key)) delete process.env[key];

  const userFile = (...p) => path.join(app.getPath('userData'), 'starship', ...p);
  const broadcast = (channel, payload) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  };
  // Every handler is also callable from the main process, so features can use each other (the Dashboard sends mail
  // through gmail:send, for example).
  const handlers = new Map();
  const call = async (channel, ...args) => {
    const fn = handlers.get(channel);
    if (!fn) throw new Error(`${channel} is not available.`);
    return fn(...args);
  };
  const handle = (channel, fn) => {
    handlers.set(channel, fn);
    ipcMain.handle(channel, async (_event, ...args) => {
      try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err.message }; }
    });
  };
  // One feature that fails to load is logged and skipped; the rest still start.
  const feature = (name, start) => { try { start(); } catch (err) { console.error(`[starship:${name}] could not start:`, err); } };

  const google = require('./google').create({ userFile, readJson, writeJson, broadcast, envFile });
  handle('google:status', () => google.status());
  handle('google:connect', () => google.connectAll());
  handle('google:signOut', () => google.signOut());
  handle('claude:status', () => claudeStatus());
  handle('claude:login', () => claudeLogin());

  // The features ask for `claudeBinary` and get whatever runs the account chosen in Settings > AI accounts.
  const ai = require('../ai').create({ readJson, writeJson, broadcast, claudeBinary, claudeStatus, claudeLogin, enginePath, appRoot });
  feature('ai', () => ai.register(handle));
  const deps = { handle, call, broadcast, google, userFile, readJson, writeJson, claudeBinary: ai.binary, realClaude: claudeBinary, aiAccount: ai.active, dialog, shell, getWindow, openScreen, profileText, mcpPath, excludeDirs: [appRoot] };
  feature('gmail', () => require('./gmail').register(deps));
  feature('calendar', () => require('./calendar').register(deps));
  feature('saved', () => require('./saved').register(deps));
  feature('work', () => require('./work').register(deps));
  feature('search', () => require('./search').register(deps));
  feature('suggest', () => require('./suggest').register(deps));
  feature('agents', () => require('../agents').register(deps));      // the Agents tab
}

module.exports = { register };
