// The Agents tab: the Solar System agents ("stars") of Orbit. The handlers are pulled from Orbit's main.js; see README.md
// in this folder. Each agent is a folder with an agent.json that names its commands, so the window can pick an action or
// a panel by id but can never supply a command of its own.
const { app, Notification, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const runner = require('./runner');

const MAX_CHAT_CONTEXT = 20;          // past chat messages sent along with each new one
const MAX_RUNS_KEPT = 60;
const MAX_RUNS_A_DAY = 5;
const DEFAULT_TIMES = ['08:00'];
const CHECK_MS = 30 * 1000;           // new messages and due runs

// The agents' code ships with the app (resources/agents). Each person works on a copy in their own user data, next to
// what the agent learns and writes there (memory, feed, briefings, saved posts), so none of it is ever in the project.
function install(from, to) {
  const copy = (rel) => {
    for (const entry of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const item = path.join(rel, entry.name);
      if (entry.name.startsWith('.') || entry.name === '__pycache__') continue;
      if (entry.isDirectory()) { copy(item); continue; }
      const text = fs.readFileSync(path.join(from, item));
      const target = path.join(to, item);
      try { if (fs.readFileSync(target).equals(text)) continue; } catch { /* not there yet */ }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
  };
  copy('');
  fs.mkdirSync(path.join(to, 'Profile', 'about'), { recursive: true });
  // Files the person edits start from the examples and are never overwritten.
  const seed = (example, file) => {
    if (!fs.existsSync(example) || fs.existsSync(file)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(example, file);
  };
  for (const name of fs.readdirSync(to)) {
    const dir = path.join(to, name);
    if (!fs.existsSync(path.join(dir, 'agent.json'))) continue;
    seed(path.join(dir, 'feed.example.md'), path.join(dir, 'feed.md'));
    seed(path.join(dir, 'profile.example.md'), path.join(dir, 'memory', 'profile.md'));
    const prefs = path.join(dir, 'preferences.example');
    if (fs.existsSync(prefs)) for (const f of fs.readdirSync(prefs)) seed(path.join(prefs, f), path.join(dir, 'preferences', f));
    // Nothing runs by itself until the person turns Autonomy on.
    const schedule = path.join(dir, 'schedule.json');
    if (!fs.existsSync(schedule)) fs.writeFileSync(schedule, JSON.stringify({ enabled: false, times: DEFAULT_TIMES }, null, 2));
  }
}

function register(deps) {
  const { handle, broadcast, readJson, writeJson, claudeBinary, realClaude, aiAccount, profileText, openScreen } = deps;
  const root = path.join(app.getPath('userData'), 'agents');
  const stateFile = (...p) => path.join(root, '.app', ...p);      // chats, what was read, plan usage
  install(path.join(app.getAppPath(), 'resources', 'agents'), root);

  const runs = new Map();               // runId -> run record (see startRun)
  const cancels = new Map();
  const unread = {};
  let agentList = [];
  const loadAgents = () => { agentList = runner.discoverAgents(root); return agentList; };
  function findAgent(id) {
    const agent = agentList.find((a) => a.id === id);
    if (!agent) throw new Error(`Unknown agent: ${id}`);
    if (agent.error) throw new Error(agent.error);
    return agent;
  }
  const chatFile = (agentId) => stateFile('chats', `${String(agentId).replace(/[^\w.-]/g, '_')}.json`);
  const fileOf = (agent, part, fallback) => path.join(agent.dir, path.basename(String((part && part.file) || fallback)));
  const panelOf = (agent, id) => (agent.panels || []).find((p) => p.id === id);

  function notify(title, text, agentId, tab) {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body: String(text || '').replace(/\s+/g, ' ').slice(0, 180) });
    n.on('click', () => { openScreen('agents'); broadcast('agents:open', { agentId, tab }); });
    n.show();
  }

  // ---------- runs ----------
  const publicRun = ({ lines, ...rest }) => ({ ...rest, lines: lines.slice(-200) });

  // Starts a manifest command and tracks it as a "run" the UI can watch.
  function startRun(agent, { kind, label, template, vars, stdin, notify: tell }) {
    const run = { id: crypto.randomUUID(), agentId: agent.id, agentName: agent.name, kind, label,
                  status: 'running', startedAt: Date.now(), endedAt: null, lines: [], result: null };
    runs.set(run.id, run);
    for (const id of [...runs.keys()].slice(0, Math.max(0, runs.size - MAX_RUNS_KEPT))) runs.delete(id);
    broadcast('runs:update', publicRun(run));

    const { promise, cancel } = runner.runCommand(agent, template, {
      vars, stdin,
      env: aiAccount() === 'claude' ? {} : { CLAUDE_BIN: claudeBinary() || '/nonexistent' },      // the agents run on the chosen AI account too
      onLine: (text, stream) => {
        run.lines.push({ text, stream, t: Date.now() });
        broadcast('runs:line', { runId: run.id, text, stream });
      },
    });
    cancels.set(run.id, cancel);

    const done = promise.then((result) => {
      cancels.delete(run.id);
      Object.assign(run, { status: result.ok ? 'done' : 'failed', endedAt: Date.now(), result });
      broadcast('runs:update', publicRun(run));
      if (tell && result.error !== 'Cancelled.') notify(`${agent.name}: ${label} ${result.ok ? 'finished' : 'failed'}`, result.ok ? result.reply : result.error, agent.id, 'run');
      return result;
    });
    return { runId: run.id, done };
  }

  // ---------- messages an agent posts itself (inbox.json) become chat messages, with a count and a notification ----------
  function checkInboxes() {
    const seen = readJson(stateFile('inbox-seen.json'), {});
    const posted = new Set();
    for (const agent of agentList) {
      if (agent.error || !agent.inbox) continue;
      const items = readJson(path.join(agent.dir, path.basename(String(agent.inbox))), []);
      if (!Array.isArray(items)) continue;
      const known = new Set(seen[agent.id] || []);
      const fresh = items.filter((i) => i && i.id && !known.has(i.id));
      if (!fresh.length) continue;
      const file = chatFile(agent.id);
      const history = readJson(file, []);
      for (const item of fresh) {
        const text = String(item.text || '');
        history.push({ role: 'assistant', content: (item.title ? `**${item.title}**\n\n` : '') + text,
                       time: Date.parse(item.time) || Date.now(), scheduled: true, error: item.kind === 'error',
                       inboxId: item.id, items: Array.isArray(item.items) ? item.items.slice(0, 20) : [] });
        known.add(item.id);
        notify(`${agent.name}: ${item.title || 'New message'}`, text, agent.id, 'chat');
      }
      writeJson(file, history);
      seen[agent.id] = [...known].slice(-500);
      unread[agent.id] = (unread[agent.id] || 0) + fresh.length;
      posted.add(agent.id);
      broadcast('chat:changed', { agentId: agent.id });
    }
    if (posted.size) { writeJson(stateFile('inbox-seen.json'), seen); broadcast('inbox:unread', unread); }
    return posted;
  }

  handle('agents:list', () => { void syncProfile(); return loadAgents(); });

  handle('chat:load', (agentId) => readJson(chatFile(agentId), []));
  handle('chat:clear', (agentId) => { writeJson(chatFile(agentId), []); return []; });
  handle('chat:send', async (agentId, message) => {
    const agent = findAgent(agentId);
    if (!agent.chat || !agent.chat.command) throw new Error(`${agent.name} doesn't support chat.`);
    const text = String(message || '').trim();
    if (!text) throw new Error('Empty message.');

    const file = chatFile(agentId);
    const history = readJson(file, []);
    const context = history.slice(-MAX_CHAT_CONTEXT).map(({ role, content }) => ({ role, content }));
    history.push({ role: 'user', content: text, time: Date.now() });
    writeJson(file, history);
    broadcast('chat:changed', { agentId });

    const { runId, done } = startRun(agent, {
      kind: 'chat', label: text.length > 60 ? `${text.slice(0, 57)}...` : text,
      template: agent.chat.command, stdin: JSON.stringify({ history: context, message: text }),
    });
    const result = await done;
    const latest = readJson(file, []);
    latest.push({ role: 'assistant', content: result.ok ? result.reply : result.error, error: !result.ok, time: Date.now(), runId });
    writeJson(file, latest);
    broadcast('chat:changed', { agentId });
    return { runId, result };
  });

  handle('action:run', (agentId, actionId) => {
    const agent = findAgent(agentId);
    const action = (agent.actions || []).find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown action: ${actionId}`);
    const { runId, done } = startRun(agent, { kind: 'action', label: action.label, template: action.command, notify: true });
    void done.then(checkInboxes);
    return { runId };          // the UI follows progress via runs:update / runs:line
  });

  handle('record:action', async (agentId, panelId, actionIndex, record) => {
    const agent = findAgent(agentId);
    const panel = panelOf(agent, panelId);
    const action = panel && (panel.recordActions || [])[actionIndex];
    if (!action) throw new Error('Unknown record action.');
    const vars = {};
    for (const [key, value] of Object.entries(record || {})) {
      if (['string', 'number', 'boolean'].includes(typeof value)) vars[key] = String(value);
    }
    return startRun(agent, { kind: 'record', label: action.label, template: action.command, vars }).done;
  });

  // A panel's "add" command (agent.json: panel.add.command with {text}), e.g. adding a symbol to what Market Scout tracks.
  // item: a string, or {value, name, type, note, url} from the AI search. The command gets {text} (= value) and the whole
  // item as JSON on stdin.
  handle('panel:add', async (agentId, panelId, item) => {
    const agent = findAgent(agentId);
    const panel = panelOf(agent, panelId);
    const add = panel && panel.add;
    if (!add || !Array.isArray(add.command) || !add.command.length) throw new Error('This list cannot be added to here.');
    const one = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
    const raw = item && typeof item === 'object' ? item : { value: item };
    const value = one(raw.value, 200);
    if (!value) throw new Error('Type something to add.');
    if (value.length > 120) throw new Error('That is too long (120 characters at most).');
    const url = /^https?:\/\/\S+$/.test(one(raw.url, 2000)) ? one(raw.url, 2000) : '';
    const payload = { value, name: one(raw.name, 160), type: one(raw.type, 40).toLowerCase(), note: one(raw.note, 400), url };
    return startRun(agent, { kind: 'record', label: add.label || 'Add', template: add.command, vars: { text: value }, stdin: JSON.stringify(payload) }).done;
  });

  handle('runs:list', () => [...runs.values()].map(publicRun).reverse());
  handle('runs:cancel', (runId) => { const c = cancels.get(runId); if (c) c(); return true; });

  handle('panel:read', (agentId, panelId, file) => {
    const agent = findAgent(agentId);
    const panel = panelOf(agent, panelId);
    if (!panel) throw new Error(`Unknown panel: ${panelId}`);
    return runner.readPanel(agent, panel, file);
  });

  // Records read straight from a folder of Markdown files, so the graph always shows what
  // the .md files say right now (including edits made outside the app and extra files).
  handle('panel:mdRecords', (agentId, panelId, viewId) => {
    const agent = findAgent(agentId);
    const panel = panelOf(agent, panelId);
    const view = panel && (panel.views || []).find((v) => v.id === viewId && v.type === 'files');
    if (!view || !view.path) throw new Error('This panel has no Markdown folder.');
    const dir = path.resolve(agent.dir, String(view.path));
    const rel = path.relative(agent.dir, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Folder is outside the agent folder.');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort(); } catch { return { records: [], signature: '' }; }
    const SINGULAR = { likes: 'like', dislikes: 'dislike', facts: 'fact', requests: 'request', focus: 'focus' };
    const records = [];
    const seen = new Set();
    let signature = '';
    for (const name of names.slice(0, 40)) {
      const file = path.join(dir, name);
      let stat;
      try { stat = fs.lstatSync(file); } catch { continue; }
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      signature += `${name}:${stat.mtimeMs}:${stat.size}|`;
      const base = name.replace(/\.md$/, '');
      const known = SINGULAR[base.toLowerCase()];            // the five memory files: bullets only
      const kind = known || base;
      let afterHeading = false;
      for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        if (/^#{1,6}\s/.test(line)) { afterHeading = afterHeading || /^##\s/.test(line); continue; }
        const bullet = line.match(/^[-*+]\s+(.*)$/);
        if (known ? !bullet : !(bullet || afterHeading)) continue;   // other files: text under "## " headings counts too
        let text = (bullet ? bullet[1] : line).trim();
        let date = '';
        const dated = text.match(/^(.*?)\s*[*_]?\((\d{4}-\d{2}-\d{2})\)[*_]?$/);
        if (dated) { text = dated[1].trim(); date = dated[2]; }
        text = text.replace(/\*\*/g, '').slice(0, 400);
        const key = `${kind}:${text.toLowerCase()}`;
        if (text.length < 3 || seen.has(key) || records.length >= 600) continue;
        seen.add(key);
        records.push({ kind, text, date, file: name });
      }
    }
    return { records, signature };
  });

  // Like / dislike on one item of a daily message. Clicking the same vote again clears it.
  handle('feedback:send', async (agentId, inboxId, index, vote) => {
    const agent = findAgent(agentId);
    if (!agent.feedback || !agent.feedback.command) throw new Error(`${agent.name} doesn't take feedback.`);
    if (!['like', 'dislike'].includes(vote)) throw new Error('Unknown vote.');
    const file = chatFile(agentId);
    const find = (history) => {
      const message = history.find((m) => m.inboxId && m.inboxId === inboxId);
      return message && Array.isArray(message.items) ? message.items[index] : null;
    };
    const item = find(readJson(file, []));
    if (!item) throw new Error('That item is no longer available.');
    const previous = item.vote || '';
    const next = previous === vote ? '' : vote;
    const result = await startRun(agent, {
      kind: 'record', label: next ? `Feedback: ${next}` : 'Feedback removed', template: agent.feedback.command,
      stdin: JSON.stringify({ vote: next, previous, item }),
    }).done;
    if (!result.ok) throw new Error(result.error);
    const history = readJson(file, []);              // re-read: the chat may have changed meanwhile
    const target = find(history);
    if (target) { target.vote = next; writeJson(file, history); }
    broadcast('chat:changed', { agentId });
    return { vote: next, reply: result.reply };
  });

  // ---------- Autonomy: whether an agent runs itself, and at which hours ----------
  // schedule.json in the agent's folder holds {enabled, times, lastSlot}. Orbit runs these in Claude's cloud; here
  // Northstar starts them itself, so only while it is open. Chat and runs you start yourself are never affected.
  const scheduleFile = (agent) => fileOf(agent, agent.schedule, 'schedule.json');
  const cleanTimes = (list) => [...new Set((Array.isArray(list) ? list : []).map(String)
    .filter((t) => /^([01]\d|2[0-3]):00$/.test(t)))].sort().slice(0, MAX_RUNS_A_DAY);
  const autonomyOn = (agent) => !!agent.schedule && readJson(scheduleFile(agent), {}).enabled === true;
  const scheduleState = (agent) => {
    const data = readJson(scheduleFile(agent), {});
    const times = cleanTimes(data.times);
    return { enabled: data.enabled === true, times: times.length ? times : DEFAULT_TIMES, max: MAX_RUNS_A_DAY };
  };
  // Today's latest chosen hour that has passed, such as "2026-11-20 08:00"; '' before the first one.
  function lastSlot(times, now = new Date()) {
    const two = (n) => String(n).padStart(2, '0');
    const due = times.filter((t) => t <= `${two(now.getHours())}:${two(now.getMinutes())}`).pop();
    return due ? `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${due}` : '';
  }
  handle('schedule:get', () => Object.fromEntries(agentList.filter((a) => !a.error && a.schedule).map((a) => [a.id, scheduleState(a)])));
  handle('schedule:set', (agentId, change) => {
    const agent = findAgent(agentId);
    if (!agent.schedule) throw new Error(`${agent.name} has no schedule.`);
    const data = readJson(scheduleFile(agent), {});
    if (change.enabled !== undefined) data.enabled = !!change.enabled;
    if (change.times !== undefined) {
      data.times = cleanTimes(change.times);
      if (!data.times.length) throw new Error('Choose at least one time.');
    }
    data.lastSlot = lastSlot(cleanTimes(data.times));       // a change starts with the next hour, never with a past one
    writeJson(scheduleFile(agent), data);
    return scheduleState(agent);
  });

  let working = false;
  async function runDue() {
    if (working) return;
    working = true;
    try {
      for (const agent of agentList) {
        if (agent.error || !autonomyOn(agent) || !(agent.actions || []).length) continue;
        const data = readJson(scheduleFile(agent), {});
        const slot = lastSlot(scheduleState(agent).times);
        if (!slot || data.lastSlot === slot) continue;        // hours missed while closed count once
        writeJson(scheduleFile(agent), { ...data, lastSlot: slot });
        const action = agent.actions[0];                      // the agent's daily run
        const result = await startRun(agent, { kind: 'scheduled', label: action.label, template: action.command }).done;
        if (!checkInboxes().has(agent.id)) {                  // it posted nothing itself: its reply is the message
          const file = chatFile(agent.id);
          writeJson(file, [...readJson(file, []), { role: 'assistant', content: result.ok ? result.reply : result.error, error: !result.ok, time: Date.now(), scheduled: true }]);
          unread[agent.id] = (unread[agent.id] || 0) + 1;
          broadcast('chat:changed', { agentId: agent.id });
          broadcast('inbox:unread', unread);
          notify(`${agent.name}: ${action.label} ${result.ok ? 'finished' : 'failed'}`, result.ok ? result.reply : result.error, agent.id, 'chat');
        }
        if (result.ok && agent.feed && agent.feed.refresh) await startRun(agent, { kind: 'scheduled', label: 'Refresh feed', template: agent.feed.refresh }).done;
      }
    } finally { working = false; }
  }

  // ---------- model picker: which Claude model an agent uses ----------
  const modelState = (agent) => {
    const ids = (agent.model.options || []).map((o) => o.id);
    const chosen = readJson(fileOf(agent, agent.model, 'model.json'), {}).model;
    return { model: ids.includes(chosen) ? chosen : agent.model.default || ids[0] };
  };
  handle('model:get', () => Object.fromEntries(agentList.filter((a) => !a.error && a.model).map((a) => [a.id, modelState(a)])));
  handle('model:set', async (agentId, model) => {
    const agent = findAgent(agentId);
    if (!agent.model || !(agent.model.options || []).some((o) => o.id === model)) throw new Error('Unknown model.');
    const result = await startRun(agent, { kind: 'record', label: `Model: ${model}`, template: agent.model.command, vars: { model } }).done;
    if (!result.ok) throw new Error(result.error);
    return modelState(agent);
  });

  const usage = require('./usage').create({ stateFile, readJson, writeJson, getAgents: () => agentList, claudeBinary: realClaude });
  handle('usage:get', () => usage.latest());
  handle('usage:refresh', (full) => usage.refresh(!!full));

  handle('inbox:unread', () => unread);
  handle('inbox:read', (agentId) => { unread[agentId] = 0; broadcast('inbox:unread', unread); return unread; });
  handle('agents:folder', (agentId) => shell.openPath(findAgent(agentId).dir));

  // The agents read who the person is from Profile/about: the notes kept in Northstar's Profile > Files.
  async function syncProfile() {
    const text = await profileText();
    const file = path.join(root, 'Profile', 'about', 'northstar.md');
    if (!text) return;                                        // the memory service is not running: keep the last copy
    try { if (fs.readFileSync(file, 'utf8') === text) return; } catch { /* first time */ }
    fs.writeFileSync(file, text, { mode: 0o600 });
  }

  loadAgents();
  const feed = require('./feed-data');
  feed.register({ handle, findAgent, agents: runner, startRun, broadcast, userFile: stateFile, readJson, writeJson, getAgents: () => agentList, autonomyOn });
  feed.start();
  require('./panel-files').register({ handle, findAgent, agents: runner });
  require('./watch-search').register({ handle, findAgent, agents: runner, claudeBinary });
  require('./context').start({ userFile: deps.userFile, readJson, getAgents: () => agentList });

  const tick = () => { checkInboxes(); void runDue(); };
  setTimeout(tick, 5000);
  setInterval(tick, CHECK_MS);
  app.on('before-quit', () => { for (const cancel of cancels.values()) cancel(); });
}

module.exports = { register, install };
