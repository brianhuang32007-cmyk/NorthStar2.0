// Settings endpoints (AI providers, local sources, overnight pass, connections, sharing, quick actions).
import { SERVICES } from "./api";

export type Provider = "app" | "chatgpt" | "grok" | "openai" | "claude" | "openrouter" | "local";
export type Feature = "default" | "reply" | "sidekick" | "reading" | "knowledge" | "quick";
export interface Route { provider: Provider; fast?: string; smart?: string }
export interface AiStatus {
  settings: { default: Route; features: Partial<Record<Feature, Route>>; localBaseUrl: string; openrouterBaseUrl: string };
  providers: Record<Provider, { ready: boolean; reason?: string }>;
  routes: Record<Feature, Route & { ready: boolean; reason?: string; inherited: boolean }>;
}
export interface Folder { path: string; kind: "files" | "screenshots"; enabled: boolean; exists?: boolean }
export interface SourcesStatus { folders: Folder[]; suggested: { path: string; kind: Folder["kind"]; label: string }[]; seen: number; relevant: number; pending: number }
export interface OvernightStatus {
  settings: { enabled: boolean; time: string; allowBattery: boolean; minBatteryPercent: number };
  power: { ac: boolean | null; percent: number | null }; canRun: boolean; blockedBy: string | null;
  progress: { running: boolean; step?: string | null; detail?: string | null };
  last: { night?: string; finished?: boolean; finishedAt?: string; done?: Record<string, Record<string, unknown>>; errors?: Record<string, string> };
  vault: { sync: boolean; syncDir: string | null; lastSyncAt: string | null };
}

async function call<T>(service: keyof typeof SERVICES, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(SERVICES[service] + path, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json" },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string; detail?: string }).error ?? (j as { detail?: string }).detail ?? `${path} failed (${r.status})`);
  return j as T;
}

export const getAi = () => call<AiStatus>("memory", "/settings/ai");
export const putAi = (s: AiStatus["settings"]) => call<AiStatus>("memory", "/settings/ai", { method: "PUT", body: s });
export const getSources = () => call<SourcesStatus>("memory", "/sources");
export const putSources = (folders: Folder[]) => call<SourcesStatus>("memory", "/sources", { method: "PUT", body: { folders } });
export const getOvernight = () => call<OvernightStatus>("memory", "/overnight");
export const putOvernight = (s: OvernightStatus["settings"]) => call<OvernightStatus>("memory", "/overnight", { method: "PUT", body: s });
export const runOvernight = () => call<{ started: boolean }>("memory", "/overnight/run", { body: { reason: "manual" } });
export const stopOvernight = () => call("memory", "/overnight/stop", { body: {} });
export const exportVault = (dir: string) => call<{ file: string; key: string }>("memory", "/sharing/export", { body: { dir } });
export const enableVaultSync = (dir: string) => call<{ key: string; file?: string }>("memory", "/sharing/sync", { body: { dir } });
export const disableVaultSync = () => call("memory", "/sharing/sync", { method: "DELETE" });
export const getSharing = () => call<{ sync: boolean; syncDir: string | null; mcp: { http: boolean; url: string } }>("memory", "/sharing");
export const newMcpToken = () => call<{ token: string; url: string }>("memory", "/sharing/mcp/token", { body: {} });
export const revokeMcpToken = () => call("memory", "/sharing/mcp/token", { method: "DELETE" });
export const outlookStatus = () => call<{ configured: boolean; connected: boolean; email?: string; reason?: string }>("inbox", "/outlook/status");
export const outlookAuthUrl = () => call<{ url: string }>("inbox", "/outlook/auth/url");
export const outlookDisconnect = () => call("inbox", "/outlook/disconnect", { body: {} });
export const slackStatus = () => call<{ connected: boolean; team?: string; lastSyncAt?: string; reason?: string }>("inbox", "/slack/status");
export const slackSync = () => call("inbox", "/slack/sync", { body: {} });
export const writingStyleState = () => call<{ state: "empty" | "auto" | "edited" | "unknown" }>("inbox", "/writing-style");
export const writingStyleSnapshot = (force = false) => call<{ written: boolean; reason?: string; examples?: number }>("inbox", "/writing-style/snapshot", { body: { force } });
export const quickStatus = () => call<{ quick: boolean; reply: boolean; transcribe: boolean }>("actions", "/quick/status");
