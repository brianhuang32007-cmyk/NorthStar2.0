// starship/pages/inbox.js - Northstar Inbox page: the user's Gmail (read-only for now).
// Data comes from ctx.api.gmail (gmail.js). State lives in ctx.store: view, selected,
// lists (per view), messages (full bodies by id), status. Mail text is untrusted: it is only
// ever inserted as text. See main/starship/README.md for the page contract.
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const VIEWS = [
    { id: 'inbox', label: 'Inbox', hint: 'Everything in your inbox' },
    { id: 'unread', label: 'Unread', hint: 'Inbox messages you have not opened' },
    { id: 'starred', label: 'Starred', hint: 'Messages you starred in Gmail' },
    { id: 'important', label: 'Important', hint: 'What Gmail marks as important' },
    { id: 'sent', label: 'Sent', hint: 'Messages you sent' },
  ];

  const SORTS = [
    { id: 'newest', label: 'Newest first' },
    { id: 'oldest', label: 'Oldest first' },
    { id: 'unread', label: 'Unread first' },
    { id: 'sender', label: 'Sender A to Z' },
  ];
  // AI filters: applied on top of the chosen mailbox. test(label) decides what stays.
  const FILTERS = [
    { id: 'all', label: 'All mail', hint: 'No AI filter', test: () => true },
    { id: 'priority', label: 'Priority', hint: 'Needs your reply, or an important event or deadline. Bots, spam, subscriptions and routine class notices are left out.', test: (l) => !!l && l.priority },
    { id: 'reply', label: 'Needs reply', hint: 'A real person is waiting for your answer.', test: (l) => !!l && l.needsReply },
    { id: 'event', label: 'Events and deadlines', hint: 'Interviews, meetings, due dates and schedule changes.', test: (l) => !!l && l.category === 'event' },
    { id: 'person', label: 'People', hint: 'Written to you by a real person.', test: (l) => !!l && l.category === 'person' },
    { id: 'class', label: 'Classes', hint: 'Routine course and school notifications.', test: (l) => !!l && l.category === 'class' },
    { id: 'subscription', label: 'Subscriptions', hint: 'Newsletters, marketing and product updates.', test: (l) => !!l && l.category === 'subscription' },
    { id: 'receipt', label: 'Receipts', hint: 'Receipts, orders, shipping and bank notices.', test: (l) => !!l && l.category === 'receipt' },
    { id: 'automated', label: 'Automated and spam', hint: 'Machine-sent alerts, codes and junk.', test: (l) => !!l && (l.category === 'automated' || l.category === 'spam') },
  ];
  const CATEGORY_NAME = { person: 'Person', event: 'Event', class: 'Class', subscription: 'Subscription', receipt: 'Receipt', automated: 'Automated', spam: 'Spam' };

  function svg(paths) {
    const s = document.createElementNS(NS, 'svg');
    const attrs = { viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    Object.keys(attrs).forEach((k) => s.setAttribute(k, attrs[k]));
    paths.forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }
  const ICON = {
    email: ['M3.5 6.5h17v11h-17z', 'M3.5 7l8.5 6.5L20.5 7'],
    pen: ['M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z', 'M14 6.5l3.5 3.5'],
    inbox: ['M4 13l2.5-8h11L20 13v6H4z', 'M4 13h5a3 3 0 006 0h5'],
    dot: ['M12 8.5a3.500 3.500 0 100 7 3.500 3.500 0 000-7z'],
    star: ['M12 4l2.400 5 5.400.700-4 3.800 1 5.400L12 16.300 7.200 18.900l1-5.400-4-3.800 5.400-.700z'],
    flag: ['M6 21V4', 'M6 5h11l-2.500 4 2.500 4H6'],
    send: ['M4 12l16-7.500-5.500 16-3-6.500z', 'M11.500 14l4-4.500'],
    refresh: ['M19 12a7 7 0 11-2.050-4.950', 'M19 5v4h-4'],
    clip: ['M8 12.500l5.500-5.500a2.800 2.800 0 014 4L10 18.500a4.500 4.500 0 01-6.400-6.400L11 4.700'],
    out: ['M14 5h5v5', 'M19 5l-8 8', 'M18 14v4.500H5.500V6H10'],
    down: ['M6.500 9.500l5.500 5.500 5.500-5.500'],
    sort: ['M7 5v14', 'M4 16l3 3 3-3', 'M13 7h7', 'M13 12h5', 'M13 17h3'],
    spark: ['M12 3l1.900 5.300L19 10l-5.100 1.700L12 17l-1.900-5.300L5 10l5.100-1.700z'],
  };
  const VIEW_ICON = { inbox: 'inbox', unread: 'dot', starred: 'star', important: 'flag', sent: 'send' };

  function when(ms) {
    if (!ms) return '';
    const d = new Date(ms); const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    if (now - d < 6 * 86400000) return d.toLocaleDateString(undefined, { weekday: 'short' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }
  const fullWhen = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const clean = (err, fallback) => String((err && err.message) || fallback || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');

  function build(ctx) {
    const h = ctx.h;
    const store = ctx.store;
    const api = (ctx.api && ctx.api.gmail) || null;
    store.view = VIEWS.some((v) => v.id === store.view) ? store.view : 'inbox';
    store.lists = store.lists || {};          // view -> { messages, loading, error }
    store.full = store.full || {};            // id -> full message
    store.read = store.read || {};
    store.status = store.status || null;
    // Reading size for emails (zoom in / out), remembered on this Mac.
    const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8];
    if (!ZOOMS.includes(store.zoom)) { let z = 1; try { z = Number(localStorage.getItem('northstar.mailZoom')) || 1; } catch (err) { /* default */ } store.zoom = ZOOMS.includes(z) ? z : 1; }
    function setZoom(step) {
      const at = ZOOMS.indexOf(store.zoom);
      store.zoom = step === 0 ? 1 : ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + step))];
      try { localStorage.setItem('northstar.mailZoom', String(store.zoom)); } catch (err) { /* not remembered */ }
      paintReader();
    }
    store.sort = SORTS.some((x) => x.id === store.sort) ? store.sort : 'newest';
    store.filter = FILTERS.some((x) => x.id === store.filter) ? store.filter : 'priority';   // AI filter on top of the mailbox
    store.labels = store.labels || {};        // id -> { category, priority, needsReply } from AI
    store.ai = store.ai || { busy: false, error: '' };
    if (store.selected === undefined) store.selected = null;

    const connected = () => !!(store.status && store.status.connected);

    // ---- header: title, account, actions ----
    const refreshBtn = h('button', { type: 'button', class: 'ss-btn ss-inb-refresh', onclick: () => load(store.view, true) }, svg(ICON.refresh), 'Refresh');
    const connEl = h('div', { class: 'ss-inb-account' });
    const head = h('header', { class: 'ss-inb-head' },
      h('div', null,
        h('div', { class: 'ss-eyebrow' }, 'Gmail'),
        h('div', { class: 'ss-inb-title-row' }, h('h1', { class: 'ss-h1' }, 'Inbox'))),
      h('div', { class: 'ss-inb-head-side' },
        connEl, refreshBtn,
        h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-inb-compose', onclick: () => compose(null) }, svg(ICON.pen), 'Compose')));

    // ---- toolbar: mailbox and sort drop-downs, then the AI filters ----
    // A button that opens a small menu. choose(id) is called with the picked option.
    function dropdown(icon, options, current, choose, label) {
      const text = h('span', { class: 'ss-inb-drop-text' });
      const menu = h('div', { class: 'ss-inb-menu', role: 'menu', hidden: true });
      const btn = h('button', { type: 'button', class: 'ss-inb-drop', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label,
        onclick: (e) => { e.stopPropagation(); toggle(menu.hidden); } }, svg(ICON[icon]), text, svg(ICON.down));
      const wrap = h('div', { class: 'ss-inb-dropwrap' }, btn, menu);
      const away = (e) => { if (!wrap.contains(e.target)) toggle(false); };
      function toggle(open) {
        menu.hidden = !open; btn.setAttribute('aria-expanded', String(open));
        if (open) { document.addEventListener('mousedown', away, true); const on = menu.querySelector('[aria-checked="true"]'); if (on) on.focus(); }
        else document.removeEventListener('mousedown', away, true);
      }
      wrap.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menu.hidden) { e.stopPropagation(); toggle(false); btn.focus(); }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !menu.hidden) {
          e.preventDefault();
          const items = [...menu.querySelectorAll('button')]; const at = items.indexOf(document.activeElement);
          items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
        }
      });
      function paintDrop() {
        const cur = current();
        text.textContent = (options.find((o) => o.id === cur) || options[0]).label;
        menu.replaceChildren(...options.map((o) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(o.id === cur), class: 'ss-inb-menu-item',
          onclick: () => { toggle(false); btn.focus(); choose(o.id); } }, h('span', null, o.label), o.hint ? h('small', null, o.hint) : null)));
      }
      return { el: wrap, paint: paintDrop, btn };
    }
    const boxDrop = dropdown('inbox', VIEWS, () => store.view, (id) => { store.view = id; store.selected = null; paint(); load(id, false); }, 'Mailbox');
    const sortDrop = dropdown('sort', SORTS, () => store.sort, (id) => { store.sort = id; paint(); }, 'Sort order');
    const filterEls = {};
    const filterRow = h('div', { class: 'ss-inb-filters', role: 'group', 'aria-label': 'AI filters' }, FILTERS.map((f) => {
      const count = h('span', { class: 'ss-inb-filter-count' });
      const b = h('button', { type: 'button', class: 'ss-chip ss-inb-filter', title: f.hint, onclick: () => { store.filter = f.id; store.selected = null; paint(); } },
        f.id === 'all' ? null : svg(ICON.spark), f.label, count);
      filterEls[f.id] = { b, count };
      return b;
    }));
    const aiNote = h('div', { class: 'ss-inb-ainote', 'aria-live': 'polite' });
    const bar = h('div', { class: 'ss-inb-bar' },
      h('div', { class: 'ss-inb-bar-row' }, boxDrop.el, sortDrop.el, aiNote),
      filterRow);

    // ---- list and reader ----
    const listTitle = h('h2', { class: 'ss-h2' });
    const listHint = h('div', { class: 'ss-inb-list-hint' });
    const listEl = h('div', { class: 'ss-inb-rows', role: 'listbox', 'aria-label': 'Messages' });
    listEl.addEventListener('scroll', () => { if (listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 240) loadMore(); }, { passive: true });
    const list = h('section', { class: 'ss-panel ss-inb-list' }, h('div', { class: 'ss-inb-list-head' }, listTitle, listHint), listEl);
    const reader = h('section', { class: 'ss-panel ss-inb-reader' });

    const root = h('div', { class: 'ss-inb ss-inb-enter' }, head, bar, h('div', { class: 'ss-inb-body' }, list, reader));
    setTimeout(() => root.classList.remove('ss-inb-enter'), 1400);   // entry animation plays once

    const note = (icon, title, text, action) => h('div', { class: 'ss-inb-empty' },
      h('span', { class: 'ss-inb-empty-icon' }, svg(ICON[icon])),
      h('div', { class: 'ss-h2' }, title), text ? h('p', null, text) : null, action || null);
    const small = (text, action) => h('div', { class: 'ss-inb-none' }, h('span', { class: 'ss-inb-empty-icon' }, svg(ICON.inbox)), h('span', null, text), action || null);

    // ---- connection ----
    function paintConn() {
      const s = store.status;
      const on = connected();
      const stateText = !s ? 'Checking' : on ? 'Connected' : !s.configured ? 'Google sign-in not set up' : 'Not connected';
      let action = null;
      if (s && on) {
        const armed = store.armed && Date.now() - store.armed < 4000;
        action = h('button', { type: 'button', class: 'ss-inb-account-btn', title: 'Northstar forgets its Gmail access. Your mail stays in Gmail.',
          onclick: () => { if (!armed) { store.armed = Date.now(); paintConn(); setTimeout(paintConn, 4100); return; } store.armed = 0; doDisconnect(); } }, armed ? 'Confirm' : 'Disconnect');
      } else if (s && s.configured) action = h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: doConnect }, 'Connect');
      connEl.replaceChildren(
        h('span', { class: 'ss-inb-account-state', title: on && s.email ? String(s.email) : stateText },
          h('i', { class: 'ss-inb-dot' + (on ? ' ss-inb-dot-on' : '') }),
          on && s.email ? String(s.email) : stateText, s && s.fake ? h('em', null, 'Test data') : null),
        ...(action ? [action] : []));   // replaceChildren would print a null as the text "null"
    }
    function doConnect() {
      if (!api) return;
      ctx.toast('Finish connecting Gmail in your browser.');
      api.connect().then((s) => { store.status = s; store.lists = {}; paint(); load(store.view, true); ctx.toast('Gmail is connected.'); })
        .catch((err) => { ctx.toast(clean(err, 'Gmail could not be connected.')); refreshStatus(); });
    }
    function doDisconnect() {
      if (!api) return;
      api.disconnect().then((s) => { store.status = s; store.lists = {}; store.full = {}; store.selected = null; paint(); ctx.toast('Gmail is disconnected.'); })
        .catch((err) => ctx.toast(clean(err, 'Gmail could not be disconnected.')));
    }
    function refreshStatus() {
      if (!api) { store.status = { configured: false, connected: false }; paint(); return Promise.resolve(); }
      return api.status().then((s) => { store.status = s; }).catch(() => { store.status = store.status || { configured: false, connected: false }; }).then(() => { paint(); });
    }

    // ---- loading ----
    function load(view, force) {
      if (!api || !connected()) return;
      const cur = store.lists[view] || (store.lists[view] = { messages: null, loading: false, error: '' });
      if (cur.loading || (cur.messages && !force)) return;
      cur.loading = true; cur.error = ''; paint();
      api.list({ view }).then((res) => { cur.messages = (res && Array.isArray(res.messages)) ? res.messages : []; cur.next = (res && res.nextPageToken) || ''; })
        .catch((err) => { cur.error = clean(err, 'Your mail could not be loaded.'); })
        .then(() => { cur.loading = false; paint(); sortWithAi(cur.messages); });
    }
    // Scrolling to the end of the list loads the next page (50 more); AI then sorts the new ones.
    function loadMore() {
      const view = store.view;
      const cur = store.lists[view];
      if (!api || !cur || !cur.next || cur.loading || cur.more) return;
      cur.more = true; paint();
      api.list({ view, pageToken: cur.next }).then((res) => {
        const have = new Set((cur.messages || []).map((m) => m.id));
        const fresh = ((res && Array.isArray(res.messages)) ? res.messages : []).filter((m) => m && !have.has(m.id));
        cur.messages = (cur.messages || []).concat(fresh);
        cur.next = (res && res.nextPageToken) || '';
      }).catch((err) => { ctx.toast(clean(err, 'More mail could not be loaded.')); })
        .then(() => { cur.more = false; paint(); sortWithAi(cur.messages); });
    }
    // Ask AI to sort any messages it has not seen (the backend remembers each message's label).
    function sortWithAi(messages) {
      store.aiAsked = store.aiAsked || {};                       // each message is asked about once, so a skipped one cannot loop
      const todo = (messages || []).filter((m) => !store.labels[m.id] && !store.aiAsked[m.id]);
      if (!api || typeof api.classify !== 'function' || !todo.length || store.ai.busy) return;
      store.ai = { busy: true, error: '' }; paint();
      todo.forEach((m) => { store.aiAsked[m.id] = true; });
      api.classify(todo.map((m) => ({ id: m.id, from: m.from, fromEmail: m.fromEmail, subject: m.subject, preview: m.preview })))
        .then((res) => { Object.assign(store.labels, (res && res.labels) || {}); store.ai = { busy: false, error: (res && res.error) || '' };
          if (store.ai.error) todo.forEach((m) => { delete store.aiAsked[m.id]; }); })       // a failed sort is tried again later
        .catch((err) => { store.ai = { busy: false, error: clean(err, 'Mail could not be sorted just now.') }; todo.forEach((m) => { delete store.aiAsked[m.id]; }); })
        .then(() => { paint(); const cur = store.lists[store.view]; if (cur && cur.messages && cur.messages.some((m) => !store.labels[m.id] && !store.aiAsked[m.id]) && !store.ai.error) sortWithAi(cur.messages); });
    }
    // The mailbox's messages after the AI filter and the chosen sort.
    function shown() {
      const cur = store.lists[store.view];
      const f = FILTERS.find((x) => x.id === store.filter) || FILTERS[0];
      const items = ((cur && cur.messages) || []).filter((m) => f.test(store.labels[m.id]));
      const by = { newest: (a, b) => b.time - a.time, oldest: (a, b) => a.time - b.time,
        unread: (a, b) => (isUnread(b) - isUnread(a)) || (b.time - a.time), sender: (a, b) => String(a.from).localeCompare(String(b.from)) || (b.time - a.time) };
      return items.slice().sort(by[store.sort] || by.newest);
    }
    // Loads the whole conversation a message belongs to (kept by thread id).
    function openMessage(id) {
      const cur = store.lists[store.view];
      const m = cur && cur.messages ? cur.messages.find((x) => x.id === id) : null;
      const key = (m && m.threadId) || id;
      if (!api || store.full[key]) return;
      store.full[key] = { loading: true };
      const ask = typeof api.thread === 'function' && m && m.threadId ? api.thread(m.threadId)
        : api.get(id).then((one) => ({ id: key, subject: one.subject, link: one.link, messages: [{ ...one, text: one.body, html: '', cc: '', messageId: '', references: '', mine: false }] }));
      ask.then((t) => { store.full[key] = t; }).catch((err) => { store.full[key] = { error: clean(err, 'That conversation could not be opened.') }; })
        .then(() => { const now = shown().find((x) => x.id === store.selected); if (now && ((now.threadId || now.id) === key)) paintReader(); });
    }
    // Opens the composer: a new message, or a reply to the conversation t.
    function compose(t) {
      if (!connected()) { ctx.toast('Connect Gmail first.'); return; }
      const Composer = window.NorthstarInboxCompose;
      if (!Composer || typeof Composer.open !== 'function') { ctx.toast('The composer is not available.'); return; }
      let reply = null;
      if (t && Array.isArray(t.messages) && t.messages.length) {
        const last = [...t.messages].reverse().find((x) => !x.mine) || t.messages[t.messages.length - 1];
        const subject = String(t.subject || last.subject || '');
        reply = { threadId: t.id, to: last.mine ? last.to : (last.replyTo || (last.fromEmail ? (last.from && last.from !== last.fromEmail ? `${last.from} <${last.fromEmail}>` : last.fromEmail) : '')),
          subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, inReplyTo: last.messageId || '', references: last.references || '',
          thread: t.messages.slice(-6).map((x) => ({ from: x.mine ? 'me' : x.from, text: String(x.text || x.body || '').slice(0, 3000) })) };
      }
      Composer.open({ ctx, reply, onSent: () => { if (t) delete store.full[t.id]; load(store.view, true); } });
    }
    function select(id) {
      store.selected = id; store.read[id] = true;
      openMessage(id);
      paint();
    }

    // ---- painting ----
    const isUnread = (m) => m.unread && !store.read[m.id];
    function row(m) {
      return h('button', { type: 'button', role: 'option', 'data-id': m.id,
        class: 'ss-inb-row' + (isUnread(m) ? ' ss-inb-unread' : '') + (store.selected === m.id ? ' ss-inb-sel' : ''),
        'aria-selected': store.selected === m.id ? 'true' : 'false', onclick: () => select(m.id) },
      h('span', { class: 'ss-inb-row-top' },
        h('i', { class: 'ss-inb-row-dot' }),
        h('span', { class: 'ss-inb-row-from' }, m.from),
        h('span', { class: 'ss-inb-row-time' }, when(m.time))),
      h('span', { class: 'ss-inb-row-subject' }, m.subject),
      h('span', { class: 'ss-inb-row-preview' }, m.preview),
      store.labels[m.id] ? h('span', { class: 'ss-inb-row-tags' },
        store.labels[m.id].priority ? h('span', { class: 'ss-inb-tag ss-inb-tag-hot' }, 'Priority') : null,
        h('span', { class: 'ss-inb-tag' }, CATEGORY_NAME[store.labels[m.id].category] || '')) : null);
    }
    // Text with web addresses made clickable (opens in the browser).
    const linkify = (text) => String(text).split(/(https?:\/\/[^\s<>"')\]]+)/g).map((part, i) => (i % 2 ? h('a', { class: 'ss-inb-link', href: part, target: '_blank', rel: 'noreferrer' }, part) : part));

    // An HTML email, cleaned and shown in a sandboxed frame (no scripts). Quoted earlier
    // messages are removed, and remote images stay blocked until the reader asks for them.
    function htmlFrame(html, showImages, onBlocked) {
      const Purify = window.DOMPurify;
      if (!Purify || typeof Purify.sanitize !== 'function') return null;
      let safe = '';
      try {
        safe = Purify.sanitize(String(html), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'svg', 'math', 'link', 'meta', 'base', 'audio', 'video', 'source'],
          FORBID_ATTR: ['srcset', 'action', 'formaction', 'background', 'ping'], ALLOW_DATA_ATTR: false });
      } catch (err) { return null; }
      const box = document.createElement('template');
      box.innerHTML = safe;
      box.content.querySelectorAll('.gmail_quote, .gmail_extra, .gmail_attr, blockquote[type="cite"], .yahoo_quoted, #divRplyFwdMsg, #appendonsend, .moz-cite-prefix').forEach((el) => el.remove());
      let blocked = 0;
      box.content.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('src') || '';
        if (/^https?:/i.test(src) && !showImages) { img.removeAttribute('src'); img.setAttribute('alt', img.getAttribute('alt') || ''); blocked += 1; }
        else if (!/^(https?:|data:image\/)/i.test(src)) img.remove();
      });
      box.content.querySelectorAll('[style]').forEach((el) => { const st = el.getAttribute('style') || ''; if (/url\s*\(|expression|position\s*:\s*fixed/i.test(st)) el.setAttribute('style', st.replace(/[^;]*(url\s*\(|expression|position\s*:\s*fixed)[^;]*;?/gi, '')); });
      box.content.querySelectorAll('a[href]').forEach((a) => { if (!/^(https?:|mailto:)/i.test(a.getAttribute('href') || '')) a.removeAttribute('href'); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noreferrer noopener'); });
      if (blocked && typeof onBlocked === 'function') onBlocked(blocked);
      const holder = document.createElement('div');
      holder.append(box.content);
      if (!holder.textContent.trim() && !holder.querySelector('img')) return null;
      const frame = h('iframe', { class: 'ss-inb-msg-frame', sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', title: 'Message', loading: 'lazy' });
      frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>html,body{margin:0;padding:0}body{padding:16px 18px;font:15px/1.55 -apple-system,"Helvetica Neue",Arial,sans-serif;color:#1b1b1f;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}a{color:#b4502c}blockquote{margin:0 0 0 12px;padding-left:12px;border-left:3px solid #ddd;color:#555}pre{white-space:pre-wrap}</style><style>body{zoom:' + (store.zoom || 1) + '}</style></head><body>' + holder.innerHTML + '</body></html>';
      // The frame is as tall as the message inside it (no inner scrollbar, nothing cut off),
      // and follows it when images load or the window is resized.
      const fit = () => { try { const d = frame.contentDocument; if (d && d.body) { frame.style.height = '0px'; frame.style.height = Math.max(40, Math.ceil(Math.max(d.documentElement.scrollHeight, d.body.scrollHeight)) + 2) + 'px'; } } catch (err) { /* not ready */ } };
      frame.addEventListener('load', () => {
        fit(); setTimeout(fit, 300); setTimeout(fit, 1500);
        try { const d = frame.contentDocument; if (d && typeof ResizeObserver === 'function') new ResizeObserver(fit).observe(d.body); d.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit)); } catch (err) { /* sizing stays as measured */ }
      });
      return frame;
    }

    function messageCard(x, t, open) {
      store.openMsgs = store.openMsgs || {};
      store.images = store.images || {};
      const isOpen = store.openMsgs[x.id] !== undefined ? store.openMsgs[x.id] : open;
      const head = h('button', { type: 'button', class: 'ss-inb-msg-head', 'aria-expanded': String(isOpen), onclick: () => { store.openMsgs[x.id] = !isOpen; paintReader(); } },
        h('span', { class: 'ss-inb-avatar' }, String(x.mine ? 'You' : x.from || '?').trim().charAt(0).toUpperCase()),
        h('span', { class: 'ss-inb-msg-who' },
          h('span', { class: 'ss-inb-msg-name' }, x.mine ? 'You' : x.from),
          h('span', { class: 'ss-inb-msg-sub' }, isOpen ? ((x.mine ? '' : (x.fromEmail || '')) + (x.to ? (x.mine || !x.fromEmail ? '' : '  ·  ') + 'to ' + x.to : '') + (x.cc ? '  ·  cc ' + x.cc : '')) : String(x.text || x.preview || '').replace(/\s+/g, ' ').slice(0, 140))),
        h('span', { class: 'ss-inb-msg-time' }, isOpen ? fullWhen(x.time) : when(x.time)));
      if (!isOpen) return h('article', { class: 'ss-inb-msg' + (x.mine ? ' ss-inb-msg-mine' : '') }, head);
      let blocked = 0;
      const frame = x.html ? htmlFrame(x.html, !!store.images[x.id], (n) => { blocked = n; }) : null;
      const content = frame || h('div', { class: 'ss-inb-msg-text' }, linkify(String(x.text || x.body || x.preview || '')));
      const bar = [];
      (Array.isArray(x.attachments) ? x.attachments : []).forEach((name) => bar.push(h('span', { class: 'ss-chip ss-inb-file' }, svg(ICON.clip), name)));
      if (blocked) bar.push(h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: () => { store.images[x.id] = true; paintReader(); } }, `Show ${blocked} image${blocked === 1 ? '' : 's'}`));
      return h('article', { class: 'ss-inb-msg ss-inb-msg-open' + (x.mine ? ' ss-inb-msg-mine' : '') }, head,
        h('div', { class: 'ss-inb-msg-body' }, content, bar.length ? h('div', { class: 'ss-inb-msg-bar' }, bar) : null));
    }

    function paintReader() {
      if (!connected()) { reader.replaceChildren(); reader.hidden = true; return; }
      reader.hidden = false;
      const m = shown().find((x) => x.id === store.selected) || null;
      if (!m) { reader.replaceChildren(note('inbox', 'Nothing selected', 'Choose a conversation to read it here.')); return; }
      const t = store.full[m.threadId || m.id] || {};
      const ready = Array.isArray(t.messages);
      const count = ready ? t.messages.length : 0;
      const keep = reader.querySelector('.ss-inb-thread');
      const top = keep && reader.dataset.thread === String(m.threadId || m.id) ? keep.scrollTop : null;
      let threadEl;
      if (t.error) threadEl = h('div', { class: 'ss-inb-thread' }, h('div', { class: 'ss-inb-msg-text' }, t.error));
      else if (!ready) threadEl = h('div', { class: 'ss-inb-thread' }, h('div', { class: 'ss-inb-msg-text' }, m.preview), h('div', { class: 'ss-inb-faint' }, 'Loading the conversation'));
      else threadEl = h('div', { class: 'ss-inb-thread' }, t.messages.map((x, i) => messageCard(x, t, i === t.messages.length - 1)));
      reader.replaceChildren(
        h('div', { class: 'ss-inb-thread-head' },
          h('div', null,
            h('h2', { class: 'ss-inb-subject' }, (ready && t.subject) || m.subject),
            h('div', { class: 'ss-inb-thread-meta' }, ready ? (count === 1 ? '1 message' : `${count} messages in this conversation`) : '')),
          h('div', { class: 'ss-inb-thread-actions' },
            h('div', { class: 'ss-inb-zoom', role: 'group', 'aria-label': 'Text size' },
              h('button', { type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out', disabled: store.zoom <= ZOOMS[0], onclick: () => setZoom(-1) }, '−'),
              h('button', { type: 'button', class: 'ss-inb-zoom-pct', title: 'Reset to 100%', onclick: () => setZoom(0) }, Math.round(store.zoom * 100) + '%'),
              h('button', { type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in', disabled: store.zoom >= ZOOMS[ZOOMS.length - 1], onclick: () => setZoom(1) }, '+')),
            ready ? h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => compose(t) }, 'Reply') : null,
            ready && t.link ? ctx.saveButton({ kind: 'email', title: t.subject || m.subject, detail: m.preview, url: t.link, source: m.from }, 'ss-btn ss-inb-save') : null,
            ready && t.link ? h('a', { class: 'ss-btn', href: t.link, target: '_blank', rel: 'noreferrer' }, svg(ICON.out), 'Gmail') : null)),
        threadEl);
      reader.dataset.thread = String(m.threadId || m.id);
      reader.style.setProperty('--ss-inb-zoom', String(store.zoom));
      if (top !== null) threadEl.scrollTop = top;
      else if (ready && count > 1) requestAnimationFrame(() => { const last = threadEl.lastElementChild; if (last) threadEl.scrollTop = Math.max(0, last.offsetTop - 12); });
    }

    function paint() {
      const v = VIEWS.find((x) => x.id === store.view);
      const f = FILTERS.find((x) => x.id === store.filter) || FILTERS[0];
      const s = store.status;
      const cur = store.lists[store.view];
      const all = (cur && cur.messages) || [];
      const sorted = all.filter((m) => store.labels[m.id]).length;
      paintConn(); boxDrop.paint(); sortDrop.paint();
      boxDrop.btn.disabled = sortDrop.btn.disabled = refreshBtn.disabled = !connected();
      FILTERS.forEach((x) => {
        const n = x.id === 'all' ? all.length : all.filter((m) => x.test(store.labels[m.id])).length;
        filterEls[x.id].count.textContent = connected() && cur && cur.messages && (x.id === 'all' || sorted) ? String(n) : '';
        filterEls[x.id].b.classList.toggle('ss-inb-chip-on', store.filter === x.id);
        filterEls[x.id].b.setAttribute('aria-pressed', String(store.filter === x.id));
        filterEls[x.id].b.disabled = !connected();
      });
      aiNote.replaceChildren(...(!connected() ? [] : store.ai.busy ? [svg(ICON.spark), 'AI is sorting your mail']
        : store.ai.error ? [store.ai.error, h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: () => { store.ai.error = ''; sortWithAi(all); } }, 'Try again')]
          : all.length && sorted === all.length ? [svg(ICON.spark), 'Sorted by AI'] : []));
      listTitle.textContent = store.filter === 'all' ? v.label : `${f.label} in ${v.label}`;
      listHint.textContent = store.filter === 'all' ? v.hint : f.hint;
      root.classList.toggle('ss-inb-off', !connected());
      const items = shown();
      if (connected() && items.length && !items.some((m) => m.id === store.selected)) { store.selected = items[0].id; store.read[store.selected] = true; openMessage(store.selected); }
      if (!s) listEl.replaceChildren(small('Checking your Gmail connection'));
      else if (!s.configured) listEl.replaceChildren(note('email', 'Set up Google sign-in first', 'The inbox shows your Gmail. Google sign-in has to be set up on this Mac before it can connect: press Profile at the bottom of this window, then open Account.',
        h('button', { type: 'button', class: 'ss-btn', onclick: refreshStatus }, 'Check again')));
      else if (!s.connected) listEl.replaceChildren(note('email', 'Connect Gmail', 'See your inbox here, sorted by AI. Northstar asks Google for permission to read your mail; it cannot send, delete or change anything.',
        h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: doConnect }, 'Connect Gmail')));
      else if (cur && cur.error) listEl.replaceChildren(small(cur.error, h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: () => load(store.view, true) }, 'Retry')));
      else if (!cur || (cur.loading && !cur.messages)) listEl.replaceChildren(small('Loading your mail'));
      else if (!all.length) listEl.replaceChildren(small('No messages in ' + v.label + '.'));
      else if (!items.length) listEl.replaceChildren(small(store.ai.busy && store.filter !== 'all' ? 'AI is sorting your mail' : store.filter !== 'all' && !sorted ? 'Not sorted yet.' : `Nothing in ${f.label} right now.`,
        store.filter !== 'all' ? h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: () => { store.filter = 'all'; paint(); } }, 'Show all mail') : null));
      else {
        // The end of the list: more is loading, can be loaded, or this is everything.
        const more = cur && cur.more ? small('Loading 50 more…')
          : cur && cur.next ? h('div', { class: 'ss-inb-more' }, h('button', { type: 'button', class: 'ss-inb-account-btn', onclick: loadMore }, 'Load 50 more'))
          : null;
        listEl.replaceChildren(...items.map(row), ...(more ? [more] : []));
      }
      listEl.classList.toggle('ss-inb-busy', !!(cur && cur.loading));
      paintReader();
      requestAnimationFrame(fitHeight);
    }

    if (ctx.api && typeof ctx.api.onGmailChanged === 'function') ctx.api.onGmailChanged(() => { refreshStatus().then(() => load(store.view, false)); });
    // The list and the conversation fill the window below the toolbar and scroll inside.
    const bodyEl = root.querySelector('.ss-inb-body');
    function fitHeight() {
      if (!root.isConnected || !bodyEl) return;
      const page = root.closest('.ss-page');
      const top = bodyEl.getBoundingClientRect().top + (page ? page.scrollTop : 0);
      root.style.setProperty('--ss-inb-h', Math.max(300, Math.round(window.innerHeight - top - 84)) + 'px');
    }
    store.fitHeight = fitHeight;
    window.addEventListener('resize', fitHeight);
    if (typeof ResizeObserver === 'function') new ResizeObserver(fitHeight).observe(bar);
    paint();
    refreshStatus().then(() => load(store.view, false));
    // Test aid: the route can ask for the composer to be open (new message, or a reply to the open conversation).
    setTimeout(() => {
      const t = store.test || {};
      try {
        if (t.compose === 'reply') { const m = shown().find((x) => x.id === store.selected); const th = m && store.full[m.threadId || m.id]; if (th && th.messages) compose(th); }
        else if (t.compose) compose(null);
      } catch (err) { /* test aid only */ }
    }, 800);
    return root;
  }

  window.NorthstarPages = window.NorthstarPages || {};
  window.NorthstarPages.inbox = {
    render(ctx) {
      if (!ctx.store.root) ctx.store.root = build(ctx);   // build once, return the same node
      if (ctx.store.fitHeight) requestAnimationFrame(ctx.store.fitHeight);
      return ctx.store.root;
    },
  };
}());
