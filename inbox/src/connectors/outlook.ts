// Outlook / Microsoft 365 connector (Microsoft Graph). Reads mail and calendar into the same cache Gmail uses,
// so triage, briefings, deadlines and the calendar planner work the same. Replies become Outlook DRAFTS only:
// nothing is ever sent from Outlook.
//
// Setup: register a free app at entra.microsoft.com → App registrations → "Personal Microsoft accounts and work
// or school", platform "Mobile and desktop", redirect URI http://127.0.0.1:7702/outlook/callback. Put its
// Application (client) ID in .env as MS_CLIENT_ID (no secret needed: sign-in uses PKCE). MS_TENANT defaults to
// "common".
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { DATA_DIR, HOST, MOCK_ENV, PORT } from "../config.js";
import { stripQuotedReplies, stripSignature } from "../gmail/parse.js";
import { mergeEmails } from "../gmail/sync.js";
import { postEvent } from "../memory.js";
import { getCache, updateCache } from "../store.js";
import type { CachedEmail, CachedEvent } from "../types.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPES = ["offline_access", "User.Read", "Mail.ReadWrite", "Calendars.Read"];
const TOKENS = () => path.join(DATA_DIR, "outlook_tokens.json");
const MAIL_DAYS = 7;
const CAL_PAST_DAYS = 1;
const CAL_NEXT_DAYS = 14;
export const OUTLOOK_PREFIX = "outlook:";

export const msClientId = () => process.env.MS_CLIENT_ID ?? "";
const tenant = () => process.env.MS_TENANT || "common";
const redirectUri = () => process.env.MS_REDIRECT_URI || `http://${HOST}:${PORT}/outlook/callback`;
const authBase = () => `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0`;

interface Tokens { access_token: string; refresh_token?: string; expires_at: number; email?: string }

function readTokens(): Tokens | null {
  try {
    const t = JSON.parse(fs.readFileSync(TOKENS(), "utf8")) as Tokens;
    return t?.access_token ? t : null;
  } catch {
    return null;
  }
}
function writeTokens(t: Tokens): void {
  fs.writeFileSync(TOKENS(), JSON.stringify(t, null, 2), { mode: 0o600 });
}

export const outlookConfigured = () => msClientId() !== "";
export const outlookReady = () => !MOCK_ENV && outlookConfigured() && readTokens() !== null;

// ---------------------------------------------------------------- sign-in (authorization code + PKCE)
const pending = new Map<string, { verifier: string; at: number }>();

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function outlookAuthUrl(): string {
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(16).toString("base64url");
  pending.set(state, { verifier, at: Date.now() });
  const q = new URLSearchParams({
    client_id: msClientId(), response_type: "code", redirect_uri: redirectUri(), response_mode: "query",
    scope: SCOPES.join(" "), state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
  });
  return `${authBase()}/authorize?${q}`;
}

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${authBase()}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: msClientId(), scope: SCOPES.join(" "), ...body }),
  });
  const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !j.access_token) throw new Error(j.error_description?.split("\n")[0] ?? `token request failed (${res.status})`);
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
}

async function finishSignIn(code: string, state: string): Promise<void> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.at > 15 * 60_000) throw new Error("This sign-in link expired. Start again from Northstar.");
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), code_verifier: p.verifier });
  writeTokens(t);
  const me = (await graph("/me?$select=mail,userPrincipalName")) as { mail?: string; userPrincipalName?: string };
  writeTokens({ ...t, email: me.mail ?? me.userPrincipalName });
}

async function accessToken(): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error("Outlook is not connected");
  if (t.expires_at - 60_000 > Date.now()) return t.access_token;
  if (!t.refresh_token) throw new Error("Outlook sign-in expired: connect Outlook again");
  const fresh = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token });
  writeTokens({ ...fresh, refresh_token: fresh.refresh_token ?? t.refresh_token, email: t.email });
  return fresh.access_token;
}

async function graph(pathAndQuery: string, init: RequestInit & { prefer?: string } = {}): Promise<unknown> {
  const headers: Record<string, string> = { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" };
  if (init.prefer) headers.prefer = init.prefer;
  const res = await fetch(pathAndQuery.startsWith("http") ? pathAndQuery : `${GRAPH}${pathAndQuery}`, { ...init, headers });
  if (res.status === 204) return {};
  const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new Error(`Microsoft Graph ${res.status}: ${j.error?.message ?? "request failed"}`);
  return j;
}

// ---------------------------------------------------------------- mapping (pure, tested)
export interface GraphMessage {
  id: string; conversationId?: string; subject?: string | null; bodyPreview?: string; receivedDateTime?: string;
  isRead?: boolean; from?: { emailAddress?: { name?: string; address?: string } };
  toRecipients?: { emailAddress?: { name?: string; address?: string } }[];
  ccRecipients?: { emailAddress?: { address?: string } }[];
  body?: { contentType?: string; content?: string };
  internetMessageHeaders?: { name: string; value: string }[];
}
export interface GraphEvent {
  id: string; subject?: string | null; isAllDay?: boolean; bodyPreview?: string;
  start?: { dateTime: string; timeZone?: string }; end?: { dateTime: string; timeZone?: string };
  location?: { displayName?: string };
}

export function mapOutlookMessage(m: GraphMessage): CachedEmail {
  const body = stripSignature(stripQuotedReplies((m.body?.content ?? m.bodyPreview ?? "").replace(/\r\n/g, "\n"))).trim();
  const unsub = m.internetMessageHeaders?.find((h) => h.name.toLowerCase() === "list-unsubscribe")?.value.match(/<(https?:[^>]+)>/)?.[1];
  return {
    id: OUTLOOK_PREFIX + m.id,
    threadId: OUTLOOK_PREFIX + (m.conversationId ?? m.id),
    from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || "",
    fromEmail: m.from?.emailAddress?.address ?? "",
    to: (m.toRecipients ?? []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
    subject: m.subject ?? "",
    receivedAt: m.receivedDateTime ?? new Date().toISOString(),
    snippet: (m.bodyPreview ?? body).replace(/\s+/g, " ").slice(0, 200),
    bodyText: body.slice(0, 20_000),
    labels: ["INBOX", ...(m.isRead ? [] : ["UNREAD"]), "OUTLOOK"],
    ...(unsub ? { listUnsubscribe: unsub } : {}),
    opened: m.isRead === true,
  };
}

/** Graph returns UTC times without a zone suffix when asked for UTC. */
const utc = (s: string) => (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(/\.\d+$/, "")}Z`);

export function mapOutlookEvent(e: GraphEvent): CachedEvent {
  return {
    id: OUTLOOK_PREFIX + e.id,
    title: e.subject ?? "(no title)",
    start: new Date(utc(e.start?.dateTime ?? "")).toISOString(),
    end: new Date(utc(e.end?.dateTime ?? e.start?.dateTime ?? "")).toISOString(),
    ...(e.isAllDay ? { allDay: true } : {}),
    ...(e.location?.displayName ? { location: e.location.displayName } : {}),
    ...(e.bodyPreview ? { description: e.bodyPreview.slice(0, 500) } : {}),
  };
}

// ---------------------------------------------------------------- sync
export async function syncOutlook(): Promise<{ emails: number; events: number } | null> {
  if (!outlookReady()) return null;
  const since = new Date(Date.now() - MAIL_DAYS * 86_400_000).toISOString();
  const sel = "id,conversationId,subject,bodyPreview,receivedDateTime,isRead,from,toRecipients,ccRecipients,body,internetMessageHeaders";
  const mail = (await graph(
    `/me/mailFolders/inbox/messages?$top=100&$orderby=receivedDateTime desc&$filter=receivedDateTime ge ${since}&$select=${sel}`,
    { prefer: 'outlook.body-content-type="text"' },
  )) as { value?: GraphMessage[] };
  const emails = (mail.value ?? []).map(mapOutlookMessage);

  const start = new Date(Date.now() - CAL_PAST_DAYS * 86_400_000).toISOString();
  const end = new Date(Date.now() + CAL_NEXT_DAYS * 86_400_000).toISOString();
  const cal = (await graph(
    `/me/calendarView?startDateTime=${start}&endDateTime=${end}&$top=200&$select=id,subject,isAllDay,bodyPreview,start,end,location`,
    { prefer: 'outlook.timezone="UTC"' },
  )) as { value?: GraphEvent[] };
  const events = (cal.value ?? []).map(mapOutlookEvent);

  const cache = getCache();
  const known = new Set(cache.emails.map((e) => e.id));
  const merged = mergeEmails(cache.emails, emails);
  const otherEvents = cache.events.filter((e) => !e.id.startsWith(OUTLOOK_PREFIX));
  updateCache({ emails: merged, events: [...otherEvents, ...events].sort((a, b) => a.start.localeCompare(b.start)) });
  const fresh = emails.filter((e) => !known.has(e.id)).length;
  if (fresh) await postEvent({ source: "gmail", kind: "observation", text: `Synced ${fresh} new Outlook emails`, tags: ["sync", "outlook"] });
  return { emails: emails.length, events: events.length };
}

/** Sent Outlook mail for the writing-style snapshot: [{to, subject, body, at}]. */
export async function outlookSentMessages(limit = 80): Promise<{ to: string[]; cc: number; subject: string; body: string; at: string }[]> {
  if (!outlookReady()) return [];
  const res = (await graph(
    `/me/mailFolders/sentitems/messages?$top=${limit}&$orderby=sentDateTime desc&$select=subject,body,toRecipients,ccRecipients,sentDateTime`,
    { prefer: 'outlook.body-content-type="text"' },
  )) as { value?: (GraphMessage & { sentDateTime?: string })[] };
  return (res.value ?? []).map((m) => ({
    to: (m.toRecipients ?? []).map((r) => r.emailAddress?.address ?? "").filter(Boolean),
    cc: (m.ccRecipients ?? []).length,
    subject: m.subject ?? "",
    body: stripQuotedReplies((m.body?.content ?? "").replace(/\r\n/g, "\n")).trim(),
    at: m.sentDateTime ?? "",
  }));
}

/** Approving a reply to an Outlook email makes an Outlook draft in the thread. It is never sent from here. */
export async function createOutlookReplyDraft(emailId: string, body: string): Promise<{ draftId: string; webLink?: string }> {
  const id = emailId.replace(OUTLOOK_PREFIX, "");
  const draft = (await graph(`/me/messages/${encodeURIComponent(id)}/createReply`, {
    method: "POST", body: JSON.stringify({ comment: body }),
  })) as { id: string; webLink?: string };
  return { draftId: draft.id, webLink: draft.webLink };
}

// ---------------------------------------------------------------- routes
export async function outlookRoutes(app: FastifyInstance): Promise<void> {
  app.get("/outlook/status", async () => {
    const t = readTokens();
    return {
      configured: outlookConfigured(), connected: !!t, ...(t?.email ? { email: t.email } : {}),
      ...(outlookConfigured() ? {} : { reason: "Add MS_CLIENT_ID to .env (see inbox/src/connectors/outlook.ts) and restart." }),
    };
  });
  app.get("/outlook/auth/url", async (_req, reply) => {
    if (!outlookConfigured()) return reply.code(400).send({ url: "", error: "MS_CLIENT_ID is not set" });
    return { url: outlookAuthUrl() };
  });
  app.get<{ Querystring: { code?: string; state?: string; error_description?: string } }>("/outlook/callback", async (req, reply) => {
    const html = (title: string, msg: string) => reply.type("text/html; charset=utf-8").send(
      `<!doctype html><meta charset="utf-8"><title>Northstar</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh">` +
      `<main style="max-width:26rem;text-align:center"><h1 style="font-size:1.2rem">${title}</h1><p>${msg.replace(/[<>&]/g, "")}</p></main>`);
    if (!req.query.code || !req.query.state) return html("Outlook was not connected", req.query.error_description ?? "No code came back.");
    try {
      await finishSignIn(req.query.code, req.query.state);
      syncOutlook().catch(() => {});
      return html("Outlook connected", "You can close this tab and go back to Northstar.");
    } catch (err) {
      return html("Outlook was not connected", (err as Error).message);
    }
  });
  app.post("/outlook/disconnect", async () => {
    fs.rmSync(TOKENS(), { force: true });
    const c = getCache();
    updateCache({
      emails: c.emails.filter((e) => !e.id.startsWith(OUTLOOK_PREFIX)),
      events: c.events.filter((e) => !e.id.startsWith(OUTLOOK_PREFIX)),
    });
    return { ok: true };
  });
  app.post("/outlook/sync", async (_req, reply) => {
    if (!outlookReady()) return reply.code(400).send({ error: "Outlook is not connected" });
    return syncOutlook();
  });
}
