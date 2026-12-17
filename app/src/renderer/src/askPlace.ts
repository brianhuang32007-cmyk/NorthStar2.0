// Where the chat box goes, and how big it is: under the logo (or above it when there is no room), or where the person put it.
import type { Rect } from "./components/WindowHandles";

export type AskMode = "chat" | "view";
export interface AskBox { pin?: { x: number; y: number }; chat?: { width: number; height?: number }; view?: { width: number; height: number } }
/** From the main process, in screen coordinates: the display's work area, the logo, the window the person is using, and what
 *  they chose by hand. `glide`: they switched to another window, so move there smoothly. */
export interface AskPlace { area: Rect; anchor: Rect; over: Rect; box: AskBox; glide?: boolean }

export const BAR = 74;                                                       // the bar with the text field
const WIDTH = { chat: 560, view: 1060 }, MAX = { chat: 600, view: 690 };     // chat: as tall as its content, up to this
const LEAST = { chat: { width: 400, height: 190 }, view: { width: 780, height: 440 } };

/** The box inside the window, which covers `area`. `content` is the height the chat needs under the bar: 0 is only the bar. */
export function placeBox({ area, anchor, over, box }: AskPlace, mode: AskMode, content: number): Rect {
  const size = box[mode], right = area.width - 8, bottom = area.height - 8;
  const pin = box.pin && { x: box.pin.x - area.x, y: box.pin.y - area.y };
  const top = anchor.y - area.y, middle = pin ? pin.x : anchor.x - area.x + anchor.width / 2;
  const natural = mode === "view" ? BAR + Math.min(586, area.height - 120) : Math.min(MAX.chat, BAR + content);
  const width = Math.min(size?.width ?? WIDTH[mode], area.width - 16), height = Math.min((mode === "chat" && !content ? undefined : size?.height) ?? natural, area.height - 16);
  let x = middle - width / 2;
  // On the window being used: inside it when it fits, else over the middle of it. Not when the logo was dragged off that window.
  const left = over.x - area.x, edge = left + over.width;
  if (!pin && middle > left && middle < edge) x = width + 16 <= over.width ? Math.max(left + 8, Math.min(x, edge - 8 - width)) : (left + edge - width) / 2;
  let y = pin ? pin.y : top + anchor.height - 6;
  if (!pin && y + 420 > bottom) y = top - height + 6;                        // above the logo, growing upwards
  return { x: Math.round(Math.max(8, Math.min(x, right - width))), y: Math.round(Math.max(8, Math.min(y, bottom - height))), width: Math.round(width), height: Math.round(height) };
}

/** The box after a drag: moved, or resized from `edge`. At its smallest, the edge that is not held stays where it is.
 *  `bare`: only the bar is showing, so only its width changes and the chat keeps the height it had. */
export function moveBox(box: AskBox, mode: AskMode, now: Rect, r: Rect, edge: string, bare = false): AskBox {
  if (!edge) return { ...box, pin: { x: r.x + r.width / 2, y: r.y } };
  const width = Math.max(LEAST[mode].width, r.width), height = bare ? now.height : Math.max(LEAST[mode].height, r.height);
  const x = r.x === now.x ? r.x : now.x + now.width - width, y = bare || r.y === now.y ? now.y : now.y + now.height - height;
  return { ...box, pin: { x: x + width / 2, y }, [mode]: { width: Math.round(width), height: bare ? box.chat?.height : Math.round(height) } } as AskBox;
}
