// The chat box that opens under the floating Northstar logo. One place to talk to Northstar:
//  - closed it is only the bar: what waits for an OK is on the Dashboard (asks.ts), one press of the eye button away
//  - anything you ask goes to the Dashboard's assistant; what it wants to do comes back as cards to approve
//  - the eye button opens Quick View: Dashboard, Schedule and Email (components/QuickView.tsx)
//  - "make an agent that…" → Northstar designs the agent and shows a card to create it
//  - "change / run my <agent>" → edits or runs it
//  - agents report here
//  - Take Over and Summarize (hotkeys) report here too
// In Electron it is its own frameless window (#ask). In a plain browser it renders centered on a dark page.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Check, Eye, Loader2, Maximize2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { runSidekick } from "@/api";
import * as A from "@/agentsApi";
import { useUI, type Screen } from "@/store";
import { showTheme, useTheme } from "@/theme";
import { LogoMark, PrimaryButton, TextLink } from "@/components/ui";
import ApprovalCard, { type Suggestion } from "@/components/ApprovalCard";
import QuickView, { type QuickViewHandle } from "@/components/QuickView";
import { ResizeEdges, handles, moveBy } from "@/components/WindowHandles";
import { BAR, moveBox, placeBox, type AskPlace } from "@/askPlace";
import type { AskStep } from "@/local-types";

// About building, changing or running an agent: the agent builder. Everything else: the assistant.
const ABOUT_AGENTS = /\bagents?\b/i;
const EDGE = "linear-gradient(90deg,#FF8A3D,#FF3DA5,#8B5CF6,#3B82F6)";

type Msg =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string; title?: string; md?: boolean }
  | { id: string; role: "assist"; steps: { line: string; wait?: string }[] }
  | { id: string; role: "card"; item: Suggestion }
  | { id: string; role: "draft"; draft: A.AgentDraft; agentId: string | null; state: "open" | "saving" | "saved" | "discarded"; saved?: A.Agent }
  | { id: string; role: "agent"; item: A.ChatItem }
  | { id: string; role: "task"; text: string; steps: AskStep[]; running: boolean; ended?: "done" | "stopped" }
  | { id: string; role: "working"; text: string };

const uid = () => Math.random().toString(36).slice(2, 10);

/** Browser fallback: when the hash leaves #ask (maximize), swap this tab over to the full app. */
export function AskRoot({ app }: { app: ReactNode }) {
  const [isAsk, setIsAsk] = useState(true);
  useEffect(() => {
    const onHash = () => setIsAsk(window.location.hash === "#ask");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return isAsk ? <Ask /> : <>{app}</>;
}

function openMain(screen: Screen) {
  if (window.northstar) { window.northstar.openMain(screen); return; }
  useUI.getState().setScreen(screen);
  window.location.hash = "";
}

function DraftCard({ m, onSave, onChange, onDiscard }: {
  m: Extract<Msg, { role: "draft" }>; onSave: () => void; onChange: () => void; onDiscard: () => void;
}) {
  const d = m.draft;
  const approvalTools = new Set(d.approval);
  return (
    <div className="rounded-[14px] border-[0.8px] border-line bg-white/[0.03] p-4">
      <div className="flex items-center gap-3">
        <span className="h-8 w-8 shrink-0 rounded-full" style={{ background: "conic-gradient(from 200deg,#FF8A3D,#FF3DA5,#8B5CF6,#3B82F6,#FF8A3D)" }} />
        <div className="min-w-0">
          <p className="truncate text-[15px] font-medium text-ink">{d.name}</p>
          <p className="truncate text-[12.5px] text-muted">{d.tagline}</p>
        </div>
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-warm/85">{d.description}</p>
      <ul className="mt-3 space-y-1 text-[12.5px] text-muted">
        {d.triggers.map((t, i) => <li key={i}>Runs: {A.triggerText(t)}</li>)}
        {d.tools.filter(t => t !== "notify").map(t => (
          <li key={t} className="flex items-center gap-2"><Check size={12} className="text-accent" />{A.TOOL_LABELS[t]}{approvalTools.has(t) ? " · asks you first" : ""}</li>
        ))}
      </ul>
      {m.state === "saved" && m.saved ? (
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-[12.5px] text-emerald-300/90">{m.agentId ? "Updated." : "Created."} It's in My agents.</p>
          <div className="flex gap-3">
            <TextLink className="text-[13px]" onClick={() => void A.runAgent(m.saved!.id)}>Run now</TextLink>
            <TextLink className="text-[13px]" onClick={() => openMain("agents")}>Open</TextLink>
          </div>
        </div>
      ) : m.state === "discarded" ? (
        <p className="mt-3 text-[12.5px] text-faint">Discarded.</p>
      ) : (
        <div className="mt-3 flex items-center gap-3">
          <PrimaryButton glow={false} className="h-9 px-4 text-[13px]" disabled={m.state === "saving"} onClick={onSave}>
            {m.state === "saving" ? "Saving…" : m.agentId ? "Save changes" : "Create agent"}
          </PrimaryButton>
          <TextLink className="text-[13px]" onClick={onChange}>Change something</TextLink>
          <TextLink className="text-[13px]" onClick={onDiscard}>Discard</TextLink>
        </div>
      )}
    </div>
  );
}

const MOVE_MS = 420;
const MOVE = ["left", "top", "width", "height", "border-radius"].map(p => `${p} ${MOVE_MS}ms cubic-bezier(.4, 0, .1, 1)`).join(", ");
/** Without the app there is no logo: the box sits near the top of the page. */
const inBrowser = (): AskPlace => ({ area: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, anchor: { x: window.innerWidth / 2, y: window.innerHeight * 0.1, width: 0, height: 6 }, over: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, box: {} });

export default function Ask() {
  const theme = useTheme(s => s.theme);
  useEffect(() => showTheme(theme), [theme]);
  const inElectron = !!window.northstar;
  const [text, setText] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(false);                    // Quick View
  const [page, setPage] = useState(0);
  const quick = useRef<QuickViewHandle>(null);
  const viewRef = useRef(false); viewRef.current = view;
  // The button that opens the main window is there only while that window is not open already.
  const [mainOpen, setMainOpen] = useState(() => window.northstar?.mainOpen() ?? false);
  useEffect(() => window.northstar?.onMainOpen(setMainOpen), []);
  // Quick View is put in place unseen, then the box opens onto it; it leaves once the box has closed.
  const [viewThere, setViewThere] = useState(false);
  const leaving = useRef(0);
  const showView = (on: boolean) => {
    clearTimeout(leaving.current);
    if (!on) { setView(false); leaving.current = window.setTimeout(() => setViewThere(false), MOVE_MS + 60); return; }
    setViewThere(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setView(true)));
  };
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const seenAt = useRef<string>(new Date().toISOString());

  const push = (m: Msg) => setMsgs(prev => [...prev, m]);
  const patch = (id: string, f: (m: Msg) => Msg) => setMsgs(prev => prev.map(m => (m.id === id ? f(m) : m)));
  const drop = (id: string) => setMsgs(prev => prev.filter(m => m.id !== id));

  // Agents talk here: poll their feed (reports, notifications). What they need an OK for is on the Dashboard.
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const items = await A.agentChat(seenAt.current);
        if (!live || !items.length) return;
        seenAt.current = items[items.length - 1].at;
        setMsgs(prev => [...prev, ...items.filter(item => item.kind !== "approval").map(item => ({ id: item.id, role: "agent" as const, item }))]);
      } catch { /* memory not running */ }
    };
    const t = setInterval(tick, 4000);
    return () => { live = false; clearInterval(t); };
  }, []);

  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [msgs]);

  const runTask = async (instruction: string, mode?: "desktop" | "browser", label?: string) => {
    const id = uid();
    push({ id, role: "task", text: label ?? instruction, steps: [], running: true });
    let last: AskStep | undefined;
    await runSidekick(instruction, s => { last = s; patch(id, m => (m.role === "task" ? { ...m, steps: [...m.steps, s] } : m)); }, mode);
    patch(id, m => (m.role === "task" ? { ...m, running: false, ended: last?.action === "stopped" ? "stopped" : "done" } : m));
  };

  // The Dashboard's assistant: reads what it needs, shows its steps, and answers with cards to approve.
  const assist = async (t: string) => {
    const id = uid();
    push({ id, role: "assist", steps: [] });
    const off = window.starship!.onDashboardProgress(p => patch(id, m => (m.role === "assist" ? { ...m, steps: [...m.steps, p] } : m)));
    try {
      const r: { ok: boolean; answer?: string; reply?: string; items?: Suggestion[]; item?: Suggestion } = await window.starship!.suggestions.ask(t);
      const cards = r.items ?? (r.item ? [r.item] : []);
      push({ id: uid(), role: "assistant", md: true, text: (r.ok && r.answer) || r.reply || "Done." });
      cards.forEach(item => push({ id: item.id, role: "card", item }));
    } finally { off(); drop(id); }
  };

  const send = async (raw: string) => {
    const t = raw.trim(); if (!t || busyRef.current) return;
    setText(""); setBusy(true); if (viewRef.current) showView(false);
    push({ id: uid(), role: "user", text: t });
    if (window.starship && !ABOUT_AGENTS.test(t)) {
      try { await assist(t); } catch (e) { push({ id: uid(), role: "assistant", text: (e as Error).message }); }
      setBusy(false); input.current?.focus();
      return;
    }
    const wid = uid();
    push({ id: wid, role: "working", text: "Thinking…" });
    try {
      const r = await A.askAssistant(t);
      drop(wid);
      if (r.intent === "build" || r.intent === "edit") push({ id: uid(), role: "draft", draft: r.draft, agentId: r.agentId, state: "open" });
      else if (r.intent === "task") await runTask(t);
      else push({ id: uid(), role: "assistant", text: "reply" in r ? r.reply : "" });
    } catch (e) {
      drop(wid);
      // Northstar's memory service is not running: a plain task still works through Sidekick.
      if (/fetch|Failed|NetworkError/i.test((e as Error).message)) await runTask(t);
      else push({ id: uid(), role: "assistant", text: (e as Error).message });
    } finally { setBusy(false); input.current?.focus(); }
  };

  const saveDraft = async (m: Extract<Msg, { role: "draft" }>) => {
    patch(m.id, x => (x.role === "draft" ? { ...x, state: "saving" } : x));
    try {
      const saved = await A.saveDraft(m.draft, m.agentId);
      patch(m.id, x => (x.role === "draft" ? { ...x, state: "saved", saved } : x));
    } catch (e) {
      patch(m.id, x => (x.role === "draft" ? { ...x, state: "open" } : x));
      push({ id: uid(), role: "assistant", text: (e as Error).message });
    }
  };

  // Quick actions (Summarize) and Take Over arrive from the main process.
  useEffect(() => {
    const off = window.northstar?.onQuick(q => {
      if (q.kind === "run") { void runTask(q.instruction, q.mode, "Take over what I'm doing"); return; }
      if (q.kind === "status") { push({ id: "quick-status", role: "working", text: q.text }); return; }
      drop("quick-status");
      push({ id: uid(), role: "assistant", title: q.title, text: q.text });
    });
    return () => { off?.(); };
  }, []);

  // The box lives in a see-through window that covers the screen, so it can move and change size smoothly.
  const [place, setPlace] = useState<AskPlace>(inBrowser);
  const [content, setContent] = useState(0);                  // the height the chat needs under the bar
  const [held, setHeld] = useState(false);
  const chat = useRef<HTMLDivElement>(null);
  const mode = view ? "view" : "chat";
  const empty = msgs.length === 0, chatH = empty ? 0 : content;
  const at = placeBox(place, mode, chatH), chatAt = placeBox(place, "chat", chatH), viewAt = placeBox(place, "view", chatH);
  const placed = useRef(place);
  const still = held || (placed.current !== place && !place.glide); // dragged, or moved with the logo: no animation
  useLayoutEffect(() => { placed.current = place; });
  useEffect(() => {
    if (!inElectron) return;
    for (const el of [document.documentElement, document.body, document.getElementById("root")!]) { el.style.background = "transparent"; el.style.overflow = "hidden"; el.style.margin = "0"; }
    return window.northstar!.onAskPlace(setPlace);
  }, []);
  useLayoutEffect(() => {
    const el = chat.current!, measure = () => setContent(Math.ceil(el.offsetHeight));
    const ro = new ResizeObserver(measure); ro.observe(el); measure();
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const { area } = place, root = document.documentElement.style;
    root.setProperty("--toast-right", `${area.width - at.x - at.width + 20}px`); root.setProperty("--toast-bottom", `${area.height - at.y - at.height + 20}px`);
    window.northstar?.askCard({ x: at.x + area.x, y: at.y + area.y, width: at.width, height: at.height }, held);
  }, [place, held, at.x, at.y, at.width, at.height]);
  const bare = useRef(empty); bare.current = empty && !view;
  const live = useRef({ place, mode, at } as { place: AskPlace; mode: "chat" | "view"; at: typeof at }); live.current = { place, mode, at };
  useEffect(() => {
    const onScreen = () => { const { place: { area }, at: r } = live.current; return { ...r, x: r.x + area.x, y: r.y + area.y }; };
    let start = onScreen();
    handles.rect = () => (start = onScreen());
    handles.move = (r, edge, p) => {
      const { place: now, mode: m } = live.current, box = moveBox(now.box, m, start, r, edge, bare.current), { area } = now;
      setHeld(true);
      if (!edge && (p.x < area.x || p.y < area.y - 40 || p.x >= area.x + area.width || p.y >= area.y + area.height + 120)) window.northstar?.askDisplay(box, p);
      setPlace(old => ({ ...old, box }));
    };
    handles.done = () => { setHeld(false); window.northstar?.askKeep(live.current.place.box); };
  }, []);

  useEffect(() => {
    const focus = () => input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key !== "Escape" || e.defaultPrevented) return; e.preventDefault(); if (viewRef.current) showView(false); else window.northstar?.askHide(); };
    window.addEventListener("focus", focus);
    window.addEventListener("keydown", onKey);
    const offShown = window.northstar?.onAskShown(focus);
    const offBlur = window.northstar?.onAskBlur(() => { if (!busyRef.current) window.northstar?.askHide(); });
    return () => { window.removeEventListener("focus", focus); window.removeEventListener("keydown", onKey); offShown?.(); offBlur?.(); };
  }, []);


  const panel = (
    <div style={{ left: at.x, top: at.y, width: at.width, height: at.height, borderRadius: empty && !view ? "18px 18px 0 0" : "18px", transition: still ? "none" : MOVE }}
      className={`ask-box no-drag pointer-events-auto absolute overflow-hidden bg-surface ${inElectron ? "" : "shadow-[0_24px_80px_rgba(0,0,0,0.5)]"}`}>
      {/* The outline lies over the box and the coloured line over the outline, so on its own the bar ends exactly at the line. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 z-40 rounded-[inherit] border-[0.8px] border-line" />
      {inElectron && <ResizeEdges />}
      <div className="relative shrink-0">
        {/* The bar moves the window. The text field is only as tall as its text, which leaves room to hold above and below it. */}
        <div {...(inElectron ? moveBy : {})} title={inElectron ? "Drag to move" : undefined} className={`flex h-[74px] touch-none items-center gap-3 pl-5 pr-3 ${inElectron ? "cursor-grab active:cursor-grabbing" : ""}`}>
          <LogoMark size={22} />
          <input ref={input} value={text} onChange={e => setText(e.target.value)} autoFocus
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); }
              else if (view && !text && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); quick.current?.step(e.key === "ArrowRight" ? 1 : -1); }
            }}
            placeholder="Ask for anything, or describe an agent" aria-label="Ask Northstar" title=""
            className="h-9 min-w-0 flex-1 cursor-text text-ellipsis bg-transparent text-[19px] tracking-[-0.015em] text-ink outline-none placeholder:text-faint placeholder:italic" />
          {text.trim() && (
            <button aria-label="Send" onClick={() => void send(text)} disabled={busy}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-black transition-opacity disabled:opacity-40"><ArrowUp size={16} /></button>
          )}
          {!mainOpen && <button aria-label="Open Northstar" title="Open Northstar where you left it" onClick={() => (window.northstar ? window.northstar.openMain() : openMain("agents"))}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-white/10 hover:text-ink">
              <Maximize2 size={15} strokeWidth={1.75} />
            </button>}
          {window.starship && (
            <button aria-label="Quick View" aria-pressed={view} title="Quick View: Dashboard, Schedule and Email" onClick={() => { showView(!view); input.current?.focus(); }}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors duration-150 hover:bg-white/10 hover:text-ink ${view ? "bg-white/10 text-accent" : "text-muted"}`}>
              <Eye size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>
        <span aria-hidden className="absolute inset-x-0 bottom-0 z-[41] h-[2px]" style={{ background: EDGE }} />
        <span aria-hidden className="absolute inset-x-6 -bottom-1 h-[6px] opacity-70 blur-[8px]" style={{ background: EDGE }} />
      </div>

      {/* Both pages keep their own size while the box opens and closes around them, so nothing inside is laid out again. */}
      {viewThere && (
        <div inert={!view} className={`ask-page ${view ? "ask-page-in" : "ask-page-out"}`} style={{ width: viewAt.width, height: viewAt.height - BAR }}>
          <QuickView ref={quick} page={page} onPage={setPage} />
        </div>
      )}
      <div ref={chat} inert={view} className={`ask-page flex flex-col ${view ? "ask-page-out" : "ask-page-in"}`}
        style={{ width: chatAt.width, ...(place.box.chat?.height && !empty ? { height: chatAt.height - BAR } : { maxHeight: Math.min(600, place.area.height - 16) - BAR }) }}>
      {!empty && (
        <div ref={list} className="min-h-0 space-y-3 overflow-y-auto px-5 pt-4 pb-4">
          <AnimatePresence initial={false}>
            {msgs.map(m => (
              <motion.div key={m.id} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
                {m.role === "user" && <p className="ml-auto w-fit max-w-[85%] rounded-[14px] bg-white/[0.07] px-3.5 py-2 text-[14px] text-ink">{m.text}</p>}
                {m.role === "assistant" && (
                  <div className="text-[14px] leading-6 text-ink">
                    {m.title && <p className="mb-1 text-[11.5px] uppercase tracking-[0.12em] text-faint">{m.title}</p>}
                    {m.md ? <div className="space-y-2 [&_a]:text-accent [&_a]:underline [&_li]:mt-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
                      <ReactMarkdown components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>{m.text}</ReactMarkdown></div>
                      : <p className="whitespace-pre-wrap">{m.text}</p>}
                  </div>
                )}
                {m.role === "assist" && (
                  <ul className="space-y-1.5">
                    {(m.steps.length ? m.steps.slice(-5) : [{ line: "Thinking…" } as { line: string; wait?: string }]).map((s, i, arr) => (
                      <li key={i} className={`flex items-center gap-3 text-[13.5px] leading-5 ${i === arr.length - 1 ? "text-ink" : "text-muted"}`}>
                        {i === arr.length - 1 ? <Loader2 size={14} className="shrink-0 animate-spin text-accent" /> : <Check size={14} className="shrink-0 text-accent" />}
                        <span className={s.wait ? "min-w-0 flex-1" : "truncate"}>{s.line}</span>
                        {s.wait && i === arr.length - 1 && <PrimaryButton glow={false} className="!h-8 px-3.5 !text-[13px]" onClick={() => void window.starship!.dashboardContinue(s.wait!)}>Continue</PrimaryButton>}
                      </li>
                    ))}
                  </ul>
                )}
                {m.role === "card" && <ApprovalCard item={m.item} />}
                {m.role === "working" && <p className="flex items-center gap-3 text-[14px] text-muted"><Loader2 size={15} className="animate-spin text-accent" />{m.text}</p>}
                {m.role === "draft" && (
                  <DraftCard m={m} onSave={() => void saveDraft(m)}
                    onChange={() => { setText(`Change ${m.draft.name}: `); input.current?.focus(); }}
                    onDiscard={() => patch(m.id, x => (x.role === "draft" ? { ...x, state: "discarded" } : x))} />
                )}
                {m.role === "agent" && (
                  <div className="flex gap-3">
                    <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: m.item.color }} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] text-faint">{m.item.agentName} · {m.item.title}</p>
                      <p className="whitespace-pre-wrap text-[14px] leading-6 text-ink">{m.item.text}</p>
                    </div>
                  </div>
                )}
                {m.role === "task" && (
                  <div>
                    <p className="mb-1.5 text-[12px] text-faint">Sidekick · {m.text}</p>
                    <ul className="space-y-1.5">
                      {m.steps.slice(-5).map((s, i, arr) => (
                        <li key={i} className={`flex items-center gap-3 text-[13.5px] leading-5 ${i === arr.length - 1 ? "text-ink" : "text-muted"}`}>
                          {i === arr.length - 1 && m.running ? <Loader2 size={14} className="shrink-0 animate-spin text-accent" /> : <Check size={14} className="shrink-0 text-accent" />}
                          <span className="truncate">{s.detail}</span>
                        </li>
                      ))}
                      {m.running && !m.steps.length && <li className="flex items-center gap-3 text-[13.5px] text-muted"><Loader2 size={14} className="animate-spin text-accent" />Starting…</li>}
                    </ul>
                    {m.ended === "stopped" && <p className="mt-1.5 flex items-center gap-3 text-[12.5px] text-muted">Paused for your OK. It is on the Dashboard.{window.starship && <TextLink type="button" className="text-[12.5px]" onClick={() => { setPage(0); showView(true); }}>Show</TextLink>}</p>}
                  </div>
                )}
              </motion.div>
            ))}
          </AnimatePresence>
          {!busy && (
            <div className="flex justify-end gap-4 pt-1">
              <TextLink type="button" className="text-[12.5px]" onClick={() => openMain("dashboard")}>Open Dashboard</TextLink>
              <TextLink type="button" className="text-[12.5px]" onClick={() => setMsgs([])}>Clear</TextLink>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
  return <div className={`fixed inset-0 overflow-hidden ${inElectron ? "pointer-events-none" : "bg-bg"}`}>{panel}</div>;
}
