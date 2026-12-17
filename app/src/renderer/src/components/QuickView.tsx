// Quick View: three pages under the chat box, opened with its eye button. Swipe with two fingers, use the tabs, or press
// Left / Right while the box is empty. Dashboard shows only what waits for approval; Schedule and Email are the real pages.
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, LayoutDashboard, Mail } from "lucide-react";
import { isTab, refreshPage, renderQuickPage, type Tab } from "@/starship";
import { listAsks } from "@/asks";
import { useTheme } from "@/theme";
import { useUI } from "@/store";
import { moveBy } from "./WindowHandles";
import { TextLink } from "./ui";

const VIEWS: { id: Tab; label: string; icon: React.ReactNode; cls: string }[] = [
  { id: "dashboard", label: "Dashboard", icon: <LayoutDashboard size={14} />, cls: "qv-approve" },
  { id: "calendar", label: "Schedule", icon: <CalendarDays size={14} />, cls: "qv-cal" },
  { id: "inbox", label: "Email", icon: <Mail size={14} />, cls: "qv-mail" },
];
export interface QuickViewHandle { step: (by: 1 | -1) => void }

const QuickView = forwardRef<QuickViewHandle, { page: number; onPage: (i: number) => void }>(function QuickView({ page, onPage }, handle) {
  const track = useRef<HTMLDivElement>(null);
  const hosts = useRef<(HTMLElement | null)[]>([]);
  const at = useRef(page); at.current = page;
  const light = useTheme(s => s.theme === "light");
  const [waiting, setWaiting] = useState(0);

  const show = (i: number) => track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: "smooth" });
  useImperativeHandle(handle, () => ({ step: by => show(Math.max(0, Math.min(VIEWS.length - 1, at.current + by))) }));

  useLayoutEffect(() => {
    // A link between pages stays in Quick View when it can, and opens the main window when it cannot.
    const go = (tab: Tab) => { const i = VIEWS.findIndex(v => v.id === tab); if (i >= 0) show(i); else if (isTab(tab)) window.northstar?.openMain(tab); };
    const name = () => useUI.getState().userName.trim().split(/\s+/)[0] ?? "";
    const put = (i: number) => hosts.current[i]?.replaceChildren(renderQuickPage(VIEWS[i].id, { name, go }));
    VIEWS.forEach((_, i) => put(i));
    const el = track.current!;
    el.scrollLeft = at.current * el.clientWidth;
    // Resized by hand: stay on the same page. The frame after, the calendar restores its hour grid.
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth === width) return; width = el.clientWidth; el.scrollLeft = at.current * width; });
    ro.observe(el);
    const t = requestAnimationFrame(() => put(1));
    return () => { ro.disconnect(); cancelAnimationFrame(t); };
  }, []);

  useEffect(() => {
    const count = () => void Promise.all([window.starship?.suggestions.list(), listAsks()]).then(([r, asks]) => setWaiting((r.items as { status: string }[]).filter(i => ["pending", "working", "failed"].includes(i.status)).length + asks.length)).catch(() => {});
    count();
    const t = setInterval(count, 8000), off = window.starship?.onSuggestionsChanged(count);
    return () => { clearInterval(t); off?.(); };
  }, []);

  const settle = useRef(0);
  const onScroll = () => {
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => { const el = track.current; if (!el) return; const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth)); if (i !== at.current) onPage(i); }, 80);
  };

  return (
    <div className="flex h-full flex-col border-t-[0.8px] border-line">
      <div {...moveBy} className="flex shrink-0 cursor-grab touch-none items-center gap-3 active:cursor-grabbing border-b-[0.8px] border-line px-3 py-2">
        <div role="tablist" aria-label="Quick View" className="flex gap-0.5 rounded-full border-[0.8px] border-glass-line bg-glass p-[3px]">
          {VIEWS.map((v, i) => (
            <button key={v.id} type="button" role="tab" aria-selected={i === page} onClick={() => show(i)}
              className={`no-drag flex h-8 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium transition-colors duration-150 ${i === page ? "bg-white/10 text-ink" : "text-muted hover:text-ink"}`}>
              {v.icon}{v.label}
              {v.id === "dashboard" && waiting > 0 && <span title={`${waiting} waiting for you`} className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] leading-none font-bold text-black tabular-nums">{waiting}</span>}
            </button>
          ))}
        </div>
        <span className="ml-auto flex items-center gap-4 pr-2">
          {VIEWS[page].id !== "dashboard" && <TextLink type="button" className="text-[13px]" onClick={() => refreshPage(VIEWS[page].id)}>Refresh</TextLink>}
          <TextLink type="button" className="text-[13px]" onClick={() => window.northstar?.openMain(VIEWS[page].id)}>Open {VIEWS[page].id === "dashboard" ? "Dashboard" : VIEWS[page].id === "calendar" ? "Calendar" : "Inbox"}</TextLink>
        </span>
      </div>
      <div className={`qv-body ss${light ? " ss-light" : ""}`}>
        <div ref={track} className="qv-track" onScroll={onScroll}>
          {VIEWS.map((v, i) => <section key={v.id} ref={el => { hosts.current[i] = el; }} aria-label={v.label} className={`qv-page ${v.cls}`} />)}
        </div>
      </div>
    </div>
  );
});
export default QuickView;
