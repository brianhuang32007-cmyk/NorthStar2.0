# The Agents tab

Ported from Orbit's Solar System: four agents (Intern Scout, Market Scout, Opportunity Scout, Startup Scout), each with the
same six tabs: Feed, Chat, Run, Briefings, Saved, Memory. Agents made from one sentence are the list's last entry, "Built by you".

| Part | Where |
|---|---|
| The agents' own code (Python, one folder each with an `agent.json`) | `app/resources/agents/` |
| Handlers: chat, runs, schedule, model, plan usage | `index.js`, `usage.js` in this folder |
| Finding agents and running their commands; feed; Markdown files; search for things to track; work profile | `runner.js`, `feed-data.js`, `panel-files.js`, `watch-search.js`, `context.js` |
| Bridge (`window.agents`) | `src/preload/agents.ts` |
| Page (plain DOM), views and styles | `src/renderer/src/agents/` |
| Host, and "Built by you" | `src/renderer/src/screens/Agents.tsx` |

- **Personal data never enters the project.** At start the code is copied to the user-data folder (`agents/`), and what an
  agent learns or writes stays there: memory, feed, briefings, saved posts, preferences, schedule. Chats are in `agents/.app/`.
  Code files there are replaced by the app's version at every start; the person's own files never are.
- **AI** runs on the account chosen in Settings > AI accounts (`../ai/README.md`).
- **Nothing runs by itself** until Autonomy is switched on. Then the agent's first action and a feed refresh run at the chosen
  hours, on this Mac, while Northstar is open. An hour missed while it was closed runs once at the next start.
- The agents read the notes in Profile > Files (copied to `agents/Profile/about/northstar.md`); Intern Scout also gets a summary of the work profile.
- **The tabs are the same for every agent.** An agent's `agent.json` must not add tabs. Intern Scout's preferences form is a view inside Memory.
- Not ported: Orbit's extra tabs (Internships, Opportunities, News and Stories lists, the tracker sheet), cloud runs, the iMessage bridge.

To test without using the plan, set `CLAUDE_BIN` to a script that prints sample events.
