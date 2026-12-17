// The AI engine: a command that takes Claude Code's arguments (`claude -p ...`), runs the request on the AI account the
// person chose in Settings > AI accounts, and answers in Claude Code's format. Every feature (assistant, Inbox, Calendar,
// Plan, Search, the agents, the background services) already speaks that format, so they work with any account.
//   Claude plan   runs Claude Code itself, unchanged
//   Grok plan     runs the Grok CLI, limited to the web and Northstar's own tools
//   ChatGPT plan, and OpenAI / xAI keys   the Responses API (official openai package)
//   Claude key    the Messages API (official @anthropic-ai/sdk package)
// Keys and tokens are not here: API requests go through the app's gateway (gateway.js), which adds them.
// Built as its own file and started by the small script that index.js writes: engine.js <engine.json> <claude arguments>.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_TURNS = 60;
const SINGLE = new Set(['--model', '--system-prompt', '--output-format', '--json-schema', '--setting-sources', '--mcp-config', '--permission-mode', '--max-turns']);
const MANY = new Set(['--tools', '--allowedTools', '--add-dir']);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (SINGLE.has(argv[i])) out[argv[i]] = argv[i += 1] || '';
    else if (MANY.has(argv[i])) {
      const flag = argv[i];
      out[flag] = out[flag] || [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[flag].push(...argv[i += 1].split(',').filter(Boolean));
    }
  }
  return out;
}
const readStdin = () => new Promise((resolve) => {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { text += c; });
  process.stdin.on('end', () => resolve(text));
  process.stdin.on('error', () => resolve(text));
});

// Anything started from here stops with it: features cancel a request by stopping this process.
const children = new Set();
function start(command, args, options) {
  const child = spawn(command, args, options);
  children.add(child);
  child.on('close', () => children.delete(child));
  return child;
}
const stopAll = () => { for (const c of children) c.kill('SIGTERM'); };
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { stopAll(); process.exit(143); });

// ---------- Northstar's own tools (MCP over stdio) ----------
function toolServer(name, config) {
  const child = start(config.command, config.args || [], { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let buffer = '';
  let next = 1;
  const fail = () => { for (const w of waiting.values()) w.reject(new Error('The tool stopped.')); waiting.clear(); };
  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on('error', () => { /* reported through close */ });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buffer += c;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      let msg = null;
      try { msg = JSON.parse(buffer.slice(0, i)); } catch { /* not a message */ }
      buffer = buffer.slice(i + 1);
      const w = msg && waiting.get(msg.id);
      if (!w) continue;
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message || 'The tool failed.')); else w.resolve(msg.result);
    }
  });
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const ask = (method, params) => new Promise((resolve, reject) => { const id = next; next += 1; waiting.set(id, { resolve, reject }); send({ id, method, params }); });
  return {
    name,
    async open() {
      await ask('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'northstar', version: '1' } });
      send({ method: 'notifications/initialized' });
      this.tools = (await ask('tools/list', {})).tools || [];
      return this;
    },
    async call(tool, args) {
      try {
        const res = await ask('tools/call', { name: tool, arguments: args });
        const parts = res.content || [];
        return { text: parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n'), images: parts.filter((p) => p.type === 'image'), error: !!res.isError };
      } catch (err) { return { text: `Error: ${err.message}`, images: [], error: true }; }
    },
    close: () => child.kill('SIGTERM'),
  };
}

// ---------- the Responses API: ChatGPT plan, OpenAI and xAI keys ----------
// OpenAI only guarantees a schema whose objects are closed and list every field as required; others are sent as a guide.
function isStrict(s) {
  if (!s || typeof s !== 'object') return true;
  if (Array.isArray(s)) return s.every(isStrict);
  if (s.type === 'object' || s.properties) {
    const keys = Object.keys(s.properties || {});
    if (s.additionalProperties !== false || keys.some((k) => !(s.required || []).includes(k)) || !Object.values(s.properties || {}).every(isStrict)) return false;
  }
  return isStrict(s.items) && isStrict(s.anyOf) && Object.values(s.$defs || {}).every(isStrict);
}
function responsesApi({ job, servers, saw }) {
  const OpenAI = require('openai');
  const plan = job.account === 'chatgpt';
  const client = new (OpenAI.default || OpenAI)({ apiKey: job.gateway.token, baseURL: `${job.gateway.url}/${job.upstream}/v1`, maxRetries: plan ? 0 : 2 });
  const fn = (t) => ({ type: 'function', name: t.name, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} }, strict: false });
  const owner = new Map(servers.flatMap((s) => s.tools.map((t) => [t.name, s])));
  const user = [{ type: 'input_text', text: job.prompt }, ...job.images.map((i) => ({ type: 'input_image', image_url: `data:${i.type};base64,${i.data}` }))];
  const { $schema: _dialect, ...schema } = job.schema || {};
  const body = {
    model: job.model, store: false, stream: true, include: ['reasoning.encrypted_content'],
    // On a ChatGPT plan the system prompt goes in `instructions`, and own tools must be grouped in a namespace.
    ...(plan ? { instructions: job.system || 'Follow the instructions in the message.' } : {}),
    input: [...(plan || !job.system ? [] : [{ role: 'system', content: job.system }]), { role: 'user', content: user }],
    tools: [...(job.web ? [{ type: 'web_search' }] : []),
      ...(plan ? servers.map((s) => ({ type: 'namespace', name: s.name, description: 'Northstar\'s own tools.', tools: s.tools.map(fn) })) : servers.flatMap((s) => s.tools.map(fn)))],
    ...(job.schema ? { text: { format: { type: 'json_schema', name: 'answer', schema, strict: isStrict(schema) } } } : {}),
  };
  if (!body.tools.length) delete body.tools;

  async function request() {
    for (;;) {
      try { return await client.responses.create(body); } catch (err) {
        // Two things differ between models: encrypted reasoning and strict schemas. Try once more without the one refused.
        const why = `${err.message} ${err.param || ''}`;
        if (err.status === 400 && body.include && /encrypted|include/i.test(why)) delete body.include;
        else if (err.status === 400 && body.text && body.text.format.strict && /schema|strict|format/i.test(why)) body.text.format.strict = false;
        else throw err;
      }
    }
  }
  return {
    async turn() {
      const items = [];
      let done = null;
      for await (const ev of await request()) {
        if (ev.type === 'response.output_item.done') {
          items.push(ev.item);
          if (ev.item.type === 'web_search_call') saw('WebSearch', { query: (ev.item.action && (ev.item.action.query || ev.item.action.url)) || '' });
        } else if (ev.type === 'response.completed') done = ev.response;
        else if (ev.type === 'response.failed' || ev.type === 'error') {
          const e = (ev.response && ev.response.error) || ev;
          throw Object.assign(new Error(e.message || 'The request failed.'), { code: e.code });
        } else if (ev.type === 'response.incomplete') throw new Error('The answer was cut off.');
      }
      if (!done) throw new Error('The connection ended before the answer was complete.');
      body.input.push(...items.filter((i) => i.type !== 'reasoning' || i.encrypted_content));
      return {
        calls: items.filter((i) => i.type === 'function_call').map((i) => ({ id: i.call_id, name: i.name, server: owner.get(i.name), args: i.arguments })),
        text: items.filter((i) => i.type === 'message').flatMap((i) => i.content).filter((c) => c.type === 'output_text').map((c) => c.text).join(''),
      };
    },
    answer(results) {
      body.input.push(...results.map(({ call, text, images }) => ({ type: 'function_call_output', call_id: call.id,
        output: images.length ? [{ type: 'input_text', text }, ...images.map((i) => ({ type: 'input_image', image_url: `data:${i.mimeType};base64,${i.data}` }))] : text })));
    },
  };
}

// ---------- the Messages API: a Claude key ----------
function messagesApi({ job, servers, saw }) {
  const Anthropic = require('@anthropic-ai/sdk');
  const { transformJSONSchema } = require('@anthropic-ai/sdk/lib/transform-json-schema');
  const client = new (Anthropic.default || Anthropic)({ apiKey: job.gateway.token, baseURL: `${job.gateway.url}/${job.upstream}` });
  const image = (type, data) => ({ type: 'image', source: { type: 'base64', media_type: type, data } });
  const owner = new Map(servers.flatMap((s) => s.tools.map((t) => [t.name, s])));
  const messages = [{ role: 'user', content: [{ type: 'text', text: job.prompt }, ...job.images.map((i) => image(i.type, i.data))] }];
  const tools = [...(job.web ? [{ type: 'web_search_20260318', name: 'web_search' }, { type: 'web_fetch_20260318', name: 'web_fetch' }] : []),
    ...servers.flatMap((s) => s.tools.map((t) => ({ name: t.name, description: t.description || '', input_schema: t.inputSchema || { type: 'object', properties: {} } })))];
  let format = job.schema ? { type: 'json_schema', schema: transformJSONSchema(job.schema) } : null;
  return {
    async turn() {
      for (;;) {
        let msg;
        try {
          msg = await client.messages.stream({
            model: job.model, max_tokens: 64000, messages, ...(job.system ? { system: job.system } : {}), ...(tools.length ? { tools } : {}),
            ...(format ? { output_config: { format } } : {}),
          }).finalMessage();
        } catch (err) {
          // A schema the API cannot take, or one it will not combine with web citations: ask for the JSON in words instead.
          if (err.status !== 400 || !format || !/schema|format|citation/i.test(err.message)) throw err;
          format = null;
          messages[0].content[0].text += `\n\nAnswer with only a JSON object that matches this JSON Schema:\n${JSON.stringify(job.schema)}`;
          continue;
        }
        messages.push({ role: 'assistant', content: msg.content });
        for (const b of msg.content) if (b.type === 'server_tool_use') saw(b.name === 'web_fetch' ? 'WebFetch' : 'WebSearch', b.input || {});
        if (msg.stop_reason === 'refusal') throw new Error('Claude declined to answer that.');
        if (msg.stop_reason === 'max_tokens') throw new Error('The answer was cut off.');
        if (msg.stop_reason === 'pause_turn') continue;          // a long web search: carry on where it paused
        return {
          calls: msg.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, server: owner.get(b.name), args: b.input })),
          text: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''),
        };
      }
    },
    answer(results) {
      messages.push({ role: 'user', content: results.map(({ call, text, images, error }) => ({ type: 'tool_result', tool_use_id: call.id, is_error: error,
        content: [{ type: 'text', text: text || '(empty)' }, ...images.map((i) => image(i.mimeType, i.data))] })) });
    },
  };
}

async function runApi(job, saw) {
  const servers = [];
  try {
    for (const [name, config] of Object.entries(job.mcp)) { const s = toolServer(name, config); servers.push(s); await s.open(); }
    const api = (job.upstream === 'anthropic' ? messagesApi : responsesApi)({ job, servers, saw });
    for (let turn = 0; turn < MAX_TURNS; turn += 1) {
      const { calls, text } = await api.turn();
      if (!calls.length) return text;
      api.answer(await Promise.all(calls.map(async (call) => {
        let args = call.args;
        if (typeof args === 'string') try { args = JSON.parse(args || '{}'); } catch { return { call, text: 'Error: the arguments were not valid JSON.', images: [], error: true }; }
        saw(`mcp__${call.server ? call.server.name : 'northstar'}__${call.name}`, args);
        return { call, ...(call.server ? await call.server.call(call.name, args) : { text: `Unknown tool: ${call.name}`, images: [], error: true }) };
      })));
    }
    throw new Error('That took too many steps.');
  } finally { for (const s of servers) s.close(); }
}

// ---------- the Grok CLI ----------
// It has terminal and file tools of its own. The agent file names the only tools it gets, the permission mode refuses
// everything not listed, and it works in an empty folder without the person's other Claude or Cursor setup.
function runGrok(job, saw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'northstar-grok-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const own = Object.keys(job.mcp);
  const files = job.images.map((i, n) => { const f = path.join(work, `image-${n + 1}.${i.type.split('/')[1]}`); fs.writeFileSync(f, Buffer.from(i.data, 'base64')); return f; });
  const tools = [...(own.length ? ['search_tool', 'use_tool'] : []), ...(job.web ? ['web_search', 'web_fetch'] : []), ...(files.length ? ['read_file'] : [])];
  const servers = own.map((name) => ({ [name]: { command: job.mcp[name].command, args: job.mcp[name].args || [], env: job.mcp[name].env || {}, tool_timeout_sec: 180 } }));
  fs.writeFileSync(path.join(dir, 'agent.md'), `---\nname: northstar\ndescription: Northstar\ntools: ${tools.join(', ') || 'todo_write'}\nmcpServers: ${JSON.stringify(servers)}\n---\n${job.system || 'Follow the instructions in the message.'}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'prompt.txt'), files.length ? `${job.prompt}\n\nAttached images (read each one with read_file before answering):\n${files.map((f) => `- ${f}`).join('\n')}` : job.prompt, { mode: 0o600 });
  const args = ['--no-auto-update', '--agent', path.join(dir, 'agent.md'), '--prompt-file', path.join(dir, 'prompt.txt'), '--output-format', 'streaming-messages-json',
    '--permission-mode', 'dontAsk', '--deny', 'Bash', '--deny', 'Edit', '--deny', 'Write', '--no-subagents', '--no-memory', '--no-plan', '--max-turns', String(MAX_TURNS),
    ...own.flatMap((name) => ['--allow', `MCPTool(${name}__*)`]), ...(job.web ? ['--allow', 'WebSearch', '--allow', 'WebFetch'] : ['--disable-web-search']),
    ...(files.length ? ['--sandbox', 'strict'] : []), ...(job.model ? ['--model', job.model] : []), ...(job.schema ? ['--json-schema', JSON.stringify(job.schema)] : [])];
  const env = { ...process.env };
  delete env.XAI_API_KEY;                                                  // the plan, never a key that happens to be set
  for (const k of ['CLAUDE_AGENTS', 'CLAUDE_HOOKS', 'CLAUDE_MCPS', 'CLAUDE_RULES', 'CLAUDE_SKILLS', 'CURSOR_MCPS', 'CURSOR_RULES', 'CURSOR_HOOKS', 'CURSOR_SKILLS', 'CURSOR_AGENTS']) env[`GROK_${k}_ENABLED`] = 'false';
  return new Promise((resolve, reject) => {
    const child = start(job.bin, args, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let said = '';
    let final = null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      buffer += c;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        let ev = null;
        try { ev = JSON.parse(buffer.slice(0, i)); } catch { /* not an event */ }
        buffer = buffer.slice(i + 1);
        if (ev && ev.type === 'result') final = ev;
        for (const b of (ev && ev.type === 'assistant' && ev.message.content) || []) {
          const input = b.input || {};
          if (b.name === 'web_search') saw('WebSearch', input); else if (b.name === 'web_fetch') saw('WebFetch', input);
          else if (b.name === 'use_tool') saw(`mcp__${String(input.tool_name || '')}`, input.tool_input || {});
        }
      }
    });
    child.stderr.on('data', (c) => { said = (said + c).slice(-1000); });
    child.on('error', reject);
    child.on('close', () => {
      if (final && !final.is_error) resolve({ text: final.result || '', structured: final.structured_output });
      else reject(new Error((final && ((final.errors || []).join(' ') || final.result)) || said.trim() || 'Grok did not answer.'));
    });
  }).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

// ---------- one request ----------
function jsonIn(text) {
  for (const t of [text, (text.match(/```(?:json)?\s*([\s\S]*?)```/) || [])[1], text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    try { const v = JSON.parse(t); if (v && typeof v === 'object') return v; } catch { /* try the next reading */ }
  }
  return null;
}
// What went wrong, in words the features recognise ("not logged in", "usage limit") and a person understands.
function explain(err, name) {
  const label = name.replace(/^(Your|That)\b/, (w) => w.toLowerCase());
  const code = String(err.code || (err.error && err.error.code) || '');
  const text = String(err.message || err);
  if (/usage_limit|insufficient_quota|rate_limit/i.test(code) || err.status === 429 || /usage limit|rate limit/i.test(text)) return `usage limit reached for ${label}. ${text}`;
  if (err.status === 401 || /invalid_user|invalid_api_key/.test(code) || /not authenticated|log ?in|unauthorized/i.test(text)) return `not logged in: ${label} needs to be connected again in Settings. ${text}`;
  if (/ECONNREFUSED|fetch failed|Connection error/i.test(`${text} ${err.cause ? err.cause.code : ''}`)) return `${name} could not be reached. It works while Northstar is open and this Mac is online.`;
  return text;
}

async function main() {
  delete process.env.ELECTRON_RUN_AS_NODE;                                  // only for this process, not for what it starts
  const state = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const argv = process.argv.slice(3);
  const account = process.env.NORTHSTAR_AI_ACCOUNT || state.active;
  const info = state.accounts[account];
  if (!info || !info.ready) throw Object.assign(new Error(`${info ? info.label : 'That AI account'} is not connected. Connect it in Settings > AI accounts.`), { status: 401 });

  if (account === 'claude') {
    const child = start(info.bin, argv, { stdio: 'inherit' });
    child.on('error', () => process.exit(1));
    child.on('close', (code) => process.exit(code === null ? 1 : code));
    return;
  }

  const args = parseArgs(argv);
  const asked = args['--model'] || '';
  const tier = /haiku/i.test(asked) ? 'fast' : 'smart';
  const alias = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' };
  const named = asked && !/^(claude-|haiku$|sonnet$|opus$|fable$)/.test(asked) ? asked : '';       // a model of this account, typed in AI models
  const chosen = named || (info.models && info.models[tier]) || '';
  const tools = args['--tools'] || [];
  const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  const images = tools.includes('Read') ? (args['--add-dir'] || []).flatMap((dir) => fs.readdirSync(dir).sort().filter((f) => IMAGE[path.extname(f).toLowerCase()])
    .map((f) => ({ type: IMAGE[path.extname(f).toLowerCase()], data: fs.readFileSync(path.join(dir, f)).toString('base64') }))) : [];
  const job = {
    account, bin: info.bin, upstream: info.upstream, gateway: state.gateway, prompt: await readStdin(), system: args['--system-prompt'] || '', images,
    model: chosen || (info.upstream === 'anthropic' ? alias[asked] || asked || alias.sonnet : ''),
    web: tools.some((t) => /^Web/.test(t)), schema: args['--json-schema'] ? JSON.parse(args['--json-schema']) : null,
    mcp: args['--mcp-config'] ? JSON.parse(args['--mcp-config']).mcpServers || {} : {},
  };

  const live = args['--output-format'] === 'stream-json';
  const print = (ev) => process.stdout.write(`${JSON.stringify(ev)}\n`);
  const saw = (name, input) => { if (live) print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name, input }] } }); };
  let result;
  try {
    if (info.upstream && !state.gateway) throw new Error('Connection error');
    const { text, structured } = account === 'grok' ? await runGrok(job, saw) : { text: await runApi(job, saw) };
    const data = job.schema ? structured || jsonIn(text) : null;
    if (job.schema && !data) throw new Error('The answer was not in the expected form.');
    result = { subtype: 'success', is_error: false, result: text, ...(data ? { structured_output: data } : {}) };
  } catch (err) { result = { subtype: 'error_during_execution', is_error: true, result: explain(err, info.label) }; }
  stopAll();
  print({ type: 'result', ...result });
}

main().catch((err) => { process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: explain(err, 'Your AI account') })}\n`); process.exitCode = 1; });
