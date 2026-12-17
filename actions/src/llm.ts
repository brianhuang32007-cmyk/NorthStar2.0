// The ONLY place that talks to a model provider. The provider comes from the user's AI settings (shared/ai.ts):
// OpenAI (default), the Claude subscription through `claude -p`, OpenRouter, or a local OpenAI-compatible server.
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
import { MOCK, MODEL_FAST, MODEL_SMART } from "./config.js";
import {
  claudeCall, cliFor, compatibleClientOptions, extractJson, modelFor, routeFor, routeReady,
  type Feature, type Route,
} from "../../shared/ai.js";

export type { Feature } from "../../shared/ai.js";

const clients = new Map<string, OpenAI>();
function clientFor(route: Route): OpenAI {
  const o = route.provider === "openai"
    ? { apiKey: process.env.OPENAI_API_KEY ?? "", baseURL: undefined }
    : compatibleClientOptions(route);
  const key = `${o.baseURL ?? "openai"}|${o.apiKey}`;
  let c = clients.get(key);
  if (!c) clients.set(key, (c = new OpenAI(o)));
  return c;
}

/** False in MOCK mode or when the feature's provider is not set up. Callers must have a non-LLM fallback. */
export function llmAvailable(feature: Feature = "default"): boolean {
  if (MOCK) return false;
  const route = routeFor(feature);
  // Before AI settings existed, OPENAI_MODEL_* had to be set too: keep that rule for the OpenAI route.
  if (route.provider === "openai" && !cliFor(route) && !(route.fast || route.smart || MODEL_FAST || MODEL_SMART)) return false;
  return routeReady(route).ok;
}

export interface CompleteArgs<S extends z.ZodType | undefined = undefined> {
  tier: "fast" | "smart";
  system: string;
  input: string;
  /** zod schema → Structured Outputs. The root must be a z.object(). */
  schema?: S;
  /** Name for the JSON schema (letters/underscores). */
  schemaName?: string;
  /** base64 PNGs (no data: prefix) sent as image_url parts. */
  images?: string[];
  /** Which per-feature provider setting applies. Default: "default". */
  feature?: Feature;
}

export async function complete<S extends z.ZodType>(
  args: CompleteArgs<S> & { schema: S },
): Promise<z.infer<S>>;
export async function complete(args: CompleteArgs<undefined>): Promise<string>;
export async function complete(args: CompleteArgs<any>): Promise<unknown> {
  const feature: Feature = args.feature ?? "default";
  if (!llmAvailable(feature)) throw new Error(`LLM unavailable (MOCK=1 or the ${feature} AI provider is not set up)`);
  const route = routeFor(feature);
  const model = modelFor(route, args.tier, args.tier === "smart" ? MODEL_SMART || MODEL_FAST : MODEL_FAST || MODEL_SMART);
  if (!model) throw new Error(`no ${args.tier} model is set for the ${route.provider} provider`);

  const cli = cliFor(route);
  if (cli) {
    const res = await claudeCall({
      cli,
      system: args.system,
      prompt: args.input,
      images: args.images,
      model,
      jsonSchema: args.schema ? z.toJSONSchema(args.schema) : undefined,
    });
    if (!args.schema) return res.text;
    return args.schema.parse(res.structured ?? extractJson(res.text));
  }

  const client = clientFor(route);
  const userContent: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    { type: "text", text: args.input },
    ...(args.images ?? []).map((b64) => ({
      type: "image_url" as const,
      image_url: { url: `data:image/png;base64,${b64}` },
    })),
  ];
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: args.system },
    { role: "user", content: userContent },
  ];

  if (args.schema) {
    try {
      const res = await client.chat.completions.parse({
        model,
        messages,
        response_format: zodResponseFormat(args.schema, args.schemaName ?? "result"),
      });
      const msg = res.choices[0]?.message;
      if (msg?.parsed) return msg.parsed;
      if (route.provider === "openai") throw new Error(`Model returned no structured output: ${msg?.refusal ?? "empty"}`);
    } catch (err) {
      if (route.provider === "openai") throw err;
      // Some local / OpenRouter models reject json_schema: ask for JSON in the prompt instead.
    }
    const res = await client.chat.completions.create({
      model,
      messages: [
        { role: "system", content: `${args.system}\n\nReply with only a JSON object matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(args.schema))}` },
        { role: "user", content: userContent },
      ],
    });
    return args.schema.parse(extractJson(res.choices[0]?.message?.content ?? ""));
  }
  const res = await client.chat.completions.create({ model, messages });
  return res.choices[0]?.message?.content ?? "";
}
