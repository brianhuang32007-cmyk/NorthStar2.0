// starship/icons.js - Northstar's own line icons, used wherever the feed used to show an emoji.
// window.NorthstarIcons.get(name) returns an <svg> sized 1em (so font-size scales it) drawn in
// the current text colour; forPost(post) / forTopic(text) pick the icon that fits a subject.
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  // 24x24, stroke only. Each entry: a list of path "d" strings, or [tag, attributes].
  const ICONS = {
    bookmark: ['M7 4h10a1 1 0 011 1v15l-6-4-6 4V5a1 1 0 011-1z'],
    sparkle: ['M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z', 'M19 15.5l.7 1.9 1.9.6-1.9.7-.7 1.8-.7-1.8-1.9-.7 1.9-.6z'],
    news: [['rect', { x: 3, y: 4, width: 14, height: 16, rx: 2 }], 'M17 8h2.5a1.5 1.5 0 011.5 1.5V18a2 2 0 01-4 0', 'M7 8.5h6', 'M7 12h6', 'M7 15.5h3.5'],
    chart: ['M3 4v16h18', 'M7 15l4-5 3.5 3L20 6', 'M16 6h4v4'],
    bars: ['M5 20v-8', 'M10 20V5', 'M15 20v-11', 'M20 20v-5', 'M3 20h19'],
    bank: ['M3 9.5L12 4l9 5.5', 'M5.5 10v8', 'M10 10v8', 'M14 10v8', 'M18.5 10v8', 'M3.5 20.5h17'],
    coins: [['circle', { cx: 9, cy: 9, r: 5.5 }], 'M14.2 7.1a5.5 5.5 0 11-7.1 7.1', 'M9 6.5v5', 'M7.6 7.6h2a1.2 1.2 0 010 2.4h-2'],
    merge: ['M6 3v5.5a6 6 0 006 6h7', 'M16 11.5l3 3-3 3', 'M6 21v-6.5'],
    rocket: ['M12 2.5c3 2.4 4.6 6 4.4 10.2L14.5 16h-5l-1.9-3.3C7.4 8.5 9 4.9 12 2.5z', ['circle', { cx: 12, cy: 9.5, r: 1.6 }], 'M9.5 16l-.8 4.5L12 18.8l3.3 1.7-.8-4.5', 'M7.6 12.7L5 15.5l3 .2', 'M16.4 12.7l2.6 2.8-3 .2'],
    chip: [['rect', { x: 7, y: 7, width: 10, height: 10, rx: 2 }], 'M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4', ['rect', { x: 10.2, y: 10.2, width: 3.6, height: 3.6, rx: 0.6 }]],
    hexcoin: ['M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z', 'M9.7 8.5h3.4a1.75 1.75 0 010 3.5H9.7zm0 3.5h3.9a1.75 1.75 0 010 3.5H9.7zM9.7 8.5v7'],
    drop: ['M12 3c3.4 4.4 6 7.4 6 10.8a6 6 0 01-12 0C6 10.4 8.6 7.4 12 3z', 'M9.2 14.2a2.9 2.9 0 002.4 2.6'],
    code: ['M8 7l-5 5 5 5', 'M16 7l5 5-5 5', 'M13.6 4.5l-3.2 15'],
    trophy: ['M8 4h8v5a4 4 0 01-8 0z', 'M8 5.5H5.2A2.8 2.8 0 008 9.6', 'M16 5.5h2.8A2.8 2.8 0 0116 9.6', 'M12 13v4', 'M9.5 17h5', 'M8 20h8'],
    briefcase: [['rect', { x: 3, y: 7, width: 18, height: 13, rx: 2.2 }], 'M9 7V5.5A1.5 1.5 0 0110.5 4h3A1.5 1.5 0 0115 5.5V7', 'M3 13h18', 'M11 13v1.5h2V13'],
    flask: ['M9 3h6', 'M10 3v6.2l-5 8.6A2 2 0 006.8 21h10.4a2 2 0 001.8-3.2l-5-8.6V3', 'M7.6 15h8.8'],
    cap: ['M2.5 9L12 4.5 21.5 9 12 13.5z', 'M6.5 11.2V15c0 1.6 2.5 3 5.5 3s5.5-1.4 5.5-3v-3.8', 'M21.5 9v5.5'],
    heart: ['M20.6 5.9a4.9 4.9 0 00-6.9 0L12 7.6l-1.7-1.7a4.9 4.9 0 10-6.9 6.9L12 21l8.6-8.2a4.9 4.9 0 000-6.9z'],
    leaf: ['M5 19c0-8.2 5.2-14 15-14 0 9.8-5.8 15-14 15z', 'M5 19c2.8-4.8 5.8-7.8 10-9.8'],
    robot: [['rect', { x: 5, y: 8, width: 14, height: 11, rx: 2.5 }], 'M12 4.5V8', ['circle', { cx: 12, cy: 3.5, r: 1 }], 'M9.2 12.6v1.6', 'M14.8 12.6v1.6', 'M2.5 12.5v3.5', 'M21.5 12.5v3.5', 'M9.5 16.5h5'],
    scale: ['M12 3v17.5', 'M6 20.5h12', 'M4.5 7h15', 'M6.5 7l-3 6.5a3 3 0 006 0z', 'M17.5 7l-3 6.5a3 3 0 006 0z'],
    users: [['circle', { cx: 9, cy: 8, r: 3.4 }], 'M2.8 20a6.2 6.2 0 0112.4 0', ['circle', { cx: 17.2, cy: 9, r: 2.5 }], 'M17.6 14a4.9 4.9 0 013.8 6'],
    calendar: [['rect', { x: 3, y: 5, width: 18, height: 16, rx: 2.2 }], 'M3 10h18', 'M8 3v4', 'M16 3v4', 'M8 14h2.5', 'M13.5 14H16'],
    clock: [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 7v5.2l3.2 2'],
    pin: ['M12 21s7-6.3 7-11.2a7 7 0 10-14 0C5 14.7 12 21 12 21z', ['circle', { cx: 12, cy: 9.8, r: 2.5 }]],
    bulb: ['M9.2 18h5.6', 'M10 21h4', 'M12 3a6 6 0 00-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0012 3z'],
    card: [['rect', { x: 2.5, y: 5, width: 19, height: 14, rx: 2.5 }], 'M2.5 10h19', 'M6 15h4'],
    search: [['circle', { cx: 11, cy: 11, r: 7 }], 'M20 20l-3.8-3.8'],
    alert: ['M12 3.5l9.5 17h-19z', 'M12 10v4.5', 'M12 17.6v.1'],
    bolt: ['M13 2.5L4.5 13.5H11l-1 8L18.5 10.5H12.5z'],
    gear: [['circle', { cx: 12, cy: 12, r: 3.2 }], ['circle', { cx: 12, cy: 12, r: 6.6 }], 'M12 2.800v2.600M12 18.600v2.600M2.800 12h2.600M18.600 12h2.600M5.500 5.500l1.840 1.840M16.660 16.660l1.840 1.840M18.500 5.500l-1.840 1.840M7.340 16.660L5.500 18.500'],
    sun: [['circle', { cx: 12, cy: 12, r: 4.2 }], 'M12 2.800v2.400M12 18.800v2.400M2.800 12h2.400M18.800 12h2.400M5.500 5.500l1.700 1.700M16.800 16.800l1.700 1.700M18.500 5.500l-1.700 1.700M7.200 16.800l-1.700 1.700'],
    moon: ['M20 14.500A8.200 8.200 0 019.500 4a8.200 8.200 0 1010.500 10.500z'],
    user: [['circle', { cx: 12, cy: 8, r: 3.7 }], 'M4.8 20.5a7.2 7.2 0 0114.4 0'],
    compass: [['circle', { cx: 12, cy: 12, r: 9 }], 'M15.800 8.200l-2.200 5.400-5.400 2.200 2.200-5.400z'],
    globe: [['circle', { cx: 12, cy: 12, r: 9 }], 'M3 12h18', 'M12 3c2.6 2.8 3.9 5.8 3.9 9s-1.3 6.2-3.9 9c-2.6-2.8-3.9-5.8-3.9-9S9.400 5.8 12 3z'],
    inbox: ['M3 13.5l2.6-8A2 2 0 017.5 4h9a2 2 0 011.9 1.5l2.6 8', 'M3 13.5V18a2 2 0 002 2h14a2 2 0 002-2v-4.5', 'M3 13.5h5.2a3.8 3.8 0 007.6 0H21'],
    approve: [['circle', { cx: 12, cy: 12, r: 8.5 }], 'M8.2 12.3l2.6 2.6 5-5.4'],
    eye: ['M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z', ['circle', { cx: 12, cy: 12, r: 3 }]],
    open: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4'],
    rows: [['rect', { x: 3.5, y: 4, width: 17, height: 7, rx: 1.6 }], ['rect', { x: 3.5, y: 13, width: 17, height: 7, rx: 1.6 }]],
    grid: [['rect', { x: 3.5, y: 3.5, width: 7, height: 9, rx: 1.4 }], ['rect', { x: 13.5, y: 3.5, width: 7, height: 5, rx: 1.4 }], ['rect', { x: 13.5, y: 11.5, width: 7, height: 9, rx: 1.4 }], ['rect', { x: 3.5, y: 15.5, width: 7, height: 5, rx: 1.4 }]],
    exit: ['M10 4.5H6.5a2 2 0 00-2 2v11a2 2 0 002 2H10', 'M14.5 8l4 4-4 4', 'M18.5 12H9.5'],
  };

  // First match wins, so the more specific words come first.
  const RULES = [
    [/acqui|merger|buyout|\bm&a\b/, 'merge'], [/fund|seed|series [a-e]|raise|round|valuation/, 'coins'],
    [/venture|\bvc\b|startup|\byc\b|launch|founder/, 'rocket'], [/\bai\b|a\.i\.|agent|chip|semiconductor|gpu|machine learning|\bml\b|model/, 'chip'],
    [/crypto|bitcoin|ethereum|token|blockchain/, 'hexcoin'], [/oil|commodit|energy|gold|crude/, 'drop'],
    [/macro|\bfed\b|rate|inflation|treasur|yield|central bank|econom|jobs report|gdp/, 'bank'], [/earning|revenue|guidance/, 'bars'],
    [/fintech|payment|banking app|credit/, 'card'], [/market|stock|equit|option|quant|trading|index|ipo/, 'chart'],
    [/hackathon|devtool|developer|coding|software|code/, 'code'], [/compet|pitch|challenge|contest|prize/, 'trophy'],
    [/intern|job|recruit|career|hiring/, 'briefcase'], [/research|science|lab\b|physics/, 'flask'],
    [/scholar|fellow|program|course|class|decal|education/, 'cap'], [/health|bio|medic/, 'heart'], [/climate|sustain|green/, 'leaf'],
    [/robot|hardware|drone/, 'robot'], [/policy|regulat|law|legal|antitrust|tariff/, 'scale'], [/network|community|club|mixer|social/, 'users'],
    [/explain|concept|lesson|how it works/, 'bulb'], [/event|panel|talk|lecture|session|conference|summit/, 'calendar'],
    [/global|world|geopolit|china|europe/, 'globe'],
  ];
  const BY_KIND = { startup: 'rocket', event: 'calendar', opportunity: 'briefcase', explainer: 'bulb', news: 'news' };

  function get(name) {
    const parts = ICONS[name] || ICONS.sparkle;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', `oi oi-${ICONS[name] ? name : 'sparkle'}`);
    svg.setAttribute('aria-hidden', 'true');
    for (const part of parts) {
      const [tag, attrs] = typeof part === 'string' ? ['path', { d: part }] : part;
      const el = document.createElementNS(NS, tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
      svg.append(el);
    }
    return svg;
  }

  function nameFor(text) {
    const t = String(text || '').toLowerCase();
    if (!t.trim()) return '';
    for (const [pattern, name] of RULES) if (pattern.test(t)) return name;
    return '';
  }

  function nameForPost(post) {
    const p = post || {};
    return nameFor(p.topic) || nameFor(p.niche) || nameFor(p.label) || BY_KIND[p.kind] || nameFor(p.title) || 'sparkle';
  }

  window.NorthstarIcons = {
    get,
    names: Object.keys(ICONS),
    nameFor: (text) => nameFor(text) || 'sparkle',
    nameForPost,
    forTopic: (text) => get(nameFor(text) || 'sparkle'),
    forPost: (post) => get(nameForPost(post)),
  };
}());
