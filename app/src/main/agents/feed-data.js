// feed-data.js - main-process side of the Feed (see FEED_SPEC.md): list / vote /
// refresh / cover images, plus a cheap poll that tells the UI when feed.json changes.
//
// The renderer only ever names an agent and a post id. File paths and commands come
// from the agent's manifest, every post is sanitised before it reaches the renderer,
// and the only network access (looking up a page's social image) is https-only, never
// reaches private addresses, is size- and time-limited and never sends cookies.
//
// No Electron imports: the module can be required from plain node for unit tests.

const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');
const https = require('https');
const zlib = require('zlib');

const fsp = fs.promises;

const MAX_FEED_BYTES = 5 * 1024 * 1024;
const MAX_ALGORITHM_BYTES = 256 * 1024;
const MAX_POSTS = 200;
const MAX_SAVED = 500;                    // posts kept on an agent's watchlist
const MAX_LINKS = 5;
const MAX_URL = 2000;
const KINDS = ['news', 'event', 'opportunity', 'explainer', 'startup'];
const VOTES = ['like', 'dislike'];
const FIELD_LIMITS = {
  id: 200, date: 200, time: 200, label: 40, title: 200, blurb: 500, body: 6000, source: 200,
  topic: 200, niche: 200, emoji: 16, when: 200, where: 200, deadline: 200,
};

const POLL_MS = 10 * 1000;
const FETCH_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;
const MAX_CONCURRENT_FETCHES = 4;
const FOUND_TTL_MS = 30 * 24 * 3600 * 1000;
const MISSING_TTL_MS = 24 * 3600 * 1000;
const FAILED_TTL_MS = 3600 * 1000;          // network trouble: try again sooner
const MAX_CACHE_ENTRIES = 400;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// ---------------------------------------------------------------------------
// Sanitising posts
// ---------------------------------------------------------------------------

// A plain string, without control characters, trimmed and cut to `max` characters.
function cleanText(value, max, multiline) {
  if (typeof value !== 'string') return '';
  const strip = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g;
  let text = value.replace(strip, multiline ? '' : ' ').trim();
  if (text.length > max) {
    text = text.slice(0, max);
    if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1);      // no half emoji at the cut
    text = text.trim();
  }
  return text;
}

// The url if it is a well-formed http(s) url (https only when httpsOnly), else "".
function cleanUrl(value, httpsOnly) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > MAX_URL || /[\u0000- \u007f]/.test(text)) return '';
  let url;
  try { url = new URL(text); } catch { return ''; }
  if (url.protocol !== 'https:' && (httpsOnly || url.protocol !== 'http:')) return '';
  if (!url.hostname) return '';
  return url.href;
}

function sanitizePost(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const post = {};
  for (const [key, max] of Object.entries(FIELD_LIMITS)) post[key] = cleanText(raw[key], max, key === 'body');
  if (typeof raw.id === 'number' && Number.isFinite(raw.id)) post.id = String(raw.id);
  if (!post.id || !post.title) return null;
  post.kind = KINDS.includes(raw.kind) ? raw.kind : 'news';
  post.url = cleanUrl(raw.url);
  // The renderer's CSP only loads https images, so an http image is as good as none.
  post.image = cleanUrl(raw.image, true);
  post.links = [];
  for (const link of Array.isArray(raw.links) ? raw.links : []) {
    if (post.links.length >= MAX_LINKS) break;
    if (!link || typeof link !== 'object') continue;
    const url = cleanUrl(link.url);
    if (url) post.links.push({ title: cleanText(link.title, 200) || url, url });
  }
  const score = typeof raw.score === 'number' ? raw.score : Number.NaN;
  post.score = Number.isFinite(score) ? Math.min(100, Math.max(0, score)) : 0;
  post.vote = VOTES.includes(raw.vote) ? raw.vote : '';
  const page = Number(raw.page);
  post.page = Number.isInteger(page) && page > 0 ? Math.min(page, 99) : 0;   // 0 = main build, 1+ = "more" batches
  return post;
}

// Newest day first, then score high to low, then newest time, then id (stable).
function sortPosts(posts) {
  const day = (p) => (/^\d{4}-\d{2}-\d{2}/.test(p.date) ? p.date.slice(0, 10) : '');
  return posts.sort((a, b) => {
    const da = day(a);
    const db = day(b);
    if (da !== db) return da < db ? 1 : -1;
    if ((a.page || 0) !== (b.page || 0)) return (a.page || 0) - (b.page || 0);
    if (a.score !== b.score) return b.score - a.score;
    if (a.time !== b.time) return a.time < b.time ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function sanitizeFeed(data) {
  const empty = { updated: '', posts: [] };
  if (!data || typeof data !== 'object') return empty;
  const list = Array.isArray(data) ? data : data.posts;
  if (!Array.isArray(list)) return empty;
  const posts = [];
  const seen = new Set();
  for (const raw of list) {
    const post = sanitizePost(raw);
    if (!post || seen.has(post.id)) continue;
    seen.add(post.id);
    posts.push(post);
  }
  sortPosts(posts);
  return { updated: Array.isArray(data) ? '' : cleanText(data.updated, 40), posts: posts.slice(0, MAX_POSTS) };
}

// ---------------------------------------------------------------------------
// Files inside the agent folder
// ---------------------------------------------------------------------------

function isInside(base, target) {
  const rel = path.relative(base, target);
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Where a manifest-named file would be, refusing anything that leaves the agent folder.
function agentFilePath(agent, name, fallback) {
  const rel = name == null || name === '' ? fallback : name;
  if (typeof rel !== 'string' || !rel.trim() || rel.includes('\0')) throw new Error('Invalid feed file path in agent.json.');
  if (path.isAbsolute(rel)) throw new Error('The feed file path in agent.json must be relative to the agent folder.');
  const target = path.resolve(agent.dir, rel);
  if (!isInside(agent.dir, target)) throw new Error('The feed file path in agent.json is outside the agent folder.');
  return target;
}

// Text of a manifest-named file, or null when it does not exist (or is too large, or
// is not a regular file). Throws when the path, or what it links to, is outside the folder.
async function readAgentFile(agent, name, fallback, maxBytes) {
  const target = agentFilePath(agent, name, fallback);
  let real;
  try { real = await fsp.realpath(target); } catch { return null; }
  const realAgent = await fsp.realpath(agent.dir);
  if (!isInside(realAgent, real)) throw new Error('The feed file resolves outside the agent folder.');
  try {
    const stat = await fsp.stat(real);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return await fsp.readFile(real, 'utf8');
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Social image lookup: address checks, HTML parsing, fetching
// ---------------------------------------------------------------------------

function ipv4Private(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113);
}

// The 8 16-bit groups of an IPv6 address, or null.
function ipv6Groups(ip) {
  let text = ip.split('%')[0];
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const p = dotted[2].split('.').map(Number);
    if (p.some((n) => n > 255)) return null;
    text = `${dotted[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

// True for anything that is not a public, routable unicast address (including junk).
function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return true;
  const text = ip.trim().replace(/^\[|\]$/g, '');
  const kind = net.isIP(text.split('%')[0]);
  if (kind === 4) return ipv4Private(text);
  if (kind !== 6) return true;
  const g = ipv6Groups(text);
  if (!g) return true;
  const v4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0) return true;                       // ::, ::1 and other tiny values
    return ipv4Private(v4(g[6], g[7]));                              // v4-mapped / v4-compatible
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] || g[3] || g[4] || g[5] ? true : ipv4Private(v4(g[6], g[7]));   // NAT64
  if (g[0] === 0x2002) return ipv4Private(v4(g[1], g[2]));           // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true;                       // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true;                       // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true;                       // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true;                       // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;               // documentation
  if (g[0] === 0x2001 && g[1] === 0) return true;                    // Teredo
  if ((g[0] & 0xe000) !== 0x2000) return true;                       // not global unicast 2000::/3
  return false;
}

// A url we are willing to contact or hand to the renderer as an image: https, default
// port, no credentials, and a host that is not obviously local. Returns a URL or null.
function publicHttpsUrl(value) {
  let url;
  try { url = value instanceof URL ? value : new URL(String(value)); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  if (url.href.length > MAX_URL) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return null;
  if (net.isIP(host)) return isPrivateAddress(host) ? null : url;
  if (!host.includes('.')) return null;                              // "localhost", bare intranet names
  if (/(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|home\.arpa|test|invalid|example|onion)$/.test(host)) return null;
  return url;
}

// dns.lookup replacement for https.request: fails unless every address is public, so
// the address that was checked is the address that is connected to (no DNS rebinding).
function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  if (typeof options === 'number') options = { family: options };
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      const blocked = new Error(`Refusing to connect to a private address for ${hostname}.`);
      blocked.code = 'EPRIVATE';
      return callback(blocked);
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (whole, code) => {
    const c = code.toLowerCase();
    if (c === 'amp') return '&';
    if (c === 'quot') return '"';
    if (c === 'apos') return "'";
    if (c === 'lt') return '<';
    if (c === 'gt') return '>';
    const n = c[1] === 'x' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
    try { return n > 0 ? String.fromCodePoint(n) : whole; } catch { return whole; }
  });
}

const IMAGE_KEYS = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];

// The page's social image as an absolute https url, or "".
function parseSocialImage(html, baseUrl) {
  if (typeof html !== 'string' || !html) return '';
  const found = {};
  const tagRe = /<meta\b([^>]{0,4000})>/gi;
  const attrRe = /([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let tag;
  while ((tag = tagRe.exec(html))) {
    const attrs = {};
    let attr;
    attrRe.lastIndex = 0;
    while ((attr = attrRe.exec(tag[1]))) {
      const name = attr[1].toLowerCase();
      if (!(name in attrs)) attrs[name] = attr[2] != null ? attr[2] : attr[3] != null ? attr[3] : attr[4];
    }
    const content = attrs.content;
    if (!content) continue;
    for (const key of [attrs.property, attrs.name]) {
      const k = String(key || '').trim().toLowerCase();
      if (IMAGE_KEYS.includes(k)) (found[k] || (found[k] = [])).push(decodeEntities(content).trim());
    }
  }
  for (const key of IMAGE_KEYS) {
    for (const candidate of found[key] || []) {
      if (!candidate || /[\u0000-\u001f\u007f]/.test(candidate)) continue;
      let url;
      try { url = new URL(candidate, baseUrl); } catch { continue; }
      const ok = publicHttpsUrl(url);
      if (ok) return ok.href;
    }
  }
  return '';
}

// One GET, no redirects followed. Resolves {status, location, contentType, text}.
function requestOnce(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
      if (req) req.destroy();
    };
    const timer = setTimeout(() => finish(reject, new Error('Timed out.')), Math.max(1, timeoutMs));
    try {
      req = https.request(url, {
        method: 'GET',
        lookup: safeLookup,
        agent: false,                                  // fresh connection: nothing shared, nothing kept
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
        },
      });
    } catch (err) { finish(reject, err); return; }
    req.on('error', (err) => finish(reject, err));
    req.on('response', (res) => {
      const status = res.statusCode || 0;
      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      if (status >= 300 && status < 400) {
        res.resume();
        return finish(resolve, { status, location: String(res.headers.location || ''), contentType, text: '' });
      }
      if (status !== 200 || (contentType && !/html|xml/.test(contentType))) {
        res.resume();
        return finish(resolve, { status, location: '', contentType, text: '' });
      }
      const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
      let stream = res;
      if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      else if (encoding && encoding !== 'identity') { res.resume(); return finish(resolve, { status, location: '', contentType, text: '' }); }
      const chunks = [];
      let size = 0;
      const done = () => finish(resolve, { status, location: '', contentType, text: Buffer.concat(chunks).toString('utf8') });
      stream.on('data', (chunk) => {
        const room = MAX_PAGE_BYTES - size;
        chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        size += Math.min(chunk.length, room);
        if (size >= MAX_PAGE_BYTES) done();          // the <head> is all we need
      });
      stream.on('end', done);
      stream.on('error', done);                      // a cut-off body still has its <head>
      res.on('error', done);
      res.on('aborted', done);
    });
    req.end();
  });
}

// Fetches a page, following redirects by hand so every hop is re-checked.
// Resolves {url: final url, html}. Rejects on anything unsafe or unsuccessful.
async function fetchPage(pageUrl, request = requestOnce, timeoutMs = FETCH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let url = publicHttpsUrl(pageUrl);
  if (!url) throw new Error('Not a public https address.');
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('Timed out.');
    const res = await request(url.href, left);
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) throw new Error('Redirect without a location.');
      let next;
      try { next = new URL(res.location, url); } catch { throw new Error('Bad redirect.'); }
      url = publicHttpsUrl(next);
      if (!url) throw new Error('Redirect to an address that is not public https.');
      continue;
    }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return { url: url.href, html: res.text || '' };
  }
  throw new Error('Too many redirects.');
}

// Runs at most `limit` tasks at once.
function createLimiter(limit) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= limit || !waiting.length) return;
    active++;
    const { task, resolve, reject } = waiting.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => { active--; next(); });
  };
  return (task) => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); next(); });
}

// Page url -> social image url, remembered on disk (including "none").
function createImageCache({ file, readJson, writeJson, fetch = fetchPage, now = Date.now }) {
  let entries = null;
  const inflight = new Map();
  const limit = createLimiter(MAX_CONCURRENT_FETCHES);

  function load() {
    if (entries) return entries;
    entries = new Map();
    let data = null;
    try { data = readJson(file, {}); } catch { /* start empty */ }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const [key, value] of Object.entries(data)) {
        if (!value || typeof value !== 'object' || typeof value.t !== 'number' || typeof value.image !== 'string') continue;
        const image = value.image ? (publicHttpsUrl(value.image) || {}).href || '' : '';
        entries.set(key, { image, t: value.t, failed: value.failed === true });
      }
    }
    return entries;
  }

  function fresh(entry) {
    if (!entry) return false;
    const age = now() - entry.t;
    if (age < 0) return false;
    return age < (entry.image ? FOUND_TTL_MS : entry.failed ? FAILED_TTL_MS : MISSING_TTL_MS);
  }

  function store(key, image, failed) {
    const map = load();
    map.delete(key);
    map.set(key, failed ? { image, t: now(), failed: true } : { image, t: now() });
    for (const [k, v] of map) if (!fresh(v)) map.delete(k);
    while (map.size > MAX_CACHE_ENTRIES) map.delete(map.keys().next().value);      // oldest first
    try { writeJson(file, Object.fromEntries(map)); } catch { /* the cache is only a convenience */ }
  }

  // Never rejects: "" when there is no image or the page could not be fetched.
  function resolve(pageUrl) {
    const safe = publicHttpsUrl(pageUrl);
    if (!safe) return Promise.resolve('');
    const key = safe.href;
    const hit = load().get(key);
    if (fresh(hit)) return Promise.resolve(hit.image);
    if (inflight.has(key)) return inflight.get(key);
    const job = limit(async () => {
      try {
        const page = await fetch(key);
        const image = parseSocialImage(page.html, page.url);
        store(key, image, false);
        return image;
      } catch {
        store(key, '', true);
        return '';
      }
    }).catch(() => '').finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  return { resolve, size: () => load().size };
}

// ---------------------------------------------------------------------------
// The feed API
// ---------------------------------------------------------------------------

function create({ findAgent, startRun, broadcast, userFile, readJson, writeJson, getAgents, fetch, autonomyOn }) {
  const images = createImageCache({ file: userFile('feed-images.json'), readJson, writeJson, fetch });
  const refreshing = new Map();          // agentId -> runId
  const voteChains = new Map();          // agentId -> promise (one vote at a time per agent)
  const seen = new Map();                // agentId -> "mtime:size" of the feed file
  let timer = null;

  function feedAgent(agentId) {
    const agent = findAgent(agentId);
    if (!agent.feed || typeof agent.feed !== 'object') throw new Error(`${agent.name} doesn't have a feed.`);
    return agent;
  }

  async function loadFeed(agent) {
    const text = await readAgentFile(agent, agent.feed.file, 'feed.json', MAX_FEED_BYTES);
    if (text == null) return { updated: '', posts: [] };
    let data = null;
    try { data = JSON.parse(text); } catch { /* corrupt or half-written: an empty feed */ }
    return sanitizeFeed(data);
  }

  async function findPost(agent, postId) {
    if (typeof postId !== 'string' || !postId || postId.length > FIELD_LIMITS.id) throw new Error('Unknown post.');
    const post = (await loadFeed(agent)).posts.find((p) => p.id === postId);
    if (!post) throw new Error('That post is no longer in the feed.');
    return post;
  }

  async function signature(agent) {
    try {
      const stat = await fsp.stat(agentFilePath(agent, agent.feed.file, 'feed.json'));
      return `${stat.mtimeMs}:${stat.size}`;
    } catch { return ''; }
  }

  async function changed(agent) {
    seen.set(agent.id, await signature(agent));      // so the poll does not announce it again
    broadcast('feed:changed', { agentId: agent.id });
  }

  // ---- watchlist: posts the owner saved (saved.json in the agent folder; a copy of each post,
  // so a saved post stays after it drops out of feed.json) ----
  const saveChains = new Map();          // agentId -> promise (one write at a time per agent)
  const savedPath = (agent) => agentFilePath(agent, agent.watchlist && agent.watchlist.file, 'saved.json');
  async function loadSaved(agent) {
    const text = await readAgentFile(agent, agent.watchlist && agent.watchlist.file, 'saved.json', MAX_FEED_BYTES);
    let data = null;
    try { data = text == null ? null : JSON.parse(text); } catch { /* corrupt: treat as empty */ }
    const posts = [];
    const ids = new Set();
    for (const raw of (data && Array.isArray(data.posts) ? data.posts : [])) {
      const post = sanitizePost(raw);
      if (!post || ids.has(post.id)) continue;
      ids.add(post.id);
      post.savedAt = cleanText(raw.savedAt, 40);
      post.saved = true;
      posts.push(post);
    }
    posts.sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));   // newest saved first
    return posts;
  }
  async function writeSaved(agent, posts) {
    const target = savedPath(agent);
    const tmp = `${target}.${process.pid}.tmp`;
    const clean = posts.slice(0, MAX_SAVED).map(({ saved, ...rest }) => rest);
    await fsp.writeFile(tmp, `${JSON.stringify({ updated: new Date().toISOString(), posts: clean }, null, 2)}\n`);
    await fsp.rename(tmp, target);
  }
  async function saved(agentId) {
    return { posts: await loadSaved(feedAgent(agentId)) };
  }
  // on = true saves the post (from the feed), false removes it (works after it left the feed).
  function save(agentId, postId, on) {
    const agent = feedAgent(agentId);
    if (typeof postId !== 'string' || !postId || postId.length > FIELD_LIMITS.id) throw new Error('Unknown post.');
    const run = async () => {
      const posts = await loadSaved(agent);
      const has = posts.some((p) => p.id === postId);
      if (on && !has) {
        const post = await findPost(agent, postId);
        if (posts.length >= MAX_SAVED) throw new Error(`Saved is full (${MAX_SAVED} posts). Remove some first.`);
        posts.unshift({ ...post, vote: post.vote, savedAt: new Date().toISOString() });
      } else if (!on && has) {
        posts.splice(posts.findIndex((p) => p.id === postId), 1);
      } else {
        return { saved: has };
      }
      await writeSaved(agent, posts);
      broadcast('feed:changed', { agentId: agent.id });
      return { saved: !!on };
    };
    const job = (saveChains.get(agent.id) || Promise.resolve()).then(run, run);
    saveChains.set(agent.id, job.catch(() => {}));
    return job;
  }

  // Save something that is not a feed post (a link from a chat reply or a daily message).
  function saveItem(agentId, item) {
    const agent = feedAgent(agentId);
    const it = item && typeof item === 'object' ? item : {};
    const url = cleanUrl(it.url);
    const title = cleanText(it.title, FIELD_LIMITS.title) || url;
    if (!title) throw new Error('Nothing to save.');
    const id = `item-${require('crypto').createHash('sha1').update(url || title).digest('hex').slice(0, 16)}`;
    const run = async () => {
      const posts = await loadSaved(agent);
      if (posts.some((p) => p.id === id || (url && p.url === url))) return { saved: true, already: true };
      const post = sanitizePost({ id, title, url, source: cleanText(it.source, 120), blurb: cleanText(it.blurb, 220), kind: 'opportunity',
        date: new Date().toISOString().slice(0, 10), topic: cleanText(it.topic, 60), niche: cleanText(it.niche, 80) });
      if (!post) throw new Error('Nothing to save.');
      posts.unshift({ ...post, savedAt: new Date().toISOString() });
      await writeSaved(agent, posts);
      broadcast('feed:changed', { agentId: agent.id });
      return { saved: true };
    };
    const job = (saveChains.get(agent.id) || Promise.resolve()).then(run, run);
    saveChains.set(agent.id, job.catch(() => {}));
    return job;
  }

  async function list(agentId) {
    const agent = feedAgent(agentId);
    const feed = await loadFeed(agent);
    const savedIds = new Set((await loadSaved(agent).catch(() => [])).map((p) => p.id));
    for (const post of feed.posts) post.saved = savedIds.has(post.id);
    let algorithm = '';
    if (agent.feed.algorithm != null && agent.feed.algorithm !== '') {
      algorithm = (await readAgentFile(agent, agent.feed.algorithm, 'feed.md', MAX_ALGORITHM_BYTES)) || '';
    }
    return { updated: feed.updated, posts: feed.posts, algorithm, researching: researchIfStale(agent, feed) };
  }

  // Autonomy: when an agent's feed has nothing new today, it goes and researches by itself.
  // Only when the agent's Autonomy switch is on, and at most once every few hours.
  const AUTO_RESEARCH_GAP_MS = 3 * 60 * 60 * 1000;
  function researchIfStale(agent, feed) {
    if (refreshing.has(agent.id)) return true;
    try {
      if (process.env.NORTHSTAR_SCREENSHOT || typeof autonomyOn !== 'function' || !autonomyOn(agent)) return false;
      if (!Array.isArray(agent.feed.refresh) || !agent.feed.refresh.length) return false;
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if ((feed.posts || []).some((p) => p.date === today)) return false;
      const file = userFile('feed-auto.json');
      const last = readJson(file, {});
      if (Date.now() - (Number(last[agent.id]) || 0) < AUTO_RESEARCH_GAP_MS) return false;
      last[agent.id] = Date.now();
      writeJson(file, last);
      refresh(agent.id);
      return true;
    } catch (err) {
      console.error(`auto research: ${err.message}`);
      return false;
    }
  }

  function vote(agentId, postId, value) {
    const agent = feedAgent(agentId);
    if (!VOTES.includes(value)) throw new Error('Unknown vote.');
    if (!Array.isArray(agent.feed.vote) || !agent.feed.vote.length) throw new Error(`${agent.name}'s feed doesn't take votes.`);
    const run = async () => {
      const post = await findPost(agent, postId);
      const next = post.vote === value ? '' : value;
      const result = (await startRun(agent, {
        kind: 'record', label: next ? `Feed: ${next}` : 'Feed: vote removed', template: agent.feed.vote,
        stdin: JSON.stringify({ id: post.id, vote: next }),
      }).done) || {};
      if (!result.ok) throw new Error(result.error || 'The vote could not be saved.');
      await changed(agent);
      const reply = typeof result.reply === 'string' && result.reply !== '(No result returned.)' ? result.reply.trim().slice(0, 500) : '';
      return { vote: next, reply };
    };
    const job = (voteChains.get(agent.id) || Promise.resolve()).then(run, run);
    voteChains.set(agent.id, job.catch(() => {}));
    return job;
  }

  function refresh(agentId) {
    const agent = feedAgent(agentId);
    if (refreshing.has(agent.id)) return { runId: refreshing.get(agent.id) };
    if (!Array.isArray(agent.feed.refresh) || !agent.feed.refresh.length) throw new Error(`${agent.name}'s feed can't be refreshed from here.`);
    const { runId, done } = startRun(agent, { kind: 'action', label: 'Refresh feed', template: agent.feed.refresh, notify: true });
    refreshing.set(agent.id, runId);
    const finished = () => {
      if (refreshing.get(agent.id) === runId) refreshing.delete(agent.id);
      return changed(agent).catch(() => {});
    };
    Promise.resolve(done).then(finished, finished);
    return { runId };
  }

  async function image(agentId, postId) {
    const agent = feedAgent(agentId);
    // A saved post may have left the feed; its copy on the watchlist still has a cover.
    const post = await findPost(agent, postId).catch(async (err) => {
      const kept = (await loadSaved(agent).catch(() => [])).find((p) => p.id === postId);
      if (!kept) throw err;
      return kept;
    });
    if (post.image) return { url: post.image };
    if (!post.url) return { url: '' };
    try { return { url: await images.resolve(post.url) }; } catch { return { url: '' }; }
  }

  // One pass of the change watcher. The first sighting of an agent only records a baseline.
  async function poll() {
    let list_ = [];
    try { list_ = (getAgents && getAgents()) || []; } catch { return; }
    for (const agent of list_) {
      if (!agent || agent.error || !agent.feed || typeof agent.feed !== 'object') continue;
      const now = await signature(agent);
      const before = seen.get(agent.id);
      seen.set(agent.id, now);
      if (before !== undefined && before !== now) broadcast('feed:changed', { agentId: agent.id });
    }
  }

  function start() {
    if (timer || process.env.NORTHSTAR_SCREENSHOT) return;      // once; nothing to watch in a screenshot run
    let busy = false;
    const tick = () => {
      if (busy) return;
      busy = true;
      poll().catch(() => {}).finally(() => { busy = false; });
    };
    timer = setInterval(tick, POLL_MS);
    if (timer.unref) timer.unref();
    tick();
  }

  function stop() { if (timer) clearInterval(timer); timer = null; }

  // The reader reached the end of the feed: search for another batch (single-flight per agent).
  const loadingMore = new Map();
  function more(agentId) {
    const agent = feedAgent(agentId);
    if (loadingMore.has(agent.id)) return { runId: loadingMore.get(agent.id) };
    if (!Array.isArray(agent.feed.more) || !agent.feed.more.length) throw new Error(`${agent.name}'s feed can't load more from here.`);
    const { runId, done } = startRun(agent, { kind: 'action', label: 'More posts', template: agent.feed.more });
    loadingMore.set(agent.id, runId);
    const finished = () => {
      if (loadingMore.get(agent.id) === runId) loadingMore.delete(agent.id);
      return changed(agent).catch(() => {});
    };
    Promise.resolve(done).then(finished, finished);
    return { runId };
  }

  return { list, vote, refresh, more, image, poll, start, stop, saved, save, saveItem };
}

let current = null;

function register(deps) {
  current = create(deps);
  deps.handle('feed:list', current.list);
  deps.handle('feed:vote', current.vote);
  deps.handle('feed:refresh', current.refresh);
  deps.handle('feed:more', current.more);
  deps.handle('feed:image', current.image);
  deps.handle('feed:saved', current.saved);
  deps.handle('feed:save', current.save);
  deps.handle('feed:saveItem', current.saveItem);
}

function start() { if (current) current.start(); }

module.exports = {
  register, start, create,
  // exported for tests
  sanitizePost, sanitizeFeed, sortPosts, cleanUrl, agentFilePath, readAgentFile, isPrivateAddress,
  publicHttpsUrl, safeLookup, parseSocialImage, fetchPage, createImageCache, createLimiter,
};
