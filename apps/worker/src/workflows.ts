import { uuidv7,createLogger, type ActorContext, type CommandRegistry } from "@terr/core";
import { loadActor, runCommand } from "@terr/db";
import type { Pool } from "pg";

const log=createLogger("workflows");

/** Discover ids with terr_system and execute one atomic step per run with terr_app.
 * Concurrent workers are safe. The claim is a transaction lock, never a permanent running flag. */
export async function processWorkflowRuns(system:Pool,app:Pool,registry:CommandRegistry,limit=25) {
  const due=await system.query<{tenant_id:string;id:string;active:number;run_as:string}>(`select w.tenant_id,w.id,w.active,v.run_as
    from workflows w join workflow_versions v on (w.tenant_id,w.id,w.active)=(v.tenant_id,v.workflow_id,v.number)
    where w.status='active' and w.next_at<=now() order by w.next_at limit 5`);
  for(const item of due.rows){
    try{
      const who={tenantId:item.tenant_id,userId:item.run_as};
      const current=await loadActor(app,who);
      const actor:ActorContext={...(current??{...who,actorType:"user",permissions:new Set(),teamIds:[],readOnly:true}),
        workflow:{id:item.id,version:item.active,runId:uuidv7()}};
      await runCommand(app,registry,actor,"workflow.schedule",{});
    }catch{log.error("workflow clock failed",{tenantId:item.tenant_id,workflowId:item.id});}
  }
  const {rows}=await system.query<{tenant_id:string;id:string;workflow_id:string;number:number;run_as:string}>(`select tenant_id,id,workflow_id,number,run_as
    from workflow_runs where status in ('queued','waiting') and due_at<=now() order by due_at,id limit $1`,[limit]);
  let count=0;
  for(const row of rows){
    try{
      const req={tenantId:row.tenant_id,userId:row.run_as};
      const current=await loadActor(app,req);
      const actor:ActorContext={
        ...(current??{...req,actorType:"user",permissions:new Set(),teamIds:[],readOnly:true}),
        workflow:{id:row.workflow_id,version:row.number,runId:row.id},
      };
      const out=await runCommand(app,registry,actor,"workflow.advance",{});
      if(out.status==="executed"&&(out.result as {status:string}).status!=="idle")count++;
    }catch{
      // The transaction aborted. The next tick may claim the same step again.
      log.error("workflow transaction failed",{tenantId:row.tenant_id,runId:row.id});
    }
  }
  return count;
}
