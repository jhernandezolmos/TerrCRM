import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, command, describeError } from "./api.js";
import type { Row } from "./pages/record-data.js";

// Keep the command rate available for actual work. A note, for example,
// cannot change the schema, the account, its shares or its task list.
function affects(commandName: string, key: string) {
  const [object, action] = commandName.split(".");
  if (key==="global-search"||key==="work-item"||key==="work-links") return true;
  if (object==="call") return (action==="follow_up" ? ["call","task","reminders","home-tasks","agenda"] : ["activity","agenda","call-status"]).includes(key);
  if (key==="call"||key==="call-status") return ["activity","task","access","member","field","proposal"].includes(object??"");
  if (object==="attachment") return key==="attachments";
  if (key==="attachments"&&["share","unshare","update","remove"].includes(action??""))return true;
  if (object==="presentation") return key==="presentation-templates";
  if (object==="page") return ["pages","page-detail","slots"].includes(key);
  if (object==="app_connection") return key==="app-connections";
  if (object==="ai_connection") return key==="ai-connection"||key==="ai-status";
  if (object==="dashboard") return key==="dashboard";
  if (key==="reports"||key==="report-fields") return true;
  if (action === "share" || action === "unshare") return key === "sharing";
  if (object === "task") return ["task","reminders","home-tasks","agenda","reports"].includes(key);
  if (object === "activity") return ["activity","agenda","reports"].includes(key);
  if (object === "ai_policy" || object === "ai_exclusion") return ["policy","exclusion"].includes(key);
  if (object === "import") return key.startsWith("import-");
  if (object === "view") return key==="views";
  if (object === "layout") return key==="layout";
  if (object === "access") return key !== "session";
  if (object === "member") return ["members","sharing","me","picker"].includes(key);
  if (object === "pipeline") return ["pipelines","column","history","record-types"].includes(key);
  if (object === "record_type") return ["record-types","description"].includes(key);
  if (object === "object" || object === "field") return ["objects","record-objects","description","admin-fields"].includes(key);
  if (object === "tenant") return ["workspace-settings","settings","description","pipelines","objects","record-objects","admin-fields"].includes(key);
  if (object === "mcp_token" || object === "oauth_grant") return key === "connections";
  if (object === "proposal") return key !== "session";
  return ["records","detail","related","picker","column","history","duplicate-groups","reports"].includes(key);
}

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
        // A form reopened immediately after a save must use the new values and version.
        await client.invalidateQueries({ predicate: q => affects(name,String(q.queryKey[0])) });
        done?.(result.result);
      }
    } catch (e) { setFailure(e); }
    finally { setBusy(false); }
  }
  const feedback = failure ? <p role="alert">{describeError(failure)} {failure instanceof ApiError && failure.kind === "conflict" &&
    <button className="quiet" onClick={() => window.location.reload()} type="button">Reload latest</button>}</p> :
    message ? <p role="status">{message}</p> : null;
  return { busy, save, feedback, failure };
}
