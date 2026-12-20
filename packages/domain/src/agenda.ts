/** Calendar and inbox queries use the caller's row policies and visible fields. */
import { defineCommand,fieldAccess,TerrError,type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { sensitivities,visibleFields,type Row } from "./records.js";

const page={scope:z.enum(["mine","all"]).default("mine"),offset:z.int().min(0).max(1_000_000).default(0),limit:z.int().min(1).max(200).default(100)};
const millisPerDay=86_400_000;
const taskInput=z.discriminatedUnion("period",[
  z.object({...page,period:z.literal("range"),start:z.iso.date(),end:z.iso.date(),include_completed:z.boolean().default(false)}).strict(),
  z.object({...page,period:z.literal("open")}).strict(),
  z.object({...page,period:z.enum(["backlog","overdue"]),today:z.iso.date()}).strict(),
  z.object({...page,period:z.literal("completed")}).strict(),
]);
function validateRange(start:string,end:string){
  const distance=Date.parse(end)-Date.parse(start);
  if(distance<=0||distance>45*millisPerDay)throw new TerrError("validation_failed","choose a range of up to 45 days");
}

export function agendaCommands():CommandDefinition[]{
  const tasks=defineCommand({
    name:"task.agenda",objectType:"task",kind:"read",rbacAction:"read",humanOnly:true,defaultPolicy:"auto",
    input:taskInput,
    handler:async({db,actor},i)=>{
      const s=await sensitivities(db,"task");
      const hidden=(key:string)=>fieldAccess(actor,"task",key,s[key])==="hidden";
      if(hidden("due_date")||(i.scope==="mine"&&(hidden("owner_id")||hidden("assignee_id")))||
          ((i.period!=="range"||!i.include_completed)&&hidden("status")))
        throw new TerrError("forbidden","a field needed for this task view is unavailable");
      const conditions=["deleted_at is null"];
      const args:unknown[]=[i.limit+1,i.offset];
      if(i.scope==="mine")conditions.push("coalesce(assignee_id,owner_id)=app.user_id()");
      if(i.period==="completed")conditions.push("status='done'");
      else if(i.period!=="range"||!i.include_completed)conditions.push("status in ('open','in_progress')");
      if(i.period==="range"){
        validateRange(i.start,i.end);
        args.push(i.start,i.end);
        conditions.push("due_date >= $3::date and due_date < $4::date");
      }else if(i.period==="backlog"||i.period==="overdue"){
        args.push(i.today);
        conditions.push(i.period==="overdue"?"due_date < $3::date":"(due_date < $3::date or due_date is null)");
      }
      const completed=i.period==="completed"&&!hidden("completed_at");
      const order=completed?"completed_at desc,":`due_date asc nulls last,${hidden("due_time")?"":"due_time asc nulls first,"}`;
      const {rows}=await db.query<Row>(`select id,version,subject,due_date,due_time,priority,status,assignee_id,remind_at${completed?",completed_at":""}
        from tasks where ${conditions.join(" and ")}
        order by ${order}id limit $1 offset $2`,args);
      return {items:await visibleFields(db,actor,"task",rows.slice(0,i.limit)),next:rows.length>i.limit?i.offset+i.limit:null};
    },
  });
  const activities=defineCommand({
    name:"activity.agenda",objectType:"activity",kind:"read",rbacAction:"read",humanOnly:true,defaultPolicy:"auto",
    input:z.object({...page,start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true})}).strict(),
    handler:async({db,actor},i)=>{
      validateRange(i.start,i.end);
      const s=await sensitivities(db,"activity");
      if(["occurred_at","status",...(i.scope==="mine"?["owner_id"]:[])].some(k=>fieldAccess(actor,"activity",k,s[k])==="hidden"))
        throw new TerrError("forbidden","a field needed for this activity view is unavailable");
      const {rows}=await db.query<Row>(`select id,version,type,subject,occurred_at,duration_minutes,status
        from activities where deleted_at is null and status='done' and occurred_at >= $1::timestamptz and occurred_at < $2::timestamptz
        ${i.scope==="mine"?"and owner_id=app.user_id()":""}
        order by occurred_at,id limit $3 offset $4`,[i.start,i.end,i.limit+1,i.offset]);
      return {items:await visibleFields(db,actor,"activity",rows.slice(0,i.limit)),next:rows.length>i.limit?i.offset+i.limit:null};
    },
  });
  return [tasks,activities];
}
