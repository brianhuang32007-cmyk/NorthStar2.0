// starship/pages/calendar-chat.js - the chat box docked at the bottom of the Calendar page.
// window.NorthstarCalendarChat.create({ ctx, onCreated }) -> one DOM node, built once and kept by
// the page. It sends the sentence to ctx.api.calendar.ask() and shows the reply. All replies and
// event text are rendered as text nodes, never as HTML. See main/starship/README.md.
(function () {
  'use strict';

  const SUGGESTIONS = ['Coffee with Sam tomorrow at 10', 'Block Friday afternoon for focus', 'Dentist next Tuesday 3 to 4pm'];
  const PLACEHOLDER = 'Tell Northstar what to add: lunch with Maya Friday at noon';
  const OFFLINE_HINT = 'Connect Google Calendar to add events by chat';
  const MAX_TURNS = 30;

  // "2026-11-17" -> local midnight (new Date('2026-11-17') would be UTC and can land on the wrong day).
  function localDay(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function dayLabel(date) {
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (date.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString(undefined, opts);
  }
  function timeLabel(date) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  // -> { title, day, time } for the summary chip, from the contract's Event formats.
  function summarize(event) {
    const ev = event || {};
    const title = String(ev.title || '').trim() || '(No title)';
    if (ev.allDay) {
      const start = localDay(ev.start);
      if (!start) return { title, day: '', time: 'All day' };
      const end = localDay(ev.end);
      let last = start;
      if (end && end > start) last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1); // end is exclusive
      const day = sameDay(start, last) ? dayLabel(start) : `${dayLabel(start)} to ${dayLabel(last)}`;
      return { title, day, time: 'All day' };
    }
    const start = new Date(ev.start);
    if (Number.isNaN(start.getTime())) return { title, day: '', time: '' };
    const end = ev.end ? new Date(ev.end) : null;
    let time = timeLabel(start);
    if (end && !Number.isNaN(end.getTime()) && end > start) {
      time += sameDay(start, end) ? ` to ${timeLabel(end)}` : ` to ${dayLabel(end)}, ${timeLabel(end)}`;
    }
    return { title, day: dayLabel(start), time };
  }

  // Up arrow in the same 24x24 line style as the app's icons (there is no arrow in icons.js).
  function arrowIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ss-calchat-arrow');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M12 19V5M5.5 11.5L12 5l6.5 6.5');
    svg.append(path);
    return svg;
  }

  function create({ ctx, onCreated }) {
    const { h, icon } = ctx;
    const api = (ctx.api && ctx.api.calendar) || null;
    const store = ctx.store || {};
    // Kept on the page's store so the conversation survives even if the page rebuilds its root.
    const turns = Array.isArray(store.calchatTurns) ? store.calchatTurns : (store.calchatTurns = []);
    let sending = false;
    let connected = true;       // assumed until status() says otherwise

    const jump = (event) => { if (typeof onCreated === 'function') { try { onCreated(event); } catch { /* the page's problem */ } } };

    const input = h('input', {
      class: 'ss-calchat-input', type: 'text', id: 'ss-calchat-input', autocomplete: 'off', spellcheck: 'false', maxlength: '500',
      placeholder: PLACEHOLDER, 'aria-label': 'Describe an event for Northstar to add to your calendar',
      oninput: () => sync(),
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } },
    });
    const sendBtn = h('button', { class: 'ss-calchat-send', type: 'button', 'aria-label': 'Send to Northstar', title: 'Send', onclick: () => send() },
      h('span', { class: 'ss-calchat-send-icon' }, arrowIcon()));
    const busy = h('div', { class: 'ss-calchat-busy', 'aria-hidden': 'true' },
      h('span', { class: 'ss-calchat-busy-text' }, 'Adding to your calendar…'),
      h('span', { class: 'ss-calchat-dots' }, h('i'), h('i'), h('i')));
    const bar = h('div', { class: 'ss-calchat-bar' },
      h('label', { class: 'ss-calchat-spark', for: 'ss-calchat-input', title: 'Northstar AI' }, icon('sparkle')),
      input, busy, sendBtn);

    const list = h('div', { class: 'ss-calchat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation with Northstar' });
    const clearBtn = h('button', { class: 'ss-calchat-clear', type: 'button', onclick: () => { turns.length = 0; renderTurns(); sync(); input.focus(); } }, 'Clear');
    const strip = h('div', { class: 'ss-calchat-strip', hidden: true },
      h('div', { class: 'ss-calchat-strip-head' }, h('span', { class: 'ss-calchat-strip-title' }, 'Northstar'), clearBtn),
      list);

    const sugg = h('div', { class: 'ss-calchat-sugg', role: 'group', 'aria-label': 'Suggestions' },
      SUGGESTIONS.map((text) => h('button', { class: 'ss-calchat-sugg-chip', type: 'button',
        onclick: () => { input.value = text; sync(); input.focus(); } }, text)));

    const root = h('section', { class: 'ss-calchat', 'aria-label': 'Add events by chat' },
      sugg, h('div', { class: 'ss-calchat-dock' }, strip, bar));

    function eventChip(event) {
      const s = summarize(event);
      return h('span', { class: 'ss-calchat-event' },
        h('span', { class: 'ss-calchat-event-icon' }, icon('calendar')),
        h('span', { class: 'ss-calchat-event-title' }, s.title),
        s.day ? h('span', { class: 'ss-calchat-event-when' }, s.day) : null,
        s.time ? h('span', { class: 'ss-calchat-event-when' }, s.time) : null,
        h('button', { class: 'ss-calchat-view', type: 'button', onclick: () => jump(event) }, 'View'));
    }

    function turnNode(turn) {
      const reply = turn.pending
        ? h('div', { class: 'ss-calchat-line ss-calchat-ai is-pending' },
          h('span', { class: 'ss-calchat-who' }, icon('sparkle')),
          h('span', { class: 'ss-calchat-text' }, 'Adding to your calendar…'))
        : h('div', { class: `ss-calchat-line ss-calchat-ai${turn.ok ? '' : ' is-ask'}` },
          h('span', { class: 'ss-calchat-who' }, icon('sparkle')),
          h('span', { class: 'ss-calchat-text' }, String(turn.reply || ''), turn.event ? eventChip(turn.event) : null));
      return h('div', { class: 'ss-calchat-turn' },
        h('div', { class: 'ss-calchat-line ss-calchat-me' },
          h('span', { class: 'ss-calchat-who' }, 'You'),
          h('span', { class: 'ss-calchat-text' }, String(turn.text || ''))),
        reply);
    }

    function renderTurns() {
      list.replaceChildren(...turns.map(turnNode));
      strip.hidden = turns.length === 0;
      list.scrollTop = list.scrollHeight;
    }

    // One place that reflects state onto the DOM (classes, disabled, placeholder).
    function sync() {
      const blank = !input.value.trim();
      root.classList.toggle('is-sending', sending);
      root.classList.toggle('is-off', !connected);
      root.classList.toggle('is-fresh', connected && !sending && blank && turns.length === 0);
      input.disabled = sending || !connected;
      input.placeholder = connected ? PLACEHOLDER : OFFLINE_HINT;
      sendBtn.disabled = sending || !connected || blank;
      if (connected) root.removeAttribute('title'); else root.setAttribute('title', OFFLINE_HINT);
    }

    async function send() {
      const text = input.value.trim();
      if (!text || sending || !connected) return;
      const turn = { text, pending: true };
      turns.push(turn);
      if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);
      sending = true;
      renderTurns();
      sync();
      let result;
      try {
        if (!api || typeof api.ask !== 'function') throw new Error('Calendar chat is not available yet.');
        result = await api.ask(text);
      } catch (err) {
        result = { ok: false, reply: (err && err.message) || 'Something went wrong. Try again.' };
      }
      const ok = !!(result && result.ok && result.event);
      turn.pending = false;
      turn.ok = ok;
      turn.event = ok ? result.event : null;
      turn.reply = String((result && result.reply) || (ok ? 'Added to your calendar.' : 'I could not add that. Try adding a day and a time.'));
      sending = false;
      if (ok) input.value = '';           // on a question or an error the text stays, to add detail
      renderTurns();
      sync();
      input.focus();
      if (ok) jump(turn.event);
    }

    async function refreshStatus() {
      if (!api || typeof api.status !== 'function') return;
      try {
        const status = await api.status();
        connected = !!(status && status.connected);
      } catch { /* keep the last known state */ }
      sync();
    }

    // A turn left "pending" by a rebuilt page can never finish: close it out.
    turns.forEach((t) => { if (t.pending) { t.pending = false; t.ok = false; t.reply = 'That request was interrupted. Send it again.'; } });
    renderTurns();
    sync();
    refreshStatus();
    if (ctx.api && typeof ctx.api.onCalendarChanged === 'function') ctx.api.onCalendarChanged(() => refreshStatus());
    return root;
  }

  window.NorthstarCalendarChat = { create };
}());
