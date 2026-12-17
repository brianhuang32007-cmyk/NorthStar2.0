// Local store server for development: http://127.0.0.1:7710 (data in .data/store.json unless DATABASE_URL is set).
import http from "node:http";
import { handle } from "./src/app.js";

const port = Number(process.env.STORE_PORT ?? 7710);
http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method, headers: req.headers as Record<string, string>,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
  });
  const out = await handle(request);
  res.writeHead(out.status, Object.fromEntries(out.headers));
  res.end(Buffer.from(await out.arrayBuffer()));
}).listen(port, "127.0.0.1", () => console.log(`Northstar store on http://127.0.0.1:${port}`));
