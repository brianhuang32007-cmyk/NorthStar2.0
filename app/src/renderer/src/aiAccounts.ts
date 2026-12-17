// The AI accounts Northstar can run on (Settings > AI accounts). The app side is src/main/ai.
import { useEffect, useRef, useState } from "react";

export interface AiAccount {
  label: string; connected: boolean; installed?: boolean; wrongKind?: boolean; busy?: boolean; who?: string; plan?: string; hint?: string;
  catalog: { id: string; label: string }[]; models: { smart: string; fast: string }; automatic: { smart: string; fast: string };
}
export interface AiAccounts { active: string; accounts: Record<string, AiAccount>; openrouter: { connected: boolean; hint: string } }

export function useAi() {
  const api = window.starship?.ai;
  const [ai, setAi] = useState<AiAccounts | null>(null);
  const [waiting, setWaiting] = useState("");                 // a CLI login is open in Terminal
  const before = useRef("");
  const load = () => void api?.status().then(setAi).catch(() => {});
  useEffect(() => {
    if (!api) return;
    load();
    const off = window.starship!.onAiChanged(load);
    window.addEventListener("focus", load);
    return () => { off(); window.removeEventListener("focus", load); };
  }, []);
  // The CLIs save their login themselves, so watch for it.
  const now = waiting && ai ? `${ai.accounts[waiting].connected}${ai.accounts[waiting].who}` : "";
  useEffect(() => {
    if (!waiting) return;
    if (now && now !== before.current && ai?.accounts[waiting].connected) { setWaiting(""); void api!.recheck(); return; }
    const t = setInterval(load, 4000), stop = setTimeout(() => setWaiting(""), 5 * 60_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [waiting, now]);
  const login = async (id: "claude" | "grok") => {
    before.current = ai ? `${ai.accounts[id].connected}${ai.accounts[id].who}` : "";
    await api!.connect(id); setWaiting(id);
  };
  return { ai, waiting, login, load };
}
