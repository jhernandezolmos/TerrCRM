import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";

interface Options {
  targets:{id:string; kind:string; name:string}[];
  shares:{grantee_id:string; grantee_type:string; access:string; expires_at:string|null}[];
  edit:boolean;
}
export function Share({kind,object,recordId}:{kind:string;object:string|undefined;recordId:string}) {
  const [open,setOpen] = useState(false);
  const {save,busy,feedback} = useWrite();
  const result = useQuery({queryKey:["sharing",kind,object,recordId],enabled:open,
    queryFn:()=>read<Options>(kind+".sharing",{object,recordId})});
  const data = result.data;
  return <section className="stack access-control">
    <button className="quiet" aria-expanded={open} onClick={()=>setOpen(!open)}>Share record</button>
    {open && (result.isError ? <ErrorState error={result.error}/> : !data ? <Loading/> : <>
      <form className="stack share-form" onSubmit={e=>{
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        const [granteeType,granteeId] = String(values.get("target")).split(":");
        void save(kind+".share",{object,recordId,granteeType,granteeId,access:values.get("access"),
          expiresAt:values.get("expiry") ? new Date(String(values.get("expiry"))).toISOString() : undefined});
      }}>
        <label>Person or team<select name="target" required><option value="">Select recipient</option>
          {data.targets.map(t=><option key={t.kind+t.id} value={t.kind+":"+t.id}>{t.name} · {t.kind} · {t.id.slice(-6)}</option>)}
        </select></label>
        <label>Access<select name="access"><option>read</option>{data.edit && <option>edit</option>}</select></label>
        <label>Expires (optional)<input type="datetime-local" name="expiry"/></label>
        <button className="button" disabled={busy}>Grant access</button>
      </form>
      {feedback}
      {data.shares.map(s=><div className="grant-row" key={s.grantee_type+s.grantee_id}>
        {data.targets.find(t=>t.id===s.grantee_id && t.kind===s.grantee_type)?.name ?? s.grantee_id} · {s.access}
        {s.expires_at && " · "+new Date(s.expires_at).toLocaleString()}
        <button className="quiet" disabled={busy} onClick={()=>void save(kind+".unshare",{object,recordId,granteeType:s.grantee_type,granteeId:s.grantee_id})}>Revoke</button>
      </div>)}
    </>)}
  </section>;
}
