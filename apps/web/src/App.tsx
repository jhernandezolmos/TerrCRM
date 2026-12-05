import { useEffect, useState } from "react";

/** Thin UI (milestone D): lists, record pages, approvals inbox, connected clients/tokens. */
export function App() {
  const [health, setHealth] = useState<string>("checking…");

  useEffect(() => {
    fetch("/healthz")
      .then((r) => r.json() as Promise<{ status: string }>)
      .then((b) => setHealth(b.status))
      .catch(() => setHealth("api unreachable"));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "48px auto", padding: "0 16px" }}>
      <h1>Terr</h1>
      <p>Agent-native CRM. Omy proposes, humans approve.</p>
      <p>
        API: <strong>{health}</strong>
      </p>
      <section>
        <h2>Approvals</h2>
        <p>No pending proposals yet (milestone C/D).</p>
      </section>
    </main>
  );
}
