// views/post.js - provides window.FeedPost: the page shown when a feed entry is tapped.
// See FEED_SPEC.md. Post fields are untrusted web text: everything goes through `h` as text,
// except `body`, which is rendered with ctx.md() (sanitised Markdown).
//
// The feed re-attaches the SAME element after every app re-render, so nothing here depends on
// the element being new: scroll position and focus are restored on re-attachment, and the
// entrance animation runs once. Document-level work is shared by the whole module (never one
// listener per page): one key listener, present only while a post page is in the document,
// and one DOM observer that notices a page being attached again.
window.PanelViews = window.PanelViews || {};
(function () {
  const pages = new WeakMap();      // root element -> page record
  let observer = null;
  let keysOn = false;

  const KINDS = { news: 'News', event: 'Event', opportunity: 'Opportunity', explainer: 'Explainer', startup: 'Startup' };
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  function httpUrl(value) {
    try {
      const u = new URL(str(value));
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u : null;
    } catch { return null; }
  }
  const host = (u) => u.hostname.replace(/^www\./i, '');

  function hash(text) {
    let n = 0;
    for (const ch of String(text)) n = (n * 31 + ch.codePointAt(0)) % 360;
    return n;
  }

  // "Nov 22", "Sun Nov 22", "November 22, 2026", "2026-11-22", each optionally followed by a
  // time. Anything else returns null: we never guess. With no year, the deadline is the first
  // such date on or after the day the post was added.
  function parseDeadline(text, postDate) {
    const s = str(text);
    let y; let m; let d;
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (iso) { y = +iso[1]; m = +iso[2] - 1; d = +iso[3]; } else {
      const r = /^(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?:,?\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s+[a-z]{2,4})?)?$/i.exec(s);
      if (!r) return null;
      const name = r[1].toLowerCase();
      m = MONTHS.findIndex((x) => x === name || x.slice(0, 3) === name || (name === 'sept' && x === 'september'));
      if (m < 0) return null;
      d = +r[2];
      if (r[3]) y = +r[3]; else {
        const base = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(postDate));
        if (!base) return null;                     // no anchor for the year: do not guess
        const from = new Date(+base[1], +base[2] - 1, +base[3]);
        y = from.getFullYear();
        if (new Date(y, m, d) < from) y += 1;
      }
    }
    const date = new Date(y, m, d);
    if (date.getFullYear() !== y || date.getMonth() !== m || date.getDate() !== d) return null;
    return date;
  }

  function daysLeft(date) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((date - today) / 86400000);
    if (days < 0) return { text: 'Passed', tone: 'past' };
    if (days === 0) return { text: 'Due today', tone: 'hot' };
    if (days === 1) return { text: '1 day left', tone: 'hot' };
    return { text: `${days} days left`, tone: days <= 3 ? 'hot' : 'ok' };
  }

  function addedText(ctx, post) {
    const short = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const t = Date.parse(str(post.time));
    if (Number.isFinite(t)) return ctx.ago ? ctx.ago(t) : short(new Date(t));
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(post.date));
    return d ? short(new Date(+d[1], +d[2] - 1, +d[3])) : '';
  }

  // ---- covers (used only when FeedMedia is missing or throws) ----
  function plainCover(ctx, post, variant) {
    const { h } = ctx;
    const hue = hash(str(post.topic) || str(post.kind) || str(post.title));
    const el = h('div', { class: `fp-cover fp-cover-${variant}` });
    el.style.setProperty('--fp-h1', String(hue));
    el.style.setProperty('--fp-h2', String((hue + 70) % 360));
    const art = h('div', { class: 'fp-cover-art' }, h('span', { class: 'fp-cover-emoji' }, window.NorthstarIcons ? window.NorthstarIcons.forPost(post) : ''));
    el.append(art);
    const show = (src) => {
      const u = httpUrl(src);
      if (!u || u.protocol !== 'https:') return;
      const img = h('img', { class: 'fp-cover-img', alt: '', draggable: false, referrerpolicy: 'no-referrer' });
      img.addEventListener('load', () => { el.classList.add('has-img'); });
      img.addEventListener('error', () => { img.remove(); el.classList.remove('has-img'); });
      img.src = u.href;
      art.after(img);
    };
    if (str(post.image)) show(post.image);
    else if (variant === 'hero' && ctx.api && ctx.api.feed && ctx.api.feed.image && ctx.agent) {
      Promise.resolve().then(() => ctx.api.feed.image(ctx.agent.id, post.id))
        .then((r) => { if (r && r.url) show(r.url); }).catch(() => {});
    }
    if (variant === 'hero') {
      el.append(h('div', { class: 'fp-cover-shade' }));
      if (str(post.label)) el.append(h('div', { class: 'fp-cover-label' }, str(post.label)));
    }
    return el;
  }

  function cover(ctx, post, variant) {
    const media = window.FeedMedia;
    if (media && typeof media.cover === 'function') {
      try {
        const el = media.cover(ctx, post, { variant });
        if (el instanceof HTMLElement) return el;
      } catch { /* fall through to the plain cover */ }
    }
    return plainCover(ctx, post, variant);
  }

  // ---- the page ----
  function render(ctx, post, opts) {
    const { h } = ctx;
    const { onBack, onVote, onSave, related, saveOnly } = opts || {};
    post = post || {};
    const page = { scrollTop: 0, lastFocus: null, focused: false, backAt: 0 };

    const back = (target) => {
      const now = Date.now();
      if (now - page.backAt < 300) return;          // the feed may also handle Esc: act once
      page.backAt = now;
      if (typeof onBack === 'function') onBack(target);
    };
    page.back = () => back();

    // -- voting: compact control in the top bar + full control lower down, kept in sync --
    const voteSlots = [];
    let busy = false;
    const paintVotes = () => {
      for (const slot of voteSlots) {
        for (const btn of slot.querySelectorAll('.fp-vote')) {
          const on = btn.dataset.vote === post.vote;
          btn.classList.toggle('on', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }
    };
    function voted(v) {
      post.vote = v === 'like' || v === 'dislike' ? v : '';
      paintVotes();
      if (typeof onVote === 'function') onVote(post.vote);
    }
    const cast = async (v) => {
      if (busy) return;
      const before = str(post.vote);
      busy = true;
      post.vote = before === v ? '' : v;            // optimistic; the main process decides
      paintVotes();
      try {
        const res = await ctx.api.feed.vote(ctx.agent.id, post.id, v);
        busy = false;
        voted(res && typeof res.vote === 'string' ? res.vote : post.vote);
      } catch (err) {
        busy = false;
        post.vote = before;
        paintVotes();
        if (ctx.toast) ctx.toast((err && err.message) || 'Could not save your vote.', true);
      }
    };
    const voteButtons = (full) => {
      const mk = (v, icon, text, title) => h('button', {
        class: `fp-vote fp-vote-${v}`, type: 'button', title, 'aria-label': title, 'data-vote': v, onclick: () => cast(v),
      }, h('span', { class: 'fp-vote-icon' }, icon), full ? h('span', null, text) : null);
      const slot = h('div', { class: `fp-votes${full ? ' full' : ''}` },
        mk('like', '', 'More like this', 'Like: show more like this'),
        mk('dislike', '', 'Less like this', 'Dislike: show less like this'));
      voteSlots.push(slot);
      return slot;
    };

    // FeedMedia's control when it exists (its instances keep each other in sync), else ours.
    const voteControl = (full) => {
      const media = window.FeedMedia;
      if (media && typeof media.actions === 'function') {
        try {
          const el = media.actions(ctx, post, { onVote: voted, onSave, saveOnly });
          if (el instanceof HTMLElement) return el;
        } catch { /* fall through to our own buttons */ }
      }
      return voteButtons(full);
    };

    // -- top bar --
    const source = str(post.source);
    const bar = h('div', { class: 'fp-bar' },
      h('button', { class: 'btn small fp-back', type: 'button', title: 'Back to the feed (Esc)', onclick: () => back() },
        h('span', { class: 'fp-back-arrow' }, '‹'), 'Back'),
      h('div', { class: 'fp-bar-source' }, source),
      h('div', { class: 'fp-bar-votes' }, voteControl(false)));

    // -- header --
    const kind = KINDS[str(post.kind)] ? str(post.kind) : '';
    const added = addedText(ctx, post);
    const meta = h('div', { class: 'fp-meta' },
      source ? h('span', { class: 'fp-meta-source' }, source) : null,
      kind ? h('span', { class: `fp-kind fp-kind-${kind}` }, KINDS[kind]) : null,
      added ? h('span', { class: 'fp-meta-date' }, added) : null,
      str(post.topic) ? h('span', { class: 'fp-tag' }, str(post.topic)) : null,
      str(post.niche) ? h('span', { class: 'fp-tag niche' }, str(post.niche)) : null);

    const cell = (k, v) => (v ? h('div', { class: 'fp-info-cell' }, h('div', { class: 'fp-info-k' }, k), h('div', { class: 'fp-info-v' }, v)) : null);
    const info = (str(post.when) || str(post.where))
      ? h('div', { class: 'fp-info' }, cell('When', str(post.when)), cell('Where', str(post.where))) : null;
    let deadline = null;
    if (str(post.deadline)) {
      const date = parseDeadline(post.deadline, post.date);
      const left = date ? daysLeft(date) : null;
      deadline = h('div', { class: `fp-deadline${left ? ` ${left.tone}` : ''}` },
        h('div', { class: 'fp-deadline-main' },
          h('div', { class: 'fp-info-k' }, 'Deadline'),
          h('div', { class: 'fp-info-v' }, str(post.deadline))),
        left ? h('div', { class: 'fp-deadline-left' }, left.text) : null);
    }

    // -- learn more --
    const main = httpUrl(post.url);
    const seen = new Set(main ? [main.href] : []);
    const links = [];
    for (const l of Array.isArray(post.links) ? post.links : []) {
      const u = l && httpUrl(l.url);
      if (!u || seen.has(u.href)) continue;
      seen.add(u.href);
      links.push({ u, title: str(l.title) || host(u) });
      if (links.length >= 5) break;
    }
    const official = kind === 'event' || kind === 'opportunity' || !source;
    const learn = (main || links.length) ? h('section', { class: 'fp-section' },
      h('h3', { class: 'fp-h' }, 'Learn more'),
      main ? h('a', { class: 'btn primary fp-primary', href: main.href, target: '_blank', rel: 'noopener noreferrer', title: main.href },
        h('span', { class: 'fp-primary-text' }, official ? 'Open official page' : `Read at ${source}`),
        h('span', { class: 'fp-primary-host' }, host(main), ' ↗')) : null,
      links.length ? h('div', { class: 'fp-links' }, links.map((l) => h('a', {
        class: 'fp-link', href: l.u.href, target: '_blank', rel: 'noopener noreferrer', title: l.u.href,
      }, h('span', { class: 'fp-link-title' }, l.title), h('span', { class: 'fp-link-host' }, host(l.u)), h('span', { class: 'fp-link-go' }, '↗')))) : null) : null;

    // -- vote block --
    const rateSlot = h('div', { class: 'fp-rate-slot' }, voteControl(true));
    const rate = h('section', { class: 'fp-section fp-rate' },
      h('div', { class: 'fp-rate-text' },
        h('h3', { class: 'fp-h' }, 'Tune your feed'),
        h('p', { class: 'fp-rate-hint' }, 'Liking favours this source, topic and niche in future feeds. Disliking shows less of them.')),
      rateSlot);

    // -- related --
    const rel = (Array.isArray(related) ? related : []).filter((p) => p && p.id !== post.id).slice(0, 4);
    const more = rel.length ? h('section', { class: 'fp-section' },
      h('h3', { class: 'fp-h' }, 'More like this'),
      h('div', { class: 'fp-related' }, rel.map((p) => h('button', { class: 'fp-rel', type: 'button', onclick: () => back(p) },
        h('span', { class: 'fp-rel-thumb' }, cover(ctx, p, 'thumb')),
        h('span', { class: 'fp-rel-text' },
          h('span', { class: 'fp-rel-title' }, str(p.title) || 'Untitled'),
          h('span', { class: 'fp-rel-sub' }, [str(p.source), KINDS[str(p.kind)]].filter(Boolean).join(' · '))),
        h('span', { class: 'fp-rel-go' }, '›'))))) : null;

    const body = str(post.body);
    const col = h('div', { class: 'fp-col fp-enter' },
      h('div', { class: 'fp-hero' }, cover(ctx, post, 'hero')),
      h('h1', { class: 'fp-title' }, str(post.title) || 'Untitled'),
      meta.childNodes.length ? meta : null,
      info, deadline,
      str(post.blurb) ? h('p', { class: 'fp-lead' }, str(post.blurb)) : null,
      body ? h('div', { class: 'md fp-body', html: ctx.md(body) }) : null,
      learn, rate, more);

    const root = h('div', { class: 'fp-root', tabindex: '-1', role: 'article', 'aria-label': str(post.title) || 'Post' }, bar, col);
    paintVotes();

    // The entrance plays once; the class is removed so re-attachment cannot replay it.
    const settle = () => col.classList.remove('fp-enter');
    col.addEventListener('animationend', (e) => { if (e.target === col) settle(); });
    setTimeout(settle, 600);

    root.addEventListener('scroll', () => {
      if (!root.isConnected) return;
      page.scrollTop = root.scrollTop;
      bar.classList.toggle('stuck', root.scrollTop > 8);
    }, { passive: true });
    root.addEventListener('focusin', (e) => { page.lastFocus = e.target; });
    root.addEventListener('focusout', (e) => {
      if (root.isConnected && !(e.relatedTarget && root.contains(e.relatedTarget))) page.lastFocus = null;
    });

    pages.set(root, page);
    if (!observer) {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    return root;
  }

  // ---- shared document-level plumbing ----
  const typing = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

  function onKey(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (typing(e.target)) return;
    if (document.querySelector('.ag-overlay')) return;     // an app dialog is open: Esc belongs to it
    const root = document.querySelector('.fp-root');
    const page = root && pages.get(root);
    if (!page || root.offsetParent === null) return;   // not shown
    page.back();
  }

  // Runs after DOM changes: restores scroll and focus when a page is attached again, and takes
  // the key listener off the document whenever no post page is in it.
  function sync() {
    const root = document.querySelector('.fp-root');
    const page = root && pages.get(root);
    if (!page) {
      if (keysOn) { document.removeEventListener('keydown', onKey); keysOn = false; }
      return;
    }
    if (!keysOn) { document.addEventListener('keydown', onKey); keysOn = true; }
    if (page.scrollTop > 0 && root.scrollTop === 0) root.scrollTop = page.scrollTop;
    const active = document.activeElement;
    if (!active || active === document.body) {
      if (!page.focused) { root.focus({ preventScroll: true }); page.lastFocus = root; }          // first show: keys scroll the post
      else if (page.lastFocus && page.lastFocus.isConnected) page.lastFocus.focus({ preventScroll: true });
    }
    page.focused = true;
  }

  window.FeedPost = { render };
})();
