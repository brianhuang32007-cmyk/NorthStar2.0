import { beforeEach, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { handle, validateSpec } from "../src/app.js";
import { FileDb, setDb } from "../src/db.js";

const KEY_A = "a".repeat(43), KEY_B = "b".repeat(43);
const spec = {
  name: "Email to Calendar", tagline: "Turns emailed plans into events.", description: "Watches new mail for plans.",
  category: "Calendar", instructions: "When an email mentions a meeting with a time, add it to the calendar.",
  triggers: [{ type: "new_email" }], tools: ["emails_recent", "calendar_create_event", "rm_rf"], approval: [],
};
const call = (method: string, p: string, key?: string, body?: unknown) =>
  handle(new Request(`http://store.test${p}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) }));

beforeEach(() => {
  setDb(new FileDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "store-")), "store.json")));
  delete process.env.STRIPE_SECRET_KEY;
});

describe("store", () => {
  it("validates specs: catalog tools only, outside actions always need approval", () => {
    const s = validateSpec(spec);
    expect(s.tools).toEqual(["emails_recent", "calendar_create_event"]);
    expect(s.approval).toEqual(["calendar_create_event"]);
    expect(() => validateSpec({ ...spec, tools: ["nope"] })).toThrow();
  });

  it("publishes, lists, installs free agents, and protects edits", async () => {
    expect((await call("POST", "/api/listings", undefined, { spec })).status).toBe(401);
    const pub = await (await call("POST", "/api/listings", KEY_A, { spec, publisherName: "Ana", priceCents: 0 })).json();
    expect(pub.id).toMatch(/^lst_/);
    expect(pub).not.toHaveProperty("spec");
    const list = await (await call("GET", "/api/listings?search=calendar", KEY_B)).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ owned: false, mine: false, installs: 0 });
    const got = await (await call("POST", `/api/listings/${pub.id}/acquire`, KEY_B)).json();
    expect(got.listing.spec.instructions).toContain("calendar");
    expect((await (await call("GET", `/api/listings/${pub.id}`)).json()).installs).toBe(1);
    expect((await call("PUT", `/api/listings/${pub.id}`, KEY_B, { priceCents: 500 })).status).toBe(403);
    expect((await (await call("PUT", `/api/listings/${pub.id}`, KEY_A, { spec: { ...spec, name: "Mail→Cal" } })).json()).version).toBe(2);
    expect((await call("GET", `/agents/${pub.slug}`)).status).toBe(200);
    expect(await (await call("GET", "/")).text()).toContain("Agent Store");
  });

  it("paid agents need checkout; without Stripe keys the store says so", async () => {
    const pub = await (await call("POST", "/api/listings", KEY_A, { spec, priceCents: 299 })).json();
    const r = await call("POST", `/api/listings/${pub.id}/acquire`, KEY_B);
    expect(r.status).toBe(503);
    expect((await call("POST", `/api/listings/${pub.id}/acquire`, KEY_A)).status).toBe(200);  // the publisher always has it
    expect((await call("POST", "/api/listings", KEY_A, { spec, priceCents: 50 })).status).toBe(400);
  });
});
