# Starship workflows in Northstar

Ported from the Starship world of Orbit. Five pages (Dashboard, Calendar, Inbox, Plan, Search) with their backends.

| Part | Where |
|---|---|
| Backends (main process) | this folder; `index.js` registers them all |
| Bridge (`window.starship`) | `src/preload/starship.ts` |
| Pages (plain DOM) and styles | `src/renderer/src/starship/` |
| Profile panel: work profile, files, account | `src/renderer/src/components/ProfileTabs.tsx` |
| Light and dark | `src/renderer/src/theme.ts`, `styles.css` (`:root.light`), `starship/css/light.css` |
| Host inside Northstar's window | `src/renderer/src/screens/Starship.tsx` |

- **AI** runs on the account chosen in Settings > AI accounts (`../ai/README.md`): Claude Code's format, whatever the provider.
- **Google** (Gmail, Calendar) signs in from the page's Connect button with `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
  from `northstar-ui/.env`. This sign-in is separate from the inbox service's. Tokens are encrypted with the keychain.
- **Data** stays in the app's user-data folder, under `starship/`.
- **Nothing acts by itself**: every email, event, task change, command or booking the assistant prepares is a card that
  waits for Approve.
- `dashboard-mcp.js` is built as its own file: Claude Code starts it to reach the assistant's tools.
- Orbit's stars are the Agents tab (`../agents/README.md`). Not ported: the internship tracker and Quick Ask's Link agent.

Sample data for testing (no Google, no model): `NORTHSTAR_FAKE_GMAIL=1 NORTHSTAR_FAKE_CALENDAR=1 NORTHSTAR_FAKE_WORK=1
NORTHSTAR_FAKE_SEARCH=1 NORTHSTAR_DEMO_SUGGESTIONS=1`.
