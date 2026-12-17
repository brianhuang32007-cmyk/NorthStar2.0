// starship/pages/calendar-detail.js - the event detail card.
// window.NorthstarCalendarDetail.open({ ctx, event, onEdit, onClosed }) -> { close() }
// Shows everything Google Calendar holds for an event (when, where with a Google Maps link,
// meeting link, description with clickable links, guests, calendar) and an Edit button.
// Event text comes from Google and is untrusted: it is only ever inserted as text.
(function () {
  'use strict';
  const DAY = 86400000;
  let current = null;

  const pad = (n) => String(n).padStart(2, '0');
  const dayOf = (ymd) => new Date(`${ymd}T00:00:00`);
  const dateText = (d) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const timeText = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  function whenText(ev) {
    if (ev.allDay) {
      const s = dayOf(ev.start); const last = new Date(dayOf(ev.end).getTime() - DAY);     // contract end is exclusive
      return last > s ? `${dateText(s)} to ${dateText(last)}` : `${dateText(s)}, all day`;
    }
    const s = new Date(ev.start); const e = new Date(ev.end);
    if (s.toDateString() === e.toDateString()) return `${dateText(s)}, ${timeText(s)} to ${timeText(e)}`;
    return `${dateText(s)}, ${timeText(s)} to ${dateText(e)}, ${timeText(e)}`;
  }
  function lengthText(ev) {
    if (ev.allDay) { const n = Math.max(1, Math.round((dayOf(ev.end) - dayOf(ev.start)) / DAY)); return n === 1 ? '1 day' : `${n} days`; }
    const mins = Math.max(0, Math.round((new Date(ev.end) - new Date(ev.start)) / 60000));
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60); const m = mins % 60;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }
  // Google stores descriptions as light HTML. Turn it into plain text (never render it).
  function plain(html) {
    return String(html || '').replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n').replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\n{3,}/g, '\n\n').trim();
  }
  const isUrl = (v) => /^https?:\/\/[^\s]+$/i.test(String(v || '').trim());

  function open(opts) {
    const { ctx, event, onEdit, onClosed } = opts || {};
    if (!ctx || !event) return { close() {} };
    if (current) current.close();
    const h = ctx.h;
    const host = document.querySelector('.ss') || document.body;
    const prev = document.activeElement;
    let closed = false;

    const link = (href, label, cls) => h('a', { class: cls || 'ss-caldet-link', href, target: '_blank', rel: 'noreferrer' }, label);
    // Text with any web addresses inside it made clickable.
    const linkify = (text) => String(text).split(/(https?:\/\/[^\s<>"')\]]+)/g).map((part, i) => (i % 2 ? link(part, part) : part));
    const row = (icon, label, ...content) => h('div', { class: 'ss-caldet-row' },
      h('span', { class: 'ss-caldet-ico', 'aria-hidden': 'true' }, ctx.icon(icon)),
      h('div', { class: 'ss-caldet-main' }, h('div', { class: 'ss-caldet-label' }, label), ...content));

    const rows = [row('clock', 'When', h('div', { class: 'ss-caldet-value' }, whenText(event)),
      h('div', { class: 'ss-caldet-sub' }, lengthText(event) + (event.recurring ? ' · Repeats' : '') + (event.status === 'tentative' ? ' · Tentative' : '')))];

    const place = String(event.location || '').trim();
    if (place) {
      rows.push(row('pin', 'Where', h('div', { class: 'ss-caldet-value' }, isUrl(place) ? link(place, place) : place),
        isUrl(place) ? null : h('div', { class: 'ss-caldet-actions' },
          link(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`, 'Open in Google Maps', 'ss-caldet-chip'),
          link(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`, 'Directions', 'ss-caldet-chip'))));
    }
    if (isUrl(event.meetLink)) {
      rows.push(row('users', 'Meeting', h('div', { class: 'ss-caldet-actions' }, link(event.meetLink, 'Join the video call', 'ss-caldet-chip ss-caldet-chip-main')),
        h('div', { class: 'ss-caldet-sub' }, String(event.meetLink).replace(/^https?:\/\//, ''))));
    }
    const notes = plain(event.description);
    if (notes) rows.push(row('news', 'Description', h('div', { class: 'ss-caldet-notes' }, linkify(notes))));

    const guests = Array.isArray(event.attendees) ? event.attendees : [];
    if (guests.length) {
      const label = { accepted: 'Going', declined: 'Not going', tentative: 'Maybe', needsAction: 'No reply' };
      rows.push(row('users', guests.length === 1 ? '1 guest' : `${guests.length} guests`, h('div', { class: 'ss-caldet-guests' }, guests.map((g) =>
        h('div', { class: 'ss-caldet-guest' },
          h('span', { class: 'ss-caldet-avatar' }, String(g.name || g.email || '?').trim().charAt(0).toUpperCase()),
          h('span', { class: 'ss-caldet-guest-name' }, (g.name || g.email || 'Guest') + (g.self ? ' (you)' : '') + (g.organizer ? ' · Organiser' : '')),
          h('span', { class: `ss-caldet-rsvp ss-caldet-rsvp-${g.status || 'needsAction'}` }, label[g.status] || 'No reply'))))));
    }
    if (event.calendarName || event.organizer) {
      rows.push(row('calendar', 'Calendar', h('div', { class: 'ss-caldet-value' },
        event.colour ? h('i', { class: 'ss-caldet-dot', style: `background:${event.colour}` }) : null, event.calendarName || 'My calendar'),
        event.organizer ? h('div', { class: 'ss-caldet-sub' }, `Organised by ${event.organizer}`) : null));
    }

    const closeBtn = h('button', { class: 'ss-caldet-close', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '×');
    const editBtn = h('button', { class: 'ss-btn ss-btn-solid ss-caldet-edit', type: 'button',
      onclick: () => { close(); if (typeof onEdit === 'function') onEdit(event); } }, 'Edit');
    const panel = h('div', { class: 'ss-panel ss-caldet-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Event details' },
      h('header', { class: 'ss-caldet-head' },
        h('div', { class: 'ss-eyebrow' }, 'Event'),
        closeBtn,
        h('h2', { class: 'ss-caldet-title' }, event.title || '(No title)')),
      h('div', { class: 'ss-caldet-body' }, rows),
      h('footer', { class: 'ss-caldet-foot' },
        isUrl(event.link) ? link(event.link, 'Open in Google Calendar', 'ss-btn ss-caldet-google') : h('span'),
        editBtn));
    const overlay = h('div', { class: 'ss-caldet-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, panel);

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const items = [...panel.querySelectorAll('a[href], button:not([disabled])')];
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    // The app re-renders the window often; keep the card attached to the Northstar root.
    const watcher = new MutationObserver(() => {
      if (closed || overlay.isConnected) return;
      const root = document.querySelector('.ss');
      if (root) root.append(overlay); else close();
    });
    function close() {
      if (closed) return;
      closed = true; current = null;
      watcher.disconnect();
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      try { if (prev && prev.isConnected && prev.focus) prev.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      try { if (typeof onClosed === 'function') onClosed(); } catch (err) { /* ignore */ }
    }

    host.append(overlay);
    watcher.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('keydown', onKey, true);
    editBtn.focus({ preventScroll: true });
    current = { close };
    return current;
  }

  window.NorthstarCalendarDetail = { open };
}());
