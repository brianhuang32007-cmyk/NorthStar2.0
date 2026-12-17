// starship/pages/calendar-compose.js - the new-event / edit-event form. See main/starship/README.md.
// window.NorthstarCalendarCompose.open({ ctx, event, onSaved, onClosed }) -> { close() }
(function () {
  'use strict';

  const MAX = { title: 300, location: 500, description: 8000 };
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const TIME = /^\d{2}:\d{2}/;
  let current = null;                 // the open form, if any (opening another replaces it)
  let serial = 0;

  // ---- dates (all local time) ----
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const valid = (d) => d instanceof Date && !Number.isNaN(d.getTime());
  function localDate(day, time) {     // "2026-11-17", "14:00" -> local Date (or null)
    if (!DAY.test(day || '')) return null;
    const [y, m, d] = day.split('-').map(Number);
    let hh = 0; let mm = 0;
    if (time != null) { if (!TIME.test(time)) return null; hh = Number(time.slice(0, 2)); mm = Number(time.slice(3, 5)); }
    const out = new Date(y, m - 1, d, hh, mm, 0, 0);
    return valid(out) && out.getDate() === d ? out : null;
  }
  function addDays(day, n) { const d = localDate(day); if (!d) return day; d.setDate(d.getDate() + n); return ymd(d); }
  function dayDiff(a, b) { const x = localDate(a); const y = localDate(b); return x && y ? Math.round((y - x) / 86400000) : null; }
  function isoLocal(d) {              // local wall time + the UTC offset in force on that date
    const off = -d.getTimezoneOffset(); const a = Math.abs(off);
    return `${ymd(d)}T${hm(d)}:00${off >= 0 ? '+' : '-'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }
  function nextHour() { const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0); return d; }
  function parseMoment(value) {       // an Event/EventInput start or end -> local Date (or null)
    if (value instanceof Date) return valid(value) ? new Date(value.getTime()) : null;
    if (typeof value !== 'string' || !value) return null;
    if (DAY.test(value)) return localDate(value, '09:00');
    const d = new Date(value);
    return valid(d) ? d : null;
  }

  // The form's starting values. All-day end is shown INCLUSIVE (contract end minus one day).
  function initial(event) {
    const ev = event || {};
    const allDay = !!ev.allDay;
    if (allDay && typeof ev.start === 'string' && DAY.test(ev.start.slice(0, 10))) {
      const sDay = ev.start.slice(0, 10);
      let eDay = typeof ev.end === 'string' && DAY.test(ev.end.slice(0, 10)) ? addDays(ev.end.slice(0, 10), -1) : sDay;
      if (eDay < sDay) eDay = sDay;
      return { allDay, sDate: sDay, eDate: eDay, sTime: '09:00', eTime: '10:00' };
    }
    const start = parseMoment(ev.start) || nextHour();
    let end = parseMoment(ev.end);
    if (!end || end < start) end = new Date(start.getTime() + 3600000);
    return { allDay, sDate: ymd(start), eDate: ymd(end), sTime: hm(start), eTime: hm(end) };
  }

  const svg = (d) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) el.setAttribute(k, v);
    for (const part of d) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', part); el.append(p); }
    return el;
  };
  const ICON = {
    close: ['M6 6l12 12', 'M18 6L6 18'],
    trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6'],
    external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
  };
  const cleanError = (err) => String((err && err.message) || err || '')
    .replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '') || 'Something went wrong.';

  function open(opts) {
    const { ctx, event, onSaved, onClosed } = opts || {};
    if (current) current.close();
    const h = ctx.h;
    const editing = !!(event && event.id);
    const uid = `ss-calform-${++serial}`;
    const init = initial(event);
    const state = { allDay: init.allDay, busy: false, confirming: false, dirty: false, closed: false,
      durMs: null, durDays: null, lastFocus: null };
    const returnFocus = document.activeElement;

    // ---- fields ----
    const field = (label, id, control) => h('div', { class: 'ss-calform-field' },
      h('label', { class: 'ss-calform-label', for: id }, label), control);
    const title = h('input', { class: 'ss-calform-input', id: `${uid}-title`, type: 'text', maxlength: MAX.title, autocomplete: 'off',
      spellcheck: 'true', placeholder: 'Add a title', 'aria-required': 'true', value: String((event && event.title) || '').slice(0, MAX.title) });
    const sDate = h('input', { class: 'ss-calform-input ss-calform-date', id: `${uid}-sdate`, type: 'date', 'aria-label': 'Start date', value: init.sDate });
    const sTime = h('input', { class: 'ss-calform-input ss-calform-time', id: `${uid}-stime`, type: 'time', 'aria-label': 'Start time', value: init.sTime });
    const eDate = h('input', { class: 'ss-calform-input ss-calform-date', id: `${uid}-edate`, type: 'date', 'aria-label': 'End date', value: init.eDate });
    const eTime = h('input', { class: 'ss-calform-input ss-calform-time', id: `${uid}-etime`, type: 'time', 'aria-label': 'End time', value: init.eTime });
    const location = h('input', { class: 'ss-calform-input', id: `${uid}-loc`, type: 'text', maxlength: MAX.location, autocomplete: 'off',
      placeholder: 'Add a place or a link', value: String((event && event.location) || '').slice(0, MAX.location) });
    const description = h('textarea', { class: 'ss-calform-input ss-calform-textarea', id: `${uid}-desc`, rows: '4', maxlength: MAX.description,
      placeholder: 'Add notes', value: String((event && event.description) || '').slice(0, MAX.description) });
    const allDaySwitch = h('button', { class: 'ss-calform-switch', id: `${uid}-allday`, type: 'button', role: 'switch',
      'aria-checked': String(state.allDay), 'aria-labelledby': `${uid}-allday-label` }, h('span', { class: 'ss-calform-switch-knob', 'aria-hidden': 'true' }));
    const allDayRow = h('div', { class: 'ss-calform-toggle' },
      h('span', { class: 'ss-calform-label', id: `${uid}-allday-label`, onclick: () => allDaySwitch.click() }, 'All day'), allDaySwitch);
    const timeMsg = h('p', { class: 'ss-calform-hint', id: `${uid}-timemsg`, role: 'status', hidden: true });
    const errorBox = h('p', { class: 'ss-calform-error', role: 'alert', hidden: true });

    // ---- footer ----
    const saveLabel = editing ? 'Save changes' : 'Add event';
    const saveBtn = h('button', { class: 'ss-btn ss-btn-solid ss-calform-save', type: 'submit' }, saveLabel);
    const cancelBtn = h('button', { class: 'ss-btn', type: 'button', onclick: () => requestClose() }, 'Cancel');
    const deleteBtn = editing ? h('button', { class: 'ss-calform-delete', type: 'button', onclick: () => setConfirming(true) },
      svg(ICON.trash), h('span', null, 'Delete')) : null;
    const link = editing && typeof event.link === 'string' && /^https?:\/\//i.test(event.link)
      ? h('a', { class: 'ss-calform-link', href: event.link, target: '_blank', rel: 'noreferrer' }, h('span', null, 'Open in Google Calendar'), svg(ICON.external)) : null;
    const actions = h('div', { class: 'ss-calform-actions' },
      h('div', { class: 'ss-calform-actions-side' }, deleteBtn), h('div', { class: 'ss-calform-actions-main' }, cancelBtn, saveBtn));
    const keepBtn = h('button', { class: 'ss-btn', type: 'button', onclick: () => setConfirming(false) }, 'Keep');
    const confirmBtn = h('button', { class: 'ss-btn ss-calform-danger', type: 'button', onclick: () => doDelete() }, 'Delete');
    const confirmRow = h('div', { class: 'ss-calform-actions ss-calform-confirm', role: 'group', 'aria-label': 'Confirm delete', hidden: true },
      h('p', { class: 'ss-calform-confirm-text' }, 'Delete this event?'),
      h('div', { class: 'ss-calform-actions-main' }, keepBtn, confirmBtn));

    // New events can also be described in plain words: AI reads it, creates the event in
    // Google Calendar and the form closes.
    let aiRow = null;
    if (!editing && ctx.api && ctx.api.calendar && typeof ctx.api.calendar.ask === 'function') {
      const aiInput = h('input', { type: 'text', maxlength: '2000', 'aria-label': 'Describe the event for AI',
        placeholder: 'Describe it: dinner with Sam next Friday 7pm at Nopa, bring the gift' });
      const aiBtn = h('button', { type: 'button', disabled: true }, 'Create with AI');
      const run = async () => {
        const text = aiInput.value.trim();
        if (!text || state.busy || state.closed) return;
        state.busy = 'ai'; showError(''); sync(); aiBtn.disabled = true; aiBtn.textContent = 'Creating…'; aiInput.readOnly = true;
        let res = null; let failure = '';
        try { res = await ctx.api.calendar.ask(text); } catch (err) { failure = cleanError(err); }
        if (state.closed) return;
        state.busy = false; aiInput.readOnly = false; aiBtn.textContent = 'Create with AI'; aiBtn.disabled = !aiInput.value.trim();
        if (res && res.ok && res.event) { finish(res.event, res.reply || 'Event added to Google Calendar.'); return; }
        sync(); showError(failure || (res && res.reply) || 'That could not be added. Try again or fill in the form.');
        aiInput.focus();
      };
      aiInput.addEventListener('input', () => { aiBtn.disabled = !aiInput.value.trim() || !!state.busy; });
      aiInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run(); } });
      aiBtn.addEventListener('click', run);
      aiRow = h('div', { class: 'ss-calform-ai' }, h('span', { class: 'ss-calform-ai-ico', 'aria-hidden': 'true' }, ctx.icon('sparkle')), aiInput, aiBtn);
    }
    const closeBtn = h('button', { class: 'ss-calform-close', type: 'button', 'aria-label': 'Close', onclick: () => requestClose() }, svg(ICON.close));
    const form = h('form', { class: 'ss-calform-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); save(); } },
      h('div', { class: 'ss-calform-body' },
        aiRow, aiRow ? h('div', { class: 'ss-calform-or' }, 'or fill it in') : null,
        field('Title', title.id, title),
        allDayRow,
        h('div', { class: 'ss-calform-when' },
          h('div', { class: 'ss-calform-field', role: 'group', 'aria-labelledby': `${uid}-start-label` },
            h('label', { class: 'ss-calform-label', id: `${uid}-start-label`, for: sDate.id }, 'Start'), h('div', { class: 'ss-calform-pair' }, sDate, sTime)),
          h('div', { class: 'ss-calform-field', role: 'group', 'aria-labelledby': `${uid}-end-label` },
            h('label', { class: 'ss-calform-label', id: `${uid}-end-label`, for: eDate.id }, 'End'), h('div', { class: 'ss-calform-pair' }, eDate, eTime)),
          timeMsg),
        field('Location', location.id, location),
        field('Description', description.id, description),
        errorBox),
      actions, confirmRow);
    const panel = h('div', { class: 'ss-panel ss-calform-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${uid}-heading` },
      h('header', { class: 'ss-calform-head' },
        h('div', null, h('div', { class: 'ss-eyebrow' }, 'Google Calendar'),
          h('h2', { class: 'ss-h2 ss-calform-heading', id: `${uid}-heading` }, editing ? 'Edit event' : 'New event')),
        h('div', { class: 'ss-calform-head-side' }, link, closeBtn)),
      form);
    const overlay = h('div', { class: 'ss-calform-overlay' }, panel);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && !state.dirty) requestClose(); });

    // ---- behaviour ----
    const startOf = () => (state.allDay ? localDate(sDate.value) : localDate(sDate.value, sTime.value));
    const endOf = () => (state.allDay ? localDate(eDate.value) : localDate(eDate.value, eTime.value));
    function rememberDuration() {       // kept so that moving the start moves the end with it
      const s = startOf(); const e = endOf();
      if (!s || !e || e < s) return;
      if (state.allDay) state.durDays = dayDiff(sDate.value, eDate.value); else state.durMs = e - s;
    }
    function problem() {
      const s = startOf(); const e = endOf();
      if (!s || !e) return state.allDay ? 'Choose a start and an end date.' : 'Choose a start and an end date and time.';
      if (e < s) return 'The end is before the start.';
      return '';
    }
    function sync() {
      allDaySwitch.setAttribute('aria-checked', String(state.allDay));
      panel.classList.toggle('is-allday', state.allDay);
      sTime.hidden = state.allDay; eTime.hidden = state.allDay;
      const msg = problem();
      timeMsg.textContent = msg; timeMsg.hidden = !msg;
      for (const el of [eDate, eTime]) { if (msg) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); }
      if (msg) eDate.setAttribute('aria-describedby', timeMsg.id); else eDate.removeAttribute('aria-describedby');
      const blocked = !!state.busy;
      saveBtn.disabled = blocked || !!msg || !title.value.trim();
      saveBtn.textContent = state.busy === 'save' ? 'Saving…' : saveLabel;
      confirmBtn.textContent = state.busy === 'delete' ? 'Deleting…' : 'Delete';
      for (const el of [cancelBtn, deleteBtn, keepBtn, confirmBtn, closeBtn, allDaySwitch]) if (el) el.disabled = blocked;
      for (const el of [title, sDate, sTime, eDate, eTime, location, description]) el.readOnly = blocked;
      actions.hidden = state.confirming; confirmRow.hidden = !state.confirming;
    }
    function onStartChange() {
      const s = startOf();
      if (s) {
        if (state.allDay && state.durDays != null) eDate.value = addDays(sDate.value, state.durDays);
        else if (!state.allDay && state.durMs != null) { const e = new Date(s.getTime() + state.durMs); eDate.value = ymd(e); eTime.value = hm(e); }
      }
      sync();
    }
    function onEndChange() { rememberDuration(); sync(); }
    function toggleAllDay() {
      if (state.busy) return;
      state.allDay = !state.allDay; state.dirty = true;
      if (!state.allDay) { if (!TIME.test(sTime.value)) sTime.value = '09:00'; if (!TIME.test(eTime.value)) eTime.value = '10:00'; }
      const s = startOf(); const e = endOf();
      if (s && e && e < s) { if (state.allDay) eDate.value = sDate.value; else { const x = new Date(s.getTime() + 3600000); eDate.value = ymd(x); eTime.value = hm(x); } }
      state.durMs = null; state.durDays = null; rememberDuration(); sync();
    }
    function showError(text) { errorBox.textContent = text || ''; errorBox.hidden = !text; if (text) errorBox.scrollIntoView({ block: 'nearest' }); }
    function setConfirming(on) {
      if (state.busy) return;
      state.confirming = on; showError(''); sync();
      (on ? keepBtn : deleteBtn || title).focus();
    }
    function input() {                  // the EventInput sent to Google
      const base = { title: title.value.trim().slice(0, MAX.title), allDay: state.allDay,
        location: location.value.trim().slice(0, MAX.location), description: description.value.slice(0, MAX.description) };
      if (state.allDay) return Object.assign(base, { start: sDate.value, end: addDays(eDate.value, 1) });   // contract end is EXCLUSIVE
      return Object.assign(base, { start: isoLocal(startOf()), end: isoLocal(endOf()) });
    }
    function finish(result, message) {
      try { if (typeof onSaved === 'function') onSaved(result); } catch (err) { /* the page's handler failed; the change itself is saved */ }
      try { if (ctx.toast) ctx.toast(message); } catch (err) { /* ignore */ }
      close();
    }
    async function save() {
      if (state.busy || state.closed || state.confirming || problem() || !title.value.trim()) return;
      state.busy = 'save'; showError(''); sync();
      try {
        const data = input();
        const saved = editing ? await ctx.api.calendar.update(event.id, data) : await ctx.api.calendar.create(data);
        if (state.closed) return;
        state.busy = false;
        finish(saved, editing ? 'Event updated.' : 'Event added to Google Calendar.');
      } catch (err) {
        if (state.closed) return;
        state.busy = false; sync(); showError(cleanError(err));
      }
    }
    async function doDelete() {
      if (state.busy || state.closed || !editing) return;
      state.busy = 'delete'; showError(''); sync();
      try {
        await ctx.api.calendar.remove(event.id);
        if (state.closed) return;
        state.busy = false;
        finish(null, 'Event deleted.');
      } catch (err) {
        if (state.closed) return;
        state.busy = false; state.confirming = false; sync(); showError(cleanError(err));
      }
    }

    // ---- keyboard, focus, lifecycle ----
    const focusables = () => Array.from(panel.querySelectorAll('button, input, textarea, a[href]'))
      .filter((el) => !el.disabled && !el.hidden && el.getClientRects().length);
    function onKey(e) {
      if (state.closed) return;
      if (!overlay.isConnected) { close(); return; }
      track();
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (state.confirming && !state.busy) setConfirming(false); else requestClose();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault(); e.stopPropagation(); save();
      } else if (e.key === 'Tab') {
        const list = focusables();
        if (!list.length) { e.preventDefault(); return; }
        const first = list[0]; const last = list[list.length - 1]; const at = document.activeElement;
        if (!panel.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    }
    // The app re-renders by re-inserting the .ss root's parent, which drops focus. Keep the dialog
    // attached and put focus back where it was. (The dialog itself is never rebuilt.)
    const watcher = new MutationObserver(() => {
      if (state.closed) return;
      if (!overlay.isConnected) {
        const root = document.querySelector('.ss');
        if (!root) { close(); return; }
        root.append(overlay);
      }
      if (!panel.contains(document.activeElement)) {
        const target = state.lastFocus && panel.contains(state.lastFocus) && !state.lastFocus.disabled && !state.lastFocus.hidden ? state.lastFocus : title;
        try { target.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      }
    });
    function requestClose() { if (!state.busy) close(); }
    function close() {
      if (state.closed) return;
      state.closed = true;
      watcher.disconnect();
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (current === handle) current = null;
      if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') { try { returnFocus.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
      try { if (typeof onClosed === 'function') onClosed(); } catch (err) { /* ignore */ }
    }

    const track = () => { if (panel.contains(document.activeElement)) state.lastFocus = document.activeElement; };
    for (const type of ['focusin', 'input', 'keyup', 'click']) panel.addEventListener(type, track);
    form.addEventListener('input', () => { state.dirty = true; if (!errorBox.hidden) showError(''); });
    title.addEventListener('input', sync);
    for (const el of [sDate, sTime]) { el.addEventListener('input', onStartChange); el.addEventListener('change', onStartChange); }
    for (const el of [eDate, eTime]) { el.addEventListener('input', onEndChange); el.addEventListener('change', onEndChange); }
    allDaySwitch.addEventListener('click', toggleAllDay);
    document.addEventListener('keydown', onKey, true);

    const handle = { close };
    current = handle;
    rememberDuration(); sync();
    (document.querySelector('.ss') || document.body).append(overlay);
    watcher.observe(document.body, { childList: true, subtree: true });
    title.focus({ preventScroll: true });
    if (editing) title.setSelectionRange(title.value.length, title.value.length);
    return handle;
  }

  window.NorthstarCalendarCompose = { open };
}());
