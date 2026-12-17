// Northstar agent store API (web-standard Request → Response, so the same code runs on Vercel and locally).
//
// GET  /api/listings?search=&category=     public listings (owned: true when the caller bought it)
// GET  /api/listings/:id                   one listing
// POST /api/listings                       publish   {spec, priceCents, color, publisherName}     (auth)
// PUT  /api/listings/:id                   update    (owner)          DELETE /api/listings/:id   (owner)
// POST /api/listings/:id/acquire           free or already bought → {listing with spec}; paid → {checkoutUrl}
// GET  /api/me                             {userId, owned, published}                           (auth)
// POST /api/stripe/webhook                 Stripe: checkout.session.completed → purchase paid
// GET  /                 /agents/:slug     public web pages (share links)
//
// Auth: "Authorization: Bearer <install key>". Each Northstar install makes a random key; the store only keeps
// its hash, so there are no accounts or passwords. Payments go to the store owner's Stripe account.
import Stripe from "stripe";
import { getDb, newId, toPublic, userId, type AgentSpec, type Listing } from "./db.js";

export const TOOLS = new Set(["knowledge_search", "recent_activity", "emails_recent", "email_read", "calendar_upcoming",
  "calendar_create_event", "email_draft_reply", "web_research", "sidekick_task", "remember", "notify"]);
export const CATEGORIES = ["Productivity", "Email", "Calendar", "School", "Career", "Research", "Personal", "Other"];
const ALWAYS_APPROVE = ["calendar_create_event", "email_draft_reply", "sidekick_task"];
const COLORS = new Set(["#FF8A3D", "#FF3DA5", "#8B5CF6", "#3B82F6", "#22D3EE", "#E26D45"]);
const TRIGGERS = new Set(["schedule", "interval", "new_email", "manual"]);
const DAYS = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
  "access-control-allow-headers": "authorization,content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });
const fail = (status: number, error: string) => json({ error }, status);

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function caller(req: Request): string | null {
  const m = /^Bearer\s+([A-Za-z0-9_-]{32,128})$/.exec(req.headers.get("authorization") ?? "");
  return m ? userId(m[1]) : null;
}
function requireCaller(req: Request): string {
  const id = caller(req);
  if (!id) throw new HttpError(401, "missing install key");
  return id;
}

const str = (v: unknown, max: number, field: string, min = 1): string => {
  if (typeof v !== "string" || v.trim().length < min) throw new HttpError(400, `${field} is required`);
  return v.trim().slice(0, max);
};

/** Only the documented spec fields, size-limited, tools from the catalog, outside actions behind approval. */
export function validateSpec(raw: unknown): AgentSpec {
  const s = (raw ?? {}) as Record<string, unknown>;
  const tools = Array.isArray(s.tools) ? [...new Set(s.tools.filter((t): t is string => typeof t === "string" && TOOLS.has(t)))] : [];
  if (!tools.length) throw new HttpError(400, "spec.tools must list at least one known tool");
  const triggers = (Array.isArray(s.triggers) ? s.triggers : []).slice(0, 5).map((t) => {
    const o = (t ?? {}) as Record<string, unknown>;
    if (typeof o.type !== "string" || !TRIGGERS.has(o.type)) throw new HttpError(400, "unknown trigger type");
    return {
      type: o.type,
      time: typeof o.time === "string" && /^\d{1,2}:\d{2}$/.test(o.time) ? o.time : null,
      days: Array.isArray(o.days) ? o.days.filter((d): d is string => typeof d === "string" && DAYS.has(d)) : null,
      minutes: typeof o.minutes === "number" ? Math.max(15, Math.min(1440, Math.round(o.minutes))) : null,
    };
  });
  if (!triggers.length) triggers.push({ type: "manual", time: null, days: null, minutes: null });
  const approval = Array.isArray(s.approval) ? s.approval.filter((t): t is string => typeof t === "string" && tools.includes(t)) : [];
  return {
    name: str(s.name, 40, "spec.name"),
    tagline: str(s.tagline, 120, "spec.tagline"),
    description: str(s.description, 800, "spec.description"),
    category: typeof s.category === "string" && CATEGORIES.includes(s.category) ? s.category : "Other",
    instructions: str(s.instructions, 6000, "spec.instructions", 20),
    triggers, tools,
    approval: [...new Set([...approval, ...ALWAYS_APPROVE.filter((t) => tools.includes(t))])],
  };
}

function price(v: unknown): number {
  const n = Math.round(Number(v ?? 0));
  if (!Number.isFinite(n) || n < 0 || n > 50_000) throw new HttpError(400, "priceCents must be between 0 and 50000");
  if (n > 0 && n < 99) throw new HttpError(400, "paid agents cost at least $0.99");
  return n;
}

const slugify = (name: string, id: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "agent"}-${id.slice(-6)}`;

function stripe(): Stripe | null {
  return process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
}
const origin = (req: Request) => process.env.STORE_URL ?? new URL(req.url).origin;

// ---------------------------------------------------------------- handlers
async function listListings(req: Request) {
  const u = new URL(req.url);
  const db = getDb();
  const me = caller(req);
  const owned = me ? new Set((await db.purchases(me)).filter((p) => p.status === "paid").map((p) => p.listingId)) : new Set<string>();
  const list = await db.listings({ search: u.searchParams.get("search") ?? undefined, category: u.searchParams.get("category") ?? undefined });
  const sort = u.searchParams.get("sort") ?? "popular";
  list.sort((a, b) => (sort === "new" ? b.createdAt.localeCompare(a.createdAt) : b.installs - a.installs || b.updatedAt.localeCompare(a.updatedAt)));
  return json(list.map((l) => ({ ...toPublic(l), owned: owned.has(l.id) || l.publisherId === me, mine: l.publisherId === me })));
}

async function publish(req: Request) {
  const me = requireCaller(req);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const spec = validateSpec(body.spec);
  const id = newId("lst");
  const now = new Date().toISOString();
  const l: Listing = {
    id, slug: slugify(spec.name, id), name: spec.name, tagline: spec.tagline, description: spec.description,
    category: spec.category, color: typeof body.color === "string" && COLORS.has(body.color) ? body.color : "#8B5CF6",
    priceCents: price(body.priceCents), currency: "usd", publisherId: me,
    publisherName: str(body.publisherName ?? "Anonymous", 40, "publisherName"), spec, version: 1, installs: 0,
    status: "live", createdAt: now, updatedAt: now,
  };
  await getDb().saveListing(l);
  return json(toPublic(l), 201);
}

async function update(req: Request, id: string, remove = false) {
  const me = requireCaller(req);
  const db = getDb();
  const cur = await db.listing(id);
  if (!cur || cur.status !== "live") return fail(404, "listing not found");
  if (cur.publisherId !== me) return fail(403, "only the publisher can change this listing");
  if (remove) {
    await db.saveListing({ ...cur, status: "removed", updatedAt: new Date().toISOString() });
    return json({ removed: true });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const spec = body.spec ? validateSpec(body.spec) : cur.spec;
  const next: Listing = {
    ...cur, spec, name: spec.name, tagline: spec.tagline, description: spec.description, category: spec.category,
    priceCents: body.priceCents === undefined ? cur.priceCents : price(body.priceCents),
    color: typeof body.color === "string" && COLORS.has(body.color) ? body.color : cur.color,
    version: cur.version + (body.spec ? 1 : 0), updatedAt: new Date().toISOString(),
  };
  await db.saveListing(next);
  return json(toPublic(next));
}

async function acquire(req: Request, id: string) {
  const me = requireCaller(req);
  const db = getDb();
  const l = await db.listing(id);
  if (!l || l.status !== "live") return fail(404, "listing not found");
  const paid = (await db.purchases(me)).some((p) => p.listingId === l.id && p.status === "paid");
  if (l.priceCents === 0 || paid || l.publisherId === me) {
    await db.bumpInstalls(l.id);
    return json({ listing: { ...toPublic(l), spec: l.spec } });
  }
  const s = stripe();
  if (!s) return fail(503, "payments are not set up on this store yet");
  const session = await s.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: l.currency, unit_amount: l.priceCents,
      product_data: { name: `${l.name} (Northstar agent)`, description: l.tagline } } }],
    success_url: `${origin(req)}/api/checkout/done?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin(req)}/agents/${l.slug}`,
    metadata: { listingId: l.id, buyerId: me },
  });
  await db.savePurchase({ id: newId("pur"), listingId: l.id, buyerId: me, status: "pending", sessionId: session.id,
    amountCents: l.priceCents, createdAt: new Date().toISOString() });
  return json({ checkoutUrl: session.url });
}

async function webhook(req: Request) {
  const s = stripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!s || !secret) return fail(503, "payments are not set up");
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = await s.webhooks.constructEventAsync(raw, req.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return fail(400, "bad signature");
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const db = getDb();
    const p = await db.purchaseBySession(session.id);
    if (p && session.payment_status === "paid") await db.savePurchase({ ...p, status: "paid" });
  }
  return json({ received: true });
}

async function me(req: Request) {
  const id = requireCaller(req);
  const db = getDb();
  const owned = (await db.purchases(id)).filter((p) => p.status === "paid").map((p) => p.listingId);
  const published = (await db.listings({ publisherId: id })).map(toPublic);
  return json({ userId: id, owned, published, payments: !!process.env.STRIPE_SECRET_KEY });
}

// ---------------------------------------------------------------- web pages (share links)
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (c: number) => (c === 0 ? "Free" : `$${(c / 100).toFixed(2)}`);
function page(title: string, body: string) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{color-scheme:dark}body{margin:0;background:#0B0B0D;color:#F2F0EC;font-family:-apple-system,system-ui,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:48px 16px}h1{font-size:34px;letter-spacing:-.03em;margin:0 0 6px}p{color:#A8A39B;line-height:1.6}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px;margin-top:28px}
a.card{display:block;text-decoration:none;color:inherit;border:.8px solid #2A2A2E;border-radius:18px;padding:18px;background:#141416}
a.card:hover{border-color:#4A4A50}.dot{width:34px;height:34px;border-radius:50%;margin-bottom:12px}
.row{display:flex;justify-content:space-between;color:#7D7870;font-size:13px;margin-top:10px}.name{font-weight:600}
.ring{background:conic-gradient(from 200deg,#FF8A3D,#FF3DA5,#8B5CF6,#3B82F6,#FF8A3D);-webkit-background-clip:text;color:transparent}
</style></head><body><main>${body}</main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function storefront() {
  const list = (await getDb().listings()).sort((a, b) => b.installs - a.installs);
  return page("Northstar Agent Store", `<h1>Northstar <span class="ring">Agent Store</span></h1>
<p>Agents people built with Northstar. Install them from the Northstar app.</p><div class="grid">${list.map((l) => `
<a class="card" href="/agents/${esc(l.slug)}"><div class="dot" style="background:${esc(l.color)}"></div><div class="name">${esc(l.name)}</div>
<p style="margin:6px 0 0">${esc(l.tagline)}</p><div class="row"><span>${esc(l.publisherName)} · ${l.installs} installs</span><span>${money(l.priceCents)}</span></div></a>`).join("") || "<p>No agents yet.</p>"}</div>`);
}

async function listingPage(slug: string) {
  const l = await getDb().listing(slug);
  if (!l || l.status !== "live") return page("Not found", "<h1>Agent not found</h1>");
  return page(`${l.name}: Northstar agent`, `<div class="dot" style="background:${esc(l.color)};width:48px;height:48px"></div>
<h1>${esc(l.name)}</h1><p>${esc(l.tagline)}</p><p>${esc(l.description)}</p>
<p>${money(l.priceCents)} · ${esc(l.category)} · by ${esc(l.publisherName)} · ${l.installs} installs</p>
<p>Asks before: ${esc(l.spec.approval.join(", ") || "nothing")}</p><p>Open Northstar → Store to install it.</p><p><a href="/" style="color:#A8A39B">All agents</a></p>`);
}

function checkoutDone() {
  return page("Payment complete", `<h1>Payment complete</h1><p>Go back to Northstar and press Install. The agent is yours.</p>`);
}

// ---------------------------------------------------------------- router
export async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
  try {
    if (req.method === "GET" && path === "/") return await storefront();
    let m = /^\/agents\/([\w-]+)$/.exec(path);
    if (req.method === "GET" && m) return await listingPage(m[1]);
    if (req.method === "GET" && path === "/api/health") return json({ ok: true, payments: !!process.env.STRIPE_SECRET_KEY, database: !!process.env.DATABASE_URL });
    if (req.method === "GET" && path === "/api/listings") return await listListings(req);
    if (req.method === "POST" && path === "/api/listings") return await publish(req);
    if (req.method === "GET" && path === "/api/me") return await me(req);
    if (req.method === "POST" && path === "/api/stripe/webhook") return await webhook(req);
    if (req.method === "GET" && path === "/api/checkout/done") return checkoutDone();
    m = /^\/api\/listings\/([\w-]+)$/.exec(path);
    if (m && req.method === "GET") {
      const l = await getDb().listing(m[1]);
      return l && l.status === "live" ? json(toPublic(l)) : fail(404, "listing not found");
    }
    if (m && req.method === "PUT") return await update(req, m[1]);
    if (m && req.method === "DELETE") return await update(req, m[1], true);
    m = /^\/api\/listings\/([\w-]+)\/acquire$/.exec(path);
    if (m && req.method === "POST") return await acquire(req, m[1]);
    return fail(404, "not found");
  } catch (err) {
    if (err instanceof HttpError) return fail(err.status, err.message);
    console.error(err);
    return fail(500, "store error");
  }
}
