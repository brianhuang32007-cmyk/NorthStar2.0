// starship/pages/dashboard.js - Northstar Dashboard: the approve tab.
// A chat box first (ask Northstar for something; it becomes a card to approve), then the AI
// recommendations feed: replies, calendar events and actions the AI found in mail, calendar,
// and files. The user approves (AI carries it out) or dismisses each one.
// Data: ctx.api.suggestions (main/starship/README.md). Cards: window.NorthstarSuggestCards
// (suggest-cards.js), with a minimal fallback card here. DOM is built once and cached in
// ctx.store.root; changes patch the list in place (existing card nodes are kept and updated).
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const PATHS = {
    spark: ['M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z', 'M19 15.5l.7 1.9 1.9.6-1.9.7-.7 1.8-.7-1.8-1.9-.7 1.9-.6z'],
    send: ['M12 19V5', 'M6 11l6-6 6 6'],
    scan: ['M19 12a7 7 0 11-2.05-4.95', 'M19 5v4h-4'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    close: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
    alert: ['M12 3.5l9.5 17h-19z', 'M12 10v4.5', 'M12 17.6v.1'],
    mail: ['M3.5 6.5h17v11h-17z', 'M3.5 7l8.5 6.5L20.5 7'],
    cal: ['M3.5 5.5h17v15h-17z', 'M3.5 10h17', 'M8 3v4', 'M16 3v4'],
    bolt: ['M13 2.5L4.5 13.5H11l-1 8L18.5 10.5H12.5z'],
  };
  function svg(name, cls) {
    const el = document.createElementNS(NS, 'svg');
    const attrs = { viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'ss-dash-ico' + (cls ? ' ' + cls : '') };
    Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
    PATHS[name].forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); el.appendChild(p); });
    return el;
  }

  const TABS = [
    { id: 'all', label: 'All' },
    { id: 'reply', label: 'Replies' },
    { id: 'event', label: 'Calendar' },
    { id: 'action', label: 'Actions' },
    { id: 'done', label: 'Done' },
  ];
  const KIND_NAME = { reply: 'Reply', event: 'Calendar', action: 'Action' };
  const KIND_ICON = { reply: 'mail', event: 'cal', action: 'bolt' };
  const PRIO = { high: 0, normal: 1, low: 2 };
  const OPEN = { pending: 1, working: 1, failed: 1 };          // shown in the pending list
  const CLOSED = { done: 1, dismissed: 1 };                    // shown under Done
  const CHIPS = ['Find internship deadlines in my email and add them to Plan', 'Plan study time around my exams this week', 'Draft replies to emails that need one', 'Clean up my Downloads folder'];

  const reduced = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const clean = (err, fallback) => String((err && err.message) || fallback || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');

  function greeting(name) {
    const hr = new Date().getHours();
    const part = hr < 5 ? 'Good evening' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    return name ? part + ', ' + name : part;
  }
  function ago(ms) {
    if (!ms) return 'Not scanned yet';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'Last scanned just now';
    if (s < 3600) return 'Last scanned ' + Math.floor(s / 60) + ' min ago';
    if (s < 86400) { const hrs = Math.floor(s / 3600); return 'Last scanned ' + hrs + (hrs === 1 ? ' hour ago' : ' hours ago'); }
    return 'Last scanned ' + new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function build(ctx) {
    const h = ctx.h;
    const store = ctx.store;
    const api = (ctx.api && ctx.api.suggestions) || null;
    store.filter = TABS.some((t) => t.id === store.filter) ? store.filter : 'all';
    store.data = store.data || { items: [], scannedAt: 0, scanning: false, demo: true, error: '' };
    store.loading = true;
    store.loadError = '';
    store.scanBusy = false;
    store.asking = false;
    store.overrides = {};       // id -> status, while an approve / dismiss / restore is in flight
    store.asks = [];            // Sidekick, services and agents waiting for an OK (ctx.asks), shown before the suggestions
    store.fresh = [];           // ids asked for in this session, shown first (newest first)
    const nodes = new Map();    // id -> { wrap, card, key, fallback }
    let painted = false;
    let listSeq = 0;

    // ---------- greeting ----------
    const dateEl = h('div', { class: 'ss-eyebrow ss-dash-date' });
    const greetEl = h('h1', { class: 'ss-dash-greet' });
    function paintGreeting() {
      dateEl.textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      greetEl.textContent = greeting(ctx.name);
    }
    const hello = h('header', { class: 'ss-dash-hello' }, dateEl, greetEl,
      h('p', { class: 'ss-dash-sub' }, 'Ask Northstar to do anything. It can read your mail, calendar, tasks and Mac files, and it prepares every action as a card for you to approve.'));

    // ---------- chat box ----------
    const input = h('input', { type: 'text', class: 'ss-dash-input', placeholder: 'Ask Northstar to do anything…',
      'aria-label': 'Ask Northstar', autocomplete: 'off', spellcheck: 'true', maxlength: '2000' });
    const sendBtn = h('button', { type: 'submit', class: 'ss-dash-send', 'aria-label': 'Send' }, svg('send'));
    const replyEl = h('div', { class: 'ss-dash-reply', role: 'status', 'aria-live': 'polite' });
    const form = h('form', { class: 'ss-dash-ask-bar', onsubmit: (e) => { e.preventDefault(); ask(); } },
      h('span', { class: 'ss-dash-ask-mark' }, svg('spark')), input, sendBtn);
    const chips = h('div', { class: 'ss-dash-chips', role: 'group', 'aria-label': 'Ideas' }, CHIPS.map((text) =>
      h('button', { type: 'button', class: 'ss-dash-chip', onclick: () => { input.value = text; input.focus(); input.setSelectionRange(text.length, text.length); } }, text)));
    // The assistant's live progress while it works, then its answer (plain text, kept until the next request).
    const stepsEl = h('ol', { class: 'ss-dash-steps', hidden: true });
    const answerEl = h('div', { class: 'ss-dash-answer', hidden: true });
    const askBox = h('section', { class: 'ss-dash-ask', 'aria-label': 'Ask Northstar' }, form, replyEl, stepsEl, answerEl, chips);
    if (ctx.api && typeof ctx.api.onDashboardProgress === 'function') {
      ctx.api.onDashboardProgress((p) => {
        if (!store.asking || !p || !p.line) return;
        const last = stepsEl.lastElementChild;
        if (last && last.textContent === p.line && !p.wait) return;
        if (last) last.classList.add('done');
        if (p.wait) {
          // The assistant waits for the owner to do a step in the Northstar browser (sign in, captcha, payment).
          const btn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-dash-continue', onclick: () => {
            btn.disabled = true; btn.textContent = 'Continuing…';
            if (ctx.api && ctx.api.dashboardContinue) ctx.api.dashboardContinue(p.wait).catch(() => {});
          } }, 'Continue');
          stepsEl.append(h('li', { class: 'ss-dash-wait' }, h('span', null, String(p.line).slice(0, 200)), btn));
        } else stepsEl.append(h('li', null, String(p.line).slice(0, 140)));
        while (stepsEl.children.length > 8) stepsEl.firstElementChild.remove();
        stepsEl.hidden = false;
      });
    }
    function showAnswer(text) {
      answerEl.replaceChildren();
      answerEl.hidden = !text;
      if (!text) return;
      // Plain text with **bold** and links; never HTML from the model.
      for (const para of String(text).split(/\n{2,}/)) {
        const pEl = h('p', null);
        String(para).split(/(\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/).forEach((part) => {
          if (/^\*\*[^*]+\*\*$/.test(part)) pEl.append(h('b', null, part.slice(2, -2)));
          else if (/^https?:\/\//.test(part)) pEl.append(h('a', { href: part, target: '_blank', rel: 'noopener' }, part));
          else if (part) pEl.append(part);
        });
        answerEl.append(pEl);
      }
    }

    let replyTimer = 0;
    function showReply(text, tone, keepMs) {
      clearTimeout(replyTimer);
      replyEl.className = 'ss-dash-reply' + (tone ? ' ss-dash-reply-' + tone : '');
      replyEl.replaceChildren();
      if (text) {
        if (tone === 'busy') replyEl.append(h('span', { class: 'ss-dash-spin', 'aria-hidden': 'true' }));
        else if (tone === 'ok') replyEl.append(svg('check'));
        else if (tone === 'bad') replyEl.append(svg('alert'));
        replyEl.append(h('span', null, text));
      }
      if (keepMs) replyTimer = setTimeout(() => { replyEl.classList.add('ss-dash-reply-gone'); replyTimer = setTimeout(() => showReply(''), 400); }, keepMs);
    }
    function setAsking(on) {
      store.asking = on;
      form.classList.toggle('ss-dash-ask-busy', on);
      input.readOnly = on;
      sendBtn.disabled = on;
    }
    function ask() {
      const text = input.value.trim();
      if (store.asking) return;
      if (!text) { input.focus(); return; }
      if (!api) { showReply('Suggestions are not available in this build.', 'bad'); return; }
      setAsking(true);
      stepsEl.replaceChildren(); stepsEl.hidden = true; showAnswer('');
      showReply('Working on it…', 'busy');
      Promise.resolve().then(() => api.ask(text)).then((res) => {
        setAsking(false);
        stepsEl.hidden = true;
        if (res && res.ok) {
          input.value = '';
          showReply(res.reply || 'Added to your list to approve.', 'ok', 9000);
          showAnswer(res.answer || '');
          const items = (res.items && res.items.length ? res.items : res.item ? [res.item] : []).filter((it) => it && it.id);
          if (items.length) {
            for (const it of items) { upsert(it); store.fresh.unshift(it.id); }
            if (store.filter !== 'all') setFilter('all', true);
            else paintAll(false);
            for (const it of items) highlight(it.id);
          }
        } else {
          showReply((res && res.reply) || 'Could you say a little more about what you need?', 'ask');
          input.focus();
        }
      }).catch((err) => {
        setAsking(false);
        showReply(clean(err, 'Northstar could not handle that request.'), 'bad');
        input.focus();
      });
    }

    // ---------- recommendations: header, tabs ----------
    const pendingEl = h('span', { class: 'ss-dash-pending' });
    const demoEl = h('span', { class: 'ss-dash-demo', title: 'The cards marked Demo are samples. Approving one is simulated: nothing is sent, created or opened.', hidden: true }, 'Demo data');
    const scannedEl = h('span', { class: 'ss-dash-scanned' });
    const scanLabel = h('span', null, 'Scan now');
    const scanBtn = h('button', { type: 'button', class: 'ss-btn ss-dash-scan', onclick: () => scan() }, svg('scan'), scanLabel);
    const feedHead = h('div', { class: 'ss-dash-feed-head' },
      h('div', { class: 'ss-dash-feed-left' }, h('h2', { class: 'ss-dash-feed-heading' }, 'For you to approve'), pendingEl, demoEl),
      h('div', { class: 'ss-dash-feed-right' }, scannedEl, scanBtn));
    const tabEls = {};
    const tabs = h('div', { class: 'ss-dash-tabs', role: 'group', 'aria-label': 'Show' }, TABS.map((t) => {
      const count = h('span', { class: 'ss-dash-tab-count' });
      const b = h('button', { type: 'button', class: 'ss-dash-tab' + (t.id === 'done' ? ' ss-dash-tab-done' : ''), 'aria-pressed': 'false', onclick: () => setFilter(t.id) }, t.label, count);
      tabEls[t.id] = { b, count };
      return b;
    }));
    const undoEl = h('div', { class: 'ss-dash-undo', role: 'status', 'aria-live': 'polite', hidden: true });
    const noteEl = h('div', { class: 'ss-dash-feed-note', role: 'status', hidden: true });
    const listEl = h('div', { class: 'ss-dash-list', 'aria-label': 'Suggestions' });
    const emptyEl = h('div', { class: 'ss-dash-empty', hidden: true });
    const feed = h('section', { class: 'ss-dash-feed', 'aria-label': 'AI recommendations' }, feedHead, tabs, undoEl, noteEl, listEl, emptyEl);

    // ---------- next event (from Google Calendar) ----------
    const nextEl = h('section', { class: 'ss-dash-next', 'aria-label': 'Next event' });
    const calApi = ctx.api && ctx.api.calendar;
    const dayLabel = (d) => {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const that = new Date(d); that.setHours(0, 0, 0, 0);
      const diff = Math.round((that - today) / 86400000);
      if (diff === 0) return 'Today';
      if (diff === 1) return 'Tomorrow';
      return that.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    };
    const clock = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const asDate = (v, allDay) => (allDay ? new Date(`${String(v).slice(0, 10)}T00:00:00`) : new Date(v));
    function paintNext() {
      const n = store.next || {};
      const goCal = (label) => h('button', { type: 'button', class: 'ss-btn ss-dash-next-btn', onclick: () => ctx.go('calendar') }, svg('cal'), label);
      if (n.state === 'loading') { nextEl.replaceChildren(h('div', { class: 'ss-dash-next-eyebrow' }, 'Next event'), h('div', { class: 'ss-dash-next-muted' }, 'Checking your calendar')); return; }
      if (n.state === 'off') { nextEl.replaceChildren(h('div', { class: 'ss-dash-next-main' }, h('div', { class: 'ss-dash-next-eyebrow' }, 'Next event'), h('div', { class: 'ss-dash-next-muted' }, 'Connect Google Calendar to see what is next.')), goCal('Connect calendar')); return; }
      if (n.state === 'error') { nextEl.replaceChildren(h('div', { class: 'ss-dash-next-main' }, h('div', { class: 'ss-dash-next-eyebrow' }, 'Next event'), h('div', { class: 'ss-dash-next-muted' }, n.error)), goCal('Open calendar')); return; }
      const ev = n.event;
      if (!ev) { nextEl.replaceChildren(h('div', { class: 'ss-dash-next-main' }, h('div', { class: 'ss-dash-next-eyebrow' }, 'Next event'), h('div', { class: 'ss-dash-next-muted' }, 'Nothing on your calendar in the next two weeks.')), goCal('Open calendar')); return; }
      const start = asDate(ev.start, ev.allDay); const end = asDate(ev.end, ev.allDay);
      const now = new Date();
      const live = !ev.allDay && start <= now && end > now;
      const when = ev.allDay ? `${dayLabel(start)} · All day` : live ? `Now · until ${clock(end)}` : `${dayLabel(start)} · ${clock(start)} – ${clock(end)}`;
      const mins = Math.round((start - now) / 60000);
      const soon = !ev.allDay && !live && mins > 0 && mins < 120 ? `in ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} hr ${mins % 60 ? `${mins % 60} min` : ''}`.trim()}` : '';
      nextEl.replaceChildren(
        h('div', { class: 'ss-dash-next-date' + (live ? ' is-live' : '') },
          h('span', null, start.toLocaleDateString(undefined, { month: 'short' }).toUpperCase()), h('b', null, String(start.getDate()))),
        h('div', { class: 'ss-dash-next-main' },
          h('div', { class: 'ss-dash-next-eyebrow' }, live ? 'Happening now' : 'Next event', soon ? h('span', { class: 'ss-dash-next-soon' }, soon) : null),
          h('div', { class: 'ss-dash-next-title' }, ev.title || '(No title)'),
          h('div', { class: 'ss-dash-next-when' }, when, ev.location ? h('span', { class: 'ss-dash-next-where' }, ` · ${ev.location}`) : null)),
        goCal('Go to calendar'));
    }
    function loadNext() {
      if (!calApi) { store.next = { state: 'off' }; paintNext(); return; }
      if (!store.next) { store.next = { state: 'loading' }; paintNext(); }
      Promise.resolve().then(() => calApi.status()).then((st) => {
        if (!st || !st.connected) { store.next = { state: 'off' }; paintNext(); return null; }
        const from = new Date(); const to = new Date(from.getTime() + 14 * 86400000);
        return calApi.list({ from: from.toISOString(), to: to.toISOString() }).then((res) => {
          const now = Date.now();
          const events = ((res && res.events) || []).filter((e) => asDate(e.end, e.allDay).getTime() > now)
            .sort((a, b) => asDate(a.start, a.allDay) - asDate(b.start, b.allDay));
          // Prefer a timed event (what you have to show up for) over an all-day one on the same day.
          const timed = events.find((e) => !e.allDay);
          const first = events[0];
          const pick = first && first.allDay && timed && asDate(timed.start).toDateString() === asDate(first.start, true).toDateString() ? timed : first;
          store.next = { state: 'ok', event: pick || null }; paintNext();
        });
      }).catch((err) => { store.next = { state: 'error', error: clean(err, 'Your calendar could not be read.') }; paintNext(); });
    }

    const root = h('div', { class: 'ss-dash ss-dash-enter' }, hello, askBox, nextEl, feed);
    setTimeout(() => root.classList.remove('ss-dash-enter'), 1400);   // entry animation plays once

    // ---------- data ----------
    const items = () => store.asks.concat(store.data.items || []).map((it) => (store.overrides[it.id] ? Object.assign({}, it, { status: store.overrides[it.id] }) : it));
    function upsert(item) {
      const list = item.ask ? store.asks : store.data.items || (store.data.items = []);
      const at = list.findIndex((x) => x.id === item.id);
      if (at >= 0) list[at] = item; else list.unshift(item);
    }
    function apply(res) {
      if (!res || typeof res !== 'object') return;
      store.data = { items: Array.isArray(res.items) ? res.items : [], scannedAt: res.scannedAt || 0, scanning: !!res.scanning, demo: res.demo !== false, error: res.error || '' };
      store.loading = false;
      store.loadError = '';
    }
    const askOf = (id) => store.asks.find((x) => x.id === id);
    function loadAsks() {
      if (!ctx.asks) return;
      ctx.asks.list().then((list) => {
        // Answered here: the card stays, with how it went.
        const kept = store.asks.filter((x) => (x.status !== 'pending' || store.overrides[x.id]) && !list.some((y) => y.id === x.id));
        const next = list.concat(kept);
        if (JSON.stringify(next) === JSON.stringify(store.asks)) return;
        store.asks = next; paintAll(false);
      }).catch(() => {});
    }
    store.loadAsks = loadAsks;
    function load() {
      if (!api) { store.loading = false; store.loadError = 'Suggestions are not available in this build.'; paintAll(false); return Promise.resolve(); }
      const seq = ++listSeq;
      return Promise.resolve().then(() => api.list()).then((res) => {
        if (seq !== listSeq) return;
        apply(res); paintAll(false);
      }).catch((err) => {
        if (seq !== listSeq) return;
        store.loading = false; store.loadError = clean(err, 'Suggestions could not be loaded.'); paintAll(false);
      });
    }
    function scan() {
      if (!api || store.scanBusy) return;
      store.scanBusy = true;
      paintHead(); paintEmpty();
      const seq = ++listSeq;
      Promise.resolve().then(() => api.scan()).then((res) => {
        store.scanBusy = false;
        if (seq === listSeq) apply(res);
        paintAll(false);
      }).catch((err) => {
        store.scanBusy = false;
        const msg = clean(err, 'The scan did not finish.');
        if ((store.data.items || []).length) { paintAll(false); ctx.toast(msg); } else { store.loadError = msg; paintAll(false); }
      });
    }

    // ---------- card actions ----------
    function act(id, status, call, done) {
      store.overrides[id] = status;
      paintAll(false);
      return Promise.resolve().then(call).then((item) => {
        delete store.overrides[id];
        if (item && item.id) upsert(item);
        paintAll(false);
        if (done) done(item);
        return item;
      }).catch((err) => {
        delete store.overrides[id];
        paintAll(false);
        ctx.toast(clean(err, 'That did not work.'));
        load();
        throw err;
      });
    }
    function approve(id, edits) {
      if (!api) return Promise.reject(new Error('Not available.'));
      return act(id, 'working', () => (askOf(id) ? ctx.asks.answer(id, true) : api.approve(id, edits)), (item) => {
        if (!item) return;
        if (item.status === 'done') ctx.toast(item.result || 'Done.');
        else if (item.status === 'failed') ctx.toast(item.result || 'That did not work.');
      });
    }
    function dismiss(id) {
      if (!api) return Promise.reject(new Error('Not available.'));
      // Saying no to a waiting task is final, so there is no Restore.
      if (askOf(id)) return act(id, 'dismissed', () => ctx.asks.answer(id, false).then(() => { store.asks = store.asks.filter((x) => x.id !== id); }), () => ctx.toast('Dismissed.'));
      const it = items().find((x) => x.id === id);
      const p = act(id, 'dismissed', () => api.dismiss(id));
      showUndo(id, it ? it.title : '');
      return p;
    }
    function restore(id) {
      if (!api) return Promise.reject(new Error('Not available.'));
      hideUndo();
      return act(id, 'pending', () => api.restore(id));
    }
    // "Tell AI what to change": the card stays waiting; the answer says what changed or why not.
    function revise(id, text, edits) {
      if (!api || !api.revise) return Promise.resolve({ ok: false, reply: 'Not available.' });
      return api.revise(id, text, edits).then((res) => {
        if (res && res.item && res.item.id) { upsert(res.item); paintAll(false); }
        return res;
      }, (err) => ({ ok: false, reply: clean(err, 'That did not work.') }));
    }
    // Card callbacks get a promise they may await; a rejection is already reported by toast.
    const safe = (fn) => (...args) => { const p = fn(...args); if (p && p.catch) p.catch(() => {}); return p; };

    let undoTimer = 0;
    function showUndo(id, title) {
      clearTimeout(undoTimer);
      undoEl.replaceChildren(
        h('span', { class: 'ss-dash-undo-text' }, title ? 'Dismissed: ' + title : 'Suggestion dismissed.'),
        h('button', { type: 'button', class: 'ss-dash-undo-go', onclick: () => safe(restore)(id) }, 'Restore'),
        h('button', { type: 'button', class: 'ss-dash-undo-x', 'aria-label': 'Close', onclick: hideUndo }, svg('close')));
      undoEl.hidden = false;
      undoTimer = setTimeout(hideUndo, 8000);
    }
    function hideUndo() { clearTimeout(undoTimer); undoEl.hidden = true; undoEl.replaceChildren(); }

    // ---------- cards ----------
    const Cards = () => {
      const c = window.NorthstarSuggestCards;
      return c && typeof c.create === 'function' ? c : null;
    };
    function makeCard(item) {
      const C = item.ask ? null : Cards();
      if (C) {
        try {
          const node = C.create({ ctx, item, onApprove: (id, edits) => safe(approve)(id, edits), onDismiss: (id) => safe(dismiss)(id), onRestore: (id) => safe(restore)(id), onRevise: (id, text, edits) => revise(id, text, edits) });
          // A card without any button cannot be approved: the cards module is still a stub.
          if (node && node.nodeType === 1 && node.querySelector('button')) return { card: node, fallback: false };
        } catch (err) { /* fall back */ }
      }
      const card = h('article', { class: 'ss-dash-fallback-card' });
      fillFallback(card, item);
      return { card, fallback: true };
    }
    function fillFallback(card, item) {
      const st = item.status;
      const actions = st === 'dismissed'
        ? [h('button', { type: 'button', class: 'ss-btn ss-dash-fb-btn', onclick: () => safe(restore)(item.id) }, 'Restore')]
        : st === 'done' ? []
          : [h('button', { type: 'button', class: 'ss-btn ss-dash-fb-btn', disabled: st === 'working', onclick: () => safe(dismiss)(item.id) }, 'Dismiss'),
            h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-dash-fb-btn', disabled: st === 'working', onclick: () => safe(approve)(item.id) }, st === 'working' ? 'Working…' : st === 'failed' ? 'Try again' : 'Approve')];
      card.replaceChildren(...[
        h('div', { class: 'ss-dash-fb-top' },
          h('span', { class: 'ss-dash-fb-kind' }, svg(KIND_ICON[item.kind] || 'spark'), KIND_NAME[item.kind] || 'Suggestion'),
          item.source && item.source.label ? h('span', { class: 'ss-dash-fb-src' }, String(item.source.label)) : null,
          item.priority === 'high' ? h('span', { class: 'ss-dash-fb-hot' }, 'Important') : null,
          st === 'done' ? h('span', { class: 'ss-dash-fb-state' }, 'Approved') : st === 'dismissed' ? h('span', { class: 'ss-dash-fb-state' }, 'Dismissed') : null),
        h('div', { class: 'ss-dash-fb-head' }, String(item.title || '')),
        item.why ? h('p', { class: 'ss-dash-fb-why' }, String(item.why)) : null,
        item.body ? h('p', { class: 'ss-dash-fb-body' }, String(item.body)) : null,
        item.result && (st === 'done' || st === 'failed') ? h('p', { class: 'ss-dash-fb-result' + (st === 'failed' ? ' ss-dash-fb-bad' : '') }, String(item.result)) : null,
        actions.length ? h('div', { class: 'ss-dash-fb-actions' }, actions) : null].filter(Boolean));
    }
    function nodeFor(item) {
      const key = JSON.stringify(item);
      let n = nodes.get(item.id);
      if (!n) {
        const made = makeCard(item);
        const wrap = h('div', { class: 'ss-dash-item', 'data-id': item.id }, made.card);
        n = { wrap, card: made.card, key, fallback: made.fallback };
        nodes.set(item.id, n);
        // Script animations, not CSS classes: the app re-inserts the page, which would replay CSS ones.
        if (painted && !reduced() && wrap.animate) wrap.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.2,.7,.2,1)' });
        return n;
      }
      if (n.key !== key) {
        n.key = key;
        if (n.fallback) {
          // The real cards module may have arrived since (live reload): swap in a real card.
          const made = Cards() && !item.ask ? makeCard(item) : null;
          if (made && !made.fallback) { n.wrap.replaceChildren(made.card); n.card = made.card; n.fallback = false; } else fillFallback(n.card, item);
        } else {
          try { Cards().update(n.card, item); } catch (err) { /* keep the old card */ }
        }
      }
      return n;
    }
    function highlight(id) {
      const n = nodes.get(id);
      if (!n) return;
      n.wrap.classList.add('ss-dash-fresh');
      setTimeout(() => n.wrap.classList.remove('ss-dash-fresh'), 2600);
      if (!reduced() && n.wrap.animate) {
        const glow = '0 0 0 1.5px color-mix(in srgb, var(--ss-accent) 70%, transparent), 0 0 36px color-mix(in srgb, var(--ss-accent) 28%, transparent)';
        n.wrap.animate([{ boxShadow: glow }, { boxShadow: glow, offset: 0.6 }, { boxShadow: '0 0 0 0 transparent, 0 0 0 0 transparent' }], { duration: 2600, easing: 'ease-out' });
      }
      requestAnimationFrame(() => {
        try {
          const r = n.wrap.getBoundingClientRect();
          if (r.top < 90 || r.bottom > window.innerHeight - 70) n.wrap.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
        } catch (e) { /* no scroll */ }
      });
    }
    function leave(wrap) {
      if (wrap.classList.contains('ss-dash-leaving')) return;
      if (!wrap.isConnected || reduced() || !wrap.animate) { wrap.remove(); paintEmpty(); return; }
      wrap.classList.add('ss-dash-leaving');
      const height = wrap.offsetHeight;
      wrap.style.overflow = 'hidden';
      const anim = wrap.animate([
        { height: height + 'px', opacity: 1, transform: 'none', marginBottom: '14px' },
        { height: height + 'px', opacity: 0, transform: 'translateX(14px)', marginBottom: '14px', offset: 0.45 },
        { height: '0px', opacity: 0, transform: 'translateX(14px)', marginBottom: '0px' },
      ], { duration: 460, easing: 'cubic-bezier(.3,.7,.2,1)' });
      wrap.leaveAnim = anim;
      anim.onfinish = () => { wrap.leaveAnim = null; wrap.classList.remove('ss-dash-leaving'); wrap.style.overflow = ''; wrap.remove(); paintEmpty(); };
    }
    function stay(wrap) {
      if (!wrap.leaveAnim) return;
      wrap.leaveAnim.onfinish = null; wrap.leaveAnim.cancel(); wrap.leaveAnim = null;
      wrap.classList.remove('ss-dash-leaving'); wrap.style.overflow = '';
    }

    // ---------- paint ----------
    function visibleItems(all) {
      const f = store.filter;
      if (f === 'done') return all.filter((x) => CLOSED[x.status]).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const fresh = store.fresh;
      return all.filter((x) => OPEN[x.status] && (f === 'all' || x.kind === f)).sort((a, b) => {
        if (!!a.ask !== !!b.ask) return a.ask ? -1 : 1;
        const fa = fresh.indexOf(a.id); const fb = fresh.indexOf(b.id);
        if (fa !== fb) { if (fa < 0) return 1; if (fb < 0) return -1; return fa - fb; }
        const pa = PRIO[a.priority] != null ? PRIO[a.priority] : 1; const pb = PRIO[b.priority] != null ? PRIO[b.priority] : 1;
        return pa - pb || (b.createdAt || 0) - (a.createdAt || 0);
      });
    }
    function paintHead() {
      const all = items();
      const open = all.filter((x) => OPEN[x.status]);
      pendingEl.textContent = String(open.length);
      pendingEl.hidden = store.loading || !open.length;
      pendingEl.title = open.length + ' waiting for you';
      demoEl.hidden = !store.data.demo || store.loading;
      const scanning = store.scanBusy || store.data.scanning;
      scannedEl.textContent = scanning ? 'Scanning your mail, calendar and files…' : store.loading ? '' : ago(store.data.scannedAt);
      scannedEl.classList.toggle('ss-dash-scanned-busy', !!scanning);
      scanBtn.disabled = !!scanning || !api;
      scanBtn.classList.toggle('ss-dash-scan-busy', !!scanning);
      scanLabel.textContent = scanning ? 'Scanning…' : 'Scan now';
      const counts = { all: open.length, reply: 0, event: 0, action: 0, done: all.filter((x) => CLOSED[x.status]).length };
      open.forEach((x) => { if (counts[x.kind] != null) counts[x.kind] += 1; });
      TABS.forEach((t) => {
        tabEls[t.id].b.setAttribute('aria-pressed', String(t.id === store.filter));
        tabEls[t.id].count.textContent = store.loading || !counts[t.id] ? '' : String(counts[t.id]);
      });
      const err = store.data.error && all.length ? String(store.data.error) : '';
      noteEl.hidden = !err;
      noteEl.replaceChildren(...(err ? [svg('alert'), h('span', null, 'The last scan had a problem: ' + err)] : []));
    }
    function paintList(instant) {
      const all = items();
      const vis = visibleItems(all);
      const want = new Set(vis.map((x) => x.id));
      // Forget nodes for suggestions that no longer exist.
      const ids = new Set(all.map((x) => x.id));
      for (const [id, n] of nodes) if (!ids.has(id)) { if (n.wrap.isConnected && !instant) leave(n.wrap); else n.wrap.remove(); nodes.delete(id); }
      // Animate out a card that was approved / dismissed; drop instantly on a tab switch.
      [...listEl.children].forEach((wrap) => {
        if (want.has(wrap.getAttribute('data-id'))) return;
        if (instant) { stay(wrap); wrap.remove(); } else leave(wrap);
      });
      const order = vis.map((item) => nodeFor(item).wrap);
      let cursor = listEl.firstChild;
      for (const wrap of order) {
        stay(wrap);
        while (cursor && cursor !== wrap && cursor.classList.contains('ss-dash-leaving')) cursor = cursor.nextSibling;
        if (cursor === wrap) { cursor = cursor.nextSibling; continue; }
        listEl.insertBefore(wrap, cursor);
      }
      painted = true;
    }
    function emptyNote(icon, title, text, action) {
      return [h('span', { class: 'ss-dash-empty-icon' }, icon === 'spin' ? h('span', { class: 'ss-dash-spin' }) : svg(icon)),
        h('div', { class: 'ss-dash-empty-head' }, title), text ? h('p', { class: 'ss-dash-empty-text' }, text) : null, action || null];
    }
    function paintEmpty() {
      const all = items();
      const vis = visibleItems(all);
      if (vis.length || listEl.querySelector('.ss-dash-leaving')) { emptyEl.hidden = true; emptyEl.replaceChildren(); return; }
      const scanning = store.scanBusy || store.data.scanning;
      const anyOpen = all.some((x) => OPEN[x.status]);
      const scanAction = (label) => h('button', { type: 'button', class: 'ss-btn ss-dash-empty-btn', disabled: !!scanning || !api, onclick: () => scan() }, svg('scan'), label || 'Scan now');
      let content;
      if (store.loading) content = emptyNote('spin', 'Loading suggestions…', '');
      else if (store.loadError && !all.length) {
        content = emptyNote('alert', 'Suggestions could not load', store.loadError,
          h('button', { type: 'button', class: 'ss-btn ss-dash-empty-btn', onclick: () => { store.loading = true; store.loadError = ''; paintAll(false); load(); } }, svg('scan'), 'Try again'));
      } else if (scanning && !anyOpen && store.filter !== 'done') content = emptyNote('spin', 'Scanning…', 'Looking through your mail, calendar and files for things to do.');
      else if (store.data.error && !all.length) content = emptyNote('alert', 'The scan had a problem', String(store.data.error), scanAction('Try again'));
      else if (store.filter === 'done') content = emptyNote('check', 'Nothing here yet', 'Suggestions you approve or dismiss show up here.');
      else if (store.filter !== 'all' && anyOpen) {
        const what = { reply: 'No replies waiting', event: 'No calendar suggestions', action: 'No other actions' }[store.filter];
        content = emptyNote('check', what, 'Other suggestions are still waiting for you.',
          h('button', { type: 'button', class: 'ss-btn ss-dash-empty-btn', onclick: () => setFilter('all') }, 'Show all'));
      } else content = emptyNote('check', 'You’re all caught up', 'Nothing needs your approval right now. New suggestions will show up here as Northstar finds them.', scanAction());
      emptyEl.replaceChildren(...content.filter(Boolean));
      emptyEl.hidden = false;
    }
    function paintAll(instant) { paintHead(); paintList(instant); paintEmpty(); }
    function setFilter(id, keepUndo) {
      if (store.filter === id) return;
      store.filter = id;
      if (!keepUndo && id === 'done') hideUndo();
      paintAll(true);
    }

    // ---------- start ----------
    paintGreeting();
    paintAll(true);
    // Opening the page scans for new suggestions when the last scan is more than 30 minutes old.
    load().then(() => { const d = store.data || {}; if (!d.scanning && !store.scanBusy && Date.now() - (Number(d.scannedAt) || 0) > 30 * 60000) scan(); });
    loadAsks();
    setInterval(() => { if (root.isConnected) loadAsks(); }, 8000);
    loadNext();
    if (calApi && typeof ctx.api.onCalendarChanged === 'function') ctx.api.onCalendarChanged(() => loadNext());
    if (ctx.api && typeof ctx.api.onSuggestionsChanged === 'function') ctx.api.onSuggestionsChanged(() => load());
    // Keep the greeting and "Last scanned" fresh without touching the list.
    setInterval(() => { if (root.isConnected) { paintGreeting(); paintHead(); paintNext(); } }, 60000);
    setInterval(() => { if (root.isConnected) loadNext(); }, 10 * 60000);
    return root;
  }

  window.NorthstarPages = window.NorthstarPages || {};
  window.NorthstarPages.dashboard = {
    render(ctx) {
      if (!ctx.store.root) ctx.store.root = build(ctx); else ctx.store.loadAsks();
      return ctx.store.root;
    },
  };
}());
