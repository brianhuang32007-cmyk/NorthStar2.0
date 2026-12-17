// agents/page.js - the Agents tab: a list of agents and, for the chosen one, the same six tabs for every agent:
// Feed, Chat, Run, Briefings, Saved, Memory. Plain DOM, pulled from Orbit's app.js (its Solar System) and drawn in
// Northstar's look (css/). The bigger views live in views/ and register themselves on window.PanelViews.
(function () {
  'use strict';

  const TABS = [['feed', 'Feed'], ['chat', 'Chat'], ['run', 'Run'], ['briefings', 'Briefings'], ['saved', 'Saved'], ['memory', 'Memory']];
  const BUILT = 'built';                 // the list's last entry: agents made in Northstar from one sentence
  const PLACE_KEY = 'northstar.agents.place';
  const LOG_LINES = 5;                   // progress lines shown while an agent is answering

  let h; let toast; let api; let md; let openLink; let openSettings; let showBuilt;
  let root = null;

  const state = {
    agents: null,              // null = loading
    agentId: null,
    tab: 'feed',
    runs: new Map(),           // runId -> run
    openRuns: new Set(),       // expanded run cards
    chats: {},                 // agentId -> messages
    drafts: {},                // agentId -> composer text
    panels: {},                // `${agentId}:${panelId}` -> data
    panelView: {},             // `${agentId}:${panelId}` -> selected view id
    mdRecords: {},             // `${agentId}:${panelId}` -> {records, signature} read from the .md files
    viewStores: {},            // `${agentId}:${panelId}:${viewId}` -> object a view keeps its own state in
    filters: {},               // `${agentId}:${panelId}` -> {value, query}
    ai: null,                  // the AI accounts (src/main/ai): {active, accounts}
    usage: null,               // {week: {percent, resetsAt}, session, checked}
    usageBusy: false,
    dialog: null,              // 'usage' | 'schedule'
    scheduleDraft: [],
    models: {},                // agentId -> {model}
    schedules: {},             // agentId -> {enabled, times}
    unread: {},                // agentId -> number of messages not yet seen
    saved: {},                 // `${agentId}|${url}` -> true, kept while the app runs
  };

  // ---------- helpers ----------
  const icon = (name) => window.NorthstarIcons.get(name) || window.NorthstarIcons.get('sparkle');
  function ago(ts) {
    if (!ts) return '';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function duration(run) {
    const s = Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  }
  function prettyLine(text) {
    const t = text.trim();
    let m;
    if ((m = t.match(/^\[WebSearch\]\s*(.*)$/))) return `Searching: ${m[1]}`;
    if ((m = t.match(/^\[WebFetch\]\s*(.*)$/))) {
      try { return `Reading: ${new URL(m[1]).hostname}`; } catch { return `Reading: ${m[1]}`; }
    }
    if ((m = t.match(/^\[tool ([\w-]+)\]/))) return `Using: ${m[1].replace(/_/g, ' ')}`;
    if ((m = t.match(/^\[memory\]\s*(.*)$/))) return `Memory: ${m[1]}`;
    return t;
  }
  function label(key) {
    const s = String(key).replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  async function attempt(fn) {
    try { return await fn(); } catch (err) { toast(err.message, true); return undefined; }
  }
  const currentAgent = () => (state.agents || []).find((a) => a.id === state.agentId) || null;
  const panelOf = (agent, id) => (agent.panels || []).find((p) => p.id === id) || null;
  const storeFor = (key) => state.viewStores[key] || (state.viewStores[key] = {});
  const chatRunFor = (agentId) => [...state.runs.values()].find((r) => r.agentId === agentId && r.kind === 'chat' && r.status === 'running');
  const runningFor = (agentId) => [...state.runs.values()].find((r) => r.agentId === agentId && r.status === 'running' && r.kind !== 'record');
  const empty = (text, name) => h('div', { class: 'empty' }, name ? h('div', { class: 'big' }, icon(name)) : null, h('div', null, text));

  // ---------- data ----------
  async function loadAgents() {
    const all = (await attempt(() => api.listAgents())) || [];
    state.agents = all.filter((a) => !a.hidden);
    if (state.agentId !== BUILT && !currentAgent()) state.agentId = state.agents[0] ? state.agents[0].id : BUILT;
  }
  async function loadSettings() {
    state.schedules = (await attempt(() => api.getSchedules())) || {};
    state.models = (await attempt(() => api.getModels())) || {};
  }
  async function loadChat(agentId) { state.chats[agentId] = (await attempt(() => api.loadChat(agentId))) || []; }
  async function loadPanel(agent, panel, file) { state.panels[`${agent.id}:${panel.id}`] = await attempt(() => api.readPanel(agent.id, panel.id, file)); }
  async function checkAi() {
    state.ai = await api.aiStatus().catch(() => null);
    render();
  }
  const account = () => state.ai && state.ai.accounts[state.ai.active];
  const onClaudePlan = () => !state.ai || state.ai.active === 'claude';

  // ---------- drawing ----------
  // The page is rebuilt on every change; scrolling, the cursor and the views' own elements are carried over.
  let waiting = 0;
  function render() {
    if (!root) return;
    if (root.querySelector('select:open')) { clearTimeout(waiting); waiting = setTimeout(render, 250); return; }   // do not close a menu someone is using
    const place = `${state.agentId}:${state.tab}`;
    const active = document.activeElement;
    const keepFocus = active && active.id && root.contains(active) ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const before = root.querySelector('.ag-content');
    const msgsBefore = root.querySelector('.ag-messages');
    const same = root.dataset.place === place;
    const keepTop = same && before ? before.scrollTop : 0;
    const nearBottom = !same || !msgsBefore || msgsBefore.scrollHeight - msgsBefore.scrollTop - msgsBefore.clientHeight < 80;
    const msgsTop = msgsBefore ? msgsBefore.scrollTop : 0;

    root.dataset.place = place;
    const agent = currentAgent();
    const built = state.agentId === BUILT ? h('div', { class: 'ag-built' }) : null;
    root.replaceChildren(side(), h('section', { class: 'ag-main' }, built || (state.agents === null ? empty('Loading…') : agent ? agentPage(agent) : empty('No agents here.'))),
      state.dialog === 'usage' ? usageDialog() : state.dialog === 'schedule' && agent ? scheduleDialog(agent) : '');
    showBuilt(built);

    const content = root.querySelector('.ag-content');
    if (content && keepTop) content.scrollTop = keepTop;
    const msgs = root.querySelector('.ag-messages');
    if (msgs) msgs.scrollTop = nearBottom ? msgs.scrollHeight : msgsTop;
    root.querySelectorAll('.ag-log.follow').forEach((el) => { el.scrollTop = el.scrollHeight; });
    if (keepFocus) {
      const el = document.getElementById(keepFocus.id);
      if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(keepFocus.start, keepFocus.end); } catch { /* not a text field */ } }
    }
  }

  function savePlace() { try { localStorage.setItem(PLACE_KEY, JSON.stringify([state.agentId, state.tab])); } catch { /* private window */ } }
  async function selectAgent(id, tab) {
    state.agentId = id;
    if (tab) state.tab = tab;
    const agent = currentAgent();
    if (agent && !state.chats[id]) await loadChat(id);
    selectTab(state.tab);
  }
  function selectTab(id) {
    state.tab = id;
    const agent = currentAgent();
    if (agent) {
      if (id === 'saved' || id === 'memory') delete state.panels[`${agent.id}:${id === 'saved' ? 'watchlist' : 'memory'}`];   // fresh data
      const saved = id === 'saved' && state.viewStores[`${agent.id}:saved`];
      if (saved && saved.reload) saved.reload();                  // posts may have been saved from the feed
    }
    savePlace();
    render();
  }

  // ---------- the list ----------
  function side() {
    const row = (id, name, iconName, sub, count) => h('button', {
      type: 'button', class: `ag-agent${state.agentId === id ? ' on' : ''}`, 'aria-current': state.agentId === id ? 'page' : null, title: name, onclick: () => selectAgent(id),
    }, h('span', { class: 'ag-tile' }, icon(iconName)),
    h('span', { class: 'ag-agent-text' }, h('b', null, name), sub ? h('small', null, sub) : null),
    count ? h('span', { class: 'ag-count', 'aria-label': `${count} new` }, count) : null);
    return h('aside', { class: 'ag-side' },
      h('div', { class: 'ag-list', role: 'navigation', 'aria-label': 'Agents' },
        (state.agents || []).map((a) => {
          const run = runningFor(a.id);
          const sched = state.schedules[a.id];
          return row(a.id, a.name, a.icon, run ? `${run.kind === 'chat' ? 'Answering' : run.label}…` : sched && sched.enabled ? `Runs at ${timesLabel(sched.times)}` : 'Runs when you ask', state.unread[a.id]);
        }),
        h('hr', { class: 'ag-rule' }),
        row(BUILT, 'Built by you', 'sparkle', 'Make one from a sentence')),
      usageMeter());
  }

  // ---------- plan usage ----------
  const levelOf = (pct) => (pct >= 90 ? ' high' : pct >= 70 ? ' warn' : '');
  const resetText = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'time unknown');
  function usageMeter() {
    if (!onClaudePlan()) {
      const chatgpt = state.ai.active === 'chatgpt';
      return h('button', { type: 'button', class: 'ag-usage', title: chatgpt ? 'See and limit what Northstar uses, in ChatGPT' : 'Change it in Settings', onclick: () => (chatgpt ? openLink('https://chatgpt.com/settings/usage') : openSettings()) },
        h('span', { class: 'ag-usage-top' }, h('b', null, chatgpt ? 'Using ChatGPT plan' : account().label)), h('small', null, chatgpt ? 'Manage usage' : 'Change in Settings'));
    }
    const u = state.usage;
    const pct = u ? Math.min(100, u.week.percent) : 0;
    return h('button', { type: 'button', class: `ag-usage${levelOf(pct)}`, title: 'How much of your Claude plan is used. Click for session, weekly and Fable limits.',
      onclick: () => { state.dialog = 'usage'; render(); refreshUsage(); } },
    h('span', { class: 'ag-usage-top' }, h('span', null, 'Claude plan this week'), h('b', null, u ? `${u.week.percent}%` : '–')),
    h('span', { class: 'ag-bar' }, h('span', { style: `width:${pct}%` })),
    h('small', null, u ? `Resets ${resetText(u.week.resetsAt)}` : 'Click to check'));
  }
  async function readUsage() {
    const usage = await api.getUsage().catch(() => null);
    if (usage && JSON.stringify(usage) !== JSON.stringify(state.usage)) { state.usage = usage; render(); }
  }
  async function refreshUsage() {
    if (state.usageBusy) return;
    state.usageBusy = true; render();
    const next = await attempt(() => api.refreshUsage(true));
    state.usageBusy = false;
    if (next) state.usage = next; else toast("Couldn't read usage. Is Claude Code logged in?", true);
    render();
  }
  const closeDialog = () => { state.dialog = null; render(); };
  function dialog(title, ...body) {
    const enter = !root.querySelector('.ag-overlay');               // the page is rebuilt while it is open: fade in once
    return h('div', { class: `ag-overlay${enter ? ' enter' : ''}`, onclick: (e) => { if (e.target.classList.contains('ag-overlay')) closeDialog(); } },
      h('div', { class: 'ag-dialog', role: 'dialog', 'aria-label': title },
        h('div', { class: 'ag-dialog-head' }, h('h2', null, title), h('button', { type: 'button', class: 'btn ghost small', onclick: closeDialog }, 'Close')), body));
  }
  function usageDialog() {
    const u = state.usage;
    const row = (title, note, w) => {
      const pct = w ? Math.min(100, w.percent) : 0;
      return h('div', { class: `ag-limit${levelOf(pct)}` },
        h('div', { class: 'ag-usage-top' }, h('span', null, h('b', null, title), ` ${note}`), h('b', null, w ? `${w.percent}%` : '–')),
        h('span', { class: 'ag-bar' }, h('span', { style: `width:${pct}%` })),
        h('small', null, w ? `${100 - pct}% left · resets ${resetText(w.resetsAt)}` : 'Not reported yet. Press Refresh.'));
    };
    return dialog('Plan usage',
      h('p', { class: 'ag-note' }, 'Your Claude plan, across everything on your account: these agents, Claude Code and claude.ai.'),
      row('Session limit', 'rolling 5 hours', u && u.session),
      row('Weekly limit', 'all models, 7 days', u && u.week),
      row('Fable limit', 'weekly, Fable model', u && u.fable),
      h('div', { class: 'ag-dialog-foot' }, h('span', null, state.usageBusy ? 'Checking…' : u ? `Last checked ${ago(u.checked)}` : 'Not checked yet'),
        h('button', { type: 'button', class: 'btn', disabled: state.usageBusy, onclick: refreshUsage }, 'Refresh')));
  }

  // ---------- one agent ----------
  function agentPage(agent) {
    const body = { feed: feedTab, chat: chatTab, run: runTab, briefings: briefingsTab, saved: savedTab, memory: memoryTab }[state.tab];
    return [
      h('header', { class: 'ag-head' },
        h('div', { class: 'ag-title' }, h('h1', { class: 'display' }, agent.name), agent.description ? h('p', { title: agent.description }, agent.description) : null),
        h('div', { class: 'ag-controls' }, agent.model ? modelPicker(agent) : null, agent.schedule ? autonomy(agent) : null)),
      h('nav', { class: 'ag-tabs', role: 'tablist', 'aria-label': agent.name }, TABS.map(([id, name]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(state.tab === id), class: `ag-tab${state.tab === id ? ' on' : ''}`, onclick: () => selectTab(id),
      }, name, id === 'chat' && state.unread[agent.id] ? h('span', { class: 'ag-count' }, state.unread[agent.id]) : null))),
      account() && !account().connected ? accountNotice() : null,
      h('div', { class: `ag-content ag-t-${state.tab}` }, agent.error ? empty(agent.error, 'alert') : body(agent)),
    ];
  }
  function accountNotice() {
    const a = account();
    return h('div', { class: 'ag-notice' },
      h('span', null, `${a.label} is not connected, so the agents cannot run. Connect ChatGPT, Claude or Grok, or add your own API key.`),
      h('button', { type: 'button', class: 'btn small primary', onclick: () => openSettings() }, 'Open Settings'),
      h('button', { type: 'button', class: 'btn small', onclick: checkAi }, 'Check again'));
  }

  // The agents know Claude's models. On another account its own two stand in for them: one for bigger jobs, one for quick ones.
  function modelOptions(agent) {
    const a = account();
    if (!a || /claude|anthropic/.test(state.ai.active)) return agent.model.options;
    const nameOf = (tier) => { const id = a.models[tier] || a.automatic[tier]; const m = a.catalog.find((x) => x.id === id); return m ? m.label : id || 'Automatic'; };
    const find = (word) => agent.model.options.find((o) => o.id.includes(word)).id;
    return [{ id: find('sonnet'), label: nameOf('smart'), note: 'For bigger jobs' }, { id: find('haiku'), label: nameOf('fast'), note: 'For quick jobs' }];
  }
  function modelPicker(agent) {
    const options = modelOptions(agent);
    const saved = (state.models[agent.id] || {}).model || agent.model.default;
    const current = options.some((o) => o.id === saved) ? saved : options[0].id;
    return h('label', { class: 'ag-model', title: 'The model this agent uses for chat and runs' }, h('span', null, 'Model'),
      h('select', {
        id: `ag-model-${agent.id}`,
        onchange: async (e) => {
          const res = await attempt(() => api.setModel(agent.id, e.target.value));
          if (res) {
            state.models[agent.id] = res;
            const picked = options.find((o) => o.id === res.model);
            toast(`${agent.name} now uses ${picked ? picked.label : res.model}.`);
          }
          render();
        },
      }, options.map((o) => h('option', { value: o.id, selected: o.id === current, 'data-note': o.note || null }, o.label))));
  }

  // Autonomy: whether an agent runs itself, and when. Off stops its scheduled runs and its own research (to save
  // usage); chat and runs you start always work.
  const hourLabel = (t) => { const hr = Number(String(t).slice(0, 2)); return `${hr % 12 || 12} ${hr < 12 ? 'AM' : 'PM'}`; };
  const timesLabel = (times) => (times || []).map(hourLabel).join(', ');
  function autonomy(agent) {
    const sched = state.schedules[agent.id] || { enabled: false, times: ['08:00'] };
    const on = sched.enabled;
    return h('div', { class: 'ag-auto' },
      h('button', { type: 'button', class: 'ag-auto-text', title: 'Choose when this agent runs itself',
        onclick: () => { state.scheduleDraft = [...sched.times]; state.dialog = 'schedule'; render(); } },
      h('b', null, `Autonomy ${on ? 'on' : 'off'}`), h('small', null, on ? `Runs at ${timesLabel(sched.times)}` : 'Set times')),
      h('button', { type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': `Autonomy for ${agent.name}`, class: `ag-switch${on ? ' on' : ''}`,
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          const res = await attempt(() => api.setSchedule(agent.id, { enabled: !on }));
          if (res) {
            state.schedules[agent.id] = res;
            toast(res.enabled ? `${agent.name} runs itself at ${timesLabel(res.times)} while Northstar is open, and looks for more when its feed has nothing new.`
              : `${agent.name} no longer runs by itself. Chat and runs you start still work.`);
          }
          render();
        } }, h('span')));
  }
  function scheduleDialog(agent) {
    const sched = state.schedules[agent.id] || { enabled: false, times: ['08:00'], max: 5 };
    const max = sched.max || 5;
    const draft = state.scheduleDraft;
    const hours = Array.from({ length: 24 }, (_, n) => `${String(n).padStart(2, '0')}:00`);
    const add = () => {
      const free = hours.find((t) => !draft.includes(t) && t > draft[draft.length - 1]) || hours.find((t) => !draft.includes(t));
      if (free) { draft.push(free); render(); }
    };
    return dialog(`${agent.name}'s schedule`,
      h('p', { class: 'ag-note' }, `Choose when this agent runs itself, up to ${max} times a day. It runs on this Mac while Northstar is open; a time missed while it was closed runs once when you open it. Each run uses some of your AI account.`),
      h('div', { class: 'ag-times' }, draft.map((time, index) => h('div', { class: 'ag-time' }, h('span', null, `Run ${index + 1}`),
        h('select', { class: 'input dd-grid', id: `ag-time-${index}`, 'aria-label': `Time of run ${index + 1}`, onchange: (e) => { draft[index] = e.target.value; render(); } },
          hours.map((t) => h('option', { value: t, selected: t === time, disabled: t !== time && draft.includes(t) }, hourLabel(t)))),
        h('button', { type: 'button', class: 'btn ghost small', disabled: draft.length <= 1, onclick: () => { draft.splice(index, 1); render(); } }, 'Remove')))),
      h('button', { type: 'button', class: 'btn small', disabled: draft.length >= max, onclick: add }, draft.length >= max ? `Limit of ${max} reached` : 'Add a time'),
      h('div', { class: 'ag-dialog-foot' },
        h('span', null, sched.enabled ? `${draft.length} run${draft.length === 1 ? '' : 's'} a day` : 'Autonomy is off: turn it on to use these times'),
        h('button', { type: 'button', class: 'btn primary', onclick: async () => {
          const res = await attempt(() => api.setSchedule(agent.id, { times: [...draft].sort() }));
          if (!res) return;
          state.schedules[agent.id] = res;
          toast(res.enabled ? `${agent.name} now runs itself at ${timesLabel(res.times)}.` : 'Times saved. Turn Autonomy on to use them.');
          closeDialog();
        } }, 'Save')));
  }

  // ---------- Feed and Saved (views/feed.js, views/watchlist.js) ----------
  const viewContext = (agent, store) => ({ agent, store, api, h, md, label, toast, attempt, ago, rerender: render,
    autonomous: !!(state.schedules[agent.id] || {}).enabled });
  const feedTab = (agent) => (agent.feed ? window.PanelViews.feed(viewContext(agent, storeFor(`${agent.id}:feed`))) : empty('This agent has no feed.', 'news'));

  // Saved posts, and what the agent tracks (the manifest's "watchlist" panel, with an optional "add" command).
  function savedTab(agent) {
    const panel = panelOf(agent, 'watchlist');
    if (!agent.feed) return panel ? recordsPanel(agent, panel) : empty('Nothing saved yet.', 'bookmark');
    const add = panel && panel.add && Array.isArray(panel.add.command) ? panel.add : null;
    const tracked = panel && state.panels[`${agent.id}:${panel.id}`];
    return window.PanelViews.watchlist({
      ...viewContext(agent, storeFor(`${agent.id}:saved`)),
      tracked: panel ? recordsPanel(agent, panel) : null,
      trackedCount: tracked ? (tracked.records || []).length : 0,
      search: add && add.search ? {
        local: (q) => api.watchSearch.local(agent.id, panel.id, q),
        ai: (q) => api.watchSearch.ai(agent.id, panel.id, q),
      } : null,
      trackedHint: panel ? panel.trackedHint || '' : '',
      add: add ? { label: add.label, placeholder: add.placeholder } : null,
      onAdd: add ? async (item) => {
        const res = await api.panelAdd(agent.id, panel.id, item);
        await loadPanel(agent, panel);
        render();
        return res;
      } : null,
    });
  }

  // ---------- Chat ----------
  function chatTab(agent) {
    if (state.unread[agent.id]) { state.unread[agent.id] = 0; api.markRead(agent.id).catch(() => {}); }
    const messages = state.chats[agent.id] || [];
    const pending = chatRunFor(agent.id);
    const chat = agent.chat || {};

    const send = async (text) => {
      const message = (text ?? state.drafts[agent.id] ?? '').trim();
      if (!message || chatRunFor(agent.id)) return;
      state.drafts[agent.id] = '';
      state.chats[agent.id] = [...messages, { role: 'user', content: message, time: Date.now() }];
      render();
      await attempt(() => api.sendChat(agent.id, message));
    };
    const autosize = (el) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; };
    const composer = h('textarea', {
      id: 'ag-composer', rows: 1, placeholder: chat.placeholder || `Message ${agent.name}`, 'aria-label': `Message ${agent.name}`,
      value: state.drafts[agent.id] || '',
      oninput: (e) => { state.drafts[agent.id] = e.target.value; autosize(e.target); },
      onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } },
    });
    requestAnimationFrame(() => autosize(composer));

    return h('div', { class: 'ag-chatbox' },
      h('div', { class: 'ag-messages' }, h('div', { class: 'ag-column' },
        messages.length === 0 && !pending
          ? h('div', { class: 'empty' }, h('div', { class: 'big' }, icon(agent.icon)), h('div', null, `Start a conversation with ${agent.name}.`),
            h('div', { class: 'ag-ideas' }, (chat.suggestions || []).map((s) => h('button', { type: 'button', class: 'chip', onclick: () => send(s) }, s))))
          : messages.map((m) => messageView(agent, m)),
        pending ? h('div', { class: 'ag-msg ag-thinking' },
          h('div', { class: 'ag-typing', 'aria-label': 'Working' }, h('span'), h('span'), h('span')),
          h('div', { class: 'ag-progress', 'data-progress': pending.id }, pending.lines.slice(-LOG_LINES).map((l) => h('div', null, prettyLine(l.text))))) : null)),
      h('div', { class: 'ag-column ag-composer' },
        messages.length ? h('button', { type: 'button', class: 'btn ghost', title: 'Clear this conversation. What the agent remembers is kept.',
          onclick: async () => { state.chats[agent.id] = await attempt(() => api.clearChat(agent.id)) || []; render(); } }, 'Clear') : null,
        composer,
        h('button', { type: 'button', class: 'btn primary', disabled: !!pending, onclick: () => send() }, pending ? 'Working…' : 'Send')));
  }

  function messageView(agent, m) {
    if (m.role === 'user') return h('div', { class: 'ag-msg ag-user' }, m.content, h('small', null, ago(m.time)));
    const items = m.items || [];
    return h('div', { class: `ag-msg${m.error ? ' ag-error' : ''}` },
      h('div', { class: 'md', html: md(m.content) }),
      items.length && agent.feedback ? itemList(agent, m) : !m.error ? linkList(agent, m) : null,
      h('small', null, m.scheduled ? `Posted by itself · ${ago(m.time)}` : ago(m.time)));
  }

  // Keeps a link from a chat reply or a daily message in Saved.
  function saveButton(agent, item) {
    const key = `${agent.id}|${item.url || item.title}`;
    const done = !!state.saved[key];
    return agent.feed ? h('button', { type: 'button', class: 'btn small', disabled: done, title: 'Keep it in Saved',
      onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        const res = await attempt(() => api.feed.saveItem(agent.id, { title: item.title, url: item.url, source: item.source, topic: item.topic, niche: item.niche }));
        if (!res) { b.disabled = false; return; }
        state.saved[key] = true;
        b.textContent = 'Saved';
        toast(res.already ? 'Already in Saved.' : 'Saved.');
      } }, done ? 'Saved' : 'Save') : null;
  }
  function linksIn(text) {
    const out = [];
    const seen = new Set();
    const add = (title, url) => {
      url = String(url || '').replace(/[).,;]+$/, '');
      if (!/^https?:\/\//.test(url) || seen.has(url)) return;
      seen.add(url);
      out.push({ title: String(title || '').replace(/[*_`]/g, '').trim() || url.replace(/^https?:\/\/(www\.)?/, ''), url });
    };
    String(text || '').replace(/\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => { add(t, u); return ''; })
      .replace(/https?:\/\/[^\s<>()\]]+/g, (u) => { add('', u); return ''; });
    return out.slice(0, 12);
  }
  function linkList(agent, m) {
    const links = linksIn(m.content);
    if (!links.length || !agent.feed) return null;
    return h('div', { class: 'ag-items' }, links.map((l) => h('div', { class: 'ag-item' },
      h('div', { class: 'ag-item-main' }, h('a', { href: l.url, title: l.url }, l.title)), saveButton(agent, l))));
  }
  // Like / dislike for each item of a daily message. A like favours that item's source, topic and niche; a dislike does
  // the opposite; no click changes nothing.
  function itemList(agent, m) {
    const vote = (index, value) => async (e) => {
      e.currentTarget.closest('.ag-item').classList.add('busy');
      const res = await attempt(() => api.sendFeedback(agent.id, m.inboxId, index, value));
      if (res) toast(res.reply); else render();
    };
    return h('div', { class: 'ag-items' },
      h('p', { class: 'ag-note' }, 'Rate these to tune what comes next.'),
      m.items.map((item, index) => h('div', { class: 'ag-item' },
        h('div', { class: 'ag-item-main' },
          /^https?:\/\//.test(item.url || '') ? h('a', { href: item.url }, item.title || item.url) : h('b', null, item.title || '(untitled)'),
          item.detail ? h('p', null, item.detail) : null,
          h('small', null, ['source', 'topic', 'niche'].map((k) => item[k]).filter(Boolean).join(' · '))),
        [['like', 'More'], ['dislike', 'Less']].map(([value, text]) => h('button', { type: 'button', class: `btn small${item.vote === value ? ' on' : ''}`, 'aria-pressed': String(item.vote === value),
          title: value === 'like' ? 'More like this' : 'Less like this', onclick: vote(index, value) }, text)),
        saveButton(agent, item))));
  }

  // ---------- Run ----------
  function runTab(agent) {
    const runs = [...state.runs.values()].filter((r) => r.agentId === agent.id && r.kind !== 'chat' && r.kind !== 'record').sort((a, b) => b.startedAt - a.startedAt);
    return h('div', { class: 'ag-pad' },
      h('div', { class: 'ag-actions' }, (agent.actions || []).map((action) => {
        const running = runs.find((r) => r.status === 'running' && r.label === action.label);
        return h('div', { class: 'ag-card' }, h('h3', null, action.label), h('p', null, action.description || ''),
          h('button', { type: 'button', class: 'btn', disabled: !!running,
            onclick: async () => {
              const res = await attempt(() => api.runAction(agent.id, action.id));
              if (res) { state.openRuns.add(res.runId); toast(`${action.label} started. You'll get a notification when it's done.`); render(); }
            } }, running ? 'Running…' : 'Run now'));
      })),
      h('h2', { class: 'ag-section' }, 'Recent runs'),
      runs.length ? runs.map(runView) : h('p', { class: 'ag-note' }, 'No runs since Northstar started.'));
  }
  function runView(run) {
    const open = state.openRuns.has(run.id);
    const running = run.status === 'running';
    const stopped = !!run.result && run.result.error === 'Cancelled.';
    return h('div', { class: 'ag-run' },
      h('div', { class: 'ag-run-head' },
        h('button', { type: 'button', class: 'ag-run-open', 'aria-expanded': String(open), onclick: () => { if (open) state.openRuns.delete(run.id); else state.openRuns.add(run.id); render(); } },
          h('b', null, run.label), h('span', { class: run.status === 'failed' && !stopped ? 'ag-bad' : '' },
            [running ? 'Running' : stopped ? 'Stopped' : run.status === 'failed' ? 'Failed' : 'Done', run.kind === 'scheduled' ? 'by itself' : '', ago(run.startedAt), running ? '' : duration(run)].filter(Boolean).join(' · '))),
        running ? h('button', { type: 'button', class: 'btn small danger', onclick: () => attempt(() => api.cancelRun(run.id)) }, 'Stop') : null),
      open ? h('div', { class: 'ag-run-body' },
        run.lines.length || running ? h('pre', { class: `ag-log${running ? ' follow' : ''}`, 'data-log': run.id }, run.lines.length ? run.lines.map((l) => `${prettyLine(l.text)}\n`).join('') : 'Waiting for output…') : null,
        run.result ? (run.result.ok ? h('div', { class: 'md', html: md(run.result.reply) }) : stopped ? h('p', { class: 'ag-note' }, 'You stopped this run.') : h('p', { class: 'ag-bad' }, run.result.error)) : null) : null);
  }

  // ---------- Briefings and Memory ----------
  function briefingsTab(agent) {
    const panel = panelOf(agent, 'briefings');
    return panel ? pluginView('files', agent, panel, null) : empty('This agent writes no briefings.', 'news');
  }
  // Memory in three views: cards, the Markdown files behind them, and a graph of what belongs together.
  function memoryTab(agent) {
    const panel = panelOf(agent, 'memory');
    if (!panel) return empty('This agent keeps no memory.', 'sparkle');
    const key = `${agent.id}:${panel.id}`;
    const view = panel.views.find((v) => v.id === state.panelView[key]) || panel.views[0];
    return h('div', { class: 'ag-views' },
      h('div', { class: 'ag-seg', role: 'tablist', 'aria-label': 'Memory views' }, panel.views.map((v) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(v.id === view.id), class: v.id === view.id ? 'on' : '', onclick: () => { state.panelView[key] = v.id; render(); } }, v.title))),
      h('div', { class: 'ag-view' }, view.type === 'list' ? recordsPanel(agent, panel) : pluginView(view.type, agent, panel, view)));
  }

  function pluginView(type, agent, panel, view) {
    const key = `${agent.id}:${panel.id}`;
    let records = null;
    if (view && view.source) {
      // This view is drawn from the Markdown files themselves (see refreshMdRecords).
      const read = state.mdRecords[key];
      if (!read) { refreshMdRecords(agent, panel, view); return empty('Loading…'); }
      records = read.records;
    }
    return window.PanelViews[type]({ ...viewContext(agent, storeFor(`${key}:${view ? view.id : ''}`)), panel, view, records,
      reload: async () => { if (view && view.source) await refreshMdRecords(agent, panel, view); await loadPanel(agent, panel); render(); } });
  }
  // Reads the records for a Markdown-backed view and draws again when the files changed.
  async function refreshMdRecords(agent, panel, view) {
    const key = `${agent.id}:${panel.id}`;
    const next = await api.mdRecords(agent.id, panel.id, view.source).catch(() => null);
    const before = state.mdRecords[key];
    if (!next && before) return;
    if (!before || before.signature !== next.signature) { state.mdRecords[key] = next || { records: [], signature: '' }; render(); }
  }

  // A list of records (what an agent tracks or remembers) as cards, with search and filters.
  function recordsPanel(agent, panel) {
    const key = `${agent.id}:${panel.id}`;
    const data = state.panels[key];
    if (!data) { if (!(key in state.panels)) { state.panels[key] = null; loadPanel(agent, panel).then(render); } return empty('Loading…'); }

    let records = [...data.records];
    if (panel.newestFirst) records.reverse();
    const filter = state.filters[key] || { value: '', query: '' };
    const counts = {};
    if (panel.filterKey) for (const r of records) { const v = r[panel.filterKey] || 'none'; counts[v] = (counts[v] || 0) + 1; }
    if (filter.value) records = records.filter((r) => (r[panel.filterKey] || 'none') === filter.value);
    if (filter.query) { const q = filter.query.toLowerCase(); records = records.filter((r) => JSON.stringify(r).toLowerCase().includes(q)); }
    const setFilter = (patch) => { state.filters[key] = { ...filter, ...patch }; render(); };
    const chip = (value, text, n) => h('button', { type: 'button', class: `chip${filter.value === value ? ' active' : ''}`, 'aria-pressed': String(filter.value === value), onclick: () => setFilter({ value }) }, `${text} ${n}`);

    return h('div', { class: 'ag-pad' },
      data.records.length ? h('div', { class: 'ag-toolbar' },
        h('input', { id: `ag-search-${panel.id}`, class: 'input', type: 'search', placeholder: panel.id === 'watchlist' ? 'Search what is tracked' : 'Search memory', value: filter.query, oninput: (e) => setFilter({ query: e.target.value }) }),
        panel.filterKey ? [chip('', 'All', data.records.length), Object.entries(counts).map(([v, n]) => chip(v, label(v), n))] : null) : null,
      records.length === 0 ? empty(data.records.length ? 'Nothing matches.' : panel.id === 'watchlist' ? 'Nothing tracked yet.' : `${agent.name} remembers what you tell it in Chat, and what you like and dislike. Nothing yet.`)
        : h('div', { class: 'ag-records' }, records.slice(0, 300).map((r) => recordView(agent, panel, r))));
  }
  function recordView(agent, panel, r) {
    const title = r[panel.titleKey] || '(untitled)';
    const link = panel.linkKey && /^https?:\/\//.test(r[panel.linkKey] || '') ? r[panel.linkKey] : null;
    const fields = (panel.fields || []).filter((f) => r[f] !== undefined && r[f] !== '' && r[f] !== null);
    return h('div', { class: 'ag-record' },
      h('div', { class: 'ag-record-main' },
        h('div', { class: 'ag-record-title' }, link ? h('a', { href: link }, title) : title),
        h('small', null, [panel.badgeKey && r[panel.badgeKey] ? label(r[panel.badgeKey]) : '', ...fields.map((f) => (f === 'date' || f === 'name' || f === 'note' ? String(r[f]) : `${label(f)}: ${r[f]}`))].filter(Boolean).join(' · '))),
      (panel.recordActions || []).map((action, index) => h('button', { type: 'button', class: 'btn small',
        onclick: async (e) => {
          const b = e.currentTarget;
          if (action.confirm && !b.dataset.armed) { b.dataset.armed = '1'; b.classList.add('danger'); b.textContent = `${action.label}? Click again`; return; }
          b.disabled = true;
          const res = await attempt(() => api.recordAction(agent.id, panel.id, index, r));
          if (res) toast(res.ok ? res.reply : res.error, !res.ok);
          await loadPanel(agent, panel);
          render();
        } }, action.label)));
  }

  // ---------- live updates ----------
  function appendLine({ runId, text }) {
    const run = state.runs.get(runId);
    if (!run) return;
    run.lines.push({ text, t: Date.now() });
    if (!root) return;
    // Added in place instead of drawing the page again.
    const progress = root.querySelector(`[data-progress="${runId}"]`);
    if (progress) {
      progress.append(h('div', null, prettyLine(text)));
      while (progress.children.length > LOG_LINES) progress.firstChild.remove();
    }
    const log = root.querySelector(`[data-log="${runId}"]`);
    if (log) {
      if (run.lines.length === 1) log.textContent = '';
      log.append(`${prettyLine(text)}\n`);
      log.scrollTop = log.scrollHeight;
    }
  }

  async function start() {
    try { const [agentId, tab] = JSON.parse(localStorage.getItem(PLACE_KEY)); state.agentId = agentId; if (TABS.some(([id]) => id === tab)) state.tab = tab; } catch { /* first time */ }
    api.onRunUpdate((run) => {
      const known = state.runs.get(run.id);
      state.runs.set(run.id, known && run.lines.length < known.lines.length ? { ...run, lines: known.lines } : run);
      if (run.kind === 'record') return;                          // the card that started it shows the result
      render();
      if (run.status !== 'running') void readUsage();             // every run reports how much of the plan is used
    });
    api.onRunLine(appendLine);
    api.onUnread((counts) => { state.unread = { ...counts }; render(); });
    api.onChatChanged(async ({ agentId }) => { await loadChat(agentId); if (state.agentId === agentId && state.tab === 'chat') render(); });
    api.onOpen(({ agentId, tab }) => selectAgent(agentId, tab));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.dialog && root.isConnected) { e.preventDefault(); closeDialog(); } });
    window.addEventListener('focus', () => { if (root.isConnected && account() && !account().connected) void checkAi(); });
    api.onAiChanged(checkAi);

    await loadAgents();
    for (const run of (await attempt(() => api.listRuns())) || []) state.runs.set(run.id, run);
    state.unread = (await attempt(() => api.getUnread())) || {};
    await loadSettings();
    state.usage = await api.getUsage().catch(() => null);
    if (currentAgent()) await loadChat(state.agentId);
    render();
    void checkAi();
    // While the memory graph is on screen, keep it in step with the files.
    setInterval(() => {
      const agent = currentAgent();
      const panel = agent && state.tab === 'memory' && root.isConnected && panelOf(agent, 'memory');
      if (!panel) return;
      const view = panel.views.find((v) => v.id === state.panelView[`${agent.id}:${panel.id}`]);
      if (view && view.source) void refreshMdRecords(agent, panel, view);
    }, 3000);
  }

  // Draws once and gives back the same element afterwards, so leaving the tab keeps everything as it was.
  // onBuilt(el) gets the place to show the agents built in Northstar, or null when they are not on screen.
  window.NorthstarAgents = {
    element(opts) {
      ({ h, toast, api, md, openLink, openSettings } = opts);
      showBuilt = opts.onBuilt;
      if (!root) {
        root = h('div', { class: 'ag', onclick: (e) => {
          const a = e.target.closest('a[href]');
          if (!a) return;
          e.preventDefault();
          if (/^https?:\/\//i.test(a.getAttribute('href'))) openLink(a.getAttribute('href'));
        } });
        render();
        void start();
      }
      return root;
    },
    /** Light and dark were switched: the graph keeps its colours in a canvas. */
    themeChanged() { for (const k of Object.keys(state.viewStores)) if (k.endsWith(':graph')) delete state.viewStores[k]; render(); },
  };
})();
