// Quick actions behind global hotkeys (the app's main process calls these):
//   POST /quick/summarize   {image?, text?, url?}           → {summary}      "quick" AI route
//   POST /quick/proofread   {text}                          → {text, changed} "quick" AI route
//   POST /quick/reply       {image, instructions?}          → {draft}        "reply" AI route, unsent draft
//   POST /quick/transcribe  {audio (base64), mime?}         → {text}         OpenAI or a local Whisper server
//   POST /quick/keys        {combo: "copy"|"paste"}         presses the platform shortcut (Cmd on macOS, Ctrl elsewhere)
// Images are base64 PNG/JPEG without the data: prefix. Nothing here sends a message or clicks anything else.
import type { FastifyInstance } from "fastify";
import OpenAI, { toFile } from "openai";
import { appSpeechOptions } from "../../../shared/ai.js";
import { z } from "zod";
import { MEMORY_URL, MOCK } from "../config.js";
import { complete, llmAvailable } from "../llm.js";
import { getContext } from "../memory.js";

const MAX_TEXT = 60_000;
const str = (v: unknown, max = MAX_TEXT) => (typeof v === "string" ? v.slice(0, max) : "");

// ---------------------------------------------------------------- YouTube transcripts (no account needed)
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1, 12) || null;
    if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === "/watch") return u.searchParams.get("v");
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/);
      return m ? m[1] : null;
    }
  } catch { /* not a URL */ }
  return null;
}

export function captionXmlToText(xml: string): string {
  const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return [...xml.matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/g)]
    .map((m) => decode(decode(m[1].replace(/<[^>]+>/g, ""))).trim()).filter(Boolean).join(" ");
}

/** Best effort: the video's own caption track (English first). Null when there is none or YouTube blocks it. */
export async function youtubeTranscript(url: string): Promise<string | null> {
  const id = youtubeId(url);
  if (!id) return null;
  try {
    const page = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, {
      headers: { "accept-language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(10_000),
    }).then((r) => r.text());
    const m = page.match(/"captionTracks":(\[.*?\])/);
    if (!m) return null;
    const tracks = JSON.parse(m[1]) as { baseUrl: string; languageCode?: string }[];
    const track = tracks.find((t) => t.languageCode?.startsWith("en")) ?? tracks[0];
    if (!track?.baseUrl) return null;
    const xml = await fetch(track.baseUrl, { signal: AbortSignal.timeout(10_000) }).then((r) => r.text());
    const text = captionXmlToText(xml);
    return text ? text.slice(0, MAX_TEXT) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- prompts
const SUMMARIZE_SYSTEM = [
  "You summarize what the user is looking at: a document, a web page, a video transcript, or a conversation.",
  "Lead with the one-sentence gist, then 3 to 6 short bullets with the facts, decisions, numbers, dates and asks that matter.",
  "For a conversation, say who wants what from the user and what is still open. End with 'Next:' and the user's next step if there is one.",
  "Use only what is in the material. Plain text, no headings.",
].join(" ");

const ProofreadSchema = z.object({ text: z.string(), changed: z.boolean() });
const PROOFREAD_SYSTEM = [
  "Proofread the user's text. Fix spelling, grammar, punctuation and obvious typos only.",
  "Keep their wording, tone, language, line breaks, emoji, links and formatting. Do not rewrite for style, do not add or remove content.",
  "Return the full corrected text, and changed=false if nothing needed fixing.",
].join(" ");

const ReplySchema = z.object({ draft: z.string(), note: z.string().nullable() });
const REPLY_SYSTEM = [
  "You draft the user's reply in the conversation shown in the screenshot (email, chat, social message or comment box).",
  "Work out who they are replying to and what was asked. Use what you know about the user and their plans to answer with real details; never invent facts, dates or commitments you were not given.",
  "Write in the user's own voice, matching the examples in their writing style notes: length, greeting, sign-off, punctuation, casing.",
  "Return only the reply text in draft (no subject line, no quotes of the thread). If something is needed that you do not know, write the reply without it and put a short reminder in note; otherwise note is null.",
].join(" ");

async function writingStyle(): Promise<string> {
  try {
    const r = await fetch(`${MEMORY_URL}/knowledge/writingstyle.md`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return "";
    const j = (await r.json()) as { content?: string };
    return (j.content ?? "").slice(0, 6000);
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- speech to text
/** OpenAI (OPENAI_API_KEY) or any OpenAI-compatible Whisper server (LOCAL_STT_BASE_URL, e.g. whisper.cpp, speaches). */
export function sttConfig(): { baseURL?: string; apiKey: string; model: string } | null {
  const local = process.env.LOCAL_STT_BASE_URL;
  if (local) return { baseURL: local, apiKey: process.env.LOCAL_STT_API_KEY || "local", model: process.env.LOCAL_STT_MODEL || "whisper-1" };
  const saved = appSpeechOptions();
  if (saved) return { ...saved, model: process.env.OPENAI_STT_MODEL || "gpt-4o-mini-transcribe" };
  if (process.env.OPENAI_API_KEY) return { apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_STT_MODEL || "gpt-4o-mini-transcribe" };
  return null;
}

// ---------------------------------------------------------------- routes
export default async function quickRoutes(app: FastifyInstance) {
  app.get("/quick/status", async () => ({
    quick: llmAvailable("quick"), reply: llmAvailable("reply"), transcribe: !MOCK && sttConfig() !== null,
  }));

  app.post<{ Body: { image?: unknown; text?: unknown; url?: unknown } }>("/quick/summarize", async (req, reply) => {
    if (!llmAvailable("quick")) return reply.code(503).send({ error: "Set up an AI provider for quick actions first." });
    const image = str(req.body?.image, 20_000_000);
    let text = str(req.body?.text);
    const url = str(req.body?.url, 2000);
    let source = text ? "selection" : "screen";
    if (url && youtubeId(url)) {
      const t = await youtubeTranscript(url);
      if (t) { text = `${text}\n\nVideo transcript:\n${t}`.trim(); source = "video"; }
    }
    if (!image && !text) return reply.code(400).send({ error: "nothing to summarize" });
    const summary = await complete({
      tier: "fast", feature: "quick", system: SUMMARIZE_SYSTEM,
      input: [url ? `Page: ${url}` : "", text ? `Material:\n${text}` : "Material: the screenshot."].filter(Boolean).join("\n\n"),
      images: image ? [image] : undefined,
    });
    return { summary: summary.trim(), source };
  });

  app.post<{ Body: { text?: unknown } }>("/quick/proofread", async (req, reply) => {
    const text = str(req.body?.text);
    if (!text.trim()) return reply.code(400).send({ error: "select some text first" });
    if (!llmAvailable("quick")) return reply.code(503).send({ error: "Set up an AI provider for quick actions first." });
    const out = await complete({ tier: "fast", feature: "quick", system: PROOFREAD_SYSTEM, input: text, schema: ProofreadSchema, schemaName: "proofread" });
    // Keep the user's surrounding whitespace exactly (selections often end in a newline).
    const lead = text.match(/^\s*/)![0], trail = text.match(/\s*$/)![0];
    const fixed = lead + out.text.trim() + trail;
    return { text: out.changed ? fixed : text, changed: out.changed && fixed !== text };
  });

  app.post<{ Body: { image?: unknown; instructions?: unknown; app?: unknown } }>("/quick/reply", async (req, reply) => {
    const image = str(req.body?.image, 20_000_000);
    if (!image) return reply.code(400).send({ error: "a screenshot is required" });
    if (!llmAvailable("reply")) return reply.code(503).send({ error: "Set up an AI provider for Magic Reply first." });
    const instructions = str(req.body?.instructions, 2000);
    const appName = str(req.body?.app, 100);
    const [ctx, style] = await Promise.all([getContext(`${instructions} ${appName} reply message`.trim()), writingStyle()]);
    const out = await complete({
      tier: "smart", feature: "reply", system: REPLY_SYSTEM, schema: ReplySchema, schemaName: "reply", images: [image],
      input: [
        appName ? `App: ${appName}` : "",
        instructions ? `What the user wants to say: ${instructions}` : "The user gave no instructions: reply to the latest message addressed to them.",
        style ? `Writing style notes and examples (writingstyle.md):\n${style}` : "",
        `What we know about the user:\n${[...ctx.snippets, ...ctx.knowledge].map((s) => `- ${s}`).join("\n") || "(nothing yet)"}`,
      ].filter(Boolean).join("\n\n"),
    });
    return { draft: out.draft.trim(), note: out.note };
  });

  app.post<{ Body: { audio?: unknown; mime?: unknown; language?: unknown } }>("/quick/transcribe", async (req, reply) => {
    const cfg = MOCK ? null : sttConfig();
    if (!cfg) return reply.code(503).send({ error: "Voice needs an OpenAI API key (Settings > AI accounts) or a local Whisper server (LOCAL_STT_BASE_URL)." });
    const audio = str(req.body?.audio, 30_000_000);
    if (!audio) return reply.code(400).send({ error: "no audio" });
    const mime = str(req.body?.mime, 60) || "audio/webm";
    const ext = mime.includes("ogg") ? "ogg" : mime.includes("wav") ? "wav" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : "webm";
    const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });
    const file = await toFile(Buffer.from(audio, "base64"), `dictation.${ext}`, { type: mime });
    const language = str(req.body?.language, 10) || undefined;
    const res = await client.audio.transcriptions.create({ file, model: cfg.model, ...(language ? { language } : {}) });
    return { text: (res.text ?? "").trim() };
  });

  app.post<{ Body: { combo?: unknown } }>("/quick/keys", async (req, reply) => {
    const combo = req.body?.combo === "copy" ? "cmd+c" : req.body?.combo === "paste" ? "cmd+v" : null;
    if (!combo) return reply.code(400).send({ error: 'combo must be "copy" or "paste"' });
    if (MOCK) return { ok: true, mock: true };
    const { pressKeys } = await import("../desktop/input.js");
    // pressKeys maps cmd to ctrl on Windows and Linux.
    await pressKeys(process.platform === "darwin" ? combo : combo.replace("cmd", "ctrl"));
    return { ok: true };
  });
}
