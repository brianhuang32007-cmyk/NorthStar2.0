// Store data: Postgres (Neon, DATABASE_URL) in production, a local JSON file for development.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface AgentSpec {
  name: string; tagline: string; description: string; category: string; instructions: string;
  triggers: { type: string; time?: string | null; days?: string[] | null; minutes?: number | null }[];
  tools: string[]; approval: string[];
}
export interface Listing {
  id: string; slug: string; name: string; tagline: string; description: string; category: string; color: string;
  priceCents: number; currency: string; publisherId: string; publisherName: string; spec: AgentSpec;
  version: number; installs: number; status: "live" | "removed"; createdAt: string; updatedAt: string;
}
export type PublicListing = Omit<Listing, "spec" | "publisherId"> & { tools: string[]; triggers: AgentSpec["triggers"] };
export interface Purchase { id: string; listingId: string; buyerId: string; status: "pending" | "paid"; sessionId: string; amountCents: number; createdAt: string }

export interface Db {
  listings(q?: { search?: string; category?: string; publisherId?: string }): Promise<Listing[]>;
  listing(id: string): Promise<Listing | undefined>;
  saveListing(l: Listing): Promise<Listing>;
  purchases(buyerId: string): Promise<Purchase[]>;
  savePurchase(p: Purchase): Promise<Purchase>;
  purchaseBySession(sessionId: string): Promise<Purchase | undefined>;
  bumpInstalls(id: string): Promise<void>;
}

export const userId = (key: string) => createHash("sha256").update("northstar-store:" + key).digest("hex").slice(0, 32);
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

export function toPublic(l: Listing): PublicListing {
  const { spec, publisherId: _p, ...rest } = l;
  return { ...rest, tools: spec.tools, triggers: spec.triggers };
}

function matches(l: Listing, q?: { search?: string; category?: string; publisherId?: string }) {
  if (!q) return true;
  if (q.publisherId && l.publisherId !== q.publisherId) return false;
  if (q.category && q.category !== "All" && l.category !== q.category) return false;
  if (q.search) {
    const s = q.search.toLowerCase();
    if (!`${l.name} ${l.tagline} ${l.description} ${l.category} ${l.publisherName}`.toLowerCase().includes(s)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- local file (development)
export class FileDb implements Db {
  constructor(private file: string) {}
  private read(): { listings: Listing[]; purchases: Purchase[] } {
    try { return JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return { listings: [], purchases: [] }; }
  }
  private write(d: { listings: Listing[]; purchases: Purchase[] }) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(d, null, 2));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  async listings(q?: Parameters<Db["listings"]>[0]) {
    return this.read().listings.filter((l) => l.status === "live" && matches(l, q));
  }
  async listing(id: string) { return this.read().listings.find((l) => l.id === id || l.slug === id); }
  async saveListing(l: Listing) {
    const d = this.read();
    d.listings = [...d.listings.filter((x) => x.id !== l.id), l];
    this.write(d);
    return l;
  }
  async purchases(buyerId: string) { return this.read().purchases.filter((p) => p.buyerId === buyerId); }
  async savePurchase(p: Purchase) {
    const d = this.read();
    d.purchases = [...d.purchases.filter((x) => x.id !== p.id), p];
    this.write(d);
    return p;
  }
  async purchaseBySession(sessionId: string) { return this.read().purchases.find((p) => p.sessionId === sessionId); }
  async bumpInstalls(id: string) {
    const d = this.read();
    const l = d.listings.find((x) => x.id === id);
    if (l) { l.installs += 1; this.write(d); }
  }
}

// ---------------------------------------------------------------- Postgres (production)
export class PgDb implements Db {
  private ready: Promise<void> | undefined;
  constructor(private url: string) {}
  private async sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
    const { neon } = await import("@neondatabase/serverless");
    const q = neon(this.url);
    this.ready ??= (async () => {
      await q.query(`CREATE TABLE IF NOT EXISTS listings (id text PRIMARY KEY, slug text UNIQUE, data jsonb NOT NULL,
        status text NOT NULL, publisher_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
      await q.query(`CREATE TABLE IF NOT EXISTS purchases (id text PRIMARY KEY, listing_id text NOT NULL, buyer_id text NOT NULL,
        session_id text UNIQUE, data jsonb NOT NULL)`);
      await q.query(`CREATE INDEX IF NOT EXISTS purchases_buyer ON purchases(buyer_id)`);
    })();
    await this.ready;
    return (await q.query(text, params)) as T[];
  }
  async listings(q?: Parameters<Db["listings"]>[0]) {
    const rows = await this.sql<{ data: Listing }>(`SELECT data FROM listings WHERE status = 'live' ORDER BY updated_at DESC LIMIT 500`);
    return rows.map((r) => r.data).filter((l) => matches(l, q));
  }
  async listing(id: string) {
    return (await this.sql<{ data: Listing }>(`SELECT data FROM listings WHERE id = $1 OR slug = $1`, [id]))[0]?.data;
  }
  async saveListing(l: Listing) {
    await this.sql(`INSERT INTO listings (id, slug, data, status, publisher_id, updated_at) VALUES ($1,$2,$3,$4,$5,now())
      ON CONFLICT (id) DO UPDATE SET slug = $2, data = $3, status = $4, updated_at = now()`, [l.id, l.slug, JSON.stringify(l), l.status, l.publisherId]);
    return l;
  }
  async purchases(buyerId: string) {
    return (await this.sql<{ data: Purchase }>(`SELECT data FROM purchases WHERE buyer_id = $1`, [buyerId])).map((r) => r.data);
  }
  async savePurchase(p: Purchase) {
    await this.sql(`INSERT INTO purchases (id, listing_id, buyer_id, session_id, data) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (id) DO UPDATE SET data = $5`, [p.id, p.listingId, p.buyerId, p.sessionId, JSON.stringify(p)]);
    return p;
  }
  async purchaseBySession(sessionId: string) {
    return (await this.sql<{ data: Purchase }>(`SELECT data FROM purchases WHERE session_id = $1`, [sessionId]))[0]?.data;
  }
  async bumpInstalls(id: string) {
    await this.sql(`UPDATE listings SET data = jsonb_set(data, '{installs}', to_jsonb(COALESCE((data->>'installs')::int, 0) + 1)) WHERE id = $1`, [id]);
  }
}

let db: Db | undefined;
export function getDb(): Db {
  db ??= process.env.DATABASE_URL ? new PgDb(process.env.DATABASE_URL) : new FileDb(process.env.STORE_DATA_FILE ?? path.join(process.cwd(), ".data", "store.json"));
  return db;
}
export function setDb(d: Db) { db = d; }
