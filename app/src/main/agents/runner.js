// runner.js - finds agents (folders with an agent.json manifest), runs their commands and reads their data panels.
// Everything the renderer can trigger is defined by a manifest: it can pick an
// action or panel by id, but it can never supply a command of its own.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RESULT_MARKER = '@@RESULT ';
const SKIP_DIRS = new Set(['app', 'node_modules', '.git']);

// An agent's own icon (agent.json "iconImage": an SVG or PNG in its folder), as a data URL.
function iconData(dir, file) {
  if (!file || typeof file !== 'string') return '';
  const target = path.resolve(dir, file);
  const rel = path.relative(dir, target);
  const type = { '.svg': 'image/svg+xml', '.png': 'image/png' }[path.extname(target).toLowerCase()];
  if (!type || !rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  try {
    if (fs.statSync(target).size > 300 * 1024) return '';
    return `data:${type};base64,${fs.readFileSync(target).toString('base64')}`;
  } catch {
    return '';
  }
}

function discoverAgents(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const agents = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const manifestPath = path.join(dir, 'agent.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      agents.push({
        actions: [], panels: [],
        ...manifest,
        iconData: iconData(dir, manifest.iconImage),
        id: String(manifest.id || entry.name),
        name: String(manifest.name || entry.name),
        dir,
      });
    } catch (err) {
      agents.push({ id: entry.name, name: entry.name, dir, actions: [], panels: [],
                    error: `agent.json could not be read: ${err.message}` });
    }
  }
  return agents.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Running commands
// ---------------------------------------------------------------------------

function agentEnv() {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin')];
  return { ...process.env, PATH: [process.env.PATH || '/usr/bin:/bin', ...extra].join(':'),
           PYTHONUNBUFFERED: '1' };
}

function buildCommand(agent, template, vars = {}) {
  if (!Array.isArray(template) || template.length === 0) {
    throw new Error('This command is not defined in agent.json.');
  }
  const python = agent.python && fs.existsSync(path.join(agent.dir, agent.python))
    ? path.join(agent.dir, agent.python) : 'python3';
  const values = { ...vars, python };
  const args = template.map((part) =>
    String(part).replace(/\{(\w+)\}/g, (_, key) => (values[key] == null ? '' : String(values[key]))));
  let cmd = args.shift();
  if (cmd.includes('/') && !path.isAbsolute(cmd)) cmd = path.join(agent.dir, cmd);
  return { cmd, args };
}

// Runs a manifest command. Calls onLine(text, stream) for each progress line and
// resolves with {ok, reply?, error?}. Returns {promise, cancel}.
function runCommand(agent, template, { vars, stdin, onLine, env } = {}) {
  const { cmd, args } = buildCommand(agent, template, vars);
  const child = spawn(cmd, args, { cwd: agent.dir, env: { ...agentEnv(), ...env } });
  let result = null;
  let stderrTail = '';

  const lineReader = (stream) => {
    let buffer = '';
    return (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) handle(line, stream);
    };
  };
  const handle = (line, stream) => {
    if (stream === 'stdout' && line.startsWith(RESULT_MARKER)) {
      try { result = JSON.parse(line.slice(RESULT_MARKER.length)); } catch { /* ignore */ }
      return;
    }
    if (stream === 'stderr') stderrTail = (stderrTail + line + '\n').slice(-2000);
    if (line.trim() && onLine) onLine(line, stream);
  };

  child.stdout.on('data', lineReader('stdout'));
  child.stderr.on('data', lineReader('stderr'));
  if (stdin != null) child.stdin.end(stdin);
  else child.stdin.end();

  const promise = new Promise((resolve) => {
    child.on('error', (err) => resolve({ ok: false, error: `Could not start ${cmd}: ${err.message}` }));
    child.on('close', (code, signal) => {
      if (result) return resolve(result);
      if (signal) return resolve({ ok: false, error: 'Cancelled.' });
      const tail = stderrTail.trim().split('\n').slice(-3).join('\n');
      resolve({ ok: code === 0, reply: code === 0 ? '(No result returned.)' : undefined,
                error: code === 0 ? undefined : (tail || `Exited with code ${code}.`) });
    });
  });
  return { promise, cancel: () => child.kill('SIGTERM') };
}

// ---------------------------------------------------------------------------
// Panels (read-only views of an agent's data files)
// ---------------------------------------------------------------------------

function insideDir(base, target) {
  const rel = path.relative(base, target);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function readPanel(agent, panel, file) {
  const target = path.resolve(agent.dir, panel.path || '');
  if (!insideDir(agent.dir, target)) throw new Error('Panel path is outside the agent folder.');

  if (panel.type === 'records') {
    try {
      const data = JSON.parse(fs.readFileSync(target, 'utf8'));
      return { records: Array.isArray(data) ? data : [] };
    } catch {
      return { records: [] };
    }
  }

  if (panel.type === 'markdown-dir') {
    let files = [];
    try {
      files = fs.readdirSync(target).filter((f) => f.endsWith('.md')).sort().reverse();
    } catch { /* folder not created yet */ }
    const name = file && files.includes(file) ? file : files[0];
    const content = name ? fs.readFileSync(path.join(target, name), 'utf8') : '';
    return { files, file: name || null, content };
  }

  throw new Error(`Unknown panel type: ${panel.type}`);
}

module.exports = { discoverAgents, runCommand, readPanel };
