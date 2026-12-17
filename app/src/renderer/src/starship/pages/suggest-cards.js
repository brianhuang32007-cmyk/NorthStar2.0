// starship/pages/suggest-cards.js - one card per AI suggestion on the Northstar Dashboard.
// Contract: main/starship/README.md. Class prefix ss-sg-.
//
//   window.NorthstarSuggestCards.create({ ctx, item, onApprove(id, edits), onDismiss(id), onRestore(id), onRevise(id, text, edits) }) -> <article>
//   onRevise (optional) resolves { ok, reply, item }: it adds a "Tell AI what to change" box to waiting cards.
//   window.NorthstarSuggestCards.update(node, item)  refreshes in place, keeping what the user typed.
//
// Mail, calendar and file text is untrusted: it is only ever inserted as text (never `html:`).
(function () {
  'use strict';

  const STATE = new WeakMap();
  const SVG = 'http://www.w3.org/2000/svg';
  let uid = 0;

  // Small line icons the shared set lacks (24x24, stroke only, 1em, current colour).
  const OWN_ICONS = {
    reply: ['M9 8L4 12.5 9 17', 'M4.5 12.5H14a6 6 0 016 6V20'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    link: ['M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1 1', 'M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1-1'],
    file: ['M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h4'],
    note: ['M5 4h14v11l-5 5H5z', 'M14 20v-5h5', 'M8.5 9h7', 'M8.5 12.5h4'],
    folder: ['M3 7a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V18a2 2 0 01-2 2H5a2 2 0 01-2-2z'],
    external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4'],
    undo: ['M9 7L4.5 11.5 9 16', 'M5 11.5h9.5a5 5 0 010 10H12'],
    edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  };
  function ownIcon(name) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '1em'); svg.setAttribute('height', '1em');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    svg.classList.add('oi');
    for (const d of OWN_ICONS[name] || []) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
    return svg;
  }
  function ico(ctx, name) {
    if (OWN_ICONS[name]) return ownIcon(name);
    const node = ctx && typeof ctx.icon === 'function' ? ctx.icon(name) : null;
    if (node && node.setAttribute) node.setAttribute('aria-hidden', 'true');
    return node || null;
  }

  // replaceChildren() would print null as "null": drop empty children first.
  function put(el, ...kids) { el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false && k !== '')); }

  // ---------- text helpers ----------
  const str = (v) => (v == null ? '' : String(v));
  const KIND = {
    reply: { label: 'Reply', icon: 'reply', approve: 'Send reply', working: 'Sending…', demoNote: 'Demo: simulated, nothing is sent.' },
    event: { label: 'Calendar', icon: 'calendar', approve: 'Add to calendar', working: 'Adding…', demoNote: 'Demo: simulated, nothing is added to your calendar.' },
    action: { label: 'Action', icon: 'bolt', approve: 'Approve', working: 'Working…', demoNote: 'Demo: simulated, nothing is opened or saved.' },
  };
  const kindOf = (item) => KIND[item && item.kind] || KIND.action;

  function toDate(v) {
    if (v == null || v === '') return null;
    const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
    return isNaN(d.getTime()) ? null : d;
  }
  function ago(ts) {
    const t = toDate(ts);
    if (!t) return '';
    const s = Math.round((Date.now() - t.getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    if (s < 7 * 86400) return `${Math.round(s / 86400)}d ago`;
    return t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  const isDateOnly = (v) => /^\d{4}-\d{2}-\d{2}$/.test(str(v));
  function parseDay(ymd) { const [y, m, d] = str(ymd).split('-').map(Number); return new Date(y, m - 1, d); }
  const pad = (n) => String(n).padStart(2, '0');
  const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hmOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  function addDays(ymd, n) { const d = parseDay(ymd); d.setDate(d.getDate() + n); return ymdOf(d); }
  function isoLocal(ymd, hm) {
    const [y, m, d] = ymd.split('-').map(Number); const [hh, mm] = hm.split(':').map(Number);
    const dt = new Date(y, m - 1, d, hh, mm, 0);
    const off = -dt.getTimezoneOffset(); const sign = off >= 0 ? '+' : '-'; const a = Math.abs(off);
    return `${ymd}T${pad(hh)}:${pad(mm)}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }
  const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const fmtTime = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  function fmtWhen(v) {
    if (isDateOnly(v)) return fmtDay(parseDay(v));
    const d = toDate(v);
    return d ? `${fmtDay(d)}, ${fmtTime(d)}` : str(v);
  }
  // { day: "Wed, Nov 18", time: "2:00 PM – 3:00 PM" | "All day" }; an all-day end is exclusive.
  function eventRange(ev) {
    if (!ev) return { day: '', time: '' };
    if (ev.allDay || isDateOnly(ev.start)) {
      if (!isDateOnly(ev.start)) return { day: str(ev.start), time: 'All day' };
      const s = parseDay(ev.start);
      const lastYmd = isDateOnly(ev.end) ? addDays(ev.end, -1) : ev.start;
      if (lastYmd > ev.start) return { day: `${fmtDay(s)} – ${fmtDay(parseDay(lastYmd))}`, time: 'All day' };
      return { day: fmtDay(s), time: 'All day' };
    }
    const s = toDate(ev.start), e = toDate(ev.end);
    if (!s) return { day: str(ev.start), time: '' };
    if (!e) return { day: fmtDay(s), time: fmtTime(s) };
    if (ymdOf(s) === ymdOf(e)) return { day: fmtDay(s), time: `${fmtTime(s)} – ${fmtTime(e)}` };
    return { day: fmtDay(s), time: `${fmtTime(s)} – ${fmtDay(e)}, ${fmtTime(e)}` };
  }
  function shortRange(c) {
    const r = eventRange({ start: c.start, end: c.end, allDay: isDateOnly(c.start) });
    return r.time === 'All day' ? `${r.day}, all day` : r.time;
  }
  function hostOf(url) { try { return new URL(url).host.replace(/^www\./, ''); } catch (_) { return str(url); } }
  const safeUrl = (u) => (/^https?:\/\//i.test(str(u).trim()) ? str(u).trim() : '');
  function splitPath(p) {
    const s = str(p).replace(/\/+$/, '');
    const i = s.lastIndexOf('/');
    const name = i >= 0 ? s.slice(i + 1) : s;
    const folder = (i > 0 ? s.slice(0, i) : '').replace(/^\/Users\/[^/]+/, '~');
    return { name, folder };
  }

  // ---------- the field model: AI values (base) vs what the user typed (fields) ----------
  function replyBase(item) {
    const r = item.reply || {};
    return { to: str(r.to), cc: str(r.cc), subject: str(r.subject), body: str(r.body) };
  }
  function eventBase(item) {
    const e = item.event || {};
    const allDay = !!e.allDay || isDateOnly(e.start);
    let date = '', start = '09:00', end = '10:00', endDate = '';
    if (allDay && isDateOnly(e.start)) {
      date = e.start; endDate = isDateOnly(e.end) ? addDays(e.end, -1) : e.start;
      if (endDate < date) endDate = date;
    } else {
      const s = toDate(e.start), en = toDate(e.end);
      if (s) { date = ymdOf(s); start = hmOf(s); }
      if (en) end = hmOf(en);
      endDate = date;
    }
    return { title: str(e.title), allDay, date, start, end, endDate, location: str(e.location), description: str(e.description) };
  }

  // ---------- create ----------
  function create(opts) {
    const { ctx, item } = opts;
    const h = ctx.h;
    const id = `ss-sg-${++uid}`;
    const st = {
      ctx, opts, item, id, confirming: false, editOpen: false, f: {},
      base: item.kind === 'reply' ? replyBase(item) : item.kind === 'event' ? eventBase(item) : null,
    };

    const kindBadge = h('span', { class: 'ss-sg-kind' });
    const src = h('span', { class: 'ss-sg-src' });
    const prio = h('span', { class: 'ss-sg-prio', hidden: true }, h('span', { class: 'ss-sg-prio-dot', 'aria-hidden': 'true' }), 'High priority');
    const demo = h('span', { class: 'ss-sg-demo', hidden: true, title: 'Sample suggestion: approving is simulated' }, 'Demo');
    const when = h('time', { class: 'ss-sg-ago' });
    const done = h('span', { class: 'ss-sg-tick', hidden: true, 'aria-hidden': 'true' }, ownIcon('check'));
    const title = h('h3', { class: 'ss-sg-title', id: `${id}-t` });
    const why = h('p', { class: 'ss-sg-why' });
    const body = h('div', { class: 'ss-sg-body' });
    const status = h('div', { class: 'ss-sg-status', role: 'status', 'aria-live': 'polite' });
    const buttons = h('div', { class: 'ss-sg-actions' });

    // Besides Approve and Dismiss: tell AI how to change the card ("shorter", "move it to Friday").
    const reviseIn = h('input', { class: 'ss-sg-revise-in', type: 'text', maxlength: '2000', placeholder: 'Tell AI what to change…', 'aria-label': 'Tell AI what to change on this card', autocomplete: 'off',
      oninput: () => { reviseGo.disabled = st.revising || !reviseIn.value.trim(); },
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); revise(st); } } });
    const reviseGo = h('button', { type: 'button', class: 'ss-btn ss-sg-b ss-sg-revise-go', disabled: true, onclick: () => revise(st) }, 'Change');
    const reviseNote = h('div', { class: 'ss-sg-revise-note', role: 'status', 'aria-live': 'polite', hidden: true });
    // It sits in the footer row, between the status text and Dismiss / Approve, so it adds no height.
    const reviseBox = h('div', { class: 'ss-sg-revise', hidden: true }, h('span', { class: 'ss-sg-revise-ico', 'aria-hidden': 'true' }, ico(ctx, 'sparkle')), reviseIn, reviseGo);

    const node = h('article', { class: 'ss-sg', 'aria-labelledby': `${id}-t`, tabindex: '-1' },
      h('div', { class: 'ss-sg-top' }, kindBadge, src, prio, demo, h('span', { class: 'ss-sg-gap' }), when, done),
      title, why, body,
      h('div', { class: 'ss-sg-foot' }, status, reviseBox, buttons, reviseNote));
    Object.assign(st, { node, kindBadge, src, prio, demo, when, done, title, why, body, status, buttons, reviseBox, reviseIn, reviseGo, reviseNote });
    STATE.set(node, st);

    if (item.kind === 'reply') buildReply(st);
    else if (item.kind === 'event') buildEvent(st);
    else buildAction(st);

    // Cmd/Ctrl+Enter inside the card's fields is the primary action; Escape backs out of the confirm step.
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && st.confirming) { e.preventDefault(); setConfirm(st, false); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.matches('input, textarea') && canAct(st.item, st)) { e.preventDefault(); approve(st); }
    });

    paint(st);
    return node;
  }

  const canAct = (item, st) => !(st && (st.inFlight || st.revising)) && (item.status === 'pending' || item.status === 'failed' || !item.status);

  // ---------- reply ----------
  function buildReply(st) {
    const { ctx, id } = st; const h = ctx.h;
    const o = (st.item.reply && st.item.reply.original) || {};
    st.original = h('blockquote', { class: 'ss-sg-orig', 'aria-label': 'Original message' });
    fillOriginal(st, o);

    const field = (key, label) => {
      const input = h('input', { class: 'ss-sg-input', id: `${id}-${key}`, type: 'text', value: st.base[key], spellcheck: key === 'subject' ? 'true' : 'false',
        autocomplete: 'off', oninput: () => changed(st) });
      st.f[key] = input;
      return h('div', { class: 'ss-sg-row' }, h('label', { class: 'ss-sg-lab', for: input.id }, label), input);
    };
    const bodyArea = h('textarea', { class: 'ss-sg-text', id: `${id}-body`, rows: '4', value: st.base.body, spellcheck: 'true', 'aria-label': 'Reply text',
      oninput: () => { grow(bodyArea); changed(st); } });
    const toRow = field('to', 'To');
    st.ccRow = field('cc', 'Cc');
    st.ccRow.hidden = !st.base.cc;
    const subjRow = field('subject', 'Subject');
    st.f.body = bodyArea;
    st.reset = h('button', { type: 'button', class: 'ss-sg-mini', hidden: true, onclick: () => resetFields(st) }, ownIcon('undo'), 'Reset to AI draft');

    st.body.append(
      st.original,
      h('div', { class: 'ss-sg-sub' }, h('span', { class: 'ss-sg-sublab' }, ico(ctx, 'sparkle'), 'Draft reply'),
        h('span', { class: 'ss-sg-subhint' }, 'Edit it right here'), h('span', { class: 'ss-sg-gap' }), st.reset),
      h('div', { class: 'ss-sg-draft' }, toRow, st.ccRow, subjRow, bodyArea));
    afterAttach(bodyArea, () => grow(bodyArea));
  }
  function fillOriginal(st, o) {
    const h = st.ctx.h;
    const d = toDate(o.time);
    st.original.hidden = !(o.from || o.fromEmail || o.subject || o.snippet);
    put(st.original, 
      h('div', { class: 'ss-sg-orig-top' },
        h('span', { class: 'ss-sg-orig-from' }, str(o.from) || str(o.fromEmail) || 'Unknown sender'),
        o.fromEmail && o.from ? h('span', { class: 'ss-sg-orig-mail' }, str(o.fromEmail)) : null,
        h('span', { class: 'ss-sg-gap' }),
        o.time ? h('span', { class: 'ss-sg-orig-ago', title: d ? d.toLocaleString() : '' }, d ? ago(d.getTime()) : str(o.time)) : null),
      o.subject ? h('div', { class: 'ss-sg-orig-subj' }, str(o.subject)) : null,
      o.snippet ? h('p', { class: 'ss-sg-orig-text' }, str(o.snippet)) : null);
  }

  // ---------- event ----------
  function buildEvent(st) {
    const { ctx, id } = st; const h = ctx.h;
    st.tileMon = h('span', { class: 'ss-sg-tile-mon' });
    st.tileDay = h('span', { class: 'ss-sg-tile-day' });
    st.evTitle = h('div', { class: 'ss-sg-ev-name' });
    st.evWhen = h('div', { class: 'ss-sg-ev-when' });
    st.evWhere = h('div', { class: 'ss-sg-ev-where' });
    st.evDesc = h('p', { class: 'ss-sg-ev-desc' });
    st.conflicts = h('div', { class: 'ss-sg-warn', role: 'note', hidden: true });

    const inp = (key, label, type) => {
      const area = type === 'textarea';
      const input = h(area ? 'textarea' : 'input', Object.assign({ class: area ? 'ss-sg-input ss-sg-input-area' : 'ss-sg-input', id: `${id}-${key}`,
        value: st.base[key], oninput: () => { if (area) grow(input); changed(st); }, onchange: () => changed(st) }, area ? { rows: '2' } : { type }));
      st.f[key] = input;
      return h('div', { class: `ss-sg-fld ss-sg-fld-${key}` }, h('label', { class: 'ss-sg-lab', for: input.id }, label), input);
    };
    const allDay = h('input', { type: 'checkbox', class: 'ss-sg-check', id: `${id}-allday`, checked: st.base.allDay, onchange: () => changed(st) });
    st.f.allDay = allDay;
    st.editPanel = h('div', { class: 'ss-sg-edit', id: `${id}-edit`, hidden: true, role: 'group', 'aria-label': 'Event details' },
      inp('title', 'Title', 'text'),
      h('div', { class: 'ss-sg-fgrid' },
        inp('date', 'Date', 'date'),
        inp('start', 'Starts', 'time'),
        inp('end', 'Ends', 'time'),
        inp('endDate', 'Last day', 'date'),
        h('label', { class: 'ss-sg-allday', for: allDay.id }, allDay, h('span', null, 'All day'))),
      inp('location', 'Location', 'text'),
      inp('description', 'Description', 'textarea'));
    st.toggle = h('button', { type: 'button', class: 'ss-sg-mini', 'aria-expanded': 'false', 'aria-controls': st.editPanel.id,
      onclick: () => { st.editOpen = !st.editOpen; paintEvent(st); if (st.editOpen) { st.f.title.focus(); grow(st.f.description); } } },
      ownIcon('edit'), h('span', null, 'Edit details'));
    st.reset = h('button', { type: 'button', class: 'ss-sg-mini', hidden: true, onclick: () => resetFields(st) }, ownIcon('undo'), 'Reset to AI details');

    st.body.append(
      h('div', { class: 'ss-sg-ev' },
        h('div', { class: 'ss-sg-tile', 'aria-hidden': 'true' }, st.tileMon, st.tileDay),
        h('div', { class: 'ss-sg-ev-main' }, st.evTitle, st.evWhen, st.evWhere, st.evDesc)),
      st.conflicts,
      h('div', { class: 'ss-sg-sub ss-sg-sub-ev' }, st.toggle, h('span', { class: 'ss-sg-gap' }), st.reset),
      st.editPanel);
  }
  function currentEvent(st) {
    const f = st.f, allDay = f.allDay.checked;
    const out = { title: f.title.value, allDay, location: f.location.value, description: f.description.value };
    const date = f.date.value || st.base.date;
    if (!date) { out.start = (st.item.event || {}).start; out.end = (st.item.event || {}).end; return out; }
    if (allDay) {
      let last = f.endDate.value || date; if (last < date) last = date;
      out.start = date; out.end = addDays(last, 1);
    } else {
      const s = f.start.value || '09:00', e = f.end.value || s;
      out.start = isoLocal(date, s);
      out.end = isoLocal(e > s ? date : addDays(date, 1), e);   // an end at or before the start runs past midnight
    }
    return out;
  }
  function paintEvent(st) {
    const h = st.ctx.h, ev = st.item.event || {};
    const cur = currentEvent(st);
    const r = eventRange(cur);
    const sd = isDateOnly(cur.start) ? parseDay(cur.start) : toDate(cur.start);
    st.tileMon.textContent = sd ? sd.toLocaleDateString(undefined, { month: 'short' }) : '';
    st.tileDay.textContent = sd ? String(sd.getDate()) : '';
    st.evTitle.textContent = cur.title || 'Untitled event';
    put(st.evWhen, ico(st.ctx, 'clock'), h('span', null, r.day), r.time ? h('span', { class: 'ss-sg-ev-dot', 'aria-hidden': 'true' }, '·') : null, r.time ? h('span', null, r.time) : null);
    const loc = cur.location.trim();
    if (loc) {
      const url = safeUrl(loc);
      put(st.evWhere, ico(st.ctx, 'pin'),
        h('span', { class: 'ss-sg-ev-place' }, url ? hostOf(url) : loc),
        h('a', { class: 'ss-sg-ext', href: url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`, target: '_blank', rel: 'noreferrer',
          'aria-label': url ? `Open ${hostOf(url)}` : `Open ${loc} in Google Maps` }, url ? 'Open link' : 'Google Maps', ownIcon('external')));
    } else put(st.evWhere);
    st.evWhere.hidden = !loc;
    st.evDesc.textContent = cur.description;
    st.evDesc.hidden = !cur.description.trim();
    const allDay = st.f.allDay.checked;
    st.f.start.closest('.ss-sg-fld').hidden = allDay;
    st.f.end.closest('.ss-sg-fld').hidden = allDay;
    st.f.endDate.closest('.ss-sg-fld').hidden = !allDay;
    st.editPanel.hidden = !st.editOpen;
    st.toggle.setAttribute('aria-expanded', String(st.editOpen));
    st.toggle.lastChild.textContent = st.editOpen ? 'Hide details' : 'Edit details';
    const list = Array.isArray(ev.conflicts) ? ev.conflicts : [];
    st.conflicts.hidden = !list.length;
    if (list.length) {
      put(st.conflicts, h('span', { class: 'ss-sg-warn-ico' }, ico(st.ctx, 'alert')),
        h('div', { class: 'ss-sg-warn-main' },
          h('div', { class: 'ss-sg-warn-lead' }, list.length === 1 ? 'Overlaps with another event' : `Overlaps with ${list.length} events`),
          h('ul', { class: 'ss-sg-warn-list' }, list.map((c) => h('li', null, h('span', { class: 'ss-sg-warn-what' }, str(c.title) || 'Busy'), h('span', { class: 'ss-sg-warn-at' }, shortRange(c)))))));
    } else put(st.conflicts);
  }

  // ---------- action ----------
  // A Mac command is shown in full and can be edited before approving; risky ones get a warning.
  const RISKY = /\b(rm|rmdir|mv|sudo|chmod|chown|dd|mkfs|diskutil|killall|kill|shutdown|reboot|launchctl|truncate)\b|defaults\s+write|>\s*[^&]|curl[^|]*\|\s*(ba|z)?sh/;
  function buildAction(st) {
    const h = st.ctx.h;
    st.actBox = h('div', { class: 'ss-sg-act' });
    st.body.append(st.actBox);
    const a = st.item.action || {};
    if (a.type === 'mac_command') {
      st.f = st.f || {}; st.base = st.base || {};
      st.base.command = str(a.text);
      const area = h('textarea', { class: 'ss-sg-text ss-sg-cmd', rows: '2', value: st.base.command, spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Command to run' });
      st.cmdWarn = h('div', { class: 'ss-sg-warn', role: 'note' });
      const warn = () => {
        const risky = RISKY.test(area.value);
        st.cmdWarn.hidden = !risky;
        st.cmdWarn.textContent = risky ? 'This command can change or delete files. Read it carefully before approving.' : '';
      };
      area.addEventListener('input', () => { warn(); changed(st); });
      st.f.command = area;
      warn();
      st.body.append(h('div', { class: 'ss-sg-cmd-wrap' }, h('div', { class: 'ss-sg-cmd-label' }, 'Runs in Terminal (zsh) in your home folder:'), area, st.cmdWarn));
    }
  }
  function paintAction(st) {
    const h = st.ctx.h, a = st.item.action || {};
    const type = a.type;
    const icon = { open_link: 'link', open_file: 'file', note: 'note', reminder: 'clock', task: 'check', task_update: 'check',
      mac_command: 'bolt', open_app: 'bolt', browser_confirm: 'globe' }[type] || 'bolt';
    const p = a.payload || {};
    const rows = (pairs) => h('dl', { class: 'ss-sg-kv' }, pairs.filter(([, v]) => v !== undefined && v !== null && String(v) !== '').map(([k, v]) => [h('dt', null, k), h('dd', null, String(v))]));
    let target = null;
    if (type === 'open_link' && a.url) {
      target = h('div', { class: 'ss-sg-target' }, h('span', { class: 'ss-sg-target-ico' }, ico(st.ctx, 'globe')),
        h('div', { class: 'ss-sg-target-main' }, h('div', { class: 'ss-sg-target-name' }, hostOf(a.url)), h('div', { class: 'ss-sg-target-sub', title: str(a.url) }, str(a.url))));
    } else if (type === 'open_file' && a.path) {
      const p = splitPath(a.path);
      target = h('div', { class: 'ss-sg-target' }, h('span', { class: 'ss-sg-target-ico' }, ownIcon('file')),
        h('div', { class: 'ss-sg-target-main' }, h('div', { class: 'ss-sg-target-name' }, p.name),
          p.folder ? h('div', { class: 'ss-sg-target-sub', title: str(a.path) }, ownIcon('folder'), h('span', null, p.folder)) : null));
    } else if (type === 'note' && a.text) {
      target = h('blockquote', { class: 'ss-sg-quote', 'aria-label': 'Note text' }, str(a.text));
    } else if (type === 'task') {
      target = rows([['Task', p.title], ['Due', p.due ? fmtWhen(p.due) : 'No due date'], ['Course', p.course], ['Priority', p.priority !== 'normal' ? p.priority : ''], ['Notes', p.notes]]);
    } else if (type === 'task_update') {
      target = rows(Object.entries(p.patch || {}).map(([k, v]) => [k.replace(/_/g, ' '), typeof v === 'boolean' ? (v ? 'yes' : 'no') : v]));
    } else if (type === 'browser_confirm') {
      target = h('div', { class: 'ss-sg-browser' },
        a.image ? h('img', { class: 'ss-sg-shot', src: a.image, alt: 'The page, before you approve' }) : null,
        h('div', { class: 'ss-sg-target-sub', title: str(a.url) }, `On ${hostOf(a.url)} · approving clicks "${str(a.label)}" in the Northstar browser`));
    } else if (type === 'open_app') {
      target = h('div', { class: 'ss-sg-target' }, h('span', { class: 'ss-sg-target-ico' }, ico(st.ctx, 'bolt')),
        h('div', { class: 'ss-sg-target-main' }, h('div', { class: 'ss-sg-target-name' }, str(a.text))));
    } else if (type === 'reminder') {
      target = h('div', { class: 'ss-sg-target' }, h('span', { class: 'ss-sg-target-ico' }, ico(st.ctx, 'clock')),
        h('div', { class: 'ss-sg-target-main' }, h('div', { class: 'ss-sg-target-name' }, a.when ? fmtWhen(a.when) : 'No time set'),
          a.text ? h('div', { class: 'ss-sg-target-sub ss-sg-wrap' }, str(a.text)) : null));
    }
    put(st.actBox, 
      h('div', { class: 'ss-sg-act-what' }, h('span', { class: 'ss-sg-act-ico' }, ico(st.ctx, icon)),
        h('p', { class: 'ss-sg-act-detail' }, str(a.detail) || str(a.label) || 'AI will carry this out when you approve.')),
      target);
  }

  // ---------- edits: only the fields the user changed, in the contract's shape ----------
  function edits(st) {
    const kind = st.item.kind;
    if (kind === 'reply') {
      const out = {};
      for (const k of ['to', 'cc', 'subject', 'body']) if (st.f[k] && st.f[k].value !== st.base[k]) out[k] = st.f[k].value;
      return Object.keys(out).length ? { reply: out } : {};
    }
    if (kind === 'event') {
      const f = st.f, b = st.base, out = {};
      if (f.title.value !== b.title) out.title = f.title.value;
      if (f.location.value !== b.location) out.location = f.location.value;
      if (f.description.value !== b.description) out.description = f.description.value;
      // Timing travels as one unit: start, end and allDay together, so the backend never has to mix formats.
      const timing = f.allDay.checked !== b.allDay || f.date.value !== b.date ||
        (f.allDay.checked ? f.endDate.value !== b.endDate : (f.start.value !== b.start || f.end.value !== b.end));
      if (timing) { const cur = currentEvent(st); out.start = cur.start; out.end = cur.end; out.allDay = cur.allDay; }
      return Object.keys(out).length ? { event: out } : {};
    }
    if (kind === 'action' && st.f && st.f.command && st.f.command.value !== st.base.command) return { action: { text: st.f.command.value } };
    return {};
  }
  const isEdited = (st) => Object.keys(edits(st)).length > 0;

  function changed(st) {
    if (st.item.kind === 'event') paintEvent(st);
    if (st.reset) st.reset.hidden = !isEdited(st) || !canAct(st.item, st);
    st.node.classList.toggle('ss-sg-edited', isEdited(st));
  }
  function resetFields(st) {
    for (const [k, el] of Object.entries(st.f)) {
      if (el.type === 'checkbox') el.checked = !!st.base[k]; else el.value = st.base[k];
      if (el.tagName === 'TEXTAREA') grow(el);
    }
    changed(st);
    const first = st.f.body || st.f.title;
    if (first && !first.closest('[hidden]')) first.focus(); else st.node.focus();
  }

  // ---------- approve / confirm ----------
  function approve(st) {
    if (!canAct(st.item, st)) return;
    if (st.item.kind === 'reply' && !st.confirming) { setConfirm(st, true); return; }
    st.confirming = false;
    const fn = st.opts.onApprove;
    if (typeof fn !== 'function') { paint(st); return; }
    // Show "Sending…" at once so a second click can't send twice; the page's update() with the
    // new status takes over. If onApprove returns a promise, its settling also ends this state.
    st.inFlight = true;
    const settle = () => { if (st.inFlight) { st.inFlight = false; paint(st); } };
    clearTimeout(st.inFlightTimer);
    st.inFlightTimer = setTimeout(settle, 20000);
    paint(st);
    let r;
    try { r = fn(st.item.id, edits(st)); } catch (err) { settle(); throw err; }
    if (r && typeof r.then === 'function') r.then(settle, settle);
  }
  // ---------- tell AI what to change ----------
  function revise(st) {
    const fn = st.opts.onRevise;
    const text = st.reviseIn.value.trim();
    if (typeof fn !== 'function' || !text || st.revising || !canAct(st.item, st)) return;
    st.revising = true; st.confirming = false;
    st.reviseNote.hidden = false; st.reviseNote.className = 'ss-sg-revise-note';
    put(st.reviseNote, st.ctx.h('span', { class: 'ss-sg-spin', 'aria-hidden': 'true' }), st.ctx.h('span', null, 'Changing this card…'));
    paint(st);
    const finish = (res) => {
      st.revising = false;
      const ok = !!(res && res.ok);
      if (ok) {
        st.reviseIn.value = '';
        if (res.item) { st.force = true; update(st.node, res.item); st.force = false; }   // show AI's version in every field
      }
      st.reviseNote.className = `ss-sg-revise-note${ok ? ' ss-sg-revise-ok' : ' ss-sg-revise-bad'}`;
      st.reviseNote.textContent = str(res && res.reply) || (ok ? 'Changed.' : 'That did not work.');
      paint(st);
      if (st.node.contains(document.activeElement) || document.activeElement === document.body) st.reviseIn.focus();
    };
    let r;
    try { r = fn(st.item.id, text, edits(st)); } catch (err) { finish({ ok: false, reply: 'That did not work.' }); return; }
    Promise.resolve(r).then(finish, () => finish({ ok: false, reply: 'That did not work.' }));
  }

  function setConfirm(st, on) {
    st.confirming = on;
    if (on) st.reviseBox.hidden = true; else paint(st);
    paintFoot(st);
    const target = st.buttons.querySelector(on ? '[data-act="confirm"]' : '[data-act="approve"]');
    if (target) target.focus();
  }
  function recipient(st) {
    return (st.f.to && st.f.to.value.trim()) || str(st.item.reply && st.item.reply.to) || 'the sender';
  }

  // ---------- painting ----------
  function rawStatus(item) { return ['pending', 'working', 'done', 'dismissed', 'failed'].includes(item.status) ? item.status : 'pending'; }
  function statusOf(item, st) {
    const s = rawStatus(item);
    return st && st.inFlight && (s === 'pending' || s === 'failed') ? 'working' : s;
  }
  function paint(st) {
    const { item, ctx, node } = st; const h = ctx.h;
    const k = kindOf(item);
    const status = statusOf(item, st);
    node.className = `ss-sg ss-sg-k-${KIND[item.kind] ? item.kind : 'action'} ss-sg-is-${status}${item.priority === 'high' ? ' ss-sg-hi' : ''}${item.demo ? ' ss-sg-sim' : ''}`;
    node.dataset.id = str(item.id);
    node.setAttribute('aria-busy', String(status === 'working'));
    put(st.kindBadge, ico(ctx, k.icon), h('span', null, k.label));
    st.src.textContent = str(item.source && item.source.label);
    st.src.hidden = !st.src.textContent;
    st.prio.hidden = item.priority !== 'high' || status === 'done' || status === 'dismissed';
    st.demo.hidden = !item.demo;
    const d = toDate(item.createdAt);
    st.when.textContent = ago(item.createdAt);
    if (d) { st.when.setAttribute('datetime', d.toISOString()); st.when.title = d.toLocaleString(); }
    st.done.hidden = status !== 'done';
    st.title.textContent = str(item.title) || k.label;
    put(st.why, h('span', { class: 'ss-sg-why-ico', 'aria-hidden': 'true' }, ico(ctx, 'sparkle')), h('span', null, str(item.why)));
    st.why.hidden = !str(item.why).trim();

    const editable = status === 'pending' || status === 'failed';
    for (const el of Object.values(st.f)) {
      if (el.type === 'checkbox' || el.type === 'date' || el.type === 'time') el.disabled = !editable;
      else el.readOnly = !editable;
    }
    if (st.toggle) { st.toggle.disabled = !editable; st.toggle.parentNode.hidden = !editable; }
    if (!editable) st.confirming = false;

    if (item.kind === 'event') { if (!editable) st.editOpen = false; paintEvent(st); }
    else if (item.kind !== 'reply') paintAction(st);
    if (st.reset) st.reset.hidden = !isEdited(st) || !editable;
    node.classList.toggle('ss-sg-edited', isEdited(st));
    const revisable = item.kind !== 'action' || ['note', 'reminder', 'mac_command', 'task'].includes(item.action && item.action.type);
    st.reviseBox.hidden = !editable || !revisable || st.confirming || typeof st.opts.onRevise !== 'function';
    st.reviseIn.disabled = !!st.revising;
    st.reviseGo.disabled = !!st.revising || !st.reviseIn.value.trim();
    if (!editable) { st.reviseNote.hidden = true; }
    paintFoot(st);
  }

  function paintFoot(st) {
    const { item, ctx } = st; const h = ctx.h;
    const k = kindOf(item);
    const status = statusOf(item, st);
    const hadFocus = st.buttons.contains(document.activeElement);
    const approveLabel = item.kind === 'action' ? (str(item.action && item.action.label) || k.approve) : k.approve;
    const btn = (label, act, onclick, solid, extra) => h('button', Object.assign({ type: 'button', class: `ss-btn${solid ? ' ss-btn-solid' : ''} ss-sg-b`, 'data-act': act, onclick }, extra || {}), label);
    let msg = null, btns = [];

    if (status === 'working') {
      msg = h('span', { class: 'ss-sg-msg' }, h('span', { class: 'ss-sg-spin', 'aria-hidden': 'true' }), h('span', null, item.demo ? `${k.working} (simulated)` : k.working));
      btns = [btn('Dismiss', 'dismiss', null, false, { disabled: true }), btn(k.working, 'approve', null, true, { disabled: true })];
    } else if (status === 'done') {
      msg = h('span', { class: 'ss-sg-msg ss-sg-msg-ok' }, h('span', { class: 'ss-sg-msg-ico' }, ownIcon('check')),
        h('span', null, str(item.result) || 'Done'), item.demo ? h('span', { class: 'ss-sg-msg-aside' }, 'Simulated') : null);
    } else if (status === 'dismissed') {
      msg = h('span', { class: 'ss-sg-msg' }, 'Dismissed');
      btns = [btn([ownIcon('undo'), 'Restore'], 'restore', () => { if (typeof st.opts.onRestore === 'function') st.opts.onRestore(item.id); })];
    } else if (st.confirming) {
      msg = h('span', { class: 'ss-sg-msg ss-sg-msg-ask' }, h('span', { class: 'ss-sg-ask' }, `Send to ${recipient(st)}?`),
        h('span', { class: 'ss-sg-msg-aside' }, item.demo ? 'Demo: simulated, nothing is sent.' : 'Sent email can’t be taken back.'));
      btns = [btn('Back', 'back', () => setConfirm(st, false)), btn('Confirm', 'confirm', () => approve(st), true)];
    } else {
      if (status === 'failed') {
        msg = h('span', { class: 'ss-sg-msg ss-sg-msg-bad' }, h('span', { class: 'ss-sg-msg-ico' }, ico(ctx, 'alert')), h('span', null, str(item.result) || 'Something went wrong.'));
      } else if (item.demo) {
        msg = h('span', { class: 'ss-sg-msg ss-sg-msg-aside' }, k.demoNote);
      }
      const hold = st.revising ? { disabled: true } : null;
      btns = [btn('Dismiss', 'dismiss', () => { if (typeof st.opts.onDismiss === 'function') st.opts.onDismiss(item.id); }, false, hold),
        btn(status === 'failed' ? 'Try again' : approveLabel, 'approve', () => approve(st), true, hold)];
    }
    put(st.status, ...(msg ? [msg] : []));
    put(st.buttons, ...btns);
    st.buttons.hidden = !btns.length;
    if (hadFocus) {
      const next = st.buttons.querySelector('[data-act="approve"]:not(:disabled), [data-act="restore"], button:not(:disabled)');
      (next || st.node).focus();
    }
  }

  // ---------- update ----------
  function update(node, item) {
    const st = STATE.get(node);
    if (!st || !item) return;
    const prev = st.item;
    st.item = item;
    // New AI values merge under the user's edits: a field the user left untouched follows the
    // new value; a field the user changed keeps their text; the focused field is never touched.
    if ((item.kind === 'reply' || item.kind === 'event') && item.kind === prev.kind) {
      const nb = item.kind === 'reply' ? replyBase(item) : eventBase(item);
      for (const [key, el] of Object.entries(st.f)) {
        const was = st.base[key], now = nb[key];
        if (!st.force && (was === now || el === document.activeElement)) continue;
        const cur = el.type === 'checkbox' ? el.checked : el.value;
        if (st.force || cur === was) { if (el.type === 'checkbox') el.checked = !!now; else el.value = now; if (el.tagName === 'TEXTAREA') grow(el); }
      }
      st.base = nb;
      if (st.ccRow) st.ccRow.hidden = !st.base.cc && !st.f.cc.value;
      if (item.kind === 'reply') {
        const po = (prev.reply && prev.reply.original) || {}, no = (item.reply && item.reply.original) || {};
        if (JSON.stringify(po) !== JSON.stringify(no)) fillOriginal(st, no);
      }
    }
    if (item.kind === 'action' && st.f && st.f.command) {       // a Mac command AI rewrote
      const now = str(item.action && item.action.text);
      if (st.force || st.f.command.value === st.base.command) { st.f.command.value = now; grow(st.f.command); }
      st.base.command = now;
    }
    if (prev.status !== item.status) { st.confirming = false; st.inFlight = false; clearTimeout(st.inFlightTimer); }
    paint(st);
  }

  // ---------- textarea growth (CSS field-sizing where supported, else measure) ----------
  const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('field-sizing', 'content');
  function grow(el) {
    if (FIELD_SIZING || !el) return;
    el.style.height = 'auto';
    if (el.scrollHeight) el.style.height = `${el.scrollHeight + 2}px`;
  }
  function afterAttach(el, fn) {
    if (FIELD_SIZING) return;
    let tries = 0;
    const tick = () => { if (el.isConnected) fn(); else if (++tries < 120) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  window.NorthstarSuggestCards = { create, update };
}());
