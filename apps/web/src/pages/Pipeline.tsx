import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { read } from "../api.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { useAccess } from "../session.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { allowedAction, formatAmount, titleOf, type List, type Row } from "./record-data.js";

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

interface StageTotal {
  stage_id: string;
  records: number;
  currency?: string | null;
  measured?: number;
  total?: string | null;
}
interface Totals { amounts: boolean; items: StageTotal[] }

function StageSummary({ stage, groups, compact }: { stage: Stage; groups: StageTotal[]; compact: boolean }) {
  const Heading = compact ? "h3" : "h2";
  const count = groups.reduce((sum, group) => sum + group.records, 0);
  const missing = groups.reduce((sum, group) => sum + (group.measured == null ? 0 : group.records - group.measured), 0);
  return <header className="stage-summary">
    <div><Heading>{stage.display_label}</Heading><span>{count.toLocaleString()} {count === 1 ? "deal" : "deals"}</span></div>
    {groups.map(group => group.total != null && group.currency &&
      <strong key={group.currency}>{formatAmount(group.total, group.currency)}</strong>)}
    {missing > 0 && <small>{missing.toLocaleString()} without an amount</small>}
  </header>;
}

function Cards({ stage, pipeline, amounts }: { stage: Stage; pipeline: Pipeline; amounts: boolean }) {
  const [after, setAfter] = useState<string>();
  const result = useQuery({ queryKey: ["column", stage.id, after],
    queryFn: () => read<List>("deal.list", { stage_id: stage.id, after, limit: 25 }) });
  if (result.isError) return <ErrorState error={result.error}/>;
  if (result.isPending) return <Loading/>;
  return <>
    {result.data.items.map(d => <article key={d.id} className="panel stack deal-card">
      <Link to={"/deals/" + d.id + "?board=" + pipeline.id}>{titleOf(d)}</Link>
      {amounts && d.amount != null && d.currency != null && <p>{formatAmount(String(d.amount), String(d.currency))}</p>}
      <StageMenu key={d.version} deal={d} pipeline={pipeline}/>
    </article>)}
    {result.data.next && <button className="quiet" onClick={() => setAfter(result.data.next ?? undefined)}>Next deals</button>}
    {after && <button className="quiet" onClick={() => setAfter(undefined)}>First deals</button>}
  </>;
}

function Stages({ pipeline, compact }: { pipeline: Pipeline; compact: boolean }) {
  const totals = useQuery({ queryKey: ["column", "totals", pipeline.id],
    queryFn: () => read<Totals>("deal.stage_totals", { pipeline_id: pipeline.id }) });
  if (totals.isError) return <ErrorState title="Couldn’t load the pipeline" error={totals.error}
    action={<button className="quiet" onClick={() => void totals.refetch()}>Retry</button>}/>;
  if (totals.isPending) return <Loading label="Loading pipeline…"/>;
  const { amounts, items } = totals.data;
  return <>
    {!amounts && <p className="lede">Deal values are unavailable with your current access.</p>}
    <div className={compact ? "pipeline-summary" : "board"} tabIndex={compact ? undefined : 0}
      role="region" aria-label={pipeline.display_label + " stages"}>
      {pipeline.stages.map(stage => <section key={stage.id} className="stack deal-stage" aria-label={stage.display_label}>
        <StageSummary stage={stage} compact={compact} groups={items.filter(g => g.stage_id === stage.id)}/>
        {!compact && <div className="stack stage-cards"><Cards stage={stage} pipeline={pipeline} amounts={amounts}/></div>}
      </section>)}
    </div>
  </>;
}

function PipelineView({ compact, selected, select }: {
  compact: boolean; selected: string | null; select: (id: string) => void;
}) {
  const pipelines = usePipelines();
  const access = useAccess();
  if (pipelines.isError) return <ErrorState error={pipelines.error}/>;
  if (pipelines.isPending) return <Loading/>;
  const items = pipelines.data.items;
  const pipeline = items.find(p => p.id === selected) ?? items.find(p => p.is_default) ?? items[0];
  const canCreate = access.state === "ready" && allowedAction(access.me.permissions, "deal", "create");
  return <>
    <header className="toolbar pipeline-heading">
      {compact ? <h2><RecordIcon name="deal"/>Pipeline summary</h2> : <h1>Pipeline</h1>}
      {pipeline && <select aria-label="Pipeline" value={pipeline.id} onChange={e => select(e.target.value)}>
        {items.map(p => <option key={p.id} value={p.id}>{p.display_label}</option>)}
      </select>}
      {compact ? pipeline && <Link className="quiet" to={"/deals?board=" + pipeline.id}>Open board</Link> : <>
        <Link className="quiet" to="/deals">List view</Link>
        {canCreate && pipeline?.stages.some(s => s.kind === "open") &&
          <Link className="button" to={"/deals/new?board=" + pipeline.id}><RecordIcon name="plus"/>New deal</Link>}
      </>}
    </header>
    {!pipeline?.stages.length ? <EmptyState title="No active stages"><p>Ask an administrator to configure a pipeline.</p></EmptyState> :
      <Stages pipeline={pipeline} compact={compact}/>}
  </>;
}

export function Board() {
  const [params, set] = useSearchParams();
  return <section className="stack record-list">
    <PipelineView compact={false} selected={params.get("board")} select={id => set({ board: id })}/>
  </section>;
}

export function PipelineSummary() {
  const [selected, setSelected] = useState<string | null>(null);
  return <section className="panel stack">
    <PipelineView compact selected={selected} select={setSelected}/>
  </section>;
}

export function NewDealPipeline({fixed}:{fixed:string|null}) {
  const pipelines=usePipelines();
  const [params]=useSearchParams();
  if(pipelines.isError)return <ErrorState error={pipelines.error}/>;
  if(pipelines.isPending)return <Loading/>;
  const selected=pipelines.data.items.find(p=>p.id===params.get("board")&&p.stages.some(s=>s.kind==="open"));
  return <label>Pipeline<select aria-label="Pipeline" key={fixed??"automatic"} name="pipeline_id" defaultValue={fixed??selected?.id??""} disabled={!!fixed}>
    <option value="">Record type or workspace default</option>
    {pipelines.data.items.map(p=><option key={p.id} value={p.id} disabled={!p.stages.some(s=>s.kind==="open")}>{p.display_label}</option>)}
  </select>{fixed&&<small>Selected by the record type.</small>}</label>;
}
