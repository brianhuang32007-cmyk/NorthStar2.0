// The Agents tab, and the agent store (Chrome Web Store-style; hidden for now, see src/features.ts). Built agents are made from one sentence in the chat box
// (or here), run on their triggers, and ask before changing anything. The store lists agents other people
// published; free ones install in one click, paid ones open Stripe Checkout first.
import { AGENT_STORE } from "../../../features";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Play, Plus, Search, Trash2, Upload, X } from "lucide-react";
import * as A from "@/agentsApi";
import { agentsPage, agentsThemeChanged } from "@/agents";
import { useUI } from "@/store";
import { useTheme } from "@/theme";
import { Card, Heading, Lead, PrimaryButton, SecondaryButton, TextLink, relTime } from "@/components/ui";

declare global { interface Window { agents?: import("../../../preload/agents").AgentsBridge } }

const CATEGORIES = ["All", "Productivity", "Email", "Calendar", "School", "Career", "Research", "Personal", "Other"];
const inputCls = "no-drag w-full rounded-[10px] border-[0.8px] border-line bg-white/[0.03] px-3 py-2.5 text-[14px] text-ink placeholder:text-faint focus:border-white/25 outline-none transition-colors";

function Dot({ color, size = 40 }: { color: string; size?: number }) {
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center rounded-[12px]" style={{ width: size, height: size, background: `${color}26` }}>
      <span className="absolute inset-0 rounded-[12px] opacity-40 blur-[10px]" style={{ background: color }} />
      <svg viewBox="0 0 32 32" width={size * 0.55} height={size * 0.55} className="relative">
        <path d="M16 6 L18.2 13.8 L26 16 L18.2 18.2 L16 26 L13.8 18.2 L6 16 L13.8 13.8 Z" fill={color} />
      </svg>
    </span>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`no-drag relative h-6 w-11 shrink-0 rounded-full transition-colors duration-150 ${on ? "bg-accent" : "bg-white/15"}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] transition-all duration-150 ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

function Permissions({ tools, approval }: { tools: A.ToolName[]; approval?: A.ToolName[] }) {
  const ask = new Set(approval ?? []);
  return (
    <ul className="space-y-1.5 text-[13px] text-muted">
      {tools.filter(t => t !== "notify").map(t => <li key={t}>· {A.TOOL_LABELS[t]}{ask.has(t) || ["calendar_create_event", "email_draft_reply", "sidekick_task"].includes(t) ? " (asks you first)" : ""}</li>)}
    </ul>
  );
}

// ---------------------------------------------------------------- building an agent here
function Builder({ onCreated, prefill = "" }: { onCreated: () => void; prefill?: string }) {
  const [prompt, setPrompt] = useState(prefill);
  const [draft, setDraft] = useState<A.AgentDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => setPrompt(prefill), [prefill]);
  const build = async () => {
    setBusy(true); setErr("");
    try { setDraft(await A.buildAgent(prompt)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const create = async () => {
    if (!draft) return;
    setBusy(true);
    try { await A.saveDraft(draft); setDraft(null); setPrompt(""); onCreated(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card className="p-5">
      <p className="text-[14px] text-ink">Describe what the agent should do</p>
      <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={2} className={`${inputCls} mt-3 resize-none`}
        placeholder="e.g. Read my emails and set up calendar events for any meetings in them" />
      <div className="mt-3 flex items-center gap-3">
        <PrimaryButton glow={false} className="h-10 px-5 text-[14px]" disabled={busy || prompt.trim().length < 8} onClick={() => void build()}>
          {busy && !draft ? <Loader2 size={15} className="animate-spin" /> : "Build agent"}
        </PrimaryButton>
        {err && <p className="text-[13px] text-amber-300/90">{err}</p>}
      </div>
      {draft && (
        <div className="mt-5 border-t-[0.8px] border-line pt-5">
          <div className="flex items-start gap-4">
            <Dot color="#8B5CF6" />
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-medium text-ink">{draft.name}</p>
              <p className="text-[13px] text-muted">{draft.tagline}</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-warm/85">{draft.description}</p>
              <p className="mt-3 text-[12.5px] text-faint">{draft.triggers.map(A.triggerText).join(" · ")}</p>
              <div className="mt-2"><Permissions tools={draft.tools} approval={draft.approval} /></div>
            </div>
          </div>
          <div className="mt-4 flex gap-3">
            <PrimaryButton glow={false} className="h-10 px-5 text-[14px]" disabled={busy} onClick={() => void create()}>Create agent</PrimaryButton>
            <TextLink className="text-[13px]" onClick={() => setDraft(null)}>Discard</TextLink>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- publishing
function PublishDialog({ agent, onClose }: { agent: A.Agent; onClose: (published?: boolean) => void }) {
  const [spec, setSpec] = useState<A.AgentDraft | null>(null);
  const [price, setPrice] = useState("0");
  const [name, setName] = useState(useUI.getState().userName || "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { A.publishDraft(agent.id).then(setSpec).catch(e => setErr((e as Error).message)); }, [agent.id]);
  const go = async () => {
    if (!spec) return;
    const cents = Math.round(Number(price || 0) * 100);
    setBusy(true); setErr("");
    try { await A.publish(spec, cents, agent.color, name.trim() || "Anonymous"); onClose(true); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => onClose()}>
      <Card className="w-[560px] max-w-full p-6"><div onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between"><p className="text-[17px] text-ink">Publish {agent.name}</p>
          <button aria-label="Close" onClick={() => onClose()} className="text-muted hover:text-ink"><X size={16} /></button></div>
        <p className="mt-1 text-[13px] text-muted">Northstar removed your personal details so it works for anyone. Check it before it goes public.</p>
        {!spec && !err && <p className="mt-4 flex items-center gap-2 text-[13px] text-muted"><Loader2 size={14} className="animate-spin" />Preparing…</p>}
        {spec && (<>
          <label className="mt-4 block text-[11.5px] uppercase tracking-[0.12em] text-faint">Tagline</label>
          <input className={`${inputCls} mt-1.5`} value={spec.tagline} onChange={e => setSpec({ ...spec, tagline: e.target.value })} />
          <label className="mt-3 block text-[11.5px] uppercase tracking-[0.12em] text-faint">Description</label>
          <textarea rows={3} className={`${inputCls} mt-1.5 resize-none`} value={spec.description} onChange={e => setSpec({ ...spec, description: e.target.value })} />
          <label className="mt-3 block text-[11.5px] uppercase tracking-[0.12em] text-faint">Instructions people will get</label>
          <textarea rows={5} className={`${inputCls} mt-1.5 resize-none font-mono text-[12.5px]`} value={spec.instructions} onChange={e => setSpec({ ...spec, instructions: e.target.value })} />
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div><label className="block text-[11.5px] uppercase tracking-[0.12em] text-faint">Price (USD, 0 = free)</label>
              <input className={`${inputCls} mt-1.5`} inputMode="decimal" value={price} onChange={e => setPrice(e.target.value.replace(/[^0-9.]/g, ""))} /></div>
            <div><label className="block text-[11.5px] uppercase tracking-[0.12em] text-faint">Publisher name</label>
              <input className={`${inputCls} mt-1.5`} value={name} onChange={e => setName(e.target.value)} placeholder="Shown on the listing" /></div>
          </div>
        </>)}
        {err && <p className="mt-3 text-[13px] text-amber-300/90">{err}</p>}
        <div className="mt-5 flex justify-end gap-3">
          <TextLink className="text-[13px]" onClick={() => onClose()}>Cancel</TextLink>
          <PrimaryButton glow={false} className="h-10 px-5 text-[14px]" disabled={!spec || busy} onClick={() => void go()}>Publish</PrimaryButton>
        </div>
      </div></Card>
    </div>
  );
}

// ---------------------------------------------------------------- my agents
/** The Agents tab. The list and the six tabs of each agent are a plain DOM page (src/agents); agents made from one
    sentence ("Built by you") are drawn here and placed in it. In a browser, without the app, only those are shown. */
export function MyAgents() {
  const host = useRef<HTMLDivElement>(null);
  const [built, setBuilt] = useState<HTMLElement | null>(null);
  const theme = useTheme(s => s.theme);
  const lastTheme = useRef(theme);
  useLayoutEffect(() => { if (window.agents) host.current?.replaceChildren(agentsPage(setBuilt)); }, []);
  useEffect(() => { if (lastTheme.current !== theme) { lastTheme.current = theme; agentsThemeChanged(); } }, [theme]);
  if (!window.agents) return <BuiltAgents />;
  return <><div ref={host} className="absolute inset-0" />{built && createPortal(<BuiltAgents />, built)}</>;
}

function BuiltAgents() {
  const [agents, setAgents] = useState<A.Agent[] | null | false>(null);
  const [ideas, setIdeas] = useState<string[]>([]);
  const [prefill, setPrefill] = useState("");
  const [building, setBuilding] = useState(false);
  const [publishing, setPublishing] = useState<A.Agent | null>(null);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const load = () => A.listAgents().then(setAgents).catch(() => setAgents(false));
  useEffect(() => {
    void load(); A.suggestions().then(setIdeas).catch(() => {});
    const t = setInterval(() => void load(), 5000); return () => clearInterval(t);
  }, []);
  const run = async (a: A.Agent) => { setRunning(r => ({ ...r, [a.id]: true })); await A.runAgent(a.id).catch(() => {}); setTimeout(() => setRunning(r => ({ ...r, [a.id]: false })), 4000); };

  return (
    <div className="built-agents mx-auto max-w-[1100px] px-10 pt-10 pb-24">
      <div className="flex items-end justify-between gap-6">
        <div><Heading eyebrow="Agents">Built by you</Heading>
          <Lead className="mt-2 max-w-[620px]">Tell Northstar what to automate. Your agents use what Northstar knows about you, and ask before they change anything.</Lead></div>
        <PrimaryButton className="h-11 shrink-0 px-5 text-[14px]" onClick={() => { setPrefill(""); setBuilding(b => !b); }}><Plus size={16} className="mr-1.5 inline" />New agent</PrimaryButton>
      </div>

      <AnimatePresence>{building && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="mt-6 overflow-hidden">
          <Builder prefill={prefill} onCreated={() => { setBuilding(false); void load(); }} />
        </motion.div>
      )}</AnimatePresence>

      {ideas.length > 0 && (
        <div className="mt-8">
          <p className="text-[11.5px] uppercase tracking-[0.12em] text-faint">For you, from what Northstar has learned</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {ideas.map(i => (
              <button key={i} onClick={() => { setPrefill(i); setBuilding(true); }}
                className="no-drag rounded-full border-[0.8px] border-line bg-white/[0.03] px-3.5 py-2 text-left text-[13px] text-muted transition-colors hover:border-white/25 hover:text-ink">{i}</button>
            ))}
          </div>
        </div>
      )}

      {agents === false && <p className="mt-10 text-[14px] text-muted">The memory service is not running, so your agents can't be shown. Start Northstar's services.</p>}
      {agents && agents.length === 0 && !building && (
        <Card className="mt-10 p-8 text-center">
          <p className="text-[16px] text-ink">No agents yet</p>
          <p className="mt-2 text-[14px] text-muted">Click the Northstar logo on your desktop and say "make an agent that…"{AGENT_STORE ? ", or browse the Store" : ""}.</p>
          <div className="mt-5 flex justify-center gap-3">
            <PrimaryButton glow={false} className="h-10 px-5 text-[14px]" onClick={() => setBuilding(true)}>Build one</PrimaryButton>
            {AGENT_STORE && <SecondaryButton className="h-10 px-5 text-[14px]" onClick={() => useUI.getState().setScreen("store")}>Browse the Store</SecondaryButton>}
          </div>
        </Card>
      )}
      <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
        {(agents || []).map(a => (
          <Card key={a.id} className="flex flex-col p-5">
            <div className="flex items-start gap-4">
              <Dot color={a.color} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><p className="truncate text-[16px] font-medium text-ink">{a.name}</p>
                  {a.origin.type === "store" && <span className="rounded-[5px] border-[0.8px] border-line px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-muted">Store</span>}</div>
                <p className="truncate text-[13px] text-muted">{a.tagline}</p>
              </div>
              <Toggle on={a.enabled} label={`Turn ${a.name} ${a.enabled ? "off" : "on"}`} onChange={v => void A.updateAgent(a.id, { enabled: v }).then(load)} />
            </div>
            <p className="mt-3 text-[12.5px] text-faint">{a.triggers.map(A.triggerText).join(" · ")}{a.origin.publisher ? ` · by ${a.origin.publisher}` : ""}</p>
            {a.stats.lastReport && <p className="mt-2 line-clamp-2 text-[13px] text-warm/80">{a.stats.lastStatus === "error" ? "Problem: " : ""}{a.stats.lastReport}</p>}
            {a.stats.lastRunAt && <p className="mt-1 text-[12px] text-faint">Last ran {relTime(a.stats.lastRunAt)} · {a.stats.runs} runs</p>}
            <div className="mt-auto flex items-center gap-4 pt-4">
              <TextLink className="flex items-center gap-1.5 text-[13px]" onClick={() => void run(a)}>
                {running[a.id] ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}Run now</TextLink>
              {AGENT_STORE && a.origin.type === "mine" && <TextLink className="flex items-center gap-1.5 text-[13px]" onClick={() => setPublishing(a)}><Upload size={13} />Publish</TextLink>}
              <TextLink className="ml-auto flex items-center gap-1.5 text-[13px]" onClick={() => void A.deleteAgent(a.id).then(load)}><Trash2 size={13} />Remove</TextLink>
            </div>
          </Card>
        ))}
      </div>
      {publishing && <PublishDialog agent={publishing} onClose={() => setPublishing(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- the store
export function Store() {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [sort, setSort] = useState<"popular" | "new">("popular");
  const [items, setItems] = useState<A.StoreListing[] | null | false>(null);
  const [installed, setInstalled] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<A.StoreListing | null>(null);
  const [state, setState] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");

  const load = () => A.browse({ search, category, sort }).then(setItems).catch(e => { setItems(false); setErr((e as Error).message); });
  useEffect(() => { const t = setTimeout(() => void load(), 200); return () => clearTimeout(t); }, [search, category, sort]);
  useEffect(() => { A.listAgents().then(as => setInstalled(new Set(as.map(a => a.origin.listingId).filter(Boolean) as string[]))).catch(() => {}); }, []);

  const get = async (l: A.StoreListing) => {
    setState(s => ({ ...s, [l.id]: "working" }));
    try {
      const r = await A.acquire(l.id);
      if (r.checkoutUrl) {
        window.northstar ? window.northstar.openExternal(r.checkoutUrl) : window.open(r.checkoutUrl, "_blank");
        setState(s => ({ ...s, [l.id]: "checkout" }));
        // Wait for the payment to land, then install.
        for (let i = 0; i < 120; i++) {
          await new Promise(res => setTimeout(res, 3000));
          const me = await A.storeMe().catch(() => null);
          if (me?.owned.includes(l.id)) { const again = await A.acquire(l.id); if (again.listing) { await A.installListing(again.listing); break; } }
        }
      } else if (r.listing) await A.installListing(r.listing);
      setInstalled(s => new Set([...s, l.id]));
      setState(s => ({ ...s, [l.id]: "" }));
    } catch (e) { setState(s => ({ ...s, [l.id]: (e as Error).message })); }
  };

  const button = (l: A.StoreListing, big = false) => {
    const st = state[l.id];
    const cls = big ? "h-11 px-6 text-[14px]" : "h-9 px-4 text-[13px]";
    if (installed.has(l.id)) return <SecondaryButton className={cls} disabled>Installed</SecondaryButton>;
    if (st === "working") return <SecondaryButton className={cls} disabled><Loader2 size={14} className="animate-spin" /></SecondaryButton>;
    if (st === "checkout") return <SecondaryButton className={cls} disabled>Finish payment in your browser…</SecondaryButton>;
    return <PrimaryButton glow={false} className={cls} onClick={e => { e.stopPropagation(); void get(l); }}>
      {l.priceCents === 0 || l.owned ? "Get" : `Buy ${A.money(l.priceCents)}`}</PrimaryButton>;
  };

  const featured = useMemo(() => (items || []).slice(0, 3), [items]);

  return (
    <div className="mx-auto max-w-[1100px] px-10 pt-10 pb-24">
      <Heading eyebrow="Store">Agents people built</Heading>
      <Lead className="mt-2 max-w-[620px]">Install an agent in one click. Every agent shows what it can read and what it asks before doing.</Lead>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[260px] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className={`${inputCls} pl-9`} placeholder="Search agents" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-1 rounded-full border-[0.8px] border-line p-1">
          {(["popular", "new"] as const).map(s => (
            <button key={s} onClick={() => setSort(s)} className={`no-drag rounded-full px-3 py-1.5 text-[13px] capitalize ${sort === s ? "bg-white/10 text-ink" : "text-muted hover:text-ink"}`}>{s}</button>
          ))}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {CATEGORIES.map(c => (
          <button key={c} onClick={() => setCategory(c)}
            className={`no-drag rounded-full border-[0.8px] px-3.5 py-1.5 text-[13px] transition-colors ${category === c ? "border-white/30 bg-white/10 text-ink" : "border-line text-muted hover:text-ink"}`}>{c}</button>
        ))}
      </div>

      {items === false && <p className="mt-10 text-[14px] text-muted">The store could not be reached{err ? ` (${err})` : ""}. Check your connection, then try again.</p>}
      {items && items.length === 0 && <p className="mt-10 text-[14px] text-muted">No agents match. Build one and publish it from Your agents.</p>}

      {items && !search && category === "All" && featured.length > 0 && (
        <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
          {featured.map(l => (
            <button key={l.id} onClick={() => setOpen(l)} className="no-drag text-left">
              <Card className="relative overflow-hidden p-5">
                <span className="absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-30 blur-[40px]" style={{ background: l.color }} />
                <Dot color={l.color} size={48} />
                <p className="mt-4 text-[16px] font-medium text-ink">{l.name}</p>
                <p className="mt-1 line-clamp-2 text-[13px] text-muted">{l.tagline}</p>
                <p className="mt-3 text-[12px] text-faint">{l.publisherName} · {l.installs} installs · {A.money(l.priceCents)}</p>
              </Card>
            </button>
          ))}
        </div>
      )}

      <div className="mt-6 divide-y-[0.8px] divide-line">
        {(items || []).map(l => (
          <div key={l.id} role="button" tabIndex={0} onClick={() => setOpen(l)} onKeyDown={e => e.key === "Enter" && setOpen(l)}
            className="no-drag flex cursor-pointer items-center gap-4 py-4 transition-colors hover:bg-white/[0.02]">
            <Dot color={l.color} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] text-ink">{l.name}</p>
              <p className="truncate text-[13px] text-muted">{l.tagline}</p>
              <p className="mt-0.5 text-[12px] text-faint">{l.category} · {l.publisherName} · {l.installs} installs</p>
            </div>
            <span className="w-16 text-right text-[13px] text-muted">{A.money(l.priceCents)}</span>
            {button(l)}
          </div>
        ))}
      </div>
      {Object.entries(state).filter(([, v]) => v && v !== "working" && v !== "checkout").map(([k, v]) => <p key={k} className="mt-3 text-[13px] text-amber-300/90">{v}</p>)}

      <AnimatePresence>{open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={() => setOpen(null)}>
          <motion.div initial={{ x: 40 }} animate={{ x: 0 }} exit={{ x: 40 }} transition={{ duration: 0.22 }} onClick={e => e.stopPropagation()}
            className="h-full w-[460px] max-w-full overflow-y-auto border-l-[0.8px] border-line bg-surface p-7">
            <div className="flex justify-between"><Dot color={open.color} size={56} />
              <button aria-label="Close" onClick={() => setOpen(null)} className="text-muted hover:text-ink"><X size={18} /></button></div>
            <p className="mt-4 text-[22px] tracking-[-0.02em] text-ink">{open.name}</p>
            <p className="mt-1 text-[14px] text-muted">{open.tagline}</p>
            <p className="mt-2 text-[12.5px] text-faint">{open.category} · by {open.publisherName} · {open.installs} installs · v{open.version}</p>
            <div className="mt-5">{button(open, true)}</div>
            <p className="mt-6 text-[14px] leading-relaxed text-warm/85">{open.description}</p>
            <p className="mt-6 text-[11.5px] uppercase tracking-[0.12em] text-faint">When it runs</p>
            <p className="mt-2 text-[13px] text-muted">{open.triggers.map(A.triggerText).join(" · ")}</p>
            <p className="mt-6 text-[11.5px] uppercase tracking-[0.12em] text-faint">What it can do</p>
            <div className="mt-2"><Permissions tools={open.tools} /></div>
            <p className="mt-6 text-[12.5px] leading-relaxed text-faint">Installed agents run on your computer with your Northstar data. Nothing they do that changes something happens without your OK in the chat.</p>
          </motion.div>
        </motion.div>
      )}</AnimatePresence>
    </div>
  );
}
