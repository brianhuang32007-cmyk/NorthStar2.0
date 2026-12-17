// The Agents tab's page (plain DOM, pulled from Orbit) and its views. screens/Agents.tsx hosts it.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { h, toast } from "@/starship";
import { useUI } from "@/store";
import "./css/base.css";
import "./css/feed.css";
import "./css/post.css";
import "./css/saved.css";
import "./css/files.css";
import "./css/graph.css";
import "./views/feed-media.js";
import "./views/post.js";
import "./views/feed.js";
import "./views/watchlist.js";
import "./views/files.js";
import "./views/graph.js";
import "./page.js";

const page = (window as any).NorthstarAgents;
const md = (text: string) => DOMPurify.sanitize(marked.parse(String(text || ""), { gfm: true, breaks: true, async: false }));

/** The page's element: always the same one, so it keeps its place. `onBuilt` gets the box for the agents built in Northstar. */
export const agentsPage = (onBuilt: (el: HTMLElement | null) => void): HTMLElement =>
  page.element({ h, toast, md, api: window.agents, onBuilt, openSettings: () => useUI.getState().setScreen("settings"), openLink: (url: string) => { void window.starship!.openExternal(url); } });
export const agentsThemeChanged = (): void => page.themeChanged();
