// Widget at the top-center of the screen: a box to hand off a task, and one line with what is running and what is
// waiting for you. Nothing else goes in here.
// On a MacBook with a camera notch it lives in the real notch: collapsed it is hidden behind the cutout (hover the
// notch to open) and the box grows out of it. Elsewhere: a drawn 220x10 black pill. The main process resizes the window.
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp } from "lucide-react";
import { checkHealth, getRuns, runSidekick } from "./api";
import { listAsks } from "./asks";

interface Geometry { hardware: boolean; width: number; height: number }
const DRAWN: Geometry = { hardware: false, width: 220, height: 10 };
const PANEL = { width: 460, height: 88 }; // same as NOTCH_EXPANDED in main/index.ts; the notch's own height is added on top

export default function Notch() {
  const bridge = window.northstar;
  const [expanded, setExpanded] = useState(false);
  const [task, setTask] = useState("");
  const [mine, setMine] = useState("");            // the latest step of the task handed off here, then how it ended
  const [running, setRunning] = useState(false);
  const [others, setOthers] = useState<string[]>([]); // everything running, as "task: latest step"
  const [waiting, setWaiting] = useState(0);      // on the Dashboard
  const leaveTimer = useRef<number | null>(null);
  const [geo, setGeo] = useState<Geometry>(() => { try { return bridge?.notchGeometry() ?? DRAWN; } catch { return DRAWN; } });
  useEffect(() => { const off = bridge?.onNotchGeometry(setGeo); return () => { off?.(); }; }, []);
  const inset = geo.hardware ? geo.height : 0;    // content starts below the hardware cutout
  const closed = { scaleX: geo.width / PANEL.width, scaleY: geo.height / (PANEL.height + inset) };

  useEffect(() => {
    for (const el of [document.documentElement, document.body, document.getElementById("root")]) {
      if (!el) continue;
      el.style.background = "transparent"; el.style.overflow = "hidden"; el.style.margin = "0";
    }
  }, []);

  const stay = () => { if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null; } };
  const collapse = useCallback(() => { stay(); setExpanded(false); }, []);
  const expand = () => { stay(); if (expanded) return; bridge?.notchExpand(); setExpanded(true); };
  // Leaving closes it after a moment, but never over a half-typed task.
  const leave = () => { stay(); if (!task.trim()) leaveTimer.current = window.setTimeout(collapse, 700); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") collapse(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); stay(); };
  }, [collapse]);

  // Looked up only while open. An offline service answers with demo data elsewhere in the app; here it counts as nothing.
  const load = useCallback(async () => {
    const up = await checkHealth();
    const [runs, work, list, asks] = await Promise.all([
      up.actions ? getRuns().catch(() => []) : [],
      window.starship?.work.list().catch(() => null),
      window.starship?.suggestions.list().catch(() => null),
      listAsks(),
    ]);
    const helping = ((work?.tasks ?? []) as { title: string; help?: { state: string } }[]).filter(t => t.help?.state === "running");
    setOthers([...runs.filter(r => r.status === "running").map(r => (r.lastDetail ? `${r.instruction}: ${r.lastDetail}` : r.instruction)), ...helping.map(t => `Helping with ${t.title}`)]);
    setWaiting(((list?.items ?? []) as { status: string }[]).filter(i => i.status === "pending" || i.status === "failed").length + asks.length);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    void load();
    const t = window.setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [expanded, load]);
  // How a task ended stays readable for a while, then the line goes back to what is running.
  useEffect(() => { if (running || !mine) return; const t = window.setTimeout(() => setMine(""), 30_000); return () => clearTimeout(t); }, [running, mine]);

  const submit = async () => {
    const text = task.trim(); if (!text || running) return;
    setRunning(true); setTask(""); setMine("Starting…");
    try {
      if (!(await checkHealth()).actions) throw new Error("Not started: Northstar's services are off.");
      let last = "";
      await runSidekick(text, s => { last = s.action; setMine(s.detail || s.action); });
      if (last === "stopped") setMine("Paused for your OK.");
    } catch (e) { setMine((e as Error).message || "That did not work."); }
    setRunning(false); void load();
  };

  const busy = running || others.length > 0;
  const now = mine || others[0] || "Nothing running";
  const more = others.length - 1;

  return (
    <div className="fixed inset-0 flex items-start justify-center overflow-hidden bg-transparent font-sans">
      <AnimatePresence initial={false} mode="wait" onExitComplete={() => { if (!expanded) bridge?.notchCollapse(); }}>
        {!expanded ? (
          <motion.div key="pill" onMouseEnter={expand} onClick={expand}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.05 } }}
            className="cursor-pointer rounded-b-[10px] bg-black"
            style={{ width: geo.width, height: geo.height,
              // Behind real hardware the pill stays pure black so it is indistinguishable from the cutout.
              boxShadow: geo.hardware ? undefined : "inset 0 -1px 0 rgba(255,255,255,0.12), inset 0 0 0 1px rgba(255,255,255,0.04)" }} />
        ) : (
          <motion.div key="panel" onMouseEnter={stay} onMouseLeave={leave}
            initial={{ ...closed, opacity: geo.hardware ? 1 : 0.6 }}
            animate={{ scaleY: 1, scaleX: 1, opacity: 1, transition: { duration: 0.22, ease: "easeOut" } }}
            exit={{ ...closed, opacity: geo.hardware ? 1 : 0, transition: { duration: 0.18, ease: "easeIn" } }}
            style={{ transformOrigin: "top center", width: PANEL.width, height: PANEL.height + inset, paddingTop: inset }}
            className="overflow-hidden rounded-b-[24px] border border-t-0 border-white/10 bg-black text-ink">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.12, duration: 0.18 } }} exit={{ opacity: 0, transition: { duration: 0.06 } }} className="px-3.5 pt-2">
              <div className="flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] pr-1.5 pl-4 focus-within:border-white/25">
                <input autoFocus value={task} onChange={e => setTask(e.target.value)} aria-label="Hand off a task" placeholder="Hand off a task…"
                  onKeyDown={e => { if (e.key === "Enter") void submit(); }}
                  className="min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-faint" />
                {task.trim() && <button type="button" aria-label="Hand off" disabled={running} title={running ? "One task at a time from here" : "Hand off"} onClick={() => void submit()} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-black disabled:opacity-40"><ArrowUp size={14} /></button>}
              </div>
              <div className="flex h-7 items-center gap-3 px-2 text-[12px]">
                <p role="status" title={[...(mine ? [mine] : []), ...others].join("\n")} className={`flex min-w-0 flex-1 items-center gap-1.5 ${busy || mine ? "text-muted" : "text-faint"}`}>
                  {busy && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
                  <span className="truncate">{now}</span>{more > 0 && <span className="shrink-0 text-faint">+{more} more</span>}
                </p>
                {waiting > 0
                  ? <button type="button" onClick={() => bridge?.notchOpenMain("dashboard")} className="shrink-0 rounded-full px-1 font-medium text-accent hover:underline">{waiting} waiting for you</button>
                  : <span className="shrink-0 px-1 text-faint">Nothing waiting</span>}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
