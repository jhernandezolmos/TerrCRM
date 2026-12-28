/** A stand-in for a customer's other system (D50). Listens on loopback only. */
import { createServer, type IncomingHttpHeaders } from "node:http";

export interface FakeService { origin: string; requests: { method: string; url: string; headers: IncomingHttpHeaders }[]; answer: () => { status: number; body: string; headers?: Record<string, string> }; close(): Promise<void> }
export async function fakeService(): Promise<FakeService> {
  const server = createServer((req, res) => {
    fake.requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    const out = fake.answer();
    res.writeHead(out.status, { "content-type": "application/json", ...out.headers }).end(out.body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const fake: FakeService = { origin: `http://127.0.0.1:${address.port}`, requests: [], answer: () => ({ status: 200, body: JSON.stringify({ orders: [{ number: "A-1", state: "Shipped <script>alert(1)</script>" }] }) }),
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
  return fake;
}
