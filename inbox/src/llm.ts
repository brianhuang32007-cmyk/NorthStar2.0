// The one LLM helper for this service (shared contract: `complete({tier, system, input, schema?})`).
// The provider comes from the user's AI settings (shared/ai.ts): OpenAI (default, Responses API with Structured
// Outputs via `zodTextFormat`), the Claude subscription through `claude -p`, OpenRouter, or a local
// OpenAI-compatible server. In MOCK mode or when the chosen provider is not set up it throws `LLMUnavailable`
// so callers fall back to heuristics and never touch the network.
import OpenAI from "openai";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { MOCK_ENV as MOCK, OPENAI_MODEL_FAST, OPENAI_MODEL_SMART } from "./config.js";
import {
  claudeCall, cliFor, compatibleClientOptions, extractJson, modelFor as routeModel, routeFor, routeReady,
  type Feature, type Route,
} from "../../shared/ai.js";

export class LLMUnavailable extends Error {
  constructor(message = "LLM unavailable (MOCK=1 or no AI provider set up)") {
    super(message);
    this.name = "LLMUnavailable";
  }
}

export type Tier = "fast" | "smart";

/** Content parts for multimodal input. Screenshots go in as base64 data URLs. */
export type InputPart =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string; detail?: "auto" | "low" | "high" };

export interface CompleteOptions<T> {
  tier: Tier;
  system: string;
  input: string | InputPart[];
  schema?: z.ZodType<T>;
  schemaName?: string;
  /** Which per-feature provider setting applies. Default: "default". */
  feature?: Feature;
}

/** False with MOCK=1 or when the feature's provider is not set up; callers then use the deterministic rules. */
export function llmAvailable(feature: Feature = "default"): boolean {
  return !MOCK && routeReady(routeFor(feature)).ok;
}

let client: OpenAI | undefined;
const compatible = new Map<string, OpenAI>();
function openaiClient(): OpenAI {
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? "" });
  return client;
}
function compatibleClient(route: Route): OpenAI {
  const o = compatibleClientOptions(route);
  const key = `${o.baseURL}|${o.apiKey}`;
  let c = compatible.get(key);
  if (!c) compatible.set(key, (c = new OpenAI(o)));
  return c;
}

export function modelFor(tier: Tier, feature: Feature = "default"): string {
  return routeModel(routeFor(feature), tier, tier === "smart" ? OPENAI_MODEL_SMART : OPENAI_MODEL_FAST);
}

function toUserContent(input: string | InputPart[]) {
  if (typeof input === "string") return input;
  return input.map((p) => (p.type === "input_image" ? { ...p, detail: p.detail ?? "auto" } : p));
}
function textOf(input: string | InputPart[]): string {
  return typeof input === "string" ? input : input.filter((p) => p.type === "input_text").map((p) => (p as { text: string }).text).join("\n\n");
}
function imagesOf(input: string | InputPart[]): string[] {
  if (typeof input === "string") return [];
  return input.flatMap((p) => (p.type === "input_image" ? [p.image_url.replace(/^data:image\/\w+;base64,/, "")] : []));
}

/** Structured call: returns the zod-validated object. Without a schema: returns the model's text. */
export async function complete<T>(opts: CompleteOptions<T> & { schema: z.ZodType<T> }): Promise<T>;
export async function complete(opts: CompleteOptions<never> & { schema?: undefined }): Promise<string>;
export async function complete<T>(opts: CompleteOptions<T>): Promise<T | string> {
  const feature = opts.feature ?? "default";
  const route = routeFor(feature);
  if (MOCK) throw new LLMUnavailable("MOCK=1: LLM calls are disabled");
  const ready = routeReady(route);
  if (!ready.ok) throw new LLMUnavailable(`LLM unavailable: ${ready.reason}`);
  const model = modelFor(opts.tier, feature);

  const cli = cliFor(route);
  if (cli) {
    const res = await claudeCall({
      cli,
      system: opts.system,
      prompt: textOf(opts.input),
      images: imagesOf(opts.input),
      model,
      jsonSchema: opts.schema ? z.toJSONSchema(opts.schema) : undefined,
    });
    if (!opts.schema) return res.text;
    return opts.schema.parse(res.structured ?? extractJson(res.text));
  }

  if (route.provider === "openrouter" || route.provider === "local") {
    const c = compatibleClient(route);
    const userContent = typeof opts.input === "string"
      ? opts.input
      : opts.input.map((p) => (p.type === "input_text"
        ? { type: "text" as const, text: p.text }
        : { type: "image_url" as const, image_url: { url: p.image_url } }));
    const messages = [
      { role: "system" as const, content: opts.system },
      { role: "user" as const, content: userContent },
    ];
    if (!opts.schema) {
      const res = await c.chat.completions.create({ model, messages });
      return res.choices[0]?.message?.content ?? "";
    }
    try {
      const res = await c.chat.completions.parse({ model, messages, response_format: zodResponseFormat(opts.schema, opts.schemaName ?? "result") });
      const parsed = res.choices[0]?.message?.parsed;
      if (parsed != null) return parsed as T;
    } catch { /* some local servers reject json_schema: ask for JSON in the prompt instead */ }
    const res = await c.chat.completions.create({
      model,
      messages: [
        { role: "system", content: `${opts.system}\n\nReply with only a JSON object matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(opts.schema))}` },
        { role: "user", content: userContent },
      ],
    });
    return opts.schema.parse(extractJson(res.choices[0]?.message?.content ?? ""));
  }

  const openai = openaiClient();
  const input = [
    { role: "system" as const, content: opts.system },
    { role: "user" as const, content: toUserContent(opts.input) },
  ];

  if (opts.schema) {
    const response = await openai.responses.parse({
      model,
      input,
      text: { format: zodTextFormat(opts.schema, opts.schemaName ?? "result") },
    });
    const parsed = response.output_parsed;
    if (parsed === null || parsed === undefined) {
      throw new Error(`LLM returned no parsable output (status ${response.status ?? "unknown"})`);
    }
    return parsed as T;
  }

  const response = await openai.responses.create({ model, input });
  return response.output_text;
}
