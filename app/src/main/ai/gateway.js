// The gateway: the only place an API key or ChatGPT token is used. The engine and the local services send their request
// here, to this Mac only, with a pass that changes at every start; the gateway puts the real key on it and sends it to the
// provider it belongs to. So keys stay encrypted in the app and are never in a file, an environment variable or a log.
const crypto = require('crypto');
const http = require('http');
const { Readable } = require('stream');

// Only these addresses, and only these paths on them.
const UPSTREAMS = {
  chatgpt: { host: 'https://api.openai.com', paths: ['/v1/responses', '/v1/models'] },
  openai: { host: 'https://api.openai.com', paths: ['/v1/responses', '/v1/models', '/v1/audio/transcriptions'] },
  anthropic: { host: 'https://api.anthropic.com', paths: ['/v1/messages', '/v1/models'] },
  xai: { host: 'https://api.x.ai', paths: ['/v1/responses', '/v1/models'] },
  openrouter: { host: 'https://openrouter.ai', paths: ['/api/v1/chat/completions', '/api/v1/key'] },
};
const headersFor = (name, secret) => (name === 'anthropic' ? { 'x-api-key': secret, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${secret}` });

/** secretFor(name) -> the key or token, or an error that says what to connect. `test` replaces every host in tests. */
function create({ secretFor, test }) {
  const token = crypto.randomBytes(32).toString('hex');
  const host = (name) => test || UPSTREAMS[name].host;

  const server = http.createServer(async (req, res) => {
    const refuse = (status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message, type: 'northstar' } })); };
    try {
      const [, name, rest] = /^\/(\w+)(\/.*)$/.exec(req.url) || [];
      const pass = String(req.headers.authorization || '').replace(/^Bearer /, '') || String(req.headers['x-api-key'] || '');
      if (pass.length !== token.length || !crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(token))) return refuse(403, 'Not allowed.');
      const up = Object.hasOwn(UPSTREAMS, name || '') && UPSTREAMS[name];
      if (!up || !up.paths.includes(rest.split('?')[0])) return refuse(404, 'Not found.');
      let secret;
      try { secret = await secretFor(name); } catch (err) { return refuse(err.status || 401, err.message); }
      const keep = {};
      for (const k of ['content-type', 'accept', 'anthropic-beta', 'anthropic-version']) if (req.headers[k]) keep[k] = req.headers[k];
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const answer = await fetch(host(name) + rest, { method: req.method, headers: { ...headersFor(name, secret), ...keep }, signal: gone.signal,
        ...(req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
      const back = {};
      for (const k of ['content-type', 'retry-after', 'x-request-id', 'request-id']) if (answer.headers.get(k)) back[k] = answer.headers.get(k);
      res.writeHead(answer.status, back);
      if (answer.body) Readable.fromWeb(answer.body).on('error', () => res.destroy()).pipe(res); else res.end();
    } catch (err) {
      if (!res.headersSent) refuse(502, 'The provider could not be reached.'); else res.destroy();
    }
  });
  server.on('clientError', (_e, socket) => socket.destroy());

  return {
    listen: () => new Promise((resolve, reject) => { server.on('error', reject); server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, token })); }),
    close: () => server.close(),
    /** A direct call from the app itself, for checking a key and listing models. */
    get: async (name, path, secret) => {
      const res = await fetch(host(name) + path, { headers: headersFor(name, secret), signal: AbortSignal.timeout(20000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error((data.error && (data.error.message || data.error)) || `It answered ${res.status}.`), { status: res.status });
      return data;
    },
  };
}

module.exports = { create };
