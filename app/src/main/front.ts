// Which window the person is using, on a Mac, so the logo and the chat box can sit on it and move along (index.ts, `follow`).
// Only its place and size are read, never its title or what is in it, so this needs no permission.
import { spawn, type ChildProcess } from "child_process";

export interface Rect { x: number; y: number; width: number; height: number }

// Prints "x y width height" of the front window once it rests (not on every step of a drag), "none" for the bare desktop and
// "own" while it is Northstar's. Small windows (dialogs, pickers) do not count. The list leaks a little memory each time it is
// read, so the script ends after a quarter of an hour and is started again.
const SCRIPT = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation'); ObjC.import('unistd');
function run(argv) {
  const own = Number(argv[0]), out = $.NSFileHandle.fileHandleWithStandardOutput;
  let said = '', last = '';
  for (let n = 0; n < 4500; n++) {
    const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0));
    let now = 'none';
    for (let i = 0; i < list.count; i++) {
      const w = list.objectAtIndex(i), g = (k) => ObjC.unwrap(w.objectForKey(k));
      if (g('kCGWindowLayer') !== 0 || !g('kCGWindowAlpha')) continue;
      const b = w.objectForKey('kCGWindowBounds'), v = (k) => Math.round(ObjC.unwrap(b.objectForKey(k)));
      if (v('Width') < 360 || v('Height') < 240) continue;
      now = g('kCGWindowOwnerPID') === own ? 'own' : [v('X'), v('Y'), v('Width'), v('Height')].join(' ');
      break;
    }
    if (now === last && now !== said) { said = now; out.writeData($(now + '\\n').dataUsingEncoding(4)); }
    last = now;
    if ($.getppid() === 1) return;
    $.usleep(200000);
  }
}`;

/** `moved` gets the window in use, or null for the bare desktop. Not called for Northstar's own windows, nor twice for the same place. */
export function watchFront(moved: (w: Rect | null) => void): () => void {
  let child: ChildProcess | null = null, again: NodeJS.Timeout | null = null, stopped = false, before = "";
  const start = () => {
    child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", SCRIPT, String(process.pid)], { stdio: ["ignore", "pipe", "ignore"] });
    let rest = "";
    child.stdout?.on("data", (d) => {
      const lines = (rest + d).split("\n"); rest = lines.pop() ?? "";
      const now = lines.at(-1);
      if (!now || now === "own" || now === before) return;
      before = now;
      const [x, y, width, height] = now.split(" ").map(Number);
      moved(now === "none" ? null : { x, y, width, height });
    });
    child.on("error", () => { /* no osascript: the logo stays where it is */ });
    child.on("close", () => { if (!stopped) again = setTimeout(start, 2000); });
  };
  start();
  return () => { stopped = true; if (again) clearTimeout(again); child?.kill(); };
}
