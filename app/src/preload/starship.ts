// window.starship: what the Calendar, Inbox, Dashboard, Plan and Search pages call (src/main/starship).
import { ipcRenderer } from "electron";

export async function call(channel: string, ...args: unknown[]): Promise<any> {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
export function on(channel: string, cb: (payload: any) => void): () => void {
  const h = (_e: unknown, payload: any) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => { ipcRenderer.removeListener(channel, h); };
}

export const starship = {
  google: { status: () => call("google:status"), connect: () => call("google:connect"), signOut: () => call("google:signOut") },
  onGoogleChanged: (cb: (s: any) => void) => on("google:changed", cb),
  claude: { status: () => call("claude:status"), login: () => call("claude:login") },
  ai: {
    status: () => call("ai:status"),
    use: (id: string) => call("ai:use", id),
    connect: (id: string) => call("ai:connect", id),
    cancel: () => call("ai:cancel"),
    signOut: () => call("ai:signOut"),
    saveKey: (name: string, key: string) => call("ai:saveKey", name, key),
    removeKey: (name: string) => call("ai:removeKey", name),
    setModel: (id: string, tier: string, model: string) => call("ai:setModel", id, tier, model),
    recheck: () => call("ai:recheck"),
  },
  onAiChanged: (cb: () => void) => on("ai:changed", cb),
  calendar: {
    status: () => call("calendar:status"),
    connect: () => call("calendar:connect"),
    disconnect: () => call("calendar:disconnect"),
    list: (range: unknown) => call("calendar:list", range),
    create: (input: unknown) => call("calendar:create", input),
    update: (id: string, patch: unknown) => call("calendar:update", id, patch),
    remove: (id: string) => call("calendar:remove", id),
    ask: (text: string) => call("calendar:ask", text),
  },
  onCalendarChanged: (cb: (p: any) => void) => on("calendar:changed", cb),
  gmail: {
    status: () => call("gmail:status"),
    connect: () => call("gmail:connect"),
    disconnect: () => call("gmail:disconnect"),
    list: (opts: unknown) => call("gmail:list", opts),
    get: (id: string) => call("gmail:get", id),
    classify: (messages: unknown) => call("gmail:classify", messages),
    thread: (id: string) => call("gmail:thread", id),
    send: (input: unknown) => call("gmail:send", input),
    write: (opts: unknown) => call("gmail:write", opts),
  },
  onGmailChanged: (cb: (p: any) => void) => on("gmail:changed", cb),
  suggestions: {
    list: () => call("suggestions:list"),
    scan: () => call("suggestions:scan"),
    approve: (id: string, edits?: unknown) => call("suggestions:approve", id, edits),
    dismiss: (id: string) => call("suggestions:dismiss", id),
    restore: (id: string) => call("suggestions:restore", id),
    revise: (id: string, text: string, edits?: unknown) => call("suggestions:revise", id, text, edits),
    ask: (text: string) => call("suggestions:ask", text),
    setDemo: (on: boolean) => call("suggestions:setDemo", on),
  },
  onSuggestionsChanged: (cb: (p: any) => void) => on("suggestions:changed", cb),
  onDashboardProgress: (cb: (p: { line: string; wait?: string }) => void) => on("dashboard:progress", cb),
  dashboardContinue: (id: string) => call("dashboard:continue", id),
  search: {
    local: (q: string, opts: unknown) => call("search:local", q, opts),
    ai: (id: string) => call("search:ai", id),
    history: () => call("search:history"),
    clearHistory: () => call("search:clearHistory"),
    context: () => call("search:context"),
    openFile: (p: string, reveal?: boolean) => call("search:openFile", p, reveal),
  },
  saved: {
    list: () => call("saved:list"),
    add: (item: unknown) => call("saved:add", item),
    remove: (id: string) => call("saved:remove", id),
  },
  onSavedChanged: (cb: (p: any) => void) => on("saved:changed", cb),
  work: {
    list: () => call("work:list"),
    add: (input: unknown) => call("work:add", input),
    addMany: (list: unknown) => call("work:addMany", list),
    resumePick: () => call("work:resumePick"),
    resumeRemove: () => call("work:resumeRemove"),
    linkedinSet: (url: string) => call("work:linkedinSet", url),
    chat: (text: string) => call("work:chat", text),
    update: (id: string, patch: unknown) => call("work:update", id, patch),
    remove: (id: string) => call("work:remove", id),
    logFocus: (id: string, ms: number) => call("work:logFocus", id, ms),
    canvasSet: (url: string) => call("work:canvasSet", url),
    canvasSync: () => call("work:canvasSync"),
    syllabusPick: () => call("work:syllabusPick"),
    assess: () => call("work:assess"),
    help: (id: string, note?: string, agent?: string) => call("work:help", id, note, agent),
    helpDecline: (id: string) => call("work:helpDecline", id),
    agents: () => call("work:agents"),
  },
  onWorkChanged: (cb: (p: any) => void) => on("work:changed", cb),
  openExternal: async (url: string) => { ipcRenderer.send("ns:open", url); },
};
export type StarshipBridge = typeof starship;
