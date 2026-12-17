// Settings: which AI runs each feature, what Northstar may read overnight, connections, sharing and shortcuts.
// Built from the existing component kit; every section works against the services and says plainly when one
// is offline.
import { useEffect, useState, type ReactNode } from "react";
import { Cpu, UserRound, FolderOpen, Keyboard, Link2, Moon, Share2, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useProfile } from "@/profile";
import { AiAccountsSection } from "./SettingsAi";
import { GeneralSection, PermissionsSection, shortcutKeys } from "./SettingsGeneral";
import { Heading, Lead, PrimaryButton, SecondaryButton, TextLink, Window, relTime } from "@/components/ui";
import * as S from "@/settingsApi";

const inputCls = "no-drag w-full rounded-[10px] border-[0.8px] border-line bg-white/[0.03] px-3 py-2 text-[14px] text-ink placeholder:text-faint focus:border-white/25 outline-none transition-colors";
const smallInput = inputCls.replace("w-full ", "");

const FEATURES: { id: S.Feature; label: string; hint: string }[] = [
  { id: "default", label: "Everything else", hint: "Triage, briefings, research and anything below left on default." },
  { id: "reply", label: "Magic Reply and drafts", hint: "Replies in your voice." },
  { id: "sidekick", label: "Sidekick", hint: "Computer use: needs a vision model." },
  { id: "reading", label: "Overnight reading", hint: "Reads each file and screenshot. A local model keeps this on your computer." },
  { id: "knowledge", label: "Notes and morning cards", hint: "Organizes notes and prepares suggestions overnight." },
  { id: "quick", label: "Summarize and Proofread", hint: "Quick actions on hotkeys." },
];
const PROVIDERS: { id: S.Provider; label: string; note: string }[] = [
  { id: "app", label: "Your AI account", note: "The one chosen in AI accounts" },
  { id: "chatgpt", label: "ChatGPT plan", note: "Signed in through OpenAI" },
  { id: "claude", label: "Claude plan", note: "Through Claude Code" },
  { id: "grok", label: "Grok plan", note: "Through the Grok CLI" },
  { id: "openai", label: "OpenAI API", note: "Uses your API key" },
  { id: "openrouter", label: "OpenRouter", note: "Uses your API key" },
  { id: "local", label: "Local model", note: "Ollama or LM Studio on this Mac" },
];
const SHORTCUTS: [string, string][] = [
  ["Ctrl Alt S", "Summarize what is on screen, the selected text, or a selected YouTube link"],
  ["Ctrl Alt P", "Proofread the selected text in place"],
  ["Ctrl Alt R", "Magic Reply: draft a reply in your voice in the focused box (never sent)"],
  ["Ctrl Alt V", "Voice: start, then press again to type what you said"],
  ["Ctrl Alt T", "Take Over: Sidekick finishes what you are doing"],
  ["Ctrl Alt Esc", "Stop every running Sidekick task"],
];

const IS_MAC = /Mac/.test(navigator.platform);
const MAC_KEYS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Esc: "esc" };

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[220px_1fr] items-start gap-6 border-b-[0.8px] border-line py-4 last:border-b-0">
      <div>
        <p className="text-[14px] text-ink">{label}</p>
        {hint && <p className="mt-1 text-[12.5px] leading-snug text-faint">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warn" | "ok" }) {
  const c = tone === "warn" ? "text-amber-300/90" : tone === "ok" ? "text-emerald-300/90" : "text-faint";
  return <p className={`mt-2 text-[12.5px] leading-snug ${c}`}>{children}</p>;
}
function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`no-drag relative h-6 w-11 rounded-full transition-colors duration-150 ${on ? "bg-accent" : "bg-white/15"}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] transition-all duration-150 ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}
function Offline({ service }: { service: string }) {
  return <p className="px-5 py-6 text-[14px] text-muted">The {service} service is not running, so these settings cannot be read. Start Northstar's services and come back.</p>;
}
const pick = async () => (window.northstar ? window.northstar.pickFolder() : null);
const open = (url: string) => (window.northstar ? window.northstar.openExternal(url) : window.open(url, "_blank"));

// ---------------------------------------------------------------- AI models
function AiSection() {
  const [st, setSt] = useState<S.AiStatus | null | false>(null);
  const [draft, setDraft] = useState<S.AiStatus["settings"] | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { S.getAi().then(s => { setSt(s); setDraft(s.settings); }).catch(() => setSt(false)); }, []);
  if (st === false) return <Offline service="memory" />;
  if (!st || !draft) return <p className="px-5 py-6 text-[14px] text-muted">Loading…</p>;

  const routeOf = (f: S.Feature): S.Route | undefined => (f === "default" ? draft.default : draft.features[f]);
  const setRoute = (f: S.Feature, r: S.Route | undefined) => {
    setSaved(false);
    if (f === "default") setDraft({ ...draft, default: r ?? { provider: "app" } });
    else { const features = { ...draft.features }; if (r) features[f] = r; else delete features[f]; setDraft({ ...draft, features }); }
  };
  const save = async () => { const s = await S.putAi(draft); setSt(s); setDraft(s.settings); setSaved(true); };

  return (
    <div className="px-5">
      {FEATURES.map(f => {
        const r = routeOf(f.id);
        const live = st.routes[f.id];
        const needsModel = r && (r.provider === "local" || r.provider === "openrouter");
        return (
          <Row key={f.id} label={f.label} hint={f.hint}>
            <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-2">
              <select className={inputCls} value={r?.provider ?? "inherit"}
                onChange={e => setRoute(f.id, e.target.value === "inherit" ? undefined : { provider: e.target.value as S.Provider })}>
                {f.id !== "default" && <option value="inherit">Same as everything else</option>}
                {PROVIDERS.map(p => <option key={p.id} value={p.id} data-note={p.note}>{p.label}</option>)}
              </select>
              {r?.provider === "app" ? <p className="col-span-2 self-center text-[12.5px] text-faint">Uses the models of that account.</p> : <>
              <input className={inputCls} disabled={!r} placeholder={r?.provider === "claude" ? "haiku" : needsModel ? "model (required)" : "fast model (default)"}
                value={r?.fast ?? ""} onChange={e => r && setRoute(f.id, { ...r, fast: e.target.value })} aria-label={`${f.label} fast model`} />
              <input className={inputCls} disabled={!r} placeholder={r?.provider === "claude" ? "sonnet" : "smart model (default)"}
                value={r?.smart ?? ""} onChange={e => r && setRoute(f.id, { ...r, smart: e.target.value })} aria-label={`${f.label} smart model`} />
              </>}
            </div>
            {live && !live.ready && <Note tone="warn">Not ready: {live.reason}.</Note>}
          </Row>
        );
      })}
      <Row label="Local server" hint="Ollama: http://127.0.0.1:11434/v1. LM Studio: http://127.0.0.1:1234/v1.">
        <input className={inputCls} value={draft.localBaseUrl} onChange={e => { setSaved(false); setDraft({ ...draft, localBaseUrl: e.target.value }); }} />
      </Row>
      <div className="flex items-center justify-between gap-4 py-4">
        <p className="text-[12.5px] leading-snug text-faint">
          For the background work only. Leave it on Your AI account unless one job needs something else. Plans and keys are added in AI accounts above.
        </p>
        <div className="flex shrink-0 items-center gap-3">
          {saved && <span className="text-[12.5px] text-emerald-300/90">Saved</span>}
          <PrimaryButton glow={false} className="h-10 px-5 text-[14px]" onClick={() => void save()}>Save</PrimaryButton>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sources + overnight
function OvernightSection() {
  const [ov, setOv] = useState<S.OvernightStatus | null | false>(null);
  const [src, setSrc] = useState<S.SourcesStatus | null>(null);
  const load = () => Promise.all([S.getOvernight(), S.getSources()]).then(([o, s]) => { setOv(o); setSrc(s); }).catch(() => setOv(false));
  useEffect(() => { void load(); const t = setInterval(() => void load(), 4000); return () => clearInterval(t); }, []);
  if (ov === false) return <Offline service="memory" />;
  if (!ov || !src) return <p className="px-5 py-6 text-[14px] text-muted">Loading…</p>;

  const setSettings = async (patch: Partial<S.OvernightStatus["settings"]>) => setOv({ ...ov, ...(await S.putOvernight({ ...ov.settings, ...patch })), vault: ov.vault });
  const last = ov.last;
  const setFolders = async (folders: S.Folder[]) => setSrc(await S.putSources(folders.map(({ path, kind, enabled }) => ({ path, kind, enabled }))));
  const add = (path: string, kind: S.Folder["kind"]) => { if (!src.folders.some(f => f.path === path)) void setFolders([...src.folders, { path, kind, enabled: true }]); };

  return (
    <div className="px-5">
      <Row label="Run overnight" hint="Reads what is new in your folders, updates your notes and prepares morning cards. Nothing is sent or done for you.">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle on={ov.settings.enabled} onChange={v => void setSettings({ enabled: v })} label="Run overnight" />
          <span className="text-[13px] text-muted">at</span>
          <input type="time" className={`${smallInput} w-[120px]`} value={ov.settings.time} onChange={e => e.target.value && void setSettings({ time: e.target.value })} />
        </div>
        <Note>Runs while Northstar is open. If the computer was asleep, it catches up the next time it is idle and plugged in.</Note>
      </Row>
      <Row label="On battery" hint="Plugged in is the default.">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle on={ov.settings.allowBattery} onChange={v => void setSettings({ allowBattery: v })} label="Allow battery runs" />
          {ov.settings.allowBattery && (<>
            <span className="text-[13px] text-muted">only above</span>
            <input type="number" min={10} max={100} className={`${smallInput} w-[84px]`} value={ov.settings.minBatteryPercent}
              onChange={e => void setSettings({ minBatteryPercent: Math.max(10, Math.min(100, Number(e.target.value) || 50)) })} />
            <span className="text-[13px] text-muted">%</span>
          </>)}
        </div>
        {ov.power.ac === false && <Note>On battery now{ov.power.percent != null ? ` (${ov.power.percent}%)` : ""}.</Note>}
      </Row>
      <Row label="What it reads" hint="Only the folders you add. Card, ID and bank numbers are taken out of documents before the AI sees them. Screenshots are sent as they are.">
        <ul className="space-y-1.5">
          {src.folders.map(f => (
            <li key={f.path} className="flex items-center gap-3 text-[13.5px]">
              <Toggle on={f.enabled} label={`Read ${f.path}`} onChange={v => void setFolders(src.folders.map(x => (x.path === f.path ? { ...x, enabled: v } : x)))} />
              <span className="min-w-0 flex-1 truncate text-ink" title={f.path}>{f.path}</span>
              <span className="shrink-0 text-[12.5px] text-faint">{f.exists === false ? "Not found" : f.kind === "screenshots" ? "Screenshots" : "Documents"}</span>
              <TextLink className="text-[13px]" onClick={() => void setFolders(src.folders.filter(x => x.path !== f.path))}>Remove</TextLink>
            </li>
          ))}
        </ul>
        <div className={`flex flex-wrap gap-2 ${src.folders.length ? "mt-3" : ""}`}>
          {src.suggested.filter(s => !src.folders.some(f => f.path === s.path)).map(s => (
            <SecondaryButton key={s.path} className="h-9 px-3.5 text-[13px]" onClick={() => add(s.path, s.kind)}>Add {s.label}</SecondaryButton>
          ))}
          <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void pick().then(p => { if (p) add(p, "files"); })}>Add a folder…</SecondaryButton>
        </div>
        {src.pending > 0 && <Note>{src.pending} new or changed {src.pending === 1 ? "file" : "files"} to read in the next pass.</Note>}
      </Row>
      <Row label="Now" hint={ov.progress.running ? undefined : "Run it now instead of waiting for tonight."}>
        <div className="flex flex-wrap items-center gap-3">
          {ov.progress.running
            ? (<><span className="text-[13.5px] text-ink">Working: {ov.progress.detail ?? ov.progress.step}</span>
              <TextLink className="text-[13px]" onClick={() => void S.stopOvernight()}>Stop</TextLink></>)
            : <PrimaryButton glow={false} className="h-9 px-4 text-[13.5px]" onClick={() => void S.runOvernight().then(load)}>Analyze now</PrimaryButton>}
        </div>
        {last?.night && (
          <Note tone={last.errors && Object.keys(last.errors).length ? "warn" : "muted"}>
            Last pass {last.finishedAt ? `finished ${relTime(last.finishedAt)}` : "did not finish yet"}
            {last.done?.sources && typeof last.done.sources.read === "number" ? `: read ${last.done.sources.read} files` : ""}
            {last.done?.morning && typeof last.done.morning.cards === "number" ? `, ${last.done.morning.cards} morning cards` : ""}
            {last.errors && Object.keys(last.errors).length ? `. Problem in ${Object.keys(last.errors).join(", ")}: ${Object.values(last.errors)[0]}` : "."}
          </Note>
        )}
      </Row>
    </div>
  );
}


// ---------------------------------------------------------------- connections
function ConnectionsSection() {
  const [ol, setOl] = useState<Awaited<ReturnType<typeof S.outlookStatus>> | null | false>(null);
  const [sl, setSl] = useState<Awaited<ReturnType<typeof S.slackStatus>> | null>(null);
  const [ws, setWs] = useState<string>("unknown");
  const [msg, setMsg] = useState("");
  const load = () => Promise.all([S.outlookStatus(), S.slackStatus(), S.writingStyleState()])
    .then(([o, s, w]) => { setOl(o); setSl(s); setWs(w.state); }).catch(() => setOl(false));
  useEffect(() => { void load(); }, []);
  if (ol === false) return <Offline service="inbox" />;
  if (!ol || !sl) return <p className="px-5 py-6 text-[14px] text-muted">Loading…</p>;
  const snapshot = async (force: boolean) => {
    setMsg("Reading your sent messages…");
    try { const r = await S.writingStyleSnapshot(force); setMsg(r.written ? `Saved ${r.examples} examples to writingstyle.md.` : r.reason ?? "Nothing written."); }
    catch (e) { setMsg((e as Error).message); }
    void load();
  };
  return (
    <div className="px-5">
      <Row label="Outlook" hint="Mail and calendar from Microsoft 365 or Outlook.com. Replies become Outlook drafts; nothing is sent.">
        {ol.connected
          ? <div className="flex items-center gap-3 text-[13.5px]"><span className="text-ink">Connected{ol.email ? ` as ${ol.email}` : ""}</span>
              <TextLink className="text-[13px]" onClick={() => void S.outlookDisconnect().then(load)}>Disconnect</TextLink></div>
          : ol.configured
            ? <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void S.outlookAuthUrl().then(r => open(r.url))}>Connect Outlook</SecondaryButton>
            : <Note>{ol.reason}</Note>}
      </Row>
      <Row label="Slack" hint="Direct messages and mentions, read only. Helps catch replies you owe.">
        {sl.connected
          ? <div className="flex items-center gap-3 text-[13.5px]"><span className="text-ink">Connected{sl.team ? ` to ${sl.team}` : ""}{sl.lastSyncAt ? `, synced ${relTime(sl.lastSyncAt)}` : ""}</span>
              <TextLink className="text-[13px]" onClick={() => void S.slackSync().then(load)}>Sync now</TextLink></div>
          : <Note>{sl.reason}</Note>}
      </Row>
      <Row label="Writing style" hint="A one-time set of your own sent messages, so drafts sound like you. Edit writingstyle.md in Knowledge any time.">
        <div className="flex flex-wrap items-center gap-3 text-[13.5px]">
          <span className="text-ink">{ws === "empty" ? "Not made yet" : ws === "auto" ? "Made from your messages" : ws === "edited" ? "Your own version (kept as is)" : "Unknown"}</span>
          {ws === "empty" && <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void snapshot(false)}>Make it from my sent messages</SecondaryButton>}
          {ws === "auto" && <TextLink className="text-[13px]" onClick={() => void snapshot(true)}>Make it again</TextLink>}
        </div>
        {msg && <Note>{msg}</Note>}
      </Row>
    </div>
  );
}

// ---------------------------------------------------------------- sharing
function SharingSection() {
  const [sh, setSh] = useState<Awaited<ReturnType<typeof S.getSharing>> | null | false>(null);
  const [secret, setSecret] = useState<{ label: string; value: string; extra?: string } | null>(null);
  const load = () => S.getSharing().then(setSh).catch(() => setSh(false));
  useEffect(() => { void load(); }, []);
  if (sh === false) return <Offline service="memory" />;
  if (!sh) return <p className="px-5 py-6 text-[14px] text-muted">Loading…</p>;
  const exportOnce = async () => { const dir = await pick(); if (!dir) return; const r = await S.exportVault(dir); setSecret({ label: "Key for this copy", value: r.key, extra: r.file }); };
  const syncTo = async () => { const dir = await pick(); if (!dir) return; const r = await S.enableVaultSync(dir); setSecret({ label: "Key for the synced copy", value: r.key, extra: r.file }); void load(); };
  const token = async () => { const r = await S.newMcpToken(); setSecret({ label: "MCP access token", value: r.token, extra: r.url }); void load(); };
  return (
    <div className="px-5">
      <Row label="Encrypted copy" hint="Your notes, zipped and encrypted on this computer (AES-256-GCM). Only someone with the key can open it.">
        <div className="flex flex-wrap gap-2">
          <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void exportOnce()}>Save a copy…</SecondaryButton>
          {sh.sync
            ? <TextLink className="text-[13px]" onClick={() => void S.disableVaultSync().then(load)}>Stop syncing to {sh.syncDir}</TextLink>
            : <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void syncTo()}>Keep a copy in a cloud folder…</SecondaryButton>}
        </div>
        <Note>Pick a folder OneDrive, iCloud Drive, Dropbox or Google Drive already syncs. Northstar refreshes the copy after each overnight pass and never uploads anything itself.</Note>
      </Row>
      <Row label="Other AI apps (MCP)" hint="Let Claude, ChatGPT desktop, Cursor and other MCP apps on this computer read your notes.">
        <div className="flex flex-wrap items-center gap-3 text-[13.5px]">
          <span className="text-ink">{sh.mcp.http ? "On" : "Off"}</span>
          <SecondaryButton className="h-9 px-3.5 text-[13px]" onClick={() => void token()}>{sh.mcp.http ? "New token" : "Turn on"}</SecondaryButton>
          {sh.mcp.http && <TextLink className="text-[13px]" onClick={() => void S.revokeMcpToken().then(load)}>Turn off</TextLink>}
        </div>
        <Note>Claude Code: <code className="font-mono">claude mcp add northstar -- uv --directory &lt;Northstar&gt;/memory run python mcp_server.py</code></Note>
      </Row>
      {secret && (
        <div className="mb-4 rounded-[12px] border-[0.8px] border-line bg-white/[0.03] p-4">
          <p className="text-[12px] uppercase tracking-[0.12em] text-faint">{secret.label}. Shown once: keep it somewhere safe.</p>
          <p className="mt-2 break-all font-mono text-[13px] text-ink select-all">{secret.value}</p>
          {secret.extra && <p className="mt-2 break-all text-[12.5px] text-muted">{secret.extra}</p>}
          <TextLink className="mt-2 text-[13px]" onClick={() => setSecret(null)}>Hide</TextLink>
        </div>
      )}
    </div>
  );
}

function ShortcutsSection({ ask }: { ask: string }) {
  const [q, setQ] = useState<Awaited<ReturnType<typeof S.quickStatus>> | null>(null);
  useEffect(() => { S.quickStatus().then(setQ).catch(() => setQ(null)); }, []);
  return (
    <div className="px-5 py-2">
      <ul className="divide-y-[0.8px] divide-line">
        {[...SHORTCUTS, [ask.split("+").join(" "), "Open or close the chat box (change it in General)"]].map(([k, what]) => (
          <li key={k} className="flex items-center gap-4 py-3 text-[13.5px]">
            <span className="w-[120px] shrink-0">{k.split(" ").flatMap(p => (IS_MAC && MAC_KEYS[p]) || shortcutKeys(p)).map(p => <kbd key={p} className="mr-1 rounded-[5px] border-[0.8px] border-line bg-white/[0.06] px-1.5 py-0.5 font-sans text-[11px] text-muted">{p}</kbd>)}</span>
            <span className="text-muted">{what}</span>
          </li>
        ))}
      </ul>
      {q && (!q.quick || !q.reply || !q.transcribe) && (
        <Note tone="warn">
          {[!q.quick && "Summarize and Proofread need an AI provider", !q.reply && "Magic Reply needs an AI provider", !q.transcribe && "Voice needs OPENAI_API_KEY or a local Whisper server (LOCAL_STT_BASE_URL)"].filter(Boolean).join(". ")}.
        </Note>
      )}
      <Note>Proofread, Magic Reply and Voice paste into the app you are using, so Northstar's actions service needs Accessibility permission on macOS. Your clipboard is put back afterwards.</Note>
    </div>
  );
}

export default function Settings() {
  const [ask, setAsk] = useState("Control+Space");
  return (
    <div className="mx-auto max-w-[1000px] px-10 pt-10 pb-24">
      <Heading eyebrow="Settings">Make Northstar yours</Heading>
      <Lead className="mt-3 max-w-[640px]">Choose how Northstar opens, the AI account it runs on, what it may read overnight, and who else may read your notes.</Lead>
      <div className="mt-8 space-y-6">
        <Window title="General" icon={<SlidersHorizontal size={15} />}><GeneralSection onShortcut={setAsk} /></Window>
        <Window title="AI accounts" icon={<UserRound size={15} />}><AiAccountsSection /></Window>
        <Window title="AI models" icon={<Cpu size={15} />}><AiSection /></Window>
        <Window title="Overnight" icon={<Moon size={15} />}><OvernightSection /></Window>
        <Window title="Connections" icon={<Link2 size={15} />}><ConnectionsSection /></Window>
        <Window title="Sharing" icon={<Share2 size={15} />}><SharingSection /></Window>
        {IS_MAC && <Window title="Mac permissions" icon={<ShieldCheck size={15} />}><PermissionsSection /></Window>}
        <Window title="Shortcuts" icon={<Keyboard size={15} />}><ShortcutsSection ask={ask} /></Window>
      </div>
      <p className="mt-6 flex items-center gap-2 text-[12.5px] text-faint"><FolderOpen size={13} /> Your notes are plain Markdown files. <TextLink type="button" className="text-[12.5px] underline underline-offset-2" onClick={() => useProfile.getState().setOpen(true)}>See them in Profile, under Files.</TextLink></p>
    </div>
  );
}
