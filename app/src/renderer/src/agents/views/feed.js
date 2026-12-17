// views/feed.js - window.PanelViews.feed: the scrolling feed (see FEED_SPEC.md).
//
// app.js rebuilds the whole DOM often and calls the view function again each time.
// So the root element is built ONCE and kept, with all state, in ctx.store; the same
// element is handed back on every call and updated in place. Re-attaching an element
// resets scroll offsets and focus (and would replay CSS animations), so scroll and focus
// are put back right after each host render and one-shot animations are driven by
// classes that are removed as soon as they have played.
//
// Uses window.FeedMedia (covers, vote buttons) and window.FeedPost (the post page) when
// they exist, looked up at call time, and plain built-in versions when they do not.
// All post text is untrusted: it only ever reaches the DOM as text nodes, except the
// Markdown body, which goes through ctx.md() (sanitised).
(function () {
  'use strict';

  window.PanelViews = window.PanelViews || {};

  const KINDS = [['startup', 'Startups'], ['news', 'News'], ['event', 'Events'], ['opportunity', 'Opportunities'], ['explainer', 'Explainers']];
  const KIND_LABEL = { news: 'News', event: 'Event', opportunity: 'Opportunity', explainer: 'Explainer', startup: 'Startup' };
  const FIRST_BATCH = 12;
  const BATCH = 10;
  const STALE_MS = 30 * 1000;
  const MAX_SEEN = 600;

  window.PanelViews.feed = function feedView(ctx) {
    let view = ctx.store.feedView;
    if (!view) view = ctx.store.feedView = createView(ctx);
    view.ctx = ctx;                      // agent object and callbacks may be newer
    view.hostRendered();
    return view.root;
  };

  // ---------- small helpers ----------

  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  // Northstar's own icons (views/icons.js) are used everywhere instead of emoji.
  const iconNamed = (name) => (window.NorthstarIcons ? window.NorthstarIcons.get(name) : '');
  const iconForPost = (post) => (window.NorthstarIcons ? window.NorthstarIcons.forPost(post) : '');
  const iconForTopic = (text) => (window.NorthstarIcons ? window.NorthstarIcons.forTopic(text) : '');
  const safeUrl = (u) => (/^https?:\/\//i.test(str(u).trim()) ? str(u).trim() : '');
  const reducedMotion = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  };

  function localDay(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function dayLabel(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return 'Earlier';
    const now = new Date();
    if (date === localDay(now)) return 'Today';
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (date === localDay(y)) return 'Yesterday';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear()
      ? { weekday: 'long', month: 'short', day: 'numeric' }
      : { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  function hueOf(text) {
    let n = 0;
    for (const ch of str(text)) n = (n * 31 + ch.codePointAt(0)) % 360;
    return [190, 255, 310, 150, 35, 215, 280][n % 7];
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  // List or grid, remembered on this Mac for every agent's feed.
  const LAYOUT_KEY = 'fd-layout';
  function loadLayout() {
    try { return localStorage.getItem(LAYOUT_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; }
  }
  function saveLayout(layout) {
    try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* not stored: still works this session */ }
  }

  function loadSeen(key) {
    try {
      const raw = JSON.parse(window.localStorage.getItem(key) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
    } catch { return new Set(); }
  }

  function saveSeen(key, set) {
    try { window.localStorage.setItem(key, JSON.stringify([...set].slice(-MAX_SEEN))); } catch { /* storage unavailable */ }
  }

  // ---------- the view ----------

  function createView(firstCtx) {
    const h = firstCtx.h;
    const agentId = firstCtx.agent.id;
    const view = { ctx: firstCtx, root: null, hostRendered: null };
    const seenKey = `fd-seen:${agentId}`;

    const s = {
      posts: null,            // null until the first listing arrives
      updated: '',
      loading: false,
      error: null,
      loadedAt: 0,
      filter: 'all',          // 'all' | kind | 'liked'
      limit: FIRST_BATCH,
      cursor: null,           // post id the keyboard is on
      openId: null,           // post currently open
      feedScroll: 0,
      postScroll: 0,
      run: null,              // refresh in progress: {id, line, early}
      seen: loadSeen(seenKey),
      seenKnown: false,       // whether anything was stored before this session
      fresh: new Set(),       // today's posts not seen before this session
      layout: loadLayout(),   // 'list' (one column) | 'grid' (Pinterest-style columns)
    };
    s.seenKnown = s.seen.size > 0;

    const cards = new Map();  // post id -> {el, sig, vote, actSlot, post}
    const seps = new Map();   // date -> separator element
    let loadSeq = 0;
    let restoring = false;
    let seenTimer = null;

    const toast = (msg, isError) => { try { view.ctx.toast(msg, !!isError); } catch { /* no toast available */ } };
    const feedApi = () => (view.ctx.api && view.ctx.api.feed) || {};
    const byId = (id) => (s.posts || []).find((p) => p.id === id) || null;

    // ---------- skeleton (built once) ----------

    const titleEl = h('h2', { class: 'fd-title' });
    const subEl = h('div', { class: 'fd-sub' });
    const refreshIcon = h('span', { class: 'fd-refresh-icon', 'aria-hidden': 'true' }, '↻');
    const refreshText = h('span', null, 'Refresh');
    const refreshBtn = h('button', { class: 'btn small fd-refresh', title: 'Rebuild the feed now', onclick: () => refresh() },
      refreshIcon, refreshText);
    const chipsEl = h('div', { class: 'fd-chips', role: 'tablist' });
    const progressText = h('span', { class: 'fd-progress-text' });
    const progressEl = h('div', { class: 'fd-progress', hidden: true },
      h('span', { class: 'dot busy' }), progressText);
    const layoutBtn = (id, label, icon) => h('button', {
      class: 'fd-layout-btn', 'data-layout': id, title: label, 'aria-label': label, onclick: () => setLayout(id),
    }, iconNamed(icon));
    const layoutEl = h('div', { class: 'fd-layout', role: 'group', 'aria-label': 'Feed layout' },
      layoutBtn('list', 'List view', 'rows'), layoutBtn('grid', 'Grid view', 'grid'));
    const headEl = h('header', { class: 'fd-head' },
      h('div', { class: 'fd-col' },
        h('div', { class: 'fd-head-row' },
          h('div', { class: 'fd-head-text' }, titleEl, subEl),
          layoutEl,
          refreshBtn),
        progressEl,
        chipsEl));

    const listEl = h('div', { class: 'fd-list fd-col' });
    // Instagram-style "stories" row: one bubble per topic; tapping one filters the feed.
    const storiesEl = h('div', { class: 'fd-stories', role: 'tablist', 'aria-label': 'Topics' });

    function renderStories() {
      const posts = s.posts || [];
      const topics = new Map();
      for (const p of posts) {
        const name = str(p.topic).trim();
        if (!name) continue;
        const key = name.toLowerCase();
        const t = topics.get(key) || { key, name, count: 0, best: -1, fresh: false };
        t.count += 1;
        if ((Number(p.score) || 0) > t.best) t.best = Number(p.score) || 0;
        if (s.fresh.has(p.id)) t.fresh = true;
        topics.set(key, t);
      }
      const list = [...topics.values()].sort((a, b) => b.count - a.count || b.best - a.best).slice(0, 12);
      const sig = list.map((t) => `${t.key}:${t.count}:${t.fresh}`).join('|') + '#' + s.filter;
      storiesEl.hidden = list.length < 2;
      if (storiesEl.dataset.key === sig) return;
      storiesEl.dataset.key = sig;
      const bubble = (id, icon, text, fresh) => h('button', {
        class: `fd-story${s.filter === id ? ' active' : ''}${fresh ? '' : ' seen'}`, role: 'tab', title: text,
        'aria-selected': s.filter === id ? 'true' : 'false',
        onclick: () => setFilter(s.filter === id && id !== 'all' ? 'all' : id),
      }, h('span', { class: 'fd-story-ring' }, h('span', null, icon)), h('small', null, text));
      storiesEl.replaceChildren(bubble('all', iconNamed('sparkle'), 'For you', true),
        ...list.map((t) => bubble(`topic:${t.key}`, iconForTopic(t.name), t.name, t.fresh)));
    }
    const sentinel = h('div', { class: 'fd-sentinel', 'aria-hidden': 'true' });
    // The tail of the feed. It never just ends: reaching it asks the agent to find more.
    const endEl = h('div', { class: 'fd-end' });
    const scroller = h('div', { class: 'fd-scroll' }, listEl);
    const feedPane = h('div', { class: 'fd-feed' }, headEl, scroller);
    const postPane = h('div', { class: 'fd-post-pane', hidden: true });
    const root = h('div', { class: 'fd-root' }, feedPane, postPane);
    view.root = root;

    // ---------- grid layout ----------
    // Grid view packs cards into columns (two when the window is wide enough), each card going
    // under the shortest column so the page fills evenly, like Pinterest. One group per day.
    const groups = new Map();   // date -> {el, cols, n, els}
    const GRID_TWO_COLS = 640;  // list width (px) needed for two columns side by side
    function colCount() {
      const w = listEl.clientWidth || scroller.clientWidth || 0;
      return w && w < GRID_TWO_COLS ? 1 : 2;
    }
    function groupFor(date) {
      let g = groups.get(date);
      if (!g) { g = { el: h('div', { class: 'fd-masonry' }), cols: [], n: 0, els: [] }; groups.set(date, g); }
      return g;
    }
    function layoutGroup(g, els) {
      const n = colCount();
      const same = g.n === n && g.els.length <= els.length && g.els.every((el, i) => el === els[i]);
      let start = 0;
      if (same) start = g.els.length;
      else {
        g.cols = Array.from({ length: n }, () => h('div', { class: 'fd-mcol' }));
        g.el.replaceChildren(...g.cols);
      }
      for (let i = start; i < els.length; i++) {
        const heights = g.cols.map((c) => c.offsetHeight);
        const measured = heights.some((x) => x > 0);
        let best = 0;
        g.cols.forEach((c, k) => {
          const a = measured ? heights[k] : c.children.length;
          const b = measured ? heights[best] : g.cols[best].children.length;
          if (a < b) best = k;
        });
        g.cols[best].append(els[i]);
      }
      g.n = n; g.els = els.slice();
    }
    function applyLayout() {
      root.classList.toggle('fd-grid-mode', s.layout === 'grid');
      for (const b of layoutEl.children) {
        const on = b.getAttribute('data-layout') === s.layout;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    function setLayout(layout) {
      if (s.layout === layout) return;
      const anchor = s.cursor;
      s.layout = layout;
      saveLayout(layout);
      groups.clear();
      applyLayout();
      renderList();
      if (anchor && cards.has(anchor)) cards.get(anchor).el.scrollIntoView({ block: 'center' });
      else scroller.scrollTop = 0;
    }
    applyLayout();
    if (typeof ResizeObserver === 'function') {
      let lastCols = 0;
      new ResizeObserver(() => {
        if (s.layout !== 'grid' || !root.isConnected || feedPane.hidden) return;
        const n = colCount();
        if (n !== lastCols) { lastCols = n; renderList(); }
      }).observe(scroller);
    }

    scroller.addEventListener('scroll', () => {
      if (restoring || !root.isConnected || feedPane.hidden) return;
      s.feedScroll = scroller.scrollTop;
      headEl.classList.toggle('fd-scrolled', scroller.scrollTop > 4);
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 900) more();
    }, { passive: true });
    postPane.addEventListener('scroll', () => {
      if (restoring || !root.isConnected || postPane.hidden) return;
      s.postScroll = postPane.scrollTop;
    }, { passive: true });

    // More cards as the end comes near; posts count as seen once mostly on screen.
    let seenObserver = null;
    let endObserver = null;
    let wasAutonomous = !!firstCtx.autonomous;
    if (typeof IntersectionObserver === 'function') {
      const moreObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) more();
      }, { root: scroller, rootMargin: '900px 0px' });
      moreObserver.observe(sentinel);
      // Reaching the end of everything loaded: ask the agent to find more posts.
      endObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) wantMore(false);
      }, { root: scroller, rootMargin: '500px 0px' });
      endObserver.observe(endEl);
      seenObserver = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          seenObserver.unobserve(e.target);
          markSeen(e.target.getAttribute('data-id'));
        }
      }, { root: scroller, threshold: 0.6 });
    }

    function markSeen(id) {
      if (!id || s.seen.has(id)) return;
      s.seen.add(id);
      clearTimeout(seenTimer);
      seenTimer = setTimeout(() => saveSeen(seenKey, s.seen), 400);
    }

    // ---------- host re-render ----------

    view.hostRendered = () => {
      let focusEl = null;
      if (root.isConnected) {
        const active = document.activeElement;
        if (active && active !== document.body && root.contains(active)) focusEl = active;
      } else if (s.posts !== null && !s.loading && Date.now() - s.loadedAt > STALE_MS) {
        load();                                  // the tab was (re)opened: pick up changes quietly
      }
      if (s.posts === null && !s.loading && !s.error) load();
      renderHead();
      if (endObserver && wasAutonomous !== !!view.ctx.autonomous) {   // switched on while the end is on screen: report it again
        wasAutonomous = !wasAutonomous;
        endObserver.unobserve(endEl);
        endObserver.observe(endEl);
      }
      consumeOpenRequest();
      restoring = true;
      queueMicrotask(() => {                     // runs right after app.js has re-inserted the root
        if (!feedPane.hidden) scroller.scrollTop = s.feedScroll;
        if (!postPane.hidden) postPane.scrollTop = s.postScroll;
        if (focusEl && root.contains(focusEl) && document.activeElement !== focusEl) {
          try { focusEl.focus({ preventScroll: true }); } catch { /* not focusable any more */ }
        }
        restoring = false;
      });
    };

    function consumeOpenRequest() {
      const wanted = view.ctx.store.openPostId;
      if (!wanted || s.posts === null) return;   // stays pending until the list is in
      view.ctx.store.openPostId = null;
      if (!openPost(wanted)) toast('That post is no longer in the feed.', true);
    }

    // ---------- data ----------

    async function load() {
      const seq = ++loadSeq;
      s.loading = true;
      if (s.posts === null) { s.error = null; renderList(); }
      try {
        const list = feedApi().list;
        if (typeof list !== 'function') throw new Error('The feed is not available in this version of the app.');
        const res = await list(agentId);
        if (seq !== loadSeq) return;
        const posts = (res && Array.isArray(res.posts) ? res.posts : [])
          .filter((p) => p && typeof p === 'object' && str(p.id));
        const today = localDay(new Date());
        for (const p of posts) {
          if (p.date === today && !s.seen.has(p.id)) s.fresh.add(p.id);
        }
        s.posts = posts;
        s.updated = str(res && res.updated);
        s.error = null;
        s.loadedAt = Date.now();
      } catch (err) {
        if (seq !== loadSeq) return;
        s.error = (err && err.message) || String(err);
      }
      s.loading = false;
      renderList();
      consumeOpenRequest();
    }

    async function refresh(kind) {
      if (s.run) return;
      const isMore = kind === 'more';
      s.run = { id: null, line: isMore ? 'Searching…' : 'Starting…', early: new Map(), more: isMore, before: (s.posts || []).length };
      renderHead();
      try {
        const fn = isMore ? feedApi().more : feedApi().refresh;
        if (typeof fn !== 'function') throw new Error('Refresh is not available yet.');
        const res = await fn(agentId);
        const runId = res && res.runId;
        if (!runId) throw new Error('The refresh did not start.');
        if (!s.run) return;
        const early = s.run.early.get(runId);
        s.run.id = runId;
        if (early) finishRun(early);
        else renderHead();
      } catch (err) {
        s.run = null;
        if (isMore) s.caughtUp = true;             // do not keep retrying on every scroll
        renderHead();
        toast(`Could not ${isMore ? 'load more posts' : 'refresh the feed'}: ${(err && err.message) || err}`, true);
      }
    }

    function finishRun(run) {
      const was = s.run || {};
      s.run = null;
      const result = run.result || {};
      if (was.more) {
        // Nothing new (or today's limit reached): stop asking until the next refresh.
        s.caughtUp = run.status !== 'done' || !!result.exhausted || !(Number(result.new) > 0);
        if (!s.caughtUp) s.limit += BATCH;
        renderHead();
        if (run.status !== 'done') toast(`Could not load more posts${result.error ? `: ${str(result.error)}` : '.'}`, true);
        else if (s.caughtUp) toast(str(result.reply) || 'Nothing new to add right now.');
        load();
        return;
      }
      s.caughtUp = false;
      renderHead();
      if (run.status === 'done') toast(str(result.reply) || 'Feed refreshed.');
      else toast(`Feed refresh ${run.status === 'cancelled' ? 'was cancelled' : 'failed'}${result.error ? `: ${str(result.error)}` : '.'}`, true);
      load();
    }

    // Subscribed once per view (the view itself is created once per agent).
    const api = firstCtx.api || {};
    if (typeof api.onRunUpdate === 'function') {
      api.onRunUpdate((run) => {
        if (!s.run || !run || run.status === 'running') return;
        if (s.run.id) { if (run.id === s.run.id) finishRun(run); }
        else if (run.agentId === agentId) s.run.early.set(run.id, run);   // finished before refresh() returned
      });
    }
    if (typeof api.onRunLine === 'function') {
      api.onRunLine((line) => {
        if (!s.run || !line || !s.run.id || line.runId !== s.run.id) return;
        const text = str(line.text).trim();
        if (!text || text.startsWith('@@RESULT')) return;
        s.run.line = text.slice(0, 160);
        renderHead();
      });
    }
    if (typeof api.onFeedChanged === 'function') {
      api.onFeedChanged((msg) => { if (msg && msg.agentId === agentId) load(); });
    }

    // ---------- header ----------

    function filtered() {
      const posts = s.posts || [];
      if (s.filter === 'all') return posts;
      if (s.filter === 'liked') return posts.filter((p) => p.vote === 'like');
      if (s.filter.startsWith('topic:')) {
        const topic = s.filter.slice(6);
        return posts.filter((p) => str(p.topic).trim().toLowerCase() === topic);
      }
      return posts.filter((p) => p.kind === s.filter);
    }

    function setFilter(id) {
      if (s.filter === id) return;
      s.filter = id;
      s.limit = FIRST_BATCH;
      s.feedScroll = 0;
      renderList();
      scroller.scrollTop = 0;
    }

    function renderHead() {
      const agent = view.ctx.agent || {};
      const title = str(agent.feed && agent.feed.title) || 'Feed';
      if (titleEl.textContent !== title) titleEl.textContent = title;

      const bits = [];
      const ts = s.updated ? new Date(s.updated).getTime() : NaN;
      if (!Number.isNaN(ts)) bits.push(`Updated ${view.ctx.ago(ts)}`);
      if (s.posts && s.posts.length) bits.push(`${s.posts.length} post${s.posts.length === 1 ? '' : 's'}`);
      const fresh = (s.posts || []).filter((p) => s.fresh.has(p.id)).length;
      if (fresh && s.seenKnown) bits.push(`${fresh} new`);
      if (s.error && s.posts !== null) bits.push('could not reload');
      const sub = bits.join('  ·  ');
      if (subEl.textContent !== sub) subEl.textContent = sub;

      renderEnd();
      const busy = !!s.run && !s.run.more;
      refreshBtn.disabled = busy;
      refreshBtn.classList.toggle('fd-busy', busy);
      refreshText.textContent = busy ? 'Refreshing' : 'Refresh';
      progressEl.hidden = !busy;
      if (busy && progressText.textContent !== s.run.line) progressText.textContent = s.run.line;

      const posts = s.posts || [];
      const defs = [];
      const present = KINDS.filter(([kind]) => posts.some((p) => p.kind === kind));
      const liked = posts.filter((p) => p.vote === 'like').length;
      if (present.length > 1 || liked || s.filter !== 'all') {
        defs.push(['all', 'All', posts.length]);
        for (const [kind, label] of present) defs.push([kind, label, posts.filter((p) => p.kind === kind).length]);
        if (liked || s.filter === 'liked') defs.push(['liked', 'Liked', liked]);
      }
      const key = defs.map((d) => d.join(':')).join('|') + '#' + s.filter;
      if (chipsEl.dataset.key !== key) {
        chipsEl.dataset.key = key;
        chipsEl.replaceChildren(...defs.map(([id, label, count]) => h('button', {
          class: `chip fd-chip${s.filter === id ? ' active' : ''}`, role: 'tab',
          'aria-selected': s.filter === id ? 'true' : 'false',
          onclick: () => setFilter(id),
        }, label, h('span', { class: 'fd-chip-n' }, String(count)))));
        chipsEl.hidden = !defs.length;
      }
      renderStories();
    }

    // ---------- cards ----------

    function cover(post, variant) {
      const media = window.FeedMedia;
      if (media && typeof media.cover === 'function') {
        try {
          const el = media.cover(view.ctx, post, { variant });
          if (el instanceof Node) return el;
        } catch (err) { console.error('FeedMedia.cover failed', err); }
      }
      return fallbackCover(post, variant);
    }

    function fallbackCover(post, variant) {
      const box = h('div', { class: `fd-fcover fd-fcover-${variant}` },
        h('div', { class: 'fd-fgen' }, h('span', { class: 'fd-femoji' }, iconForPost(post))));
      box.style.setProperty('--fd-hue', String(hueOf(post.topic || post.kind || post.title)));
      const src = safeUrl(post.image);
      if (src) {
        const img = h('img', { class: 'fd-fimg', alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
        img.addEventListener('load', () => img.classList.add('fd-loaded'));
        img.addEventListener('error', () => img.remove());
        img.src = src;
        box.append(img);
      }
      if (str(post.label)) box.append(h('span', { class: 'fd-flabel' }, str(post.label)));
      return box;
    }

    function actions(post, onVote) {
      const media = window.FeedMedia;
      if (media && typeof media.actions === 'function') {
        try {
          const el = media.actions(view.ctx, post, { onVote });
          if (el instanceof Node) return el;
        } catch (err) { console.error('FeedMedia.actions failed', err); }
      }
      return fallbackActions(post, onVote);
    }

    function fallbackActions(post, onVote) {
      let vote = str(post.vote);
      let busy = false;
      const buttons = {};
      const paint = () => {
        for (const kind of ['like', 'dislike']) {
          buttons[kind].classList.toggle('on', vote === kind);
          buttons[kind].setAttribute('aria-pressed', vote === kind ? 'true' : 'false');
        }
      };
      const make = (kind, glyph, title) => {
        buttons[kind] = h('button', {
          class: `fb-btn fd-vote ${kind}`, title, 'aria-label': title,
          onclick: async () => {
            if (busy) return;
            busy = true;
            const before = vote;
            vote = before === kind ? '' : kind;          // optimistic; the main process decides
            paint();
            try {
              const fn = feedApi().vote;
              if (typeof fn !== 'function') throw new Error('Voting is not available yet.');
              const res = await fn(agentId, post.id, kind);
              if (res && typeof res.vote === 'string') vote = res.vote;
            } catch (err) {
              vote = before;
              toast(`Could not save that: ${(err && err.message) || err}`, true);
            }
            busy = false;
            paint();
            if (vote !== before) onVote(vote);
          },
        }, glyph);
        return buttons[kind];
      };
      const wrap = h('div', { class: 'fd-votes' },
        make('like', 'Like', 'More like this'), make('dislike', 'Dislike', 'Less like this'));
      paint();
      return wrap;
    }

    function burst(el, cls, ms) {
      if (!el || reducedMotion()) return;
      el.classList.remove(cls);
      void el.offsetWidth;                       // restart if it is already playing
      el.classList.add(cls);
      setTimeout(() => el.classList.remove(cls), ms);
    }

    // A vote changed (from the card's own control, or from the post page).
    function applyVote(id, vote, fromCard) {
      const post = byId(id);
      if (post) post.vote = vote;
      const rec = cards.get(id);
      if (rec) {
        rec.el.classList.toggle('fd-liked', vote === 'like');
        rec.el.classList.toggle('fd-disliked', vote === 'dislike');
        if (!fromCard && rec.vote !== vote) fillActions(rec, post || rec.post);
        rec.vote = vote;
        if (fromCard && vote === 'like') burst(rec.el, 'fd-burst', 700);
      }
      renderHead();
      if (s.filter === 'liked' && !s.openId) renderList();
    }

    function fillActions(rec, post) {
      rec.actSlot.replaceChildren(actions(post, (vote) => applyVote(rec.id, str(vote), true)));
    }

    const sigOf = (post) => {
      const { vote, ...rest } = post;            // a vote alone does not rebuild the card
      return JSON.stringify(rest);
    };

    function metaRow(post) {
      const items = [];
      if (str(post.source)) items.push(h('span', { class: 'fd-source' }, str(post.source)));
      const kind = KIND_LABEL[post.kind];
      if (kind) items.push(h('span', { class: `fd-kind fd-kind-${post.kind}` }, kind));
      const ts = post.time ? new Date(post.time).getTime() : NaN;
      if (!Number.isNaN(ts)) items.push(h('span', { class: 'fd-ago' }, view.ctx.ago(ts)));
      return h('div', { class: 'fd-meta' }, items, h('span', { class: 'fd-new-tag' }, 'New'));
    }

    function factRow(post) {
      const facts = [];
      if (str(post.deadline)) facts.push(h('span', { class: 'fd-fact fd-deadline' }, h('span', { 'aria-hidden': 'true' }, iconNamed('clock')), `Due ${str(post.deadline)}`));
      if (str(post.when)) facts.push(h('span', { class: 'fd-fact fd-when' }, h('span', { 'aria-hidden': 'true' }, iconNamed('calendar')), str(post.when)));
      if (str(post.where)) facts.push(h('span', { class: 'fd-fact fd-where' }, h('span', { 'aria-hidden': 'true' }, iconNamed('pin')), str(post.where)));
      return facts.length ? h('div', { class: 'fd-facts' }, facts) : null;
    }

    function tagRow(post) {
      const tags = [];
      if (str(post.topic)) tags.push(h('span', { class: 'fd-tag fd-topic' }, str(post.topic)));
      if (str(post.niche)) tags.push(h('span', { class: 'fd-tag fd-niche' }, `#${str(post.niche)}`));
      return tags.length ? h('div', { class: 'fd-tags' }, tags) : null;
    }

    // Instagram-style post: account row, big square image with the headline on it,
    // actions under the image, then a short caption. Double-click the image to like.
    function likeFromCover(rec, burst) {
      if (rec.vote !== 'like') {
        const btn = rec.actSlot.querySelector('.fm-like') || rec.actSlot.querySelector('button');
        if (btn && !btn.disabled) btn.click();
      }
      if (reducedMotion()) return;
      burst.classList.remove('fd-heart-go');
      void burst.offsetWidth;                      // restart the animation
      burst.classList.add('fd-heart-go');
    }

    function buildCard(post, animate, order) {
      const rec = { id: post.id, post, sig: sigOf(post), vote: str(post.vote), el: null, actSlot: null, tap: 0 };
      const url = safeUrl(post.url);
      const source = str(post.source) || str((view.ctx.agent || {}).name) || 'Feed';
      const kind = KIND_LABEL[post.kind];
      const ts = post.time ? new Date(post.time).getTime() : NaN;
      const open = () => { setCursor(post.id, false); openPost(post.id); };
      const burst = h('span', { class: 'fd-heart', 'aria-hidden': 'true' }, iconNamed('heart'));
      burst.addEventListener('animationend', () => burst.classList.remove('fd-heart-go'));
      rec.actSlot = h('div', { class: 'fd-act-slot' });
      const coverEl = h('div', {
        class: 'fd-cover', title: 'Click to open · double-click to like',
        onclick: (e) => {
          e.stopPropagation();
          clearTimeout(rec.tap);                   // wait a beat: a second click means "like"
          rec.tap = setTimeout(open, 240);
        },
        ondblclick: (e) => { e.preventDefault(); e.stopPropagation(); clearTimeout(rec.tap); likeFromCover(rec, burst); },
      },
        cover(post, 'card'),
        h('div', { class: 'fd-over' },
          h('h3', { class: 'fd-headline' }, str(post.title) || 'Untitled'),
          factRow(post)),
        burst);
      rec.el = h('article', {
        class: `fd-card${post.vote === 'like' ? ' fd-liked' : ''}${post.vote === 'dislike' ? ' fd-disliked' : ''}`,
        tabindex: '0', 'data-id': post.id, 'aria-label': str(post.title),
        onclick: (e) => {
          if (e.target.closest('button, a, input, select, textarea, .fd-act-slot')) return;
          if (String(window.getSelection && window.getSelection()) !== '') return;   // selecting text, not tapping
          open();
        },
        onfocus: () => setCursor(post.id, false),
      },
        h('div', { class: 'fd-ig-head' },
          h('span', { class: `fd-avatar fd-avatar-${post.kind || 'news'}` }, h('span', null, iconForPost(post))),
          h('div', { class: 'fd-ig-who' },
            h('b', null, source),
            h('small', null, [kind, Number.isNaN(ts) ? '' : view.ctx.ago(ts)].filter(Boolean).join(' · '))),
          h('span', { class: 'fd-new-tag' }, 'New')),
        coverEl,
        h('div', { class: 'fd-body' },
          h('div', { class: 'fd-actions' },
            rec.actSlot,
            h('span', { class: 'fd-spacer' }),
            url ? h('a', { class: 'fd-out', href: url, title: `Open ${hostOf(url) || 'the source'} in your browser`, 'aria-label': 'Open the source in your browser', rel: 'noreferrer' }, '↗') : null,
            h('button', { class: 'btn small fd-open', onclick: open },
              'Open', h('span', { class: 'fd-open-arrow', 'aria-hidden': 'true' }, '→'))),
          str(post.blurb) ? h('p', { class: 'fd-blurb' }, h('b', null, source), str(post.blurb)) : null,
          tagRow(post)));
      fillActions(rec, post);
      if (animate && !reducedMotion()) {
        rec.el.style.setProperty('--fd-delay', `${Math.min(order, 8) * 45}ms`);
        rec.el.classList.add('fd-enter');
        const done = () => rec.el.classList.remove('fd-enter');   // must never replay on re-attach
        rec.el.addEventListener('animationend', (e) => { if (e.target === rec.el) done(); });
        setTimeout(done, 1100);
      }
      if (seenObserver) seenObserver.observe(rec.el);
      return rec;
    }

    function cardFor(post, order) {
      let rec = cards.get(post.id);
      const sig = sigOf(post);
      if (!rec || rec.sig !== sig) {
        const old = rec;
        rec = buildCard(post, !old, order);
        if (old && seenObserver) seenObserver.unobserve(old.el);
        cards.set(post.id, rec);
      } else {
        rec.post = post;
        if (rec.vote !== str(post.vote)) {       // changed on disk or on another device
          rec.vote = str(post.vote);
          rec.el.classList.toggle('fd-liked', rec.vote === 'like');
          rec.el.classList.toggle('fd-disliked', rec.vote === 'dislike');
          fillActions(rec, post);
        }
      }
      return rec;
    }

    function sepFor(date) {
      const label = dayLabel(date);
      let el = seps.get(date);
      if (!el) { el = h('div', { class: 'fd-day' }, h('span', null, label)); seps.set(date, el); }
      else if (el.firstChild.textContent !== label) el.firstChild.textContent = label;   // midnight passed
      return el;
    }

    function skeleton() {
      return [0, 1, 2].map(() => h('div', { class: 'fd-card fd-skel', 'aria-hidden': 'true' },
        h('div', { class: 'fd-skel-cover' }),
        h('div', { class: 'fd-body' },
          h('div', { class: 'fd-skel-line fd-w30' }),
          h('div', { class: 'fd-skel-line fd-w80 fd-tall' }),
          h('div', { class: 'fd-skel-line fd-w95' }),
          h('div', { class: 'fd-skel-line fd-w60' }))));
    }

    function stateBlock(icon, title, text, button) {
      return h('div', { class: 'fd-state' },
        h('div', { class: 'fd-state-icon', 'aria-hidden': 'true' }, icon),
        h('div', { class: 'fd-state-title' }, title),
        text ? h('div', { class: 'fd-state-text' }, text) : null,
        button || null);
    }

    function wantMore(manual) {
      if (s.run || s.posts === null || !s.posts.length || s.openId || feedPane.hidden) return;
      if (!manual && (s.caughtUp || s.filter !== 'all' || !view.ctx.autonomous)) return;     // Autonomy off: only when asked
      if (typeof feedApi().more !== 'function') return;
      s.caughtUp = false;
      refresh('more');
    }

    function renderEnd() {
      const searching = !!(s.run && s.run.more);
      const state = searching ? `more:${s.run.line}` : s.caughtUp ? 'done' : s.filter !== 'all' ? 'filter' : view.ctx.autonomous ? 'auto' : 'end';
      if (endEl.dataset.state === state) return;
      endEl.dataset.state = state;
      endEl.classList.toggle('fd-end-busy', searching);
      if (searching) {
        endEl.replaceChildren(
          h('div', { class: 'fd-more-spin', 'aria-hidden': 'true' }),
          h('b', null, 'Finding more for you'),
          h('small', null, s.run.line));
      } else if (state === 'auto') {
        endEl.replaceChildren(h('div', { class: 'fd-more-spin', 'aria-hidden': 'true' }), h('b', null, 'Loading more'));
      } else {
        endEl.replaceChildren(
          h('span', null, state === 'filter' ? 'End of this topic' : state === 'end' ? 'End of the feed' : 'You are all caught up'),
          h('button', { class: 'btn small', onclick: () => { if (s.filter !== 'all') setFilter('all'); wantMore(true); } }, 'Find more posts'));
      }
    }

    function more() {
      if (s.posts === null || s.openId) return;
      const total = filtered().length;
      if (s.limit >= total) return;
      s.limit = Math.min(total, s.limit + BATCH);
      renderList();
    }

    function setNodes(nodes) {
      const cur = [...listEl.children];
      if (cur.length === nodes.length && cur.every((el, i) => el === nodes[i])) return;
      // Common case: more cards at the end. Only the tail is touched, nothing flashes.
      const body = cur.length && (cur[cur.length - 1] === sentinel || cur[cur.length - 1] === endEl) ? cur.slice(0, -1) : cur;
      if (body.length && body.length <= nodes.length && body.every((el, i) => el === nodes[i])) {
        if (cur.length > body.length) cur[cur.length - 1].remove();
        listEl.append(...nodes.slice(body.length));
        return;
      }
      const top = scroller.scrollTop;
      listEl.replaceChildren(...nodes);
      if (!feedPane.hidden && scroller.scrollTop !== top) scroller.scrollTop = top;
    }

    function renderList() {
      renderHead();
      if (s.posts === null) {
        if (s.error) {
          setNodes([stateBlock(iconNamed('alert'), 'The feed could not be loaded', s.error,
            h('button', { class: 'btn', onclick: () => { s.error = null; load(); } }, 'Try again'))]);
        } else setNodes(skeleton());
        return;
      }
      const agent = view.ctx.agent || {};
      if (!s.posts.length) {
        setNodes([stateBlock(iconNamed('sparkle'), 'Nothing here yet',
          str(agent.feed && agent.feed.empty) || 'Press Refresh to build it now.',
          h('button', { class: 'btn primary', onclick: () => refresh() }, 'Build it now'))]);
        return;
      }
      const list = filtered();
      if (!list.length) {
        setNodes([storiesEl, stateBlock(iconNamed(s.filter === 'liked' ? 'heart' : 'search'),
          s.filter === 'liked' ? 'No liked posts yet' : 'Nothing in this filter',
          s.filter === 'liked' ? 'Like a post and it will be kept here.' : '',
          h('button', { class: 'btn', onclick: () => setFilter('all') }, 'Show everything'))]);
        return;
      }
      const shown = list.slice(0, s.limit);
      const grid = s.layout === 'grid';
      const nodes = [storiesEl];
      const dayCards = [];     // grid: [group, card elements] per day
      let lastDay = null;
      let created = 0;
      shown.forEach((post, i) => {
        const day = str(post.date);
        if (day !== lastDay) {
          nodes.push(sepFor(day));
          lastDay = day;
          if (grid) { const g = groupFor(day); nodes.push(g.el); dayCards.push([g, []]); }
        }
        const had = cards.has(post.id);
        const rec = cardFor(post, created);
        if (!had) created += 1;
        rec.el.classList.toggle('fd-featured', i === 0 && !grid);
        rec.el.classList.toggle('fd-new', s.fresh.has(post.id));
        rec.el.classList.toggle('fd-cursor', s.cursor === post.id);
        if (grid) dayCards[dayCards.length - 1][1].push(rec.el);
        else nodes.push(rec.el);
      });
      nodes.push(list.length > shown.length ? sentinel : endEl);
      setNodes(nodes);
      for (const [g, els] of dayCards) layoutGroup(g, els);
      // Forget cards for posts that left the feed.
      if (cards.size > s.posts.length + 20) {
        const ids = new Set(s.posts.map((p) => p.id));
        for (const [id, rec] of cards) if (!ids.has(id)) { if (seenObserver) seenObserver.unobserve(rec.el); cards.delete(id); }
      }
    }

    // ---------- keyboard ----------

    function setCursor(id, focus) {
      if (s.cursor !== id) {
        const prev = cards.get(s.cursor);
        if (prev) prev.el.classList.remove('fd-cursor');
        s.cursor = id;
      }
      const rec = cards.get(id);
      if (!rec) return;
      rec.el.classList.add('fd-cursor');
      if (focus) {
        try { rec.el.focus({ preventScroll: true }); } catch { /* ignore */ }
        rec.el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
      }
    }

    function move(delta) {
      // Feed order (in grid view the page order differs from the column order).
      const inOrder = () => filtered().slice(0, s.limit).map((p) => cards.get(p.id)).filter((r) => r && listEl.contains(r.el)).map((r) => r.el);
      let els = inOrder();
      if (!els.length) return;
      let idx = els.findIndex((el) => el.getAttribute('data-id') === s.cursor);
      if (idx === -1) {
        const top = scroller.getBoundingClientRect().top;
        idx = els.findIndex((el) => el.getBoundingClientRect().bottom > top + 40);
        if (idx === -1) idx = 0;
      } else {
        idx += delta;
        if (idx >= els.length) { more(); els = inOrder(); }
        idx = Math.max(0, Math.min(els.length - 1, idx));
      }
      setCursor(els[idx].getAttribute('data-id'), true);
    }

    function onKey(e) {
      if (!root.isConnected || root.offsetParent === null) return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const t = e.target;
      if (t && t.closest && t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      if (t && t !== document.body && t.closest && !root.contains(t) && t.closest('dialog, [role="dialog"]')) return;
      if (s.openId) {
        if (e.key === 'Escape') { e.preventDefault(); closePost(); }
        return;
      }
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') {
        if (t && t.closest && t.closest('button, a')) return;
        const card = t && t.closest ? t.closest('.fd-card[data-id]') : null;
        const id = card ? card.getAttribute('data-id') : s.cursor;
        if (id && cards.has(id) && listEl.contains(cards.get(id).el)) { e.preventDefault(); openPost(id); }
      }
    }
    document.addEventListener('keydown', onKey);   // once: this view is created once per agent

    // ---------- post ----------

    function relatedTo(post) {
      const norm = (v) => str(v).trim().toLowerCase();
      const topic = norm(post.topic);
      const niche = norm(post.niche);
      return (s.posts || [])
        .filter((p) => p.id !== post.id)
        .map((p) => ({ p, n: (niche && norm(p.niche) === niche ? 2 : 0) + (topic && norm(p.topic) === topic ? 1 : 0) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .slice(0, 4)
        .map((x) => x.p);
    }

    function openPost(id) {
      const post = byId(id);
      if (!post) return false;
      if (!s.openId && !feedPane.hidden && root.isConnected) s.feedScroll = scroller.scrollTop;
      s.openId = id;
      s.postScroll = 0;
      s.cursor = id;
      markSeen(id);
      const opts = {
        onBack: (other) => {
          if (other && typeof other === 'object' && other.id && byId(other.id)) openPost(other.id);
          else closePost();
        },
        onVote: (vote) => applyVote(id, str(vote), false),
        related: relatedTo(post),
      };
      let el = null;
      const page = window.FeedPost;
      if (page && typeof page.render === 'function') {
        try { el = page.render(view.ctx, post, opts); } catch (err) { console.error('FeedPost.render failed', err); }
      }
      if (!(el instanceof Node)) el = fallbackPost(post, opts);
      postPane.replaceChildren(el);
      feedPane.hidden = true;
      postPane.hidden = false;
      postPane.scrollTop = 0;
      return true;
    }

    function closePost() {
      if (!s.openId) return;
      const id = s.openId;
      s.openId = null;
      postPane.hidden = true;
      postPane.replaceChildren();
      feedPane.hidden = false;
      renderList();
      restoring = true;
      scroller.scrollTop = s.feedScroll;
      restoring = false;
      const rec = cards.get(id);
      if (rec && listEl.contains(rec.el)) {
        rec.el.classList.add('fd-cursor');
        try { rec.el.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    }

    // Plain post page, used only when views/post.js is missing or fails.
    function fallbackPost(post, opts) {
      const links = [];
      const seen = new Set();
      const add = (title, url) => {
        const u = safeUrl(url);
        if (!u || seen.has(u)) return;
        seen.add(u);
        links.push(h('a', { class: 'fd-plink', href: u, rel: 'noreferrer' },
          h('span', { class: 'fd-plink-title' }, str(title) || hostOf(u) || u),
          h('span', { class: 'fd-plink-host' }, hostOf(u)),
          h('span', { 'aria-hidden': 'true' }, '↗')));
      };
      add(str(post.source) ? `Read at ${str(post.source)}` : 'Read the source', post.url);
      for (const link of (Array.isArray(post.links) ? post.links : []).slice(0, 5)) if (link) add(link.title, link.url);
      const related = (opts.related || []).map((p) => h('button', { class: 'fd-prel', onclick: () => opts.onBack(p) },
        h('span', { class: 'fd-prel-emoji', 'aria-hidden': 'true' }, iconForPost(p)),
        h('span', { class: 'fd-prel-text' },
          h('span', { class: 'fd-prel-title' }, str(p.title)),
          h('span', { class: 'fd-prel-sub' }, [str(p.source), str(p.niche) || str(p.topic)].filter(Boolean).join(' · ')))));
      return h('div', { class: 'fd-post fd-col' },
        h('div', { class: 'fd-post-bar' },
          h('button', { class: 'btn small', onclick: () => opts.onBack() }, '← Feed')),
        h('div', { class: 'fd-cover fd-post-cover' }, cover(post, 'hero')),
        metaRow(post),
        h('h1', { class: 'fd-post-title' }, str(post.title) || 'Untitled'),
        factRow(post),
        h('div', { class: 'fd-post-body', html: view.ctx.md(str(post.body) || str(post.blurb)) }),
        tagRow(post),
        h('div', { class: 'fd-actions' }, h('div', { class: 'fd-act-slot' }, actions(post, (vote) => opts.onVote(str(vote))))),
        links.length ? h('div', { class: 'fd-plinks' }, h('div', { class: 'fd-psection' }, 'Links'), links) : null,
        related.length ? h('div', { class: 'fd-prels' }, h('div', { class: 'fd-psection' }, 'Related'), related) : null);
    }

    renderList();
    return view;
  }
})();
