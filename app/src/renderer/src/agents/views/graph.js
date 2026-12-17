// views/graph.js - registers window.PanelViews.graph: an interactive knowledge graph of a
// records panel (Obsidian / Graphify style). One node per record, one hub per group value,
// plus "concept" nodes for keywords shared by several records. Canvas + a small hand-written
// force simulation; no dependencies.
//
// app.js rebuilds the DOM often and calls the view function again each time, so everything
// (root element, simulation, pan/zoom, selection) lives in ctx.store and is reused.
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // Pure logic (also exported for node tests at the bottom)
  // -------------------------------------------------------------------------

  const STOPWORDS = new Set(('a about above after again all also am an and any are aren as at be because been before being ' +
    'below between both but by can cannot could did do does doing don down during each few for from further had has have ' +
    'having he her here hers him his how however i if in into is isn it its itself just let like likes liked me more most my ' +
    'no nor not now of off on once only onto or other our ours out over own same she should so some such than that the their ' +
    'them then there these they this those through to too under until up upon us very was we were what when where which ' +
    'while who whom why will with within without would you your yours yet via per etc eg ie ' +
    'want wants wanted prefer prefers preferred interested interest open possible possibly maybe around already anything ' +
    'something everything thing things new get gets got make makes made use uses used using give gives need needs ' +
    'one two three first second next last much many really still even ever never always often may might must shall ' +
    'user student students person people').split(/\s+/));

  function hashString(s) {
    let x = 2166136261;
    for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); }
    return x >>> 0;
  }

  function seeded(seed) {           // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // lowercase + light plural stripping
  function normalizeToken(word) {
    const w = word.toLowerCase();
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 4 && /(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
    return w;
  }

  // -> [{key, raw}] unique by key, in order of appearance
  function tokenize(text) {
    const out = [];
    const seen = new Set();
    const words = String(text == null ? '' : text).match(/[A-Za-z0-9À-ɏ][A-Za-z0-9À-ɏ'’]*/g) || [];
    for (let raw of words) {
      raw = raw.replace(/['’]s$/i, '').replace(/['’]/g, '');
      if (!raw || /^\d/.test(raw)) continue;                       // numbers, dates, "10am"
      const acronym = raw.length >= 2 && raw.length <= 5 && raw === raw.toUpperCase() && /[A-Z]/.test(raw);
      if (raw.length < 3 && !acronym) continue;
      if (STOPWORDS.has(raw.toLowerCase())) continue;
      const key = normalizeToken(raw);
      if (key.length < 2 || STOPWORDS.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, raw });
    }
    return out;
  }

  function truncate(text, max) {
    const s = String(text).replace(/\s+/g, ' ').trim();
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(' ');
    return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.(\-–]+$/, '') + '…';
  }

  function maxConceptsFor(n) {
    return Math.max(6, Math.min(36, Math.round(Math.sqrt(n) * 2.6)));
  }

  // records -> { nodes, links, groups }. Node ids are stable across rebuilds so positions can be kept.
  function buildGraph(records, opts) {
    opts = opts || {};
    const groupKey = opts.groupKey || null;
    const labelKey = opts.labelKey || null;
    const list = Array.isArray(records) ? records.filter((r) => r && typeof r === 'object') : [];
    const nodes = [];
    const links = [];
    const groups = [];
    const groupByName = new Map();
    const idCount = new Map();
    const recNodes = [];

    const labelOf = (r) => {
      let v = labelKey ? r[labelKey] : undefined;
      if (v == null || v === '') {
        v = Object.keys(r).map((k) => r[k]).find((x) => typeof x === 'string' && x.trim());
      }
      return v == null || v === '' ? '(untitled)' : String(v);
    };

    list.forEach((record, index) => {
      const raw = groupKey ? record[groupKey] : null;
      const group = groupKey ? (raw == null || raw === '' ? 'none' : String(raw)) : null;
      const text = labelOf(record);
      const n = (idCount.get(text) || 0) + 1;
      idCount.set(text, n);
      const node = { id: 'r:' + text + (n > 1 ? '#' + n : ''), type: 'record', label: text, group, record, index,
                     tokens: tokenize(text), concepts: [] };
      nodes.push(node);
      recNodes.push(node);
      if (group != null) {
        let g = groupByName.get(group);
        if (!g) {
          g = { name: group, count: 0, hub: { id: 'h:' + group, type: 'hub', label: group, group, members: [] } };
          groupByName.set(group, g);
          groups.push(g);
          nodes.push(g.hub);
        }
        g.count++;
        g.hub.members.push(node);
        links.push({ source: node, target: g.hub, kind: 'group' });
      }
    });

    // concepts: tokens shared by 2+ records, but not by "almost all" of them
    const n = recNodes.length;
    const byToken = new Map();
    for (const node of recNodes) {
      for (const t of node.tokens) {
        let e = byToken.get(t.key);
        if (!e) { e = { key: t.key, members: [], forms: new Map() }; byToken.set(t.key, e); }
        e.members.push(node);
        e.forms.set(t.raw, (e.forms.get(t.raw) || 0) + 1);
      }
    }
    const dfMax = n <= 3 ? n : Math.max(2, Math.floor(n * 0.5));
    const groupNames = new Set(groups.map((g) => normalizeToken(g.name)));
    const cands = [...byToken.values()].filter((e) => e.members.length >= 2 && e.members.length <= dfMax && !groupNames.has(e.key));

    // tokens that always occur together (same set of records) become one concept ("think cell case")
    const bySet = new Map();
    for (const e of cands) {
      const sig = e.members.map((m) => m.index).join(',');
      const prev = bySet.get(sig);
      if (prev) prev.parts.push(e); else bySet.set(sig, { members: e.members, parts: [e] });
    }
    const displayForm = (e) => {
      let best = null; let bestN = -1;
      for (const [form, c] of e.forms) {
        const score = c * 10 + (form === form.toUpperCase() ? 2 : form === form.toLowerCase() ? 1 : 0);   // ties: acronym, then lowercase
        if (score > bestN) { bestN = score; best = form; }
      }
      const singular = normalizeToken(best);
      return singular === best.toLowerCase() ? best : (best === best.toLowerCase() ? singular : best);
    };
    let concepts = [...bySet.values()].map((c) => {
      const order = c.members[0].tokens.map((t) => t.key);
      c.parts.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
      const shown = c.parts.slice(0, 4).map(displayForm);
      return { key: c.parts.map((p) => p.key).join('+'), label: shown.join(' ') + (c.parts.length > 4 ? ' …' : ''),
               members: c.members, weight: c.members.length + Math.min(c.parts.length - 1, 3) * 0.5,
               spread: new Set(c.members.map((m) => m.group)).size };
    });
    // most shared first; concepts bridging several groups are the interesting ones
    concepts.sort((a, b) => (b.weight + b.spread * 0.6) - (a.weight + a.spread * 0.6) || (a.key < b.key ? -1 : 1));
    const cap = opts.maxConcepts != null ? opts.maxConcepts : maxConceptsFor(n);
    concepts = concepts.slice(0, cap);

    for (const c of concepts) {
      const node = { id: 'c:' + c.key, type: 'concept', label: c.label, group: null, members: c.members };
      nodes.push(node);
      for (const m of c.members) {
        m.concepts.push(node);
        links.push({ source: m, target: node, kind: 'concept' });
      }
    }

    for (const node of nodes) { node.adj = new Set(); node.degree = 0; }
    for (const l of links) {
      l.source.adj.add(l.target); l.target.adj.add(l.source);
      l.source.degree++; l.target.degree++;
    }
    return { nodes, links, groups, recordCount: n, conceptCount: concepts.length };
  }

  // ----- force simulation (d3-force flavoured, O(n^2) repulsion: fine for a few hundred nodes) -----

  const CHARGE = { hub: 620, record: 150, concept: 230 };

  function nodeRadius(node, recordCount) {
    if (node.type === 'hub') return 9 + Math.min(9, Math.sqrt(node.members.length) * 1.5);
    if (node.type === 'concept') return 4 + Math.min(4, node.members.length * 0.45);
    return recordCount <= 40 ? 5.5 : 4.5;
  }

  function createSim() {
    return { nodes: [], links: [], alpha: 0, alphaTarget: 0, alphaMin: 0.004, alphaDecay: 0.03, velocityDecay: 0.58 };
  }

  // nodes/links should contain only the visible ("live") part of the graph
  function setSimData(sim, nodes, links) {
    sim.nodes = nodes;
    sim.links = links;
    const deg = new Map();
    for (const l of links) {
      deg.set(l.source, (deg.get(l.source) || 0) + 1);
      deg.set(l.target, (deg.get(l.target) || 0) + 1);
    }
    for (const node of nodes) node.simDeg = deg.get(node) || 0;
    for (const l of links) {
      const ds = l.source.simDeg; const dt = l.target.simDeg;
      if (l.kind === 'group') {
        l.dist = 44 + Math.sqrt(l.target.members.length) * 9;
        l.strength = 0.85 / Math.min(ds, dt);
      } else {
        l.dist = 62;
        l.strength = 0.45 / Math.min(ds, dt);
      }
      l.bias = ds / (ds + dt);
    }
  }

  function tickSim(sim) {
    const nodes = sim.nodes; const n = nodes.length;
    sim.alpha += (sim.alphaTarget - sim.alpha) * sim.alphaDecay;
    const alpha = sim.alpha;

    for (const l of sim.links) {
      const s = l.source; const t = l.target;
      let dx = t.x + t.vx - s.x - s.vx; let dy = t.y + t.vy - s.y - s.vy;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d < 1e-6) { dx = 0.01; dy = 0.01; d = 0.0141; }
      const f = (d - l.dist) / d * alpha * l.strength;
      dx *= f; dy *= f;
      t.vx -= dx * l.bias; t.vy -= dy * l.bias;
      s.vx += dx * (1 - l.bias); s.vy += dy * (1 - l.bias);
    }

    const far2 = 520 * 520;
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = b.x - a.x; let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > far2) continue;
        if (d2 < 1e-6) { dx = ((i * 7 + j * 13) % 11 - 5) * 0.02 + 0.01; dy = ((i * 5 + j * 3) % 7 - 3) * 0.02 + 0.01; d2 = dx * dx + dy * dy; }
        const min = a.r + b.r + 7;
        if (d2 < min * min) {                         // collision: push apart directly
          const d = Math.sqrt(d2);
          const push = (min - d) / d * 0.35;
          a.vx -= dx * push; a.vy -= dy * push; b.vx += dx * push; b.vy += dy * push;
        }
        const w = alpha / Math.max(d2, 60);
        a.vx -= dx * b.q * w; a.vy -= dy * b.q * w;
        b.vx += dx * a.q * w; b.vy += dy * a.q * w;
      }
    }

    const decay = 1 - sim.velocityDecay;
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      const g = (a.simDeg === 0 ? 0.18 : 0.09) * alpha;
      a.vx -= a.x * g; a.vy -= a.y * g;
      if (a.fx != null) { a.x = a.fx; a.y = a.fy; a.vx = 0; a.vy = 0; continue; }
      a.vx *= decay; a.vy *= decay;
      a.x += a.vx; a.y += a.vy;
    }
    return alpha;
  }

  function settleSim(sim, maxTicks) {
    let i = 0;
    for (; i < maxTicks && (sim.alpha > sim.alphaMin || sim.alphaTarget > 0); i++) tickSim(sim);
    return i;
  }

  // Give nodes without a position a deterministic starting point near where they belong.
  function placeNewNodes(graph) {
    const hubs = graph.groups.map((g) => g.hub);
    const ring = hubs.length > 1 ? 70 + hubs.length * 22 : 0;
    hubs.forEach((hub, i) => {
      if (hub.x != null) return;
      const ang = -Math.PI / 2 + (i / Math.max(1, hubs.length)) * Math.PI * 2;
      hub.x = Math.cos(ang) * ring; hub.y = Math.sin(ang) * ring; hub.vx = 0; hub.vy = 0;
    });
    const hubOf = new Map(graph.groups.map((g) => [g.name, g.hub]));
    for (const node of graph.nodes) {
      if (node.type !== 'record' || node.x != null) continue;
      const rnd = seeded(hashString(node.id));
      const hub = node.group != null ? hubOf.get(node.group) : null;
      const ang = rnd() * Math.PI * 2; const rad = 30 + rnd() * 50;
      node.x = (hub ? hub.x : 0) + Math.cos(ang) * rad; node.y = (hub ? hub.y : 0) + Math.sin(ang) * rad;
      node.vx = 0; node.vy = 0;
    }
    for (const node of graph.nodes) {
      if (node.type !== 'concept' || node.x != null) continue;
      const rnd = seeded(hashString(node.id));
      let x = 0; let y = 0;
      for (const m of node.members) { x += m.x; y += m.y; }
      node.x = x / node.members.length * 0.8 + (rnd() - 0.5) * 20;
      node.y = y / node.members.length * 0.8 + (rnd() - 0.5) * 20;
      node.vx = 0; node.vy = 0;
    }
  }

  // topmost visible node under a screen point; nodes need sx, sy, sr (screen position / radius)
  function hitTest(nodes, px, py, slop) {
    let best = null; let bestD = Infinity;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      const dx = px - node.sx; const dy = py - node.sy;
      const reach = node.sr + (slop == null ? 5 : slop);
      const d2 = dx * dx + dy * dy;
      if (d2 <= reach * reach && d2 < bestD) { best = node; bestD = d2; }
    }
    return best;
  }

  function recordsSignature(records) {
    try { return JSON.stringify(records || []); } catch (e) { return String(Math.random()); }
  }

  // -------------------------------------------------------------------------
  // Colours
  // -------------------------------------------------------------------------

  const C = {
    cyan: [124, 170, 220], lime: [112, 192, 144], violet: [168, 146, 216], amber: [224, 172, 94],
    magenta: [214, 124, 160], red: [218, 100, 90], blue: [100, 144, 204], yellow: [206, 186, 106],
    orange: [226, 109, 69], teal: [100, 182, 182], concept: [186, 186, 196],
  };
  const KNOWN_COLORS = {
    focus: C.orange, new: C.orange, request: C.amber, like: C.lime, interested: C.lime, dislike: C.red,
    not_interested: C.red, fact: C.violet, applied: C.violet, done: C.teal, none: [170, 180, 210],
  };
  const PALETTE = [C.cyan, C.lime, C.violet, C.amber, C.magenta, C.red, C.blue, C.yellow, C.orange, C.teal];

  function assignColors(groups) {
    const used = new Set();
    const out = new Map();
    for (const g of groups) {
      const c = KNOWN_COLORS[g.name.toLowerCase()];
      if (c && !used.has(c)) { out.set(g.name, c); used.add(c); }
    }
    for (const g of groups) {
      if (out.has(g.name)) continue;
      const c = PALETTE.find((p) => !used.has(p)) || PALETTE[hashString(g.name) % PALETTE.length];
      out.set(g.name, c); used.add(c);
    }
    return out;
  }

  // Light mode draws the same colours a shade deeper, and ink where dark mode has white.
  const isLight = () => document.documentElement.classList.contains('light');
  const rgba = (c, a) => { const k = isLight() ? 0.62 : 1; return `rgba(${c.map((v) => Math.round(v * k)).join(',')},${a})`; };
  const ink = (a) => (isLight() ? `rgba(16,16,19,${a})` : `rgba(255,255,255,${a})`);
  const paper = (a) => (isLight() ? `rgba(255,255,255,${a})` : `rgba(11,11,13,${a})`);

  // -------------------------------------------------------------------------
  // The view
  // -------------------------------------------------------------------------

  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const K_MIN = 0.12; const K_MAX = 4;

  function createView(ctx) {
    const h = ctx.h;
    const S = {
      ctx, sig: null, graph: null, sim: createSim(), live: [], liveLinks: [], colors: new Map(),
      hidden: new Set(), showConcepts: true, query: '', matches: null,
      view: { x: 0, y: 0, k: 1 }, anim: null, raf: 0, w: 0, h: 0, dpr: 1, needsFit: true,
      hover: null, selectedId: null, ptr: null, sprites: new Map(), fonts: null,
    };

    const canvas = h('canvas', { class: 'gv-canvas' });
    const g2 = canvas.getContext('2d');
    const search = h('input', { class: 'input gv-search', type: 'search', placeholder: 'Search graph', spellcheck: 'false',
                                'aria-label': 'Search graph' });
    const stats = h('span', { class: 'pill gv-stats' });
    const legend = h('div', { class: 'gv-legend' });
    const card = h('div', { class: 'gv-card', hidden: true });
    const empty = h('div', { class: 'empty gv-empty', hidden: true },
      h('div', { class: 'big' }, (window.NorthstarIcons ? window.NorthstarIcons.get('sparkle') : '')),
      h('div', null, 'Nothing to map yet.'),
      h('div', { class: 'gv-empty-sub' }, 'Records will appear here, linked by what they have in common.'));
    const hint = h('div', { class: 'gv-hint' }, 'Scroll to zoom · drag to pan · click a node');
    const controls = h('div', { class: 'gv-controls' },
      h('button', { class: 'btn small gv-icon', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => zoomBy(1 / 1.35) }, '−'),
      h('button', { class: 'btn small gv-icon', title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => zoomBy(1.35) }, '+'),
      h('button', { class: 'btn small', title: 'Zoom to fit everything', onclick: () => fit(true) }, 'Fit'),
      h('button', { class: 'btn small', title: 'Re-run the layout and reset the view', onclick: () => resetLayout() }, 'Reset'));
    const stage = h('div', { class: 'gv-stage' }, canvas,
      h('div', { class: 'gv-top' }, search, stats), hint, legend, controls, card, empty);
    const root = h('div', { class: 'gv-root', tabindex: '-1' }, stage);
    S.root = root;

    // ----- data -----

    function setRecords(records) {
      const view = S.ctx.view || {}; const panel = S.ctx.panel || {};
      const graph = buildGraph(records, { groupKey: view.groupKey || panel.filterKey || panel.badgeKey,
                                          labelKey: view.labelKey || panel.titleKey });
      const old = new Map();
      if (S.graph) for (const node of S.graph.nodes) old.set(node.id, node);
      const hadNodes = old.size > 0;
      for (const node of graph.nodes) {
        const prev = old.get(node.id);
        if (prev) { node.x = prev.x; node.y = prev.y; node.vx = prev.vx; node.vy = prev.vy; }
        node.r = nodeRadius(node, graph.recordCount);
        node.q = CHARGE[node.type];
        node.lw = null;
      }
      placeNewNodes(graph);
      S.graph = graph;
      S.colors = assignColors(graph.groups);
      for (const name of [...S.hidden]) if (!graph.groups.some((g) => g.name === name)) S.hidden.delete(name);
      S.hover = null;
      if (S.ptr && S.ptr.node) S.ptr = null;
      applyVisibility(false);
      if (!hadNodes) {
        S.sim.alpha = 1;
        settleSim(S.sim, 320);            // open on a settled layout instead of an explosion
        S.needsFit = true;
      } else {
        S.sim.alpha = Math.max(S.sim.alpha, 0.55);
        if (reducedMotion()) settleSim(S.sim, 320);
      }
      if (S.selectedId && !graph.nodes.some((node) => node.id === S.selectedId)) S.selectedId = null;
      updateMatches();
      renderLegend();
      renderCard();
      const none = graph.recordCount === 0;
      empty.hidden = !none;
      stage.classList.toggle('gv-is-empty', none);
    }

    function applyVisibility(reheat) {
      const graph = S.graph;
      for (const node of graph.nodes) if (node.type !== 'concept') node.hidden = node.group != null && S.hidden.has(node.group);
      for (const node of graph.nodes) {
        if (node.type !== 'concept') continue;
        node.hidden = !S.showConcepts || node.members.filter((m) => !m.hidden).length < 2;
      }
      // draw order: concepts, records, hubs (hubs on top, hit-tested first)
      const order = { concept: 0, record: 1, hub: 2 };
      S.live = graph.nodes.filter((node) => !node.hidden).sort((a, b) => order[a.type] - order[b.type]);
      S.liveLinks = graph.links.filter((l) => !l.source.hidden && !l.target.hidden);
      setSimData(S.sim, S.live, S.liveLinks);
      if (S.hover && S.hover.hidden) S.hover = null;
      if (reheat) {
        S.sim.alpha = Math.max(S.sim.alpha, 0.5);
        if (reducedMotion()) settleSim(S.sim, 320);
        updateMatches();
        kick();
      }
    }

    function updateMatches() {
      const q = S.query.trim().toLowerCase();
      if (!q || !S.graph) { S.matches = null; }
      else {
        S.matches = new Set();
        for (const node of S.live) {
          const hay = node.type === 'record' ? recordsSignature(node.record).toLowerCase() : node.label.toLowerCase();
          if (hay.includes(q)) S.matches.add(node);
        }
      }
      renderStats();
    }

    function renderStats() {
      const g = S.graph;
      if (!g) return;
      if (S.matches) {
        const n = [...S.matches].filter((node) => node.type === 'record').length;
        const other = S.matches.size - n;
        stats.textContent = `${n} match${n === 1 ? '' : 'es'}${other ? ` + ${other} hub${other === 1 ? '' : 's'}/concepts` : ''}`;
      } else {
        const shown = S.live.filter((node) => node.type === 'record').length;
        const concepts = S.live.filter((node) => node.type === 'concept').length;
        stats.textContent = `${shown === g.recordCount ? shown : `${shown}/${g.recordCount}`} record${g.recordCount === 1 ? '' : 's'}${concepts ? ` · ${concepts} concept${concepts === 1 ? '' : 's'}` : ''} · ${S.liveLinks.length} link${S.liveLinks.length === 1 ? '' : 's'}`;
      }
      stats.classList.toggle('gv-on', !!S.matches);
    }

    // ----- legend (doubles as group filter) -----

    function renderLegend() {
      const g = S.graph; const label = S.ctx.label;
      const chips = g.groups.map((group) => {
        const c = S.colors.get(group.name);
        const off = S.hidden.has(group.name);
        const dot = h('span', { class: 'gv-dot' });
        dot.style.background = rgba(c, 1);
        
        return h('button', {
          class: `chip gv-chip${off ? ' gv-off' : ''}`, 'aria-pressed': off ? 'false' : 'true',
          title: `${off ? 'Show' : 'Hide'} ${label(group.name)}`,
          onclick: () => { if (S.hidden.has(group.name)) S.hidden.delete(group.name); else S.hidden.add(group.name); afterFilter(); },
        }, dot, label(group.name), h('span', { class: 'gv-n' }, String(group.count)));
      });
      if (g.conceptCount) {
        chips.push(h('button', {
          class: `chip gv-chip gv-chip-concept${S.showConcepts ? '' : ' gv-off'}`, 'aria-pressed': S.showConcepts ? 'true' : 'false',
          title: `${S.showConcepts ? 'Hide' : 'Show'} shared keywords`,
          onclick: () => { S.showConcepts = !S.showConcepts; afterFilter(); },
        }, h('span', { class: 'gv-dot gv-diamond' }), 'Concepts', h('span', { class: 'gv-n' }, String(g.conceptCount))));
      }
      legend.replaceChildren(...chips);
    }

    function afterFilter() {
      applyVisibility(true);
      const sel = selected();
      if (sel && sel.hidden) S.selectedId = null;
      renderLegend();
      renderCard();
      draw();
    }

    // ----- detail card -----

    let cardBody = null;
    const selected = () => (S.selectedId && S.graph ? S.graph.nodes.find((node) => node.id === S.selectedId) : null) || null;

    function select(node, center) {
      S.selectedId = node ? node.id : null;
      renderCard();
      if (node && center) focusNode(node);
      kick(); draw();
    }

    function badgeFor(group) {
      const b = h('span', { class: 'badge gv-badge' }, S.ctx.label(group));
      const c = S.colors.get(group);
      if (c) { b.style.color = rgba(c, 1); b.style.borderColor = rgba(c, 0.45); b.style.background = rgba(c, 0.1); }
      return b;
    }

    function recordRow(node) {
      const dot = h('span', { class: 'gv-dot' });
      const c = S.colors.get(node.group) || C.concept;
      dot.style.background = rgba(c, 1); 
      return h('button', { class: 'gv-row', title: node.label, onclick: () => select(node, true) }, dot, h('span', null, truncate(node.label, 90)));
    }

    function renderCard() {
      const node = selected();
      card.hidden = !node;
      stage.classList.toggle('gv-has-card', !!node);
      if (!node) { cardBody = null; card.replaceChildren(); return; }
      const label = S.ctx.label; const panel = S.ctx.panel || {};
      const close = h('button', { class: 'btn ghost small gv-icon gv-close', title: 'Close', 'aria-label': 'Close', onclick: () => select(null) }, '✕');
      const body = [];
      let footer = null;

      if (node.type === 'record') {
        const r = node.record;
        const link = panel.linkKey && /^https?:\/\//i.test(r[panel.linkKey] || '') ? r[panel.linkKey] : null;
        body.push(h('div', { class: 'gv-card-head' }, node.group != null ? badgeFor(node.group) : h('span', { class: 'badge' }, 'Record'), h('span', { class: 'gv-grow' }), close));
        body.push(h('div', { class: 'gv-card-text' }, link ? h('a', { href: link }, node.label) : node.label));
        const labelKey = (S.ctx.view && S.ctx.view.labelKey) || panel.titleKey;
        const groupKey = (S.ctx.view && S.ctx.view.groupKey) || panel.filterKey || panel.badgeKey;
        let fields = (panel.fields || []).filter((f) => r[f] !== undefined && r[f] !== '' && r[f] !== null);
        if (!(panel.fields || []).length) {
          fields = Object.keys(r).filter((k) => k !== labelKey && k !== groupKey && k !== panel.linkKey &&
            ['string', 'number', 'boolean'].includes(typeof r[k]) && r[k] !== '').slice(0, 6);
        }
        if (fields.length) body.push(h('dl', { class: 'fields gv-fields' }, fields.map((f) => [h('dt', null, label(f)), h('dd', null, String(r[f]))])));
        const concepts = node.concepts.filter((c) => !c.hidden);
        if (concepts.length) {
          body.push(h('div', { class: 'gv-sub' }, 'Concepts'));
          body.push(h('div', { class: 'gv-chips' }, concepts.map((c) =>
            h('button', { class: 'chip gv-concept', title: `Shared by ${c.members.length} records`, onclick: () => select(c, true) }, c.label))));
          const related = [];
          for (const c of concepts) for (const m of c.members) if (m !== node && !m.hidden && !related.includes(m)) related.push(m);
          if (related.length) {
            body.push(h('div', { class: 'gv-sub' }, 'Related'));
            body.push(h('div', { class: 'gv-rows' }, related.slice(0, 6).map(recordRow),
              related.length > 6 ? h('div', { class: 'gv-more' }, `+ ${related.length - 6} more`) : null));
          }
        }
        const actions = panel.recordActions || [];
        if (actions.length) footer = h('div', { class: 'record-actions gv-actions' }, actions.map((action, index) => actionButton(action, index, node)));
      } else {
        const members = node.members.filter((m) => !m.hidden);
        const isHub = node.type === 'hub';
        body.push(h('div', { class: 'gv-card-head' },
          isHub ? badgeFor(node.group) : h('span', { class: 'badge gv-badge-concept' }, 'Concept'), h('span', { class: 'gv-grow' }), close));
        body.push(h('div', { class: 'gv-card-title' }, isHub ? label(node.label) : node.label));
        body.push(h('div', { class: 'gv-sub' }, isHub ? `${members.length} record${members.length === 1 ? '' : 's'}` : `Shared by ${members.length} records`));
        body.push(h('div', { class: 'gv-rows' }, members.slice(0, 40).map(recordRow),
          members.length > 40 ? h('div', { class: 'gv-more' }, `+ ${members.length - 40} more`) : null));
      }
      cardBody = h('div', { class: 'gv-card-body' }, body);
      card.replaceChildren(cardBody, ...(footer ? [footer] : []));
    }

    function actionButton(action, index, node) {
      let armTimer = 0;
      const btn = h('button', {
        class: `btn small${action.confirm ? ' danger' : ''}`,
        onclick: async () => {
          if (action.confirm && !btn.dataset.armed) {
            btn.dataset.armed = '1'; btn.textContent = 'Click again to confirm'; btn.classList.add('gv-armed');
            armTimer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = action.label; btn.classList.remove('gv-armed'); }, 4000);
            return;
          }
          clearTimeout(armTimer);
          const c = S.ctx;
          for (const b of card.querySelectorAll('.gv-actions .btn')) b.disabled = true;
          btn.textContent = `${action.label}…`;
          const res = await c.attempt(() => c.api.recordAction(c.agent.id, c.panel.id, index, node.record));
          if (res) c.toast(res.ok ? (res.reply || 'Done') : (res.error || 'Failed'), !res.ok);
          // re-enable in case nothing changed on disk (a reload rebuilds the card only when the data changed)
          for (const b of card.querySelectorAll('.gv-actions .btn')) b.disabled = false;
          delete btn.dataset.armed; btn.classList.remove('gv-armed'); btn.textContent = action.label;
          await S.ctx.reload();
        },
      }, action.label);
      return btn;
    }

    // ----- view transform -----

    const toWorld = (sx, sy) => ({ x: (sx - S.view.x) / S.view.k, y: (sy - S.view.y) / S.view.k });

    function setView(target, animate) {
      if (animate && !reducedMotion() && S.w) {
        S.anim = { from: { ...S.view }, to: target, t0: performance.now(), dur: 320 };
        kick();
      } else {
        S.anim = null; S.view = { ...target }; draw();
      }
    }

    function fitTarget(nodes) {
      if (!S.w || !S.h || !nodes.length) return null;
      let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
      for (const node of nodes) {
        x0 = Math.min(x0, node.x - node.r); x1 = Math.max(x1, node.x + node.r);
        y0 = Math.min(y0, node.y - node.r); y1 = Math.max(y1, node.y + node.r);
      }
      const pad = { l: 56, r: (selected() && S.w > 640 ? 330 : 56), t: 70, b: 74 };
      const aw = Math.max(80, S.w - pad.l - pad.r); const ah = Math.max(80, S.h - pad.t - pad.b);
      const k = clamp(Math.min(aw / Math.max(x1 - x0, 1), ah / Math.max(y1 - y0, 1)), K_MIN, 1.7);
      return { k, x: pad.l + aw / 2 - (x0 + x1) / 2 * k, y: pad.t + ah / 2 - (y0 + y1) / 2 * k };
    }

    function fit(animate, nodes) {
      const t = fitTarget(nodes && nodes.length ? nodes : S.live);
      if (t) { S.needsFit = false; setView(t, animate); }
    }

    function zoomAt(sx, sy, factor, animate) {
      const v = S.anim ? S.anim.to : S.view;
      const k = clamp(v.k * factor, K_MIN, K_MAX);
      const t = { k, x: sx - (sx - v.x) * k / v.k, y: sy - (sy - v.y) * k / v.k };
      setView(t, animate);
    }

    function zoomBy(factor) {
      const right = selected() && S.w > 640 ? 310 : 0;
      zoomAt((S.w - right) / 2, S.h / 2, factor, true);
    }

    function focusNode(node) {
      const right = selected() && S.w > 640 ? 310 : 0;
      const k = Math.max(S.view.k, 1);
      setView({ k, x: (S.w - right) / 2 - node.x * k, y: S.h / 2 - node.y * k }, true);
    }

    function resetLayout() {
      for (const node of S.graph.nodes) { node.x = null; node.y = null; delete node.fx; delete node.fy; }
      placeNewNodes(S.graph);
      S.sim.alpha = 1; S.sim.alphaTarget = 0;
      settleSim(S.sim, 320);
      fit(true);
      kick();
    }

    // ----- drawing -----

    function sprite(color) {
      const key = `${color.join(',')}${isLight()}`;
      let s = S.sprites.get(key);
      if (!s) {
        s = document.createElement('canvas');
        s.width = s.height = 96;
        const c = s.getContext('2d');
        const grad = c.createRadialGradient(48, 48, 0, 48, 48, 48);
        grad.addColorStop(0, rgba(color, 0.8));
        grad.addColorStop(0.2, rgba(color, 0.42));
        grad.addColorStop(0.5, rgba(color, 0.12));
        grad.addColorStop(1, rgba(color, 0));
        c.fillStyle = grad;
        c.fillRect(0, 0, 96, 96);
        S.sprites.set(key, s);
      }
      return s;
    }

    function fonts() {
      if (!S.fonts && root.isConnected) {
        const cs = getComputedStyle(root);
        const round = (cs.getPropertyValue('--round') || '').trim() || '-apple-system, BlinkMacSystemFont, sans-serif';
        const mono = (cs.getPropertyValue('--mono') || '').trim() || 'ui-monospace, Menlo, monospace';
        S.fonts = { hub: `600 10.5px ${mono}`, record: `500 11px ${round}`, concept: `500 10.5px ${round}`, strong: `600 11.5px ${round}` };
      }
      return S.fonts || { hub: '600 10.5px monospace', record: '500 11px sans-serif', concept: '500 10.5px sans-serif', strong: '600 11.5px sans-serif' };
    }

    function resize() {
      if (!root.isConnected) return false;
      const rect = stage.getBoundingClientRect();
      const w = Math.round(rect.width); const hgt = Math.round(rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      if (!w || !hgt) return false;
      if (w === S.w && hgt === S.h && dpr === S.dpr) return false;
      // keep the same world point in the middle of the viewport
      if (S.w && S.h && !S.needsFit) { S.view.x += (w - S.w) / 2; S.view.y += (hgt - S.h) / 2; }
      S.w = w; S.h = hgt; S.dpr = dpr;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr);
      return true;
    }

    function draw() {
      if (!S.w || !S.graph) return;
      const F = fonts();
      const { x: tx, y: ty, k } = S.view;
      const dpr = S.dpr;
      g2.setTransform(dpr, 0, 0, dpr, 0, 0);
      g2.clearRect(0, 0, S.w, S.h);
      const live = S.live;
      if (!live.length) return;

      const rk = Math.pow(clamp(k, 0.3, 2.4), 0.75);       // nodes grow slower than the zoom
      for (const node of live) { node.sx = node.x * k + tx; node.sy = node.y * k + ty; node.sr = Math.max(node.r * rk, 2); }

      const sel = selected();
      const hov = S.hover && !S.hover.hidden ? S.hover : null;
      const focus = hov || (sel && !sel.hidden ? sel : null);
      const strong = !!hov;
      const matches = S.matches;
      const lit = (node) => !focus || node === focus || focus.adj.has(node);
      for (const node of live) {
        let a = 1;
        if (focus && !lit(node)) a = strong ? 0.1 : 0.32;
        if (matches && !matches.has(node) && node !== focus) a = Math.min(a, 0.13);
        node.a = a;
      }

      // edges, batched by style
      g2.lineCap = 'round';
      const buckets = new Map();
      for (const l of S.liveLinks) {
        const s = l.source; const t = l.target;
        if ((s.sx < -20 && t.sx < -20) || (s.sx > S.w + 20 && t.sx > S.w + 20) || (s.sy < -20 && t.sy < -20) || (s.sy > S.h + 20 && t.sy > S.h + 20)) continue;
        const hot = !!focus && (s === focus || t === focus);
        const color = l.kind === 'group' ? (S.colors.get(s.group) || C.concept) : C.concept;
        const base = l.kind === 'group' ? 0.34 : 0.24;
        const alpha = hot ? 0.85 : base * Math.min(s.a, t.a) * (focus ? 0.75 : 1);
        const key = `${color.join(',')}|${hot ? 'h' : alpha.toFixed(3)}`;
        let b = buckets.get(key);
        if (!b) { b = { color, alpha, hot, segs: [] }; buckets.set(key, b); }
        b.segs.push(s.sx, s.sy, t.sx, t.sy);
      }
      for (const pass of [false, true]) {
        for (const b of buckets.values()) {
          if (b.hot !== pass) continue;
          g2.beginPath();
          for (let i = 0; i < b.segs.length; i += 4) { g2.moveTo(b.segs[i], b.segs[i + 1]); g2.lineTo(b.segs[i + 2], b.segs[i + 3]); }
          g2.strokeStyle = rgba(b.color, b.alpha);
          g2.lineWidth = b.hot ? 1.5 : 1;
          
          g2.stroke();
          g2.shadowBlur = 0;
        }
      }

      // glows (additive)
      g2.globalCompositeOperation = 'lighter';
      if (!isLight()) for (const node of live) {
        if (node.sx < -60 || node.sx > S.w + 60 || node.sy < -60 || node.sy > S.h + 60) continue;
        const color = node.type === 'concept' ? C.concept : (S.colors.get(node.group) || C.concept);
        const boost = node === focus ? 1.5 : 1;
        const size = node.sr * (node.type === 'hub' ? 6 : node.type === 'concept' ? 4.6 : 7) * boost;
        g2.globalAlpha = node.a * (node.type === 'concept' ? 0.15 : 0.35);
        g2.drawImage(sprite(color), node.sx - size / 2, node.sy - size / 2, size, size);
      }
      g2.globalCompositeOperation = 'source-over';

      // cores
      for (const node of live) {
        if (node.sx < -30 || node.sx > S.w + 30 || node.sy < -30 || node.sy > S.h + 30) continue;
        const x = node.sx; const y = node.sy; const r = node.sr;
        g2.globalAlpha = node.a;
        if (node.type === 'concept') {
          g2.beginPath();
          g2.moveTo(x, y - r); g2.lineTo(x + r, y); g2.lineTo(x, y + r); g2.lineTo(x - r, y); g2.closePath();
          g2.fillStyle = paper(0.95); g2.fill();
          g2.strokeStyle = rgba(C.concept, 0.9); g2.lineWidth = 1.2; g2.stroke();
        } else {
          const color = S.colors.get(node.group) || C.concept;
          if (node.type === 'hub') {
            g2.beginPath(); g2.arc(x, y, r, 0, Math.PI * 2);
            g2.fillStyle = paper(0.9); g2.fill();
            g2.fillStyle = rgba(color, 0.3); g2.fill();
            g2.strokeStyle = rgba(color, 0.95); g2.lineWidth = 1.6; g2.stroke();
            g2.beginPath(); g2.arc(x, y, r * 0.42, 0, Math.PI * 2);
            g2.fillStyle = rgba(color, 1); g2.fill();
            g2.beginPath(); g2.arc(x, y, r * 0.18, 0, Math.PI * 2);
            g2.fillStyle = ink(0.9); g2.fill();
          } else {
            g2.beginPath(); g2.arc(x, y, r, 0, Math.PI * 2);
            g2.fillStyle = rgba(color, 1); g2.fill();
            g2.beginPath(); g2.arc(x, y, r * 0.42, 0, Math.PI * 2);
            g2.fillStyle = paper(0.85); g2.fill();
          }
        }
        if (matches && matches.has(node)) {
          g2.beginPath(); g2.arc(x, y, r + 4.5, 0, Math.PI * 2);
          g2.strokeStyle = ink(0.9); g2.lineWidth = 1.2; g2.stroke();
        }
        if (node === sel) {
          g2.globalAlpha = 1;
          g2.beginPath(); g2.arc(x, y, r + 6, 0, Math.PI * 2);
          g2.strokeStyle = ink(0.95); g2.lineWidth = 1.6;
          g2.stroke(); g2.shadowBlur = 0;
        }
      }
      g2.globalAlpha = 1;

      drawLabels(F, focus, sel, hov, k);
    }

    function drawLabels(F, focus, sel, hov, k) {
      const graph = S.graph;
      const label = S.ctx.label;
      const few = graph.recordCount <= 14;
      const showRecords = few || k >= 1.25;
      const allConcepts = k >= 0.62 || graph.conceptCount <= 10;
      const topConcepts = allConcepts ? null : new Set(S.live.filter((node) => node.type === 'concept')
        .sort((a, b) => b.members.length - a.members.length).slice(0, 10));
      const cands = [];
      for (const node of S.live) {
        if (node.sx < -80 || node.sx > S.w + 80 || node.sy < -30 || node.sy > S.h + 30) continue;
        let pri = -1;
        const near = focus && (node === focus || focus.adj.has(node));
        if (node === hov) pri = 100;
        else if (node === sel) pri = 90;
        else if (node.type === 'hub') pri = 80;
        else if (near) pri = 70;
        else if (S.matches && S.matches.has(node)) pri = 60;
        else if (node.type === 'concept' && (allConcepts || topConcepts.has(node))) pri = 40 + Math.min(9, node.members.length);
        else if (node.type === 'record' && showRecords) pri = 20;
        if (pri < 0) continue;
        if (node.a < 0.5 && node !== hov) continue;                // dimmed nodes stay quiet
        cands.push({ node, pri });
      }
      cands.sort((a, b) => b.pri - a.pri);
      const placed = [];
      // keep labels off the hubs themselves
      for (const node of S.live) if (node.type === 'hub') placed.push([node.sx - node.sr, node.sy - node.sr, node.sx + node.sr, node.sy + node.sr]);
      g2.textBaseline = 'middle';
      g2.lineJoin = 'round';
      let budget = 140;
      for (const { node, pri } of cands) {
        if (budget-- <= 0) break;
        const big = node === hov || node === sel;
        let text; let font; let color;
        if (node.type === 'hub') {
          text = `${label(node.label).toUpperCase()}  ${node.members.length}`; font = F.hub;
          color = rgba(S.colors.get(node.group) || C.concept, 1);
        } else if (node.type === 'concept') {
          text = node.label; font = big ? F.strong : F.concept; color = big ? ink(1) : ink(0.72);
        } else {
          text = truncate(node.label, big ? 64 : (pri >= 60 ? 40 : 30)); font = big ? F.strong : F.record;
          color = big ? ink(1) : ink(0.84);
        }
        g2.font = font;
        if ('letterSpacing' in g2) g2.letterSpacing = node.type === 'hub' ? '1.2px' : '0px';
        const cacheKey = font + text;
        if (!node.lw || node.lw.key !== cacheKey) node.lw = { key: cacheKey, w: g2.measureText(text).width };
        const w = node.lw.w;
        let cx = node.sx; const cy = node.sy + node.sr + 11;
        if (big) cx = clamp(cx, w / 2 + 12, Math.max(w / 2 + 12, S.w - w / 2 - 12));
        const rect = [cx - w / 2 - 5, cy - 8, cx + w / 2 + 5, cy + 8];
        if (pri < 90) {
          let clash = false;
          for (const p of placed) { if (rect[0] < p[2] && rect[2] > p[0] && rect[1] < p[3] && rect[3] > p[1]) { clash = true; break; } }
          if (clash) continue;
        }
        placed.push(rect);
        if (big) {
          g2.fillStyle = paper(0.94);
          g2.strokeStyle = ink(0.2); g2.lineWidth = 1;
          g2.beginPath();
          if (g2.roundRect) g2.roundRect(rect[0] - 3, rect[1] - 2, rect[2] - rect[0] + 6, 20, 10); else g2.rect(rect[0] - 3, rect[1] - 2, rect[2] - rect[0] + 6, 20);
          g2.fill(); g2.stroke();
        } else if (node.type === 'hub') {
          g2.fillStyle = paper(0.7);
          g2.beginPath();
          if (g2.roundRect) g2.roundRect(rect[0] - 2, rect[1], rect[2] - rect[0] + 4, 16, 8); else g2.rect(rect[0] - 2, rect[1], rect[2] - rect[0] + 4, 16);
          g2.fill();
        } else {
          g2.strokeStyle = paper(0.85); g2.lineWidth = 3.5;
          g2.strokeText(text, cx - w / 2, cy);
        }
        g2.fillStyle = color;
        g2.fillText(text, cx - w / 2, cy);
      }
      if ('letterSpacing' in g2) g2.letterSpacing = '0px';
    }

    // ----- animation loop: only runs while something is moving and the view is attached -----

    function frame(now) {
      S.raf = 0;
      if (!root.isConnected) return;                 // detached: stop; onAttach() resumes
      let again = false;
      if (S.anim) {
        const t = clamp((now - S.anim.t0) / S.anim.dur, 0, 1);
        const e = 1 - Math.pow(1 - t, 3);
        const a = S.anim.from; const b = S.anim.to;
        const kk = a.k * Math.pow(b.k / a.k, e);       // zoom interpolates geometrically
        S.view = { k: kk, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
        if (t >= 1) { S.view = { ...b }; S.anim = null; } else again = true;
      }
      if (S.sim.alpha > S.sim.alphaMin || S.sim.alphaTarget > 0) {
        tickSim(S.sim);
        again = true;
      }
      draw();
      if (again) S.raf = requestAnimationFrame(frame);
    }

    function kick() {
      if (!S.raf && root.isConnected) S.raf = requestAnimationFrame(frame);
    }

    // Called (from a microtask) after app.js has put the root back into the document.
    function onAttach() {
      if (!root.isConnected) return;
      const resized = resize();
      if (S.needsFit && S.w) fit(false);
      if (resized || !S.drawn) { draw(); S.drawn = true; }
      kick();
    }

    // ----- pointer / wheel / keys -----

    function localPoint(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !S.graph) return;
      const p = localPoint(e);
      const node = hitTest(S.live, p.x, p.y);
      S.ptr = { id: e.pointerId, x0: p.x, y0: p.y, lx: p.x, ly: p.y, node, moved: false };
      S.anim = null;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (node) {
        const w = toWorld(p.x, p.y);
        S.ptr.ox = node.x - w.x; S.ptr.oy = node.y - w.y;
      }
      canvas.classList.add('gv-grabbing');
    });

    canvas.addEventListener('pointermove', (e) => {
      const p = localPoint(e);
      const ptr = S.ptr;
      if (ptr && ptr.id === e.pointerId) {
        if (!ptr.moved && Math.hypot(p.x - ptr.x0, p.y - ptr.y0) > 3) ptr.moved = true;
        if (ptr.moved) {
          if (ptr.node) {
            const w = toWorld(p.x, p.y);
            ptr.node.fx = w.x + ptr.ox; ptr.node.fy = w.y + ptr.oy;
            ptr.node.x = ptr.node.fx; ptr.node.y = ptr.node.fy;
            S.sim.alphaTarget = 0.22;
            S.hover = ptr.node;
            kick();
          } else {
            S.view.x += p.x - ptr.lx; S.view.y += p.y - ptr.ly;
            draw();
          }
        }
        ptr.lx = p.x; ptr.ly = p.y;
        return;
      }
      const node = hitTest(S.live, p.x, p.y);
      if (node !== S.hover) {
        S.hover = node;
        canvas.classList.toggle('gv-pointing', !!node);
        draw();
      }
    });

    function endPointer(e, cancelled) {
      const ptr = S.ptr;
      if (!ptr || ptr.id !== e.pointerId) return;
      S.ptr = null;
      canvas.classList.remove('gv-grabbing');
      if (ptr.node) { delete ptr.node.fx; delete ptr.node.fy; }
      S.sim.alphaTarget = 0;
      if (!ptr.moved && !cancelled) select(ptr.node || null);
      kick();
    }
    canvas.addEventListener('pointerup', (e) => endPointer(e, false));
    canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
    canvas.addEventListener('pointerleave', () => {
      if (S.ptr) return;
      if (S.hover) { S.hover = null; canvas.classList.remove('gv-pointing'); draw(); }
    });
    canvas.addEventListener('dblclick', (e) => {
      const p = localPoint(e);
      if (!hitTest(S.live, p.x, p.y)) fit(true);
    });
    canvas.addEventListener('wheel', (e) => {
      if (!S.graph || !S.live.length) return;
      e.preventDefault();
      const p = localPoint(e);
      const unit = e.deltaMode === 1 ? 16 : 1;
      const dy = clamp(e.deltaY * unit, -240, 240);
      zoomAt(p.x, p.y, Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0022)), false);   // ctrlKey = trackpad pinch
    }, { passive: false });

    search.addEventListener('input', () => { S.query = search.value; updateMatches(); draw(); });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && S.matches && S.matches.size) {
        e.preventDefault();
        const hits = [...S.matches];
        if (hits.length === 1) select(hits[0], true); else fit(true, hits);
      }
    });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (S.query) { search.value = ''; S.query = ''; updateMatches(); draw(); e.stopPropagation(); }
      else if (S.selectedId) { select(null); e.stopPropagation(); }
    });

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        if (!root.isConnected) return;
        if (resize()) { if (S.needsFit) fit(false); draw(); }
      }).observe(stage);
    }

    // ----- called on every app render -----

    S.update = function (ctx2) {
      S.ctx = ctx2;
      const records = Array.isArray(ctx2.records) ? ctx2.records : [];
      if (records !== S.lastRecords || S.sig == null) {
        const sig = recordsSignature(records);
        if (sig !== S.sig) { S.sig = sig; setRecords(records); S.drawn = false; }
        S.lastRecords = records;
      }
      // app.js is about to move the root into a freshly built DOM: keep focus / scroll across the move
      const active = document.activeElement;
      const hadFocus = active && root.contains(active) ? active : null;
      const range = hadFocus === search ? [search.selectionStart, search.selectionEnd] : null;
      const scroll = cardBody ? cardBody.scrollTop : 0;
      Promise.resolve().then(() => {
        if (!root.isConnected) return;
        if (hadFocus && document.activeElement !== hadFocus && root.contains(hadFocus)) {
          try { hadFocus.focus({ preventScroll: true }); if (range) search.setSelectionRange(range[0], range[1]); } catch (err) { /* ignore */ }
        }
        if (scroll && cardBody) cardBody.scrollTop = scroll;
        onAttach();
      });
      return root;
    };

    return S;
  }

  if (typeof window !== 'undefined') {
    window.PanelViews = window.PanelViews || {};
    window.PanelViews.graph = function (ctx) {
      const store = ctx.store || {};
      if (!store.gv) store.gv = createView(ctx);
      return store.gv.update(ctx);
    };
  }

  if (typeof module === 'object' && module && module.exports) {
    module.exports = { tokenize, normalizeToken, buildGraph, createSim, setSimData, tickSim, settleSim, placeNewNodes,
                       hitTest, recordsSignature, assignColors, truncate, nodeRadius, CHARGE };
  }
})();
