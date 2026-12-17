// One-time writing-style snapshot → knowledge/writingstyle.md (used by Magic Reply and every draft).
// Picks real examples of the user's own one-to-one messages (Gmail sent mail, Outlook sent mail, Slack DMs),
// keeping original wording and who it was to. It is not refreshed on its own; the user can edit the file and
// their edits are never overwritten (POST /writing-style/snapshot {force:true} only replaces an unedited snapshot,
// {overwrite:true} replaces anything).
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { google } from "googleapis";
import { z } from "zod";
import { googleReady, MOCK_ENV } from "../config.js";
import { outlookSentMessages } from "../connectors/outlook.js";
import { slackSentMessages } from "../connectors/slack.js";
import { getAuthedClient } from "../google/auth.js";
import { decodeBody, getHeader, stripQuotedReplies } from "../gmail/parse.js";
import { mapLimit } from "../gmail/sync.js";
import { complete, llmAvailable } from "../llm.js";
import { readKnowledge, writeKnowledge } from "../memory.js";

const FILE = "writingstyle.md";
const MARKER = /^<!-- northstar:writing-style snapshot (\S+) sha:([0-9a-f]{12}) -->$/m;

export interface Sample { channel: "email" | "slack"; to: string; recipients: number; subject?: string; body: string; at?: string }

const AUTO = /(unsubscribe|do not reply|sent from my|calendar invitation|accepted:|declined:|out of office|automatic reply)/i;

/** Pick varied, real one-to-one examples: newest first, at most 2 per recipient, short/medium/long mixed. */
export function selectExamples(samples: Sample[], max = 14): Sample[] {
  const ok = samples
    .map((s) => ({ ...s, body: s.body.replace(/\n{3,}/g, "\n\n").trim() }))
    .filter((s) => s.recipients === 1 && s.body.length >= 30 && s.body.length <= 1500 && !AUTO.test(s.body) && !AUTO.test(s.subject ?? ""))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const perRecipient = new Map<string, number>();
  const unique = ok.filter((s) => {
    const k = s.to.toLowerCase();
    const n = perRecipient.get(k) ?? 0;
    perRecipient.set(k, n + 1);
    return n < 2;
  });
  const bucket = (s: Sample) => (s.body.length < 160 ? 0 : s.body.length < 500 ? 1 : 2);
  const buckets: Sample[][] = [[], [], []];
  for (const s of unique) buckets[bucket(s)].push(s);
  const out: Sample[] = [];
  while (out.length < max && buckets.some((b) => b.length)) {
    for (const b of buckets) if (b.length && out.length < max) out.push(b.shift()!);
  }
  return out;
}

const hash = (body: string) => crypto.createHash("sha1").update(body.trim()).digest("hex").slice(0, 12);

export function renderStyleFile(examples: Sample[], summary: string[], date: string): string {
  const body = [
    "# Writing style",
    "",
    "How I write. Northstar made this once from my own sent messages; edit anything, your edits are kept.",
    "",
    ...(summary.length ? ["## Patterns", ...summary.map((s) => `- ${s}`), ""] : []),
    "## Examples",
    "",
    ...examples.flatMap((e) => [
      `### ${e.channel === "slack" ? "Slack" : "Email"} to ${e.to}${e.subject ? ` (${e.subject.slice(0, 60)})` : ""}`,
      "",
      ...e.body.split("\n").map((l) => `> ${l}`),
      "",
    ]),
  ].join("\n");
  return `<!-- northstar:writing-style snapshot ${date} sha:${hash(body)} -->\n${body}`;
}

/** "empty" | "auto" (an unedited snapshot) | "edited" (the user's own content). */
export function styleFileState(content: string): "empty" | "auto" | "edited" {
  if (!content.trim()) return "empty";
  const m = MARKER.exec(content);
  if (!m) return "edited";
  const body = content.slice(content.indexOf("\n") + 1);
  return hash(body) === m[2] ? "auto" : "edited";
}

async function gmailSent(limit = 80): Promise<Sample[]> {
  if (!googleReady()) return [];
  const gmail = google.gmail({ version: "v1", auth: await getAuthedClient() });
  const list = await gmail.users.messages.list({ userId: "me", q: "in:sent newer_than:1y -in:chats", maxResults: limit });
  const ids = (list.data.messages ?? []).map((m) => m.id!).filter(Boolean);
  const msgs = await mapLimit(ids, 5, async (id) => (await gmail.users.messages.get({ userId: "me", id, format: "full" })).data);
  return msgs.map((m) => {
    const h = m.payload?.headers ?? [];
    const to = (getHeader(h, "To") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const cc = (getHeader(h, "Cc") ?? "").split(",").filter((s) => s.trim()).length;
    return {
      channel: "email" as const, to: (to[0] ?? "").replace(/<[^>]+>/, "").trim() || to[0] || "", recipients: to.length + cc,
      subject: getHeader(h, "Subject"), body: stripQuotedReplies(decodeBody(m.payload)), at: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : undefined,
    };
  });
}

const SummarySchema = z.object({ patterns: z.array(z.string()) });

export async function snapshot(opts: { force?: boolean; overwrite?: boolean } = {}): Promise<Record<string, unknown>> {
  const current = await readKnowledge(FILE);
  if (current === undefined) throw new Error("the memory service is not running");
  const state = styleFileState(current);
  if (state === "edited" && !opts.overwrite) return { written: false, reason: "writingstyle.md has your own edits; pass overwrite to replace it" };
  if (state === "auto" && !opts.force && !opts.overwrite) return { written: false, reason: "a snapshot already exists" };
  if (MOCK_ENV) return { written: false, reason: "MOCK=1: no real sent mail to learn from" };

  const settled = await Promise.allSettled([
    gmailSent(),
    outlookSentMessages().then((xs) => xs.map((x): Sample => ({ channel: "email", to: x.to[0] ?? "", recipients: x.to.length + x.cc, subject: x.subject, body: x.body, at: x.at }))),
    slackSentMessages().then((xs) => xs.map((x): Sample => ({ channel: "slack", to: x.to, recipients: 1, body: x.text }))),
  ]);
  const samples = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const examples = selectExamples(samples);
  if (!examples.length) return { written: false, reason: "no sent one-to-one messages found (connect Gmail, Outlook or Slack)" };

  let patterns: string[] = [];
  if (llmAvailable("reply")) {
    try {
      const out = await complete({
        tier: "fast", feature: "reply", schema: SummarySchema, schemaName: "style",
        system: "Describe this person's writing style in 4 to 6 short, concrete bullets: typical length, greeting, sign-off, tone, punctuation and casing habits, and how it changes between professors/work and friends. No names or private details.",
        input: examples.map((e) => `To ${e.to} (${e.channel}):\n${e.body}`).join("\n\n---\n\n"),
      });
      patterns = out.patterns.slice(0, 6);
    } catch { /* the examples alone still work */ }
  }
  const content = renderStyleFile(examples, patterns, new Date().toISOString().slice(0, 10));
  if (!(await writeKnowledge(FILE, content))) throw new Error("could not save writingstyle.md");
  return { written: true, examples: examples.length, sources: [...new Set(examples.map((e) => e.channel))] };
}

export async function writingStyleRoutes(app: FastifyInstance): Promise<void> {
  app.get("/writing-style", async () => {
    const c = await readKnowledge(FILE);
    return { state: c === undefined ? "unknown" : styleFileState(c) };
  });
  app.post<{ Body: { force?: unknown; overwrite?: unknown } }>("/writing-style/snapshot", async (req, reply) => {
    try {
      return await snapshot({ force: req.body?.force === true, overwrite: req.body?.overwrite === true });
    } catch (err) {
      return reply.code(503).send({ error: (err as Error).message });
    }
  });
}
