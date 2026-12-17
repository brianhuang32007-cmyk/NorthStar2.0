// What Sidekick, the email and memory services and the installed agents need an OK for. The Dashboard shows these first, as
// cards beside its own (starship/pages/dashboard.js, `ctx.asks`).
import type { Proposal } from "@contracts/types";
import { decideApproval, pendingApprovals } from "./agentsApi";
import { approve, getPendingProposals, isOnline, reject } from "./api";

export interface Ask {
  id: string; ask: true; kind: "reply" | "event" | "action"; title: string; why: string; /** What exactly would be sent or filled in. */ body: string;
  status: "pending" | "done" | "failed"; result: string; createdAt: number; source: { label: string };
}
const FROM: Record<string, string> = { actions: "Sidekick", inbox: "Email and calendar" };
const when = (v: string) => new Date(v).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function detail({ payload: p }: Proposal): string {
  if (typeof p?.body === "string") return [p.to && `To: ${p.to}`, p.subject && `Subject: ${p.subject}`, (p.to || p.subject) && "", p.body].filter(x => x != null && x !== false && x !== undefined).join("\n").trim();
  if (Array.isArray(p?.fields)) return p.fields.map((f: { label: string; value?: unknown }) => `${f.label}: ${String(f.value ?? "").trim() || "(empty)"}`).join("\n");
  return p?.start && p?.end ? `${when(p.start)} to ${when(p.end)}` : "";
}

const answers = new Map<string, { ask: Ask; send: (ok: boolean) => Promise<string | null> }>(); // send: what went wrong, or null

export async function listAsks(): Promise<Ask[]> {
  const [proposals, agents] = await Promise.all([getPendingProposals().catch(() => []), pendingApprovals().catch(() => [])]);
  const list: Ask[] = [];
  const add = (ask: Omit<Ask, "ask" | "status" | "result">, send: (ok: boolean) => Promise<string | null>) => {
    const full: Ask = { ...ask, ask: true, status: "pending", result: "" };
    answers.set(full.id, { ask: full, send }); list.push(full);
  };
  // An offline service answers with demo data, which is nothing to approve.
  for (const p of proposals.filter(p => isOnline(p.agent === "ui" ? "memory" : p.agent)))
    add({ id: `ask-${p.id}`, kind: p.type === "send_reply" ? "reply" : p.type === "create_event" ? "event" : "action", title: p.title, why: p.why, body: detail(p), createdAt: +new Date(p.createdAt), source: { label: FROM[p.agent] ?? "Northstar" } }, async ok => {
      const r = await (ok ? approve(p) : reject(p)) as Partial<Proposal> | null;
      if (!ok) return null;
      if (!r?.status) return "The service did not answer, so this may not have happened.";
      return r.status === "failed" ? String((r.payload as { error?: string })?.error ?? "It did not work.") : null;
    });
  for (const a of agents)
    add({ id: `ask-${a.id}`, kind: "action", title: a.summary, why: "", body: "", createdAt: +new Date(a.createdAt), source: { label: a.agentName } }, async ok => {
      const r = await decideApproval(a.id, ok) as { error?: string };
      return ok && r?.error ? r.error : null;
    });
  return list;
}

export async function answerAsk(id: string, ok: boolean): Promise<Ask> {
  const it = answers.get(id);
  if (!it) throw new Error("This is not waiting any more.");
  const wrong = await it.send(ok);
  return { ...it.ask, status: wrong ? "failed" : "done", result: wrong ?? "Approved." };
}
