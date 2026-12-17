// views/watchlist.js - window.PanelViews.watchlist: an agent's Saved tab.
// A switch between two sections:
//  - Saved: the owner's saved / favourites folder (posts saved with the feed's bookmark; the agent's
//    saved.json, written by the main process).
//  - Tracked: what the agent follows (the manifest's watchlist panel, drawn by app.js and handed in as
//    ctx.tracked), with a search that finds things to add: the agent's own feed and history first,
//    then AI (history first, the web only when needed) suggests items ready to add.
//
// app.js rebuilds the DOM often and calls this again each time: the root is built once, cached in
// ctx.store, and updated in place. ctx = { agent, store, api, h, toast, ago, tracked: Node|null,
//   trackedCount, trackedTitle, trackedHint, add: {placeholder, label}|null, onAdd(item) -> Promise,
//   search: {local(q), ai(q)}|null }
(function () {
  window.PanelViews = window.PanelViews || {};

  const str = (v) => (typeof v === 'string' ? v : '');
  const icon = (name) => (window.NorthstarIcons ? window.NorthstarIcons.get(name) : '');

  window.PanelViews.watchlist = function watchlistView(ctx) {
    const store = ctx.store;
    store.ctx = ctx;                                   // latest helpers for handlers built earlier
    if (!store.root) build(store);
    store.sync();
    return store.root;
  };

  function build(store) {
    const { h } = store.ctx;
    const c = () => store.ctx;
    store.posts = null;                                // null = loading
    store.openId = '';
    store.section = store.section || 'saved';
    store.q = { text: '', local: null, ai: null, aiBusy: false, aiError: '', added: {}, seq: 0 };

    // ---- the switch ----
    const savedCount = h('span', { class: 'wl-seg-n' });
    const trackedCount = h('span', { class: 'wl-seg-n' });
    const segSaved = h('button', { type: 'button', class: 'wl-seg-btn', role: 'tab', onclick: () => show('saved') }, icon('bookmark'), h('span', null, 'Saved'), savedCount);
    const segTracked = h('button', { type: 'button', class: 'wl-seg-btn', role: 'tab', onclick: () => show('tracked') }, icon('search'), h('span', null, 'Tracked'), trackedCount);
    const seg = h('div', { class: 'wl-seg', role: 'tablist', 'aria-label': 'Saved or tracked' }, segSaved, segTracked);
    const sectionHint = h('p', { class: 'wl-hint' });
    const top = h('div', { class: 'wl-top' }, seg, sectionHint);

    // ---- saved ----
    store.savedList = h('div', { class: 'wl-saved' });
    const savedSection = h('section', { class: 'wl-section' }, store.savedList);

    // ---- tracked ----
    const input = h('input', { class: 'wl-search-in', maxlength: '120', 'aria-label': 'Search for something to track',
      oninput: () => { addTyped.hidden = !input.value.trim(); } });
    const go = h('button', { class: 'btn primary wl-search-go', type: 'submit' }, 'Search');
    const addTyped = h('button', { class: 'btn ghost small wl-add-typed', type: 'button', hidden: true, onclick: () => addItem({ value: input.value.trim() }, addTyped) }, 'Add as typed');
    const form = h('form', { class: 'wl-search', onsubmit: (e) => { e.preventDefault(); runSearch(input.value); } },
      h('span', { class: 'wl-search-icon', 'aria-hidden': 'true' }, icon('search')), input, addTyped, go);
    const results = h('div', { class: 'wl-results', hidden: true });
    store.trackedBody = h('div', { class: 'wl-tracked-body' });
    const trackedSection = h('section', { class: 'wl-section' }, form, results, store.trackedBody);

    store.listEl = h('div', { class: 'wl-page pad' }, top, savedSection, trackedSection);
    store.postEl = h('div', { class: 'wl-post', hidden: true });
    store.root = h('div', { class: 'wl' }, store.listEl, store.postEl);

    function show(section) {
      store.section = section;
      store.sync();
      const scroller = store.root.closest('.ag-content');
      if (scroller) scroller.scrollTop = 0;
    }

    // Called on every render: the switch, counts and the tracked list app.js rebuilt.
    store.sync = () => {
      const x = c();
      const hasTracked = !!x.tracked;
      if (!hasTracked) store.section = 'saved';
      seg.hidden = !hasTracked;
      const onSaved = store.section === 'saved';
      segSaved.classList.toggle('on', onSaved); segSaved.setAttribute('aria-selected', String(onSaved));
      segTracked.classList.toggle('on', !onSaved); segTracked.setAttribute('aria-selected', String(!onSaved));
      savedCount.textContent = store.posts && store.posts.length ? String(store.posts.length) : '';
      trackedCount.textContent = x.trackedCount ? String(x.trackedCount) : '';
      savedSection.hidden = !onSaved;
      trackedSection.hidden = onSaved;
      sectionHint.textContent = onSaved
        ? 'Posts you saved from the feed with the bookmark. The agent reads them to learn what you care about.'
        : (x.trackedHint || 'What this agent follows.');
      form.hidden = !x.add;
      if (x.add) input.placeholder = x.add.placeholder || 'Search for something to track';
      if (hasTracked && store.trackedBody.firstChild !== x.tracked) store.trackedBody.replaceChildren(x.tracked);
    };

    // ---- search: history first, then AI ----
    function runSearch(text) {
      const q = String(text || '').trim();
      const s = c().search;
      if (!q || !s) return;
      const seq = ++store.q.seq;
      Object.assign(store.q, { text: q, local: null, ai: null, aiBusy: true, aiError: '', added: {} });
      paintResults();
      Promise.resolve(s.local(q)).then((r) => { if (seq === store.q.seq) { store.q.local = r || { matches: [], tracked: [] }; paintResults(); } })
        .catch(() => { if (seq === store.q.seq) { store.q.local = { matches: [], tracked: [] }; paintResults(); } });
      Promise.resolve(s.ai(q)).then((r) => { if (seq === store.q.seq) { store.q.ai = r; store.q.aiBusy = false; paintResults(); } })
        .catch((err) => { if (seq === store.q.seq) { store.q.aiBusy = false; store.q.aiError = (err && err.message) || 'AI search could not finish.'; paintResults(); } });
    }
    function clearSearch() {
      store.q.seq += 1;
      Object.assign(store.q, { text: '', local: null, ai: null, aiBusy: false, aiError: '', added: {} });
      input.value = ''; addTyped.hidden = true;
      paintResults();
    }

    async function addItem(item, btn) {
      if (!item.value || typeof c().onAdd !== 'function') return;
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = 'Adding…';
      try {
        const res = await c().onAdd(item);
        if (res && res.ok === false) throw new Error(res.error || 'Could not add it.');
        store.q.added[item.value.toLowerCase()] = true;
        c().toast((res && res.reply) ? String(res.reply).slice(0, 300) : `Added ${item.value}.`);
        if (btn === addTyped) { input.value = ''; addTyped.hidden = true; btn.textContent = label; btn.disabled = false; }
        paintResults();
      } catch (err) {
        btn.textContent = label; btn.disabled = false;
        c().toast((err && err.message) || 'Could not add it.', true);
      }
    }

    function paintResults() {
      const { h: hh } = c();
      const q = store.q;
      results.hidden = !q.text;
      if (!q.text) { results.replaceChildren(); return; }
      const head = hh('div', { class: 'wl-res-head' },
        hh('span', null, 'Results for ', hh('b', null, q.text)),
        hh('button', { class: 'btn ghost small', type: 'button', onclick: clearSearch }, 'Clear'));

      // what the agent already has
      const loc = q.local;
      const already = loc && loc.tracked && loc.tracked.length
        ? hh('div', { class: 'wl-res-note' }, `Already tracked: ${loc.tracked.join(', ')}`) : null;
      const history = hh('div', { class: 'wl-res-block' },
        hh('div', { class: 'wl-res-title' }, icon('news'), 'In your feed and history'),
        !loc ? hh('div', { class: 'wl-res-empty' }, 'Looking…')
          : !loc.matches.length ? hh('div', { class: 'wl-res-empty' }, 'Nothing in this agent\'s feed or history mentions it, so AI will check the web.')
            : hh('div', { class: 'wl-hist' }, loc.matches.slice(0, 6).map((m) => hh('div', { class: 'wl-hist-row' },
              hh('span', { class: 'wl-hist-from' }, m.from),
              m.url ? hh('a', { href: m.url, class: 'wl-hist-title' }, m.title) : hh('span', { class: 'wl-hist-title' }, m.title),
              m.date ? hh('span', { class: 'wl-hist-date' }, m.date) : null))));

      // AI suggestions
      const ai = q.ai;
      let aiBody;
      if (q.aiBusy) {
        aiBody = hh('div', { class: 'wl-res-empty wl-pulse' }, loc && loc.matches.length
          ? 'Reading your history, and checking the web if it is not enough…' : 'Searching the web…');
      } else if (q.aiError) {
        aiBody = hh('div', { class: 'wl-res-empty wl-res-err' }, q.aiError, ' ',
          hh('button', { class: 'btn small', type: 'button', onclick: () => runSearch(q.text) }, 'Try again'));
      } else if (ai) {
        aiBody = [
          ai.summary ? hh('p', { class: 'wl-ai-summary' }, ai.summary) : null,
          ai.items.length ? hh('div', { class: 'wl-cands' }, ai.items.map((it) => {
            const done = !!q.added[it.value.toLowerCase()];
            return hh('div', { class: 'wl-cand' },
              hh('div', { class: 'wl-cand-main' },
                hh('div', { class: 'wl-cand-top' },
                  hh('span', { class: 'wl-cand-name' }, it.value),
                  it.type ? hh('span', { class: 'badge' }, it.type) : null,
                  hh('span', { class: `wl-src wl-src-${it.source}` }, icon(it.source === 'history' ? 'news' : 'globe'), it.source === 'history' ? 'From your history' : 'From the web')),
                it.name ? hh('div', { class: 'wl-cand-desc' }, it.name) : null,
                it.note ? hh('div', { class: 'wl-cand-note' }, it.note) : null,
                it.url ? hh('a', { href: it.url, class: 'wl-cand-link' }, it.url.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '')) : null),
              hh('button', { class: `btn small${done ? '' : ' primary'} wl-cand-add`, type: 'button', disabled: done,
                onclick: (e) => addItem(it, e.currentTarget) }, done ? 'Added' : 'Add'));
          })) : hh('div', { class: 'wl-res-empty' }, 'No new matches to add.'),
        ];
      }
      const aiBlock = hh('div', { class: 'wl-res-block' }, hh('div', { class: 'wl-res-title' }, icon('sparkle'), 'Suggested to track'), aiBody);
      results.replaceChildren(...[head, already, aiBlock, history].filter(Boolean));
    }

    // ---- saved posts ----
    function load() {
      const api = c().api;
      if (!api || !api.feed || typeof api.feed.saved !== 'function') { store.posts = []; paint(); return Promise.resolve(); }
      return api.feed.saved(c().agent.id)
        .then((r) => { store.posts = (r && Array.isArray(r.posts)) ? r.posts : []; paint(); })
        .catch((err) => { store.posts = []; paint(); c().toast((err && err.message) || 'Could not read Saved.', true); });
    }
    store.reload = load;

    function remove(post, btn) {
      btn.disabled = true;
      c().api.feed.save(c().agent.id, post.id, false)
        .then(() => { store.posts = store.posts.filter((p) => p.id !== post.id); paint(); c().toast('Removed from Saved.'); })
        .catch((err) => { btn.disabled = false; c().toast((err && err.message) || 'Could not remove it.', true); });
    }

    function row(post) {
      const { h: hh } = c();
      const media = window.FeedMedia;
      let cover = null;
      try { if (media && typeof media.cover === 'function') cover = media.cover(c(), post, { variant: 'thumb' }); } catch { cover = null; }
      const removeBtn = hh('button', { class: 'btn small wl-remove', type: 'button', title: 'Remove from Saved',
        onclick: (e) => { e.stopPropagation(); remove(post, e.currentTarget); } }, 'Remove');
      const saved = str(post.savedAt) ? `Saved ${c().ago ? c().ago(Date.parse(post.savedAt)) : str(post.savedAt).slice(0, 10)}` : '';
      const meta = [str(post.source), str(post.when) || (str(post.deadline) ? `Due ${str(post.deadline)}` : ''), saved].filter(Boolean).join(' · ');
      return hh('article', { class: 'wl-row', tabindex: '0', role: 'button', 'aria-label': `Open ${str(post.title)}`,
        onclick: () => open(post.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(post.id); } } },
        hh('div', { class: 'wl-thumb' }, cover),
        hh('div', { class: 'wl-text' },
          str(post.label) ? hh('div', { class: 'wl-label' }, str(post.label)) : null,
          hh('div', { class: 'wl-row-title' }, str(post.title)),
          str(post.blurb) ? hh('div', { class: 'wl-blurb' }, str(post.blurb)) : null,
          meta ? hh('div', { class: 'wl-meta' }, meta) : null),
        removeBtn);
    }

    function paint() {
      const { h: hh } = c();
      if (store.openId && !(store.posts || []).some((p) => p.id === store.openId)) close();
      if (store.posts == null) { store.savedList.replaceChildren(hh('div', { class: 'wl-empty' }, 'Loading…')); store.sync(); return; }
      store.savedList.replaceChildren(...(store.posts.length
        ? store.posts.map(row)
        : [hh('div', { class: 'wl-empty' }, 'Nothing saved yet. Press the bookmark on any post in the feed to keep it here.')]));
      store.sync();
    }

    function open(id) {
      const post = (store.posts || []).find((p) => p.id === id);
      const render = window.FeedPost && window.FeedPost.render;
      if (!post || typeof render !== 'function') return;
      store.openId = id;
      const page = render(c(), post, {
        saveOnly: true,
        onBack: (target) => { if (target && target.id) open(target.id); else close(); },
        onSave: (on) => { if (!on) { store.posts = store.posts.filter((p) => p.id !== id); close(); paint(); } },
        related: store.posts.filter((p) => p.id !== id),
      });
      store.postEl.replaceChildren(page);
      store.listEl.hidden = true; store.postEl.hidden = false;
      const scroller = store.root.closest('.ag-content');
      if (scroller) scroller.scrollTop = 0;
    }
    function close() {
      store.openId = '';
      store.postEl.hidden = true; store.postEl.replaceChildren();
      store.listEl.hidden = false;
    }
    store.root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && store.openId) { e.preventDefault(); close(); } });

    const api = c().api;
    if (api && typeof api.onFeedChanged === 'function') {
      api.onFeedChanged((d) => { if (d && store.ctx && d.agentId === store.ctx.agent.id && !store.openId) load(); });
    }
    paint();
    load();

    // Test aid (screenshots): store.test = {section, query, ai} shows a search without calling AI.
    const t = store.test;
    if (t && typeof t === 'object') {
      if (t.section) store.section = t.section;
      if (t.query) {
        input.value = t.query; addTyped.hidden = false;
        Object.assign(store.q, { text: t.query, ai: t.ai || null, aiBusy: !t.ai });
        const s = c().search;
        if (s) Promise.resolve(s.local(t.query)).then((r) => { store.q.local = r; paintResults(); }).catch(() => {});
        paintResults();
      }
      store.sync();
    }
  }
}());
