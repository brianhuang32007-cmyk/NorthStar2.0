import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // Two files run as their own process: dashboard-mcp (the assistant's tools) and ai-engine (AI requests on any account).
    build: { rollupOptions: { input: { index: resolve("src/main/index.ts"), "dashboard-mcp": resolve("src/main/starship/dashboard-mcp.js"), "ai-engine": resolve("src/main/ai/engine.js") } } },
  },
  preload: { plugins: [externalizeDepsPlugin()] },
  renderer: {
    resolve: { alias: { "@": resolve("src/renderer/src"), "@contracts": resolve("../contracts") } },
    plugins: [react(), tailwindcss()],
  },
});
