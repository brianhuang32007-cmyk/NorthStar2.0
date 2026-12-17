// Settings > AI accounts: connect ChatGPT, Claude or Grok with the plan you pay for or with your own API key, and choose
// which one runs Northstar.
import { useState, type FormEvent, type ReactNode } from "react";
import { useAi, type AiAccount } from "@/aiAccounts";
import { Small, inputCls, why } from "./SettingsGeneral";
import { TextLink } from "@/components/ui";

const BRANDS = [
  { name: "ChatGPT", maker: "OpenAI", plan: "chatgpt", key: "openai", text: "Sign in with OpenAI in your browser. Requests use the plan you already pay for.", holder: "sk-...", page: "https://platform.openai.com/api-keys" },
  { name: "Claude", maker: "Claude", plan: "claude", key: "anthropic", text: "Through Claude Code on this computer.", holder: "sk-ant-...", page: "https://platform.claude.com/settings/keys" },
  { name: "Grok", maker: "xAI", plan: "grok", key: "xai", text: "Through the Grok CLI on this computer.", holder: "xai-...", page: "https://console.x.ai" },
] as const;
const GET: Record<string, [string, string]> = { claude: ["Get Claude Code", "https://claude.com/claude-code"], grok: ["Get the Grok CLI", "https://x.ai/cli"] };
const USAGE = "https://chatgpt.com/settings/usage";
const SEEN = "ns.chatgptPlanSeen";
const open = (url: string) => void window.starship!.openExternal(url);

function KeyField({ name, label, holder, page, saved, onSaved }: { name: string; label: string; holder: string; page: string; saved: string | false; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setMsg(""); try { await fn(); setKey(""); onSaved(); } catch (e) { setMsg(why(e)); } setBusy(false); };
  if (saved !== false) return <Small disabled={busy} onClick={() => void act(() => window.starship!.ai.removeKey(name))}>Remove key</Small>;
  return (
    <form className="flex w-[330px] max-w-full flex-wrap items-center gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); void act(() => window.starship!.ai.saveKey(name, key)); }}>
      <input type="password" autoComplete="off" spellCheck={false} className={`${inputCls} min-w-0 flex-1`} value={key} placeholder={holder} aria-label={label} onChange={e => setKey(e.target.value)} />
      <Small type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Save"}</Small>
      {msg ? <p role="alert" className="basis-full text-[12.5px] leading-snug text-amber-300">{msg}</p>
        : <TextLink type="button" className="text-[12.5px] underline underline-offset-2" onClick={() => open(page)}>Get a key</TextLink>}
    </form>
  );
}

function Choice({ on, ready, label, detail, onUse, children }: { on: boolean; ready: boolean; label: string; detail: string; onUse: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-4 py-2.5">
      <button type="button" role="radio" aria-checked={on} disabled={!ready} onClick={onUse} aria-label={`Run Northstar on ${label}`}
        className="no-drag group flex min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-default">
        <span className={`mt-[2px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors ${on ? "border-accent" : ready ? "border-white/38 group-hover:border-white/60" : "border-line"}`}>
          {on && <span className="h-[9px] w-[9px] rounded-full bg-accent" />}
        </span>
        <span className="min-w-0">
          <span className={`block text-[14px] ${ready ? "text-ink" : "text-muted"}`}>{label}{on && <span className="ml-2 text-[12px] text-accent">Runs Northstar</span>}</span>
          <span className="mt-0.5 block text-[12.5px] leading-snug text-faint">{detail}</span>
        </span>
      </button>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>
    </div>
  );
}

function Models({ id, account, onError }: { id: string; account: AiAccount; onError: (m: string) => void }) {
  if (!account.catalog.length) return null;
  const pick = (tier: "smart" | "fast", text: string) => {
    const auto = account.catalog.find(m => m.id === account.automatic[tier])?.label ?? account.automatic[tier];
    return (
      <label className="flex min-w-0 flex-1 flex-col gap-1.5"><span className="text-[12.5px] text-faint">{text}</span>
        <select className={`${inputCls} w-full`} value={account.models[tier]} onChange={e => void window.starship!.ai.setModel(id, tier, e.target.value).catch(x => onError(why(x)))}>
          <option value="" data-note={auto ? `Now ${auto}` : "The best fit for each job"}>Automatic</option>
          {account.catalog.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </label>
    );
  };
  return <div className="mb-2 ml-[30px] flex gap-3">{pick("smart", "Model for bigger jobs")}{pick("fast", "Model for quick jobs")}</div>;
}

export function AiAccountsSection() {
  const { ai, waiting, login, load } = useAi();
  const [msg, setMsg] = useState("");
  const [signing, setSigning] = useState(false);
  const [welcome, setWelcome] = useState(false);
  if (!window.starship) return <p className="px-5 py-6 text-[14px] text-muted">This needs the Northstar app. It cannot run in a browser.</p>;
  if (!ai) return <p className="px-5 py-6 text-[14px] text-muted">Checking your accounts…</p>;
  const api = window.starship.ai;
  const act = async (fn: () => Promise<unknown>) => { setMsg(""); try { const said = await fn(); if (typeof said === "string") setMsg(said); } catch (e) { setMsg(why(e)); } load(); };
  const use = (id: string) => act(async () => {
    await api.use(id);
    if (id === "chatgpt") try { if (!localStorage.getItem(SEEN)) setWelcome(true); } catch { /* not remembered */ }
  });
  const signIn = async () => { setSigning(true); await act(() => api.connect("chatgpt")); setSigning(false); };

  const planDetail = (id: string, a: AiAccount, text: string) => {
    if (a.connected) return [a.who || "Connected", a.plan && `${a.plan} plan`].filter(Boolean).join(", ");
    if (id !== "chatgpt" && !a.installed) return `${text} It is not installed yet.`;
    if (a.wrongKind) return "Claude Code is logged in with an API account. Log in with your Claude plan.";
    return text;
  };
  return (
    <div className="px-5 pb-2">
      <p className="pt-4 text-[13px] leading-relaxed text-muted">Connect a plan you already pay for, or use your own API key. The one you choose runs the assistant, Inbox, Calendar, Plan, Search and your agents.</p>
      {welcome && (
        <div role="status" className="mt-4 flex items-center gap-4 rounded-[14px] border-[0.8px] border-accent/50 bg-accent/10 px-4 py-3">
          <div className="min-w-0 flex-1"><p className="text-[14px] text-ink">You're using your ChatGPT plan</p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-muted">Northstar's AI requests now count toward your ChatGPT plan. You can see and limit that in ChatGPT's settings.</p></div>
          <TextLink type="button" className="text-[13px]" onClick={() => open(USAGE)}>Manage usage</TextLink>
          <Small onClick={() => { setWelcome(false); try { localStorage.setItem(SEEN, "1"); } catch { /* shown again */ } }}>Got it</Small>
        </div>
      )}
      <div role="radiogroup" aria-label="The AI account that runs Northstar">
        {BRANDS.map(b => {
          const plan = ai.accounts[b.plan], key = ai.accounts[`key:${b.key}`], keyId = `key:${b.key}`;
          return (
            <section key={b.name} className="border-b-[0.8px] border-line py-4">
              <h3 className="mb-1 text-[15px] font-medium text-ink">{b.name}</h3>
              <Choice on={ai.active === b.plan} ready={plan.connected} label={`Your ${b.name} plan`} detail={planDetail(b.plan, plan, b.text)} onUse={() => void use(b.plan)}>
                {b.plan === "chatgpt" ? (plan.connected
                  ? <><TextLink type="button" className="text-[13px]" onClick={() => open(USAGE)}>Manage usage</TextLink><Small onClick={() => void act(() => api.signOut())}>Sign out</Small></>
                  : <>{signing && <TextLink type="button" className="text-[13px]" onClick={() => void api.cancel()}>Cancel</TextLink>}
                    <button type="button" disabled={signing} onClick={() => void signIn()} className="no-drag inline-flex h-9 items-center rounded-full bg-white px-4 text-[13px] font-medium text-black transition-opacity hover:opacity-90 disabled:opacity-60">{signing ? "Finish in your browser…" : "Continue with ChatGPT"}</button></>)
                  : !plan.installed ? <><Small onClick={() => open(GET[b.plan][1])}>{GET[b.plan][0]}</Small><Small onClick={() => void act(() => api.recheck())}>Check again</Small></>
                  : <Small disabled={waiting === b.plan} onClick={() => void act(() => login(b.plan))}>{waiting === b.plan ? "Finish in Terminal…" : plan.connected ? "Switch account" : "Connect"}</Small>}
              </Choice>
              {ai.active === b.plan && b.plan !== "claude" && <Models id={b.plan} account={plan} onError={setMsg} />}
              <Choice on={ai.active === keyId} ready={key.connected} label={`Your own ${b.maker} API key`} detail={key.connected ? `Ends in ${key.hint}` : "Billed by use, apart from the plan."} onUse={() => void use(keyId)}>
                <KeyField name={b.key} label={`${b.maker} API key`} holder={b.holder} page={b.page} saved={key.connected && key.hint !== undefined ? key.hint : false} onSaved={load} />
              </Choice>
              {ai.active === keyId && <Models id={keyId} account={key} onError={setMsg} />}
            </section>
          );
        })}
      </div>
      <section className="flex items-start gap-4 border-b-[0.8px] border-line py-4">
        <div className="min-w-0 flex-1"><h3 className="text-[15px] font-medium text-ink">OpenRouter</h3>
          <p className="mt-0.5 text-[12.5px] leading-snug text-faint">{ai.openrouter.connected ? `API key ending in ${ai.openrouter.hint}. ` : "One key for many models. "}Pick it for single jobs in AI models below.</p></div>
        <KeyField name="openrouter" label="OpenRouter API key" holder="sk-or-..." page="https://openrouter.ai/keys" saved={ai.openrouter.connected && ai.openrouter.hint} onSaved={load} />
      </section>
      <p role="status" className="py-4 text-[12.5px] leading-snug text-faint">{msg ? <span className="text-ink">{msg}</span> : "Keys are encrypted with this Mac's keychain and sent only to the company they belong to."}</p>
    </div>
  );
}
