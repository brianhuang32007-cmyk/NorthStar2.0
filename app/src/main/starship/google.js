// google.js - the Google account for Calendar, Inbox and Dashboard (main process).
// Sign-in is OAuth 2.0 for desktop apps: the system browser, PKCE and a one-time redirect to this Mac, so
// Northstar never sees the password. Each service asks for its own permission, only when it is connected.
// Tokens are encrypted with the system keychain (safeStorage) in the app's data folder.
// The OAuth client ("Desktop app") is the same one the inbox service uses: GOOGLE_CLIENT_ID and
// GOOGLE_CLIENT_SECRET in northstar-ui/.env. Adapted from the Starship world in Orbit.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const BASE_SCOPES = ['openid', 'email', 'profile'];
const SERVICES = {
  calendar: ['https://www.googleapis.com/auth/calendar'],                                                          // read and write events on every calendar
  gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],         // read mail, send what the owner approves
};

// KEY=value lines of an .env file (quotes allowed). Missing file: {}.
function readEnv(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  } catch { /* no .env */ }
  return out;
}

function create({ userFile, readJson, writeJson, broadcast, envFile }) {
  const electron = () => require('electron');
  const stateFile = () => userFile('google.json');
  let signingIn = false;
  let pending = null;              // { cancel() } while the browser sign-in is open
  let attempt = 0;                 // which sign-in attempt is the current one

  const loadState = () => readJson(stateFile(), {});
  const saveState = (state) => { writeJson(stateFile(), state); try { fs.chmodSync(stateFile(), 0o600); } catch { /* best effort */ } };
  const changed = () => broadcast('google:changed', status());

  function credentials() {
    const env = { ...readEnv(envFile), ...(process.env.GOOGLE_CLIENT_ID ? process.env : {}) };
    const clientId = String(env.GOOGLE_CLIENT_ID || '');
    return clientId.endsWith('.apps.googleusercontent.com') ? { clientId, clientSecret: String(env.GOOGLE_CLIENT_SECRET || '') } : null;
  }

  function readTokens(state) {
    if (!state.tokens) return null;
    try { return JSON.parse(electron().safeStorage.decryptString(Buffer.from(state.tokens, 'base64'))); } catch { return null; }   // keychain changed
  }
  function writeTokens(state, tokens) {
    const { safeStorage } = electron();
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot encrypt the Google login right now.');
    state.tokens = safeStorage.encryptString(JSON.stringify(tokens)).toString('base64');
  }

  function status() {
    const state = loadState();
    const signedIn = !!(state.tokens && state.profile);
    const granted = new Set(String(state.scopes || '').split(/\s+/).filter(Boolean));
    const services = {};
    for (const [name, scopes] of Object.entries(SERVICES)) {
      services[name] = { on: signedIn && !!(state.services && state.services[name]), granted: scopes.every((s) => granted.has(s)) };
    }
    return { configured: !!credentials(), signedIn, profile: signedIn ? state.profile : null, services, busy: { signIn: signingIn } };
  }

  // ----- OAuth -----------------------------------------------------------------------------
  const b64url = (buffer) => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  async function postForm(url, params) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    let data = {};
    try { data = JSON.parse(await res.text()); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(data.error_description || data.error || `Google replied ${res.status}`);
    return data;
  }

  // Opens the browser on Google's consent page and waits for the redirect back to this computer.
  function waitForCode(clientId, scopes, loginHint) {
    return new Promise((resolve, reject) => {
      const verifier = b64url(crypto.randomBytes(64));
      const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
      const stateParam = b64url(crypto.randomBytes(24));
      let redirectUri = '';
      let done = false;
      const finish = (err, value) => {
        if (done) return;
        done = true; clearTimeout(timeout); server.close();
        if (err) reject(err); else resolve(value);
      };
      pending = { cancel: () => finish(new Error('That sign-in was closed.')) };
      const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>Northstar</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#000;color:#fff;font:16px -apple-system,sans-serif">
<div style="text-align:center"><h1 style="font-size:26px;font-weight:500;margin:0 0 8px">${title}</h1><p style="color:#a5a5ad;margin:0">${text}</p></div>`;
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/') { res.writeHead(404).end(); return; }
        const ok = url.searchParams.get('state') === stateParam && url.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (ok) {
          res.end(page('Northstar is connected to Google', 'You can close this tab and go back to the app.'));
          finish(null, { code: url.searchParams.get('code'), verifier, redirectUri });
        } else {
          res.end(page('Sign-in was not completed', 'Go back to Northstar and try again.'));
          finish(new Error(url.searchParams.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'Google did not complete the sign-in.'));
        }
      });
      const timeout = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), 5 * 60 * 1000);
      server.on('error', (err) => finish(err));
      server.listen(0, '127.0.0.1', () => {
        redirectUri = `http://127.0.0.1:${server.address().port}`;
        const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '),
          code_challenge: challenge, code_challenge_method: 'S256', state: stateParam, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' });
        if (loginHint) params.set('login_hint', loginHint);
        electron().shell.openExternal(`${AUTH_URL}?${params}`).catch((err) => finish(err));
      });
    });
  }

  // Signs in, or (when already signed in) asks for more permissions.
  async function signIn(extraScopes = []) {
    const creds = credentials();
    if (!creds) throw new Error('Google sign-in is not set up yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to northstar-ui/.env and restart Northstar.');
    if (pending) pending.cancel();   // an earlier attempt still waiting on a closed browser tab
    const run = ++attempt;
    signingIn = true; changed();
    try {
      const state = loadState();
      const previous = String(state.scopes || '').split(/\s+/).filter(Boolean);
      const scopes = [...new Set([...BASE_SCOPES, ...previous, ...extraScopes])];
      const { code, verifier, redirectUri } = await waitForCode(creds.clientId, scopes, state.profile && state.profile.email);
      const token = await postForm(TOKEN_URL, { code, client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier });
      const old = readTokens(state) || {};
      const tokens = { access: token.access_token, refresh: token.refresh_token || old.refresh || '', expires: Date.now() + (Number(token.expires_in) || 3600) * 1000 };
      if (!tokens.refresh) throw new Error('Google did not grant long-term access. Try signing in again.');
      const info = await (await fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${tokens.access}` } })).json();
      const profile = { sub: String(info.sub || ''), name: String(info.name || ''), givenName: String(info.given_name || ''), email: String(info.email || ''),
        picture: /^https:\/\//.test(info.picture || '') ? info.picture : '' };
      const samePerson = !state.profile || !state.profile.sub || state.profile.sub === profile.sub;
      const next = { scopes: token.scope || scopes.join(' '), profile, services: samePerson ? state.services || {} : {} };
      writeTokens(next, tokens);
      saveState(next);
      return status();
    } finally {
      if (run === attempt) { signingIn = false; pending = null; changed(); }   // a newer attempt owns the flag
    }
  }

  async function accessToken() {
    const tokens = readTokens(loadState());
    if (!tokens) throw new Error('Not signed in to Google.');
    if (tokens.expires - Date.now() > 90 * 1000) return tokens.access;
    const creds = credentials();
    if (!creds) throw new Error('Google sign-in is not set up.');
    let token;
    try {
      token = await postForm(TOKEN_URL, { client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: tokens.refresh, grant_type: 'refresh_token' });
    } catch (err) {
      if (/invalid_grant|expired|revoked/i.test(err.message)) {
        const state = loadState(); delete state.tokens; saveState(state); changed();
        throw new Error('Your Google sign-in expired. Connect Google again.');
      }
      throw err;
    }
    const state = loadState();
    writeTokens(state, { ...tokens, access: token.access_token, expires: Date.now() + (Number(token.expires_in) || 3600) * 1000 });
    saveState(state);
    return token.access_token;
  }

  // Hands back Google's reply whatever its status, so gmail.js and calendar.js can explain it.
  async function request(url, options = {}) {
    const token = await accessToken();
    return fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) } });
  }

  async function signOut() {
    const tokens = readTokens(loadState());
    if (tokens) { try { await postForm(REVOKE_URL, { token: tokens.refresh || tokens.access }); } catch { /* already revoked or offline */ } }
    saveState({});
    for (const name of Object.keys(SERVICES)) broadcast(`${name}:changed`, {});
    changed();
    return status();
  }

  async function setService(name, on) {
    if (!SERVICES[name]) throw new Error(`Unknown service: ${name}`);
    if (!status().signedIn) throw new Error('Sign in with Google first.');
    if (on && !status().services[name].granted) await signIn(SERVICES[name]);
    if (on && !status().services[name].granted) throw new Error('That permission was not granted.');
    const state = loadState();
    state.services = { ...(state.services || {}), [name]: !!on };
    saveState(state);
    changed();
    return status();
  }

  // Signs in when needed, with the service's permission on the same consent screen.
  async function connectService(name) {
    if (!SERVICES[name]) throw new Error(`Unknown service: ${name}`);
    if (!status().signedIn) await signIn(SERVICES[name]);
    return setService(name, true);
  }

  // Calendar and Gmail together, on one consent screen (Profile > Account). Whatever the person allowed is turned on.
  async function connectAll() {
    await signIn(Object.values(SERVICES).flat());
    for (const name of Object.keys(SERVICES)) {
      if (!status().services[name].granted) continue;
      await setService(name, true);
      broadcast(`${name}:changed`, {});
    }
    if (!Object.values(status().services).some((s) => s.on)) throw new Error('No permission was granted.');
    return status();
  }

  return { status, request, connectService, setService, connectAll, signOut };
}

module.exports = { create };
