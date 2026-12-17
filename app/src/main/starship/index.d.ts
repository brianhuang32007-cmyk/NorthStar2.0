import type { BrowserWindow } from "electron";

export function register(options: {
  /** The main window, for file pickers. */
  getWindow: () => BrowserWindow | null;
  /** Shows the main window on a screen, for notifications. */
  openScreen: (screen: string) => void;
  /** The built dashboard-mcp.js, which Claude Code starts to reach the assistant's tools. */
  mcpPath: string;
  /** The built ai-engine.js, which runs AI requests on the account chosen in Settings. */
  enginePath: string;
  /** northstar-ui/.env, for GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. */
  envFile: string;
  /** Northstar's own folder: left out of file searches and scans. */
  appRoot: string;
}): void;
