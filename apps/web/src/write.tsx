import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, command, describeError } from "./api.js";
import type { Row } from "./pages/record-data.js";

export function useWrite() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [failure,setFailure] = useState<unknown>();
  async function save(name: string, input: object, done?: (row: Row) => void) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    setMessage("");
    try {
      const result = await command<Row>(name,input);
      if (result.status === "pending_approval") setMessage("Submitted for approval. The record hasn’t changed yet.");
      else {
        done?.(result.result);
        await client.invalidateQueries({ predicate: q => !["me","session"].includes(String(q.queryKey[0])) });
      }
    } catch (e) { setFailure(e); }
    finally { setBusy(false); }
  }
  const feedback = failure ? <p role="alert">{describeError(failure)} {failure instanceof ApiError && failure.kind === "conflict" &&
    <button className="quiet" onClick={() => window.location.reload()} type="button">Reload latest</button>}</p> :
    message ? <p role="status">{message}</p> : null;
  return { busy, save, feedback };
}
