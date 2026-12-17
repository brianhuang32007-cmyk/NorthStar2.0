// suggest.js - the Northstar Dashboard's suggestions (main/starship/README.md).
// Main process: the store (userFile('suggestions.json')), the IPC handlers, the demo data, and
// carrying out a suggestion once the user presses Approve. Nothing is sent, created, opened or
// written without an approve call for that item. Item contents are private: never logged.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_ITEMS = 200;
const KINDS = ['reply', 'event', 'action'];
const SOURCES = ['gmail', 'calendar', 'file', 'chat'];
const PRIORITIES = ['high', 'normal', 'low'];
const STATUSES = ['pending', 'working', 'done', 'dismissed', 'failed'];
// task, task_update, mac_command, open_app: from the Dashboard assistant (dashboard-agent.js)
const ACTIONS = ['open_link', 'open_file', 'note', 'reminder', 'task', 'task_update', 'mac_command', 'open_app', 'browser_confirm'];
const GONE = 'That suggestion no longer exists.';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
function iso(date) {
  const off = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
const ymd = (date) => iso(date).slice(0, 10);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const isDateTime = (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v || '')) && !Number.isNaN(new Date(v).getTime());
const timeOf = (v) => (isDay(v) ? new Date(`${v}T00:00:00`).getTime() : new Date(v).getTime());
const str = (v, max) => String(v === undefined || v === null ? '' : v).slice(0, max);
const oneLine = (v, max) => str(v, max * 2).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const newId = () => `sg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (err) => oneLine((err && err.message) || err || 'Something went wrong.', 300) || 'Something went wrong.';
const fail = (msg) => { throw new Error(msg); };
const isHttp = (url) => { try { const u = new URL(String(url)); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };
const hostOf = (url) => { try { return new URL(String(url)).host; } catch { return ''; } };
const looksSecret = (p) => /(^|[\\/])(\.env(\..*)?|id_[a-z0-9]+|[^\\/]*\.(pem|key|p12|pfx|keychain|keychain-db|kdbx)|credentials?(\.json)?|[^\\/]*secret[^\\/]*|[^\\/]*password[^\\/]*)$/i.test(p)
  || /[\\/](\.ssh|\.gnupg|\.aws|Keychains)([\\/]|$)/i.test(p);

// ---------------------------------------------------------------------------
// Validation: anything stored comes through normalize(), from the AI, chat or demo data
// ---------------------------------------------------------------------------

function normEvent(e) {
  if (!e || typeof e !== 'object') return null;
  const out = {
    title: oneLine(e.title, 200), start: str(e.start, 40).trim(), end: str(e.end, 40).trim(), allDay: !!e.allDay,
    location: oneLine(e.location, 300), description: str(e.description, 5000),
    conflicts: (Array.isArray(e.conflicts) ? e.conflicts : []).slice(0, 10).filter((c) => c && typeof c === 'object')
      .map((c) => ({ title: oneLine(c.title, 200), start: str(c.start, 40), end: str(c.end, 40) })),
  };
  if (isDay(out.start)) out.allDay = true;
  if (!out.title || !(isDay(out.start) || isDateTime(out.start))) return null;
  if (out.end && !(isDay(out.end) || isDateTime(out.end))) out.end = '';
  return out;
}

function normalize(s) {
  if (!s || typeof s !== 'object' || !KINDS.includes(s.kind)) return null;
  const src = s.source && typeof s.source === 'object' ? s.source : {};
  const out = {
    kind: s.kind, title: oneLine(s.title, 200), why: oneLine(s.why, 600),
    source: { type: SOURCES.includes(src.type) ? src.type : 'chat', label: oneLine(src.label, 120), ref: str(src.ref, 300) },
    priority: PRIORITIES.includes(s.priority) ? s.priority : 'normal',
  };
  if (!out.title) return null;
  if (s.kind === 'reply') {
    const r = s.reply && typeof s.reply === 'object' ? s.reply : null;
    if (!r) return null;
    const o = r.original && typeof r.original === 'object' ? r.original : {};
    out.reply = {
      threadId: str(r.threadId, 200), to: oneLine(r.to, 1000), cc: oneLine(r.cc, 1000), subject: oneLine(r.subject, 500), body: str(r.body, 50000),
      inReplyTo: oneLine(r.inReplyTo, 500), references: oneLine(r.references, 4000),
      original: { from: oneLine(o.from, 200), fromEmail: oneLine(o.fromEmail, 300), subject: oneLine(o.subject, 500), snippet: str(o.snippet, 2000),
        time: typeof o.time === 'number' || typeof o.time === 'string' ? o.time : '' },
    };
    if (!out.reply.to && out.reply.original.fromEmail) out.reply.to = out.reply.original.fromEmail;
  } else if (s.kind === 'event') {
    out.event = normEvent(s.event);
    if (!out.event) return null;
  } else {
    const a = s.action && typeof s.action === 'object' ? s.action : null;
    if (!a || !ACTIONS.includes(a.type)) return null;
    out.action = { type: a.type, label: oneLine(a.label, 120), detail: oneLine(a.detail, 400), url: str(a.url, 2000).trim(), path: str(a.path, 1000).trim(), text: str(a.text, 5000), when: str(a.when, 40).trim() };
    if (a.payload && typeof a.payload === 'object' && !Array.isArray(a.payload)) {
      const p = JSON.stringify(a.payload);
      if (p.length <= 8000) out.action.payload = JSON.parse(p);
    }
    if (['task', 'task_update'].includes(a.type) && !out.action.payload) return null;
    if ((a.type === 'mac_command' || a.type === 'open_app') && !out.action.text.trim()) return null;
    if (a.type === 'browser_confirm') {
      if (!isHttp(out.action.url) || !/^\d+$/.test(out.action.text.trim())) return null;
      if (typeof a.image === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(a.image) && a.image.length < 400000) out.action.image = a.image;
    }
    if (a.type === 'open_link' && !isHttp(out.action.url)) return null;
    if (a.type === 'open_file' && !out.action.path) return null;
    if (a.type === 'note' && !out.action.text.trim()) out.action.text = out.title;
    if (a.type === 'reminder' && !(isDay(out.action.when) || isDateTime(out.action.when))) return null;
  }
  return out;
}

// Only the fields the user may change on the card, with types and lengths checked.
function mergeEdits(item, edits) {
  if (edits === undefined || edits === null) return item;
  if (typeof edits !== 'object' || Array.isArray(edits)) fail('Those changes could not be read.');
  const next = JSON.parse(JSON.stringify(item));
  const take = (part, allowed) => {
    const e = edits[part];
    if (e === undefined || e === null) return;
    if (typeof e !== 'object' || Array.isArray(e)) fail('Those changes could not be read.');
    if (part !== item.kind) fail('Those changes do not match this suggestion.');
    for (const [key, [type, max]] of Object.entries(allowed)) {
      if (e[key] === undefined) continue;
      if (type === 'boolean') { if (typeof e[key] !== 'boolean') fail(`${key} must be true or false.`); next[part][key] = e[key]; continue; }
      if (typeof e[key] !== 'string') fail(`${key} must be text.`);
      if (e[key].length > max) fail(`The ${key} is too long.`);
      next[part][key] = key === 'body' || key === 'description' || key === 'text' ? e[key] : e[key].trim();
    }
  };
  take('reply', { to: ['string', 1000], cc: ['string', 1000], subject: ['string', 500], body: ['string', 50000] });
  take('event', { title: ['string', 200], start: ['string', 40], end: ['string', 40], allDay: ['boolean'], location: ['string', 300], description: ['string', 5000] });
  take('action', { label: ['string', 120], text: ['string', 5000], when: ['string', 40] });
  return next;
}

function checkReady(item) {
  if (item.kind === 'reply') {
    const r = item.reply;
    const list = (v) => String(v || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    const to = list(r.to);
    if (!to.length) fail('Add who the reply goes to.');
    if ([...to, ...list(r.cc)].some((x) => !/@[^\s@]+\.[^\s@]+/.test(x))) fail('One of the recipients is not an email address.');
    if (!r.body.trim()) fail('The reply is empty.');
  } else if (item.kind === 'event') {
    const e = item.event;
    if (!e.title.trim()) fail('The event needs a title.');
    if (e.allDay) {
      if (!isDay(e.start)) fail('An all-day event needs a date like 2026-11-20.');
      if (e.end && !isDay(e.end)) fail('An all-day event ends on a date like 2026-11-21.');
    } else if (!isDateTime(e.start)) fail('The start time could not be read.');
    else if (e.end && !isDateTime(e.end)) fail('The end time could not be read.');
    if (e.end && timeOf(e.end) <= timeOf(e.start)) fail('The event ends before it starts.');
  } else if (item.action.type === 'reminder' && !(isDay(item.action.when) || isDateTime(item.action.when))) {
    fail('The reminder time could not be read.');
  } else if (item.action.type === 'mac_command' && !item.action.text.trim()) {
    fail('The command is empty.');
  }
}

// ---------------------------------------------------------------------------
// Demo data: generic and invented, always relative to "now"
// ---------------------------------------------------------------------------

function demoItems(nowMs, homeDir) {
  const today = new Date(nowMs); today.setHours(0, 0, 0, 0);
  const at = (day, h, m) => { const d = new Date(today); d.setDate(d.getDate() + day); d.setHours(h, m || 0, 0, 0); return d; };
  const dayIso = (day) => ymd(at(day, 0, 0));
  const dt = (day, h, m) => iso(at(day, h, m));
  const ago = (mins) => nowMs - mins * 60000;
  const weekday = (day) => at(day, 12, 0).toLocaleDateString('en-US', { weekday: 'long' });
  const nice = (day, h, m) => `${weekday(day)}, ${at(day, h, m).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${at(day, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  const nextTue = ((2 - today.getDay() + 7) % 7) || 7;
  const nextFri = ((5 - today.getDay() + 7) % 7) || 7;

  const items = [
    // --- replies ---
    { key: 'reply-maya', minutes: 25, kind: 'reply', priority: 'high',
      title: 'Reply to Maya: you will take the results section',
      why: 'Maya asked who is writing the results section of the group report and needs an answer by Thursday noon.',
      source: { type: 'gmail', label: 'Gmail · Maya Chen', ref: 'demo-thread-maya' },
      reply: { threadId: 'demo-thread-maya', to: 'maya.chen@example.com', cc: '', subject: 'Re: Group report: who takes what?',
        inReplyTo: '<demo-maya-1@example.com>', references: '<demo-maya-1@example.com>',
        body: 'Hi Maya,\n\nI can take the results section. I will have a first draft with the charts in our shared folder by Wednesday evening, so you and Jordan have time to look before Thursday noon.\n\nOne question: should we report the pilot numbers separately, or fold them into the main table?\n\nThanks,\n',
        original: { from: 'Maya Chen', fromEmail: 'maya.chen@example.com', subject: 'Group report: who takes what?', time: ago(25),
          snippet: 'Hey! Splitting up the report so we are not scrambling at the end. I have the intro and methods, Jordan is on the discussion. Can you take the results section? Need to know by Thursday noon so I can tell Professor Alvarez.' } } },
    { key: 'reply-recruiter', minutes: 70, kind: 'reply', priority: 'high',
      title: 'Reply to Jordan: pick Wednesday 2:00 PM for the interview',
      why: 'Jordan, a recruiter at Halcyon Labs, offered three interview slots. Wednesday afternoon is the only one that is free on your calendar.',
      source: { type: 'gmail', label: 'Gmail · Jordan Reyes', ref: 'demo-thread-recruiter' },
      reply: { threadId: 'demo-thread-recruiter', to: 'jordan.reyes@example.com', cc: '', subject: 'Re: Next steps: Product Analyst Intern interview',
        inReplyTo: '<demo-recruiter-1@example.com>', references: '<demo-recruiter-1@example.com>',
        body: `Hi Jordan,\n\nThank you for reaching out. I am excited to move forward. ${nice(nextTue + 1, 14, 0)} works well for me.\n\nPlease send the video link whenever it is ready, and let me know if there is anything I should prepare in advance.\n\nBest regards,\n`,
        original: { from: 'Jordan Reyes', fromEmail: 'jordan.reyes@example.com', subject: 'Next steps: Product Analyst Intern interview', time: ago(70),
          snippet: `Thanks for applying! The team would love to chat. Do any of these work for a 45-minute video interview? ${nice(nextTue, 10, 0)}, ${nice(nextTue + 1, 14, 0)}, or ${nice(nextTue + 2, 11, 0)}.` } } },
    { key: 'reply-contract', minutes: 180, kind: 'reply', priority: 'normal',
      title: 'Reply to Sam with two questions on the design contract',
      why: 'Sam sent the freelance contract and wants it signed by Friday. The payment terms and the ownership clause are worth asking about first.',
      source: { type: 'gmail', label: 'Gmail · Sam Okafor', ref: 'demo-thread-contract' },
      reply: { threadId: 'demo-thread-contract', to: 'sam.okafor@example.com', cc: '', subject: 'Re: Contract for the brand refresh project',
        inReplyTo: '<demo-contract-1@example.com>', references: '<demo-contract-1@example.com>',
        body: 'Hi Sam,\n\nThanks for sending the contract over. It looks good overall. Before I sign, two quick questions:\n\n1. Payment terms: section 4 says net 60. Would net 30 be possible, with half up front?\n2. Ownership: section 7 transfers all work, including drafts you do not use. Could I keep the right to show the final designs in my portfolio?\n\nHappy to sign by Friday once these are settled.\n\nBest,\n',
        original: { from: 'Sam Okafor', fromEmail: 'sam.okafor@example.com', subject: 'Contract for the brand refresh project', time: ago(180),
          snippet: 'Attached is the contract for the brand refresh. Standard terms on our side. If you could sign and send it back by Friday, we can kick off next week.' } } },
    { key: 'reply-priya', minutes: 300, kind: 'reply', priority: 'low',
      title: 'Reply to Priya: yes to Saturday dinner',
      why: 'Priya invited you to her birthday dinner on Saturday at 7 PM and asked for a headcount by tomorrow. Your Saturday evening is free.',
      source: { type: 'gmail', label: 'Gmail · Priya Natarajan', ref: 'demo-thread-priya' },
      reply: { threadId: 'demo-thread-priya', to: 'priya.n@example.com', cc: '', subject: 'Re: Birthday dinner Saturday!',
        inReplyTo: '<demo-priya-1@example.com>', references: '<demo-priya-1@example.com>',
        body: 'Priya! Count me in, I would love to come. See you Saturday at 7.\n\nAnything I can bring?\n',
        original: { from: 'Priya Natarajan', fromEmail: 'priya.n@example.com', subject: 'Birthday dinner Saturday!', time: ago(300),
          snippet: 'Doing a small dinner for my birthday this Saturday at 7 at Little Lantern on Pine Street. Let me know by tomorrow so I can book the table!' } } },

    // --- events ---
    { key: 'event-interview', minutes: 40, kind: 'event', priority: 'high',
      title: 'Add the Cedar & Pine final interview to your calendar',
      why: 'Elena confirmed your final-round interview by email, but it is not on your calendar yet. It overlaps your lecture.',
      source: { type: 'gmail', label: 'Gmail · Elena Park', ref: 'demo-thread-interview' },
      event: { title: 'Final interview: Cedar & Pine Studio', start: dt(3, 11, 0), end: dt(3, 12, 0), allDay: false, location: 'Video call (link in email)',
        description: 'Final-round interview with Elena Park and the design team. Bring two portfolio pieces to walk through.',
        conflicts: [{ title: 'Data Structures lecture', start: dt(3, 10, 30), end: dt(3, 11, 45) }] } },
    { key: 'event-club', minutes: 240, kind: 'event', priority: 'low',
      title: 'Add the Robotics Club meeting on Tuesday',
      why: 'The club newsletter announced a general meeting with team sign-ups for the spring build.',
      source: { type: 'gmail', label: 'Gmail · Robotics Club newsletter', ref: 'demo-thread-club' },
      event: { title: 'Robotics Club general meeting', start: dt(nextTue, 18, 30), end: dt(nextTue, 19, 30), allDay: false, location: 'Engineering Hall, Room 210',
        description: 'Spring build kickoff and team sign-ups. Pizza provided.', conflicts: [] } },
    { key: 'event-deadline', minutes: 120, kind: 'event', priority: 'normal',
      title: 'Add the Summer Research Fellowship deadline',
      why: 'The Career Center newsletter lists a fellowship that matches your interests. Applications close in 9 days.',
      source: { type: 'gmail', label: 'Gmail · Career Center', ref: 'demo-career-fellowship' },
      event: { title: 'Deadline: Summer Research Fellowship application', start: dayIso(9), end: dayIso(10), allDay: true, location: '',
        description: 'Needs a 500-word statement, a transcript and one recommendation letter.\nhttps://example.com/fellowships/summer-research', conflicts: [] } },
    { key: 'event-study', minutes: 150, kind: 'event', priority: 'normal',
      title: 'Block two hours to study for the Chem midterm',
      why: `Your CHEM 201 syllabus puts the midterm on ${weekday(4)}, and your calendar has no study time before it.`,
      source: { type: 'file', label: 'File · CHEM201-Syllabus.pdf', ref: 'demo-file-syllabus' },
      event: { title: 'Study: CHEM 201 midterm (chapters 4 to 7)', start: dt(2, 19, 0), end: dt(2, 21, 0), allDay: false, location: 'Library, 3rd floor',
        description: 'Practice problems from chapters 4 to 7, then the review sheet.', conflicts: [{ title: 'Gym with Jordan', start: dt(2, 20, 30), end: dt(2, 21, 30) }] } },

    // --- actions ---
    { key: 'action-apply', minutes: 110, kind: 'action', priority: 'normal',
      title: 'Open the fellowship application page',
      why: 'Starting early leaves time to ask for the recommendation letter, which usually takes a week.',
      source: { type: 'gmail', label: 'Gmail · Career Center', ref: 'demo-career-fellowship-link' },
      action: { type: 'open_link', label: 'Open the application', detail: 'Opens the Summer Research Fellowship application in your browser.', url: 'https://example.com/fellowships/summer-research/apply' } },
    { key: 'action-internships', minutes: 200, kind: 'action', priority: 'low',
      title: 'Save these three internships to your list',
      why: 'The Career Center newsletter lists three internships that match your interests in data and design.',
      source: { type: 'gmail', label: 'Gmail · Career Center', ref: 'demo-career-internships' },
      action: { type: 'note', label: 'Save to Northstar notes', detail: 'Adds the three internships to your Northstar notes file.',
        text: 'Internships to look at: Data Analyst Intern, Brightwater Co. (closes in 3 weeks); UX Research Intern, Meadowlark Studio (rolling); Product Intern, Quill & Co. (closes next month)' } },
    { key: 'action-reminder', minutes: 90, kind: 'action', priority: 'high',
      title: 'Remind you to finish the scholarship essay',
      why: 'Your calendar shows the scholarship essay is due Friday, but no time is set aside to finish it.',
      source: { type: 'calendar', label: 'Calendar · Scholarship essay due', ref: 'demo-cal-essay' },
      action: { type: 'reminder', label: 'Add a reminder', detail: 'Adds a 15-minute reminder to your calendar the evening before it is due.', text: 'Finish and submit the scholarship essay', when: dt(nextFri - 1, 18, 0) } },
    { key: 'action-syllabus', minutes: 160, kind: 'action', priority: 'low',
      title: 'Open the CHEM 201 syllabus you downloaded',
      why: 'You downloaded it yesterday. It lists the midterm date and the chapters it covers.',
      source: { type: 'file', label: 'File · Downloads', ref: 'demo-file-syllabus-open' },
      action: { type: 'open_file', label: 'Open the file', detail: 'Opens CHEM201-Syllabus.pdf from your Downloads folder.', path: path.join(homeDir, 'Downloads', 'CHEM201-Syllabus.pdf') } },
  ];
  return items.map(({ key, minutes, ...rest }) => ({
    ...normalize(rest), id: `sg_demo_${key}`, demoKey: key, createdAt: nowMs - minutes * 60000, status: 'pending', result: '', demo: true,
  }));
}

// A sensible demo suggestion from a chat request, without calling a model.
function demoFromText(text, nowMs) {
  const clean = oneLine(text, 300);
  const tomorrow = new Date(nowMs); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setSeconds(0, 0);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const trimEnd = (s) => s.replace(/[.?!]+$/, '').trim();
  const base = { why: `You asked: "${clean.slice(0, 160)}"`, source: { type: 'chat', label: 'You asked', ref: '' }, priority: 'normal' };
  if (/\b(e-?mail|reply|respond|write|mail|message|send)\b/i.test(clean)) {
    const addr = (clean.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0];
    const name = (clean.match(/\b(?:[Tt]o|[Ee]-?mail|[Rr]eply to|[Mm]essage|[Ww]rite to|[Tt]ell|[Rr]espond to|[Ww]rite)\s+([A-Z][a-z]+)/) || [])[1];
    const to = addr || (name ? `${name.toLowerCase()}@example.com` : 'someone@example.com');
    const about = trimEnd((clean.match(/\babout\s+(.+)$/i) || [])[1] || '');
    return { ...base, kind: 'reply', title: `Email ${name || addr || 'them'}${about ? ` about ${about.slice(0, 60)}` : ''}`,
      reply: { threadId: '', to, cc: '', subject: about ? cap(about).slice(0, 80) : 'Quick note', inReplyTo: '', references: '',
        body: `Hi ${name || 'there'},\n\nI wanted to follow up${about ? ` about ${about}` : ''}. Let me know what works for you, and I am happy to share more detail if it helps.\n\nThanks,\n`,
        original: { from: '', fromEmail: '', subject: '', snippet: '', time: '' } } };
  }
  const time = clean.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (time || /\b(meet|meeting|schedule|calendar|book|lunch|dinner|coffee|call)\b/i.test(clean)) {
    let h = time ? Number(time[1]) : 10; const m = time && time[2] ? Number(time[2]) : 0;
    const ap = time && time[3] ? time[3].toLowerCase() : '';
    if (ap === 'pm' && h < 12) h += 12; else if (ap === 'am' && h === 12) h = 0; else if (!ap && h >= 1 && h <= 7) h += 12;
    const start = new Date(tomorrow); start.setHours(h > 23 || m > 59 ? 10 : h, m > 59 ? 0 : m, 0, 0);
    const title = cap(trimEnd(clean.replace(/^(please\s+)?(add|create|schedule|book|put|set up)\s+(a\s+|an\s+)?/i, '')
      .replace(/\s+(at\s+\d.*|tomorrow.*|on my calendar.*|to my calendar.*)$/i, ''))).slice(0, 60) || 'New event';
    return { ...base, kind: 'event', title: `Add "${title}" tomorrow`,
      event: { title, start: iso(start), end: iso(new Date(start.getTime() + 3600000)), allDay: false, location: '', description: '', conflicts: [] } };
  }
  return { ...base, kind: 'action', title: `Save a note: ${clean.slice(0, 60)}`,
    action: { type: 'note', label: 'Save to Northstar notes', detail: 'Adds this to your Northstar notes file.', text: clean } };
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

// deps: { userFile, readJson, writeJson, call, broadcast, getSettings, claudeBinary, shell }
// plus, for tests: { now, homeDir, demoDelay, sources, ai }.
function createStore(deps) {
  // The user's first name for signing drafts: from their Google sign-in, else empty (drafts end with a sign-off only).
  async function senderName() {
    try { const g = await deps.call('google:status'); const p = g && g.profile; return String((p && (p.givenName || p.name)) || '').slice(0, 80); } catch (err) { return ''; }
  }
  const d = deps || {};
  const file = d.userFile('suggestions.json');
  const notesFile = d.userFile('northstar-notes.md');
  const readJson = d.readJson || ((f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } });
  const writeJson = d.writeJson || ((f, data) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data, null, 2)); });
  const now = d.now || (() => Date.now());
  const homeDir = d.homeDir || os.homedir();
  const demoDelay = d.demoDelay === undefined ? 900 : d.demoDelay;
  const broadcast = d.broadcast || (() => {});
  const call = d.call || (async (ch) => fail(`${ch} is not available.`));
  const shell = d.shell || {};
  const getSources = () => d.sources || require('./suggest-sources');
  const getAi = () => d.ai || require('./suggest-ai');
  const claudeBinary = () => (typeof d.claudeBinary === 'function' ? d.claudeBinary() : d.claudeBinary);
  const today = () => ymd(new Date(now()));

  let scanning = null;                        // the running scan's promise
  let lastSignals = { at: 0, signals: [] };   // memory only: never written to disk

  // --- load / save ---
  const raw = readJson(file, null);
  const state = { demo: true, items: [], scannedAt: 0, demoScannedAt: 0, error: '', demoDay: '', ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) };
  // Real data. Demo data only for tests or when NORTHSTAR_DEMO_SUGGESTIONS is set.
  state.demo = d.demo !== undefined ? !!d.demo : process.env.NORTHSTAR_DEMO_SUGGESTIONS ? true : false;
  if (!state.demo) state.items = (state.items || []).filter((x) => !x || !x.demo);   // drop sample cards left from demo mode
  state.items = (Array.isArray(state.items) ? state.items : []).filter((it) => it && typeof it === 'object' && it.id && KINDS.includes(it.kind));
  for (const it of state.items) {
    if (it.status === 'working') { it.status = 'failed'; it.result = 'Interrupted before it finished. Try again.'; }
    if (!STATUSES.includes(it.status)) it.status = 'pending';
    if (typeof it.createdAt !== 'number') it.createdAt = 0;
  }

  function prune() {
    for (const group of [['done', 'dismissed'], ['failed'], ['pending']]) {
      if (state.items.length <= MAX_ITEMS) return;
      const victims = state.items.filter((it) => group.includes(it.status)).sort((a, b) => a.createdAt - b.createdAt);
      while (state.items.length > MAX_ITEMS && victims.length) state.items.splice(state.items.indexOf(victims.shift()), 1);
    }
  }
  function save() {
    prune();
    try { writeJson(file, { demo: state.demo, items: state.items, scannedAt: state.scannedAt, demoScannedAt: state.demoScannedAt, error: state.error, demoDay: state.demoDay }); } catch { /* keep going in memory */ }
  }
  const listResult = () => ({
    items: state.items.filter((it) => !!it.demo === state.demo).sort((a, b) => b.createdAt - a.createdAt).map((it) => ({ ...it })),
    scannedAt: state.demo ? state.demoScannedAt : state.scannedAt, scanning: !!scanning, demo: state.demo, error: state.demo ? '' : (state.error || ''),
  });
  const notify = () => { try { broadcast('suggestions:changed', listResult()); } catch { /* window gone */ } };
  const changed = () => { save(); notify(); };
  const find = (id) => { const it = typeof id === 'string' && state.items.find((x) => x.id === id); if (!it) fail(GONE); return it; };

  // Regenerate the demo set, keeping what the user already did to each sample (matched by demoKey).
  function refreshDemo() {
    const old = new Map(state.items.filter((it) => it.demo && it.demoKey).map((it) => [it.demoKey, it]));
    const fresh = demoItems(now(), homeDir).map((it) => {
      const prev = old.get(it.demoKey);
      if (!prev || prev.status === 'pending') return it;
      if (prev.status === 'working') return prev;
      return { ...it, status: prev.status, result: prev.result || '', ...(prev.doneAt ? { doneAt: prev.doneAt } : {}) };
    });
    state.items = [...state.items.filter((it) => !(it.demo && it.demoKey)), ...fresh];
    state.demoDay = today();
    state.demoScannedAt = now();
  }
  const demoStale = () => !state.items.some((it) => it.demo && it.demoKey) || state.demoDay !== today();
  if (state.demo && demoStale()) { refreshDemo(); save(); }

  // --- real scan ---
  const sameAs = (a, b) => a.kind === b.kind && (
    (a.source.ref && a.source.ref === b.source.ref)
    || (a.kind === 'reply' && a.reply.threadId && a.reply.threadId === b.reply.threadId)
    || (a.kind === 'event' && a.event.title.toLowerCase() === b.event.title.toLowerCase() && timeOf(a.event.start) === timeOf(b.event.start)));

  async function realScan() {
    let signals = []; const errors = [];
    try {
      const got = await getSources().gather({ call, getSettings: d.getSettings || (() => ({})), userFile: d.userFile, readJson, now });
      signals = Array.isArray(got && got.signals) ? got.signals : [];
      if (got && Array.isArray(got.errors)) errors.push(...got.errors.map((e) => oneLine(e, 200)).filter(Boolean));
      lastSignals = { at: now(), signals };
    } catch (err) { errors.push(`Could not look through your sources: ${errText(err)}`); }
    if (signals.length) {
      try {
        const existing = state.items.filter((it) => !it.demo).map(({ id, kind, title, source, status, reply, event, action }) => ({ id, kind, title, source, status, reply, event, action }));
        const res = await getAi().propose({ signals, existing, claudeBinary: claudeBinary(), now: now(), timeZone: timeZone(), senderName: await senderName() });
        if (res && res.error) errors.unshift(oneLine(res.error, 300));
        for (const s of (Array.isArray(res && res.suggestions) ? res.suggestions : [])) {
          const n = normalize(s);
          if (!n || state.items.some((it) => !it.demo && sameAs(it, n))) continue;
          state.items.push({ ...n, id: newId(), createdAt: now(), status: 'pending', result: '', demo: false });
        }
      } catch (err) { errors.unshift(`Could not write suggestions: ${errText(err)}`); }
    }
    state.scannedAt = now();
    state.error = errors.slice(0, 3).join(' ');
  }

  function scan() {
    if (scanning) return scanning;
    scanning = (async () => {
      notify();
      try {
        if (state.demo) { refreshDemo(); if (demoDelay) await sleep(Math.min(demoDelay, 600)); } else await realScan();
      } catch (err) { if (!state.demo) state.error = errText(err); }
      scanning = null;
      changed();
      return listResult();
    })();
    return scanning;
  }

  // --- carrying out an approved suggestion ---
  async function openFile(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) fail('Only a full file path on this Mac can be opened.');
    let real;
    try { real = fs.realpathSync(p); } catch { fail('That file is no longer there.'); }
    let home; try { home = fs.realpathSync(homeDir); } catch { home = path.resolve(homeDir); }
    const rel = path.relative(home, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail('Only files inside your home folder can be opened.');
    if (looksSecret(real)) fail('That file looks private, so it was not opened.');
    if (!shell.openPath) fail('Opening files is not available.');
    const err = await shell.openPath(real);
    if (err) fail(`Could not open the file: ${oneLine(err, 200)}`);
    return `Opened ${path.basename(real)}`;
  }

  function appendNote(text) {
    const line = oneLine(text, 2000);
    if (!line) fail('The note is empty.');
    const t = new Date(now());
    fs.mkdirSync(path.dirname(notesFile), { recursive: true });
    if (!fs.existsSync(notesFile)) fs.writeFileSync(notesFile, '# Northstar notes\n\n');
    fs.appendFileSync(notesFile, `- ${ymd(t)} ${pad(t.getHours())}:${pad(t.getMinutes())}: ${line}\n`);
    return 'Saved. It is in Editor.';
  }

  function demoResult(item) {
    if (item.kind === 'reply') return `Demo: would send to ${item.reply.to}`;
    if (item.kind === 'event') return 'Demo: would add to Google Calendar';
    const a = item.action;
    if (a.type === 'open_link') return `Demo: would open ${hostOf(a.url) || 'the link'}`;
    if (a.type === 'open_file') return `Demo: would open ${path.basename(a.path)}`;
    if (a.type === 'note') return 'Demo: would save to your Northstar notes';
    if (a.type === 'reminder') return 'Demo: would add a reminder to Google Calendar';
    return `Demo: would ${a.label || 'do this'}`;
  }

  async function execute(item) {
    if (item.demo) { if (demoDelay) await sleep(demoDelay); return demoResult(item); }
    if (item.kind === 'reply') {
      const r = item.reply;
      await call('gmail:send', { to: r.to, cc: r.cc, subject: r.subject, body: r.body, threadId: r.threadId, inReplyTo: r.inReplyTo, references: r.references });
      return `Sent to ${r.to}`;
    }
    if (item.kind === 'event') {
      const e = item.event;
      await call('calendar:create', { title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, description: e.description });
      return 'Added to Google Calendar';
    }
    const a = item.action;
    if (a.type === 'open_link') {
      if (!isHttp(a.url)) fail('Only web links (http or https) can be opened.');
      if (!shell.openExternal) fail('Opening links is not available.');
      await shell.openExternal(new URL(a.url).toString());
      return `Opened ${hostOf(a.url)}`;
    }
    if (a.type === 'open_file') return openFile(a.path);
    if (a.type === 'note') {
      const note = a.text || item.title;
      const said = appendNote(note);
      await call('saved:add', { text: note }).catch(() => {});   // shown in the Editor tab
      return said;
    }
    const p = a.payload || {};
    if (a.type === 'task') { const t = await call('work:add', { title: p.title, due: p.due, notes: p.notes, course: p.course, priority: p.priority }); return `Added to Plan: ${oneLine(t && t.title, 120)}`; }
    if (a.type === 'task_update') { await call('work:update', p.id, p.patch || {}); return 'Plan task updated'; }
    if (a.type === 'browser_confirm') return require('./browser-agent').live().confirm(a.text.trim(), a.url);
    if (a.type === 'open_app') { await runFile('/usr/bin/open', ['-a', a.text.trim()], 15000); return `Opened ${oneLine(a.text, 80)}`; }
    if (a.type === 'mac_command') {
      const out = await runFile('/bin/zsh', ['-lc', a.text], 120000, homeDir);
      return out.trim() ? `Done. Output: ${oneLine(out, 260)}` : 'Done (no output).';
    }
    // reminder: a short event at `when` (a whole day if `when` is a date)
    const allDay = isDay(a.when);
    const start = allDay ? a.when : iso(new Date(a.when));
    const end = allDay ? ymd(new Date(timeOf(a.when) + 36 * 3600000)) : iso(new Date(new Date(a.when).getTime() + 15 * 60000));
    await call('calendar:create', { title: oneLine(a.text || a.label || item.title, 200), start, end, allDay, location: '', description: a.detail || item.why || '' });
    return 'Reminder added to Google Calendar';
  }

  // A command or app opening, with a time limit; rejects with the command's error output.
  function runFile(cmd, args, timeout, cwd) {
    return new Promise((resolve, reject) => {
      require('child_process').execFile(cmd, args, { timeout, cwd: cwd || homeDir, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new Error(oneLine(String(stderr || '').trim() || (err.killed ? 'It took too long and was stopped.' : err.message), 280)));
        else resolve(String(stdout || ''));
      });
    });
  }

  // A card proposed by the Dashboard assistant (dashboard-agent.js). Never carried out here.
  function propose(sug) {
    const n = normalize(sug);
    if (!n) fail('That card is missing details, so it was not made. Fill in what is missing and try again.');
    n.source = { type: 'chat', label: 'You asked', ref: '' };
    const item = { ...n, id: newId(), createdAt: now(), status: 'pending', result: '', demo: false };
    state.items.push(item);
    changed();
    return { id: item.id, title: item.title };
  }
  let agent = null;
  const getAgent = () => {
    if (!agent) agent = require('./dashboard-agent').create({ call, broadcast, userFile: d.userFile, readJson, writeJson, claudeBinary, propose,
      profileText: d.profileText, mcpPath: d.mcpPath });
    return agent;
  };

  async function approve(id, edits) {
    const item = find(id);
    if (item.status !== 'pending' && item.status !== 'failed') {
      fail(item.status === 'working' ? 'This suggestion is already being carried out.'
        : item.status === 'done' ? 'This suggestion was already done.' : 'Restore this suggestion before approving it.');
    }
    const merged = mergeEdits(item, edits);
    checkReady(merged);
    if (merged !== item) Object.assign(item, { [item.kind]: merged[item.kind] });
    item.status = 'working'; item.result = '';
    changed();
    try {
      item.result = oneLine(await execute(item), 300);
      item.status = 'done';
    } catch (err) {
      item.status = 'failed';
      item.result = errText(err);
    }
    item.doneAt = now();
    changed();
    return { ...item };
  }

  function dismiss(id) {
    const item = find(id);
    if (item.status === 'working') fail('This suggestion is being carried out right now.');
    item.status = 'dismissed'; changed(); return { ...item };
  }
  function restore(id) {
    const item = find(id);
    if (item.status === 'working') fail('This suggestion is being carried out right now.');
    item.status = 'pending'; item.result = ''; changed(); return { ...item };
  }

  // The person tells AI how to change one waiting card ("make it shorter", "move it to Friday").
  // Only the fields they could edit by hand change; the card stays pending for them to approve.
  const revising = new Set();
  async function revise(id, text, edits) {
    const item = find(id);
    if (item.status !== 'pending' && item.status !== 'failed') fail('Only a card that is waiting for you can be changed.');
    if (revising.has(item.id)) fail('AI is already changing this card.');
    if (item.demo) return { ok: false, reply: 'Sample cards cannot be changed by AI.', item: { ...item } };
    revising.add(item.id);
    try {
      const seen = mergeEdits(item, edits);   // what is on the card now, with what the person typed by hand
      const res = await getAi().revise({ item: seen, instruction: text, claudeBinary: claudeBinary(), now: now(), timeZone: timeZone(), senderName: await senderName() });
      const cur = state.items.find((x) => x.id === item.id);
      if (!cur || (cur.status !== 'pending' && cur.status !== 'failed')) fail('This card changed while AI was working on it.');
      if (!res || !res.ok) return { ok: false, reply: (res && res.reply) || 'I could not make that change.', item: { ...cur } };
      const merged = mergeEdits(mergeEdits(cur, edits), res.edits);
      checkReady(merged);
      Object.assign(cur, { [cur.kind]: merged[cur.kind], title: oneLine(res.title, 200) || cur.title, why: oneLine(res.why, 400) || cur.why });
      if (res.payload && cur.kind === 'action' && cur.action.type === 'task') { cur.action.payload = { ...res.payload }; cur.action.detail = oneLine(res.detail, 400); }
      if (cur.status === 'failed') { cur.status = 'pending'; cur.result = ''; }
      changed();
      return { ok: true, reply: res.reply, item: { ...cur } };
    } finally { revising.delete(item.id); }
  }

  async function ask(text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return { ok: false, reply: 'Type what you would like me to do.' };
    if (clean.length > 2000) return { ok: false, reply: 'That is a bit long. Try a shorter request.' };
    let sug;
    if (state.demo) sug = demoFromText(clean, now());
    else {
      // The assistant: reads whatever it needs, and every change it wants becomes a card here.
      try {
        const res = await getAgent().ask(clean, { senderName: await senderName(), now: now() });
        const items = (res.cards || []).map((c) => state.items.find((it) => it.id === c.id)).filter(Boolean).map((it) => ({ ...it }));
        return { ok: true, answer: str(res.answer, 6000), items, item: items[0] || null,
          reply: items.length ? `${items.length} card${items.length === 1 ? '' : 's'} below to approve.` : 'Done.' };
      } catch (err) { return { ok: false, reply: errText(err) }; }
    }
    const n = normalize(sug);
    if (!n) return { ok: false, reply: 'I could not turn that into a suggestion. Try adding more detail.' };
    n.source = { type: 'chat', label: (n.source.type === 'chat' && n.source.label) || 'You asked', ref: n.source.type === 'chat' ? n.source.ref : '' };
    const item = { ...n, id: newId(), createdAt: now(), status: 'pending', result: '', demo: state.demo };
    state.items.push(item);
    changed();
    const reply = n.kind === 'reply' ? 'Here is a draft for you to approve below.'
      : n.kind === 'event' ? 'Here is an event for you to approve below.' : 'Here is a suggestion for you to approve below.';
    return { ok: true, item: { ...item }, reply };
  }

  function setDemo(on) {
    state.demo = !!on;
    if (state.demo && demoStale()) refreshDemo();
    changed();
    return listResult();
  }

  function list() {
    if (state.demo && !scanning && demoStale()) { refreshDemo(); save(); }
    return listResult();
  }

  return { list, scan, approve, dismiss, restore, revise, ask, setDemo, propose, continueWait: (id) => getAgent().continueWait(id) };
}

function register(deps) {
  let store = null;
  const get = () => { if (!store) store = createStore(deps); return store; };
  deps.handle('suggestions:list', () => get().list());
  deps.handle('suggestions:scan', () => get().scan());
  deps.handle('suggestions:approve', (id, edits) => get().approve(id, edits));
  deps.handle('suggestions:dismiss', (id) => get().dismiss(id));
  deps.handle('suggestions:restore', (id) => get().restore(id));
  deps.handle('suggestions:revise', (id, text, edits) => get().revise(id, text, edits));
  deps.handle('suggestions:ask', (text) => get().ask(text));
  deps.handle('suggestions:setDemo', (on) => get().setDemo(on));
  deps.handle('dashboard:continue', (id) => get().continueWait(id));
}

module.exports = { register, createStore, demoItems, demoFromText, normalize };
