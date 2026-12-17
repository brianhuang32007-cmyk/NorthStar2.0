// Draws the Northstar logo (white ring + four-point star) for every place macOS and Windows need it.
// Run:  npm run icons      (needs macOS for the .icns step)
//   resources/icon.png               1024 px app icon: Dock in dev, Windows tray and exe
//   resources/icon.icns              macOS app icon (Finder, Dock, packaged app)
//   resources/trayTemplate[@2x].png  menu bar mark: black + alpha, macOS tints it for light and dark bars
// The mark is the same 32-unit drawing as LogoMark in src/renderer/src/components/ui.tsx.
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("child_process");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("fs");
const { tmpdir } = require("os");
const { join } = require("path");

const OUT = join(__dirname, "../resources");

// Runs inside a Chromium page, so it can use conic gradients and blur. Returns a PNG data URL.
function draw(size, kind) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d");
  const star = (cx, cy, u) => { // u = pixels per logo unit
    const p = [[0, -7], [1.6, -1.6], [7, 0], [1.6, 1.6], [0, 7], [-1.6, 1.6], [-7, 0], [-1.6, -1.6]];
    g.beginPath(); p.forEach(([x, y], i) => g[i ? "lineTo" : "moveTo"](cx + x * u, cy + y * u)); g.closePath(); g.fill();
  };
  const ring = (cx, cy, u, width) => { g.lineWidth = width * u; g.beginPath(); g.arc(cx, cy, 13 * u, 0, Math.PI * 2); g.stroke(); };

  if (kind === "tray") {
    const u = size / 30; g.fillStyle = g.strokeStyle = "#000";
    ring(size / 2, size / 2, u, 2.6); star(size / 2, size / 2, u * 1.15);
    return c.toDataURL("image/png");
  }

  // Apple's macOS icon grid: an 824 px tile centered on a 1024 px canvas, 185 px continuous corners.
  const k = size / 1024, x0 = 100 * k, w = 824 * k, r = 185.4 * k, mid = size / 2;
  const tile = () => {
    const at = (cx, cy, sx, sy) => (a, b) => [cx + sx * a * r, cy + sy * b * r];
    const tl = at(x0, x0, 1, 1), tr = at(x0 + w, x0, -1, 1), br = at(x0 + w, x0 + w, -1, -1), bl = at(x0, x0 + w, 1, -1);
    const a = 1.528665, b = 1.088493, d = 0.868407, e = 0.631494, f = 0.074911, h = 0.372824, i = 0.16906;
    g.beginPath(); g.moveTo(...tl(a, 0)); g.lineTo(...tr(a, 0));
    g.bezierCurveTo(...tr(b, 0), ...tr(d, 0), ...tr(e, f)); g.bezierCurveTo(...tr(h, i), ...tr(i, h), ...tr(f, e)); g.bezierCurveTo(...tr(0, d), ...tr(0, b), ...tr(0, a));
    g.lineTo(...br(0, a)); g.bezierCurveTo(...br(0, b), ...br(0, d), ...br(f, e)); g.bezierCurveTo(...br(i, h), ...br(h, i), ...br(e, f)); g.bezierCurveTo(...br(d, 0), ...br(b, 0), ...br(a, 0));
    g.lineTo(...bl(a, 0)); g.bezierCurveTo(...bl(b, 0), ...bl(d, 0), ...bl(e, f)); g.bezierCurveTo(...bl(h, i), ...bl(i, h), ...bl(f, e)); g.bezierCurveTo(...bl(0, d), ...bl(0, b), ...bl(0, a));
    g.lineTo(...tl(0, a)); g.bezierCurveTo(...tl(0, b), ...tl(0, d), ...tl(f, e)); g.bezierCurveTo(...tl(i, h), ...tl(h, i), ...tl(e, f)); g.bezierCurveTo(...tl(d, 0), ...tl(b, 0), ...tl(a, 0));
    g.closePath();
  };
  g.save(); g.shadowColor = "rgba(0,0,0,.32)"; g.shadowBlur = 24 * k; g.shadowOffsetY = 10 * k;
  const fill = g.createLinearGradient(0, x0, 0, x0 + w); fill.addColorStop(0, "#1E1E25"); fill.addColorStop(1, "#08080A");
  g.fillStyle = fill; tile(); g.fill(); g.restore();

  g.save(); tile(); g.clip();
  const small = size <= 64, u = (small ? 23 : 21) * k;
  // The logo's rainbow glow, following the ring.
  const glow = g.createConicGradient((200 - 90) * Math.PI / 180, mid, mid);
  ["#FF8A3D", "#FF3DA5", "#8B5CF6", "#3B82F6", "#FF8A3D"].forEach((col, n) => glow.addColorStop(n / 4, col));
  g.strokeStyle = glow;
  g.filter = `blur(${46 * k}px)`; g.globalAlpha = 0.95; ring(mid, mid, u, 6);
  g.filter = `blur(${16 * k}px)`; g.globalAlpha = 0.6; ring(mid, mid, u, 3);
  g.filter = "none"; g.globalAlpha = 1;
  g.fillStyle = g.strokeStyle = "#fff";
  ring(mid, mid, u, small ? 2.8 : 2); star(mid, mid, u * (small ? 1.25 : 1.1));
  // Hairline so the dark tile keeps its edge on a dark Dock.
  tile(); g.lineWidth = 4 * k; g.strokeStyle = "rgba(255,255,255,.14)"; g.stroke();
  g.restore();
  return c.toDataURL("image/png");
}

app.dock?.hide();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL("about:blank");
  const png = async (size, kind = "app") =>
    Buffer.from((await w.webContents.executeJavaScript(`(${draw})(${size}, ${JSON.stringify(kind)})`)).split(",")[1], "base64");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "icon.png"), await png(1024));
  writeFileSync(join(OUT, "trayTemplate.png"), await png(18, "tray"));
  writeFileSync(join(OUT, "trayTemplate@2x.png"), await png(36, "tray"));
  if (process.platform === "darwin") {
    const tmp = mkdtempSync(join(tmpdir(), "northstar-icons-")), set = join(tmp, "icon.iconset");
    mkdirSync(set);
    for (const s of [16, 32, 128, 256, 512]) {
      writeFileSync(join(set, `icon_${s}x${s}.png`), await png(s));
      writeFileSync(join(set, `icon_${s}x${s}@2x.png`), await png(s * 2));
    }
    execFileSync("iconutil", ["-c", "icns", set, "-o", join(OUT, "icon.icns")]);
    rmSync(tmp, { recursive: true, force: true });
  }
  app.quit();
}).catch((err) => { console.error(err); app.exit(1); });
