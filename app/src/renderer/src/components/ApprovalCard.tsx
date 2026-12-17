// One thing the assistant prepared, in the chat box: Approve carries it out, Change tells AI what to alter (the card keeps
// waiting), Dismiss drops it. The same card is on the Dashboard, where every field can be edited by hand.
import { useEffect, useState } from "react";
import { PrimaryButton, TextLink } from "./ui";

export interface Suggestion { id: string; title: string; why: string; status: "pending" | "working" | "done" | "dismissed" | "failed"; result: string }

export default function ApprovalCard({ item }: { item: Suggestion }) {
  const api = window.starship!.suggestions;
  const [it, setIt] = useState(item);
  const [busy, setBusy] = useState("");
  const [change, setChange] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  // Answered on the Dashboard or in Quick View meanwhile.
  useEffect(() => window.starship!.onSuggestionsChanged((r: { items: Suggestion[] }) => { const now = r.items.find(x => x.id === item.id); if (now) setIt(now); }), [item.id]);

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what); setMsg("");
    try { await fn(); } catch (e) { setMsg((e as Error).message); }
    setBusy("");
  };
  const approve = () => run("approve", async () => setIt(await api.approve(it.id)));
  const dismiss = () => run("dismiss", async () => setIt(await api.dismiss(it.id)));
  const revise = () => run("change", async () => {
    const r = await api.revise(it.id, change!.trim());
    setMsg(r.reply); if (r.ok) { setIt(r.item); setChange(null); }
  });
  const open = it.status === "pending" || it.status === "failed";
  return (
    <div className="flex gap-3">
      <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-medium leading-6 text-ink">{it.title}</p>
        {it.why && <p className="text-[13px] leading-5 text-muted">{it.why}</p>}
        {it.status === "working" && <p className="mt-1 text-[12.5px] text-muted">Working on it…</p>}
        {it.status === "dismissed" && <p className="mt-1 text-[12.5px] text-faint">Dismissed.</p>}
        {it.status === "done" && <p className="mt-1 text-[12.5px] text-emerald-300">{it.result || "Done."}</p>}
        {it.status === "failed" && <p className="mt-1 text-[12.5px] text-amber-300">Did not work: {it.result}</p>}
        {open && (
          <div className="mt-2 flex items-center gap-4">
            <PrimaryButton glow={false} className="!h-8 px-3.5 !text-[13px]" disabled={!!busy} onClick={() => void approve()}>{busy === "approve" ? "Working…" : it.status === "failed" ? "Try again" : "Approve"}</PrimaryButton>
            <TextLink type="button" className="text-[13px]" aria-expanded={change !== null} disabled={!!busy} onClick={() => setChange(c => (c === null ? "" : null))}>Change</TextLink>
            <TextLink type="button" className="text-[13px]" disabled={!!busy} onClick={() => void dismiss()}>Dismiss</TextLink>
          </div>
        )}
        {open && change !== null && (
          <form className="mt-2.5 flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (change.trim() && !busy) void revise(); }}>
            <input autoFocus value={change} maxLength={2000} disabled={!!busy} aria-label="Tell AI what to change" placeholder="Tell AI what to change…" onChange={e => setChange(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setChange(null); } }}
              className="h-9 min-w-0 flex-1 rounded-full border-[0.8px] border-line bg-white/[0.03] px-3.5 text-[13px] text-ink outline-none placeholder:text-faint focus:border-white/25" />
            <TextLink type="submit" className="text-[13px] text-ink" disabled={!change.trim() || !!busy}>{busy === "change" ? "Changing…" : "Send"}</TextLink>
          </form>
        )}
        {msg && <p role="status" className="mt-1.5 text-[12.5px] text-muted">{msg}</p>}
      </div>
    </div>
  );
}
