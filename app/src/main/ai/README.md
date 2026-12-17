# AI accounts

Settings > AI accounts. Northstar runs on one account at a time: a ChatGPT, Claude or Grok **plan**, or the person's own **API key** for OpenAI, Claude or xAI.

Every feature asks for AI in one format, Claude Code's (`claude -p ...`). `binary()` in `index.js` is the command they call:
Claude Code itself for the Claude plan, and the **engine** for the rest. The engine takes the same arguments and answers in the same format, so features need no code of their own per provider.

| File | What it does |
|---|---|
| `index.js` | Accounts, encrypted keys, model lists, the choice, IPC `ai:*`; writes `engine.json` and the start script `northstar-ai` in the user-data folder (`ai/`) |
| `engine.js` | One request: Claude plan (runs `claude`), Grok plan (runs `grok`), Responses API (ChatGPT plan, OpenAI and xAI keys), Messages API (Claude key). Built as its own file |
| `chatgpt.js` | OpenAI's Sign in with ChatGPT for locally hosted apps: developers.openai.com/siwc/token-sharing-open-source |
| `gateway.js` | Local proxy on 127.0.0.1 that adds the key or token. Only fixed hosts and paths, and a pass that changes at every start |

- **Keys never leave the main process in readable form.** They are encrypted with the keychain (`vault.json`), and only the last four characters are shown. The engine and the services get the gateway's pass, not the key.
- **The services** (`shared/ai.ts`, `memory/ai_settings.py`) find the engine through `northstar-ui/.northstar/engine.json`. Their provider `app` means "the account chosen in the app" and is the default once the app has run. A ChatGPT plan or a key needs the app to be open; the Claude and Grok plans do not.
- **Models:** features ask for a small (`haiku`) or a larger Claude model. Other accounts map that to their quick and bigger model, which the person can change.
- **Grok:** `--tools ""` does not remove its terminal and file tools. `engine.js` gives it an agent file that names the only tools allowed, plus deny rules. Keep both.
- **ChatGPT plan rules** (preview): always `store: false` and `stream: true`, `instructions` instead of a system message, own tools inside a namespace.
- OpenRouter keys are for single jobs in Settings > AI models, not for running Northstar.

Testing without accounts: `NORTHSTAR_AI_TEST_HOST=http://127.0.0.1:<port>` sends every provider request and the ChatGPT sign-in to a stand-in server (source runs only).
