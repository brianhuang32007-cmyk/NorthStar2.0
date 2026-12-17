// Sign in with ChatGPT: the person's own ChatGPT plan pays for Northstar's AI requests. OpenAI's flow for open-source and
// locally hosted apps (developers.openai.com/siwc/token-sharing-open-source): the system browser, PKCE, and a one-time
// callback to this Mac. Northstar never sees the password, and gets no access to the person's chats.
// Tokens are kept encrypted by `vault` (index.js) and renewed here, one renewal at a time.
const crypto = require('crypto');
const http = require('http');

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const NEW_CLIENT = 'dynamic_agent_client';                 // for the first sign-in; the callback returns this Mac's own client id
const PAGE = (title, text) => `<!doctype html><meta charset="utf-8"><title>Northstar</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#000;color:#fff;font:16px -apple-system,sans-serif"><div style="text-align:center"><h1 style="font-weight:500">${title}</h1><p style="color:#a5a5ad">${text}</p></div>`;

function create({ vault, openExternal, changed, base = ISSUER }) {
  const b64url = (b) => b.toString('base64url');
  const random = () => b64url(crypto.randomBytes(32));
  let pending = null;                                      // { cancel } while the browser is open

  async function form(path, params) {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(30000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = String((data.error && data.error.code) || data.error || data.code || '');
      throw Object.assign(new Error(data.error_description || (data.error && data.error.message) || `OpenAI answered ${res.status}.`), { code, status: res.status });
    }
    return data;
  }

  // The ID token says who signed in. Its signature, audience, expiry and nonce are checked before anything is saved.
  async function verify(token, clientId, nonce) {
    const [head, body, signature] = String(token || '').split('.');
    const read = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const { kid, alg } = read(head);
    const meta = await (await fetch(`${base}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15000) })).json();
    const { keys } = await (await fetch(meta.jwks_uri, { signal: AbortSignal.timeout(15000) })).json();
    const jwk = keys.find((k) => k.kid === kid);
    const ok = alg === 'RS256' && jwk && crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'));
    const claims = read(body);
    if (!ok || claims.iss !== meta.issuer || ![].concat(claims.aud).includes(clientId) || claims.exp * 1000 < Date.now() || claims.nonce !== nonce) throw new Error('OpenAI\'s answer could not be verified. Try again.');
    return claims;
  }

  function waitForCallback(params) {
    return new Promise((resolve, reject) => {
      let redirect = '';
      const finish = (err, value) => { clearTimeout(timer); server.close(); pending = null; if (err) reject(err); else resolve(value); };
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/auth/callback') { res.writeHead(404).end(); return; }
        const q = url.searchParams;
        const ok = q.get('state') === params.state && q.get('code');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
        res.end(ok ? PAGE('Northstar is connected to ChatGPT', 'You can close this tab and go back to the app.') : PAGE('Sign-in was not completed', 'Go back to Northstar and try again.'));
        if (ok) finish(null, { code: q.get('code'), clientId: q.get('client_id') || '', redirect });
        else finish(new Error(q.get('error') === 'access_denied' ? 'You did not allow Northstar to use your ChatGPT plan.' : 'ChatGPT did not complete the sign-in. Try again.'));
      });
      const timer = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), 5 * 60 * 1000);
      pending = { cancel: () => finish(new Error('Sign-in was cancelled.')) };
      server.on('error', (err) => finish(err));
      server.listen(0, '127.0.0.1', () => {
        redirect = `http://127.0.0.1:${server.address().port}/auth/callback`;
        openExternal(`${base}/api/accounts/authorize?${new URLSearchParams({ ...params, redirect_uri: redirect })}`).catch((err) => finish(err));
      });
    });
  }

  const tokensFrom = (t) => ({ access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (Number(t.expires_in) || 3600) * 1000 });

  async function signIn() {
    if (pending) pending.cancel();
    const saved = vault.get('chatgpt') || {};
    const host = saved.host || `urn:uuid:${crypto.randomUUID()}`;          // names this Mac, not the person
    const state = random(), nonce = random(), verifier = random();
    const known = saved.clientId;
    const params = { client_id: known || NEW_CLIENT, response_type: 'code', scope: SCOPES, resource: RESOURCE, ext_agent_host_id: host, state, nonce,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
      ...(known ? { ...(saved.idToken ? { id_token_hint: saved.idToken } : {}), ...(saved.email ? { login_hint: saved.email } : {}) } : { agent_name_hint: 'Northstar' }) };
    vault.set('chatgpt', { ...saved, host });
    const back = await waitForCallback(params);
    const clientId = known || back.clientId;
    if (!clientId || (known && back.clientId && back.clientId !== known)) throw new Error('ChatGPT did not finish registering Northstar. Try again.');
    const token = await form('/api/accounts/oauth/token', { grant_type: 'authorization_code', client_id: clientId, code: back.code, code_verifier: verifier, redirect_uri: back.redirect, resource: RESOURCE });
    const who = await verify(token.id_token, clientId, nonce);
    if (known && saved.subject && saved.subject !== who.sub) throw new Error('That is a different ChatGPT account. Sign out of the current one first.');
    const allowed = String(token.scope || '').split(/\s+/).includes(PLAN_SCOPE);
    vault.set('chatgpt', { host, clientId, subject: who.sub, email: who.email || '', name: who.name || '', idToken: token.id_token, ...(allowed ? tokensFrom(token) : {}) });
    changed();
    if (!allowed) throw new Error('You are signed in, but Northstar was not allowed to use your ChatGPT plan. Continue again and allow it, or use an API key.');
  }

  let renewing = null;
  async function accessToken() {
    const s = vault.get('chatgpt');
    if (!s || !s.refresh) throw Object.assign(new Error('ChatGPT is not connected.'), { status: 401 });
    if (s.expires - Date.now() > 2 * 60 * 1000) return s.access;
    renewing ||= (async () => {
      try {
        const t = await form('/api/accounts/oauth/token', { grant_type: 'refresh_token', client_id: s.clientId, refresh_token: s.refresh, resource: RESOURCE });
        vault.set('chatgpt', { ...s, ...tokensFrom({ refresh_token: s.refresh, ...t }) });
        return t.access_token;
      } catch (err) {
        if (!/invalid_grant|invalid_refresh_token|token_expired|refresh_token/.test(err.code || '')) throw err;       // no network: keep the login
        const { access, refresh, expires, ...rest } = s;
        vault.set('chatgpt', rest);
        changed();
        throw Object.assign(new Error('Your ChatGPT sign-in has ended. Connect it again in Settings.'), { status: 401 });
      } finally { renewing = null; }
    })();
    return renewing;
  }

  // Ends the session at OpenAI, then forgets the tokens. The client id and host stay, so signing in again is short.
  async function signOut() {
    const s = vault.get('chatgpt') || {};
    let ended = !s.refresh;
    if (s.refresh) {
      try {
        const meta = await (await fetch(`${base}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15000) })).json();
        ended = (await fetch(meta.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: s.refresh, token_type_hint: 'refresh_token', client_id: s.clientId }).toString(), signal: AbortSignal.timeout(15000) })).ok;
      } catch { /* told to the person below */ }
    }
    vault.set('chatgpt', { host: s.host });                // a new person can sign in next
    changed();
    return ended ? '' : 'Signed out on this Mac. OpenAI could not be told; you can also disconnect Northstar in ChatGPT > Settings.';
  }

  return { signIn, signOut, accessToken, cancel: () => { if (pending) pending.cancel(); },
    status: () => { const s = vault.get('chatgpt') || {}; return { connected: !!s.refresh, email: s.refresh ? s.email || '' : '', busy: !!pending }; } };
}

module.exports = { create };
