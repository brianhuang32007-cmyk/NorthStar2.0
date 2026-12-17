// calendar.js - Northstar Calendar backend (main process). Contract: main/starship/README.md.
// Real mode talks to the Google Calendar API (v3, the user's primary calendar) through the
// signed-in Google account in google.js. Fake mode (NORTHSTAR_FAKE_CALENDAR) never
// touches Google. Event contents are private: nothing here logs them, and the offline copy
// lives only in the app's user-data folder.
const fakeMode = () => process.env.NORTHSTAR_FAKE_CALENDAR || '';

function iso(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const off = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
const ymd = (date) => iso(date).slice(0, 10);

function fakeEvents() {
  const out = [];
  const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const at = (day, h, m) => { const d = new Date(monday); d.setDate(d.getDate() + day); d.setHours(h, m, 0, 0); return d; };
  const add = (day, h, m, mins, title, extra) => out.push({ id: `fake-${out.length + 1}`, title, start: iso(at(day, h, m)), end: iso(new Date(at(day, h, m).getTime() + mins * 60000)),
    allDay: false, location: '', description: '', link: '', status: 'confirmed', recurring: false, attendees: [], meetLink: '', organizer: '', calendarId: 'primary', calendarName: 'Sample calendar', colour: '', ...(extra || {}) });
  for (let week = -1; week <= 2; week += 1) {
    const w = week * 7;
    for (let d = 0; d < 5; d += 1) add(w + d, 9, 0, 30, 'Team standup', { recurring: true });
    add(w + 0, 10, 0, 90, 'Focus: roadmap'); add(w + 1, 11, 0, 60, '1:1 with Jordan', { location: 'Room 2', meetLink: 'https://meet.google.com/abc-defg-hij', attendees: [{ name: 'Jordan', email: 'jordan@example.com', status: 'accepted' }, { name: 'You', email: 'sample@example.com', status: 'accepted', self: true }], organizer: 'Jordan' });
    add(w + 2, 13, 0, 60, 'Lunch with Priya', { location: '1 Ferry Building, San Francisco, CA', description: 'Table booked under Priya.\nMenu: https://example.com/menu' }); add(w + 3, 14, 0, 120, 'Planning workshop', { description: 'Bring the Q1 list.' });
    add(w + 4, 16, 0, 45, 'Weekly wrap'); add(w + 5, 10, 0, 60, 'Training run');
    const allDay = new Date(monday); allDay.setDate(allDay.getDate() + w + 2);
    const next = new Date(allDay); next.setDate(next.getDate() + 1);
    out.push({ id: `fake-allday-${week}`, title: 'Release day', start: ymd(allDay), end: ymd(next), allDay: true, location: '', description: '', link: '', status: 'confirmed', recurring: false });
  }
  return out;
}

// ----- fake mode (NORTHSTAR_FAKE_CALENDAR): sample events, in memory, no Google, no model -----

function registerFake(deps) {
  const { handle, broadcast } = deps;
  let fake = null;
  const store = () => (fake || (fake = fakeEvents()));
  const changed = () => broadcast('calendar:changed', {});
  const offStatus = { configured: false, signedIn: false, connected: false, email: '', lastSync: 0, error: '', fake: false };
  const status = () => (fakeMode() === 'disconnected' ? { ...offStatus, configured: true, fake: true }
    : fakeMode() ? { configured: true, signedIn: true, connected: true, email: 'sample@example.com', lastSync: Date.now(), error: '', fake: true } : offStatus);
  const needFake = () => { if (!fakeMode() || fakeMode() === 'disconnected') throw new Error('Google Calendar is not connected yet.'); };
  const normal = (input, base) => {
    const e = { ...(base || { id: `fake-new-${Date.now()}`, location: '', description: '', link: '', status: 'confirmed', recurring: false }) };
    for (const key of ['title', 'start', 'end', 'allDay', 'location', 'description']) if (input && input[key] !== undefined) e[key] = input[key];
    e.title = String(e.title || ''); e.allDay = !!e.allDay;
    if (!e.start) throw new Error('An event needs a start time.');
    if (!e.end) e.end = e.allDay ? ymd(new Date(new Date(`${e.start}T00:00:00`).getTime() + 86400000)) : iso(new Date(new Date(e.start).getTime() + 3600000));
    return e;
  };
  handle('calendar:status', () => status());
  handle('calendar:connect', () => { changed(); return status(); });
  handle('calendar:disconnect', () => { changed(); return status(); });
  handle('calendar:list', (range) => {
    if (!status().connected) return { events: [], fetchedAt: 0, stale: false };
    const from = new Date((range && range.from) || 0).getTime(); const to = new Date((range && range.to) || 8.64e15).getTime();
    const t = (v, end) => (String(v).length === 10 ? new Date(`${v}T00:00:00`).getTime() : new Date(v).getTime());
    return { events: store().filter((e) => t(e.end) > from && t(e.start) < to), fetchedAt: Date.now(), stale: false };
  });
  handle('calendar:create', (input) => { needFake(); const e = normal(input); store().push(e); changed(); return e; });
  handle('calendar:update', (id, patch) => { needFake(); const i = store().findIndex((e) => e.id === id); if (i < 0) throw new Error('That event no longer exists.'); store()[i] = normal(patch, store()[i]); changed(); return store()[i]; });
  handle('calendar:remove', (id) => { needFake(); fake = store().filter((e) => e.id !== id); changed(); return { ok: true }; });
  handle('calendar:ask', (text) => {
    needFake();
    const clean = String(text || '').trim();
    if (clean.length < 3) return { ok: false, reply: 'Tell me what the event is and when.' };
    const start = new Date(); start.setDate(start.getDate() + 1); start.setHours(15, 0, 0, 0);
    const e = normal({ title: clean.replace(/^(add|create|schedule)\s+/i, '').slice(0, 60), start: iso(start) });
    store().push(e); changed();
    return { ok: true, event: e, reply: `Added "${e.title}" for tomorrow at 3:00 PM.` };
  });
}

// ----- real mode: pure helpers (also used by scripts/test-calendar.js) -----------------------

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const LIMITS = { title: 300, description: 8000, location: 500 };
const MAX_EVENTS = 2000;
const MAX_CACHED_RANGES = 12;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/;
const NOT_CONNECTED = 'Google Calendar is not connected yet.';
const GONE = 'That event no longer exists.';

const userTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const fail = (message, extra) => { throw Object.assign(new Error(message), extra || {}); };

// A real calendar day ("2026-02-30" is not one). Returns its UTC-midnight time, or NaN.
function dayTime(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return NaN;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.getTime() : NaN;
}
const nextDay = (value) => new Date(dayTime(value) + 86400000).toISOString().slice(0, 10);

// An ISO date-time, with or without an offset (without one it is in the user's time zone).
function instant(value) {
  if (typeof value !== 'string') return NaN;
  const m = DATETIME_RE.exec(value);
  if (!m || Number.isNaN(dayTime(m[1])) || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] || 0) > 59) return NaN;
  return new Date(value).getTime();
}
const withSeconds = (value) => value.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?=$|Z|[+-])/, '$1:00');

// Google's event -> the contract's Event. Returns null for anything that must not be shown.
const https = (v) => (typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v) ? v.slice(0, 2000) : '');

// cal = { id, name, colour } of the calendar the event came from (omitted for the primary one).
function mapEvent(item, cal) {
  if (!item || typeof item !== 'object' || item.status === 'cancelled' || typeof item.id !== 'string' || !item.id) return null;
  const s = item.start || {}; const e = item.end || {};
  let start; let end; let allDay;
  if (typeof s.date === 'string' && !Number.isNaN(dayTime(s.date))) {
    allDay = true; start = s.date;
    end = typeof e.date === 'string' && dayTime(e.date) > dayTime(s.date) ? e.date : nextDay(s.date);
  } else if (typeof s.dateTime === 'string' && !Number.isNaN(new Date(s.dateTime).getTime())) {
    allDay = false; start = s.dateTime;
    end = typeof e.dateTime === 'string' && !Number.isNaN(new Date(e.dateTime).getTime()) ? e.dateTime : s.dateTime;
  } else return null;
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  return { id: cal && cal.id && cal.id !== 'primary' && !cal.primary ? `cal:${encodeURIComponent(cal.id)}:${item.id}` : item.id, title: text(item.summary, 1000), start, end, allDay, location: text(item.location, 2000),
           description: text(item.description, 20000), link: typeof item.htmlLink === 'string' && /^https:\/\/[^\s]+$/.test(item.htmlLink) ? item.htmlLink : '',
           status: item.status === 'tentative' ? 'tentative' : 'confirmed', recurring: !!item.recurringEventId ,
           attendees: (Array.isArray(item.attendees) ? item.attendees : []).slice(0, 100).filter((a) => a && typeof a === 'object').map((a) => ({
             name: text(a.displayName, 200), email: text(a.email, 320), self: !!a.self, organizer: !!a.organizer,
             status: ['accepted', 'declined', 'tentative'].includes(a.responseStatus) ? a.responseStatus : 'needsAction' })),
           meetLink: https(item.hangoutLink) || https(((item.conferenceData && Array.isArray(item.conferenceData.entryPoints) ? item.conferenceData.entryPoints : [])
             .find((p) => p && p.entryPointType === 'video') || {}).uri),
           organizer: text((item.organizer && (item.organizer.displayName || item.organizer.email)) || '', 320),
           calendarId: cal && cal.id ? String(cal.id) : 'primary', calendarName: cal && cal.name ? String(cal.name).slice(0, 200) : '',
           colour: cal && /^#[0-9a-fA-F]{6}$/.test(cal.colour || '') ? cal.colour : '' };
}

// Checks an EventInput strictly and returns a clean copy. With `partial` (an update that
// does not touch the time) only the fields that are present are checked and returned.
function validateInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('That event could not be read.');
  const out = {};
  for (const [key, label] of [['title', 'title'], ['description', 'description'], ['location', 'location']]) {
    const v = input[key];
    if (v === undefined || (v === null && key !== 'title')) continue;
    if (typeof v !== 'string') fail(`The ${label} must be text.`);
    const clean = key === 'description' ? v.replace(/\r\n?/g, '\n').trim() : v.replace(/\s+/g, ' ').trim();
    if (clean.length > LIMITS[key]) fail(`The ${label} is too long (${LIMITS[key]} characters at most).`);
    out[key] = clean;
  }
  if (!partial && !out.title) fail('An event needs a title.');
  if (input.allDay !== undefined && input.allDay !== null && typeof input.allDay !== 'boolean') fail('All day must be on or off.');
  const timeKeys = ['start', 'end', 'allDay'].filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== '');
  if (partial && !timeKeys.length) return out;

  const allDay = input.allDay === true;
  let start = input.start; let end = input.end;
  if (start === undefined || start === null || start === '') fail(allDay ? 'An event needs a start date.' : 'An event needs a start time.');
  if (typeof start !== 'string') fail('The start is not a valid date.');
  if (end === null || end === '') end = undefined;
  if (end !== undefined && typeof end !== 'string') fail('The end is not a valid date.');
  if (allDay) {
    if (Number.isNaN(dayTime(start))) fail('The start date is not a valid date (use YYYY-MM-DD for an all-day event).');
    if (end === undefined) end = nextDay(start);
    if (Number.isNaN(dayTime(end))) fail('The end date is not a valid date (use YYYY-MM-DD for an all-day event).');
    if (dayTime(end) <= dayTime(start)) fail('The end date must be after the start date.');
  } else {
    const from = instant(start);
    if (Number.isNaN(from)) fail('The start time is not a valid date and time.');
    start = withSeconds(start);
    if (end === undefined) end = iso(new Date(from + 3600000));
    const to = instant(end);
    if (Number.isNaN(to)) fail('The end time is not a valid date and time.');
    end = withSeconds(end);
    if (to <= from) fail('The end time must be after the start time.');
  }
  return { ...out, start, end, allDay };
}

// A clean EventInput -> the body Google expects. `patch` also clears the other kind of time
// (an event that changes between timed and all-day must drop the old fields).
function toGoogle(clean, { patch = false, timeZone = userTimeZone() } = {}) {
  const body = {};
  if (clean.title !== undefined) body.summary = clean.title;
  if (clean.description !== undefined) body.description = clean.description;
  if (clean.location !== undefined) body.location = clean.location;
  if (clean.start !== undefined) {
    const side = (value) => (clean.allDay ? { date: value, ...(patch ? { dateTime: null, timeZone: null } : {}) }
      : { dateTime: value, timeZone, ...(patch ? { date: null } : {}) });
    body.start = side(clean.start); body.end = side(clean.end);
  }
  return body;
}

// Google's reply (or a thrown network error) -> an Error whose message is safe to show.
function apiError(status, data, action) {
  const err = (data && data.error) || {};
  const first = (Array.isArray(err.errors) && err.errors[0]) || {};
  const reason = String(first.reason || err.status || '');
  const raw = String(err.message || '');
  const make = (message, extra) => Object.assign(new Error(message), { status, ...(extra || {}) });
  if (status === 401) return make('Google Calendar needs you to connect again. Reconnect it and try again.', { reconnect: true });
  if (status === 403) {
    if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason) || /has not been used in project|is disabled/i.test(raw)) {
      return make('The Google Calendar API is not turned on for this Google Cloud project. Enable it in Google Cloud, wait a minute, then try again.');
    }
    if (/rateLimit|quota/i.test(reason)) return make('Google Calendar is busy right now. Try again shortly.', { retry: true });
    if (/insufficient|scope|PERMISSION_DENIED/i.test(`${reason} ${raw}`)) return make('Northstar does not have permission to use your Google Calendar. Reconnect Google Calendar and allow access.', { reconnect: true });
    if (action === 'update' || action === 'remove') return make('Google Calendar does not let you change that event.');
    return make('Northstar does not have permission to use your Google Calendar. Reconnect Google Calendar and allow access.', { reconnect: true });
  }
  if ((status === 404 || status === 410) && (action === 'update' || action === 'remove')) return make(GONE, { gone: true });
  if (status === 404) return make('Google Calendar could not find that.');
  if (status === 429 || status >= 500) return make('Google Calendar is not responding right now. Try again shortly.', { retry: true });
  if (status === 400) return make('Google Calendar did not accept that event. Check the dates and try again.');
  return make(`Google Calendar replied with an error (${status}). Try again shortly.`);
}

function networkError(err) {
  const text = `${(err && err.name) || ''} ${(err && err.message) || ''} ${(err && err.cause && (err.cause.code || err.cause.message)) || ''}`;
  if ((err && err.name === 'TypeError') || /fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|network|socket|AbortError|TimeoutError|timed? ?out/i.test(text)) {
    return Object.assign(new Error('You appear to be offline, so Google Calendar could not be reached. Check your connection and try again.'), { offline: true });
  }
  // Anything else thrown before the request went out is a sign-in problem with a readable message from google.js.
  return Object.assign(new Error(String((err && err.message) || 'Google Calendar could not be reached.').slice(0, 300)), { auth: true });
}

// "Tuesday, Nov 17 at 2:00 PM" (or "Tuesday, Nov 17, all day") in the user's own time zone.
function describeWhen(event) {
  const start = event.allDay ? new Date(`${event.start}T00:00:00`) : new Date(event.start);
  if (Number.isNaN(start.getTime())) return '';
  const day = start.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric',
    ...(start.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return event.allDay ? `${day}, all day` : `${day} at ${start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

// ----- real mode: the backend. Everything Google-facing is injected, so it can be tested. -----
//   request(url, options) -> a fetch Response (any status); throws when offline / signed out
//   googleStatus() -> google.js status(); connectService(name); setService(name, on)
//   parse(...) -> calendar-ai.js parse
function createReal(env) {
  const { request, googleStatus, connectService, setService, userFile, readJson, writeJson, parse } = env;
  const broadcast = env.broadcast || (() => {});
  const cacheFile = () => userFile('calendar-cache.json');
  let lastSync = 0;
  let lastError = '';
  let loadedSync = false;
  const changed = () => broadcast('calendar:changed', {});

  function status() {
    let g = null;
    try { g = googleStatus(); } catch { g = null; }
    const cal = (g && g.services && g.services.calendar) || {};
    const signedIn = !!(g && g.signedIn);
    const email = signedIn && g.profile ? String(g.profile.email || '') : '';
    if (!loadedSync) { loadedSync = true; const c = loadCache(email); lastSync = Number(c.lastSync) || 0; }
    return { configured: !!(g && g.configured), signedIn, connected: signedIn && !!cal.granted && !!cal.on,
             email, lastSync, error: lastError, fake: false };
  }
  const needConnected = () => { const s = status(); if (!s.connected) fail(NOT_CONNECTED); return s; };

  // ----- offline copy: the last good answer per range, for this account only -----
  function loadCache(email) {
    const c = readJson(cacheFile(), null);
    return c && typeof c === 'object' && c.email === email && c.ranges && typeof c.ranges === 'object' ? c : { email, lastSync: 0, ranges: {} };
  }
  function saveCache(cache) {
    try {
      writeJson(cacheFile(), cache);
      try { require('fs').chmodSync(cacheFile(), 0o600); } catch { /* best effort */ }
    } catch { /* the offline copy is optional */ }
  }
  function clearCache() {
    try { require('fs').unlinkSync(cacheFile()); } catch { /* not there */ }
  }
  // The events were changed: saved copies are out of date, so drop them (keep the sync time).
  function invalidate(email) { saveCache({ email, lastSync, ranges: {} }); }
  function cached(email, from, to) {
    const ranges = loadCache(email).ranges;
    const exact = ranges[`${from}|${to}`];
    if (exact && Array.isArray(exact.events)) return exact;
    const a = new Date(from).getTime(); const b = new Date(to).getTime();
    const t = (v) => (String(v).length === 10 ? new Date(`${v}T00:00:00`).getTime() : new Date(v).getTime());
    for (const [key, entry] of Object.entries(ranges)) {      // a saved wider range covers it too
      const [f, u] = key.split('|');
      if (entry && Array.isArray(entry.events) && new Date(f).getTime() <= a && new Date(u).getTime() >= b) {
        return { fetchedAt: entry.fetchedAt, events: entry.events.filter((e) => t(e.end) > a && t(e.start) < b) };
      }
    }
    return null;
  }

  // ----- one call to Google -----
  async function call(action, url, options = {}) {
    let res;
    try {
      res = await request(url, { ...options, signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined });
    } catch (err) {
      throw networkError(err);
    }
    if (res.ok) {
      if (res.status === 204) return null;
      try { return await res.json(); } catch { return null; }
    }
    let data = null;
    try { data = await res.json(); } catch { /* no details */ }
    throw apiError(res.status, data, action);
  }
  const send = (action, method, url, body) => call(action, url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const CAL_BASE = 'https://www.googleapis.com/calendar/v3/calendars';
  const eventUrl = (id) => {
    if (typeof id !== 'string' || !id || id.length > 1024 || /[\s/?#\\]/.test(id)) fail(GONE);
    const other = /^cal:([^:]+):(.+)$/.exec(id);          // an event on one of the user's other calendars
    if (other) return `${CAL_BASE}/${other[1]}/events/${encodeURIComponent(other[2])}`;
    return `${API}/${encodeURIComponent(id)}`;
  };
  // Every calendar shown in the user's Google Calendar (their own, shared, subscribed). Needs
  // the calendar-list permission; without it (or on any failure) only the primary one is read.
  async function calendars() {
    try {
      const data = await call('list', 'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader&maxResults=100') || {};
      const out = (Array.isArray(data.items) ? data.items : []).filter((c) => c && typeof c.id === 'string' && c.selected !== false && !c.hidden && !c.deleted)
        .slice(0, 25).map((c) => ({ id: c.id, primary: !!c.primary, name: String(c.summaryOverride || c.summary || ''), colour: String(c.backgroundColor || '') }));
      if (out.length) return out;
    } catch (err) { if (err && (err.offline || err.retry)) throw err; }
    return [{ id: 'primary', primary: true, name: '', colour: '' }];
  }

  async function list(range) {
    const s = status();
    if (!s.connected) return { events: [], fetchedAt: 0, stale: false };
    const now = Date.now();
    const pick = (value, fallback) => {
      if (value === undefined || value === null || value === '') return new Date(fallback);
      const d = new Date(typeof value === 'string' || typeof value === 'number' ? value : NaN);
      if (Number.isNaN(d.getTime())) fail('That date range is not valid.');
      return d;
    };
    const fromDate = pick(range && range.from, now - 31 * 86400000);
    const toDate = pick(range && range.to, fromDate.getTime() + 62 * 86400000);
    if (toDate <= fromDate) fail('That date range is not valid.');
    const from = fromDate.toISOString(); const to = toDate.toISOString();
    try {
      const events = [];
      for (const cal of await calendars()) {
        const base = cal.primary ? API : `${CAL_BASE}/${encodeURIComponent(cal.id)}/events`;
        let pageToken = '';
        try {
          for (let page = 0; page < 20 && events.length < MAX_EVENTS; page += 1) {
            const data = await call('list', `${base}?${new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: 'true', orderBy: 'startTime',
              maxResults: '250', ...(pageToken ? { pageToken } : {}) })}`) || {};
            for (const item of Array.isArray(data.items) ? data.items : []) {
              const event = mapEvent(item, cal);
              if (event && events.length < MAX_EVENTS) events.push(event);
            }
            pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
            if (!pageToken) break;
          }
        } catch (err) { if (cal.primary) throw err; }      // a shared calendar that cannot be read does not hide the rest
      }
      events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
      const fetchedAt = Date.now();
      lastSync = fetchedAt; lastError = '';
      const cache = loadCache(s.email);
      cache.lastSync = fetchedAt;
      cache.ranges[`${from}|${to}`] = { fetchedAt, events };
      const keys = Object.keys(cache.ranges).sort((a, b) => (cache.ranges[b].fetchedAt || 0) - (cache.ranges[a].fetchedAt || 0));
      for (const key of keys.slice(MAX_CACHED_RANGES)) delete cache.ranges[key];
      saveCache(cache);
      return { events, fetchedAt, stale: false };
    } catch (err) {
      lastError = err.message;
      if (err.offline || err.retry) {                  // Google could not be reached: the last saved copy
        const copy = cached(s.email, from, to);
        if (copy) return { events: copy.events, fetchedAt: Number(copy.fetchedAt) || 0, stale: true };
      }
      throw err;
    }
  }

  async function mutate(email, work) {
    try {
      const result = await work();
      lastError = '';
      invalidate(email); changed();
      return result;
    } catch (err) {
      if (err.gone) { invalidate(email); changed(); }   // it vanished elsewhere: let the page reload
      throw err;
    }
  }
  const mapped = (data) => mapEvent(data) || fail('Google Calendar saved the event but sent back something unreadable. Reload the calendar.');

  async function create(input) {
    const s = needConnected();
    const clean = validateInput(input);
    return mutate(s.email, async () => mapped(await send('create', 'POST', API, toGoogle(clean))));
  }

  async function update(id, patch) {
    const s = needConnected();
    const url = eventUrl(id);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail('That event could not be read.');
    const given = (k) => patch[k] !== undefined && patch[k] !== null && patch[k] !== '';
    const text = validateInput({ title: patch.title, description: patch.description, location: patch.location }, { partial: true });
    const timeGiven = ['start', 'end', 'allDay'].some(given);
    const checkTime = (src) => { const v = validateInput({ title: 'x', start: src.start, end: src.end, allDay: src.allDay }); return { start: v.start, end: v.end, allDay: v.allDay }; };
    const whole = given('start') && given('end') && given('allDay');
    let time = whole ? checkTime(patch) : {};
    if (!timeGiven && !Object.keys(text).length) fail('There is nothing to change.');
    return mutate(s.email, async () => {
      if (timeGiven && !whole) {
        // Only part of the time was given: fill the rest from Google's current copy.
        const current = mapped(await call('update', url));
        const allDay = given('allDay') ? patch.allDay : current.allDay;
        const start = given('start') ? patch.start : current.start;
        let end = given('end') ? patch.end : current.end;
        if (given('start') && !given('end') && allDay === current.allDay) {   // moved: keep its length
          const length = allDay ? dayTime(current.end) - dayTime(current.start) : new Date(current.end).getTime() - new Date(current.start).getTime();
          const from = allDay ? dayTime(start) : instant(start);
          if (!Number.isNaN(from) && length > 0) end = allDay ? new Date(from + length).toISOString().slice(0, 10) : iso(new Date(from + length));
        } else if (allDay !== current.allDay && !given('end')) end = undefined;   // changed kind: default length
        time = checkTime({ start, end, allDay });
      }
      return mapped(await send('update', 'PATCH', url, toGoogle({ ...text, ...time }, { patch: true })));
    });
  }

  async function remove(id) {
    const s = needConnected();
    const url = eventUrl(id);
    return mutate(s.email, async () => { await call('remove', url, { method: 'DELETE' }); return { ok: true }; });
  }

  async function connect() {
    if (!status().configured) fail('Google sign-in is not set up yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to northstar-ui/.env and restart Northstar, then connect Google Calendar again.');
    try {
      await connectService('calendar');
      lastError = '';
    } finally {
      changed();
    }
    const s = status();
    if (!s.connected) fail('Google Calendar access was not granted.');
    return s;
  }

  async function disconnect() {
    if (status().signedIn) await setService('calendar', false);
    clearCache();
    lastSync = 0; lastError = '';
    changed();
    return status();
  }

  async function ask(text) {
    const clean = String(typeof text === 'string' ? text : '').trim().slice(0, 2000);
    if (clean.length < 3) return { ok: false, reply: 'Tell me what the event is and when.' };
    if (!status().connected) return { ok: false, reply: 'Connect Google Calendar first, then ask me again.' };
    let parsed;
    try {
      parsed = await parse({ text: clean, now: new Date(), timeZone: userTimeZone(), claudeBinary: env.claudeBinary });
    } catch {
      return { ok: false, reply: 'The calendar assistant could not work that out. Try again, or add the event with the form.' };
    }
    if (!parsed || parsed.ok !== true || !parsed.event) {
      return { ok: false, reply: String((parsed && parsed.reply) || 'I could not work out the event. Tell me what it is and when.').slice(0, 1000) };
    }
    try {
      const event = await create(parsed.event);
      return { ok: true, event, reply: `Added "${event.title || '(No title)'}" on ${describeWhen(event)}.` };
    } catch (err) {
      return { ok: false, reply: `I could not add that to Google Calendar. ${err.message}` };
    }
  }

  return { status, connect, disconnect, list, create, update, remove, ask };
}

function registerReal(deps) {
  const g = deps.google || {};
  const need = (name) => (typeof g[name] === 'function' ? g[name] : () => fail('Google sign-in is not ready yet.'));
  const real = createReal({
    request: (url, options) => need('request')(url, options),
    googleStatus: () => need('status')(),
    connectService: (name) => need('connectService')(name),
    setService: (name, on) => need('setService')(name, on),
    userFile: deps.userFile, readJson: deps.readJson, writeJson: deps.writeJson, broadcast: deps.broadcast,
    claudeBinary: deps.claudeBinary,
    parse: (args) => require('./calendar-ai').parse(args),
  });
  deps.handle('calendar:status', () => real.status());
  deps.handle('calendar:connect', () => real.connect());
  deps.handle('calendar:disconnect', () => real.disconnect());
  deps.handle('calendar:list', (range) => real.list(range));
  deps.handle('calendar:create', (input) => real.create(input));
  deps.handle('calendar:update', (id, patch) => real.update(id, patch));
  deps.handle('calendar:remove', (id) => real.remove(id));
  deps.handle('calendar:ask', (text) => real.ask(text));
  return real;
}

function register(deps) {
  return fakeMode() ? registerFake(deps) : registerReal(deps);
}

module.exports = { register, createReal, mapEvent, validateInput, toGoogle, apiError, networkError, describeWhen };
