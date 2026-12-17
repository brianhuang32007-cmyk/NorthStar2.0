// The rest of the profile panel, ported from Starship: work profile (resume, syllabi, Canvas, LinkedIn), the notes the
// AI reads about you, and the accounts. The "About you" form is in Profile.tsx.
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Check, FileText, Link2, Loader2, Plus, RefreshCw, User } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { SERVICES } from "../api";
import { useAi } from "../aiAccounts";
import { useAvatar } from "../avatar";
import { useProfile } from "../profile";
import { useUI } from "../store";
import { relTime } from "./ui";

export const inputCls = "no-drag w-full rounded-[10px] border-[0.8px] border-line bg-white/[0.03] px-3 py-2.5 text-[14px] text-ink placeholder:text-faint focus:border-white/25 outline-none transition-colors";
const why = (e: unknown) => (e instanceof Error ? e.message : "That did not work. Try again.");
const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
const due = (s: string) => {
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(s), d = new Date(allDay ? `${s}T00:00:00` : s);
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + (allDay ? "" : `, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
};

function Btn({ solid, busy, children, ...rest }: { solid?: boolean; busy?: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy}
      className={`no-drag inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-[background-color,opacity] duration-150 disabled:opacity-50 ${solid ? "bg-white text-black hover:opacity-90" : "border-[0.8px] border-line bg-white/[0.04] text-ink hover:bg-white/[0.09]"}`}>
      {busy && <Loader2 size={14} className="animate-spin" />}{children}
    </button>
  );
}
function Section({ title, state, text, children }: { title: string; state?: string | false; text: string; children: ReactNode }) {
  return (
    <section className="rounded-[14px] border-[0.8px] border-line bg-white/[0.02] p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-medium text-ink">{title}</h3>
        {state !== undefined && <span className={`flex items-center gap-1 text-[12px] ${state ? "text-emerald-300" : "text-faint"}`}>{state && <Check size={12} />}{state || "Not set"}</span>}
      </div>
      <p className="mt-1 text-[12.5px] leading-relaxed text-faint">{text}</p>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </section>
  );
}
const Row = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;
const Msg = ({ children }: { children?: string }) => (children ? <p role="status" className="text-[12.5px] leading-relaxed text-muted">{children}</p> : null);
const NeedsApp = () => <p className="text-[13.5px] text-muted">This needs the Northstar app. It cannot run in a browser.</p>;

// ---------------------------------------------------------------- work profile
interface Resume { file: string; addedAt: number; summary: { headline: string; education: string[]; experience: string[]; skills: string[] } | null }
interface WorkData {
  profile: { resume: Resume | null; linkedin: string; syllabi: { name: string; course: string; count: number; done: number }[] };
  canvas: { connected: boolean; lastSync: number; error: string; host: string };
}
interface Syllabus { file: string; course: string; items: { title: string; due: string; kind: string; weight: string; unsure: boolean; on: boolean }[] }

export function WorkProfile() {
  const api = window.starship?.work;
  const formLinkedin = useProfile(s => s.profile.linkedin);
  const [data, setData] = useState<WorkData | null>(null);
  const [busy, setBusy] = useState("");                       // which card is working
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [showRead, setShowRead] = useState(false);
  const [feed, setFeed] = useState("");
  const [linkedin, setLinkedin] = useState<string | null>(null);
  const [syllabus, setSyllabus] = useState<Syllabus | null>(null);

  const load = () => api?.list().then(setData).catch(e => setMsg({ resume: why(e) }));
  useEffect(() => { void load(); return window.starship?.onWorkChanged(() => void load()); }, []);
  if (!api) return <NeedsApp />;
  if (!data) return <p className="text-[13.5px] text-muted">{msg.resume ?? "Loading…"}</p>;

  const act = async (card: string, working: string, fn: () => Promise<string | void>) => {
    setBusy(card); setMsg(m => ({ ...m, [card]: working }));
    let said: string | void;
    try { said = await fn(); } catch (e) { said = why(e); }
    setMsg(m => ({ ...m, [card]: said ?? "" })); setBusy(""); void load();
  };
  const { profile: p, canvas: c } = data;
  const steps = [!!p.resume, p.syllabi.length > 0, c.connected, !!p.linkedin];
  const done = steps.filter(Boolean).length;
  const link = linkedin ?? (p.linkedin || formLinkedin);
  const picked = syllabus?.items.filter(i => i.on) ?? [];

  const pickResume = () => act("resume", "Reading your resume…", async () => { const r = await api.resumePick(); return r?.canceled ? "" : "Done. Check what AI read below."; });
  const pickSyllabus = () => act("syllabi", "Finding the deadlines. This can take a minute.", async () => {
    const r = await api.syllabusPick();
    if (!r || r.canceled) return "";
    setSyllabus({ ...r, items: r.items.map((i: Syllabus["items"][number]) => ({ ...i, on: true })) });
  });
  const addSyllabus = () => act("syllabi", "Adding…", async () => {
    if (!syllabus) return;
    const r = await api.addMany(picked.map(i => ({ title: i.title, due: i.due, course: syllabus.course, kind: i.kind, weight: i.weight,
      source: { type: "syllabus", ref: `${syllabus.file}:${i.title}:${i.due}`, label: `Syllabus · ${syllabus.file}` } })));
    setSyllabus(null);
    return `Added ${r.added} task${r.added === 1 ? "" : "s"} to Plan.`;
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="text-[12.5px] text-muted">{done} of 4 set up</span>
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/10"><span className="block h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${done * 25}%` }} /></span>
      </div>

      <div className="grid grid-cols-2 items-start gap-4">
      <Section title="Resume" state={!!p.resume && "Added"} text="AI reads it so drafts sound like your background and Search can match internships to you.">
        {p.resume && <p className="flex items-center gap-2 text-[13.5px] text-ink"><FileText size={14} className="shrink-0 text-muted" /><span className="truncate">{p.resume.file}</span><span className="shrink-0 text-[12px] text-faint">{day(p.resume.addedAt)}</span></p>}
        {p.resume?.summary && showRead && (
          <div className="flex flex-col gap-2.5 rounded-[10px] bg-raised px-3.5 py-3 text-[13px] leading-relaxed text-muted">
            <p className="text-ink">{p.resume.summary.headline}</p>
            {([["Education", p.resume.summary.education], ["Experience", p.resume.summary.experience]] as const).map(([t, list]) => list?.length > 0 && (
              <div key={t}><p className="text-[12px] text-faint">{t}</p><ul className="list-disc pl-4">{list.map(x => <li key={x}>{x}</li>)}</ul></div>
            ))}
            {p.resume.summary.skills?.length > 0 && <div><p className="text-[12px] text-faint">Skills</p><p>{p.resume.summary.skills.join(", ")}</p></div>}
          </div>
        )}
        <Msg>{msg.resume}</Msg>
        <Row>
          <Btn solid={!p.resume} busy={busy === "resume"} onClick={() => void pickResume()}>{p.resume ? "Replace" : "Upload resume"}</Btn>
          {p.resume?.summary && <Btn aria-expanded={showRead} onClick={() => setShowRead(v => !v)}>{showRead ? "Hide what AI read" : "What AI read"}</Btn>}
          {p.resume && <Btn disabled={!!busy} onClick={() => void act("resume", "", async () => { await api.resumeRemove(); setShowRead(false); return "Resume removed."; })}>Remove</Btn>}
        </Row>
      </Section>

      <Section title="Syllabi" state={p.syllabi.length > 0 && `${p.syllabi.length} added`} text="Import a course syllabus. AI finds every deadline and adds the ones you pick to Plan.">
        {p.syllabi.length > 0 && <ul className="flex flex-col gap-1.5">{p.syllabi.map(s => (
          <li key={s.name} className="text-[13.5px] text-ink">{s.course || s.name}<span className="ml-2 text-[12px] text-faint">{s.count} deadline{s.count === 1 ? "" : "s"}, {s.done} done</span></li>))}</ul>}
        {syllabus && (
          <div className="flex flex-col gap-3 rounded-[10px] bg-raised p-3.5">
            <p className="text-[13px] text-ink">{syllabus.items.length} deadlines in {syllabus.file}</p>
            <input className={inputCls} value={syllabus.course} maxLength={80} aria-label="Course" placeholder="Course" onChange={e => setSyllabus({ ...syllabus, course: e.target.value })} />
            <ul className="flex max-h-[260px] flex-col gap-2 overflow-y-auto pr-1">
              {syllabus.items.map((it, i) => (
                <li key={i}><label className="flex items-start gap-2.5 text-[13px] text-ink">
                  <input type="checkbox" checked={it.on} className="mt-1 accent-[var(--accent)]" onChange={e => setSyllabus({ ...syllabus, items: syllabus.items.map((x, k) => (k === i ? { ...x, on: e.target.checked } : x)) })} />
                  <span className="min-w-0 flex-1">{it.title}{it.unsure && <span className="ml-1.5 text-[12px] text-amber-300">check the date</span>}</span>
                  <span className="shrink-0 text-[12px] text-faint">{due(it.due)}</span></label></li>))}
            </ul>
            <Row><Btn solid disabled={!picked.length} busy={busy === "syllabi"} onClick={() => void addSyllabus()}>Add {picked.length} task{picked.length === 1 ? "" : "s"}</Btn><Btn onClick={() => setSyllabus(null)}>Cancel</Btn></Row>
          </div>
        )}
        <Msg>{msg.syllabi}</Msg>
        {!syllabus && <Row><Btn solid={!p.syllabi.length} busy={busy === "syllabi"} onClick={() => void pickSyllabus()}>{p.syllabi.length ? "Import another" : "Import syllabus"}</Btn></Row>}
      </Section>

      <Section title="Canvas" state={c.connected && "Connected"} text="Your Canvas calendar feed brings in assignments and due dates, and refreshes every 3 hours.">
        {c.connected
          ? <p className="text-[13.5px] text-ink">{c.host}<span className="ml-2 text-[12px] text-faint">{c.lastSync ? `synced ${relTime(new Date(c.lastSync).toISOString())}` : "not synced yet"}</span></p>
          : <><p className="text-[12.5px] leading-relaxed text-muted">In Canvas, open Calendar, click Calendar Feed at the bottom right, then copy the link and paste it here.</p>
              <input className={inputCls} type="url" value={feed} aria-label="Canvas calendar feed link" placeholder="https://canvas.school.edu/feeds/calendars/user_….ics" onChange={e => setFeed(e.target.value)} /></>}
        <Msg>{msg.canvas || c.error}</Msg>
        <Row>
          {c.connected ? <>
            <Btn busy={busy === "canvas"} onClick={() => void act("canvas", "Syncing…", async () => { const r = await api.canvasSync(); return `${r.added} new, ${r.updated} updated.`; })}><RefreshCw size={13} />Sync now</Btn>
            <Btn disabled={!!busy} onClick={() => void act("canvas", "", async () => { await api.canvasSet(""); return "Disconnected. Imported tasks stay in Plan."; })}>Disconnect</Btn>
          </> : <Btn solid disabled={!feed.trim()} busy={busy === "canvas"} onClick={() => void act("canvas", "Connecting…", async () => { await api.canvasSet(feed.trim()); setFeed(""); return "Connected. Your assignments are in Plan."; })}>Connect Canvas</Btn>}
        </Row>
      </Section>

      <Section title="LinkedIn" state={!!p.linkedin && "Added"} text="Your profile link, for applications and outreach. This only saves the link; nothing is read or posted.">
        <input className={inputCls} type="url" value={link} aria-label="LinkedIn profile link" placeholder="linkedin.com/in/your-name" onChange={e => setLinkedin(e.target.value)} />
        <Msg>{msg.linkedin}</Msg>
        <Row>
          <Btn solid={!p.linkedin} disabled={!link.trim() || link === p.linkedin} busy={busy === "linkedin"} onClick={() => void act("linkedin", "", async () => { await api.linkedinSet(link); setLinkedin(null); return "Saved."; })}>Save link</Btn>
          {p.linkedin && <Btn onClick={() => window.starship?.openExternal(p.linkedin)}><Link2 size={13} />Open</Btn>}
          {p.linkedin && <Btn disabled={!!busy} onClick={() => void act("linkedin", "", async () => { await api.linkedinSet(""); setLinkedin(""); return "Link removed."; })}>Remove</Btn>}
        </Row>
      </Section>
      </div>
      <p className="text-[12px] leading-relaxed text-faint">Stored only on this computer. The assistant, Plan and Search use it through the AI account you chose.</p>
    </div>
  );
}

// ---------------------------------------------------------------- files: the notes the AI reads about you
const md = {
  h1: (p: any) => <h4 className="display mb-2 text-[22px] text-ink" {...p} />,
  h2: (p: any) => <h5 className="mt-4 mb-1.5 text-[15px] font-medium text-ink" {...p} />,
  h3: (p: any) => <h6 className="mt-3 mb-1 text-[14px] font-medium text-ink" {...p} />,
  ul: (p: any) => <ul className="mb-2 list-disc space-y-1 pl-4" {...p} />,
  ol: (p: any) => <ol className="mb-2 list-decimal space-y-1 pl-4" {...p} />,
  p: (p: any) => <p className="mb-2" {...p} />,
  a: ({ href, children }: any) => <a href={href} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">{children}</a>,
};
const notes = async (path: string, init?: RequestInit) => {
  let r: Response;
  try { r = await fetch(`${SERVICES.memory}/knowledge${path}`, { ...init, headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(5000) }); }
  catch { throw new Error("The memory service is not running, so your files cannot be shown. Start Northstar's services and come back."); }
  if (!r.ok) throw new Error(r.status === 400 ? "Use a plain file name: letters, numbers, dashes and underscores." : "That file could not be opened.");
  return r.json();
};

export function Files({ dirty, leave }: { /** True while there are unsaved edits. */ dirty: MutableRefObject<boolean>; /** Runs the action, asking first when edits would be lost. */ leave: (action: () => void) => void }) {
  const [list, setList] = useState<{ name: string; updatedAt?: string }[] | null>(null);
  const [sel, setSel] = useState("");
  const [content, setContent] = useState("");
  const [draft, setDraft] = useState<string | null>(null);     // null while reading
  const [adding, setAdding] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const opened = useRef("");
  dirty.current = draft !== null && draft !== content;
  useEffect(() => () => { dirty.current = false; }, []);

  const load = () => notes("").then(setList).catch(e => { setList([]); setMsg(why(e)); });
  const open = async (name: string, edit = false) => {
    opened.current = name; setSel(name); setDraft(null); setAdding(null); setMsg(""); setContent("");
    try { const f = await notes(`/${encodeURIComponent(name)}`); if (opened.current !== name) return; setContent(f.content ?? ""); if (edit) setDraft(f.content ?? ""); }
    catch (e) { setMsg(why(e)); }
  };
  useEffect(() => { void load().then(() => open("profile.md")); }, []);

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try { await notes(`/${encodeURIComponent(sel)}`, { method: "PUT", body: JSON.stringify({ content: draft }) }); setContent(draft); setDraft(null); setMsg("Saved."); void load(); }
    catch (e) { setMsg(why(e)); }
    setSaving(false);
  };
  const create = async () => {
    const name = `${(adding ?? "").trim().replace(/\.md$/i, "").replace(/\s+/g, "-")}.md`;
    if (name === ".md") return;
    if (list?.some(f => f.name.toLowerCase() === name.toLowerCase())) { void open(name, true); return; }
    try { await notes(`/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ content: `# ${name.slice(0, -3).replace(/-/g, " ")}\n\n` }) }); await load(); await open(name, true); }
    catch (e) { setMsg(why(e)); }
  };

  if (!list) return <p className="text-[13.5px] text-muted">Loading…</p>;
  const form = sel === "profile.md";
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] leading-relaxed text-muted">Plain notes that describe you. The assistant and Search read them.</p>
      {list.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {list.map(f => (
            <button key={f.name} type="button" aria-pressed={f.name === sel} onClick={() => leave(() => void open(f.name))}
              className={`no-drag h-8 rounded-full border-[0.8px] px-3 text-[13px] transition-colors duration-150 ${f.name === sel ? "border-white bg-white text-black" : "border-line bg-white/[0.03] text-warm hover:bg-white/[0.07]"}`}>{f.name.replace(/\.md$/, "")}</button>
          ))}
          <button type="button" onClick={() => leave(() => { setDraft(null); setAdding(""); })} className="no-drag flex h-8 items-center gap-1 rounded-full border-[0.8px] border-dashed border-line px-3 text-[13px] text-muted transition-colors hover:border-white/25 hover:text-ink"><Plus size={13} />New file</button>
        </div>
      )}
      {adding !== null && (
        <div className="flex gap-2">
          <input autoFocus className={inputCls} value={adding} maxLength={60} aria-label="File name" placeholder="File name, e.g. interests" onChange={e => setAdding(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void create(); } else if (e.key === "Escape") { e.stopPropagation(); setAdding(null); } }} />
          <Btn solid disabled={!adding.trim()} onClick={() => void create()}>Create</Btn>
        </div>
      )}
      {sel && list.length > 0 && (
        <section className="rounded-[14px] border-[0.8px] border-line bg-white/[0.02] p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="truncate text-[14px] font-medium text-ink">{sel}</h3>
            {!form && draft === null && <Btn onClick={() => { setMsg(""); setDraft(content); }}>Edit</Btn>}
          </div>
          {draft === null
            ? <div className="text-[13.5px] leading-relaxed text-warm">{content.trim() ? <ReactMarkdown components={md}>{content}</ReactMarkdown> : <p className="text-faint">{form ? "Nothing yet. Fill in About you and save." : "Empty. Press Edit to write it."}</p>}</div>
            : <textarea autoFocus className={`${inputCls} min-h-[280px] resize-y font-mono text-[12.5px] leading-relaxed`} value={draft} aria-label={`Edit ${sel}`} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "Enter")) { e.preventDefault(); e.stopPropagation(); void save(); } }} />}
          {form && content.trim() && <p className="mt-3 text-[12px] text-faint">This one is written from About you. Change it there.</p>}
          {draft !== null && <div className="mt-3"><Row><Btn solid busy={saving} disabled={draft === content} onClick={() => void save()}>Save</Btn><Btn onClick={() => setDraft(null)}>Cancel</Btn></Row></div>}
        </section>
      )}
      <Msg>{msg}</Msg>
    </div>
  );
}

// ---------------------------------------------------------------- account: picture, Google, AI
interface GoogleStatus { configured: boolean; signedIn: boolean; profile: { name: string; email: string; picture: string } | null; services: Record<"calendar" | "gmail", { on: boolean; granted: boolean }>; busy: { signIn: boolean } }
const SERVICE_TEXT = {
  calendar: ["Google Calendar", "Shows your events, and adds or changes the ones you approve."],
  gmail: ["Gmail", "Reads your mail, and sends only what you approve."],
} as const;

function Picture() {
  const { picture, choose, remove } = useAvatar();
  const [msg, setMsg] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pick = (file?: File) => { if (file) choose(file).then(() => setMsg("")).catch(e => setMsg(why(e))); };
  return (
    <Section title="Profile picture" text="Shown in the top right corner. It stays on this computer. You can also drop a picture here.">
      <div className="flex items-center gap-4" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}>
        {picture ? <img src={picture} alt="Your profile picture" className="h-16 w-16 rounded-full object-cover" /> : <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-muted"><User size={24} /></span>}
        <input ref={input} type="file" accept="image/*" hidden aria-label="Choose a profile picture" onChange={e => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        <Btn solid={!picture} onClick={() => input.current?.click()}>{picture ? "Change picture" : "Upload a picture"}</Btn>
        {picture && <Btn onClick={remove}>Remove</Btn>}
      </div>
      <Msg>{msg}</Msg>
    </Section>
  );
}

export function Account() {
  const api = window.starship;
  const [g, setG] = useState<GoogleStatus | null>(null);
  const { ai } = useAi();
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ google: "" });
  useEffect(() => {
    if (!api) return;
    void api.google.status().then(setG).catch(e => setMsg(m => ({ ...m, google: why(e) })));
    return api.onGoogleChanged(setG);
  }, []);
  if (!api) return <NeedsApp />;

  const google = async (key: string, working: string, fn: () => Promise<unknown>) => {
    setBusy(key); setMsg(m => ({ ...m, google: working }));
    let said = "";
    try { await fn(); } catch (e) { said = why(e); }
    setMsg(m => ({ ...m, google: said })); setBusy("");
    setG(await api.google.status().catch(() => g));
  };
  const connect = () => google("google", "Finish signing in in your browser. If Google says the app is not verified, choose Advanced, then continue.", () => api.google.connect());

  return (
    <div className="flex flex-col gap-4">
      <Picture />
      <Section title="Google" state={!!g?.signedIn && "Signed in"} text="For the Calendar, Inbox and Dashboard pages. Northstar never sees your password.">
        {!g ? <p className="text-[13px] text-muted">{msg.google || "Loading…"}</p>
          : !g.configured ? (
            <ol className="list-decimal space-y-1 pl-4 text-[13px] leading-relaxed text-muted">
              <li>In Google Cloud, enable the Google Calendar API and the Gmail API.</li>
              <li>Create an OAuth client of type Desktop app, and add yourself as a test user.</li>
              <li>Put its ID and secret in northstar-ui/.env as GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then restart Northstar.</li>
            </ol>
          ) : !g.signedIn ? <Row><Btn solid onClick={() => void connect()}>{g.busy.signIn || busy === "google" ? "Open the sign-in page again" : "Continue with Google"}</Btn></Row>
          : <>
              <div className="flex items-center gap-3">
                {g.profile?.picture ? <img src={g.profile.picture} alt="" referrerPolicy="no-referrer" className="h-9 w-9 rounded-full" /> : <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-muted"><User size={16} /></span>}
                <div className="min-w-0 flex-1"><p className="truncate text-[14px] text-ink">{g.profile?.name || g.profile?.email}</p><p className="truncate text-[12.5px] text-faint">{g.profile?.email}</p></div>
                <Btn disabled={!!busy} onClick={() => void google("out", "", () => api.google.signOut())}>Sign out</Btn>
              </div>
              {(["calendar", "gmail"] as const).map(k => {
                const on = g.services[k].on;
                return (
                  <div key={k} className="flex items-center gap-3 border-t-[0.8px] border-line pt-3">
                    <div className="min-w-0 flex-1"><p className="text-[13.5px] text-ink">{SERVICE_TEXT[k][0]}</p><p className="text-[12.5px] leading-relaxed text-faint">{SERVICE_TEXT[k][1]}</p></div>
                    <button type="button" role="switch" aria-checked={on} aria-label={SERVICE_TEXT[k][0]} disabled={!!busy}
                      onClick={() => void google(k, on || g.services[k].granted ? "" : "Allow access in your browser to finish.", () => (on ? api[k].disconnect() : api[k].connect()))}
                      className={`no-drag relative h-6 w-11 shrink-0 rounded-full transition-colors duration-150 disabled:opacity-50 ${on ? "bg-accent" : "bg-white/15"}`}>
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] transition-all duration-150 ${on ? "left-[22px]" : "left-0.5"}`} />
                    </button>
                  </div>
                );
              })}
            </>}
        {g && <Msg>{msg.google}</Msg>}
      </Section>

      <Section title="AI account" state={!!ai?.accounts[ai.active].connected && "Connected"} text="What the assistant, Inbox, Calendar, Plan, Search and your agents run on. ChatGPT, Claude or Grok, with your plan or your own API key.">
        <Row>
          <p className="min-w-0 flex-1 text-[13.5px] text-ink">{!ai ? "Checking…" : ai.accounts[ai.active].label}{ai && <span className="ml-2 text-[12.5px] text-faint">{ai.accounts[ai.active].who || (ai.accounts[ai.active].hint && `ends in ${ai.accounts[ai.active].hint}`)}</span>}</p>
          <Btn onClick={() => { useProfile.getState().setOpen(false); useUI.getState().setScreen("settings"); }}>Change in Settings</Btn>
        </Row>
      </Section>
    </div>
  );
}
