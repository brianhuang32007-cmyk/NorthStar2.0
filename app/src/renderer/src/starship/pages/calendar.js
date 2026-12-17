// starship/pages/calendar.js - Northstar calendar page: the user's real Google Calendar in Day /
// Week / Month views. Contract: main/starship/README.md, look: main/starship/README.md.
// State lives in ctx.store: view ('day' | 'week' | 'month'), date ('YYYY-MM-DD', the day the view
// is centred on; cursor is the same as a Date), cache (events by range), status (connection).
// Event text comes from Google and is untrusted: it is only ever passed to h() as a string.
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const ROW = 54;            // px per hour, must match --ss-cal-row in calendar.css
  const FIRST_HOUR = 7;      // where the hour grid opens when the period has no timed events
  const MIN_SPAN = 0.5;      // hours: the smallest block drawn, so a title always fits
  const HOUR_MS = 36e5;
  const DAY_MS = 864e5;
  const CACHE_MAX = 16;
  const NEXT_DAYS = 14;
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // ---- dates -------------------------------------------------------------------------------
  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function dowOf(d) { return (d.getDay() + 6) % 7; }
  function monday(d) { const x = startOfDay(d); return addDays(x, -dowOf(x)); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function dayDiff(a, b) { return Math.round((startOfDay(a) - startOfDay(b)) / DAY_MS); }
  function isoWeek(d) {
    const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = x.getUTCDay() || 7;
    x.setUTCDate(x.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
    return Math.ceil(((x - yearStart) / DAY_MS + 1) / 7);
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function clock(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function clockHours(hours) { const t = Math.round(hours * 60); return pad(Math.floor(t / 60)) + ':' + pad(t % 60); }
  function hoursOf(d) { return d.getHours() + d.getMinutes() / 60; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseYmd(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function isoLocal(d) {   // ISO date-time with the local offset, as the contract wants
    const off = -d.getTimezoneOffset();
    return ymd(d) + 'T' + clock(d) + ':00' + (off >= 0 ? '+' : '-') + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
  }
  function valid(d) { return d instanceof Date && !Number.isNaN(d.getTime()); }

  // One Event -> { ev, s, e, block, title }. block: belongs in the all-day row (all-day events
  // and timed events of 24 hours or more). Returns null for an event with unusable dates.
  function norm(ev) {
    if (!ev || typeof ev !== 'object') return null;
    let s; let e;
    if (ev.allDay) {
      s = parseYmd(ev.start);
      e = parseYmd(ev.end);
      if (!valid(s)) return null;
      if (!valid(e) || e <= s) e = addDays(s, 1);
    } else {
      s = new Date(ev.start);
      e = ev.end ? new Date(ev.end) : null;
      if (!valid(s)) return null;
      if (!valid(e) || e < s) e = new Date(s.getTime() + HOUR_MS);
    }
    const title = String(ev.title || '').trim() || '(No title)';
    return { ev, s, e, block: !!ev.allDay || (e - s) >= DAY_MS, title, location: String(ev.location || '').trim() };
  }
  function byStart(a, b) { return (a.s - b.s) || (b.e - a.e) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0); }
  function touchesDay(n, ds, de) { return n.s < de && (n.e > ds || (n.e.getTime() === n.s.getTime() && n.s >= ds)); }

  // Side-by-side layout for one day's timed segments: sets col and cols on each.
  function layout(segs) {
    segs.sort((a, b) => (a.s - b.s) || (b.e - a.e));
    let group = []; let cols = []; let groupEnd = -1;
    const flush = () => { group.forEach((g) => { g.cols = cols.length; }); group = []; cols = []; groupEnd = -1; };
    segs.forEach((g) => {
      g.ve = Math.max(g.e, g.s + MIN_SPAN);
      if (group.length && g.s >= groupEnd) flush();
      let c = cols.findIndex((end) => end <= g.s);
      if (c < 0) { c = cols.length; cols.push(g.ve); } else cols[c] = g.ve;
      g.col = c;
      group.push(g);
      groupEnd = Math.max(groupEnd, g.ve);
    });
    flush();
    return segs;
  }

  // ---- small builders ----------------------------------------------------------------------
  function svg(paths) {
    const s = document.createElementNS(NS, 'svg');
    const attrs = { viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    Object.keys(attrs).forEach((k) => s.setAttribute(k, attrs[k]));
    paths.forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }
  const ICON = {
    left: ['M14.5 6l-6 6 6 6'],
    right: ['M9.5 6l6 6-6 6'],
    plus: ['M12 5v14', 'M5 12h14'],
    shield: ['M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6z', 'M9 12l2.2 2.2L15 10.2'],
  };

  function build(ctx) {
    const h = ctx.h;
    const store = ctx.store;
    const cur = () => store.ctx || ctx;                       // the latest ctx (refreshed on every render)
    const toast = (text) => cur().toast(text);
    const cal = () => { const api = cur().api; return api && api.calendar ? api.calendar : null; };
    const message = (err, fallback) => String((err && err.message) || '').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '') || fallback;

    store.view = ['day', 'week', 'month'].includes(store.view) ? store.view : 'week';
    const preset = parseYmd(store.date) || (valid(new Date(store.cursor)) && store.cursor ? new Date(store.cursor) : null);
    store.cursor = startOfDay(preset || new Date());
    store.date = ymd(store.cursor);
    store.cache = {};
    store.status = null;         // null until the first status() answers
    store.seq = 0;
    store.wantHour = store.test && typeof store.test.hour === 'number' ? store.test.hour : 'auto';   // 'auto' | hour number | null (keep the current scroll)
    store.lastScroll = 0;
    store.liveEls = [];
    store.nowLines = [];
    const connected = () => !!(store.status && store.status.connected);

    // ---- header ----
    const kicker = h('div', { class: 'ss-eyebrow ss-cal-kicker' });
    const label = h('div', { class: 'ss-cal-label' });
    const switchBtns = {};
    const viewSwitch = h('div', { class: 'ss-cal-switch', role: 'tablist', 'aria-label': 'Calendar view' },
      ['day', 'week', 'month'].map((v) => {
        const b = h('button', { type: 'button', role: 'tab', class: 'ss-cal-switch-btn', onclick: () => setView(v) }, v);
        switchBtns[v] = b;
        return b;
      }));
    const todayBtn = h('button', { type: 'button', class: 'ss-cal-nav-btn ss-cal-nav-today', onclick: () => { setCursor(new Date()); store.wantHour = 'auto'; paint(); } }, 'Today');
    const nav = h('div', { class: 'ss-cal-nav' },
      h('button', { type: 'button', class: 'ss-cal-nav-btn', 'aria-label': 'Previous', onclick: () => step(-1) }, svg(ICON.left)),
      todayBtn,
      h('button', { type: 'button', class: 'ss-cal-nav-btn', 'aria-label': 'Next', onclick: () => step(1) }, svg(ICON.right)));
    const newBtn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-cal-new', onclick: () => openCompose(defaultSlot()) }, svg(ICON.plus), 'New event');
    const testTag = h('span', { class: 'ss-preview' }, 'Test data');
    testTag.hidden = true;

    const head = h('header', { class: 'ss-cal-head' },
      h('div', { class: 'ss-cal-head-main' },
        h('div', { class: 'ss-eyebrow' }, 'Scheduling'),
        h('div', { class: 'ss-cal-title-row' }, h('h1', { class: 'ss-h1' }, 'Calendar'), testTag)),
      h('div', { class: 'ss-cal-head-side' },
        h('div', { class: 'ss-cal-period' }, kicker, label),
        h('div', { class: 'ss-cal-controls' }, nav, viewSwitch, newBtn)));

    // ---- main view (repainted on data or interaction only) ----
    const busyBar = h('div', { class: 'ss-cal-busy', role: 'status', 'aria-label': 'Loading events' });
    busyBar.hidden = true;
    const noteEl = h('div', { class: 'ss-cal-note' });
    noteEl.hidden = true;
    const viewEl = h('div', { class: 'ss-cal-view' });
    const main = h('section', { class: 'ss-panel ss-cal-main' }, busyBar, noteEl, viewEl);

    // ---- side column ----
    // Deadlines: dated Plan tasks still to do (added by hand, Canvas, syllabi), soonest first; overdue ones on top. Schedule recommendation is a
    // placeholder: its logic comes later.
    const upNextList = h('div', { class: 'ss-cal-next-list' });
    const deadlinesBody = h('div', { class: 'ss-cal-deadlines' }, h('div', { class: 'ss-cal-empty-note' }, 'Nothing here yet.'));
    const upNext = h('section', { class: 'ss-panel ss-cal-card' },
      h('div', { class: 'ss-cal-card-head' }, h('h2', { class: 'ss-h2' }, 'Deadlines')),
      deadlinesBody);
    const dayMs = 86400000;
    const dayStartMs = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    function paintDeadlines(tasks) {
      const today = dayStartMs(new Date());
      const items = (Array.isArray(tasks) ? tasks : [])
        .filter((t) => t && !t.done && !t.parent && t.due)
        .map((t) => ({ t, at: new Date(/^\d{4}-\d{2}-\d{2}$/.test(t.due) ? `${t.due}T23:59:00` : t.due).getTime() }))
        .filter((x) => !Number.isNaN(x.at) && x.at >= today - 14 * dayMs)
        .sort((a, b) => a.at - b.at)
        .slice(0, 6);
      if (!items.length) { deadlinesBody.replaceChildren(h('div', { class: 'ss-cal-empty-note' }, 'Nothing due. Deadlines from Plan show up here.')); return; }
      deadlinesBody.replaceChildren(...items.map(({ t, at }) => {
        const days = Math.round((dayStartMs(new Date(at)) - today) / dayMs);
        const when = days < 0 ? `${-days} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
        const date = new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        const from = (t.course || (t.source && t.source.label) || '');
        return h('button', { type: 'button', class: `ss-cal-deadline${days < 0 ? ' is-late' : days <= 3 ? ' is-soon' : ''}`, title: 'Open in Plan',
          onclick: () => { if (typeof cur().go === 'function') cur().go('work'); } },
          h('span', { class: 'ss-cal-deadline-title' }, t.title),
          h('span', { class: 'ss-cal-deadline-meta' }, [date, when, from].filter(Boolean).join(' · ')));
      }));
    }
    function loadDeadlines() {
      const api = cur().api;
      if (!api || !api.work || typeof api.work.list !== 'function') return;
      api.work.list().then((d) => paintDeadlines(d && d.tasks)).catch(() => {});
    }
    loadDeadlines();
    if (cur().api && typeof cur().api.onWorkChanged === 'function') cur().api.onWorkChanged(() => loadDeadlines());
    const ai = h('section', { class: 'ss-panel ss-cal-card' },
      h('div', { class: 'ss-cal-card-head' },
        h('h2', { class: 'ss-h2' }, 'Schedule recommendation'),
        h('span', { class: 'ss-cal-card-icon' }, ctx.icon('sparkle'))),
      h('div', { class: 'ss-cal-empty-note' }, 'Nothing here yet.'));

    const connList = h('div', { class: 'ss-cal-conn-list' });
    const connect = h('section', { class: 'ss-panel ss-cal-card' },
      h('div', { class: 'ss-cal-card-head' }, h('h2', { class: 'ss-h2' }, 'Connect a calendar')),
      connList);

    const side = h('aside', { class: 'ss-cal-side' }, upNext, ai, connect);
    const root = h('div', { class: 'ss-cal ss-cal-enter' }, head, h('div', { class: 'ss-cal-body' }, main, side));
    setTimeout(() => root.classList.remove('ss-cal-enter'), 1400);   // entry animation plays once
    // Test aid: the route can ask for an event's detail card or the new-event form to be open.
    setTimeout(() => {
      const t = store.test || {};
      try {
        if (t.detail) { const hit = Object.values(store.cache || {}).flatMap((c) => (c && c.items) || []).find((n) => n.title === t.detail); if (hit) openDetail(hit.ev); }
        if (t.compose) openCompose(defaultSlot());
      } catch (err) { /* test aid only */ }
    }, 700);

    // The chat box (another file owns it): appended once, at the bottom of the page.
    try {
      const Chat = window.NorthstarCalendarChat;
      const node = Chat && typeof Chat.create === 'function' ? Chat.create({ ctx: cur(), onCreated: (ev) => afterChange(ev, true) }) : null;
      if (node && node.nodeType === 1) root.append(node);
    } catch (err) { /* the chat box is optional: the page works without it */ }

    // ---- period ----
    function setCursor(d) { store.cursor = startOfDay(d); store.date = ymd(store.cursor); }
    function setView(v) {
      if (store.view === v) return;
      if (store.view === 'month') store.wantHour = 'auto';
      store.view = v;
      paint();
    }
    function step(dir) {
      const c = store.cursor;
      if (store.view === 'day') setCursor(addDays(c, dir));
      else if (store.view === 'week') setCursor(addDays(c, dir * 7));
      else setCursor(new Date(c.getFullYear(), c.getMonth() + dir, 1));
      paint();
    }
    function openDay(d) { setCursor(d); store.view = 'day'; store.wantHour = 'auto'; paint(); }

    // The visible period: what is listed from the backend. Month includes the leading and
    // trailing days drawn in the grid.
    function range() {
      const c = store.cursor;
      let from; let days;
      if (store.view === 'day') { from = startOfDay(c); days = 1; }
      else if (store.view === 'week') { from = monday(c); days = 7; }
      else {
        const first = new Date(c.getFullYear(), c.getMonth(), 1);
        const inMonth = new Date(c.getFullYear(), c.getMonth() + 1, 0).getDate();
        from = monday(first);
        days = Math.ceil((dowOf(first) + inMonth) / 7) * 7;
      }
      const to = addDays(from, days);
      return { from, to, days, key: from.toISOString() + '|' + to.toISOString() };
    }

    // ---- data ----
    function testEvents() { return store.test && Array.isArray(store.test.events) ? store.test.events : []; }   // screenshot aid
    function keep(res, r) {
      const events = (res && Array.isArray(res.events) ? res.events : []).concat(r ? testEvents() : []);
      return { items: events.map(norm).filter(Boolean).sort(byStart), fetchedAt: (res && res.fetchedAt) || 0, stale: !!(res && res.stale) || !!(store.test && store.test.stale), dirty: false, at: Date.now() };
    }
    function prune() {
      const keys = Object.keys(store.cache);
      if (keys.length <= CACHE_MAX) return;
      keys.sort((a, b) => store.cache[a].at - store.cache[b].at).slice(0, keys.length - CACHE_MAX).forEach((k) => { delete store.cache[k]; });
    }
    function markDirty() { Object.keys(store.cache).forEach((k) => { store.cache[k].dirty = true; }); if (store.next) store.next.dirty = true; }
    function setBusy(on) { busyBar.hidden = !on; main.classList.toggle('ss-cal-loading', !!on); }

    // Loads the visible period unless a fresh copy is cached. Never called from render().
    function load(force) {
      const api = cal();
      if (!api || !connected()) { setBusy(false); return; }
      const r = range();
      const hit = store.cache[r.key];
      if (hit && !hit.dirty && !force) { setBusy(false); return; }
      const seq = (store.seq += 1);
      store.error = '';
      setBusy(true);
      paintNote();
      Promise.resolve().then(() => api.list({ from: r.from.toISOString(), to: r.to.toISOString() })).then((res) => {
        store.cache[r.key] = keep(res, r);
        prune();
        if (seq !== store.seq) return;
        setBusy(false);
        if (range().key === r.key) paintView();
      }).catch((err) => {
        if (seq !== store.seq) return;
        setBusy(false);
        store.error = message(err, 'The calendar could not be loaded.');
        paintNote();
      });
    }
    function loadNext(force) {
      if (!store.wantNext) return undefined;        // the Up next list was replaced by the (empty) Deadlines card: no fetch needed
      const api = cal();
      if (!api || !connected()) return;
      if (store.next && !store.next.dirty && !force) return;
      const from = new Date();
      const seq = (store.nextSeq = (store.nextSeq || 0) + 1);
      Promise.resolve().then(() => api.list({ from: from.toISOString(), to: addDays(from, NEXT_DAYS).toISOString() })).then((res) => {
        if (seq !== store.nextSeq) return;
        store.next = keep(res, true);
        paintUpNext();
      }).catch(() => { if (seq === store.nextSeq && store.next) store.next.dirty = false; });
    }
    function refreshStatus() {
      const api = cal();
      if (!api) { store.status = { configured: false, connected: false, missing: true }; applyStatus(); return; }
      Promise.resolve().then(() => api.status()).then((s) => { store.status = s || {}; applyStatus(); })
        .catch((err) => { store.status = { configured: true, connected: false, error: message(err, 'The calendar status could not be read.') }; applyStatus(); });
    }
    function doConnect() {
      const api = cal();
      if (!api || store.connecting) return;
      store.connecting = true;
      applyStatus();
      Promise.resolve().then(() => api.connect()).then((s) => { store.status = s || store.status; })
        .catch((err) => toast(message(err, 'Google Calendar could not be connected.')))
        .then(() => { store.connecting = false; markDirty(); applyStatus(); });
    }
    function doDisconnect() {
      const api = cal();
      if (!api) return;
      Promise.resolve().then(() => api.disconnect()).then((s) => {
        store.status = s || { configured: true, connected: false };
        store.cache = {}; store.next = null;
        applyStatus();
        toast('Google Calendar is disconnected.');
      }).catch((err) => toast(message(err, 'Google Calendar could not be disconnected.')));
    }

    // ---- creating and editing (the form is another file: calendar-compose.js) ----
    function openCompose(event) {
      if (!connected()) { toast('Connect Google Calendar first.'); return; }
      const Compose = window.NorthstarCalendarCompose;
      if (!Compose || typeof Compose.open !== 'function') { toast('The event form is not available yet.'); return; }
      try {
        store.compose = Compose.open({
          ctx: cur(),
          event,
          onSaved: (ev) => { store.compose = null; afterChange(ev, false); },
          onClosed: () => { store.compose = null; },
        });
      } catch (err) { toast('The event form could not open.'); }
    }
    function slot(date, hours) {
      const start = startOfDay(date);
      start.setMinutes(Math.round(hours * 60));
      return { start: isoLocal(start), end: isoLocal(new Date(start.getTime() + HOUR_MS)), allDay: false };
    }
    function allDaySlot(date) { return { start: ymd(date), end: ymd(addDays(date, 1)), allDay: true }; }
    function defaultSlot() {
      const now = new Date();
      const r = range();
      const day = now >= r.from && now < r.to ? now : (store.view === 'day' ? store.cursor : store.view === 'week' ? r.from : new Date(store.cursor.getFullYear(), store.cursor.getMonth(), 1));
      return slot(day, sameDay(day, now) ? Math.min(23, now.getHours() + 1) : 9);
    }
    // After a save, a delete or a chat-made event: show that event's day and reload.
    function afterChange(ev, always) {
      markDirty();
      const n = ev && ev.start ? norm(ev) : null;
      if (n) {
        const r = range();
        if (always || n.s < r.from || n.s >= r.to) {
          if (n.s < r.from || n.s >= r.to) setCursor(n.s);
          if (!n.block) store.wantHour = Math.max(0, hoursOf(n.s) - 1);
        }
      }
      paint();
      loadNext();
    }

    // ---- event pieces ----
    function kindOf(n) { return n.ev.status === 'tentative' ? ' ss-cal-ev-focus' : ''; }
    function describe(n) {
      const when = n.ev.allDay
        ? (n.e - n.s > DAY_MS ? MONTHS[n.s.getMonth()].slice(0, 3) + ' ' + n.s.getDate() + ' to ' + MONTHS[addDays(n.e, -1).getMonth()].slice(0, 3) + ' ' + addDays(n.e, -1).getDate() : 'All day')
        : clock(n.s) + ' to ' + clock(n.e);
      return n.title + ', ' + when + (n.location ? ', ' + n.location : '');
    }
    // Clicking an event shows its details; Edit in that card opens the form.
    function openDetail(event) {
      const Detail = window.NorthstarCalendarDetail;
      if (!Detail || typeof Detail.open !== 'function') { openCompose(event); return; }
      try { store.detail = Detail.open({ ctx: cur(), event, onEdit: (ev) => openCompose(ev), onClosed: () => { store.detail = null; } }); }
      catch (err) { openCompose(event); }
    }
    function open(n) { return (e) => { e.stopPropagation(); openDetail(n.ev); }; }

    function eventBlock(seg, roomy) {
      const n = seg.n;
      const span = seg.e - seg.s;
      const short = span <= 0.75;
      const time = (seg.before ? 'from ' + clock(n.s) : clock(n.s)) + (roomy || seg.after ? ' - ' + clock(n.e) : '');
      const el = h('button', {
        type: 'button',
        class: 'ss-cal-ev' + kindOf(n) + (short ? ' ss-cal-ev-short' : '') + (roomy ? ' ss-cal-ev-roomy' : '') + (seg.cols > 1 ? ' ss-cal-ev-split' : ''),
        title: describe(n),
        onclick: open(n),
      },
      h('span', { class: 'ss-cal-ev-title' }, n.title),
      h('span', { class: 'ss-cal-ev-time' }, roomy && n.location ? time + '  /  ' + n.location : time),
      !roomy && span >= 1.5 && n.location ? h('span', { class: 'ss-cal-ev-meta' }, n.location) : null);
      const top = Math.min(seg.s, 24 - MIN_SPAN);
      const inset = roomy ? 10 : 2;
      el.style.top = (top * ROW + 1) + 'px';
      el.style.height = (Math.max(MIN_SPAN, Math.min(24, seg.ve) - top) * ROW - 3) + 'px';
      el.style.left = 'calc(' + (seg.col / seg.cols * 100) + '% + ' + inset + 'px)';
      el.style.width = 'calc(' + (100 / seg.cols) + '% - ' + (inset + 3) + 'px)';
      el.style.right = 'auto';
      store.liveEls.push({ el, s: n.s.getTime(), e: n.e.getTime() });
      return el;
    }

    function tzLabel() {
      const off = -new Date().getTimezoneOffset() / 60;
      return 'GMT' + (off >= 0 ? '+' : '-') + Math.abs(off);
    }

    // Day and week share one grid: day heads, an all-day row, then a 24-hour rail with one
    // column per date inside a single scroll area (the heads stay pinned above it).
    function timeGrid(dates, items, loaded) {
      const roomy = dates.length === 1;
      const count = dates.length;
      const from = startOfDay(dates[0]);
      const to = addDays(from, count);
      const rail = h('div', { class: 'ss-cal-rail' });
      for (let hr = 0; hr < 24; hr += 1) rail.append(h('div', { class: 'ss-cal-rail-hour' }, h('span', null, pad(hr) + ':00')));
      store.nowLines = [];
      store.liveEls = [];
      let firstHour = null;
      const spans = [];              // [startHour, endHour] of every timed event shown, to find the busiest hours

      const cols = dates.map((d) => {
        const ds = startOfDay(d);
        const de = addDays(ds, 1);
        const segs = layout(items.filter((n) => !n.block && touchesDay(n, ds, de)).map((n) => ({
          n, s: n.s < ds ? 0 : hoursOf(n.s), e: n.e >= de ? 24 : hoursOf(n.e), before: n.s < ds, after: n.e > de,
        })));
        segs.forEach((g) => { spans.push([g.s, g.e]); if (!g.before && (firstHour === null || g.s < firstHour)) firstHour = g.s; });
        const isToday = sameDay(d, new Date());
        const col = h('div', {
          class: 'ss-cal-col' + (isToday ? ' ss-cal-col-today' : '') + (dowOf(d) > 4 ? ' ss-cal-col-rest' : ''),
          title: 'Click an empty time to add an event',
        }, segs.map((g) => eventBlock(g, roomy)));
        col.addEventListener('click', (e) => {
          if (e.target !== col) return;
          const y = e.clientY - col.getBoundingClientRect().top;
          openCompose(slot(d, Math.max(0, Math.min(23, Math.floor((y / ROW) * 2) / 2))));
        });
        if (isToday) {
          const line = h('div', { class: 'ss-cal-now' }, h('span', { class: 'ss-cal-now-time' }));
          col.append(line);
          store.nowLines.push(line);
        }
        return col;
      });

      const heads = dates.map((d) => h('button', {
        type: 'button',
        class: 'ss-cal-dayhead' + (sameDay(d, new Date()) ? ' ss-cal-dayhead-today' : ''),
        onclick: () => openDay(d),
        title: 'Open ' + DAYS_LONG[dowOf(d)],
      }, h('span', { class: 'ss-cal-dayhead-name' }, roomy ? DAYS_LONG[dowOf(d)] : DAYS[dowOf(d)]), h('span', { class: 'ss-cal-dayhead-num' }, String(d.getDate()))));

      // All-day row: one bar per all-day or multi-day event, spanning the days it covers.
      const blocks = items.filter((n) => n.block && n.s < to && n.e > from).map((n) => ({
        n, a: Math.max(0, dayDiff(n.s, from)), b: Math.min(count - 1, dayDiff(new Date(n.e.getTime() - 1), from)), before: n.s < from, after: n.e > to,
      }));
      const lanes = [];
      blocks.forEach((b) => {
        let lane = lanes.findIndex((end) => end < b.a);
        if (lane < 0) { lane = lanes.length; lanes.push(b.b); } else lanes[lane] = b.b;
        b.lane = lane;
      });
      const laneCount = Math.max(1, lanes.length);
      const allDayLabel = h('div', { class: 'ss-cal-allday-label' }, 'All day');
      allDayLabel.style.gridRow = '1 / span ' + laneCount;
      const allDay = h('div', { class: 'ss-cal-allday' }, allDayLabel,
        dates.map((d, i) => {
          const cell = h('div', { class: 'ss-cal-allday-slot' + (sameDay(d, new Date()) ? ' ss-cal-col-today' : ''), title: 'Click to add an all-day event', onclick: () => openCompose(allDaySlot(d)) });
          cell.style.gridColumn = String(i + 2);
          cell.style.gridRow = '1 / span ' + laneCount;
          return cell;
        }),
        blocks.map((b) => {
          const bar = h('button', {
            type: 'button',
            class: 'ss-cal-ev ss-cal-ev-personal ss-cal-bar' + kindOf(b.n) + (b.before ? ' ss-cal-bar-from' : '') + (b.after ? ' ss-cal-bar-on' : ''),
            title: describe(b.n),
            onclick: open(b.n),
          }, h('span', { class: 'ss-cal-ev-title' }, b.n.title));
          bar.style.gridColumn = (b.a + 2) + ' / span ' + (b.b - b.a + 1);
          bar.style.gridRow = String(b.lane + 1);
          return bar;
        }));

      const scroller = h('div', { class: 'ss-cal-scroll' }, h('div', { class: 'ss-cal-grid-body' }, rail, cols));
      scroller.addEventListener('scroll', () => { if (store.scroller === scroller && store.pendingScroll == null) store.lastScroll = scroller.scrollTop; }, { passive: true });
      const grid = h('div', { class: 'ss-cal-grid' + (roomy ? ' ss-cal-grid-day' : '') },
        h('div', { class: 'ss-cal-grid-head' }, h('div', { class: 'ss-cal-corner' }, tzLabel()), heads),
        allDay, scroller);
      grid.style.setProperty('--ss-cal-cols', String(count));

      // Where the hour grid opens: the first event of the period (or 07:00) on first show,
      // an event just created, otherwise wherever the user left it.
      let target = store.lastScroll;
      if (store.wantHour === 'auto') {
        // Open on the most relevant hours: the window of the day holding the most event time
        // across the days shown (ties go to the earlier window); 07:00 when there are none.
        const windowHours = Math.max(4, Math.min(12, (scroller.clientHeight || 7 * ROW) / ROW));
        let best = firstHour === null ? FIRST_HOUR : firstHour; let bestScore = 0;
        for (let h0 = 0; h0 <= 24 - windowHours; h0 += 0.5) {
          let score = 0;
          spans.forEach(([a, b]) => { score += Math.max(0, Math.min(b, h0 + windowHours) - Math.max(a, h0)); });
          if (score > bestScore + 1e-9) { bestScore = score; best = h0; }
        }
        if (bestScore > 0 && firstHour !== null && firstHour >= best && firstHour < best + windowHours) best = Math.max(best, Math.min(firstHour, best + 1));   // do not open above empty hours
        target = Math.max(0, Math.min(best, 24 - windowHours) - 0.25) * ROW;
        if (loaded) store.wantHour = null;
      } else if (typeof store.wantHour === 'number') {
        target = store.wantHour * ROW;
        if (loaded) store.wantHour = null;
      }
      store.scroller = scroller;
      store.pendingScroll = target;
      tick();
      return grid;
    }

    function applyScroll() {
      const sc = store.scroller;
      if (!sc || !sc.isConnected || !sc.clientHeight) return;
      if (store.pendingScroll != null) {
        sc.scrollTop = store.pendingScroll;
        store.lastScroll = sc.scrollTop;
        store.pendingScroll = null;
      } else if (sc.scrollTop === 0 && store.lastScroll > 0) sc.scrollTop = store.lastScroll;   // the page was detached and came back
    }
    store.applyScroll = applyScroll;
    store.reload = () => { markDirty(); refreshStatus(); };   // Quick View's Refresh

    function monthGrid(cursor, items, r) {
      const MAX = 3;
      const cells = [];
      for (let i = 0; i < r.days; i += 1) {
        const d = addDays(r.from, i);
        const de = addDays(d, 1);
        const evs = items.filter((n) => touchesDay(n, d, de)).sort((a, b) => (Number(b.block) - Number(a.block)) || byStart(a, b));
        const out = d.getMonth() !== cursor.getMonth();
        const shown = evs.length > MAX ? evs.slice(0, MAX - 1) : evs;
        const cell = h('div', {
          class: 'ss-cal-cell' + (out ? ' ss-cal-cell-out' : '') + (sameDay(d, new Date()) ? ' ss-cal-cell-today' : '') + (dowOf(d) > 4 ? ' ss-cal-cell-rest' : ''),
          title: 'Click to add an event on ' + DAYS_LONG[dowOf(d)] + ' ' + d.getDate(),
          onclick: () => openCompose(allDaySlot(d)),
        },
        h('button', { type: 'button', class: 'ss-cal-cell-num', title: 'Open ' + DAYS_LONG[dowOf(d)] + ' ' + d.getDate(), onclick: (e) => { e.stopPropagation(); openDay(d); } }, String(d.getDate())),
        shown.map((n) => {
          if (n.block) {
            const from = n.s < d; const on = n.e > de;
            return h('button', { type: 'button', class: 'ss-cal-cell-ev ss-cal-cell-bar' + (from && dowOf(d) !== 0 ? ' ss-cal-cell-bar-from' : '') + (on && dowOf(d) !== 6 ? ' ss-cal-cell-bar-on' : ''), title: describe(n), onclick: open(n) },
              h('span', { class: 'ss-cal-cell-title' }, n.title));
          }
          return h('button', { type: 'button', class: 'ss-cal-cell-ev', title: describe(n), onclick: open(n) },
            h('span', { class: 'ss-cal-cell-time' }, n.s < d ? '00:00' : clock(n.s)), h('span', { class: 'ss-cal-cell-title' }, n.title));
        }),
        evs.length > shown.length ? h('button', { type: 'button', class: 'ss-cal-cell-more', title: 'Open this day', onclick: (e) => { e.stopPropagation(); openDay(d); } }, '+' + (evs.length - shown.length) + ' more') : null);
        cells.push(cell);
      }
      return h('div', { class: 'ss-cal-month' },
        h('div', { class: 'ss-cal-month-head' }, DAYS.map((d) => h('div', null, d))),
        h('div', { class: 'ss-cal-month-body' }, cells));
    }

    // ---- side panels ----
    function paintUpNext() {
      if (!connected()) {
        upNextList.replaceChildren(h('div', { class: 'ss-cal-empty' }, store.status ? 'Connect Google Calendar to see what is next.' : 'Loading'));
        return;
      }
      if (!store.next) { upNextList.replaceChildren(h('div', { class: 'ss-cal-empty' }, 'Loading')); return; }
      const now = new Date();
      const today = startOfDay(now);
      const items = store.next.items.filter((n) => n.e > now).slice(0, 4);
      if (!items.length) { upNextList.replaceChildren(h('div', { class: 'ss-cal-empty' }, 'Nothing in the next two weeks.')); return; }
      upNextList.replaceChildren(...items.map((n) => {
        const live = n.s <= now;
        const day = n.s < today ? today : n.s;
        const i = dayDiff(day, today);
        const when = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : DAYS[dowOf(day)] + ' ' + day.getDate();
        const mins = Math.round((n.e - n.s) / 60000);
        const length = n.block ? Math.max(1, Math.round((n.e - n.s) / DAY_MS)) + (n.e - n.s > DAY_MS ? ' days' : ' day') : mins >= 60 && mins % 30 === 0 ? (mins / 60) + ' hr' : mins + ' min';
        return h('button', { type: 'button', class: 'ss-cal-next', title: describe(n), onclick: () => openDay(day) },
          h('span', { class: 'ss-cal-next-when' },
            h('span', { class: 'ss-cal-next-time' }, n.ev.allDay ? 'All day' : clock(n.s)),
            h('span', { class: 'ss-cal-next-day' + (live ? ' ss-cal-next-live' : '') }, live ? 'Now' : when)),
          h('span', { class: 'ss-cal-next-body' },
            h('span', { class: 'ss-cal-next-title' }, n.title),
            h('span', { class: 'ss-cal-next-meta' }, (n.location ? n.location + '  /  ' : '') + length)));
      }));
    }

    function paintConnect() {
      const s = store.status;
      let state; let detail = null; let action = null;
      if (!s) state = 'Checking';
      else if (s.connected) {
        state = 'Connected';
        detail = s.email ? h('span', { class: 'ss-cal-conn-mail', title: String(s.email) }, String(s.email)) : null;
        const armed = !!store.confirmOff;
        action = h('button', { type: 'button', class: 'ss-cal-conn-btn' + (armed ? ' ss-cal-conn-btn-warn' : ''), title: 'Northstar forgets its calendar access. Your events stay in Google Calendar.',
          onclick: () => {
            if (store.confirmOff) { clearTimeout(store.confirmOff); store.confirmOff = null; doDisconnect(); return; }
            store.confirmOff = setTimeout(() => { store.confirmOff = null; paintConnect(); }, 4000);
            paintConnect();
          } }, armed ? 'Confirm' : 'Disconnect');
      } else if (!s.configured) state = 'Set up needed';
      else {
        state = store.connecting ? 'Waiting for Google' : 'Not connected';
        action = h('button', { type: 'button', class: 'ss-cal-conn-btn', onclick: doConnect }, 'Connect');
        if (store.connecting) action.disabled = true;
      }
      const row = (name, stateText, on, more, btn) => h('div', { class: 'ss-cal-conn' },
        h('span', { class: 'ss-cal-conn-icon' }, cur().icon('calendar')),
        h('span', { class: 'ss-cal-conn-body' },
          h('span', { class: 'ss-cal-conn-name' }, name),
          h('span', { class: 'ss-cal-conn-state' }, h('i', { class: 'ss-cal-dot' + (on ? ' ss-cal-dot-on' : '') }), stateText),
          more),
        btn);
      connList.replaceChildren(
        row('Google Calendar', state, !!(s && s.connected), detail, action));
    }

    // Shown in place of the grid until Google Calendar is connected.
    function gate() {
      const s = store.status;
      let title; let text; let btn = null;
      if (s.missing) { title = 'Calendar is not available'; text = 'This copy of Northstar does not include the calendar connection.'; }
      else if (!s.configured) {
        title = 'Set up Google sign-in first';
        text = 'The calendar shows your Google Calendar. Google sign-in has to be set up on this Mac before it can connect: press Profile at the bottom of this window, then open Account.';
        btn = h('button', { type: 'button', class: 'ss-btn', onclick: refreshStatus }, 'Check again');
      } else {
        title = 'Connect Google Calendar';
        text = store.connecting
          ? 'Finish signing in with Google in your browser. This page updates when access is granted.'
          : 'See your real events here and add new ones. Your browser opens so you can sign in with Google and allow calendar access.';
        btn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: doConnect }, store.connecting ? 'Waiting for Google' : 'Connect Google Calendar');
        if (store.connecting) btn.disabled = true;
      }
      return h('div', { class: 'ss-cal-gate' },
        h('span', { class: 'ss-cal-gate-icon' }, cur().icon('calendar')),
        h('h2', { class: 'ss-h2' }, title),
        h('p', { class: 'ss-cal-gate-text' }, text),
        s.error ? h('p', { class: 'ss-cal-gate-text ss-cal-gate-error' }, String(s.error)) : null,
        btn);
    }

    function paintNote() {
      const hit = store.cache[range().key];
      const parts = [];
      if (connected() && store.error) {
        parts.push(h('span', { class: 'ss-cal-note-text ss-cal-note-bad' }, store.error),
          h('button', { type: 'button', class: 'ss-cal-conn-btn', onclick: () => load(true) }, 'Retry'));
      } else if (connected() && hit && hit.stale) {
        const at = hit.fetchedAt ? new Date(hit.fetchedAt) : null;
        parts.push(h('span', { class: 'ss-cal-note-text' }, 'Offline: showing the last saved copy' + (valid(at) ? ' from ' + (sameDay(at, new Date()) ? '' : MONTHS[at.getMonth()].slice(0, 3) + ' ' + at.getDate() + ', ') + clock(at) : '')),
          h('button', { type: 'button', class: 'ss-cal-conn-btn', onclick: () => load(true) }, 'Retry'));
      } else if (connected() && store.status.error) parts.push(h('span', { class: 'ss-cal-note-text ss-cal-note-bad' }, String(store.status.error)));
      noteEl.hidden = !parts.length;
      noteEl.replaceChildren(...parts);
    }

    // Current-time line and "happening now" tint: position and class only, no repaint.
    function tick() {
      const now = new Date();
      const t = hoursOf(now);
      (store.nowLines || []).forEach((line) => {
        line.style.top = (t * ROW) + 'px';
        line.firstChild.textContent = clockHours(t);
      });
      const ms = now.getTime();
      (store.liveEls || []).forEach((it) => it.el.classList.toggle('ss-cal-ev-live', it.s <= ms && ms < it.e));
    }

    function paintHead() {
      const c = store.cursor;
      const v = store.view;
      Object.keys(switchBtns).forEach((k) => {
        switchBtns[k].classList.toggle('ss-cal-on', k === v);
        switchBtns[k].setAttribute('aria-selected', k === v ? 'true' : 'false');
      });
      if (v === 'day') {
        kicker.textContent = 'Week ' + isoWeek(c) + '  /  ' + c.getFullYear();
        label.textContent = DAYS[dowOf(c)] + ', ' + MONTHS[c.getMonth()].slice(0, 3) + ' ' + c.getDate();
      } else if (v === 'week') {
        const mon = monday(c);
        const sun = addDays(mon, 6);
        kicker.textContent = 'Week ' + isoWeek(mon) + '  /  ' + sun.getFullYear();
        label.textContent = MONTHS[mon.getMonth()].slice(0, 3) + ' ' + mon.getDate() + ' - ' +
          (sun.getMonth() !== mon.getMonth() ? MONTHS[sun.getMonth()].slice(0, 3) + ' ' : '') + sun.getDate();
      } else {
        kicker.textContent = 'Month  /  ' + c.getFullYear();
        label.textContent = MONTHS[c.getMonth()];
      }
      const now = new Date();
      const here = v === 'day' ? sameDay(c, now) : v === 'week' ? sameDay(monday(c), monday(now)) : (c.getMonth() === now.getMonth() && c.getFullYear() === now.getFullYear());
      todayBtn.classList.toggle('ss-cal-nav-here', here);
    }

    // Draws the visible period from the cache (an empty grid while the first copy loads).
    function paintView() {
      const r = range();
      const hit = store.cache[r.key];
      const items = hit ? hit.items : [];
      let content;
      if (store.view === 'month') {
        store.nowLines = []; store.liveEls = []; store.scroller = null; store.pendingScroll = null;
        content = monthGrid(store.cursor, items, r);
      } else {
        const dates = [];
        for (let i = 0; i < r.days; i += 1) dates.push(addDays(r.from, i));
        content = timeGrid(dates, items, !!hit);
      }
      viewEl.replaceChildren(content);
      applyScroll();
      if (store.pendingScroll != null) requestAnimationFrame(applyScroll);
      paintNote();
    }

    function paint() {
      paintHead();
      if (store.status && !connected()) {
        store.nowLines = []; store.liveEls = []; store.scroller = null; store.pendingScroll = null;
        setBusy(false);
        noteEl.hidden = true;
        viewEl.replaceChildren(gate());
      } else {
        paintView();
        if (store.status) load(); else setBusy(true);
      }
      paintUpNext();
    }

    function applyStatus() {
      const s = store.status;
      testTag.hidden = !(s && s.fake && s.connected);
      newBtn.hidden = !connected();
      paintConnect();
      paint();
      loadNext();
    }

    // Reload on any change made here, in the chat box, or by a background refresh. Once.
    const api = cur().api;
    if (api && typeof api.onCalendarChanged === 'function') {
      api.onCalendarChanged(() => { markDirty(); refreshStatus(); });
    }

    paintConnect();
    paint();
    refreshStatus();
    store.timer = setInterval(() => {
      tick();
      if (store.next && Date.now() - store.next.at > 30 * 60000) store.next.dirty = true;
      if (store.next && store.next.dirty) loadNext(); else paintUpNext();
    }, 60000);
    return root;
  }

  window.NorthstarPages = window.NorthstarPages || {};
  window.NorthstarPages.calendar = {
    render(ctx) {
      const store = ctx.store;
      store.ctx = ctx;
      if (!store.root) store.root = build(ctx);   // build once, return the same node
      else if (store.applyScroll) store.applyScroll();   // cheap: restores the hour grid's scroll, never fetches
      return store.root;
    },
  };
}());
