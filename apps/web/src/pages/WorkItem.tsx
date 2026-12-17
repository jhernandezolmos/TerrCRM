import { useQuery } from "@tanstack/react-query";
import { Link,useParams } from "react-router";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { Properties } from "./Record.js";
import { useLayout } from "./Layouts.js";
import { RecordExclusion } from "./AdminPolicy.js";
import { ReferenceValue } from "./Lookup.js";
import { labelOf,type Row } from "./record-data.js";

export function WorkItem({kind}:{kind:"task"|"activity"}){
  const {id}=useParams();
  const result=useQuery({queryKey:["work-item",kind,id],queryFn:()=>read<Row>(kind+".get",{id})});
  const links=useQuery({queryKey:["work-links",kind,id],queryFn:()=>read<{items:{object_type:string;record_id:string}[]}>(kind+".links",{id}),enabled:!!result.data});
  const {save,busy,feedback}=useWrite();
  const layout=useLayout(kind,String(result.data?.record_type_id??""),!!result.data);
  if(result.isError)return <ErrorState error={result.error}/>;
  if(result.isPending||layout.isPending)return <Loading/>;
  const row=result.data;
  return <section className="stack">
    <Link to="/">← Home</Link>
    <div className="toolbar"><h1>{String(row.subject||row.type||labelOf(kind))}</h1>
      {kind==="task" && row.status!=null && <form className="toolbar" onSubmit={e=>{
        e.preventDefault();
        void save("task.set_status",{id,version:row.version,status:new FormData(e.currentTarget).get("status")});
      }}><label>Status<select name="status" key={row.version} defaultValue={String(row.status)}>
        {["open","in_progress","done","cancelled"].map(s=><option key={s} value={s}>{labelOf(s)}</option>)}
      </select></label><button className="button" disabled={busy}>Update status</button></form>}
    </div>
    {feedback}
    <article className="panel stack"><h2>Properties</h2>
      <Properties row={row} object={kind} sections={layout.data?.layout?.sections}/>
    </article>
    {(!layout.data?.layout||layout.data.layout.panels.includes("related"))&&<section className="panel stack">
      <h2>Related records</h2>
      {links.isError?<ErrorState error={links.error}/>:links.isPending?<Loading/>:links.data.items.length?
        links.data.items.map(r=><ReferenceValue key={r.record_id} object={r.object_type} id={r.record_id}/>):<p>No linked records.</p>}
    </section>}
    <RecordExclusion object={kind} id={row.id}/>
  </section>;
}
