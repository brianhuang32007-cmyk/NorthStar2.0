// gmail.js - Northstar Inbox backend (main process): the user's Gmail, read-only.
//
//   gmail:status      -> { configured, signedIn, connected, email, error, fake }
//   gmail:connect     -> status (opens the browser for Google sign-in / Gmail permission)
//   gmail:disconnect  -> status
//   gmail:list({ view, pageToken }) -> { messages: [Summary], fetchedAt, nextPageToken }   view: inbox | unread | starred | important | sent
//   gmail:get(id)     -> Message (a Summary plus to, body, link)
//   gmail:thread(threadId) -> { id, subject, messages: [Message + html, cc, messageId, references] } oldest first
//   gmail:send({ to, cc, subject, body, threadId, inReplyTo, references }) -> { ok, id, threadId }
//   gmail:write(opts)   -> { ok, subject, body, error }   AI drafting (gmail-ai.js); nothing is sent by it
//   gmail:classify([Summary]) -> { labels: { [id]: { category, priority, needsReply } }, error }
//                        AI sorting for the page's filters (gmail-ai.js). Labels are remembered by
//                        message id (ids and labels only, never mail text) so each message is sorted once.
//
// Summary = { id, threadId, from, fromEmail, subject, preview, time (ms), unread, starred }
// Mail is the user's private data: nothing here is logged or written to disk.
// NORTHSTAR_FAKE_GMAIL=1 serves sample mail without Google ("disconnected" = not connected).

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const VIEWS = {
  inbox: { labelIds: ['INBOX'] },
  unread: { labelIds: ['INBOX', 'UNREAD'] },
  starred: { labelIds: ['STARRED'] },
  important: { labelIds: ['IMPORTANT'] },
  sent: { labelIds: ['SENT'] },
};
const MAX_LIST = 50;          // messages per page; scrolling to the end asks for the next page (pageToken)
const MAX_BODY = 200000;
const fail = (message, extra) => { throw Object.assign(new Error(message), extra || {}); };

// ----- pure helpers (exported for tests) ------------------------------------------------

function header(payload, name) {
  const list = (payload && Array.isArray(payload.headers)) ? payload.headers : [];
  const hit = list.find((h) => h && typeof h.name === 'string' && h.name.toLowerCase() === name);
  return hit && typeof hit.value === 'string' ? hit.value : '';
}

// '"Maya Lee" <maya@example.com>' -> { name: 'Maya Lee', email: 'maya@example.com' }
function parseAddress(value) {
  const text = String(value || '').trim();
  const angle = /^(.*?)<([^<>\s]+@[^<>\s]+)>\s*$/.exec(text);
  if (angle) {
    const name = angle[1].trim().replace(/^"(.*)"$/, '$1').trim();
    return { name: name || angle[2], email: angle[2] };
  }
  return { name: text, email: /@/.test(text) ? text : '' };
}

function decodeBase64Url(data) {
  try { return Buffer.from(String(data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return ''; }
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6]|blockquote)\s*>/gi, '\n').replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (m, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } })
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// The readable text of a message: the text/plain part if there is one, otherwise the HTML part as text.
function bodyText(payload) {
  let plain = ''; let html = '';
  const walk = (part, depth) => {
    if (!part || depth > 12) return;
    const type = String(part.mimeType || '').toLowerCase();
    const data = part.body && typeof part.body.data === 'string' ? part.body.data : '';
    const attachment = !!(part.filename && part.filename.length);
    if (data && !attachment) {
      if (type === 'text/plain' && !plain) plain = decodeBase64Url(data);
      else if (type === 'text/html' && !html) html = decodeBase64Url(data);
    }
    (Array.isArray(part.parts) ? part.parts : []).forEach((p) => walk(p, depth + 1));
  };
  walk(payload, 0);
  return (plain.trim() ? plain.replace(/\r\n/g, '\n').trim() : htmlToText(html)).slice(0, MAX_BODY);
}

// The HTML part of a message, if it has one (the renderer sanitises it before showing it).
function bodyHtml(payload) {
  let html = '';
  const walk = (part, depth) => {
    if (!part || depth > 12 || html) return;
    const data = part.body && typeof part.body.data === 'string' ? part.body.data : '';
    if (data && !part.filename && String(part.mimeType || '').toLowerCase() === 'text/html') html = decodeBase64Url(data);
    (Array.isArray(part.parts) ? part.parts : []).forEach((p) => walk(p, depth + 1));
  };
  walk(payload, 0);
  return html.slice(0, 600000);
}

// A plain-text body without the quoted earlier messages ("On ... wrote:" and "> " lines).
function stripQuoted(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (/^On .{4,200} wrote:$/.test(line) || /^-{2,}\s*(Original|Forwarded) message\s*-{2,}$/i.test(line) || /^_{10,}$/.test(line)
      || (/^On .{4,200}$/.test(line) && /wrote:$/.test((lines[i + 1] || '').trim()))) { cut = i; break; }
    if (line.startsWith('>') && lines.slice(i).every((l) => !l.trim() || l.trim().startsWith('>'))) { cut = i; break; }
  }
  return lines.slice(0, cut).filter((l) => !l.trim().startsWith('>')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ----- building a message to send -------------------------------------------------------------
const hasNonAscii = (v) => /[^\x20-\x7e]/.test(v);
const encodeWord = (v) => (hasNonAscii(v) ? `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=` : v);
// "Maya Lee <maya@example.com>, bob@example.com" -> validated address list, or throws.
function addressList(value, label, required) {
  const out = [];
  for (const raw of String(value || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const a = parseAddress(raw);
    const email = (a.email || '').trim();
    if (!/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(email)) fail(`"${raw.slice(0, 80)}" is not an email address.`);
    const name = a.name && a.name !== email ? a.name.replace(/[\r\n"<>]/g, ' ').trim() : '';
    out.push(name ? `${hasNonAscii(name) ? encodeWord(name) : `"${name}"`} <${email}>` : email);
    if (out.length > 50) fail('That is too many recipients.');
  }
  if (required && !out.length) fail(`Add at least one ${label} address.`);
  return out;
}
function buildMime({ to, cc, subject, body, inReplyTo, references }) {
  const clean = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim();
  const id = (v) => (/^<[^<>\s]{1,400}>$/.test(clean(v)) ? clean(v) : '');
  const refs = clean(references).split(/\s+/).filter((r) => /^<[^<>\s]{1,400}>$/.test(r)).slice(-20);
  const head = [`To: ${addressList(to, 'recipient', true).join(', ')}`];
  const ccList = addressList(cc, 'Cc', false);
  if (ccList.length) head.push(`Cc: ${ccList.join(', ')}`);
  head.push(`Subject: ${encodeWord(clean(subject).slice(0, 500))}`);
  if (id(inReplyTo)) { head.push(`In-Reply-To: ${id(inReplyTo)}`); head.push(`References: ${[...refs.filter((r) => r !== id(inReplyTo)), id(inReplyTo)].join(' ')}`); }
  head.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64');
  const text = String(body || '').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  if (!text.trim()) fail('The message is empty.');
  if (text.length > 200000) fail('The message is too long.');
  const encoded = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return `${head.join('\r\n')}\r\n\r\n${encoded}`;
}

function attachments(payload) {
  const out = [];
  const walk = (part, depth) => {
    if (!part || depth > 12 || out.length >= 20) return;
    if (part.filename) out.push(String(part.filename).slice(0, 200));
    (Array.isArray(part.parts) ? part.parts : []).forEach((p) => walk(p, depth + 1));
  };
  walk(payload, 0);
  return out;
}

function summary(item) {
  if (!item || typeof item.id !== 'string' || !item.id) return null;
  const from = parseAddress(header(item.payload, 'from'));
  const labels = Array.isArray(item.labelIds) ? item.labelIds : [];
  const time = Number(item.internalDate) || Date.parse(header(item.payload, 'date')) || 0;
  return { id: item.id, threadId: typeof item.threadId === 'string' ? item.threadId : '',
           from: from.name.slice(0, 200) || '(unknown sender)', fromEmail: from.email.slice(0, 320),
           subject: header(item.payload, 'subject').slice(0, 500) || '(no subject)',
           preview: htmlToText(String(item.snippet || '')).slice(0, 300), time,
           unread: labels.includes('UNREAD'), starred: labels.includes('STARRED') };
}

function apiError(status, data) {
  const detail = String((data && data.error && data.error.message) || '');
  if (status === 401 || (status === 403 && /scope|insufficient|permission/i.test(detail))) return Object.assign(new Error('Gmail access has expired or is missing. Connect Gmail again.'), { reconnect: true });
  if (status === 403 && /has not been used|disabled|not enabled|accessNotConfigured/i.test(detail)) return new Error('The Gmail API is not turned on for your Google project. Enable it in Google Cloud (APIs & Services > Library > Gmail API).');
  if (status === 404) return new Error('That message no longer exists.');
  if (status === 429 || status >= 500 || status === 403) return new Error('Gmail is busy right now. Try again shortly.');
  return new Error(`Gmail could not complete that (${status}).`);
}

// ----- fake mode ----------------------------------------------------------------------------

function fakeMail() {
  const now = Date.now(); const hr = 3600000;
  const mk = (i, from, email, subject, body, ago, extra) => ({ id: `fake-${i}`, threadId: `t${i}`, from, fromEmail: email, subject, preview: body[0].slice(0, 160), time: now - ago * hr,
    unread: false, starred: false, to: 'you@example.com', body: body.join('\n\n'), link: '', attachments: [], labels: ['inbox'], ...(extra || {}) });
  return [
    mk(1, 'Maya', 'maya@example.com', 'Launch checklist: two items still open', ['We are close on the Project Atlas launch. The only things left on the checklist are the pricing page copy and the final sign-off on the release notes.', 'Could you look at the release notes by Thursday noon? Details: https://example.com/release-notes'], 1, { unread: true, labels: ['inbox', 'important'] }),
    mk(2, 'Priya', 'priya@example.com', 'Contract draft v3 for your review', ['Attached is the third draft with the payment terms we discussed last week. Two clauses are highlighted: the notice period and the renewal window.', 'If both look right to you I can send it out for signature on Friday.'], 3, { unread: true, starred: true, attachments: ['contract-v3.pdf'] }),
    mk(3, 'Elena', 'elena@example.com', 'Re: Planning workshop agenda', ['Got it, thanks for the agenda.', 'I will confirm the room and the final attendee list once I hear back from the operations team. Should be tomorrow.'], 26),
    mk(4, 'Finance team', 'finance@example.com', 'Budget sheet: awaiting approvals', ['Your section of the budget sheet is submitted.', 'Two other owners still need to approve before the sheet is locked. You will get a note when it closes.'], 50, { labels: ['inbox', 'important'] }),
    mk(5, 'Aiko', 'aiko@example.com', 'Thanks for the intro', ['We spoke this morning and it was exactly the conversation I needed. I owe you a coffee.'], 74),
    mk(6, 'You', 'you@example.com', 'Re: Thanks for the intro', ['Glad it helped. Coffee next week?'], 73, { labels: ['sent'] }),
  ];
}

function registerFake(deps) {
  const mode = () => process.env.NORTHSTAR_FAKE_GMAIL || '';
  const mail = fakeMail();
  if (mode() === 'many') {                 // dev aid: lots of older mail, to test paging
    for (let i = 0; i < 130; i += 1) {
      const base = mail[mail.length - 1];
      mail.push({ ...base, id: `fake-old-${i}`, threadId: `fake-old-${i}`, from: `Sender ${i + 1}`, fromEmail: `sender${i + 1}@example.com`,
        subject: `Older message ${i + 1}`, preview: 'An older sample message.', body: 'An older sample message.', time: base.time - (i + 1) * 3600000 * 9, unread: false, starred: false, labels: ['inbox'] });
    }
  }
  const on = () => mode() !== 'disconnected';
  const status = () => ({ configured: true, signedIn: on(), connected: on(), email: on() ? 'sample@example.com' : '', error: '', fake: true });
  const pick = (view) => mail.filter((m) => (view === 'unread' ? m.unread && m.labels.includes('inbox') : view === 'starred' ? m.starred : m.labels.includes(view)));
  deps.handle('gmail:status', () => status());
  deps.handle('gmail:connect', () => { deps.broadcast('gmail:changed', {}); return status(); });
  deps.handle('gmail:disconnect', () => { deps.broadcast('gmail:changed', {}); return status(); });
  const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const matchQ = (m, q) => { const w = words(q); const hay = `${m.subject} ${m.from} ${m.preview} ${m.body}`.toLowerCase(); return w.some((x) => hay.includes(x)); };
  deps.handle('gmail:list', (opts) => {
    if (!on()) return { messages: [], fetchedAt: 0, nextPageToken: '' };
    const all = (opts && opts.q ? mail.filter((m) => matchQ(m, opts.q)) : pick(VIEWS[opts && opts.view] ? opts.view : 'inbox')).map(({ to, body, link, attachments: a, labels, ...s }) => s);
    if (opts && opts.q) return { messages: all, fetchedAt: Date.now(), nextPageToken: '' };
    const from = Number((opts && opts.pageToken) || 0) || 0;                    // pages of MAX_LIST, like Gmail
    const next = from + MAX_LIST < all.length ? String(from + MAX_LIST) : '';
    return { messages: all.slice(from, from + MAX_LIST), fetchedAt: Date.now(), nextPageToken: next };
  });
  deps.handle('gmail:get', (id) => { const m = mail.find((x) => x.id === id); if (!m) fail('That message no longer exists.'); const { labels, ...rest } = m; return rest; });
  const asThread = (m, extra) => ({ ...m, cc: '', replyTo: '', text: m.body, html: '', messageId: `<${m.id}@example.com>`, references: '', mine: m.fromEmail === 'you@example.com', ...(extra || {}) });
  deps.handle('gmail:thread', (id) => {
    const hit = mail.filter((m) => m.threadId === id);
    if (!hit.length) fail('That conversation no longer exists.');
    const list = hit.map((m) => asThread(m));
    if (id === 't1') {   // a three-message conversation, to show the thread view
      list.unshift(asThread(mail[0], { id: 'fake-1a', from: 'You', fromEmail: 'you@example.com', mine: true, time: mail[0].time - 5 * 3600000, body: 'Hi Maya,\n\nWhere are we on the Atlas launch checklist? Anything you need from me this week?', text: 'Hi Maya,\n\nWhere are we on the Atlas launch checklist? Anything you need from me this week?', unread: false }));
      list.unshift(asThread(mail[0], { id: 'fake-1b', time: mail[0].time - 26 * 3600000, body: 'Sharing the first pass of the launch checklist. Twelve items, nine done.', text: 'Sharing the first pass of the launch checklist. Twelve items, nine done.', unread: false }));
    }
    return { id, subject: hit[0].subject, messages: list.sort((a, b) => a.time - b.time), link: `https://mail.google.com/mail/u/0/#all/${id}` };
  });
  deps.handle('gmail:send', (input) => { buildMime(input || {}); deps.broadcast('gmail:changed', {}); return { ok: true, id: `fake-sent-${Date.now()}`, threadId: (input && input.threadId) || '' }; });
  deps.handle('gmail:write', (o) => {
    const opts = o || {};
    if (!opts.instruction && !opts.body) return { ok: false, subject: '', body: '', error: 'Tell AI what the email should say.' };
    const base = opts.task === 'polish' || opts.task === 'revise' ? String(opts.body || '') : `Hi,\n\n${String(opts.instruction || opts.body || '').trim()}\n\nBest,\nSample`;
    return { ok: true, subject: opts.subject || 'A note from me', body: opts.task === 'revise' ? `${base}\n\n(Revised: ${String(opts.instruction || '').slice(0, 80)})` : base, error: '' };
  });
  const fakeLabels = { 'fake-1': ['person', true, true], 'fake-2': ['person', true, true], 'fake-3': ['event', false, false], 'fake-4': ['automated', false, false], 'fake-5': ['person', false, false], 'fake-6': ['person', false, false] };
  const fillerLabel = (id) => { const n = Number(String(id).replace(/\D/g, '')) || 0; return [['newsletter', 'automated', 'receipt', 'person'][n % 4], false, false]; };
  deps.handle('gmail:classify', (list) => ({ error: '', labels: Object.fromEntries((Array.isArray(list) ? list : []).filter((m) => m && (fakeLabels[m.id] || String(m.id).startsWith('fake-old-')))
    .map((m) => { const l = fakeLabels[m.id] || fillerLabel(m.id); return [m.id, { category: l[0], priority: l[1], needsReply: l[2] }]; })) }));
}

// ----- AI sorting: remembered per message id ----------------------------------------------

function createSorter({ userFile, readJson, writeJson, classify }) {
  const file = () => userFile('gmail-ai.json');
  const MAX = 4000;
  let running = null;
  const load = () => { const d = readJson(file(), {}); return d && typeof d.labels === 'object' && d.labels ? d.labels : {}; };
  const save = (labels) => {
    const keys = Object.keys(labels);
    const kept = keys.length > MAX ? Object.fromEntries(keys.slice(keys.length - MAX).map((k) => [k, labels[k]])) : labels;
    writeJson(file(), { labels: kept });
  };
  async function sort(list) {
    const messages = (Array.isArray(list) ? list : []).filter((m) => m && typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.id)).slice(0, 120)
      .map((m) => ({ id: m.id, from: String(m.from || '').slice(0, 200), fromEmail: String(m.fromEmail || '').slice(0, 320), subject: String(m.subject || '').slice(0, 500), preview: String(m.preview || '').slice(0, 300) }));
    while (running) { try { await running; } catch { /* the earlier run's problem */ } }      // one sort at a time
    const known = load();
    const todo = messages.filter((m) => !known[m.id]);
    let error = '';
    if (todo.length) {
      running = classify({ messages: todo });
      try {
        const res = await running;
        error = res.error || '';
        Object.assign(known, res.labels || {});
        if (Object.keys(res.labels || {}).length) save(known);
      } catch (err) { error = String((err && err.message) || 'Mail could not be sorted just now.'); } finally { running = null; }
    }
    return { error, labels: Object.fromEntries(messages.filter((m) => known[m.id]).map((m) => [m.id, known[m.id]])) };
  }
  const clear = () => { try { writeJson(file(), { labels: {} }); } catch { /* nothing saved */ } };
  return { sort, clear };
}

// ----- real mode ------------------------------------------------------------------------------

function createReal(env) {
  const { request, googleStatus, connectService, setService } = env;
  const broadcast = env.broadcast || (() => {});
  let lastError = '';
  const changed = () => broadcast('gmail:changed', {});

  function status() {
    let g = null;
    try { g = googleStatus(); } catch { g = null; }
    const svc = (g && g.services && g.services.gmail) || {};
    const signedIn = !!(g && g.signedIn);
    return { configured: !!(g && g.configured), signedIn, connected: signedIn && !!svc.granted && !!svc.on,
             email: signedIn && g.profile ? String(g.profile.email || '') : '', error: lastError, fake: false };
  }
  const needConnected = () => { if (!status().connected) fail('Gmail is not connected yet.'); };

  async function call(url) {
    let res;
    try {
      res = await request(url, { signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined });
    } catch (err) {
      if (err && /sign|Google/i.test(String(err.message)) && !/fetch|network|ENOTFOUND|timeout|abort/i.test(String(err.message))) throw err;   // a sign-in problem, said as is
      throw new Error('Gmail could not be reached. Check your internet connection and try again.');
    }
    if (res.ok) { try { return await res.json(); } catch { return null; } }
    let data = null;
    try { data = await res.json(); } catch { /* no details */ }
    throw apiError(res.status, data);
  }

  async function list(opts) {
    needConnected();
    const view = VIEWS[opts && opts.view] ? opts.view : 'inbox';
    try {
      // opts.q: a Gmail search (used by Northstar Search); otherwise one of the inbox views.
      const q = opts && typeof opts.q === 'string' ? opts.q.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
      const params = new URLSearchParams({ maxResults: String(q ? Math.min(20, MAX_LIST) : MAX_LIST) });
      const pageToken = opts && typeof opts.pageToken === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(opts.pageToken) ? opts.pageToken : '';
      if (pageToken && !q) params.set('pageToken', pageToken);   // the next page, after scrolling to the end
      if (q) params.set('q', q);
      else VIEWS[view].labelIds.forEach((id) => params.append('labelIds', id));
      const data = await call(`${GMAIL}/messages?${params}`) || {};
      const ids = (Array.isArray(data.messages) ? data.messages : []).map((m) => m && m.id).filter((id) => typeof id === 'string').slice(0, MAX_LIST);
      const messages = [];
      for (let i = 0; i < ids.length; i += 6) {          // a few at a time, to stay well inside Gmail's rate limits
        const batch = await Promise.all(ids.slice(i, i + 6).map((id) =>
          call(`${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`).catch(() => null)));
        batch.forEach((item) => { const s = summary(item); if (s) messages.push(s); });
      }
      messages.sort((a, b) => b.time - a.time);
      lastError = '';
      return { messages, fetchedAt: Date.now(), nextPageToken: !q && typeof data.nextPageToken === 'string' ? data.nextPageToken : '' };
    } catch (err) { lastError = err.message; throw err; }
  }

  async function get(id) {
    needConnected();
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) fail('That message no longer exists.');
    const item = await call(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
    const s = summary(item);
    if (!s) fail('That message could not be read.');
    const email = status().email;
    return { ...s, to: header(item.payload, 'to').slice(0, 1000), body: bodyText(item.payload) || s.preview, attachments: attachments(item.payload),
             link: `https://mail.google.com/mail/u/${email ? encodeURIComponent(email) : 0}/#all/${encodeURIComponent(s.threadId || s.id)}` };
  }

  async function thread(threadId) {
    needConnected();
    if (typeof threadId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(threadId)) fail('That conversation no longer exists.');
    const data = await call(`${GMAIL}/threads/${encodeURIComponent(threadId)}?format=full`);
    const email = status().email;
    const messages = (data && Array.isArray(data.messages) ? data.messages : []).slice(-60).map((item) => {
      const s = summary(item);
      if (!s) return null;
      const text = bodyText(item.payload);
      return { ...s, to: header(item.payload, 'to').slice(0, 1000), cc: header(item.payload, 'cc').slice(0, 1000), replyTo: header(item.payload, 'reply-to').slice(0, 400),
               body: text || s.preview, text: stripQuoted(text) || text || s.preview, html: bodyHtml(item.payload), attachments: attachments(item.payload),
               messageId: header(item.payload, 'message-id').slice(0, 400), references: header(item.payload, 'references').slice(0, 4000),
               mine: !!email && s.fromEmail.toLowerCase() === email.toLowerCase() };
    }).filter(Boolean).sort((a, b) => a.time - b.time);
    if (!messages.length) fail('That conversation could not be read.');
    return { id: threadId, subject: messages[0].subject, messages,
             link: `https://mail.google.com/mail/u/${email ? encodeURIComponent(email) : 0}/#all/${encodeURIComponent(threadId)}` };
  }

  // Sends one message. Only ever called from the composer's Send button, after the user has read it.
  async function send(input) {
    needConnected();
    const m = input && typeof input === 'object' ? input : {};
    const raw = Buffer.from(buildMime(m), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const payload = { raw };
    if (typeof m.threadId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.threadId)) payload.threadId = m.threadId;
    let res;
    try {
      res = await request(`${GMAIL}/messages/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined });
    } catch (err) { throw new Error('Gmail could not be reached, so the message was not sent. Check your connection and try again.'); }
    let data = null;
    try { data = await res.json(); } catch { /* no details */ }
    if (!res.ok) {
      const e = apiError(res.status, data);
      if (e.reconnect) throw new Error('Northstar does not have permission to send mail yet. Disconnect and connect Gmail again to grant it.');
      throw e;
    }
    changed();
    return { ok: true, id: String((data && data.id) || ''), threadId: String((data && data.threadId) || '') };
  }

  async function connect() {
    if (!status().configured) fail('Google sign-in is not set up yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to northstar-ui/.env and restart Northstar, then connect Gmail again.');
    try { await connectService('gmail'); lastError = ''; } finally { changed(); }
    const s = status();
    if (!s.connected) fail('Gmail access was not granted.');
    return s;
  }

  async function disconnect() {
    if (status().signedIn) await setService('gmail', false);
    lastError = '';
    changed();
    return status();
  }

  return { status, list, get, thread, send, connect, disconnect };
}

function register(deps) {
  if (process.env.NORTHSTAR_FAKE_GMAIL) { registerFake(deps); return; }
  const g = deps.google || {};
  const need = (name) => (typeof g[name] === 'function' ? g[name] : () => fail('Google sign-in is not ready yet.'));
  const real = createReal({
    request: (url, options) => need('request')(url, options),
    googleStatus: () => need('status')(),
    connectService: (name) => need('connectService')(name),
    setService: (name, on) => need('setService')(name, on),
    broadcast: deps.broadcast,
  });
  deps.handle('gmail:status', () => real.status());
  deps.handle('gmail:connect', () => real.connect());
  deps.handle('gmail:disconnect', () => real.disconnect());
  deps.handle('gmail:list', (opts) => real.list(opts));
  deps.handle('gmail:get', (id) => real.get(id));
  deps.handle('gmail:thread', (id) => real.thread(id));
  deps.handle('gmail:send', (input) => real.send(input));
  deps.handle('gmail:write', (opts) => { if (!real.status().connected) fail('Gmail is not connected yet.'); const o = opts && typeof opts === 'object' ? opts : {};
    let name = ''; try { const g2 = need('status')(); name = (g2.profile && (g2.profile.givenName || g2.profile.name)) || ''; } catch { /* no name */ }
    return require('./gmail-ai').write({ task: o.task, to: o.to, instruction: o.instruction, subject: o.subject, body: o.body, thread: o.thread, senderName: name, claudeBinary: deps.claudeBinary }); });
  const sorter = createSorter({ userFile: deps.userFile, readJson: deps.readJson, writeJson: deps.writeJson,
    classify: ({ messages }) => require('./gmail-ai').classify({ messages, claudeBinary: deps.claudeBinary }) });
  deps.handle('gmail:classify', (list) => { if (!real.status().connected) fail('Gmail is not connected yet.'); return sorter.sort(list); });
}

module.exports = { register, createReal, createSorter, buildMime, addressList, stripQuoted, bodyHtml, parseAddress, bodyText, htmlToText, summary, apiError, header, VIEWS };
