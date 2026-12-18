# Northstar

A local-first AI operating layer for your Mac that reads your mail and calendar, plans your week, builds agents from a single sentence, fills in applications and drives your desktop, and asks before it acts.

## The problem

A student's or knowledge worker's day is split across Gmail, Outlook, Slack, Google Calendar, documents, application portals and a dozen browser tabs. The busywork between them (triaging email, turning deadlines into calendar events, filling the same form fields again, keeping track of opportunities) eats hours, and today's AI assistants live in a chat window that can't see any of it or act on it. Cloud assistants that can act ask you to hand your inbox and files to someone else's server.

## The solution

Northstar is an assistant that lives on your computer, not in a browser tab. Three local services index your mail, calendar, notes and files into a shared memory on your own machine, and a floating chat box sits over every app so you can ask for anything or describe an automation in one sentence. Agents and actions run with the AI account you already pay for (ChatGPT, Claude or Grok), and anything that sends, books or submits waits for your OK. There is no Northstar server.

## Demo and features

![Northstar onboarding: Hand off the busywork](docs/screenshots/onboarding-2.jpg)

### Onboarding in four steps

![Onboarding step asking what to call you](docs/screenshots/onboarding-1.jpg)

The first run is a four-step onboarding over an animated Three.js gravity-well scene: your name, connecting Google (Gmail and Calendar through an OAuth desktop client), what matters to you this semester, and then the app. Your answers seed the memory service's profile, which every agent and feature reads as context.

![Onboarding step asking what matters this semester](docs/screenshots/onboarding-3.jpg)

### A floating chat box over every app

The Northstar logo floats over every window, including full-screen apps, as a native macOS panel that never steals focus. Clicking it, or pressing Ctrl+Space, opens the chat box in the middle of whatever window you're using. Ask for anything and the assistant answers with cards to approve. The eye button opens **Quick View** (Dashboard, Schedule and Email) without leaving the app you're in. A notch widget at the top of the screen opens on hover.

### Agents built from one sentence

Type "make an agent that reads my emails and sets up calendar events" and Northstar designs it: the memory service turns the sentence into a JSON agent spec with a name, instructions, triggers (schedule, interval, new email or manual), the tools it may call, and which of those tools need approval (`memory/agents.py`). You confirm the design, and it runs on its triggers with tools backed by Northstar's services. Every run is appended to a JSONL log, and anything that changes something lands on the Dashboard as an approval card.

### Dashboard, Calendar, Inbox, Plan and Search

The main window is a native macOS window with five working tabs around a glowing Dashboard. The Dashboard collects approvals (Sidekick actions, email drafts, morning cards and agent requests) and the day's plan. Calendar and Inbox read Google Calendar and Gmail, Plan lays out the week's work, and Search looks across everything Northstar has indexed. The **Editor** keeps links, emails, events and notes you saved to come back to.

### Scout agents with feeds and memory

Four built-in agents (Intern Scout, Market Scout, Opportunity Scout and Startup Scout) each have the same six tabs: Feed, Chat, Run, Briefings, Saved and Memory. Each agent is a Python package with an `agent.json` manifest and its own MCP server. Their code is copied to the user-data folder at start, so everything an agent learns stays out of the project. With Autonomy on, each agent runs its first action and refreshes its feed at chosen hours on the Mac, and an hour missed while the app was closed runs once at the next start.

### Forms, Sidekick and desktop control

The actions service fills in web forms and application portals with Playwright, using your profile and résumé, and pauses before anything is submitted. Quick actions run from global hotkeys: Summarize, Proofread, Magic Reply, Voice, Take Over and STOP (Ctrl+Alt+S, P, R, V, T and Esc). With desktop control switched on, a vision-model agent sees the real screen and drives the real mouse and keyboard through nut.js, and every single action first passes a pure, unit-tested safety classifier in code (`actions/src/desktop/safety.ts`), never a model's judgment.

### Overnight pass and morning cards

At 3 a.m. by default, and only on AC power unless you allow battery, Northstar reads new or changed files and screenshots in the folders you chose, folds the summaries into connected notes, refreshes its insight digest and prepares morning cards. Each step is checkpointed per night, so an interrupted pass resumes where it stopped (`memory/overnight.py`).

### Run it on the AI account you already have

Settings > AI accounts lets Northstar run on a ChatGPT, Claude or Grok plan, or on your own OpenAI, Anthropic or xAI API key. Every feature asks for AI in a single format, Claude Code's `claude -p` interface, and a small engine translates that to the Claude CLI, the Grok CLI, the OpenAI Responses API (including Sign in with ChatGPT) or the Anthropic Messages API. Features therefore need no per-provider code. Keys are encrypted with the macOS keychain and never leave the main process in readable form.

### Your knowledge, portable and private

The memory service keeps a Markdown knowledge folder, a SQLite store and a knowledge graph built from `[[links]]` and mentions. It can write an AES-256-GCM-encrypted copy to any folder a cloud drive already syncs (iCloud Drive, OneDrive, Dropbox, Google Drive), with a random 32-byte key shown once. It also exposes an MCP server, over stdio or token-protected HTTP, so other AI apps can read your notes. The inbox service learns a writing-style snapshot from your sent mail and Slack DMs, and also connects Outlook mail and calendar and Slack.

## Tech stack

- **Desktop app:** Electron with electron-vite, React, Tailwind CSS 4, Zustand, Framer Motion and Three.js, in TypeScript. Native macOS window chrome, menu bar and Dock icon, non-activating floating panels for the logo and chat box, and `electron-builder` DMG packaging with Python and the services bundled.
- **Memory service (port 7701):** Python 3.12 with FastAPI and Uvicorn, Pydantic, SQLite, APScheduler for scheduled jobs, `universal-memory` for the shared memory layer, the `cryptography` library for the vault, and the MCP Python SDK. Managed with uv.
- **Inbox service (port 7702):** Node with Fastify, `googleapis` for Gmail and Google Calendar, Microsoft Graph for Outlook, the Slack API, Zod-validated contracts, and unpdf for attachments. Tested with Vitest.
- **Actions service (port 7703):** Node with Fastify, Playwright for browser automation and form filling, and nut.js for native mouse, keyboard and screen control.
- **AI:** one engine over Claude Code, the Grok CLI, the OpenAI Responses API and the Anthropic Messages API, with OpenRouter or a local model available per feature. A loopback gateway on 127.0.0.1 injects credentials, so the services never hold a key.
- **Agent store (built, not deployed):** Vercel Functions, Neon Postgres and Stripe Checkout, behind the `AGENT_STORE` feature flag.

### How it fits together

```mermaid
flowchart LR
  subgraph Mac["Your Mac"]
    App["Electron app<br/>logo · chat box · notch<br/>main window"]
    Mem["Memory :7701<br/>FastAPI · SQLite · MCP"]
    Inbox["Inbox :7702<br/>Gmail · Calendar · Outlook · Slack"]
    Act["Actions :7703<br/>Playwright · nut.js"]
    Eng["AI engine +<br/>loopback gateway"]
    Agents["Scout agents<br/>(Python, MCP)"]
  end
  Providers["ChatGPT · Claude · Grok<br/>or your API key"]
  Google["Google · Microsoft · Slack APIs"]

  App <--> Mem
  App <--> Inbox
  App <--> Act
  App --> Agents
  Mem --> Eng
  Inbox --> Eng
  Act --> Eng
  Agents --> Eng
  Eng --> Providers
  Inbox --> Google
```

The Electron main process owns the windows, global hotkeys, AI accounts and the scout agents. The renderer talks to three local HTTP services: memory (notes, insights, agents and the overnight pass), inbox (mail, calendar and messaging) and actions (forms, Sidekick, quick actions and desktop control). All of them reach a model through one engine with one request format, and a loopback gateway adds the account's credentials at the last hop. Everything stays on the machine except the calls to the model provider and to the mail and calendar APIs you connect.

### Technical highlights

- **One AI interface for four providers.** Every feature, in the app and in the Python and Node services, calls a single Claude Code-compatible command. The engine (`app/src/main/ai/engine.js`) maps it to the Claude CLI, the Grok CLI, the OpenAI Responses API (with ChatGPT's token-sharing sign-in for locally hosted apps) or the Anthropic Messages API, and maps "small" and "large" model requests to each provider's quick and bigger models. Switching provider changes no feature code.
- **Credentials that never leave the main process.** API keys are encrypted with the OS keychain, and a loopback gateway on 127.0.0.1 only forwards to fixed hosts and paths, using a pass that rotates at every start. The services and agents get the pass, never the key. The Grok CLI is additionally locked down with an agent file that whitelists tools, plus deny rules, because its `--tools ""` flag does not remove terminal and file access.
- **Safety enforced in code, not prompts.** Desktop control is opt-in, and every mouse and keyboard action goes through `safety.ts`, a pure classifier with no imports and no I/O that is unit-tested from the smoke script. Agent specs declare which tools need approval, and the builder can't grant itself more.
- **Resumable background work.** The overnight pass checkpoints each of its four stages per night, runs only on AC power by default, and resumes mid-pass after an interruption. Agent schedules catch up missed hours exactly once instead of replaying a backlog.
- **Native macOS window behavior.** The logo and chat box are non-activating panels that float over full-screen apps without bringing Northstar to the front. The chat box opens centered on whichever window is in use, and its see-through overlay never resizes, which eliminates the flash of resizing a window.
- **Private by construction.** Agent code is copied out to the user-data folder at start, so personal data never enters the project tree. The encrypted vault zips and encrypts the knowledge folder before anything is written, so a cloud folder only ever sees ciphertext.

### Run it locally

You need Node.js 22 or newer and [uv](https://docs.astral.sh/uv/), which brings its own Python. macOS is the primary platform; Windows and Linux run with some features missing.

```bash
git clone https://github.com/brianhuang32007-cmyk/NorthStar2.0.git
cd NorthStar2.0
cp .env.example .env
npm install
npm --prefix app install
npm --prefix inbox install
npm --prefix actions install
npm run dev:all      # memory :7701, inbox :7702, actions :7703 and the app
```

Then connect an AI account or add a key in Settings > AI accounts.

| Variable | Purpose |
|---|---|
| `MOCK` | `1` shows sample data so you can look around first; `0` uses your own accounts |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client of type "Desktop app", with the Gmail and Calendar APIs enabled |
| `OPENAI_API_KEY`, `OPENAI_MODEL_FAST`, `OPENAI_MODEL_SMART` | Optional direct OpenAI access for the services |
| `OPENROUTER_API_KEY` | Optional OpenRouter models for single features |
| `MS_CLIENT_ID` | Outlook mail and calendar |
| `SLACK_USER_TOKEN` | Slack DMs and mentions |
| `AUTO_APPROVE_CALENDAR` | Let calendar events skip the approval card |
| `DESKTOP_CONTROL` | `1` turns on the desktop agent |
| `UMEM_OFFLINE` | Run the memory layer offline |

Other commands, from `app/`:

```bash
npm run web     # the interface in a browser at http://localhost:5199
npm run dist    # build the macOS app (DMG)
npm run icons   # redraw the app icons
```

## Key metrics

| Metric | Value |
|---|---|
| Codebase | ~45,000 lines of TypeScript/JavaScript and ~8,000 lines of Python |
| Local services | 3 (memory, inbox, actions), plus the Electron app |
| AI providers behind one interface | 4 (ChatGPT, Claude, Grok, and API keys for OpenAI, Anthropic and xAI) |
| Built-in agents | 4 scouts, each with 6 tabs, plus unlimited agents built from a sentence |
| Global quick actions | 6 hotkeys |
| Integrations | Gmail, Google Calendar, Outlook, Slack, local folders, MCP |
