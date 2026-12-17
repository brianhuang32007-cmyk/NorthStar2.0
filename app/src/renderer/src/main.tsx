import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import Bubble from "./Bubble";
import { AskRoot } from "./Ask";
import Notch from "./Notch";
import Dictation from "./Dictation";
import "./styles.css";
import "./components/dropdown";

const isBubble = window.location.hash === "#bubble";
const isAsk = window.location.hash === "#ask";
const isNotch = window.location.hash === "#notch";
const isDictation = window.location.hash === "#dictation";

if (isNotch) {
  for (const el of [document.documentElement, document.body]) {
    el.style.background = "transparent";
    el.style.overflow = "hidden";
  }
}

// In Electron both windows are transparent; the app draws its own rounded black surface so it can zoom from the orb.
if ((window as any).northstar) {
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
}

createRoot(document.getElementById("root")!).render(<StrictMode>{isDictation ? <Dictation /> : isNotch ? <Notch /> : isBubble ? <Bubble /> : isAsk ? <AskRoot app={<App />} /> : <App />}</StrictMode>);
