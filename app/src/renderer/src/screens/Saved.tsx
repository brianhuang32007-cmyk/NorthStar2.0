// Editor (the screen id is still "saved"): links, emails, events and notes to come back to. Filled by the Save button in Search and Inbox, by notes
// approved on the Dashboard, and by the box on this page. Kept by src/main/starship/saved.js.
import { useEffect, useState, type ReactNode } from "react";
import { CalendarDays, Link2, Mail, StickyNote, Trash2 } from "lucide-react";
import { Card, Heading, Lead, PrimaryButton, TextLink, relTime } from "@/components/ui";

type Kind = "link" | "email" | "event" | "note";
interface Item { id: string; kind: Kind; title: string; detail: string; url: string; source: string; savedAt: number }
const KINDS: { id: Kind; label: string; icon: ReactNode }[] = [
  { id: "link", label: "Links", icon: <Link2 size={16} /> },
  { id: "email", label: "Emails", icon: <Mail size={16} /> },
  { id: "event", label: "Events", icon: <CalendarDays size={16} /> },
  { id: "note", label: "Notes", icon: <StickyNote size={16} /> },
];

export default function Saved() {
  const api = window.starship;
  const [items, setItems] = useState<Item[] | null>(null);
  const [only, setOnly] = useState<Kind | "all">("all");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [removed, setRemoved] = useState<Item | null>(null);
  useEffect(() => {
    if (!api) return;
    const load = () => void api.saved.list().then(setItems).catch((e: Error) => { setItems([]); setMsg(e.message); });
    load();
    return api.onSavedChanged(load);
  }, []);
  if (!api) return <p className="px-10 pt-10 text-[14px] text-muted">This page needs the Northstar app. It cannot run in a browser.</p>;

  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setMsg(""); setRemoved(null);
    try { await api.saved.add({ text }); setText(""); setOnly("all"); } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  };
  const remove = (it: Item) => { setRemoved(it); setMsg(""); void api.saved.remove(it.id); };
  const undo = () => { if (removed) void api.saved.add(removed); setRemoved(null); };

  const count = (k: Kind) => items?.filter(i => i.kind === k).length ?? 0;
  const filter = only !== "all" && !count(only) ? "all" : only;
  const shown = items?.filter(i => filter === "all" || i.kind === filter) ?? [];
  return (
    <div className="mx-auto max-w-[1100px] px-10 pt-10 pb-24">
      <Heading eyebrow="Saved for later">Editor</Heading>
      <Lead className="mt-2 max-w-[620px]">Links, emails and notes to come back to. Press Save on a search result or an email, or add one here.</Lead>

      <form className="mt-8 flex items-center gap-3" onSubmit={e => { e.preventDefault(); void add(); }}>
        <input value={text} onChange={e => setText(e.target.value)} maxLength={5000} aria-label="Paste a link or write a note" placeholder="Paste a link or write a note"
          className="no-drag h-12 min-w-0 flex-1 rounded-full border-[0.8px] border-line bg-white/[0.03] px-5 text-[15px] text-ink outline-none transition-colors placeholder:text-faint focus:border-white/25" />
        <PrimaryButton type="submit" glow={false} disabled={!text.trim() || busy}>{busy ? "Saving…" : "Save"}</PrimaryButton>
      </form>

      {items && items.length > 0 && (
        <div className="mt-8 flex flex-wrap gap-2">
          {[{ id: "all" as const, label: "All", n: items.length }, ...KINDS.map(k => ({ id: k.id, label: k.label, n: count(k.id) })).filter(k => k.n)].map(k => (
            <button key={k.id} type="button" aria-pressed={filter === k.id} onClick={() => setOnly(k.id)}
              className={`no-drag rounded-full border-[0.8px] px-3.5 py-1.5 text-[13px] transition-colors ${filter === k.id ? "border-white/30 bg-white/10 text-ink" : "border-line text-muted hover:text-ink"}`}>{k.label} <span className="ml-1 text-faint">{k.n}</span></button>
          ))}
        </div>
      )}
      <p role="status" className="mt-4 min-h-5 text-[13px] text-muted">
        {removed ? <>Removed "{removed.title.length > 60 ? `${removed.title.slice(0, 60)}…` : removed.title}". <TextLink type="button" className="text-[13px] text-ink underline underline-offset-2" onClick={undo}>Undo</TextLink></> : msg}
      </p>

      {items && items.length === 0 && (
        <Card className="mt-4 p-8 text-center"><p className="text-[16px] text-ink">Nothing saved yet</p><p className="mt-2 text-[14px] text-muted">What you save in Search and Inbox, and the notes you approve on the Dashboard, show up here.</p></Card>
      )}
      {shown.length > 0 && (
        <Card className="mt-2"><ul className="divide-y-[0.8px] divide-line">
          {shown.map(it => (
            <li key={it.id} className="flex items-start gap-4 px-5 py-4">
              <span className="mt-0.5 shrink-0 text-muted">{KINDS.find(k => k.id === it.kind)?.icon}</span>
              <div className="min-w-0 flex-1">
                {it.url
                  ? <button type="button" onClick={() => void api.openExternal(it.url)} className="no-drag text-left text-[15px] font-medium text-ink underline-offset-4 hover:underline">{it.title}</button>
                  : <p className="text-[15px] font-medium whitespace-pre-wrap text-ink">{it.title}</p>}
                {it.detail && <p className={`mt-1 text-[13.5px] leading-relaxed text-muted ${it.kind === "note" ? "whitespace-pre-wrap" : "line-clamp-2"}`}>{it.detail}</p>}
                <p className="mt-1.5 text-[12.5px] text-faint">{[it.source, relTime(new Date(it.savedAt).toISOString()).replace(/^now$/, "just now")].filter(Boolean).join(" · ")}</p>
              </div>
              <button type="button" aria-label={`Remove ${it.title}`} title="Remove" onClick={() => remove(it)} className="no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-faint transition-colors hover:bg-white/10 hover:text-ink"><Trash2 size={15} /></button>
            </li>
          ))}
        </ul></Card>
      )}
    </div>
  );
}
