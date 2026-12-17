// The profile picture: cropped to a square, made small, and kept on this computer like the name is.
import { create } from "zustand";

const KEY = "ns.avatar", SIZE = 256;
const read = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };

export const useAvatar = create<{ picture: string; choose: (file: File) => Promise<void>; remove: () => void }>(set => ({
  picture: read(),
  choose: async file => {
    if (file.size > 25 * 1024 * 1024) throw new Error("That picture is too large. Choose one under 25 MB.");
    const image = await createImageBitmap(file).catch(() => { throw new Error("That file could not be read as a picture. Try a JPG or PNG."); });
    const side = Math.min(image.width, image.height), canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, SIZE, SIZE); // behind see-through pictures
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    image.close();
    const picture = canvas.toDataURL("image/jpeg", 0.88);
    localStorage.setItem(KEY, picture);
    set({ picture });
  },
  remove: () => { localStorage.removeItem(KEY); set({ picture: "" }); },
}));
window.addEventListener("storage", e => { if (e.key === KEY) useAvatar.setState({ picture: read() }); });
