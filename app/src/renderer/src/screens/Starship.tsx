// Dashboard, Calendar, Inbox, Plan and Search: hosts the pages in src/starship inside Northstar's window.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUI } from "@/store";
import { useTheme } from "@/theme";
import { renderPage, type Tab } from "@/starship";

declare global { interface Window { starship?: import("../../../preload/starship").StarshipBridge } }

const scrollTops: Partial<Record<Tab, number>> = {};

export default function Starship({ tab }: { tab: Tab }) {
  const page = useRef<HTMLDivElement>(null);
  const light = useTheme(s => s.theme === "light");
  // Opening the Dashboard can start an AI scan, so nothing loads while the window is still hidden.
  const [visible, setVisible] = useState(() => window.northstar?.mainVisible() ?? false);
  useEffect(() => window.northstar?.onMainShown(() => setVisible(true)), []);

  useLayoutEffect(() => {
    const el = page.current;
    if (!el || !visible || !window.starship) return;
    el.replaceChildren(renderPage(tab, { name: () => useUI.getState().userName.trim().split(/\s+/)[0] ?? "", go: useUI.getState().setScreen }));
    el.scrollTop = scrollTops[tab] ?? 0;
    return () => { scrollTops[tab] = el.scrollTop; };
  }, [tab, visible]);

  if (!window.starship) return <p className="px-10 pt-10 text-[14px] text-muted">This page needs the Northstar app. It cannot run in a browser.</p>;
  return <div className={light ? "ss ss-light" : "ss"}><div ref={page} className="ss-page" /></div>;
}
