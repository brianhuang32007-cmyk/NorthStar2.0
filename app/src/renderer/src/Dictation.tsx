// Headless dictation recorder (#dictation, a hidden window). Main says start/stop; the recording goes back to main,
// which transcribes it and types the words where the user's cursor is. No UI: status is shown as notifications.
import { useEffect } from "react";

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export default function Dictation() {
  useEffect(() => {
    let rec: MediaRecorder | null = null;
    let chunks: Blob[] = [];
    const off = window.northstar?.onDictation(async (cmd) => {
      if (cmd === "start") {
        if (rec) return;
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
          rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
          chunks = [];
          rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
          rec.onstop = async () => {
            stream.getTracks().forEach((t) => t.stop());
            const type = rec?.mimeType || "audio/webm";
            rec = null;
            const blob = new Blob(chunks, { type });
            window.northstar?.dictationResult(blob.size ? { audio: toBase64(await blob.arrayBuffer()), mime: type.split(";")[0] } : { error: "No audio was recorded." });
          };
          rec.start(250);
        } catch (err) {
          rec = null;
          window.northstar?.dictationResult({ error: `Microphone unavailable: ${(err as Error).message}` });
        }
      } else if (rec && rec.state !== "inactive") rec.stop();
    });
    return () => { off?.(); };
  }, []);
  return null;
}
