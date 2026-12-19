import { createLogger, decryptSecret, encryptSecret, uuidv7, type ActorContext, type CommandRegistry } from "@terr/core";
import { loadActor, runCommand } from "@terr/db";
import type { InboundPhase } from "@terr/domain";
import type { Pool } from "pg";
import { fetchSource,SourceError,type GetPage,type SourceRequest } from "./inbound.js";

const log=createLogger("integrations");
type Claim={tenant_id:string;integration_id:string;id:string;run_as:string};
type Result={state:"fetch"}&SourceRequest|{state:"idle"|"done"|"queued"|"retrying"|"failed"|"cancelled"};

export async function processIntegrationRuns(system:Pool,app:Pool,registry:CommandRegistry,key:Buffer,fetchPage?:GetPage){
  const services={openInbound:(value:string,context:string)=>decryptSecret(key,value,context),
    sealInbound:(value:string,context:string)=>encryptSecret(key,value,context)};
  async function act(job:Claim,input:InboundPhase){
    const who={tenantId:job.tenant_id,userId:job.run_as};
    const member=await loadActor(app,who);
    const actor:ActorContext={...(member??{...who,actorType:"user",permissions:new Set(),teamIds:[],readOnly:true}),
      integration:{id:job.integration_id,runId:job.id}};
    const outcome=await runCommand(app,registry,actor,"integration.advance",input,{},{services});
    if(outcome.status!=="executed")throw new Error("Run failed");
    return outcome.result as Result;
  }
  const clock=await system.query<Omit<Claim,"id">>(`select tenant_id,id as integration_id,run_as from integrations
    where status='active' and next_at<=now() order by next_at,id limit 10`);
  for(const due of clock.rows){
    try{await act({...due,id:uuidv7()},{phase:"schedule"});}
    catch{log.error("integration scheduling failed",{tenantId:due.tenant_id,integrationId:due.integration_id});}
  }
  const pending=await system.query<Claim>(`select tenant_id,id,integration_id,run_as from integration_runs
    where status in ('queued','retrying') and due_at<=now() order by due_at,id limit 8`);
  let count=0;
  let fetched=false;
  for(const job of pending.rows){
    const lock=await system.connect();
    const name="integration:"+job.tenant_id+":"+job.id;
    let discard=false;
    try{
      if(!(await lock.query("select pg_try_advisory_lock(hashtextextended($1, 0)) as ok",[name])).rows[0].ok)continue;
      try{
        let result=await act(job,{phase:"start"});
        if(result.state==="fetch"){
          if(fetched)continue;
          fetched=true;
          let input:InboundPhase;
          try{input={phase:"receive",table:await fetchSource(key,job.tenant_id,job.integration_id,result,fetchPage)};}
          catch(e){input={phase:"failure",reason:e instanceof SourceError?e.reason:"network"};}
          // Reload the member after the network round trip, before touching any record.
          result=await act(job,input);
        }
        if(result.state!=="idle")count++;
      }finally{await lock.query("select pg_advisory_unlock(hashtextextended($1, 0))",[name]);}
    }catch{
      discard=true;
      log.error("integration transaction failed",{tenantId:job.tenant_id,runId:job.id});
    }finally{lock.release(discard);}
  }
  return count;
}
