// Settings > General and Mac permissions, ported from Starship.
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { useUI } from "@/store";
import { TextLink } from "@/components/ui";

const IS_MAC = /Mac/.test(navigator.platform);
export const inputCls = "no-drag rounded-[10px] border-[0.8px] border-line bg-white/[0.03] px-3 py-2 text-[14px] text-ink placeholder:text-faint focus:border-white/25 outline-none transition-colors";
export const why = (e: unknown) => (e instanceof Error ? e.message : "That did not work.");
type General = Awaited<ReturnType<NonNullable<Window["northstar"]>["settings"]["get"]>>;

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-6 border-b-[0.8px] border-line py-4 last:border-b-0">
      <div><p className="text-[14px] text-ink">{label}</p>{hint && <p className="mt-1 max-w-[520px] text-[12.5px] leading-snug text-faint">{hint}</p>}</div>
      <div className="flex items-center gap-3">{children}</div>
    </div>
  );
}
function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`no-drag relative h-6 w-11 rounded-full transition-colors duration-150 ${on ? "bg-accent" : "bg-white/15"}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] transition-all duration-150 ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}
export const Small = (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" {...p} className="no-drag inline-flex h-9 shrink-0 items-center justify-center rounded-full border-[0.8px] border-white/38 bg-white/[0.06] px-3.5 text-[13px] text-ink transition-colors duration-150 hover:bg-white/[0.1] disabled:opacity-50" />
);

/** "Control+Alt+S" the way this computer writes it: ⌃ ⌥ S on a Mac, Ctrl Alt S elsewhere. */
export const shortcutKeys = (accel: string) => accel.split("+").map(k => (IS_MAC
  ? { Command: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧" } : { Command: "Win", Control: "Ctrl" } as Record<string, string>)[k as "Command"] ?? k);
const MODIFIERS = ["Control", "Alt", "Shift", "Command"];
function accelerator(e: KeyboardEvent): string {
  const c = e.code;
  const key = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F\d{1,2}$/.test(c) ? c
    : ({ Space: "Space", Enter: "Enter", Tab: "Tab", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Backquote: "`", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Semicolon: ";" } as Record<string, string>)[c] ?? "";
  const held = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Command"].filter(Boolean) as string[];
  return [...held, ...(key ? [key] : [])].join("+");
}
const complete = (accel: string) => { const parts = accel.split("+"), last = parts[parts.length - 1]; return !!last && !MODIFIERS.includes(last) && (/^F\d/.test(last) || parts.some(p => ["Control", "Alt", "Command"].includes(p))); };

function Shortcut({ value, onSave }: { value: string; onSave: (accel: string) => Promise<void> }) {
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState("");
  const stop = () => { setRecording(false); setHeld(""); };
  const onKey = (e: KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === "Escape") { stop(); return; }
    const accel = accelerator(e);
    if (e.type === "keydown" && complete(accel)) { stop(); void onSave(accel); } else setHeld(accel);
  };
  const shown = recording ? (held ? shortcutKeys(held) : []) : shortcutKeys(value);
  return (
    <button type="button" aria-label={recording ? "Press the new shortcut" : "Change the shortcut"} onClick={() => setRecording(true)} onKeyDown={onKey} onKeyUp={onKey} onBlur={stop}
      className={`no-drag inline-flex h-9 min-w-[150px] items-center justify-center gap-1 rounded-full border-[0.8px] px-3.5 text-[13px] outline-none transition-colors ${recording ? "border-accent text-muted" : "border-white/38 bg-white/[0.06] text-ink hover:bg-white/[0.1]"}`}>
      {shown.length ? shown.map((k, i) => <kbd key={i} className="rounded-[5px] border-[0.8px] border-line bg-white/[0.06] px-1.5 py-0.5 font-sans text-[12px] text-ink">{k}</kbd>) : "Press the keys…"}
    </button>
  );
}

export function GeneralSection({ onShortcut }: { onShortcut: (accel: string) => void }) {
  const api = window.northstar?.settings;
  const { userName, setUserName } = useUI();
  const [name, setName] = useState(userName);
  const [s, setS] = useState<General | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => setName(userName), [userName]);
  useEffect(() => { void api?.get().then(v => { setS(v); onShortcut(v.askShortcut); }); }, []);

  const set = async (patch: Parameters<NonNullable<typeof api>["set"]>[0], done: string) => {
    if (!api) return;
    try { const v = await api.set(patch); setS(v); onShortcut(v.askShortcut); setMsg(done); } catch (e) { setMsg(why(e)); }
  };
  return (
    <div className="px-5 py-1">
      <Row label="Your name" hint="How Northstar greets you.">
        <form className="flex items-center gap-3" onSubmit={e => { e.preventDefault(); setUserName(name); setMsg("Name saved."); }}>
          <input className={`${inputCls} w-[220px]`} value={name} maxLength={80} aria-label="Your name" placeholder="Your name" onChange={e => setName(e.target.value)} />
          <Small type="submit" disabled={name.trim() === userName}>Save</Small>
        </form>
      </Row>
      {s && <>
        <Row label="Chat box shortcut" hint="Opens and closes the chat box from anywhere. Click it, then press the new keys. Esc cancels.">
          {s.askShortcut !== "Control+Space" && <TextLink type="button" className="text-[13px]" onClick={() => void set({ askShortcut: "Control+Space" }, "Back to the usual shortcut.")}>Reset</TextLink>}
          <Shortcut value={s.askShortcut} onSave={accel => set({ askShortcut: accel }, "Shortcut saved.")} />
        </Row>
        <Row label="Open at login" hint="Starts Northstar and its services when you log in.">
          <Toggle on={s.openAtLogin} label="Open at login" onChange={v => void set({ openAtLogin: v }, v ? "Northstar will open the next time you log in." : "Northstar will not open at login.")} />
        </Row>
        <Row label="Floating logo" hint="The Northstar logo on the window you are using, above every app. Click it for the chat box, drag it to move it.">
          <Toggle on={s.floatingLogo} label="Floating logo" onChange={v => void set({ floatingLogo: v }, v ? "The floating logo is on." : "The floating logo is off. The shortcut still opens the chat box.")} />
        </Row>
        {(s.askBox.pin || s.askBox.chat || s.askBox.view) && (
          <Row label="Chat box place and size" hint="You moved or resized it. Reset puts it back under the logo, as tall as what it shows.">
            <Small type="button" onClick={() => void set({ askBox: {} }, "The chat box is back under the logo.")}>Reset</Small>
          </Row>
        )}
      </>}
      {msg && <p role="status" className="pb-4 text-[12.5px] text-muted">{msg}</p>}
    </div>
  );
}

const PERMISSIONS = [
  ["fullDisk", "Full Disk Access", "Read files anywhere on this Mac, including Messages, Mail and other apps' data."],
  ["screen", "Screen Recording", "See what is on your screen when you ask about it. Takes effect after Northstar restarts."],
  ["accessibility", "Accessibility", "Use the mouse, keyboard and other apps when you hand over a task."],
] as const;

export function PermissionsSection() {
  const api = window.northstar?.permissions;
  const [p, setP] = useState<Awaited<ReturnType<NonNullable<typeof api>["status"]>>>(null);
  const [msg, setMsg] = useState("");
  const check = () => api?.status().then(setP).catch(e => setMsg(why(e)));
  useEffect(() => { void check(); const t = () => void check(); window.addEventListener("focus", t); return () => window.removeEventListener("focus", t); }, []);
  if (!api || !p) return <p className="px-5 py-6 text-[14px] text-muted">{msg || "Checking…"}</p>;
  return (
    <div className="px-5 py-1">
      {PERMISSIONS.map(([kind, title, hint]) => (
        <Row key={kind} label={title} hint={hint}>
          <span className={`text-[13px] ${p[kind] ? "text-emerald-300" : "text-faint"}`}>{p[kind] ? "Allowed" : "Not allowed"}</span>
          <Small onClick={() => void api.request(kind).then(setP).catch(e => setMsg(why(e)))}>{p[kind] ? "Open System Settings" : "Allow…"}</Small>
        </Row>
      ))}
      <div className="flex items-center gap-3 py-4">
        <Small onClick={() => void check()?.then(() => setMsg("Checked again."))}>Recheck</Small>
        <Small onClick={() => api.reveal()}>Show app in Finder</Small>
        {msg && <span role="status" className="text-[12.5px] text-muted">{msg}</span>}
      </div>
      <p className="pb-4 text-[12.5px] leading-snug text-faint">
        Only you can grant these, in System Settings. {p.appName === "Northstar" ? "Look for Northstar in each list." : `While Northstar runs from its source folder, it is called ${p.appName} in each list.`} If it is missing, press + and pick the app that Show app in Finder points to.
        Northstar's background services use the permissions of the app that started them, for example your terminal.
      </p>
    </div>
  );
}
