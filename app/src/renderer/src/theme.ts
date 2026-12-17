// Light or dark, chosen with the sun / moon button in the top right corner. Remembered on this computer and shared by
// the main window and the chat box. The notch and the floating logo stay dark: they sit on the camera housing and the desktop.
import { create } from "zustand";

export type Theme = "dark" | "light";
const KEY = "ns.theme";
const read = (): Theme => { try { return localStorage.getItem(KEY) === "light" ? "light" : "dark"; } catch { return "dark"; } };

export const useTheme = create<{ theme: Theme; toggle: () => void }>((set, get) => ({
  theme: read(),
  toggle: () => {
    const theme: Theme = get().theme === "light" ? "dark" : "light";
    try { localStorage.setItem(KEY, theme); } catch { /* not remembered */ }
    set({ theme });
  },
}));
// Switched in another Northstar window.
window.addEventListener("storage", (e) => { if (e.key === KEY) useTheme.setState({ theme: read() }); });

export const showTheme = (theme: Theme) => { document.documentElement.classList.toggle("light", theme === "light"); };
