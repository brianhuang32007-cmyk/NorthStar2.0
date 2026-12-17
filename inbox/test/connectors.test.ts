import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mapOutlookEvent, mapOutlookMessage, pkcePair } from "../src/connectors/outlook.js";
import { conversationSummary, plainSlackText } from "../src/connectors/slack.js";
import { renderStyleFile, selectExamples, styleFileState, type Sample } from "../src/writing/style.js";
import { extractJson, loadSettings, modelFor, normalizeSettings, routeFor, routeReady } from "../../shared/ai.js";

describe("shared AI settings", () => {
  const prev = process.env.NORTHSTAR_AI_SETTINGS;
  afterEach(() => {
    if (prev === undefined) delete process.env.NORTHSTAR_AI_SETTINGS;
    else process.env.NORTHSTAR_AI_SETTINGS = prev;
  });

  it("defaults to OpenAI and lets features inherit", () => {
    process.env.NORTHSTAR_AI_SETTINGS = path.join(os.tmpdir(), `missing-${Date.now()}.json`);
    expect(routeFor("reply").provider).toBe("openai");
  });

  it("reads per-feature routes and re-reads the file when it changes", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ai-")), "ai.json");
    process.env.NORTHSTAR_AI_SETTINGS = file;
    fs.writeFileSync(file, JSON.stringify({ default: { provider: "openai" }, features: { reply: { provider: "claude" }, nope: { provider: "x" } } }));
    expect(routeFor("reply").provider).toBe("claude");
    expect(routeFor("quick").provider).toBe("openai");
    expect(loadSettings().features).not.toHaveProperty("nope");
    fs.writeFileSync(file, JSON.stringify({ default: { provider: "local", fast: "qwen3" } }));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(routeFor("reply").provider).toBe("local");
  });

  it("picks models per provider and checks readiness", () => {
    expect(modelFor({ provider: "claude" }, "smart", "x")).toBe("sonnet");
    expect(modelFor({ provider: "claude", fast: "opus" }, "fast", "x")).toBe("opus");
    expect(modelFor({ provider: "openai" }, "fast", "gpt-fast")).toBe("gpt-fast");
    expect(modelFor({ provider: "local", fast: "llama" }, "smart", "x")).toBe("llama");
    expect(routeReady({ provider: "local" }).ok).toBe(false);
    expect(routeReady({ provider: "local", fast: "llama" }).ok).toBe(true);
    expect(normalizeSettings({ default: { provider: "bogus" } }).default.provider).toBe("openai");
  });

  it("extracts JSON from chatty replies", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here: {"b":2}.')).toEqual({ b: 2 });
  });
});

describe("Outlook mapping", () => {
  it("maps Graph messages into the shared cache shape", () => {
    const e = mapOutlookMessage({
      id: "AAA", conversationId: "C1", subject: "Lab moved", bodyPreview: "Lab is moved to Friday",
      receivedDateTime: "2026-11-17T10:00:00Z", isRead: false,
      from: { emailAddress: { name: "Prof. Kim", address: "kim@uni.edu" } },
      toRecipients: [{ emailAddress: { address: "me@uni.edu" } }],
      body: { content: "Lab is moved to Friday.\r\n\r\n________________________________\r\nFrom: Me\r\nSent: Monday\r\nSubject: Lab\r\nold" },
      internetMessageHeaders: [{ name: "List-Unsubscribe", value: "<https://x.test/u>" }],
    });
    expect(e.id).toBe("outlook:AAA");
    expect(e.from).toBe("Prof. Kim");
    expect(e.labels).toContain("UNREAD");
    expect(e.bodyText).toBe("Lab is moved to Friday.");
    expect(e.listUnsubscribe).toBe("https://x.test/u");
  });

  it("maps calendar events with UTC times", () => {
    const ev = mapOutlookEvent({ id: "E", subject: "Standup", start: { dateTime: "2026-11-18T17:00:00.0000000" }, end: { dateTime: "2026-11-18T17:15:00.0000000" } });
    expect(ev).toMatchObject({ id: "outlook:E", title: "Standup", start: "2026-11-18T17:00:00.000Z", end: "2026-11-18T17:15:00.000Z" });
  });

  it("makes a valid PKCE pair", () => {
    const { verifier, challenge } = pkcePair();
    expect(crypto.createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
  });
});

describe("Slack", () => {
  const names = { U1: "Jordan", ME: "You" };
  it("turns Slack markup into plain text", () => {
    expect(plainSlackText("hey <@U1> see <https://a.test|the doc> &amp; <#C1|general>", names)).toBe("hey @Jordan see the doc (https://a.test) & #general");
  });
  it("summarizes a DM and knows when a reply is owed", () => {
    const s = conversationSummary("Jordan", [
      { user: "ME", text: "did you book?", ts: "1" },
      { user: "U1", text: "not yet, can you?", ts: "2" },
      { bot_id: "B", text: "reminder", ts: "3" },
    ], "ME", names);
    expect(s.awaiting).toBe(true);
    expect(s.text).toBe("Slack DM with Jordan: You: did you book? | Jordan: not yet, can you?");
  });
});

describe("writing style snapshot", () => {
  const mk = (to: string, body: string, at: string, recipients = 1): Sample => ({ channel: "email", to, recipients, body, at, subject: "Re: hi" });

  it("keeps one-to-one, human, varied examples with at most two per person", () => {
    const long = "x".repeat(600);
    const picked = selectExamples([
      mk("a@x", "Thanks so much, see you at 3!", "2026-11-10"),
      mk("a@x", "Sounds good, I will bring the slides tomorrow.", "2026-11-11"),
      mk("a@x", "Third message to the same person here.", "2026-11-12"),
      mk("b@x", long, "2026-11-09"),
      mk("c@x", "Group note to everyone about the trip.", "2026-11-13", 3),
      mk("d@x", "Automatic reply: I am out of office", "2026-11-14"),
      mk("e@x", "ok", "2026-11-15"),
    ]);
    expect(picked.map((p) => p.to).filter((t) => t === "a@x")).toHaveLength(2);
    expect(picked.some((p) => p.to === "b@x")).toBe(true);
    expect(picked.some((p) => ["c@x", "d@x", "e@x"].includes(p.to))).toBe(false);
  });

  it("detects whether the file was edited by the user", () => {
    const file = renderStyleFile([mk("a@x", "Thanks so much, see you at 3!", "2026-11-10")], ["Short and warm"], "2026-11-17");
    expect(styleFileState(file)).toBe("auto");
    expect(styleFileState(file.replace("Short and warm", "Short, warm, no emoji"))).toBe("edited");
    expect(styleFileState("# My style\n- casual")).toBe("edited");
    expect(styleFileState("  ")).toBe("empty");
    expect(file).toContain("> Thanks so much, see you at 3!");
  });
});
