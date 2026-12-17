// saved.js - the Editor tab (main process): links, emails, events and notes kept for later, in userFile('saved.json').
// They come from the Save button in Search and Inbox, from notes approved on the Dashboard, and from the Editor page itself.
// IPC: saved:list, saved:add, saved:remove. Broadcast: saved:changed.
const crypto = require('crypto');

const KINDS = ['link', 'email', 'event', 'note'];
const MAX_ITEMS = 2000;
const text = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
const webLink = (v) => { try { const u = new URL(String(v || '').trim()); return /^https?:$/.test(u.protocol) ? u.toString() : ''; } catch { return ''; } };

// The page's own title for a link pasted by hand; its address when the page cannot be read.
async function titleOf(url) {
  const plain = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'text/html' } });
    if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return plain;
    const m = /<title[^>]*>([^<]*)/i.exec((await res.text()).slice(0, 300000));
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    const title = m && m[1].replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) || 32) : named[e.toLowerCase()] || all));
    return text((title || '').replace(/\s+/g, ' '), 200) || plain;
  } catch { return plain; }
}

function register({ handle, broadcast, userFile, readJson, writeJson }) {
  const file = () => userFile('saved.json');
  const load = () => { const d = readJson(file(), {}); return Array.isArray(d.items) ? d.items : []; };
  const save = (items) => { writeJson(file(), { items: items.slice(0, MAX_ITEMS) }); broadcast('saved:changed', {}); };

  // { kind, title, detail, url, source }, or { text } typed on the page: an address becomes a link, the rest a note.
  async function add(input) {
    let o = input && typeof input === 'object' ? input : {};
    if (o.text !== undefined) {
      const typed = text(o.text, 5000);
      const url = /^\S+$/.test(typed) ? webLink(typed) || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(typed) ? webLink(`https://${typed}`) : '') : '';
      if (url && !load().some((x) => x.url === url)) o = { kind: 'link', url, title: await titleOf(url), source: 'Added by you' };
      else if (url) o = { kind: 'link', url };
      else { const [first, ...rest] = typed.split('\n'); o = { kind: 'note', title: first, detail: rest.join('\n'), source: 'Added by you' }; }
    }
    const kind = KINDS.includes(o.kind) ? o.kind : 'link';
    const url = webLink(o.url);
    const items = load();
    const already = url && items.find((x) => x.url === url);
    if (already) return already;
    if (kind !== 'note' && !url) throw new Error('Only things with a web address can be saved.');
    const item = { id: /^s_\w{6,40}$/.test(o.id) ? o.id : `s_${crypto.randomBytes(8).toString('hex')}`, kind, title: text(o.title, 500) || url, detail: text(o.detail, 5000), url, source: text(o.source, 120),
      savedAt: Number(o.savedAt) || Date.now() };
    if (!item.title) throw new Error('Type something to save.');
    save([item, ...items.filter((x) => x.id !== item.id)].sort((a, b) => b.savedAt - a.savedAt));
    return item;
  }
  function remove(id) { save(load().filter((x) => x.id !== String(id))); return true; }

  handle('saved:list', () => load());
  handle('saved:add', add);
  handle('saved:remove', remove);
}

module.exports = { register };
