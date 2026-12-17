// suggest-sources.js - gathers raw signals for the Northstar Dashboard's AI suggestions
// (contract: main/starship/README.md). Main process only.
//
//   gather({ call, now, home, fileRoots, excludeDirs })
//     -> Promise<{ signals: [Signal], errors: [string] }>   never rejects
//
// Three independent parts run side by side (Gmail, Calendar, recent local
// files). A part that fails or runs out of time adds one short readable line to `errors`;
// the others carry on. Everything here is the user's private data: nothing is logged or
// written, and text is clipped before it leaves this module. Mail and file text is
// untrusted data for the model, never instructions.
//
// Signal = { type: 'email' | 'calendar' | 'file', ref, label, time (ms), ...fields }
// `home` / `fileRoots` ([{ path, label }]) are for tests; by default the scanned roots are
// ~/Downloads, ~/Desktop and ~/Documents.

const fsp = require('fs/promises');
const path = require('path');
const os = require('os');

const DAY = 86400000;
const LIMITS = {
  totalMs: 25000,
  gmailMs: 22000, calendarMs: 12000, filesMs: 12000,
  emails: 15, emailBody: 2000, threadFetches: 10, threadConcurrency: 3,
  calendarDays: 14, events: 60,
  files: 40, fileDays: 14, fileDepth: 3, fileDirsPerRoot: 2500, fileEntriesTotal: 40000,
  excerptBytes: 200 * 1024, excerptChars: 600,
};

// ----- small helpers -------------------------------------------------------------------------

const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
function clip(v, n) {
  const s = str(v).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}
function clipText(v, n) {            // keeps line breaks (mail bodies, excerpts)
  const s = str(v).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}
const errText = (err, fallback) => clip((err && err.message) || fallback, 200) || fallback;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms)); }),
  ]);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
// First date in a free-form string ("2026-10-16 (unconfirmed)", "Dec 5, 2026", "5 December").
// Returns local-midnight ms, or 0.
function parseLooseDate(value, nowMs) {
  const s = str(value);
  if (!s) return 0;
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) { const t = new Date(+m[1], +m[2] - 1, +m[3]).getTime(); return Number.isFinite(t) ? t : 0; }
  let month; let day; let year;
  m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*[-–]\s*\d{1,2})?(?:,?\s+(\d{4}))?/i);
  if (m) { month = MONTHS[m[1].toLowerCase()]; day = +m[2]; year = m[3] ? +m[3] : 0; } else {
    m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?/i);
    if (!m) return 0;
    day = +m[1]; month = MONTHS[m[2].toLowerCase()]; year = m[3] ? +m[3] : 0;
  }
  if (month === undefined || !(day >= 1 && day <= 31)) return 0;
  if (!year) {                        // no year: the next occurrence (allowing two months back)
    year = new Date(nowMs).getFullYear();
    if (new Date(year, month, day).getTime() < nowMs - 60 * DAY) year += 1;
  }
  const t = new Date(year, month, day).getTime();
  return Number.isFinite(t) ? t : 0;
}
function ymd(ms) {
  if (!ms) return '';
  const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ----- Gmail ---------------------------------------------------------------------------------

function parseAddress(value) {
  const s = str(value).trim();
  const m = s.match(/<([^>]+@[^>]+)>/);
  if (m) return m[1].trim();
  const e = s.match(/[^\s<>,;"]+@[^\s<>,;"]+/);
  return e ? e[0] : '';
}

async function gatherEmail(call, signals, errors) {
  let status;
  try { status = await call('gmail:status'); } catch (err) { errors.push(`Gmail status could not be read: ${errText(err, 'unknown problem')}`); return; }
  if (!status || !status.connected) return;              // not connected: nothing to report

  const lists = await Promise.allSettled([call('gmail:list', { view: 'inbox' }), call('gmail:list', { view: 'unread' })]);
  const byId = new Map();
  for (const r of lists) {
    if (r.status !== 'fulfilled') continue;
    const msgs = r.value && Array.isArray(r.value.messages) ? r.value.messages : [];
    for (const m of msgs) if (m && typeof m.id === 'string' && m.id && !byId.has(m.id)) byId.set(m.id, m);
  }
  if (lists.every((r) => r.status === 'rejected')) {
    errors.push(`Gmail could not be read: ${errText(lists[0].reason, 'unknown problem')}`);
    return;
  }
  const all = [...byId.values()];
  if (!all.length) return;

  let labels = {};
  try {
    const res = await call('gmail:classify', all.map((m) => ({ id: m.id, threadId: m.threadId, from: m.from, fromEmail: m.fromEmail, subject: m.subject, preview: m.preview, time: m.time, unread: m.unread, starred: m.starred })));
    labels = res && res.labels && typeof res.labels === 'object' ? res.labels : {};
    if (res && res.error) errors.push(`Gmail sorting: ${clip(res.error, 160)}`);
  } catch (err) { errors.push(`Gmail sorting failed: ${errText(err, 'unknown problem')}`); }
  const classified = Object.keys(labels).length > 0;

  // With AI labels: mail that needs a reply, is an event, or is priority. Without any labels
  // (sorting failed): unread or starred mail, marked `unsorted`, so the AI still sees something.
  const keep = all.map((m) => {
    const l = labels[m.id];
    if (l && typeof l === 'object') return { m, category: clip(l.category, 30), priority: !!l.priority, needsReply: !!l.needsReply, sorted: true };
    return { m, category: '', priority: false, needsReply: false, sorted: false };
  }).filter((x) => (x.sorted ? x.needsReply || x.priority || x.category === 'event' : !classified && (x.m.unread || x.m.starred)))
    .sort((a, b) => (Number(b.m.time) || 0) - (Number(a.m.time) || 0))
    .slice(0, LIMITS.emails);

  const sigs = keep.map(({ m, category, priority, needsReply, sorted }) => ({
    type: 'email', ref: m.id, label: `Gmail · ${clip(m.from || m.fromEmail || 'unknown sender', 60)}`, time: Number(m.time) || 0,
    threadId: str(m.threadId), from: clip(m.from, 120), fromEmail: clip(m.fromEmail, 200), subject: clip(m.subject, 200),
    snippet: clip(m.preview, 300), category, priority, needsReply, unread: !!m.unread, starred: !!m.starred,
    ...(sorted ? {} : { unsorted: true }), body: '',
  }));

  // For mail that needs a reply: the latest incoming message's text and the reply fields.
  const wanting = sigs.filter((s) => s.needsReply && s.threadId).slice(0, LIMITS.threadFetches);
  let threadFails = 0;
  await mapLimit(wanting, LIMITS.threadConcurrency, async (s) => {
    let t;
    try { t = await call('gmail:thread', s.threadId); } catch { threadFails += 1; return; }
    const msgs = t && Array.isArray(t.messages) ? t.messages.filter((x) => x && typeof x === 'object') : [];
    if (!msgs.length) { threadFails += 1; return; }
    const last = msgs[msgs.length - 1];
    const theirs = [...msgs].reverse().find((x) => !x.mine) || last;
    s.body = clipText(theirs.text || theirs.body || theirs.preview || '', LIMITS.emailBody);
    s.messageCount = msgs.length;
    s.lastFromMe = !!last.mine;                          // the user already wrote after the last incoming mail
    s.messageId = str(last.messageId).slice(0, 400);
    s.inReplyTo = s.messageId;
    const refs = [...str(last.references).split(/\s+/), s.messageId].filter(Boolean);
    s.references = [...new Set(refs)].join(' ').slice(-4000);
    s.replyTo = parseAddress(theirs.replyTo) || str(theirs.fromEmail) || s.fromEmail;
    s.cc = clip(theirs.cc, 400);
    const subj = clip(t.subject || s.subject, 196);
    s.replySubject = /^re:/i.test(subj) ? subj : `Re: ${subj}`;
  });
  if (threadFails) errors.push(`Gmail: ${threadFails} conversation${threadFails === 1 ? '' : 's'} could not be opened.`);
  signals.push(...sigs);
}

// ----- Calendar ------------------------------------------------------------------------------

async function gatherCalendar(call, nowMs, signals, errors) {
  let status;
  try { status = await call('calendar:status'); } catch (err) { errors.push(`Calendar status could not be read: ${errText(err, 'unknown problem')}`); return; }
  if (!status || !status.connected) return;
  let res;
  try { res = await call('calendar:list', { from: new Date(nowMs).toISOString(), to: new Date(nowMs + LIMITS.calendarDays * DAY).toISOString() }); }
  catch (err) { errors.push(`Calendar could not be read: ${errText(err, 'unknown problem')}`); return; }
  const startMs = (v) => (str(v).length === 10 ? new Date(`${v}T00:00:00`).getTime() : new Date(str(v)).getTime()) || 0;
  const events = (res && Array.isArray(res.events) ? res.events : [])
    .filter((e) => e && typeof e === 'object' && e.start && str(e.status) !== 'cancelled')
    .sort((a, b) => startMs(a.start) - startMs(b.start))
    .slice(0, LIMITS.events);
  for (const e of events) {
    signals.push({ type: 'calendar', ref: str(e.id), label: 'Calendar', time: startMs(e.start),
      title: clip(e.title, 160) || '(no title)', start: str(e.start), end: str(e.end), allDay: !!e.allDay, location: clip(e.location, 160) });
  }
  if (res && res.stale) errors.push('Calendar: using the offline copy; it may be out of date.');
}

// ----- local files ---------------------------------------------------------------------------

const SKIP_DIRS = /^(node_modules|Library|Applications|bower_components|__pycache__|venv|site-packages|Pods|DerivedData)$/i;
const BUNDLE = /\.(app|photoslibrary|musiclibrary|tvlibrary|bundle|framework|plugin|kext|xcodeproj|xcworkspace|lrlibrary|fcpbundle|imovielibrary|logicx|band|pkg|mpkg|sparsebundle|vmwarevm|pvm|utm|keychain|keychain-db)$/i;
const SECRET = /\.env|secret|password|passwd|credential|key|\.pem$|id_rsa|id_ed25519|id_ecdsa|id_dsa|\.p12$|\.pfx$|\.kdbx?$|\.gpg$|\.ovpn$|token|1password|bitwarden|lastpass|wallet|recovery.?codes|seed.?phrase/i;
const KINDS = {
  pdf: 'pdf', doc: 'document', docx: 'document', rtf: 'document', pages: 'document', odt: 'document',
  txt: 'text', md: 'text', markdown: 'text',
  xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', numbers: 'spreadsheet', ods: 'spreadsheet',
  ppt: 'slides', pptx: 'slides', odp: 'slides',
  ics: 'calendar', epub: 'book', html: 'web page', htm: 'web page',
};
const EXCERPT_EXT = new Set(['txt', 'md', 'ics']);
const EXCERPT_NAME = /syllab|schedule|deadline|agenda|assignment|itinerar|due.?date|timetable|exam|homework/i;
const PERM = new Set(['EPERM', 'EACCES']);

const isSecretName = (name) => SECRET.test(str(name));

async function excerptOf(file, size) {
  if (!(size > 0) || size >= LIMITS.excerptBytes) return '';
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(Math.min(size, 4096));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const raw = buf.subarray(0, bytesRead);
    if (raw.includes(0)) return '';                                  // binary
    const text = raw.toString('utf8');
    if (/BEGIN [A-Z ]*PRIVATE KEY|api[_-]?key|password\s*[:=]|secret\s*[:=]|token\s*[:=]/i.test(text)) return '';
    return clipText(text, LIMITS.excerptChars);
  } catch { return ''; } finally { if (fh) await fh.close().catch(() => {}); }
}

async function gatherFiles({ home, roots, exclude, nowMs, deadline }, signals, errors) {
  const since = nowMs - LIMITS.fileDays * DAY;
  const excluded = new Set(exclude.filter(Boolean).map((p) => path.resolve(p)));
  const found = [];
  let entries = 0;
  for (const root of roots) {
    const rootPath = path.resolve(root.path);
    let dirs = 0;
    let rootDenied = false;
    try { const st = await fsp.lstat(rootPath); if (!st.isDirectory()) continue; } catch (err) {   // a symlinked or missing root is skipped
      if (err && PERM.has(err.code)) errors.push(`Northstar cannot read your ${root.label} folder yet (System Settings > Privacy & Security > Files and Folders).`);
      continue;
    }
    if (excluded.has(rootPath)) continue;
    const queue = [{ dir: rootPath, depth: 0 }];
    while (queue.length && Date.now() < deadline && entries < LIMITS.fileEntriesTotal && dirs < LIMITS.fileDirsPerRoot) {
      const { dir, depth } = queue.shift();
      dirs += 1;
      let list;
      try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch (err) {
        if (dir === rootPath && err && PERM.has(err.code)) rootDenied = true;
        continue;                                         // unreadable subfolders are skipped quietly
      }
      for (const ent of list) {
        entries += 1;
        const name = ent.name;
        if (name.startsWith('.') || ent.isSymbolicLink() || isSecretName(name)) continue;   // never follow links
        const full = path.join(dir, name);
        if (ent.isDirectory()) {
          if (depth + 1 > LIMITS.fileDepth || SKIP_DIRS.test(name) || BUNDLE.test(name) || excluded.has(full)) continue;
          queue.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(name).slice(1).toLowerCase();
        if (!KINDS[ext]) continue;
        let st;
        try { st = await fsp.lstat(full); } catch { continue; }
        if (!st.isFile() || st.mtimeMs < since || st.mtimeMs > nowMs + DAY) continue;
        found.push({ full, name, ext, st, root });
      }
    }
    if (rootDenied) errors.push(`Northstar cannot read your ${root.label} folder yet (System Settings > Privacy & Security > Files and Folders).`);
  }
  found.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  for (const f of found.slice(0, LIMITS.files)) {
    const rel = path.relative(home, path.dirname(f.full));
    const sig = { type: 'file', ref: f.full, label: f.root.label, time: Math.round(f.st.mtimeMs), name: clip(f.name, 160),
      folder: rel && !rel.startsWith('..') ? rel : path.dirname(f.full), modified: new Date(f.st.mtimeMs).toISOString(), size: f.st.size, kind: KINDS[f.ext], excerpt: '' };
    if (EXCERPT_EXT.has(f.ext) && EXCERPT_NAME.test(f.name) && f.st.size < LIMITS.excerptBytes) sig.excerpt = await excerptOf(f.full, f.st.size);
    signals.push(sig);
  }
}

// ----- gather --------------------------------------------------------------------------------

async function gather(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const signals = [];
  const errors = [];
  try {
    const started = Date.now();
    const nowMs = (typeof o.now === 'function' ? Number(o.now()) : Number(o.now)) || Date.now();
    const call = typeof o.call === 'function' ? o.call : null;
    const home = o.home || os.homedir();
    const roots = Array.isArray(o.fileRoots) ? o.fileRoots
      : ['Downloads', 'Desktop', 'Documents'].map((dir) => ({ path: path.join(home, dir), label: dir }));
    const exclude = Array.isArray(o.excludeDirs) ? o.excludeDirs : [];
    const left = (ms) => Math.max(1000, Math.min(ms, LIMITS.totalMs - (Date.now() - started)));

    const parts = [
      ['Gmail', LIMITS.gmailMs, (out, errs) => (call ? gatherEmail(call, out, errs) : null)],
      ['Calendar', LIMITS.calendarMs, (out, errs) => (call ? gatherCalendar(call, nowMs, out, errs) : null)],
      ['Files', LIMITS.filesMs, (out, errs) => gatherFiles({ home, roots, exclude, nowMs, deadline: started + LIMITS.filesMs - 1500 }, out, errs)],
    ];
    const results = await Promise.all(parts.map(async ([name, ms, run]) => {
      const out = []; const errs = [];
      try { await withTimeout(Promise.resolve().then(() => run(out, errs)), left(ms), `${name} took too long and was skipped this time.`); }
      catch (err) { return { out: [], errs: [...errs, errText(err, `${name} could not be read.`)] }; }
      return { out, errs };
    }));
    for (const r of results) { signals.push(...r.out); errors.push(...r.errs); }
  } catch (err) { errors.push(errText(err, 'Signals could not be gathered.')); }
  return { signals, errors };
}

module.exports = {
  gather,
  _internals: { LIMITS, clip, clipText, parseAddress, isSecretName, excerptOf, gatherEmail, gatherCalendar, gatherFiles, withTimeout },
};
