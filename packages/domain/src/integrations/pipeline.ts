import { TerrError, type CommandContext } from "@terr/core";
import { importRow,importTargets, type ImportTargets } from "../imports.js";
import { inspectMapping, storedReview, type TableSample } from "../mapping.js";
import { projection,nextCursor,type Entry,type Integration,type Sample,type SourceTable } from "./model.js";

export async function planFor(ctx:CommandContext,i:Integration,table:TableSample,scan=false){
  const targets=await importTargets(ctx.db,i.object_type);
  const review=projection(await inspectMapping(ctx,targets,i.mapping,table,true,scan),i.settings,table);
  if(!i.run_as||i.run_as!==ctx.actor.userId||ctx.actor.actorType!=="user"||ctx.actor.readOnly||!ctx.actor.role)
    review.issues.push("Member access unavailable.");
  if(i.object_type==="contact"&&i.settings.basis==="non_personal")review.issues.push("Choose a legal basis for contacts.");
  return {targets,review};
}

export async function batch(ctx:CommandContext,i:Integration,table:SourceTable,targets:ImportTargets,start:number,end:number,testing=false){
  const report:Entry[]=[];
  const inner={db:ctx.db,actor:ctx.actor,mapping:i.mapping,targets,headers:table.headers,
    execute:async(name:string,input:unknown)=>({status:"executed" as const,result:await ctx.run!(name,input)})};
  for(let n=start;n<end;n++){
    await ctx.db.query("savepoint inbound_row");
    const result=await importRow(inner,table.rows[n]!,n+1);
    if(result.action==="error")await ctx.db.query("rollback to savepoint inbound_row");
    await ctx.db.query("release savepoint inbound_row");
    const message=result.message??"";
    const code=message==="suppressed"?"suppressed":message.includes("account not found")?"missing_account":
      message.includes("match")?"duplicate":result.action==="error"?"invalid_record":undefined;
    report.push({row:n+1,action:result.action,...(!testing&&result.id?{id:result.id}:{}),...(code?{code}:{})});
  }
  return report;
}

/** An inner savepoint also makes a worker-fetched sample rollback-only. */
export async function simulateImport(ctx:CommandContext,i:Integration,table:SourceTable):Promise<Sample>{
  const {targets,review}=await planFor(ctx,i,table,true);
  try{nextCursor(table,i.settings);}catch{review.issues.push("Check that cursor values are present, unique and in increasing order.");}
  let report:Entry[]=[];
  if(!review.issues.length){
    await ctx.db.query("savepoint inbound_sample");
    try{report=await batch(ctx,i,table,targets,0,table.rows.length,true);}
    finally{
      await ctx.db.query("rollback to savepoint inbound_sample");
      await ctx.db.query("release savepoint inbound_sample");
    }
    if(report.some(row=>row.action==="error"))review.issues.push("Resolve the failed sample rows before activation.");
  }
  return {headers:table.headers,types:table.types,review:storedReview(review),report};
}

export async function saveReview(ctx:CommandContext,i:Integration,sample:Sample){
  const ok=!sample.review.issues.length;
  const {rows}=await ctx.db.query<{id:string;version:number}>(`update integrations
    set checked=$2,last_sample=$3,status=$4,version=version+1,updated_at=now(),reason=null
    where id=$1 and status<>'active' returning id,version`,
    [i.id,ok?JSON.stringify(sample.review):null,JSON.stringify(sample),ok?"checked":"draft"]);
  if(!rows[0])throw new TerrError("conflict","Pause the active connection before reviewing new data.");
  return {...rows[0],valid:ok,sample};
}
