// AI accounts: which AI Northstar runs on. The person connects plans (Claude and Grok through their CLIs, ChatGPT through
// OpenAI's sign-in) and their own API keys in Settings > AI accounts, and picks one. binary() is what the features call in
// place of `claude`: Claude Code itself for the Claude plan, the engine (engine.js) for everything else. See README.md.
const { app, safeStorage, shell } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEYS = {                                              // API keys, by gateway name
  openai: { label: 'OpenAI API key', from: 'OpenAI', check: '/v1/models' },
  anthropic: { label: 'Claude API key', from: 'Anthropic', check: '/v1/models?limit=100' },
  xai: { label: 'xAI API key', from: 'xAI', check: '/v1/models' },
  openrouter: { label: 'OpenRouter key', from: 'OpenRouter', check: '/api/v1/key' },
};
const ACCOUNTS = ['chatgpt', 'key:openai', 'claude', 'key:anthropic', 'grok', 'key:xai'];       // can run Northstar
const PLANS = { claude: 'Your Claude plan', grok: 'Your Grok plan', chatgpt: 'Your ChatGPT plan' };
const labelOf = (id) => PLANS[id] || `Your ${KEYS[id.slice(4)].label}`;

// The models worth offering, newest first. Snapshots and models for sound or pictures are left out.
function catalogFrom(name, data) {
  if (name === 'chatgpt') return (data.models || []).filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, label: m.display_name || m.slug }));
  const all = (data.data || []).map((m) => ({ id: String(m.id), label: m.display_name || String(m.id) }));
  if (name === 'anthropic') return all;
  const newest = (a, b) => b.id.localeCompare(a.id, undefined, { numeric: true });
  if (name === 'openai') return all.filter((m) => /^gpt-\d/.test(m.id) && !/audio|realtime|image|transcribe|tts|search|instruct|embed|\d{4}-\d{2}-\d{2}/.test(m.id)).sort(newest);
  return all.filter((m) => /^grok-\d/.test(m.id) && !/image|imagine|video|voice|multi-agent/.test(m.id)).sort(newest);
}
// What is used when the person leaves a model on Automatic. '' lets the CLI or the feature decide.
function automatic(id, catalog) {
  if (id === 'key:anthropic' || id === 'claude') return { smart: '', fast: '' };
  const ids = catalog.map((m) => m.id);
  const small = /luna|mini|nano|fast|lite|non-reasoning/;
  if (id === 'grok') return { smart: '', fast: ids.find((m) => small.test(m)) || '' };
  const usual = id === 'key:xai' ? ['grok-4.7', 'grok-4.3'] : ['gpt-6.1-sol', 'gpt-6-luna'];
  const smart = ids.find((m) => /-sol$/.test(m)) || ids.find((m) => !small.test(m)) || ids[0] || usual[0];
  return { smart, fast: ids.find((m) => small.test(m)) || (ids.includes(usual[1]) ? usual[1] : ids.length ? smart : usual[1]) };
}

function create({ readJson, writeJson, broadcast, claudeBinary, claudeStatus, claudeLogin, enginePath, appRoot }) {
  const file = (...p) => path.join(app.getPath('userData'), 'ai', ...p);
  const testHost = !app.isPackaged && process.env.NORTHSTAR_AI_TEST_HOST;          // a stand-in for every provider
  const load = () => ({ active: 'claude', models: {}, hints: {}, catalogs: {}, ...readJson(file('state.json'), {}) });
  const save = (patch) => { writeJson(file('state.json'), { ...load(), ...patch }); publish(); };

  // ---------- secrets, encrypted with the system keychain ----------
  const vault = {
    get(name) {
      const sealed = readJson(file('vault.json'), {})[name];
      try { return sealed ? JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64'))) : null; } catch { return null; }     // the keychain changed
    },
    set(name, value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store keys safely right now.');
      const all = readJson(file('vault.json'), {});
      if (value === null) delete all[name]; else all[name] = safeStorage.encryptString(JSON.stringify(value)).toString('base64');
      writeJson(file('vault.json'), all);
    },
  };
  const chatgpt = require('./chatgpt').create({ vault, openExternal: (url) => shell.openExternal(url), changed: () => { publish(); }, ...(testHost ? { base: testHost } : {}) });
  const gateway = require('./gateway').create({ test: testHost, secretFor: async (name) => {
    if (name === 'chatgpt') return chatgpt.accessToken();
    const key = vault.get(`key:${name}`);
    if (!key) throw Object.assign(new Error(`There is no ${KEYS[name].label} in Northstar. Add it in Settings > AI accounts.`), { status: 401 });
    return key;
  } });
  let open = null;                                          // { url, token } while the gateway runs

  // ---------- the Grok CLI ----------
  const grokHome = () => process.env.GROK_HOME || path.join(os.homedir(), '.grok');
  const grokBinary = () => [path.join(grokHome(), 'bin/grok'), path.join(os.homedir(), '.local/bin/grok'), '/opt/homebrew/bin/grok', '/usr/local/bin/grok'].find((c) => fs.existsSync(c)) || null;
  // Its own file says whether someone is signed in; `grok models` gets it wrong. Only the email is taken from it.
  function grokLogin() {
    for (const login of Object.values(readJson(path.join(grokHome(), 'auth.json'), {}))) {
      if (login && typeof login === 'object' && (login.refresh_token || (login.key && Date.parse(login.expires_at) > Date.now()))) return { email: String(login.email || '') };
    }
    return null;
  }
  const grokModels = () => new Promise((resolve) => {
    execFile(grokBinary(), ['models'], { timeout: 20000 }, (_e, out) => resolve([...String(out).matchAll(/^\s+[*-]\s+(\S+)/gm)].map((m) => ({ id: m[1], label: m[1] }))));
  });
  async function grokSignIn() {
    const bin = grokBinary();
    if (!bin) throw new Error('The Grok CLI is not installed yet.');
    if (process.platform !== 'darwin') throw new Error('Open a terminal, run "grok login", then press Check again.');
    const script = path.join(app.getPath('temp'), 'northstar-connect-grok.command');
    fs.writeFileSync(script, `#!/bin/bash\nclear\necho "Connecting Northstar to your Grok account..."\necho\n"${bin}" login\necho\necho "Done. You can close this window and go back to Northstar."\n`, { mode: 0o755 });
    const error = await shell.openPath(script);
    if (error) throw new Error(error);
  }

  // ---------- what the engine and the local services read ----------
  function ready(id) {
    if (id === 'claude') return !!claudeBinary();
    if (id === 'grok') return !!grokBinary() && !!grokLogin();
    if (id === 'chatgpt') return chatgpt.status().connected;
    return !!load().hints[id.slice(4)];
  }
  function modelsOf(id, s = load()) {
    const auto = automatic(id, s.catalogs[id] || []), own = s.models[id] || {};
    return { smart: own.smart || auto.smart, fast: own.fast || auto.fast };
  }
  const start = () => file('northstar-ai');
  function publish() {
    const s = load();
    const accounts = {};
    for (const id of ACCOUNTS) {
      accounts[id] = { label: labelOf(id), ready: ready(id), models: modelsOf(id, s), ...(id === 'claude' ? { bin: claudeBinary() } : id === 'grok' ? { bin: grokBinary() } : { upstream: id.replace('key:', '') }) };
    }
    writeJson(file('engine.json'), { active: s.active, gateway: open, accounts, openrouter: !!s.hints.openrouter });      // written for this person only (0600)
    broadcast('ai:changed', null);
  }
  function install() {
    const q = (v) => `'${v.replace(/'/g, `'\\''`)}'`;
    fs.mkdirSync(file(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(start(), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(enginePath)} ${q(file('engine.json'))} "$@"\n`, { mode: 0o755 });
    // The local services find the engine through this pointer, next to their own AI settings.
    try { writeJson(path.join(process.env.NORTHSTAR_AI_SETTINGS ? path.dirname(process.env.NORTHSTAR_AI_SETTINGS) : path.join(appRoot, '.northstar'), 'engine.json'), { bin: start(), state: file('engine.json') }); } catch { /* a packaged app has no services folder */ }
  }

  // ---------- models, and adding a key ----------
  async function refreshModels(id) {
    let list = [];
    if (id === 'grok') list = await grokModels();
    else if (id === 'chatgpt') list = catalogFrom('chatgpt', await gateway.get('chatgpt', '/v1/models', await chatgpt.accessToken()));
    else if (id !== 'claude') { const name = id.slice(4); list = catalogFrom(name, await gateway.get(name, KEYS[name].check, vault.get(id))); }
    if (list.length) save({ catalogs: { ...load().catalogs, [id]: list } });
    return list;
  }
  async function saveKey(name, value) {
    const kind = Object.hasOwn(KEYS, name) && KEYS[name];
    if (!kind) throw new Error('Unknown provider.');
    const key = String(value || '').trim();
    if (!/^[\x21-\x7e]{16,500}$/.test(key)) throw new Error('That does not look like an API key. Copy the whole key and paste it again.');
    let list = [];
    try { const data = await gateway.get(name, kind.check, key); if (name !== 'openrouter') list = catalogFrom(name, data); } catch (err) {
      if (err.status === 401 || err.status === 400) throw new Error(`${kind.from} did not accept that key. Check that it is complete and still active.`);
      if (err.status !== 403) throw new Error(`${kind.from} could not be reached to check the key. Try again in a moment.`);
      // 403: a real key that may not list models. It can still answer requests.
    }
    vault.set(`key:${name}`, key);
    const s = load();
    save({ hints: { ...s.hints, [name]: key.slice(-4) }, catalogs: { ...s.catalogs, ...(list.length ? { [`key:${name}`]: list } : {}) } });
    settle();
  }
  // Keeps the chosen account one that works: when it is disconnected, the first connected one takes over.
  function settle() {
    const s = load();
    if (!ready(s.active)) save({ active: ACCOUNTS.find(ready) || 'claude' }); else publish();
  }

  async function status() {
    const s = load();
    const c = await claudeStatus();
    const grok = grokLogin(), gpt = chatgpt.status();
    const detail = {
      claude: { installed: c.installed, connected: c.loggedIn, wrongKind: c.wrongKind, who: c.email, plan: c.plan },
      grok: { installed: !!grokBinary(), connected: !!grokBinary() && !!grok, who: grok ? grok.email : '' },
      chatgpt: { installed: true, connected: gpt.connected, who: gpt.email, busy: gpt.busy },
    };
    const accounts = {};
    for (const id of ACCOUNTS) {
      const own = s.models[id] || {}, auto = automatic(id, s.catalogs[id] || []);
      accounts[id] = { label: labelOf(id), ...(detail[id] || { connected: ready(id), hint: s.hints[id.slice(4)] || '' }), catalog: s.catalogs[id] || [], models: { smart: own.smart || '', fast: own.fast || '' }, automatic: auto };
    }
    return { active: s.active, accounts, openrouter: { connected: !!s.hints.openrouter, hint: s.hints.openrouter || '' } };
  }

  function register(handle) {
    handle('ai:status', status);
    handle('ai:use', (id) => {
      if (!ACCOUNTS.includes(id) || !ready(id)) throw new Error('Connect that account first.');
      save({ active: id });
      if (!load().catalogs[id]) refreshModels(id).catch(() => { /* the automatic models still work */ });
      return true;
    });
    handle('ai:connect', async (id) => {
      if (id === 'claude') await claudeLogin();
      else if (id === 'grok') await grokSignIn();
      else { await chatgpt.signIn(); await refreshModels('chatgpt').catch(() => { /* shown later */ }); }
      return true;
    });
    handle('ai:cancel', () => chatgpt.cancel());
    handle('ai:signOut', async () => { const note = await chatgpt.signOut(); settle(); return note; });
    handle('ai:saveKey', saveKey);
    handle('ai:removeKey', (name) => {
      if (!Object.hasOwn(KEYS, name)) throw new Error('Unknown provider.');
      vault.set(`key:${name}`, null);
      const { hints, catalogs } = load();
      delete hints[name]; delete catalogs[`key:${name}`];
      save({ hints, catalogs });
      settle();
      return true;
    });
    handle('ai:setModel', (id, tier, model) => {
      const s = load();
      if (!ACCOUNTS.includes(id) || !['smart', 'fast'].includes(tier)) throw new Error('Unknown model.');
      if (model && !(s.catalogs[id] || []).some((m) => m.id === model)) throw new Error('Unknown model.');
      save({ models: { ...s.models, [id]: { ...s.models[id], [tier]: String(model || '') } } });
      return true;
    });
    handle('ai:recheck', () => { settle(); return true; });
    install();
    publish();
    gateway.listen().then((g) => { open = g; publish(); }, (err) => console.error('[ai] the gateway could not start:', err));
    app.on('will-quit', () => { open = null; publish(); gateway.close(); });
  }

  return {
    register,
    active: () => load().active,
    /** The command to run AI requests with, or null when the chosen account is not connected. */
    binary: () => { const id = load().active; return id === 'claude' ? claudeBinary() : ready(id) ? start() : null; },
  };
}

module.exports = { create, catalogFrom, automatic };
