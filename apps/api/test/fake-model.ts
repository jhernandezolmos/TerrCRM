/** A stand-in for a workspace's own model (D48). Listens on loopback only. */
import { createServer, type IncomingMessage } from "node:http";

export interface FakeModel { origin: string; requests: { path: string; auth: string | undefined; body: { model: string; max_tokens: number; messages: { role: string; content: string }[] } }[]; answer: (body: string) => { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number }; close(): Promise<void> }
export const says = (content: string, usage: object | null = { prompt_tokens: 100, completion_tokens: 20 }) =>
  ({ status: 200, body: { choices: [{ message: { content }, finish_reason: "stop" }], ...(usage ? { usage } : {}) } });
const text = async (req: IncomingMessage) => { let s = ""; for await (const c of req) s += c; return s; };

export async function fakeModel(): Promise<FakeModel> {
  const server = createServer((req, res) => {
    void text(req).then(async (raw) => {
      fake.requests.push({ path: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(raw) });
      const out = fake.answer(raw);
      if (out.delayMs) await new Promise((r) => setTimeout(r, out.delayMs));
      res.writeHead(out.status, { "content-type": "application/json", ...out.headers }).end(out.body === undefined ? "" : JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const fake: FakeModel = { origin: `http://127.0.0.1:${address.port}`, requests: [], answer: () => says("OK"), close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
  return fake;
}
