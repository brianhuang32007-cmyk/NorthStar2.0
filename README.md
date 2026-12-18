# Northstar

A proactive AI agent manager for your Mac: instead of waiting for you to ask, Northstar reviews your mail, calendar, coursework, files and notes on its own, and comes to you with the next steps already prepared, ready to approve.

## The problem

Today's AI assistants are reactive. They sit in a chat box and wait for you to remember what to ask, while the work that matters is scattered across Gmail, Google Calendar, Canvas, Slack, documents and a dozen tabs. The reply you owe a professor, the deadline with no plan, the internship closing next week and the meeting you double-booked all slip through because nobody is watching everything at once. Assistants that can act on your behalf ask you to hand your inbox and files to someone else's server.

## The solution

Northstar flips the relationship: the AI comes to you. A team of agents runs on your own Mac, continuously reviews every update and material you connect, and turns what it finds into cards with the work already done (a drafted reply, a calendar event, a study plan, a form to fill), each with a one-line reason. You stay the manager: approve, edit or dismiss, and nothing is sent, booked or submitted without your OK. Everything runs locally on the AI account you already pay for.

## Demo and features

![Northstar Dashboard: greeting, ask bar, next event and the approval queue](docs/screenshots/dashboard.jpg)

### The Dashboard: your agents report to you

The Dashboard is where the agents report in. It greets you with the day, your next event and a single ask bar, and below that sits **For you to approve**: everything Northstar found while reviewing your accounts, sorted into Replies, Calendar and Actions. A scan reads new mail, calendar changes, tasks, files and Northstar's memory (people you work with, your routines, past decisions), and the knowledge route turns each loose end into a proposal with a prepared payload: a draft, a short plan, or an instruction the Sidekick agent can carry out on the computer.

### Approve, edit or dismiss

![Approval cards: reply to a professor, move a study block, unsubscribe](docs/screenshots/approvals.jpg)

Every card says what Northstar wants to do and why, in plain terms: "Prof. Lee's email has been waiting 2 days, and your notes list them as your CS 61B instructor and academic advisor", or "You skipped three 8am study blocks in the last three weeks, and your routines say 2 to 5pm is your best focus window." Approving a card with an executable step hands it to the actions service, which performs it, while Dismiss teaches Northstar what not to suggest. The rule is enforced in code, not prompts: anything that changes the outside world waits on a card.

### Quick Ask and Quick View, over every app

![Quick View: the chat box with the Dashboard, Schedule and Email tabs and approval cards](docs/screenshots/quick-view.jpg)

The Northstar logo floats above every window, full-screen apps included, as a non-activating macOS panel that never steals focus. Click it, or press Ctrl+Space, and the chat box opens centered on the window you're working in: ask for anything, or describe an agent in one sentence. The eye button expands it into **Quick View**, a compact Dashboard, Schedule and Email, so you can clear your approval queue without leaving the app you're in.

### Agents you build from one sentence

![Built by you: three custom agents with triggers, connected tools and pending approvals](docs/screenshots/agents-built-by-you.jpg)

Type "make an agent that reads my emails and sets up calendar events" and Northstar designs it. The memory service turns the sentence into an agent spec with instructions, triggers (schedule, interval, new email or manual), the tools it may call, and which tools require approval (`memory/agents.py`). You confirm the design once, and from then on the agent runs on its triggers, logs every run, and sends anything consequential back to you as a card. The Agents tab is your control panel: what each agent watches, when it last ran, and what is waiting for you.

### Scout agents that hunt opportunities overnight

![Intern Scout feed: scored internships with deadlines and reasons](docs/screenshots/intern-scout-feed.jpg)

Four built-in scouts (Intern, Market, Opportunity and Startup) work in the background on a schedule you set. Intern Scout reads postings against your resume and preferences, scores each one, explains the fit, tracks deadlines and watches the companies you care about. Each scout has the same six tabs (Feed, Chat, Run, Briefings, Saved and Memory), runs as a Python agent with its own MCP server, and keeps everything it learns in your user-data folder. With Autonomy on, scouts run at the hours you choose and catch up exactly once on anything missed while the app was closed.

### Calendar that plans around your deadlines

![Calendar week view with class deadlines and a schedule recommendation panel](docs/screenshots/calendar.jpg)

The Calendar tab combines your Google Calendar week with a Deadlines column pulled from Canvas, syllabi and email, and a Schedule recommendation panel where Northstar proposes where the work should go. A natural-language bar ("lunch with Maya Friday at noon") turns a sentence into an event card. Overdue and due-today items are flagged so the plan always reflects what's actually due.

### An inbox sorted by AI

![Inbox with AI categories: Priority, Needs reply, Events and deadlines, People](docs/screenshots/inbox.jpg)

Inbox reads Gmail and sorts every thread into AI categories: Priority, Needs reply, Events and deadlines, People, Classes, Subscriptions and Receipts, with bots, spam and routine notices kept out of Priority. Threads open in a sandboxed, sanitized viewer (DOMPurify inside a sandboxed iframe), and replies are drafted in your own writing style, learned from your sent mail and Slack DMs. Outlook mail and calendar and Slack DMs and mentions connect through the inbox service.

### Plan: tasks and deadlines from Canvas and your syllabi

![Plan tab with Canvas connected, syllabus import and today's tasks](docs/screenshots/plan.jpg)

Plan collects every task and deadline in one list, by day, by course, or everything open. Connect Canvas, import a syllabus, or just type "PS9 due Thu 11:59pm for MATH 53" and Northstar files it. Tasks it can help with get a **Northstar can help** button that starts the work, and Focus mode blocks time for what's due. A work profile (resume, syllabi, Canvas and LinkedIn) gives every agent and Search the context to fit you.

### A personal search engine

![Search: the web and your own mail, calendar, tasks and files, ranked by fit](docs/screenshots/search.jpg)

Search looks through the web and your own mail, calendar, tasks and files at once, then ranks results by how well they fit you: your interests, your assignments and deadlines, and your week. Each result says why it was picked, and filters cover Research, News, Events, Opportunities, People and more. Your details go only to the AI account you chose and are never put into web searches.

### Runs on the AI account you already have

![Settings: general options and AI accounts](docs/screenshots/settings.jpg)

Settings > AI accounts runs Northstar on a ChatGPT, Claude or Grok plan, or on your own OpenAI, Anthropic or xAI API key, and the account you choose powers the assistant, Inbox, Calendar, Plan, Search and every agent. Every feature asks for AI in a single format, Claude Code's `claude -p` interface, and an engine translates it to the Claude CLI, the Grok CLI, the OpenAI Responses API (including Sign in with ChatGPT) or the Anthropic Messages API, so no feature contains provider-specific code.

### Sidekick, quick actions and desktop control

The actions service carries out approved work: it fills web forms and application portals with Playwright using your profile and resume, and pauses before anything is submitted. Global quick actions (Summarize, Proofread, Magic Reply, Voice, Take Over and STOP, on Ctrl+Alt+S, P, R, V, T and Esc) work in any app. With desktop control switched on, a vision-model agent sees the real screen and drives the real mouse and keyboard through nut.js, and every single action first passes a pure, unit-tested safety classifier in code (`actions/src/desktop/safety.ts`).

### The overnight review

At 3 a.m. by default, and only on AC power unless you allow battery, Northstar does its deep review: it reads new or changed files and screenshots in the folders you chose, folds them into connected notes, refreshes its insight digest and prepares the morning's cards. Each of the four stages is checkpointed per night, so an interrupted pass resumes where it stopped (`memory/overnight.py`). You wake up to a Dashboard that has already done the triage.

### Your knowledge, private and portable

The memory service keeps a Markdown knowledge folder, a SQLite event store and a knowledge graph built from `[[links]]` and mentions. It can write an AES-256-GCM-encrypted copy to any folder a cloud drive already syncs, with a random 32-byte key shown to you once, and it exposes an MCP server (stdio or token-protected HTTP) so other AI apps can read your notes with your permission.

## Tech stack

- **Desktop app:** Electron with electron-vite, React, Tailwind CSS 4, Zustand, Framer Motion and Three.js, in TypeScript. Native macOS window chrome, menu bar and Dock icon, non-activating floating panels for the logo and chat box, a notch widget, and `electron-builder` DMG packaging with Python and the services bundled.
- **Memory service (port 7701):** Python 3.12 with FastAPI and Uvicorn, Pydantic, SQLite, APScheduler, `universal-memory` for the shared memory layer, the `cryptography` library for the vault, and the MCP Python SDK. Managed with uv.
- **Inbox service (port 7702):** Node with Fastify, `googleapis` for Gmail and Google Calendar, Outlook and Slack connectors, Zod-validated contracts, and unpdf for attachments. Tested with Vitest.
- **Actions service (port 7703):** Node with Fastify, Playwright for browser automation and form filling, and nut.js for native mouse, keyboard and screen control.
- **Agents:** custom agents from JSON specs with triggers, tools and approval rules. Four Python scout agents with their own MCP servers, and an MCP bridge (`dashboard-mcp.js`) that exposes the Dashboard assistant's tools to Claude Code.
- **AI:** one engine over Claude Code, the Grok CLI, the OpenAI Responses API and the Anthropic Messages API, with OpenRouter or a local model available per feature. A loopback gateway on 127.0.0.1 injects credentials, so the services never hold a key.
- **Agent store (built, launching later):** Vercel Functions, Neon Postgres and Stripe Checkout, behind the `AGENT_STORE` feature flag.

### How it fits together

```mermaid
flowchart LR
  subgraph Sources["What Northstar reviews"]
    Mail["Gmail · Outlook · Slack"]
    Cal["Google Calendar"]
    Course["Canvas · syllabi"]
    Files["Folders · screenshots · notes"]
  end
  subgraph Mac["Your Mac"]
    Mem["Memory :7701<br/>knowledge · insights · agents"]
    Inbox["Inbox :7702<br/>mail · calendar · messaging"]
    Agents["Agents<br/>scouts · built by you"]
    Review["Scans + overnight review"]
    Cards["Dashboard<br/>For you to approve"]
    Act["Actions :7703<br/>Sidekick · forms · desktop"]
    Eng["AI engine + loopback gateway"]
  end
  You(("You"))
  Providers["ChatGPT · Claude · Grok<br/>or your API key"]

  Mail --> Inbox
  Cal --> Inbox
  Course --> Mem
  Files --> Mem
  Inbox --> Review
  Mem --> Review
  Agents --> Review
  Review --> Cards --> You
  You -- "Approve" --> Act
  Review --> Eng --> Providers
```

Northstar is built as a loop. The inbox and memory services continuously ingest what you connect (mail, calendar, coursework, files and notes), and the agents add what they find on their own schedules. Scans and the overnight review turn all of it into proposals with prepared payloads, which land on the Dashboard and in Quick View. You approve, and the actions service executes. Every model call goes through one engine with one request format, and a loopback gateway adds the account's credentials at the last hop. Everything stays on the machine except calls to the model provider and the APIs you connect.

### Technical highlights

- **Proactive by architecture, safe by construction.** Every agent, scan and overnight pass produces proposals, not side effects. A proposal carries a prepared draft or plan plus an optional Sidekick instruction, and only an approval triggers execution, so the AI can work continuously without ever acting on its own.
- **One AI interface for four providers.** Every feature, in the Electron app and in the Python and Node services, calls a single Claude Code-compatible command. The engine (`app/src/main/ai/engine.js`) maps it to the Claude CLI, the Grok CLI, the OpenAI Responses API (with ChatGPT's token-sharing sign-in for locally hosted apps) or the Anthropic Messages API, and maps small and large model requests to each provider's quick and bigger models.
- **Credentials that never leave the main process.** API keys are encrypted with the OS keychain, and a loopback gateway on 127.0.0.1 only forwards to fixed hosts and paths, using a pass that rotates at every start. The services and agents get the pass, never the key. The Grok CLI is additionally sandboxed with an agent file that whitelists tools, plus deny rules.
- **Safety enforced in code, not prompts.** Desktop control is opt-in, and every mouse and keyboard action passes `safety.ts`, a pure classifier with no imports and no I/O, unit-tested from the smoke script. Agent specs declare which tools need approval, and the builder cannot grant itself more.
- **Resumable background work.** The overnight review checkpoints each stage per night and resumes mid-pass after an interruption. Agent schedules catch up missed hours exactly once instead of replaying a backlog, and the Dashboard never starts an AI scan while its window is hidden.
- **Native macOS behavior.** The logo and chat box are non-activating panels that float over full-screen apps without bringing Northstar to the front. The chat box opens centered on whichever window is in use, and its see-through overlay never resizes, which eliminates the flash of resizing a window.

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

Then connect an AI account or add a key in Settings > AI accounts. To try every screen on sample data first, set `MOCK=1` in `.env` and start the app with `NORTHSTAR_FAKE_GMAIL=1 NORTHSTAR_FAKE_CALENDAR=1 NORTHSTAR_FAKE_WORK=1 NORTHSTAR_FAKE_SEARCH=1 NORTHSTAR_DEMO_SUGGESTIONS=1`.

| Variable | Purpose |
|---|---|
| `MOCK` | `1` shows sample data; `0` uses your own accounts |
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
| Sources reviewed | Gmail, Google Calendar, Outlook, Slack, Canvas, syllabi, local folders and screenshots, notes |
| AI providers behind one interface | ChatGPT, Claude and Grok plans, plus OpenAI, Anthropic and xAI API keys |
| Agents | 4 built-in scouts with 6 tabs each, plus unlimited agents built from a sentence |
| Global quick actions | 6 hotkeys |

Screenshots come from the app running on its built-in sample data. The Intern Scout feed and the Built by you agents are design previews of those screens with sample agents.
