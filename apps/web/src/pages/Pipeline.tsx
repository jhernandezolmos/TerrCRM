import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { read } from "../api.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { useAccess } from "../session.js";
import { allowedAction, titleOf, type List, type Row } from "./record-data.js";

interface Stage { id:string; display_label:string; kind:string }
interface Pipeline { id:string; display_label:string; is_default:boolean; stages:Stage[] }
export function usePipelines() {
  return useQuery({ queryKey:["pipelines"], queryFn: () => read<{ items:Pipeline[] }>("pipeline.list") });
}

function StageMenu({ deal, pipeline }: { deal:Row; pipeline:Pipeline }) {
  const [stage,setStage] = useState(String(deal.stage_id));
  const { busy,save,feedback } = useWrite();
  const access=useAccess();
  if(access.state!=="ready"||!allowedAction(access.me.permissions,"deal","update")||!deal.stage_id)return null;
  const lost = pipeline.stages.find(s => s.id===stage)?.kind==="lost";
  return <form className="stack" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void save("deal.change_stage",{id:deal.id,version:deal.version,stage_id:stage,lost_reason:data.get("reason") || undefined});
  }}>
    <select aria-label={"Stage for "+titleOf(deal)} value={stage} onChange={e => setStage(e.target.value)}>
      {pipeline.stages.map(s => <option key={s.id} value={s.id}>{s.display_label}</option>)}
    </select>
    {stage!==deal.stage_id && <>
      {lost && <label>Reason lost<input name="reason" required maxLength={200} /></label>}
      <button className="button" disabled={busy}>Move deal</button>
    </>}
    {feedback}
  </form>;
}

export function StageHistory({ deal }: {deal:Row}) {
  const pipelines = usePipelines();
  const history = useQuery({ queryKey:["history",deal.id], queryFn: () => read<List>("deal.stage_history",{id:deal.id}) });
  const pipeline = pipelines.data?.items.find(p => p.id===deal.pipeline_id);
  return <section className="panel stack"><h2>Stage history</h2>
    {pipeline && <StageMenu key={deal.version} deal={deal} pipeline={pipeline} />}
    {history.isError ? <ErrorState error={history.error}/> : history.data?.items.map((h,i) => <p key={i}>
      {pipeline?.stages.find(s => s.id===h.to_stage_id)?.display_label ?? "Former stage"} · {new Date(String(h.changed_at)).toLocaleString()}
    </p>)}
  </section>;
}

function Column({ stage,pipeline }: { stage:Stage; pipeline:Pipeline }) {
  const [after,setAfter] = useState<string>();
  const result = useQuery({queryKey:["column",stage.id,after], queryFn: () => read<List>("deal.list",{ stage_id:stage.id,after,limit:25 })});
  return <section className="stack"><h2>{stage.display_label}</h2>
    {result.isError ? <ErrorState error={result.error}/> : result.isPending ? <Loading/> : <>
      {!result.data.items.length && <p>No deals</p>}
      {result.data.items.map(d => <article key={d.id} className="panel stack">
        <Link to={"/deals/"+d.id+"?board="+pipeline.id}>{titleOf(d)}</Link>
        <p>{[d.amount,d.currency].filter(v => v!=null).join(" ")}</p>
        <StageMenu key={d.version} deal={d} pipeline={pipeline} />
      </article>)}
      {result.data.next && <button className="quiet" onClick={() => setAfter(result.data.next ?? undefined)}>Next deals</button>}
      {after && <button className="quiet" onClick={() => setAfter(undefined)}>First deals</button>}
    </>}
  </section>;
}

export function Board() {
  const pipelines = usePipelines();
  const [params,set] = useSearchParams();
  if (pipelines.isError) return <ErrorState error={pipelines.error}/>;
  if (pipelines.isPending) return <Loading/>;
  const items = pipelines.data.items;
  const pipeline = items.find(p => p.id===params.get("board")) ?? items.find(p => p.is_default) ?? items[0];
  return <section className="stack record-list"><div className="toolbar"><h1>Pipeline</h1><Link className="quiet" to="/deals">List view</Link>
    {pipeline && <select aria-label="Pipeline" value={pipeline.id} onChange={e => set({board:e.target.value})}>
      {items.map(p => <option key={p.id} value={p.id}>{p.display_label}</option>)}
    </select>}</div>
    {!pipeline?.stages.length ? <EmptyState title="No active stages"><p>Ask an administrator to configure a pipeline.</p></EmptyState> :
      <div className="board">{pipeline.stages.map(stage => <Column key={stage.id} stage={stage} pipeline={pipeline}/>)}</div>}
  </section>;
}

export function NewDealPipeline({fixed}:{fixed:string|null}) {
  const pipelines=usePipelines();
  if(pipelines.isError)return <ErrorState error={pipelines.error}/>;
  if(pipelines.isPending)return <Loading/>;
  return <label>Pipeline<select aria-label="Pipeline" key={fixed??"automatic"} name="pipeline_id" defaultValue={fixed??""} disabled={!!fixed}>
    <option value="">Record type or workspace default</option>
    {pipelines.data.items.map(p=><option key={p.id} value={p.id} disabled={!p.stages.some(s=>s.kind==="open")}>{p.display_label}</option>)}
  </select>{fixed&&<small>Selected by the record type.</small>}</label>;
}
