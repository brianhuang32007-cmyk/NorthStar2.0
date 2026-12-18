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

### A personal search engine that knows what you're working on

![Search: the web and your own mail, calendar, tasks and files, ranked by fit](docs/screenshots/search.jpg)

Ordinary AI search answers every person the same way. Northstar Search answers *you*: before it ranks anything, it retrieves your personal context (your profile and interests, your resume, your open assignments with their due dates, and this week's calendar) and searches your own Gmail, Calendar, Plan tasks and Mac files alongside the web. "Sources for my next paper" comes back ranked against the ECON paper due Sunday, and "internships that match my background" against your actual coursework and resume. Each result carries a one-line **why** ("fits your CS 61B project", "free during your Thursday gap"), and the answer lists exactly which parts of your context it used. Your personal details are never put into a web query. The full pipeline is in [Personal search](#personal-search-retrieval-over-your-own-context).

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

Northstar is a local-first, multi-process system: an Electron desktop app plus three services on the loopback interface, a Python memory service, a Node inbox service and a Node actions service. All of them share one memory and one AI engine. Each layer is described below.

- **Desktop app (Electron, TypeScript):** built with electron-vite, React, Tailwind CSS 4, Zustand for state, Framer Motion for transitions and Three.js for the animated onboarding scene. The main process owns windows, global hotkeys, the AI accounts and the agents. It renders native macOS chrome (traffic lights, menu bar, Dock and menu-bar icons), non-activating `NSPanel`-style floating windows for the logo and chat box, and a notch widget. The renderer talks to the main process through typed preload bridges (`window.northstar`, `window.starship`, `window.agents`) with context isolation, and `electron-builder` packages a DMG with Python and all three services bundled.
- **Memory service (port 7701, Python 3.12):** FastAPI on Uvicorn with Pydantic models, managed with uv. This is Northstar's brain: the event store, the knowledge base, retrieval, the insight engine, custom agents, the overnight pipeline and the MCP server (see [Memory](#memory-retrieval-a-shared-knowledge-base-and-self-improving-knowledge) below). APScheduler runs the digest and overnight jobs, and the `cryptography` library powers the encrypted vault.
- **Inbox service (port 7702, Node):** Fastify with `googleapis` for Gmail and Google Calendar, plus Outlook (Microsoft Graph) and Slack connectors, unpdf for attachment text, and Zod-validated contracts shared with the other services (`contracts/`). It triages mail into AI categories, learns your writing style, drafts replies and proposes calendar events, always reading memory first and writing what it learns back. Tested with Vitest.
- **Actions service (port 7703, Node):** Fastify with Playwright for browser automation and form filling, and nut.js for native mouse, keyboard and screen control. This is the only process that touches the outside world, and only after an approval.
- **Agents:** custom agents are JSON specs with instructions, triggers, tools and per-tool approval rules, executed by the memory service with a JSONL run log. The four scouts are Python packages with an `agent.json` manifest and their own MCP servers, scheduled by the Electron main process. An MCP bridge (`dashboard-mcp.js`) exposes the Dashboard assistant's tools to Claude Code.
- **AI engine:** one request format (Claude Code's `claude -p` interface) over the Claude CLI, the Grok CLI, the OpenAI Responses API and the Anthropic Messages API. Small and large model tiers are routed per feature, with OpenRouter or a local OpenAI-compatible model available per feature. Structured outputs (Pydantic and Zod schemas) are used everywhere a result is parsed. A loopback gateway injects credentials, so no service ever holds a key.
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

### Memory: retrieval, a shared knowledge base and self-improving knowledge

Northstar's proactivity depends on one thing: everything it does is grounded in what it knows about you, and what it knows gets better every day. That is the job of the memory service, a retrieval-augmented knowledge system shared by every part of the app.

```mermaid
flowchart LR
  subgraph In["Writes (every part of Northstar)"]
    I["Inbox: mail, calendar, Slack"]
    A["Actions: completed tasks"]
    L["Local folders + screenshots"]
    D["Your approvals and dismissals"]
  end
  subgraph Mem["Memory service :7701"]
    E[("Event store<br/>SQLite + FTS5")]
    K["Knowledge files<br/>goals · classes · deadlines<br/>writing style · routines · people"]
    N["Connected notes<br/>person · project · plan · org<br/>[[wiki links]] graph"]
    U["universal-memory mirror"]
    R["/context retrieval<br/>BM25 + keyword ranking<br/>+ umem, budget-trimmed"]
    P["Digest + overnight<br/>knowledge patching"]
  end
  subgraph Out["Reads"]
    AG["Agents and scouts"]
    AS["Assistant, Inbox, Calendar,<br/>Plan, Search"]
    MCP["Other AI apps via MCP"]
  end
  I --> E
  A --> E
  L --> E
  D --> E
  E --> P --> K
  P --> N
  E --> U
  E --> R
  K --> R
  U --> R
  R --> AG
  R --> AS
  N --> MCP
  K --> MCP
```

**Retrieval-augmented generation.** No part of Northstar decides anything from the prompt alone. Before the inbox triages a thread, the calendar agent proposes an event, Sidekick fills a form or an agent runs, it calls `POST /context` with a query and gets back grounded context, assembled from three retrievers:

- **Event retrieval:** every memory event (an email, meeting, task, completion, preference or fact) is indexed in a SQLite FTS5 virtual table and ranked by BM25, with newest-first tie-breaking and a `LIKE` fallback if a query can't be parsed.
- **Knowledge retrieval:** the Markdown knowledge files are scored by query-term overlap, where the presence of a term counts most, repeats add a little, and a match in the file name gets a boost. The top files are excerpted with the matching lines first, so the model sees the most relevant facts within a tight window.
- **Cross-tool memory:** a project-scoped context from `universal-memory` (umem), cached for 30 seconds.

The three are merged and trimmed to a fixed character budget, so context stays relevant and cheap no matter how large the history grows. Generation is grounded on the output side too: Discover and Search results may only carry a URL that the web search actually cited, and an insight card quotes the memory line it came from ("people.md lists them as your CS 61B instructor").

**A shared knowledge base.** The memory service is the single source of truth for the whole system. The app, the inbox and actions services, the scouts and your custom agents all write typed events into it (`POST /events`, tagged `due:`, `course:`, `key:`, `role:` and so on) and read from it, so a fact learned in one place, like a professor's name from an email or a deadline from a syllabus, is immediately available to every agent and feature. The knowledge base has three layers:

- an **event log** of everything that happened
- seven core **knowledge files** (`goals.md`, `classes.md`, `deadlines.md`, `writingstyle.md`, `routines.md`, `people.md` and a README)
- a growing set of **connected notes**, one per person, project, plan, place, organization or preference, linked with `[[wiki links]]` into a knowledge graph

It is shared beyond the app as well:

- An **MCP server** (stdio, or HTTP with a revocable token) lets Claude Desktop, Cursor or any MCP client list, read and search your notes and follow their links.
- A write-through mirror to **universal-memory** carries preferences and facts across your other AI tools.
- An **AES-256-GCM vault** syncs an encrypted copy to your other devices through any cloud folder.
- The scouts get a **scrubbed work-profile file** that is regenerated whenever your profile or tasks change.

Everything is plain Markdown and SQLite that you can read and edit yourself.

**A self-improving knowledge base.** Northstar's knowledge is not a static profile you fill in once. It rewrites itself as your life changes:

- **Incremental and overnight digests:** the smart model receives the current knowledge files plus up to 200 new events and returns schema-validated full replacements only for the files that should change. Each file is capped at 60 lines, and unknown file names are rejected, so the knowledge stays compact, current and bounded instead of growing into an unreadable log.
- **Note consolidation:** new summaries from your folders, screenshots, mail and chats are folded into the right person, project or plan notes, which creates links as new connections appear (`memory/notes.py`).
- **Feedback learning:** every approval and dismissal is stored with the proposal. Decided cards never come back, dismissed Discover leads are excluded from future research, and the deterministic insight detectors look at what you actually do: deadlines without a work block, professors waiting on a reply, overcommitted days, skipped study blocks and recent wins. So the suggestions adapt to your real routines, not your stated ones.
- **Style learning:** `writingstyle.md` is rebuilt from your sent mail and Slack DMs, so drafted replies sound more like you over time.
- **Incremental ingestion:** local files are read once per change (tracked by modification time and size) and every overnight stage is checkpointed, so the knowledge base keeps improving without re-reading or re-sending anything.

#### The knowledge graph

![Knowledge graph: people, projects, plans, places and preferences linked into a constellation](docs/screenshots/knowledge-graph.jpg)

Every note links to others with `[[wiki links]]`, and `notes.graph()` turns the knowledge folder into a graph. Nodes are notes and core files, sized by content and degree and typed by kind (person, project, plan, place, organization, preference). Edges come from two sources: explicit links, and *mentions*, where one note names another note's title on a word boundary, so connections appear even when the model didn't write a link. `GET /knowledge-graph` serves the full graph for the constellation view, and the MCP tool `related_notes` walks it, so any AI app connected to Northstar can pull the neighborhood around a person or project instead of a single isolated fact. The graph is what lets the assistant answer "what's going on with Prof. Lee" with the course, the pending advising email, the office-hours location and the plan it affects, all in one retrieval.

#### Knowledge files that update themselves

![The deadlines knowledge file in Profile > Files: upcoming items, missing work blocks and recently done](docs/screenshots/knowledge-files.jpg)

The seven core files are the AI's working memory of your life, and you can read and edit them in **Profile > Files**:

- `goals.md` holds what you're working toward.
- `classes.md` holds courses, instructors and meeting times.
- `deadlines.md` holds what's due, how long it takes, whether it has a calendar block, and what was recently finished.
- `routines.md` holds when you actually work best.
- `people.md` holds who people are and what you owe them.
- `writingstyle.md` holds how you write.

Nobody has to maintain them. After new events arrive, and again in the overnight pass, the digest rewrites only the files whose facts changed. In the screenshot above, `deadlines.md` has moved finished work into "Recently done" and flagged the items that still have no calendar block, without anyone touching it. Your edits are respected as the current version: the next digest starts from what you wrote.

#### How this improves the AI's memory over time

Most AI memory is either a growing transcript that gets slower and noisier, or a profile you fill in once that goes stale. Northstar's is a maintained knowledge base, and every part of it improves recall:

- **Compaction instead of accumulation:** raw events stay searchable in the FTS5 log, but the knowledge files are rewritten into short, current summaries capped at 60 lines each. The model reads the state of your life, not an archive of everything that happened.
- **Connections instead of isolated facts:** consolidation folds new material into person, project and plan notes and links them, so retrieval returns a neighborhood of related context, not one matching line.
- **Corrections flow back in:** your edits to any file and your approvals and dismissals become the new ground truth, so a wrong inference is fixed once rather than repeated.
- **Better context, same budget:** because the files stay compact and ranked retrieval picks only the relevant ones, `/context` fits more of what matters into the same character budget as your history grows.
- **Shared across every agent and app:** an improvement learned by the inbox is immediately available to Search, the scouts, your custom agents, and any MCP client, so the whole system gets smarter together.

**Privacy built into memory.** Secrets matching common key and token patterns are redacted before anything is mirrored, card-like numbers are caught with a Luhn check before local-file summaries are stored, and emails and phone numbers are scrubbed from agent context. In mock mode, every ranking and detection path runs deterministically with no model at all, which is how the full pipeline is tested.

### Personal search: retrieval over your own context

Search is a two-stage retrieval-augmented pipeline in the Electron main process (`app/src/main/starship/search.js`), built to beat general-purpose AI search on the one thing those can't see: you.

```mermaid
flowchart LR
  Q["Your query<br/>+ filters: category, time, region"]
  subgraph S1["Stage 1: local retrieval (no AI, parallel)"]
    T["Plan tasks"]
    G["Gmail<br/>(time-windowed query)"]
    C["Google Calendar"]
    F["Mac files<br/>(Spotlight mdfind)"]
    X["Personal context<br/>profile · resume · open tasks · this week"]
  end
  subgraph S2["Stage 2: AI search + joint ranking"]
    W["Web search<br/>(no personal details in queries)"]
    R["Rank web + local together<br/>by relevance AND fit"]
  end
  O["Answer with citations [1][2]<br/>results with why + score<br/>related searches<br/>context used"]
  Q --> T & G & C & F & X
  T & G & C & F --> R
  X --> R
  Q --> W --> R --> O
```

- **Stage 1, local retrieval (`search:local`):** four sources are searched side by side, each with a 12-second timeout and its own error line, so one slow or disconnected source never blocks the others:
  - Plan tasks, by keyword match and due-date window
  - Gmail, through a time-windowed Gmail query
  - Google Calendar, from 60 days back to 180 days ahead
  - Mac files, through Spotlight (`mdfind`) on your home folder

  Results are scored, merged and the top 40 are kept. In parallel, `buildContext()` assembles your personal context within fixed budgets: your profile and interests (up to 2,400 characters), the background from your resume and work profile (up to 2,000), up to 15 open assignments sorted by due date with their course, and up to 12 calendar events in the next 7 days.
- **Stage 2, AI search and joint ranking (`search:ai`):** the model runs a filtered web search, then ranks web and local results *together* by how well they answer the query and how well they fit you. It returns a schema-enforced JSON object with five parts:
  - `intent`, a one-line reading of what you actually want, using context only where it applies
  - a cited `answer` of 2 to 5 sentences
  - `results`, each with a `why` and a 0 to 100 `score`
  - `related` follow-up searches
  - `context_used`, labels for exactly which parts of your context shaped the ranking
- **Why it beats normal AI search:** a general assistant only knows the words you typed. Northstar Search knows your deadline on Sunday, your free afternoon, your major and your inbox, so "talks this week" means talks you can actually attend and that fit your interests, and your own files and emails rank next to the web instead of in a separate app. Your own items must earn their place: a local result the model scores under 50 is dropped rather than forced in.
- **Privacy and safety by design:** personal context goes only to your own AI account and is never logged, the model is instructed never to put names, email addresses or other people's details into web queries, and mail, file and feed text is passed as untrusted data rather than instructions, which defends against prompt injection hidden in an email. Only your query history is stored, on your Mac.
- **The same idea everywhere:** Discover and research runs in the memory service rank web findings against your knowledge files and recent events too, and may only attach a URL that the search actually cited.

### How it was built

Northstar started as a four-part build kit, with one service per "machine" and a shared contract between them:

1. **UI shell:** the Electron app, floating logo, chat box and screens.
2. **Memory:** the Python service with the event store, knowledge files and insight engine.
3. **Inbox and calendar:** the Node service for Gmail, Google Calendar, triage and drafting.
4. **Computer use:** the actions service for forms, Sidekick and desktop control.

Each part was built and tested on its own against the shared types in `contracts/` and `shared/`, then integrated with an end-to-end suite, which is why every client is fail-soft: the app keeps working when any one service is down.

From there the system grew in layers:

- **Real data:** a real Google connection, the Discover research stream, the course hub, briefings, the application filler and LinkedIn import.
- **Agent builder:** the dashboard screens were replaced by an agent builder and an approval-first Dashboard.
- **Workflows and scouts:** the Calendar, Inbox, Plan and Search workflows and the scout agents were ported in from an earlier agent app the team built, re-skinned in Northstar's design, with their backends moved into the main process.
- **macOS-first rewrite:** native window chrome, non-activating panels that float over full-screen apps, and a notch widget.
- **AI engine:** the single-provider AI layer (originally the OpenAI API) was replaced by the multi-provider engine and loopback gateway, so it runs on ChatGPT, Claude or Grok plans.
- **Packaging:** a DMG that bundles Python and all three services.

Several design decisions came directly from bugs:

- The chat box became a fixed-size see-through overlay because resizing a window made it flash.
- The logo stopped following the active window because it "jumped around the screen".
- The Dashboard stopped scanning while hidden so it would not spend AI calls in the background.

Testing runs at every layer:

- 9 pytest suites in the memory service
- 9 Vitest suites in the inbox service
- a smoke script in the actions service that unit-tests the desktop safety classifier
- an LLM connectivity check
- a mock mode (`MOCK=1` plus the `NORTHSTAR_FAKE_*` flags) that runs every screen and every ranking and detection path deterministically on sample data, with no accounts and no model

That mock mode is how the screenshots in this README were made.

### Technical highlights

- **Proactive by architecture, safe by construction.** Every agent, scan and overnight pass produces proposals, not side effects. A proposal carries a prepared draft or plan plus an optional Sidekick instruction, and only an approval triggers execution, so the AI can work continuously without ever acting on its own.
- **Retrieval before every decision, over a knowledge base that rewrites itself.** Every service reads memory through one `/context` endpoint that combines BM25 full-text search over the event log, keyword-ranked knowledge files and a universal-memory context under a fixed token budget. Behind it, schema-validated digests keep seven knowledge files and a graph of linked notes current, and approvals and dismissals feed straight back into what Northstar suggests next.
- **Search that ranks by fit, not just relevance.** A two-stage pipeline retrieves your Plan tasks, Gmail, Calendar and Spotlight files in parallel with per-source timeouts while it assembles a budgeted personal context. A web search then runs, and the model jointly ranks web and personal results into a schema-enforced answer with citations, a per-result "why" and the exact context used, with personal details kept out of every web query.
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
| Search | 5 sources per query (web, Gmail, Calendar, Plan, Mac files) plus profile, resume, open tasks and this week's events as ranking context |
| Memory | 3 retrievers behind one `/context` API, 7 self-updating knowledge files, a linked-note graph, MCP access for other AI apps |

Screenshots come from the app running on its built-in sample data. The Intern Scout feed, the Built by you agents and the knowledge graph view are design previews built from the same sample data.
