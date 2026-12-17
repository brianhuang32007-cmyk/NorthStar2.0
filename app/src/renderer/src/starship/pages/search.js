// starship/pages/search.js - Northstar Search: a personal search engine.
// One box searches the web and the user's own data (Gmail, Calendar, Plan tasks, findings, Mac files). Filters: category, time, region, sources, and whether to use the
// user's context. Results from their own data show at once; AI then searches the web and
// ranks everything by relevance to the query and to the user, with a short answer on top and
// a "why this fits you" line on each result. Data: ctx.api.search (search.js).
// Page contract: main/starship/README.md (build once, patch locally).
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const CATEGORIES = [
    ['all', 'All'], ['research', 'Research'], ['news', 'News'], ['events', 'Events'], ['activities', 'Activities'],
    ['opportunities', 'Opportunities'], ['places', 'Places'], ['people', 'People'], ['products', 'Products'], ['learning', 'Learning'],
  ];
  const TIMES = [['any', 'Any time'], ['day', 'Past day'], ['week', 'Past week'], ['month', 'Past month'], ['year', 'Past year'], ['upcoming', 'Upcoming']];
  const SOURCES = [['web', 'Web', 'globe'], ['mail', 'Mail', 'mail'], ['calendar', 'Calendar', 'calendar'], ['tasks', 'Tasks', 'task'], ['files', 'Files', 'file']];
  const KIND = { web: ['Web', 'globe'], mail: ['Mail', 'mail'], calendar: ['Calendar', 'calendar'], task: ['Plan', 'task'], file: ['File', 'file'] };
  const KIND_TABS = [['all', 'All'], ['web', 'Web'], ['mail', 'Mail'], ['calendar', 'Calendar'], ['task', 'Tasks'], ['file', 'Files']];
  const EXAMPLES = [
    ['Internships that match my background', 'opportunities'],
    ['Sources for my next paper', 'research'],
    ['Things to do this weekend', 'activities'],
    ['Talks and events this week', 'events'],
  ];
  const ICON = {
    search: ['M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z', 'M16 16l5 5'],
    globe: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M3 12h18', 'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z'],
    mail: ['M3.5 6h17v12h-17z', 'M4 6.5l8 6 8-6'],
    calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3.5v4', 'M16 3.5v4'],
    task: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M8 12.2l2.8 2.8L16.5 9.5'],
    spark: ['M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z'],
    file: ['M7 3h7l4 4v14H7z', 'M14 3v4h4'],
    pin: ['M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0113 0c0 4.8-6.5 11-6.5 11z', 'M12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z'],
    clock: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M12 7v5.2l3.2 2'],
    plus: ['M12 5v14', 'M5 12h14'],
    open: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
    copy: ['M8 8h12v12H8z', 'M16 8V4H4v12h4'],
    folder: ['M3.5 6.5h6l2 2h9v10h-17z'],
    user: ['M12 12a4 4 0 100-8 4 4 0 000 8z', 'M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5'],
    arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  };
  function svg(name) {
    const s = document.createElementNS(NS, 'svg');
    [['viewBox', '0 0 24 24'], ['width', '1em'], ['height', '1em'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.6'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']].forEach(([k, v]) => s.setAttribute(k, v));
    (ICON[name] || ICON.spark).forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); });
    return s;
  }
  const clean = (err, fallback) => String((err && err.message) || fallback || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
  function niceDate(v) {
    const s = String(v || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return '';
    const d = s.length > 10 ? new Date(s) : new Date(`${s}T12:00:00`);
    if (Number.isNaN(d.getTime())) return '';
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
    return s.length > 10 ? `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : day;
  }

  function build(ctx) {
    const h = ctx.h;
    const store = ctx.store;
    const api = ctx.api && ctx.api.search;
    const openUrl = (url) => { if (ctx.api && ctx.api.openExternal) Promise.resolve(ctx.api.openExternal(url)).catch(() => ctx.toast('That link could not be opened.')); };
    store.f = store.f || { category: 'all', time: 'any', region: '', personal: true, sources: { web: true, mail: true, calendar: true, tasks: true, files: true } };
    store.kindTab = store.kindTab || 'all';
    let runId = 0;

    // ---------- search box ----------
    const input = h('input', { type: 'search', class: 'ss-search-input', maxlength: '400', 'aria-label': 'Search', placeholder: 'Search the web and everything of yours', autocomplete: 'off', spellcheck: 'false' });
    const form = h('form', { class: 'ss-search-box', role: 'search', onsubmit: (e) => { e.preventDefault(); run(input.value); } },
      h('span', { class: 'ss-search-box-icon' }, svg('search')), input,
      h('button', { type: 'submit', class: 'ss-search-submit' }, 'Search'));
    const ctxLine = h('div', { class: 'ss-search-ctxline' });

    // ---------- filters ----------
    const catEls = {};
    const cats = h('div', { class: 'ss-search-cats', role: 'radiogroup', 'aria-label': 'Category' }, CATEGORIES.map(([id, label]) => {
      catEls[id] = h('button', { type: 'button', class: 'ss-search-cat', role: 'radio', onclick: () => { store.f.category = id; paintFilters(); if (store.q) run(store.q); } }, label);
      return catEls[id];
    }));
    const timeSel = h('select', { class: 'ss-search-select', 'aria-label': 'Time' }, TIMES.map(([v, l]) => h('option', { value: v }, l)));
    timeSel.addEventListener('change', () => { store.f.time = timeSel.value; if (store.q) run(store.q); });
    const region = h('input', { type: 'text', class: 'ss-search-region', maxlength: '80', placeholder: 'Anywhere', 'aria-label': 'Region' });
    region.addEventListener('change', () => { store.f.region = region.value.trim(); if (store.q) run(store.q); });
    const srcEls = {};
    const srcs = h('div', { class: 'ss-search-srcs', role: 'group', 'aria-label': 'Sources' }, SOURCES.map(([id, label, ic]) => {
      srcEls[id] = h('button', { type: 'button', class: 'ss-search-src', onclick: () => {
        store.f.sources[id] = !store.f.sources[id];
        if (!Object.values(store.f.sources).some(Boolean)) store.f.sources[id] = true;
        paintFilters();
      } }, svg(ic), label);
      return srcEls[id];
    }));
    const personal = h('button', { type: 'button', class: 'ss-search-personal', role: 'switch', onclick: () => { store.f.personal = !store.f.personal; paintFilters(); if (store.q) run(store.q); } },
      h('span', { class: 'ss-search-switch' }, h('i')), 'Use my context');
    const filters = h('div', { class: 'ss-search-filters' }, cats,
      h('div', { class: 'ss-search-row' },
        h('label', { class: 'ss-search-field' }, svg('clock'), timeSel),
        h('label', { class: 'ss-search-field' }, svg('pin'), region),
        srcs, h('span', { class: 'ss-search-gap' }), personal));

    const body = h('div', { class: 'ss-search-body' });
    const root = h('div', { class: 'ss-search' },
      h('header', { class: 'ss-search-head' }, h('div', { class: 'ss-eyebrow' }, 'Personal search engine'), h('h1', { class: 'ss-h1' }, 'Search')),
      form, ctxLine, filters, body);

    function paintFilters() {
      CATEGORIES.forEach(([id]) => { catEls[id].classList.toggle('is-on', store.f.category === id); catEls[id].setAttribute('aria-checked', String(store.f.category === id)); });
      timeSel.value = store.f.time;
      if (document.activeElement !== region) region.value = store.f.region;
      SOURCES.forEach(([id]) => { srcEls[id].classList.toggle('is-on', !!store.f.sources[id]); srcEls[id].setAttribute('aria-pressed', String(!!store.f.sources[id])); });
      personal.classList.toggle('is-on', store.f.personal);
      personal.setAttribute('aria-checked', String(store.f.personal));
      paintCtx();
    }
    function paintCtx() {
      ctxLine.replaceChildren();
      if (!store.f.personal) { ctxLine.append(h('span', null, 'Personal context is off: results are ranked for the query only.')); return; }
      if (store.res) {   // after a search: only what was actually used
        const used = store.res.contextUsed || [];
        if (!used.length) { ctxLine.append(h('span', null, 'None of your personal context applied to this search, so it is ranked for the query alone.')); return; }
        ctxLine.append(svg('user'), h('span', null, 'Used'), h('b', null, used.join(' · ')));
        return;
      }
      const parts = store.ctxParts || [];
      if (!parts.length) { ctxLine.append(h('span', null, 'Results are ranked for you using what Northstar knows about you.')); return; }
      ctxLine.append(svg('user'), h('span', null, 'Can draw on'), h('b', null, parts.join(' · ')), h('span', null, 'when it helps'));
    }

    // ---------- searching ----------
    function run(text) {
      const q = String(text || '').trim();
      if (q.length < 2) { input.focus(); return; }
      input.value = q;
      const my = ++runId;
      store.q = q; store.local = null; store.res = null; store.err = ''; store.errors = []; store.phase = 'local'; store.kindTab = 'all';
      paint();
      const opts = JSON.parse(JSON.stringify(store.f));
      api.local(q, opts).then((r) => {
        if (my !== runId) return null;
        store.local = r.local; store.errors = r.errors || []; store.ctxParts = r.context.parts; store.phase = 'ai'; paint(); paintCtx();
        return api.ai(r.id).then((a) => { if (my !== runId) return; store.res = a; store.phase = 'done'; paint(); paintCtx(); });
      }).catch((err) => { if (my !== runId) return; store.err = clean(err, 'Search could not finish.'); store.phase = 'done'; paint(); })
        .then(() => { if (my === runId) loadHistory(); });
    }
    function loadHistory() { api.history().then((r) => { store.history = r.history || []; if (!store.q) paint(); }).catch(() => {}); }

    // ---------- painting ----------
    function paint() { body.replaceChildren(store.q ? resultsView() : startView()); }
    function startView() {
      const recent = (store.history || []).slice(0, 8);
      return h('div', { class: 'ss-search-start' },
        h('section', { class: 'ss-search-panel' },
          h('h2', { class: 'ss-search-h2' }, 'Try'),
          h('div', { class: 'ss-search-examples' }, EXAMPLES.map(([q, cat]) => h('button', { type: 'button', class: 'ss-search-example', onclick: () => { store.f.category = cat; paintFilters(); run(q); } },
            h('span', null, q), svg('arrow'))))),
        h('section', { class: 'ss-search-panel' },
          h('div', { class: 'ss-search-panel-head' }, h('h2', { class: 'ss-search-h2' }, 'Recent'),
            recent.length ? h('button', { type: 'button', class: 'ss-search-link', onclick: () => api.clearHistory().then(() => { store.history = []; paint(); }) }, 'Clear') : null),
          recent.length ? h('div', { class: 'ss-search-recent' }, recent.map((r) => h('button', { type: 'button', class: 'ss-search-recent-row', onclick: () => run(r.q) },
            svg('clock'), h('span', null, r.q), r.category && r.category !== 'all' ? h('em', null, (CATEGORIES.find(([id]) => id === r.category) || [])[1] || '') : null)))
            : h('p', { class: 'ss-search-fine' }, 'Your searches will show here. They are kept only on this Mac.')),
        h('section', { class: 'ss-search-panel ss-search-how' },
          h('h2', { class: 'ss-search-h2' }, 'How Search differs'),
          h('p', null, 'It looks through the web and your own mail, calendar, tasks and files at once, then ranks results by how well they fit you: your interests, your assignments and deadlines, and your week. Each result says why it was picked.'),
          h('p', { class: 'ss-search-fine' }, 'Your details go only to the AI account you chose, and are never put into web searches.')));
    }
    function resultsView() {
      const wrap = h('div', { class: 'ss-search-results' });
      if (store.err) wrap.append(h('div', { class: 'ss-search-error', role: 'alert' }, store.err));
      if (store.phase === 'local' || store.phase === 'ai') {
        const n = store.local ? store.local.length : 0;
        wrap.append(h('div', { class: 'ss-search-status', 'aria-live': 'polite' }, h('span', { class: 'ss-search-dots' }, h('i'), h('i'), h('i')),
          h('span', null, store.phase === 'local' ? 'Searching your data…'
            : `${n ? `${n} match${n === 1 ? '' : 'es'} in your data. ` : ''}${store.f.sources.web ? 'Searching the web and ranking for you' : 'Ranking for you'}, usually 15 to 60 seconds.`)));
      }
      if (store.res && (store.res.answer || store.res.intent)) {
        wrap.append(h('section', { class: 'ss-search-answer' },
          h('div', { class: 'ss-search-answer-head' }, svg('spark'), h('span', null, 'Overview')),
          store.res.intent ? h('p', { class: 'ss-search-intent' }, store.res.intent) : null,
          store.res.answer ? answerBody(store.res.answer) : null));
      }
      const list = store.res ? store.res.results : (store.local || []);
      if (list.length) {
        const counts = {};
        list.forEach((r) => { counts[r.kind] = (counts[r.kind] || 0) + 1; });
        const tabs = KIND_TABS.filter(([id]) => id === 'all' || counts[id]);
        if (!tabs.some(([id]) => id === store.kindTab)) store.kindTab = 'all';
        wrap.append(h('div', { class: 'ss-search-kinds', role: 'tablist', 'aria-label': 'Result types' }, tabs.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(store.kindTab === id),
          class: `ss-search-kind${store.kindTab === id ? ' is-on' : ''}`, onclick: () => { store.kindTab = id; paint(); } }, label, h('span', null, String(id === 'all' ? list.length : counts[id]))))));
        if (!store.res) wrap.append(h('h2', { class: 'ss-search-h2 ss-search-sub' }, 'From your data, while the web search runs'));
        const shown = list.map((r, i) => ({ r, n: i + 1 })).filter(({ r }) => store.kindTab === 'all' || r.kind === store.kindTab);
        wrap.append(h('ol', { class: 'ss-search-list' }, shown.map(({ r, n }) => resultEl(r, n))));
      } else if (store.phase === 'done' && !store.err) {
        wrap.append(h('div', { class: 'ss-search-none' }, 'Nothing matched. Try other words, a wider time range, or turn on more sources.'));
      }
      if (store.res && store.res.related && store.res.related.length) {
        wrap.append(h('section', { class: 'ss-search-related' }, h('h2', { class: 'ss-search-h2' }, 'Search next'),
          h('div', { class: 'ss-search-examples' }, store.res.related.map((q) => h('button', { type: 'button', class: 'ss-search-example', onclick: () => run(q) }, h('span', null, q), svg('arrow'))))));
      }
      if (store.errors && store.errors.length) wrap.append(h('p', { class: 'ss-search-fine' }, store.errors.join(' ')));
      return wrap;
    }
    function answerBody(text) {
      const box = h('div', { class: 'ss-search-md' });
      try {
        let html = window.marked ? window.marked.parse(String(text), { gfm: true, breaks: true }) : '';
        html = html.replace(/\[(\d{1,2})\]/g, '<a class="ss-search-cite" data-n="$1">$1</a>');
        box.innerHTML = window.DOMPurify ? window.DOMPurify.sanitize(html, { ADD_ATTR: ['data-n'] }) : '';
        box.querySelectorAll('a[href]').forEach((a) => { if (!/^https?:/i.test(a.getAttribute('href') || '')) a.removeAttribute('href'); a.target = '_blank'; a.rel = 'noreferrer'; });
        box.querySelectorAll('.ss-search-cite').forEach((a) => {
          a.setAttribute('role', 'button'); a.tabIndex = 0; a.setAttribute('aria-label', `Go to result ${a.dataset.n}`);
          const go = () => {
            const el = body.querySelector(`[data-rank="${a.dataset.n}"]`);
            if (!el) return;
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.remove('is-flash'); void el.offsetWidth; el.classList.add('is-flash');
          };
          a.addEventListener('click', go); a.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        });
      } catch (err) { box.textContent = String(text); }
      if (!box.innerHTML) box.textContent = String(text);
      return box;
    }
    function open(r) {
      if (r.kind === 'file') { api.openFile(r.ref).catch((err) => ctx.toast(clean(err))); return; }
      if (r.kind === 'task' && !r.url) { ctx.go('work'); return; }
      if (r.url) openUrl(r.url);
    }
    function resultEl(r, n) {
      const [kindLabel, kindIcon] = KIND[r.kind] || KIND.web;
      const actions = h('div', { class: 'ss-search-actions' });
      if (r.url || r.kind === 'file' || r.kind === 'task') actions.append(h('button', { type: 'button', class: 'ss-search-act', onclick: () => open(r) }, svg('open'), r.kind === 'file' ? 'Open file' : r.kind === 'task' && !r.url ? 'Go to Plan' : 'Open'));
      if (r.kind === 'file') actions.append(h('button', { type: 'button', class: 'ss-search-act', onclick: () => api.openFile(r.ref, true).catch((err) => ctx.toast(clean(err))) }, svg('folder'), 'Show in Finder'));
      if (r.url && ['web', 'mail', 'calendar'].includes(r.kind)) actions.append(ctx.saveButton({ kind: { web: 'link', mail: 'email', calendar: 'event' }[r.kind], title: r.title, detail: r.snippet, url: r.url, source: r.source }, 'ss-search-act') || '');
      if (r.kind !== 'task' && ctx.api.work) {
        const label = h('span', null, 'Add to Plan');
        actions.append(h('button', { type: 'button', class: 'ss-search-act', onclick: (e) => {
          const b = e.currentTarget; b.disabled = true;
          ctx.api.work.add({ title: r.title, notes: [r.snippet, r.url].filter(Boolean).join('\n'), priority: 'normal' })
            .then(() => { label.textContent = 'Added to Plan'; ctx.toast(`Added "${r.title}" to Plan.`); }).catch((err) => { b.disabled = false; ctx.toast(clean(err)); });
        } }, svg('plus'), label));
      }
      if (r.url) actions.append(h('button', { type: 'button', class: 'ss-search-act', onclick: () => { Promise.resolve().then(() => navigator.clipboard.writeText(r.url)).then(() => ctx.toast('Link copied.'), () => ctx.toast('Could not copy.')); } }, svg('copy'), 'Copy link'));
      const date = niceDate(r.date);
      return h('li', { class: `ss-search-item is-${r.kind}`, 'data-rank': String(n) },
        h('div', { class: 'ss-search-item-side' }, h('span', { class: 'ss-search-n' }, String(n)),
          store.res && r.score ? h('span', { class: 'ss-search-score', title: `Relevance ${r.score} of 100`, style: `--s:${Math.max(4, Math.min(100, r.score))}` }, h('i')) : null),
        h('div', { class: 'ss-search-item-main' },
          h('div', { class: 'ss-search-item-src' }, h('span', { class: 'ss-search-kindtag' }, svg(kindIcon), kindLabel), h('span', { class: 'ss-search-srcname' }, r.source), date ? h('span', null, date) : null),
          h('button', { type: 'button', class: 'ss-search-title', onclick: () => open(r) }, r.title),
          r.snippet ? h('p', { class: 'ss-search-snippet' }, r.snippet) : null,
          r.why ? h('p', { class: 'ss-search-why' }, svg('spark'), h('span', null, r.why)) : null,
          actions));
    }

    // ---------- start ----------
    paintFilters();
    loadHistory();
    api.context().then((c) => { store.ctxParts = c.parts || []; paintCtx(); }).catch(() => {});
    paint();
    const t = store.test || {};   // test aid: the route can run a search
    if (t.query) setTimeout(() => { if (t.category) { store.f.category = t.category; paintFilters(); } run(t.query); }, 50);
    setTimeout(() => { if (!store.q) input.focus(); }, 60);
    return root;
  }

  window.NorthstarPages = window.NorthstarPages || {};
  window.NorthstarPages.search = {
    render(ctx) {
      if (!ctx.store.root) ctx.store.root = build(ctx);
      return ctx.store.root;
    },
  };
}());
