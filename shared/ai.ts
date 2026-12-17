// AI provider choice, shared by the inbox and actions services (memory/ai_settings.py is the Python twin).
//
// The user picks a provider per feature in .northstar/ai.json (written by the memory service, PUT /settings/ai):
//   app         the AI account chosen in the app (Settings > AI accounts): a plan or a key. The default once the app has run.
//   chatgpt, grok   that plan, whatever the app itself uses. Like `app`, through the app's AI engine (app/src/main/ai).
//   openai      OpenAI API: the key saved in the app, else OPENAI_API_KEY.
//   claude      the user's Claude subscription through the Claude Code CLI (`claude -p`). No API key.
//   openrouter  any OpenRouter model (OPENROUTER_API_KEY), OpenAI-compatible.
//   local       a local OpenAI-compatible server: Ollama, LM Studio, llama.cpp (LOCAL_LLM_BASE_URL).
// Only node builtins here: each service brings its own `openai` and `zod`.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROVIDERS = ["app", "chatgpt", "grok", "claude", "openai", "openrouter", "local"] as const;
export type Provider = (typeof PROVIDERS)[number];
/** default: everything not listed. reply: Magic Reply + email drafts. sidekick: computer use.
 *  reading: high-volume reading of local files and screenshots (a local model fits well here).
 *  knowledge: organizing notes overnight + morning cards. quick: Summarize, Proofread. */
export const FEATURES = ["default", "reply", "sidekick", "reading", "knowledge", "quick"] as const;
export type Feature = (typeof FEATURES)[number];
export type Tier = "fast" | "smart";

export interface Route {
  provider: Provider;
  /** Model names. Empty: the provider default (OPENAI_MODEL_FAST/SMART, Claude's haiku/sonnet aliases). */
  fast?: string;
  smart?: string;
}
export interface AiSettings {
  default: Route;
  features: Partial<Record<Exclude<Feature, "default">, Route>>;
  localBaseUrl: string;
  openrouterBaseUrl: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");

export function settingsPath(): string {
  return process.env.NORTHSTAR_AI_SETTINGS
    ? path.resolve(process.env.NORTHSTAR_AI_SETTINGS)
    : path.join(REPO_ROOT, ".northstar", "ai.json");
}

export function defaultSettings(): AiSettings {
  return {
    default: { provider: engine() ? "app" : "openai" },
    features: {},
    localBaseUrl: process.env.LOCAL_LLM_BASE_URL || "http://127.0.0.1:11434/v1",
    openrouterBaseUrl: "https://openrouter.ai/api/v1",
  };
}

// ---------------------------------------------------------------- the app's AI engine
interface EngineState { active: string; gateway: { url: string; token: string } | null; openrouter: boolean; accounts: Record<string, { label: string; ready: boolean; upstream?: string }> }
/** The engine the app installed (it answers like `claude -p` on any account), or null when the app has never run here. */
function engine(): { bin: string; state: EngineState } | null {
  try {
    const at = JSON.parse(fs.readFileSync(path.join(path.dirname(settingsPath()), "engine.json"), "utf8")) as { bin: string; state: string };
    return { bin: at.bin, state: JSON.parse(fs.readFileSync(at.state, "utf8")) as EngineState };
  } catch {
    return null;
  }
}
/** The engine account behind a route, or null when the route does not use the engine. */
function accountFor(route: Route, e = engine()): string | null {
  if (route.provider === "app") return e?.state.active ?? "claude";
  if (route.provider === "chatgpt" || route.provider === "grok") return route.provider;
  return route.provider === "openai" && e?.state.accounts["key:openai"]?.ready ? "key:openai" : null;
}
export interface Cli { bin: string; account?: string }
/** The command that runs this route in Claude Code's format (claudeCall), or null for the API routes. */
export function cliFor(route: Route): Cli | null {
  if (route.provider === "claude") { const bin = claudeBin(); return bin ? { bin } : null; }
  const e = engine(), account = accountFor(route, e);
  return e && account ? { bin: e.bin, account } : null;
}
function engineReady(route: Route): { ok: boolean; reason?: string } {
  const e = engine();
  if (!e) return { ok: false, reason: "open the Northstar app once to set up AI accounts" };
  const a = e.state.accounts[accountFor(route, e)!];
  if (!a?.ready) return { ok: false, reason: `${a?.label ?? "that AI account"} is not connected (Settings > AI accounts)` };
  return a.upstream && !e.state.gateway ? { ok: false, reason: `${a.label} works while the Northstar app is open` } : { ok: true };
}

function cleanRoute(r: unknown): Route | undefined {
  if (!r || typeof r !== "object") return undefined;
  const o = r as Record<string, unknown>;
  if (!PROVIDERS.includes(o.provider as Provider)) return undefined;
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  return { provider: o.provider as Provider, fast: s(o.fast), smart: s(o.smart) };
}

/** Parse anything into valid settings; unknown or broken fields fall back to the defaults. */
export function normalizeSettings(raw: unknown): AiSettings {
  const base = defaultSettings();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  const features: AiSettings["features"] = {};
  const f = (o.features && typeof o.features === "object" ? o.features : {}) as Record<string, unknown>;
  for (const name of FEATURES) {
    if (name === "default") continue;
    const r = cleanRoute(f[name]);
    if (r) features[name] = r;
  }
  return {
    default: cleanRoute(o.default) ?? base.default,
    features,
    localBaseUrl: typeof o.localBaseUrl === "string" && o.localBaseUrl ? o.localBaseUrl : base.localBaseUrl,
    openrouterBaseUrl: typeof o.openrouterBaseUrl === "string" && o.openrouterBaseUrl ? o.openrouterBaseUrl : base.openrouterBaseUrl,
  };
}

let cached: { mtimeMs: number; file: string; value: AiSettings } | undefined;
/** Re-read when the file changes, so a provider switch in the app applies without restarting services. */
export function loadSettings(): AiSettings {
  const file = settingsPath();
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return defaultSettings();
  }
  if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached.value;
  let value: AiSettings;
  try {
    value = normalizeSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    value = defaultSettings();
  }
  cached = { mtimeMs, file, value };
  return value;
}

/** The route for a feature: its own setting, else the default route. */
export function routeFor(feature: Feature = "default", settings: AiSettings = loadSettings()): Route {
  if (feature !== "default") return settings.features[feature] ?? settings.default;
  return settings.default;
}

let claudeBinCache: string | null | undefined;
/** Path of the Claude Code CLI, or null. CLAUDE_BIN overrides; otherwise PATH and the usual install spots. */
export function claudeBin(): string | null {
  if (process.env.CLAUDE_BIN) return fs.existsSync(process.env.CLAUDE_BIN) ? process.env.CLAUDE_BIN : null;
  if (claudeBinCache !== undefined) return claudeBinCache;
  const exe = process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
  const dirs = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), "AppData", "Roaming", "npm"),
  ];
  for (const d of dirs) {
    for (const e of exe) {
      const p = path.join(d, e);
      if (d && fs.existsSync(p)) return (claudeBinCache = p);
    }
  }
  return (claudeBinCache = null);
}

/** Whether a route can be called right now, and why not. Never touches the network. */
export function routeReady(route: Route): { ok: boolean; reason?: string } {
  switch (route.provider) {
    case "app": case "chatgpt": case "grok":
      return engineReady(route);
    case "openai":
      if (accountFor(route)) return engineReady(route);
      return process.env.OPENAI_API_KEY ? { ok: true } : { ok: false, reason: "add an OpenAI key in Settings > AI accounts" };
    case "openrouter":
      if (!process.env.OPENROUTER_API_KEY && !engine()?.state.openrouter) return { ok: false, reason: "add an OpenRouter key in Settings > AI accounts" };
      return route.fast || route.smart ? { ok: true } : { ok: false, reason: "pick an OpenRouter model" };
    case "local":
      return route.fast || route.smart ? { ok: true } : { ok: false, reason: "pick a local model name" };
    case "claude":
      return claudeBin() ? { ok: true } : { ok: false, reason: "the Claude Code CLI (claude) is not installed" };
  }
}

/** Model for a tier: the route's own choice, then the other tier's, then the provider default. */
export function modelFor(route: Route, tier: Tier, openaiDefault: string): string {
  const own = tier === "smart" ? route.smart : route.fast;
  const other = tier === "smart" ? route.fast : route.smart;
  if (own) return own;
  if (route.provider === "openai" && !accountFor(route)) return openaiDefault;
  if (route.provider !== "openrouter" && route.provider !== "local") // the engine turns these two into the account's own models
    return tier === "smart" ? "sonnet" : "haiku";
  return other ?? "";
}

/** baseURL + apiKey for the OpenAI-compatible providers (openai SDK with a different base URL). */
export function compatibleClientOptions(route: Route, settings: AiSettings = loadSettings()): { baseURL: string; apiKey: string } {
  const g = engine()?.state;
  if (route.provider === "openrouter" && g?.openrouter && g.gateway) return { baseURL: `${g.gateway.url}/openrouter/api/v1`, apiKey: g.gateway.token };
  if (route.provider === "openrouter") return { baseURL: settings.openrouterBaseUrl, apiKey: process.env.OPENROUTER_API_KEY ?? "" };
  // Local servers ignore the key, but the SDK requires a non-empty one.
  return { baseURL: settings.localBaseUrl, apiKey: process.env.LOCAL_LLM_API_KEY || "local" };
}

/** OpenAI's speech to text with the key saved in the app, or null. */
export function appSpeechOptions(): { baseURL: string; apiKey: string } | null {
  const s = engine()?.state;
  return s?.gateway && s.accounts["key:openai"]?.ready ? { baseURL: `${s.gateway.url}/openai/v1`, apiKey: s.gateway.token } : null;
}

// ---------------------------------------------------------------- one request in Claude Code's format (claude -p)
export interface ClaudeCallOptions {
  /** From cliFor(route). Default: Claude Code on the Claude plan. */
  cli?: Cli | null;
  system: string;
  prompt: string;
  /** base64 PNGs (no data: prefix). Written to a temp folder the CLI may read. */
  images?: string[];
  model?: string;
  /** JSON Schema of an object: the reply comes back as `structured`. */
  jsonSchema?: object;
  timeoutMs?: number;
}

/** One headless Claude Code turn on the user's subscription. No tools except reading the attached images. */
export async function claudeCall(opts: ClaudeCallOptions): Promise<{ text: string; structured?: unknown }> {
  const bin = opts.cli?.bin ?? claudeBin();
  if (!bin) throw new Error("the Claude Code CLI (claude) is not installed");
  let dir: string | undefined;
  let prompt = opts.prompt;
  const args = ["-p", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "",
    "--disable-slash-commands", "--system-prompt", opts.system];
  if (opts.model) args.push("--model", opts.model);
  if (opts.jsonSchema) {
    // The CLI validates the schema itself and rejects a "$schema" dialect header (zod adds one).
    const { $schema: _dialect, ...schema } = opts.jsonSchema as Record<string, unknown>;
    args.push("--json-schema", JSON.stringify(schema));
  }
  if (opts.images?.length) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "northstar-img-"));
    const files = opts.images.map((b64, i) => {
      const f = path.join(dir!, `image-${i + 1}.png`);
      fs.writeFileSync(f, Buffer.from(b64, "base64"));
      return f;
    });
    args.push("--tools", "Read", "--allowedTools", "Read", "--add-dir", dir);
    prompt = `${prompt}\n\nAttached screenshots (read each one with the Read tool before answering):\n${files.map((f) => `- ${f}`).join("\n")}`;
  } else {
    args.push("--tools", "");
  }
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], env: opts.cli?.account ? { ...process.env, NORTHSTAR_AI_ACCOUNT: opts.cli.account } : process.env });
      let out = "", err = "";
      const timer = setTimeout(() => { child.kill(); reject(new Error("claude -p timed out")); }, opts.timeoutMs ?? 180_000);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 || out.trim().startsWith("{")) resolve(out);
        else reject(new Error(`claude -p exited ${code}: ${err.trim().slice(0, 300)}`));
      });
      child.stdin.end(prompt);
    });
    const res = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: unknown; subtype?: string };
    if (res.is_error) throw new Error(`the AI request failed: ${(res.result ?? res.subtype ?? "error").slice(0, 300)}`);
    return { text: res.result ?? "", structured: res.structured_output };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Pull a JSON object out of model text (plain, fenced, or with chatter around it). */
export function extractJson(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch { /* fall through */ }
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]);
    } catch { /* fall through */ }
  }
  const start = t.indexOf("{"), end = t.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
  throw new Error("model reply had no JSON object");
}

/** True when a program is on PATH (used for optional local tools). */
export function hasProgram(name: string): Promise<boolean> {
  const cmd = process.platform === "win32" ? "where" : "which";
  return new Promise((r) => execFile(cmd, [name], (e) => r(!e)));
}
