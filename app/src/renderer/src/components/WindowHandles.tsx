// Moving and resizing the chat box by hand. The box is drawn inside a see-through window that covers the screen, so this only
// follows the pointer and reports where the box goes (Ask.tsx sets `handles`).
import type { PointerEvent } from "react";

export interface Rect { x: number; y: number; width: number; height: number }
/** Screen coordinates. `at` is the pointer: it can be on another display. */
export const handles: { rect: () => Rect; move: (r: Rect, edge: string, at: { x: number; y: number }) => void; done: () => void } = { rect: () => ({ x: 0, y: 0, width: 0, height: 0 }), move: () => {}, done: () => {} };

/** Follow the pointer from here until it is released. `edge` is where the box is held: "" moves it, "se" resizes from the corner. */
function follow(e: PointerEvent, edge: string) {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement;
  const x = e.screenX, y = e.screenY, from = handles.rect();
  let moved = false;
  const move = (m: globalThis.PointerEvent) => {
    const dx = m.screenX - x, dy = m.screenY - y;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    moved = true;
    const r = { ...from };
    if (!edge) { r.x += dx; r.y += dy; }
    if (edge.includes("e")) r.width += dx;
    if (edge.includes("s")) r.height += dy;
    if (edge.includes("w")) { r.x += dx; r.width -= dx; }
    if (edge.includes("n")) { r.y += dy; r.height -= dy; }
    handles.move(r, edge, { x: m.screenX, y: m.screenY });
  };
  const stop = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", stop); el.removeEventListener("pointercancel", stop); if (moved) handles.done(); };
  try { el.setPointerCapture(e.pointerId); } catch { /* released already */ }
  el.addEventListener("pointermove", move); el.addEventListener("pointerup", stop); el.addEventListener("pointercancel", stop);
}

/** For a bar that moves the box: everything in it except its controls. */
export const moveBy = { onPointerDown: (e: PointerEvent) => { if (!(e.target as Element).closest("input, button, a")) follow(e, ""); } };

const EDGES: [string, string][] = [
  ["n", "inset-x-4 top-0 h-[5px] cursor-ns-resize"], ["s", "inset-x-4 bottom-0 h-[6px] cursor-ns-resize"],
  ["w", "inset-y-4 left-0 w-[6px] cursor-ew-resize"], ["e", "inset-y-4 right-0 w-[6px] cursor-ew-resize"],
  ["nw", "top-0 left-0 h-4 w-4 cursor-nwse-resize"], ["ne", "top-0 right-0 h-4 w-4 cursor-nesw-resize"],
  ["sw", "bottom-0 left-0 h-4 w-4 cursor-nesw-resize"], ["se", "right-0 bottom-0 h-5 w-5 cursor-nwse-resize"],
];
export function ResizeEdges() {
  return <>{EDGES.map(([edge, cls]) => <div key={edge} data-edge={edge} aria-hidden onPointerDown={e => follow(e, edge)} className={`absolute z-50 touch-none ${cls}`} />)}</>;
}
