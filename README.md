# Northstar

A calm AI assistant for your computer. It reads your mail and calendar, plans your week, fills in applications, and asks before it acts. Inspired by Sentient OS, with Universal Memory as the shared brain.

**Early version.** It is built for macOS first; Windows and Linux run with some features missing. There is no ready-made installer yet, so you run it from the code. It has not had a security review: try it with test accounts, not on a computer or accounts you depend on.

| Folder | What | Port |
|---|---|---|
| `app/` | The desktop app (Electron + React) | |
| `memory/` | Notes, events and insights (Python, SQLite) | 7701 |
| `inbox/` | Gmail, Outlook, Slack and calendar (Node) | 7702 |
| `actions/` | Forms, Sidekick and quick actions (Node) | 7703 |
| `store/` | The agent store's server: written, not in use yet | |
| `contracts/`, `shared/` | Types and AI settings the parts share | |

Everything runs on your own computer. There is no Northstar server.

## Set it up
You need [Node](https://nodejs.org) 22 or newer and [uv](https://docs.astral.sh/uv/), which brings its own Python.

```bash
cp .env.example .env
npm install
npm --prefix app install
npm --prefix inbox install
npm --prefix actions install
npm run dev:all
```

- `MOCK=1` in `.env` shows sample data, so you can look around first. Set `MOCK=0` to use your own.
- **AI**: connect an account or add a key in Settings > AI accounts.
- **Gmail and Google Calendar**: make an OAuth client of the type "Desktop app" in the Google Cloud console, with the Gmail and Calendar APIs on, and put its id and secret in `.env`.

Other commands, from `app/`: `npm run web` (the interface in a browser), `npm run dist` (a Mac app; it holds only the interface, the services still run from the code), `npm run icons` (redraws the icons).

Hotkeys: **Ctrl+Space** opens the chat box (change it in Settings), **Ctrl+Shift+D** drafts a reply.

## The app now
- **The Northstar logo** floats on the desktop (it replaced the orb). Click it to open the chat box. Ask for anything: the
  Dashboard's assistant answers, with cards to approve. The eye button opens **Quick View**: Dashboard, Schedule and Email.
- **Say what to automate**: "make an agent that reads my emails and sets up calendar events". Northstar designs the
  agent (`memory/agents.py`), you confirm, and it runs on its triggers (schedule, interval, new email, manual) with
  tools backed by Northstar's services. Anything that changes something waits for your OK.
  Closed, the chat box is only the ask bar. Approvals from Sidekick, email drafts, morning cards and agents are the first cards on the
  Dashboard, which is also Quick View's first page (the Approve screen is gone).
- **Dashboard, Calendar, Inbox, Plan, Search**: see `app/src/main/starship/README.md`.
  They run on the AI account you choose, and their own Google sign-in from the Connect buttons.
- **Editor**: links, emails, events and notes to come back to (Save button in Search and Inbox, notes approved on the Dashboard).
- **Agents**: Intern, Market, Opportunity and Startup Scout, each with a Feed, Chat, Run, Briefings, Saved and
  Memory (`app/src/main/agents/README.md`). They need Python 3 and an AI account. **Built by you** holds the agents you made from a sentence.
- **Profile** (top right): about you, work profile, the notes the AI reads, Google and Claude accounts.
- **AI accounts** (in Settings): run Northstar on your ChatGPT, Claude or Grok plan, or on your own API key (`app/src/main/ai/README.md`).
- **Settings**: name, chat box shortcut, open at login, floating logo, AI accounts, Mac permissions, AI models and more.

## Later
- **Agent store**: find, get or buy agents other people built, and publish your own. The screens and the server (`store/`:
  Vercel + Neon Postgres + Stripe Checkout, see `store/README.md`) are written but hidden and not deployed. Turn the screens on
  with `AGENT_STORE` in `app/src/features.ts`.
- The older Focus, Approve, Activity, Dashboard, Workflow and Knowledge screens were removed from the app; their code is still in the repo.

## Background features
These work on Windows, macOS and Linux.

| Feature | Where | How to use |
|---|---|---|
| AI per feature: OpenAI, your Claude plan (Claude Code CLI), OpenRouter, or a local model | `shared/ai.ts`, `memory/ai_settings.py` | Settings → AI models |
| Summarize, Proofread, Magic Reply, Voice, Take Over, STOP | `app/src/main/quick.ts`, `actions/src/quick/` | Ctrl+Alt+S / P / R / V / T / Esc |
| Overnight pass: read chosen folders and screenshots, connected notes, morning cards | `memory/overnight.py`, `local_sources.py`, `notes.py`, `proactive.py` | Settings → Overnight, or tray → Analyze now |
| Knowledge constellation data | `GET :7701/knowledge-graph` | nodes + edges from `[[links]]` and mentions |
| Writing-style snapshot from sent mail and Slack DMs | `inbox/src/writing/style.ts` | Settings → Connections |
| Outlook mail + calendar, Slack DMs and mentions | `inbox/src/connectors/` | `.env`: `MS_CLIENT_ID`, `SLACK_USER_TOKEN` |
| Encrypted knowledge copy (AES-256-GCM), cloud-folder sync | `memory/vault.py` | Settings → Sharing |
| MCP server so other AI apps can read your notes | `memory/mcp_server.py` | stdio, or `http://127.0.0.1:7701/mcp/` with a token |

Nothing is read until you add a folder, nothing is sent for you, and overnight runs only on AC power unless you allow battery.
