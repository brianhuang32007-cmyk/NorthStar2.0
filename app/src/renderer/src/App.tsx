import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "framer-motion";
import { useUI, type Screen } from "./store";
import { checkHealth } from "./api";
import { fetchKnownName } from "./profile";
import { AmbientGlow, GlassPill, LogoMark } from "./components/ui";
import { ProfileButton, ProfilePanel } from "./components/Profile";
import Onboarding from "./screens/Onboarding";
import CommandBar from "./screens/CommandBar";
import Settings from "./screens/Settings";
import { MyAgents, Store } from "./screens/Agents";
import Starship from "./screens/Starship";
import Saved from "./screens/Saved";
import { isTab } from "./starship";
import { AGENT_STORE } from "../../features";
import { listAsks } from "./asks";
import { Moon, Settings as SettingsIcon, Sun } from "lucide-react";
import { showTheme, useTheme } from "./theme";

// The Starship workflows (src/starship), then agents. The store comes later (src/features.ts). (The older Focus, Approve, Activity, Dashboard,
// Workflow and Knowledge screens were removed from the app; their code is still in the repo.)
// Dashboard is the glowing tab in the center of the window, with the others on either side.
type NavItem = { id: Screen; label: string };
const LEFT: NavItem[] = [
  { id: "calendar", label: "Calendar" },
  { id: "inbox", label: "Inbox" },
  { id: "work", label: "Plan" },
];
const RIGHT: NavItem[] = [
  { id: "search", label: "Search" },
  { id: "saved", label: "Editor" },
  { id: "agents", label: "Agents" },
  ...(AGENT_STORE ? [{ id: "store" as const, label: "Store" }] : []),
];
const SHOWN: Screen[] = ["dashboard", ...LEFT.map(n => n.id), ...RIGHT.map(n => n.id), "settings"];

const IRIDESCENT = "conic-gradient(from var(--ns-angle, 0deg), #FF8A3D, #FF3DA5, #8B5CF6, #3B82F6, #22D3EE, #FF8A3D)";

/** The center "home" tab: iridescent rotating ring + glow, icon, and solid white when active. */
function DashboardTab({ active, waiting, onClick }: { active: boolean; waiting: number; onClick: () => void }) {
  return (
    <motion.button onClick={onClick} whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.97 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}
      className="no-drag relative mx-2 isolate" aria-current={active ? "page" : undefined}>
      {/* soft glow */}
      <span aria-hidden className={`absolute -inset-1.5 -z-10 rounded-full blur-[10px] transition-opacity duration-300 ${active ? "opacity-70" : "opacity-40"}`}
        style={{ background: IRIDESCENT, animation: "ns-ring 6s linear infinite" }} />
      {/* rotating iridescent ring */}
      <span aria-hidden className="absolute inset-0 rounded-full p-[1.5px]" style={{ background: IRIDESCENT, animation: "ns-ring 6s linear infinite" }}>
        <span className={`block h-full w-full rounded-full transition-colors duration-300 ${active ? "bg-white" : "bg-surface"}`} />
      </span>
      <span className={`relative flex h-11 items-center gap-2 px-5 text-[14.5px] font-semibold tracking-[-0.01em] transition-colors duration-300 ${active ? "text-black" : "text-ink"}`}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
          <path d="M8 1.5 L9.6 6.4 L14.5 8 L9.6 9.6 L8 14.5 L6.4 9.6 L1.5 8 L6.4 6.4 Z" fill="currentColor" />
        </svg>
        Dashboard
      </span>
      {/* The count hangs on the edge, out of the layout, so it never makes the tab wider. */}
      {waiting > 0 && (
        <span aria-label={`${waiting} waiting for you`} className="absolute top-[37px] left-1/2 flex h-[14px] min-w-[14px] -translate-x-1/2 items-center justify-center rounded-full bg-accent px-[3.5px] text-[9.5px] leading-none font-bold text-black tabular-nums">{waiting > 99 ? "99+" : waiting}</span>
      )}
    </motion.button>
  );
}

declare global { interface Window { northstar?: import("../../preload/index").NorthstarBridge } }

export default function App() {
  const { screen, setScreen, focusTask, onboarded, openCommand, pendingCount, setPendingCount } = useUI();
  const { theme, toggle: toggleTheme } = useTheme();
  // The welcome screens are drawn for black, so light mode starts after them.
  useEffect(() => { const shown = onboarded ? theme : "dark"; showTheme(shown); window.northstar?.setTheme(shown); }, [theme, onboarded]);
  const pop = useAnimationControls();
  const inElectron = !!window.northstar;
  const isMac = window.northstar?.platform === "darwin"; // a native window: system buttons, corners, shadow and animations
  const zooms = inElectron && !isMac;
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => { const off = window.northstar?.onFullScreen(setFullScreen); return () => { off?.(); }; }, []);
  const [origin, setOrigin] = useState("50% 0%");
  const state = useRef<"hidden" | "shown">(zooms ? "hidden" : "shown");

  // Zoom the whole window out of the floating orb when it opens, and back into the orb when it hides.
  useEffect(() => {
    if (!zooms) return;
    const zoomIn = (o?: { x: number; y: number }) => {
      if (o) setOrigin(`${o.x}px ${o.y}px`);
      state.current = "shown";
      pop.set({ scale: 0.04, opacity: 0, borderRadius: 400 });
      pop.start({
        scale: 1, borderRadius: 16, opacity: 1,
        transition: { scale: { duration: 0.5, ease: [0.16, 1, 0.3, 1] }, borderRadius: { duration: 0.5, ease: [0.16, 1, 0.3, 1] }, opacity: { duration: 0.16, ease: "easeOut" } },
      });
    };
    const offIn = window.northstar!.onPopIn(zoomIn);
    const offOut = window.northstar!.onPopOut(async (o) => {
      if (o) setOrigin(`${o.x}px ${o.y}px`);
      state.current = "hidden";
      await pop.start({
        scale: 0.04, borderRadius: 400, opacity: 0,
        transition: { scale: { duration: 0.32, ease: [0.7, 0, 0.84, 0] }, borderRadius: { duration: 0.32, ease: [0.7, 0, 0.84, 0] }, opacity: { duration: 0.14, delay: 0.18, ease: "easeIn" } },
      });
      window.northstar!.poppedOut();
    });
    // Fallback: if the window became visible without a pop-in event (first launch), zoom in from the top.
    const onFocus = () => { if (state.current === "hidden") zoomIn(); };
    window.addEventListener("focus", onFocus);
    return () => { offIn(); offOut(); window.removeEventListener("focus", onFocus); };
  }, []);

  const shell = (children: React.ReactNode) => (
    <motion.div animate={pop} initial={zooms ? { scale: 0.04, opacity: 0, borderRadius: 400 } : false}
      style={zooms ? { transformOrigin: origin, willChange: "transform, opacity" } : undefined}
      className={`relative flex h-full flex-col overflow-hidden bg-bg ${zooms ? "rounded-[16px] border-[0.8px] border-white/10" : ""}`}>
      {children}
      {zooms && <WindowControls />}
    </motion.div>
  );

  useEffect(() => {
    const tick = async () => {
      await checkHealth();
      const n = (await listAsks()).length; // waiting for an OK, on the Dashboard
      setPendingCount(n); window.northstar?.setBadge(n);
    };
    tick(); const t = setInterval(tick, 15000);
    const offCmd = window.northstar?.onCommandBar(() => openCommand());
    const onKey = (e: KeyboardEvent) => { if (e.ctrlKey && e.code === "Space") { e.preventDefault(); openCommand(); } };
    window.addEventListener("keydown", onKey);
    return () => { clearInterval(t); offCmd?.(); window.removeEventListener("keydown", onKey); };
  }, []);

  // Land on a screen when asked: `ns:navigate` from Electron (Ask window → maximize), or #activity / #approve in a browser.
  useEffect(() => {
    const go = (s: string) => {
      if (document.querySelector(".ss > [class*='-overlay']")) return; // an open form or email draft stays where it is
      setScreen((SHOWN as string[]).includes(s) ? (s as Screen) : "agents");
    };
    const fromHash = () => { const h = window.location.hash.slice(1); if ((SHOWN as string[]).includes(h)) go(h); };
    fromHash(); window.addEventListener("hashchange", fromHash);
    const offNav = window.northstar?.onNavigate(go);
    return () => { window.removeEventListener("hashchange", fromHash); offNav?.(); };
  }, []);

  // No name in this browser yet: adopt one the services already know (typed earlier), otherwise the greeting asks for it.
  useEffect(() => {
    if (useUI.getState().userName) return;
    fetchKnownName().then(n => { if (n && !useUI.getState().userName) { try { localStorage.setItem("ns.userName", n); } catch {} useUI.setState({ userName: n }); } });
  }, []);

  const dragArea = useRef<HTMLDivElement>(null);

  const navTab = ({ id, label }: NavItem) => (
    <button key={id} onClick={() => setScreen(id)} aria-current={screen === id ? "page" : undefined}
      className={`relative h-10 rounded-full px-3 text-[14.3px] whitespace-nowrap max-[1000px]:px-2 max-[1000px]:text-[13.5px] font-medium tracking-[-0.01em] transition-colors duration-200 ${screen === id ? "text-ink" : "text-muted hover:text-ink"}`}>
      {screen === id && <motion.span layoutId="nav-pill" transition={{ duration: 0.3, ease: "easeOut" }} className="absolute inset-0 rounded-full bg-white/10" />}
      <span className="relative">{label}</span>
    </button>
  );

  if (!onboarded) return shell(<><AmbientGlow /><div className="drag absolute inset-x-0 top-0 h-12" /><Onboarding /></>);

  return shell(
    <>
      <AmbientGlow />
      {/* Top bar: logo · glass pill nav · settings and profile. Kept clear for the window buttons: the system's on the
          left on a Mac (TRAFFIC_LIGHTS in main/index.ts), our own on the right elsewhere. */}
      <header className={`drag relative z-20 flex shrink-0 items-center ${isMac ? `h-[72px] pr-6 ${fullScreen ? "pl-6" : "pl-[100px]"}` : "h-[84px] px-8 pr-[132px]"}`}>
        <button onClick={() => setScreen("agents")} className="no-drag flex items-center gap-3">
          <LogoMark />
          <span className="display text-[24px] tracking-[-0.03em] max-[1160px]:hidden">Northstar</span>
        </button>

        <div className={`absolute left-1/2 w-max ${isMac ? "-translate-x-1/2" : "-translate-x-[56%]"}`}>
          <GlassPill>
            {/* Equal sides keep Dashboard exactly in the middle, whatever the other labels measure. */}
            <div className="grid grid-cols-[1fr_auto_1fr] items-center">
              <div className="flex justify-evenly">{LEFT.map(navTab)}</div>
              <DashboardTab active={screen === "dashboard"} waiting={pendingCount} onClick={() => setScreen("dashboard")} />
              <div className="flex justify-evenly">{RIGHT.map(navTab)}</div>
            </div>
          </GlassPill>
        </div>

        {/* Top right corner: light / dark, settings, profile. */}
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} onClick={toggleTheme}
            className="no-drag flex h-9 w-9 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-white/10 hover:text-ink">
            {theme === "light" ? <Moon size={16} strokeWidth={1.75} /> : <Sun size={16} strokeWidth={1.75} />}
          </button>
          <button type="button" title="Settings: AI models, sources, overnight, sharing" aria-label="Settings" onClick={() => setScreen("settings")}
            className={`no-drag flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150 hover:bg-white/10 hover:text-ink ${screen === "settings" ? "bg-white/10 text-ink" : "text-muted"}`}>
            <SettingsIcon size={16} strokeWidth={1.75} />
          </button>
          <span className="ml-1.5 inline-flex"><ProfileButton /></span>
        </div>
      </header>

      <main className="relative z-10 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait">
          <motion.div key={screen} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25, ease: "easeOut" }}
            className={isTab(screen) || ((screen === "agents" || !SHOWN.includes(screen)) && window.agents) ? "relative h-full" : undefined}>
            {isTab(screen) && <Starship tab={screen} />}
            {(screen === "agents" || !SHOWN.includes(screen)) && <MyAgents />}
            {screen === "saved" && <Saved />}
            {screen === "store" && <Store />}
            {screen === "settings" && <Settings />}
          </motion.div>
        </AnimatePresence>
      </main>
      <CommandBar />
      <ProfilePanel />
    </>
  );
}

/** Minimal window buttons for the frameless window (Windows and Linux; a Mac has its own). Close/minimize zoom back into the orb. */
function WindowControls() {
  const btn = "no-drag flex h-8 w-8 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-white/10 hover:text-ink";
  return (
    <div className="absolute top-[26px] right-5 z-30 flex items-center gap-1">
      <button aria-label="Minimize" className={btn} onClick={() => window.northstar?.winMin()}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
      <button aria-label="Maximize" className={btn} onClick={() => window.northstar?.winMax()}>
        <svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
      </button>
      <button aria-label="Close" className={`${btn} hover:bg-[#E26D45]/80 hover:text-black`} onClick={() => window.northstar?.winClose()}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
