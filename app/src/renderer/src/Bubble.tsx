// Floating desktop logo (the Northstar mark), always on top. Click it to open the chat box.
// Pops in on launch, glows and breathes while idle, squishes on press, springs on release.
// Drag to move. Click to open/close Northstar. Right-click to hand off a task.
import { useEffect, useRef, useState } from "react";
import { motion, useAnimationControls } from "framer-motion";

const SWIRL = "conic-gradient(from 0deg, #FF8A3D, #FF3DA5, #8B5CF6, #3B82F6, #22D3EE, #FF8A3D)";

export default function Bubble() {
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState(false);
  const press = useAnimationControls();
  const drag = useRef<{ offX: number; offY: number; sx: number; sy: number; moved: boolean } | null>(null);

  useEffect(() => {
    for (const el of [document.documentElement, document.body, document.getElementById("root")!]) {
      el.style.background = "transparent"; el.style.overflow = "hidden"; el.style.margin = "0";
    }
    // Pop in on launch: scale up from nothing with a soft overshoot.
    press.set({ scale: 0, opacity: 0, rotate: -40 });
    press.start({ scale: 1, opacity: 1, rotate: 0, transition: { type: "spring", stiffness: 260, damping: 16, mass: 0.9, delay: 0.15 } });
  }, []);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { offX: e.clientX, offY: e.clientY, sx: e.screenX, sy: e.screenY, moved: false };
    press.start({ scale: 0.86, transition: { type: "spring", stiffness: 600, damping: 30 } });
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (!d.moved && Math.hypot(e.screenX - d.sx, e.screenY - d.sy) > 4) {
      d.moved = true; setDragging(true);
      press.start({ scale: 1.08, transition: { type: "spring", stiffness: 500, damping: 26 } });
    }
    if (d.moved) window.northstar?.bubbleMove(e.screenX - d.offX, e.screenY - d.offY);
  };
  const onUp = () => {
    const d = drag.current; drag.current = null; setDragging(false);
    // Release: spring back past 1 then settle (the "pop").
    press.start({ scale: [null, 1.12, 1], transition: { duration: 0.42, times: [0, 0.45, 1], ease: [0.22, 1, 0.36, 1] } });
    if (d && !d.moved) window.northstar?.bubbleClick();
  };

  return (
    // The glow is wider than this small window, which would cut it off in a visible square. The mask fades it out in a circle first.
    <div style={{ position: "fixed", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", background: "transparent",
      maskImage: "radial-gradient(circle closest-side, #000 70%, transparent 97%)" }}>
      <motion.div animate={press} style={{ width: 48, height: 48, position: "relative" }}>
        {/* Idle breathing + gentle float */}
        <motion.div
          animate={{ scale: hover && !dragging ? 1.07 : [1, 1.045, 1], y: dragging ? 0 : [0, -1.5, 0] }}
          transition={hover && !dragging ? { type: "spring", stiffness: 300, damping: 20 } : { duration: 3.6, repeat: Infinity, ease: "easeInOut" }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
          onHoverStart={() => setHover(true)} onHoverEnd={() => setHover(false)}
          onContextMenu={(e) => { e.preventDefault(); window.northstar?.bubbleCommand(); }}
          title="Northstar: click to open · drag to move · right-click to hand off a task"
          style={{ position: "absolute", inset: 0, borderRadius: "50%", userSelect: "none", cursor: dragging ? "grabbing" : "pointer" }}>
          {/* Rainbow glow behind the mark (the header logo's glow, slowly turning) */}
          <motion.div
            animate={{ rotate: 360, opacity: hover ? 0.95 : 0.7 }}
            transition={{ rotate: { duration: hover ? 4 : 10, repeat: Infinity, ease: "linear" }, opacity: { duration: 0.22 } }}
            style={{ position: "absolute", inset: -3, borderRadius: "50%", background: SWIRL, filter: "blur(9px)" }}
          />
          {/* Dark disc so the white mark always reads, on any wallpaper */}
          <div style={{ position: "absolute", inset: 3, borderRadius: "50%", background: "radial-gradient(circle at 50% 45%, #1a1a20 0%, #0B0B0D 75%)" }} />
          {/* The Northstar logo mark: white ring + four-point star */}
          <svg viewBox="0 0 32 32" width="48" height="48" style={{ position: "absolute", inset: 0 }}>
            <circle cx="16" cy="16" r="12.5" fill="none" stroke="white" strokeWidth="1.8" />
            <motion.path
              d="M16 8.5 L17.7 14.3 L23.5 16 L17.7 17.7 L16 23.5 L14.3 17.7 L8.5 16 L14.3 14.3 Z" fill="white"
              animate={{ scale: hover ? 1.12 : [1, 1.06, 1] }} style={{ originX: "50%", originY: "50%" }}
              transition={hover ? { type: "spring", stiffness: 300, damping: 18 } : { duration: 3.6, repeat: Infinity, ease: "easeInOut" }}
            />
          </svg>
        </motion.div>
      </motion.div>
    </div>
  );
}
