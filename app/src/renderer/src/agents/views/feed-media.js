// views/feed-media.js - window.FeedMedia: the cover image and the like / dislike control
// of a feed post (see FEED_SPEC.md). Used by the feed list (feed.js) and the post page (post.js).
//
// All post text is untrusted: everything is built with ctx.h and text nodes, never innerHTML.
// The host app re-renders often and views re-attach elements, so nothing here animates on
// attach: the image fade is a one-time transition and the vote "pop" class is removed again.
(function () {
  'use strict';

  window.PanelViews = window.PanelViews || {};

  const KINDS = ['news', 'event', 'opportunity', 'explainer', 'startup'];
  const VARIANTS = ['card', 'hero', 'thumb'];

  // Hand-picked neon pairs (+ a highlight) for generated covers; chosen by hashing the topic.
  const PALETTES = [
    ['#19e6ff', '#7b5cff', '#ff3bd4'],     // cyan -> violet
    ['#ff3bd4', '#8a6bff', '#19e6ff'],     // magenta -> violet
    ['#6dffb0', '#19c8ff', '#8a6bff'],     // lime -> cyan
    ['#ffb84d', '#ff3bd4', '#8a6bff'],     // amber -> magenta
    ['#8a6bff', '#19e6ff', '#6dffb0'],     // violet -> cyan
    ['#ff5c7a', '#8a6bff', '#19e6ff'],     // red -> violet
    ['#19e6ff', '#6dffb0', '#ffb84d'],     // cyan -> lime
    ['#ff3bd4', '#ffb84d', '#19e6ff'],     // magenta -> amber
  ];

  const resolved = new Map();      // "agentId\npostId" -> url ("" = the page has no image)
  const pending = new Map();       // same key -> promise of the url
  const shown = new Set();         // image urls that have loaded once: no fade next time
  const broken = new Set();        // image urls that failed to load
  const controls = new Map();      // "agentId\npostId" -> Set<WeakRef<actions element>>

  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const keyOf = (ctx, post) => `${ctx && ctx.agent ? ctx.agent.id : ''}\n${post && post.id}`;
  const httpsUrl = (value) => (typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value.trim()) ? value.trim() : '');

  function hash(value) {
    let n = 2166136261;
    for (const ch of String(value || '').toLowerCase()) { n ^= ch.codePointAt(0); n = Math.imul(n, 16777619); }
    return n >>> 0;
  }

  // Only the first visible character of the emoji field (it is untrusted, and may be a word).
  function firstGlyph(value) {
    const s = text(value, 32);
    if (!s) return '';
    try {
      const first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next();
      return first.done ? '' : first.value.segment;
    } catch { return Array.from(s)[0] || ''; }
  }

  // One shared observer: a cover asks for its image only when it is near the viewport.
  const waiting = new WeakMap();
  let observer = null;
  function whenNear(el, fn) {
    if (typeof IntersectionObserver !== 'function') { fn(); return; }
    if (!observer) {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const run = waiting.get(entry.target);
          waiting.delete(entry.target);
          observer.unobserve(entry.target);
          if (run) run();
        }
      }, { rootMargin: '400px 0px' });
    }
    waiting.set(el, fn);
    observer.observe(el);
  }

  // The post's image url, asking the main process once per post. Resolves "" for none.
  function imageUrl(ctx, post) {
    const own = httpsUrl(post.image);
    if (own) return Promise.resolve(own);
    const key = keyOf(ctx, post);
    if (resolved.has(key)) return Promise.resolve(resolved.get(key));
    if (pending.has(key)) return pending.get(key);
    const ask = ctx && ctx.api && ctx.api.feed && ctx.api.feed.image;
    if (typeof ask !== 'function' || !ctx.agent) return Promise.resolve('');
    const job = Promise.resolve()
      .then(() => ask(ctx.agent.id, post.id))
      .then((res) => { const url = httpsUrl(res && res.url); resolved.set(key, url); return url; },
            () => '')                                 // a failed request is not remembered: retried on a later render
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }

  function cover(ctx, post, options) {
    const h = ctx.h;
    post = post || {};
    const variant = options && VARIANTS.includes(options.variant) ? options.variant : 'card';
    const kind = KINDS.includes(post.kind) ? post.kind : 'news';
    const palette = PALETTES[hash(post.topic || post.kind || post.id) % PALETTES.length];
    const hasIcons = !!window.NorthstarIcons;        // a drawn icon for the post's subject, never an emoji
    const glyph = hasIcons ? 'icon' : firstGlyph(post.emoji);
    const label = text(post.label, 40);

    const root = h('div', { class: `fm-cover fm-${variant} fm-kind-${kind}` },
      h('div', { class: 'fm-gen', 'aria-hidden': 'true' },
        h('div', { class: 'fm-grid' }),
        glyph ? h('span', { class: 'fm-emoji-glow' }, hasIcons ? window.NorthstarIcons.forPost(post) : glyph) : null,
        glyph ? h('span', { class: 'fm-emoji' }, hasIcons ? window.NorthstarIcons.forPost(post) : glyph) : null,
        h('div', { class: 'fm-scan' })));
    root.style.setProperty('--fm-a', palette[0]);
    root.style.setProperty('--fm-b', palette[1]);
    root.style.setProperty('--fm-c', palette[2]);
    const scrim = h('div', { class: 'fm-scrim', 'aria-hidden': 'true' });
    root.append(scrim);
    if (label && variant !== 'thumb') root.append(h('span', { class: 'fm-label' }, label));

    function show(url) {
      if (!url || broken.has(url) || root.querySelector('.fm-img')) return;
      const img = h('img', { class: 'fm-img', alt: '', loading: 'lazy', decoding: 'async',
                             referrerpolicy: 'no-referrer', draggable: 'false' });
      const ready = () => {
        if (!img.naturalWidth) return fail();
        if (shown.has(url)) img.classList.add('fm-instant');
        shown.add(url);
        img.classList.add('fm-on');
        root.classList.add('fm-has-img');
      };
      const fail = () => { broken.add(url); img.remove(); root.classList.remove('fm-has-img'); };
      img.addEventListener('load', ready, { once: true });
      img.addEventListener('error', fail, { once: true });
      if (shown.has(url)) { img.classList.add('fm-instant', 'fm-on'); root.classList.add('fm-has-img'); }
      img.src = url;
      root.insertBefore(img, scrim);
    }

    const own = httpsUrl(post.image);
    const known = own || resolved.get(keyOf(ctx, post));
    if (known) show(known);
    else if (known === undefined && httpsUrl(post.url)) whenNear(root, () => { imageUrl(ctx, post).then(show, () => {}); });
    return root;
  }

  // ---- like / dislike ----

  const ICONS = {
    like: 'M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3',
    dislike: 'M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3H10zM17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17',
    save: 'M6.5 3h11a1 1 0 0 1 1 1v17l-6.5-4.2L5.5 21V4a1 1 0 0 1 1-1z',
    record: 'M9 3.5h6v3H9zM7.5 5H5.5v15.5h13V5h-2M12 10.5v6M9 13.5h6',
  };
  const recorded = new Set();      // "agentId\npostId" recorded in the tracker this session
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(ns, 'path');
    shape.setAttribute('d', ICONS[name]);
    svg.append(shape);
    return svg;
  }

  function actions(ctx, post, options) {
    const h = ctx.h;
    post = post || {};
    const onVote = options && typeof options.onVote === 'function' ? options.onVote : null;
    const onSave = options && typeof options.onSave === 'function' ? options.onSave : null;
    const saveOnly = !!(options && options.saveOnly);            // the watchlist: a saved post may have left the feed
    const canSave = !!(ctx.api && ctx.api.feed && typeof ctx.api.feed.save === 'function');
    const key = keyOf(ctx, post);
    let busy = false;
    let saving = false;

    const make = (value, title) => h('button', {
      type: 'button', class: `fm-vote fm-${value}`, title, 'aria-label': title,
      onclick: (e) => { e.stopPropagation(); e.preventDefault(); cast(value, e.currentTarget); },
    }, icon(value));
    const buttons = saveOnly ? {} : { like: make('like', 'More like this'), dislike: make('dislike', 'Less like this') };
    // Save to the agent's Saved tab (a saved / favourites folder). Click again to remove it.
    // Record: add the internship to the agent's tracker sheet (agents with agent.json "sheets").
    const canRecord = !!(ctx.agent && ctx.agent.sheets && ctx.api && ctx.api.tracker);
    const recordBtn = canRecord ? h('button', {
      type: 'button', class: 'fm-vote fm-record', title: 'Record in your tracker sheet', 'aria-label': 'Record in your tracker sheet',
      onclick: async (e) => {
        e.stopPropagation(); e.preventDefault();
        const b = e.currentTarget;
        if (b.disabled) return;
        b.disabled = true;
        pop(b);
        try {
          const res = await ctx.api.tracker.add(ctx.agent.id, { postId: post.id, url: post.url, title: post.title, source: 'feed' });
          recorded.add(key);
          b.classList.add('fm-on');
          b.title = 'In your tracker sheet';
          if (typeof ctx.toast === 'function') ctx.toast((res && res.reply) || 'Recorded.');
        } catch (err) {
          if (typeof ctx.toast === 'function') ctx.toast((err && err.message) || 'Could not record it.', true);
        }
        b.disabled = false;
      },
    }, icon('record')) : null;
    if (recordBtn && recorded.has(key)) { recordBtn.classList.add('fm-on'); recordBtn.title = 'In your tracker sheet'; }
    const saveBtn = canSave ? h('button', {
      type: 'button', class: 'fm-vote fm-save',
      onclick: (e) => { e.stopPropagation(); e.preventDefault(); toggleSave(e.currentTarget); },
    }, icon('save')) : null;
    const swallow = (e) => e.stopPropagation();
    const root = h('div', { class: 'fm-actions', role: 'group', 'aria-label': 'Rate or save this post',
                            onclick: swallow, ondblclick: swallow, onkeydown: swallow }, buttons.like || null, buttons.dislike || null,
                   saveBtn && !saveOnly ? h('span', { class: 'fm-sep', 'aria-hidden': 'true' }) : null, saveBtn, recordBtn);

    function paint(vote) {
      for (const [value, button] of Object.entries(buttons)) {
        const on = vote === value;
        button.classList.toggle('fm-on', on);
        button.setAttribute('aria-pressed', on ? 'true' : 'false');
        button.disabled = busy;
      }
      root.classList.toggle('fm-busy', busy);
      paintSave();
    }
    function paintSave() {
      if (!saveBtn) return;
      const on = !!post.saved;
      const title = on ? 'In Saved. Click to remove' : 'Save';
      saveBtn.classList.toggle('fm-on', on);
      saveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      saveBtn.title = title;
      saveBtn.setAttribute('aria-label', title);
      saveBtn.disabled = saving;
    }
    async function toggleSave(button) {
      if (saving) return;
      const say = typeof ctx.toast === 'function' ? ctx.toast : () => {};
      if (!ctx.agent) return;
      const before = !!post.saved;
      saving = true;
      post.saved = !before;                                  // optimistic
      paintSave();
      pop(button);
      let res = null;
      let error = null;
      try { res = await ctx.api.feed.save(ctx.agent.id, post.id, !before); } catch (err) { error = err; }
      saving = false;
      if (error || !res) {
        post.saved = before;
        paintSave();
        say((error && error.message) || 'Saved could not be changed.', true);
        return;
      }
      post.saved = !!res.saved;
      paintSave();
      syncOthers();
      say(post.saved ? 'Saved.' : 'Removed from Saved.');
      if (onSave) { try { onSave(post.saved); } catch (err) { console.error(err); } }
    }
    function pop(button) {
      button.classList.remove('fm-pop');
      void button.offsetWidth;                               // restart if clicked twice quickly
      button.classList.add('fm-pop');
      const clear = () => button.classList.remove('fm-pop');
      button.addEventListener('animationend', clear, { once: true });
      setTimeout(clear, 500);                                // never left on: a re-attach must not replay it
    }
    function syncOthers() {
      const set = controls.get(key);
      if (!set) return;
      for (const ref of set) {
        const el = ref.deref();
        if (!el) set.delete(ref);
        else if (el !== root && el.fmSync) el.fmSync(post.vote, post.saved);
      }
    }

    async function cast(value, button) {
      if (busy) return;
      const vote = ctx.api && ctx.api.feed && ctx.api.feed.vote;
      const say = typeof ctx.toast === 'function' ? ctx.toast : () => {};
      if (typeof vote !== 'function' || !ctx.agent) { say('Voting is not available yet.', true); return; }
      const before = post.vote === 'like' || post.vote === 'dislike' ? post.vote : '';
      busy = true;
      paint(before === value ? '' : value);                  // optimistic
      pop(button);
      let res = null;
      let error = null;
      try { res = await vote(ctx.agent.id, post.id, value); } catch (err) { error = err; }
      busy = false;
      if (error || !res) {
        paint(before);
        say((error && error.message) || 'The vote could not be saved.', true);
        return;
      }
      post.vote = res.vote === 'like' || res.vote === 'dislike' ? res.vote : '';
      paint(post.vote);
      syncOthers();
      if (res.reply) say(String(res.reply).slice(0, 300));
      if (onVote) { try { onVote(post.vote); } catch (err) { console.error(err); } }
    }

    root.fmSync = (vote, isSaved) => {
      if (typeof isSaved === 'boolean' && !saving) post.saved = isSaved;
      if (!busy) paint(vote); else paintSave();
    };
    if (typeof WeakRef === 'function') {
      if (!controls.has(key)) controls.set(key, new Set());
      controls.get(key).add(new WeakRef(root));
    }
    paint(post.vote);
    return root;
  }

  window.FeedMedia = { cover, actions };
})();
