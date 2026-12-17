// Slack connector (read-only): new direct messages and @-mentions become memory events, so the overnight pass can
// fold them into notes and morning cards ("reply you owe", "where did we land on this?"). The user's own DM
// messages also feed the one-time writing-style snapshot. Nothing is ever posted to Slack.
//
// Setup: create a Slack app at api.slack.com/apps, add the User Token Scopes im:history, mpim:history,
// users:read and search:read, install it to your workspace, and put the User OAuth Token (xoxp-...) in .env as
// SLACK_USER_TOKEN.
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { DATA_DIR, MOCK_ENV } from "../config.js";
import { postEvent } from "../memory.js";

const API = "https://slack.com/api";
const FIRST_SYNC_DAYS = 3;
const MAX_CONVERSATIONS = 40;
const STATE = () => path.join(DATA_DIR, "slack_state.json");

export const slackToken = () => process.env.SLACK_USER_TOKEN ?? "";
export const slackReady = () => !MOCK_ENV && slackToken().startsWith("xox");

interface SlackState { me?: string; team?: string; latest: Record<string, string>; lastMentionTs?: string; lastSyncAt?: string }
function readState(): SlackState {
  try {
    const s = JSON.parse(fs.readFileSync(STATE(), "utf8")) as Partial<SlackState>;
    return { ...s, latest: s.latest ?? {} };
  } catch {
    return { latest: {} };
  }
}
const writeState = (s: SlackState) => fs.writeFileSync(STATE(), JSON.stringify(s, null, 2));

async function slack<T = Record<string, unknown>>(method: string, params: Record<string, string | number> = {}): Promise<T> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await fetch(`${API}/${method}?${q}`, { headers: { authorization: `Bearer ${slackToken()}` }, signal: AbortSignal.timeout(15_000) });
  const j = (await res.json()) as { ok: boolean; error?: string };
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error ?? res.status}`);
  return j as T;
}

export interface SlackMessage { user?: string; text?: string; ts: string; subtype?: string; bot_id?: string }

/** "<@U123>" mentions → "@Name", links → their label, Slack escapes → plain text. */
export function plainSlackText(text: string, names: Record<string, string>): string {
  return text
    .replace(/<@([A-Z0-9]+)>/g, (_, id) => `@${names[id] ?? "someone"}`)
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();
}

/** One memory line per conversation: who said what, newest last, and whether the user still owes a reply. */
export function conversationSummary(withName: string, msgs: SlackMessage[], me: string, names: Record<string, string>): { text: string; awaiting: boolean } {
  const human = msgs.filter((m) => !m.subtype && !m.bot_id && m.text).sort((a, b) => Number(a.ts) - Number(b.ts));
  const lines = human.slice(-8).map((m) => `${m.user === me ? "You" : names[m.user ?? ""] ?? "Them"}: ${plainSlackText(m.text ?? "", names).replace(/\s+/g, " ").slice(0, 220)}`);
  const last = human[human.length - 1];
  const awaiting = !!last && last.user !== me;
  return { text: `Slack DM with ${withName}: ${lines.join(" | ")}`.slice(0, 1200), awaiting };
}

const nameCache: Record<string, string> = {};
async function userName(id: string): Promise<string> {
  if (nameCache[id]) return nameCache[id];
  try {
    const r = await slack<{ user: { real_name?: string; name?: string; profile?: { display_name?: string } } }>("users.info", { user: id });
    nameCache[id] = r.user.profile?.display_name || r.user.real_name || r.user.name || id;
  } catch {
    nameCache[id] = id;
  }
  return nameCache[id];
}

export async function syncSlack(): Promise<{ conversations: number; mentions: number } | null> {
  if (!slackReady()) return null;
  const state = readState();
  if (!state.me) {
    const auth = await slack<{ user_id: string; team: string }>("auth.test");
    state.me = auth.user_id;
    state.team = auth.team;
  }
  const me = state.me!;
  nameCache[me] ??= "You";
  const firstOldest = String(Date.now() / 1000 - FIRST_SYNC_DAYS * 86_400);
  const convs = await slack<{ channels: { id: string; user?: string; is_im?: boolean; name?: string; updated?: number }[] }>(
    "conversations.list", { types: "im,mpim", limit: 200, exclude_archived: "true" });
  let changed = 0;
  for (const c of convs.channels.slice(0, MAX_CONVERSATIONS)) {
    const oldest = state.latest[c.id] ?? firstOldest;
    const hist = await slack<{ messages: SlackMessage[] }>("conversations.history", { channel: c.id, oldest, limit: 50 });
    if (!hist.messages.length) continue;
    const ids = [...new Set(hist.messages.map((m) => m.user).filter((u): u is string => !!u))];
    for (const id of ids) await userName(id);
    const withName = c.is_im && c.user ? nameCache[c.user] ?? "someone" : (c.name ?? "a group").replace(/^mpdm-|--\d+$/g, "").replace(/--/g, ", ");
    const { text, awaiting } = conversationSummary(withName, hist.messages, me, nameCache);
    await postEvent({
      source: "user", kind: "observation", text,
      tags: ["src:slack", `person:${withName.slice(0, 40)}`, ...(awaiting ? ["awaiting-reply"] : [])],
    });
    state.latest[c.id] = hist.messages.map((m) => m.ts).sort((a, b) => Number(b) - Number(a))[0];
    changed++;
  }
  let mentions = 0;
  try {
    const after = state.lastMentionTs ?? firstOldest;
    const found = await slack<{ messages: { matches: (SlackMessage & { channel?: { name?: string }; permalink?: string })[] } }>(
      "search.messages", { query: `<@${me}>`, sort: "timestamp", count: 20 });
    for (const m of found.messages.matches.filter((x) => Number(x.ts) > Number(after) && x.user !== me)) {
      const who = await userName(m.user ?? "");
      await postEvent({
        source: "user", kind: "observation",
        text: `Slack mention in #${m.channel?.name ?? "a channel"} by ${who}: ${plainSlackText(m.text ?? "", nameCache).slice(0, 400)}`,
        tags: ["src:slack", "mention", `person:${who.slice(0, 40)}`, "awaiting-reply"],
        ...(m.permalink ? { refs: { url: m.permalink } } : {}),
      });
      mentions++;
    }
    const newest = found.messages.matches.map((x) => x.ts).sort((a, b) => Number(b) - Number(a))[0];
    if (newest) state.lastMentionTs = newest;
  } catch {
    /* search:read not granted: DMs still work */
  }
  state.lastSyncAt = new Date().toISOString();
  writeState(state);
  return { conversations: changed, mentions };
}

/** The user's own recent 1:1 Slack messages, for writing examples: [{to, text}]. */
export async function slackSentMessages(limit = 40): Promise<{ to: string; text: string }[]> {
  if (!slackReady()) return [];
  const state = readState();
  const me = state.me ?? (await slack<{ user_id: string }>("auth.test")).user_id;
  const convs = await slack<{ channels: { id: string; user?: string }[] }>("conversations.list", { types: "im", limit: 100 });
  const out: { to: string; text: string }[] = [];
  for (const c of convs.channels.slice(0, 20)) {
    if (out.length >= limit) break;
    const hist = await slack<{ messages: SlackMessage[] }>("conversations.history", { channel: c.id, limit: 30 });
    const to = c.user ? await userName(c.user) : "someone";
    for (const m of hist.messages) {
      if (m.user === me && !m.subtype && m.text && m.text.length >= 20) out.push({ to, text: plainSlackText(m.text, nameCache) });
    }
  }
  return out.slice(0, limit);
}

export async function slackRoutes(app: FastifyInstance): Promise<void> {
  app.get("/slack/status", async () => {
    const s = readState();
    return {
      connected: slackReady(), ...(s.team ? { team: s.team } : {}), ...(s.lastSyncAt ? { lastSyncAt: s.lastSyncAt } : {}),
      ...(slackReady() ? {} : { reason: "Add SLACK_USER_TOKEN to .env (see inbox/src/connectors/slack.ts) and restart." }),
    };
  });
  app.post("/slack/sync", async (_req, reply) => {
    if (!slackReady()) return reply.code(400).send({ error: "Slack is not connected" });
    return syncSlack();
  });
}
