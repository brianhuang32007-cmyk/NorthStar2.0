// usage.js - how much of the person's Claude plan is used. Claude Code reports it with every run: agents save the
// latest figures when they run, and refresh() asks directly with a one-word request (which uses a tiny amount itself).
// Pulled from Orbit's main.js.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function create({ stateFile, readJson, writeJson, getAgents, claudeBinary }) {
  // Each reading lists some limit "windows"; the Fable one is only reported on a Fable
  // request. Merge all saved readings, keeping the newest value of each window.
  function latest() {
    const files = [stateFile('usage.json'), stateFile('usage-fable.json'),
                   ...getAgents().filter((a) => !a.error).map((a) => path.join(a.dir, 'usage.json'))];
    const windows = {};
    let checked = 0;
    for (const info of files.map((f) => readJson(f, null))) {
      if (!info || !info.unifiedWindows) continue;
      const at = Math.round((info.checked || 0) * 1000);
      checked = Math.max(checked, at);
      for (const [key, w] of Object.entries(info.unifiedWindows)) {
        if (!w || typeof w.utilization !== 'number') continue;
        if (!windows[key] || at > windows[key].checked) {
          windows[key] = { percent: Math.round(w.utilization * 100), resetsAt: (w.resetsAt || 0) * 1000, status: w.status || '', checked: at };
        }
      }
    }
    // A window whose reset time has passed has started again from zero.
    for (const w of Object.values(windows)) if (w.resetsAt && w.resetsAt < Date.now()) { w.percent = 0; w.stale = true; }
    if (!windows.seven_day) return null;
    return { week: windows.seven_day, session: windows.five_hour || null,
             fable: windows.seven_day_overage_included || null, checked };
  }

  let probe = null;
  function refresh(full) {
    if (probe) return probe;
    const bin = claudeBinary();
    if (!bin) return Promise.resolve(latest());
    const model = full ? 'claude-fable-5-2' : 'claude-haiku-5-5';   // only a Fable request reports the Fable limit
    probe = new Promise((resolve) => {
      const env = { ...process.env };
      for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete env[key];   // subscription login only
      const child = spawn(bin, ['-p', '--model', model, '--output-format', 'stream-json',
        '--verbose', '--tools', '', '--no-session-persistence', '--setting-sources', ''], { cwd: os.tmpdir(), env });
      let out = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), 60000);
      child.stdout.on('data', (d) => { out += d; });
      child.on('error', () => { clearTimeout(timer); resolve(latest()); });
      child.on('close', () => {
        clearTimeout(timer);
        for (const line of out.split('\n')) {
          try {
            const event = JSON.parse(line);
            if (event.type === 'rate_limit_event' && event.rate_limit_info) {
              writeJson(stateFile(full ? 'usage-fable.json' : 'usage.json'), { ...event.rate_limit_info, checked: Date.now() / 1000 });
            }
          } catch { /* not JSON */ }
        }
        resolve(latest());
      });
      child.stdin.end('Reply with the single word: ok');
    }).finally(() => { probe = null; });
    return probe;
  }
  return { latest, refresh };
}

module.exports = { create };
