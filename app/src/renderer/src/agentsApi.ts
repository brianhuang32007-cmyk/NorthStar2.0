// Agents (memory :7701) and the agent store (hosted; local dev store on :7710).
import { SERVICES } from "./api";

export type ToolName = "knowledge_search" | "recent_activity" | "emails_recent" | "email_read" | "calendar_upcoming"
  | "calendar_create_event" | "email_draft_reply" | "web_research" | "sidekick_task" | "remember" | "notify";
export interface Trigger { type: "schedule" | "interval" | "new_email" | "manual"; time?: string | null; days?: string[] | null; minutes?: number | null }
export interface AgentDraft {
  name: string; tagline: string; description: string; category: string; instructions: string;
  triggers: Trigger[]; tools: ToolName[]; approval: ToolName[];
}
export interface Agent extends AgentDraft {
  id: string; color: string; enabled: boolean; createdAt: string; updatedAt: string;
  origin: { type: "mine" | "store"; listingId?: string; version?: number; publisher?: string };
  stats: { runs?: number; lastRunAt?: string; lastStatus?: string; lastReport?: string };
}
export interface ChatItem {
  id: string; at: string; agentId: string | null; agentName: string; color: string;
  kind: "message" | "approval" | "done" | "error"; title: string; text: string; approvalId?: string;
}
export interface Approval { id: string; agentId: string; agentName: string; tool: string; summary: string; status: string; createdAt: string }
export type AssistantReply =
  | { intent: "build" | "edit"; agentId: string | null; draft: AgentDraft }
  | { intent: "run"; agentId: string; reply: string }
  | { intent: "list" | "chat"; reply: string }
  | { intent: "task" };

export const TOOL_LABELS: Record<ToolName, string> = {
  knowledge_search: "Reads what Northstar knows about you",
  recent_activity: "Sees how you've been using your computer",
  emails_recent: "Reads your recent emails",
  email_read: "Opens individual emails",
  calendar_upcoming: "Reads your calendar",
  calendar_create_event: "Adds calendar events",
  email_draft_reply: "Drafts email replies (never sends)",
  web_research: "Searches the web",
  sidekick_task: "Uses your computer with Sidekick",
  remember: "Saves facts about you",
  notify: "Messages you in Northstar",
};

export function triggerText(t: Trigger): string {
  if (t.type === "new_email") return "When new email arrives";
  if (t.type === "interval") return `Every ${t.minutes ?? 60} minutes`;
  if (t.type === "schedule") return `${t.days?.length ? t.days.map(d => d[0].toUpperCase() + d.slice(1)).join(", ") : "Every day"} at ${t.time ?? "9:00"}`;
  return "When you run it";
}

async function call<T>(base: string, path: string, init: { method?: string; body?: unknown; key?: string } = {}): Promise<T> {
  const r = await fetch(base + path, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(init.key ? { authorization: `Bearer ${init.key}` } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string; detail?: string }).error ?? (j as { detail?: string }).detail ?? `request failed (${r.status})`);
  return j as T;
}
const mem = <T,>(path: string, init?: { method?: string; body?: unknown }) => call<T>(SERVICES.memory, path, init);

export const listAgents = () => mem<Agent[]>("/agents");
export const buildAgent = (prompt: string, agentId?: string) => mem<AgentDraft>("/agents/build", { body: { prompt, agentId } });
export const saveDraft = (draft: AgentDraft, agentId?: string | null) => mem<Agent>("/agents", { body: { draft, agentId: agentId ?? undefined } });
export const updateAgent = (id: string, patch: Partial<Agent>) => mem<Agent>(`/agents/${id}`, { method: "PUT", body: patch });
export const deleteAgent = (id: string) => mem<{ deleted: boolean }>(`/agents/${id}`, { method: "DELETE" });
export const runAgent = (id: string) => mem<{ started: boolean }>(`/agents/${id}/run`, { body: {} });
export const agentRuns = (id: string) => mem<{ id: string; reason: string; startedAt: string; status: string; final: string }[]>(`/agents/${id}/runs`);
export const pendingApprovals = () => mem<Approval[]>("/agents-approvals");
export const decideApproval = (id: string, approve: boolean) => mem<Approval>(`/agents-approvals/${id}`, { body: { approve } });
export const agentChat = (since?: string) => mem<ChatItem[]>(`/agents-chat${since ? `?since=${encodeURIComponent(since)}` : ""}`);
export const askAssistant = (message: string) => mem<AssistantReply>("/assistant", { body: { message } });
export const suggestions = () => mem<string[]>("/agents-suggestions");
export const installListing = (listing: StoreListing & { spec: AgentDraft }) => mem<Agent>("/agents/install", { body: { listing } });
export const publishDraft = (id: string) => mem<AgentDraft>(`/agents/${id}/publish-draft`, { body: {} });

// ---------------------------------------------------------------- the store
export interface StoreListing {
  id: string; slug: string; name: string; tagline: string; description: string; category: string; color: string;
  priceCents: number; currency: string; publisherName: string; version: number; installs: number;
  tools: ToolName[]; triggers: Trigger[]; createdAt: string; updatedAt: string; owned?: boolean; mine?: boolean;
}
let identity: Promise<{ key: string; storeUrl: string }> | undefined;
const ident = () => (identity ??= mem<{ key: string; storeUrl: string }>("/store/identity"));
async function store<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { key, storeUrl } = await ident();
  return call<T>(storeUrl, path, { ...init, key });
}
export const storeUrl = async () => (await ident()).storeUrl;
export const browse = (q: { search?: string; category?: string; sort?: "popular" | "new" } = {}) =>
  store<StoreListing[]>(`/api/listings?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`);
export const storeMe = () => store<{ owned: string[]; published: StoreListing[]; payments: boolean }>("/api/me");
export const acquire = (id: string) => store<{ listing?: StoreListing & { spec: AgentDraft }; checkoutUrl?: string }>(`/api/listings/${id}/acquire`, { body: {} });
export const publish = (spec: AgentDraft, priceCents: number, color: string, publisherName: string) =>
  store<StoreListing>("/api/listings", { body: { spec, priceCents, color, publisherName } });
export const unpublish = (id: string) => store<{ removed: boolean }>(`/api/listings/${id}`, { method: "DELETE" });
export const money = (c: number) => (c === 0 ? "Free" : `$${(c / 100).toFixed(2)}`);
