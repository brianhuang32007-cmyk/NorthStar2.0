// panel-files.js - main-process side of the "files" view: list / read / write the
// Markdown files of one folder that an agent's manifest (agent.json) points at.
//
// The renderer only ever names an agent, a panel id, an optional view id and a file
// *name*. The folder comes from the manifest, never from the renderer, and every
// access is checked so nothing outside that folder (and nothing but *.md) can be
// read or written - including through symlinks.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const fsp = fs.promises;

const MAX_BYTES = 2 * 1024 * 1024;        // largest file we read or write
const MAX_NAME_LENGTH = 120;
const SYNC_TIMEOUT_MS = 60 * 1000;
// A plain file name: starts with a letter or digit (so no dotfiles), then letters,
// digits, space, _ . - ( ), and ends in ".md". No path separators can match.
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.()-]*\.md$/u;
const DATE_NAME_RE = /^\d{4}-\d{2}-\d{2}/;

function isInside(base, target) {
  const rel = path.relative(base, target);
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function checkName(name) {
  if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)
      || path.basename(name) !== name) {
    throw new Error('Invalid file name. Use letters, numbers, spaces, "-", "_", "." and end with .md.');
  }
  return name;
}

// Date-named files (digests) newest first, then everything else alphabetically.
function compareNames(a, b) {
  const da = DATE_NAME_RE.test(a);
  const db = DATE_NAME_RE.test(b);
  if (da && db) return a < b ? 1 : a > b ? -1 : 0;
  if (da !== db) return da ? -1 : 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

async function lstatOrNull(target) {
  try { return await fsp.lstat(target); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

function create({ findAgent, agents }) {
  // The folder spec is the panel itself ("markdown-dir" panels) or one of its views
  // (type "files"). Returns the spec and the absolute folder path (not yet realpath'd).
  function resolveSpec(agent, panelId, viewId) {
    const panel = (agent.panels || []).find((p) => p && p.id === panelId);
    if (!panel) throw new Error(`Unknown panel: ${panelId}`);
    let spec = panel;
    if (viewId != null) {
      spec = (panel.views || []).find((v) => v && v.id === viewId);
      if (!spec) throw new Error(`Unknown view: ${viewId}`);
      if (spec.type !== 'files') throw new Error('This view is not a files view.');
    } else if (panel.type !== 'markdown-dir') {
      throw new Error('This panel is not a folder of files.');
    }
    if (typeof spec.path !== 'string' || !spec.path.trim()) {
      throw new Error('This view has no folder "path" in agent.json.');
    }
    const dir = path.resolve(agent.dir, spec.path);
    if (!isInside(agent.dir, dir)) throw new Error('Folder path is outside the agent folder.');
    return { spec, dir };
  }

  // Real (symlink-free) path of the folder, or null when it does not exist yet.
  // Throws when it resolves to somewhere outside the agent folder.
  async function realFolder(agent, dir) {
    let real;
    try { real = await fsp.realpath(dir); } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
    const realAgent = await fsp.realpath(agent.dir);
    if (!isInside(realAgent, real)) throw new Error('Folder resolves outside the agent folder.');
    if (!(await fsp.stat(real)).isDirectory()) throw new Error('The configured path is not a folder.');
    return real;
  }

  // Creates the folder if needed, without ever following a symlink out of the agent folder.
  async function ensureFolder(agent, dir) {
    const existing = await realFolder(agent, dir);
    if (existing) return existing;
    let ancestor = path.dirname(dir);
    while (!(await lstatOrNull(ancestor))) ancestor = path.dirname(ancestor);
    const realAgent = await fsp.realpath(agent.dir);
    const realAncestor = await fsp.realpath(ancestor);
    if (realAncestor !== realAgent && !isInside(realAgent, realAncestor)) {
      throw new Error('Folder resolves outside the agent folder.');
    }
    await fsp.mkdir(dir, { recursive: true });
    const real = await realFolder(agent, dir);
    if (!real) throw new Error('Could not create the folder.');
    return real;
  }

  // An existing regular file inside the (real) folder. A symlink is followed only if
  // it stays inside the folder and still points at a .md file.
  async function existingFile(realDir, name) {
    const direct = path.join(realDir, name);
    const link = await lstatOrNull(direct);
    if (!link) throw new Error(`File not found: ${name}`);
    let target = direct;
    let stat = link;
    if (link.isSymbolicLink()) {
      try { target = await fsp.realpath(direct); } catch { throw new Error(`File not found: ${name}`); }
      if (!isInside(realDir, target) || !target.endsWith('.md')) {
        throw new Error(`"${name}" is a link to a file outside this folder.`);
      }
      stat = await fsp.stat(target);
    }
    if (!stat.isFile()) throw new Error(`"${name}" is not a regular file.`);
    return { target, stat };
  }

  // One sync at a time per agent, so a list and a save never run it concurrently.
  const syncChains = new Map();
  function runSync(agent, spec) {
    if (!spec.sync) return Promise.resolve({});
    const run = async () => {
      let timer;
      try {
        const { promise, cancel } = agents.runCommand(agent, spec.sync, {});
        let timedOut = false;
        timer = setTimeout(() => { timedOut = true; cancel(); }, SYNC_TIMEOUT_MS);
        const res = (await promise) || {};
        if (timedOut) return { warning: 'Sync timed out.' };
        if (res.ok) {
          const reply = typeof res.reply === 'string' ? res.reply.trim() : '';
          return reply && reply !== '(No result returned.)' ? { syncMessage: reply } : {};
        }
        return { warning: `Sync failed: ${res.error || 'unknown error'}` };
      } catch (err) {
        return { warning: `Sync failed: ${err.message}` };
      } finally {
        clearTimeout(timer);
      }
    };
    const next = (syncChains.get(agent.dir) || Promise.resolve()).then(run, run);
    syncChains.set(agent.dir, next.catch(() => {}));
    return next;
  }

  async function list(agentId, panelId, viewId) {
    const agent = findAgent(agentId);
    const { spec, dir } = resolveSpec(agent, panelId, viewId);
    const sync = await runSync(agent, spec);
    const realDir = await realFolder(agent, dir);
    const files = [];
    if (realDir) {
      for (const name of await fsp.readdir(realDir)) {
        if (name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)) continue;
        try {
          const { stat } = await existingFile(realDir, name);
          files.push({ name, mtime: stat.mtimeMs, size: stat.size });
        } catch { /* not a readable regular file inside the folder: leave it out */ }
      }
    }
    files.sort((a, b) => compareNames(a.name, b.name));
    return { files, ...sync };
  }

  async function readDoc(realDir, name) {
    const { target, stat } = await existingFile(realDir, name);
    if (stat.size > MAX_BYTES) throw new Error(`"${name}" is too large to open here (over 2 MB).`);
    return { name, content: await fsp.readFile(target, 'utf8'), mtime: stat.mtimeMs };
  }

  async function read(agentId, panelId, viewId, name) {
    const agent = findAgent(agentId);
    const { dir } = resolveSpec(agent, panelId, viewId);
    checkName(name);
    const realDir = await realFolder(agent, dir);
    if (!realDir) throw new Error(`File not found: ${name}`);
    return readDoc(realDir, name);
  }

  async function write(agentId, panelId, viewId, name, content) {
    const agent = findAgent(agentId);
    const { spec, dir } = resolveSpec(agent, panelId, viewId);
    checkName(name);
    if (typeof content !== 'string') throw new Error('File content must be text.');
    if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) throw new Error('File is too large to save (over 2 MB).');

    const realDir = await ensureFolder(agent, dir);
    const target = path.join(realDir, name);
    const current = await lstatOrNull(target);
    if (current && current.isSymbolicLink()) throw new Error(`"${name}" is a link; refusing to write through it.`);
    if (current && !current.isFile()) throw new Error(`"${name}" is not a regular file.`);

    // Atomic: write a temp file next to the target, then rename over it.
    const temp = path.join(realDir, `.${name}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    let handle;
    try {
      handle = await fsp.open(temp, 'wx', current ? current.mode & 0o777 : 0o644);
      await handle.writeFile(content, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fsp.rename(temp, target);
    } catch (err) {
      if (handle) await handle.close().catch(() => {});
      await fsp.unlink(temp).catch(() => {});
      throw new Error(`Could not save ${name}: ${err.message}`);
    }

    const sync = await runSync(agent, spec);
    try {
      return { ...(await readDoc(realDir, name)), ...sync };       // sync may have normalized it
    } catch {
      const warning = [sync.warning, 'The file could not be re-read after saving.'].filter(Boolean).join(' ');
      return { name, content, mtime: Date.now(), ...sync, warning };
    }
  }

  return { list, read, write };
}

function register({ handle, findAgent, agents }) {
  const api = create({ findAgent, agents });
  handle('files:list', api.list);
  handle('files:read', api.read);
  handle('files:write', api.write);
}

module.exports = { register, create, compareNames, MAX_BYTES };
