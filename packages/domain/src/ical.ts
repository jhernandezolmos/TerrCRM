/** RFC 5545. No attendees, mail actions, links, notes or remote content. */
import { can,defineCommand,TerrError } from "@terr/core";
import { z } from "zod";
import { visibleFields,type Row } from "./records.js";

const stamp=(time:Date)=>time.toISOString().replaceAll(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
const escapeText=(s:string)=>s.replaceAll("\\","\\\\").replace(/\r\n?|\n/g,"\\n").replace(/\p{Cc}/gu," ").replace(/([,;])/g,"\\$1");
function fold(line:string){
  let bytes=0,output="";
  for(const char of line){
    const length=Buffer.byteLength(char);
    if(bytes+length>75){output+="\r\n ";bytes=1;}
    output+=char;bytes+=length;
  }
  return output;
}
export function eventFile(object:"task"|"activity",id:string,record:Partial<Row>,now:Date){
  const summary=record.subject||(object==="task"?"Task":record.type||"Activity");
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Terr//CRM//EN","BEGIN:VEVENT",
    "UID:"+id+"@terr.local","DTSTAMP:"+stamp(now),"SUMMARY:"+escapeText(String(summary))];
  if(object==="task"){
    if(!record.due_date)throw new TerrError("validation_failed","set a due date before exporting");
    const day=String(record.due_date).replaceAll("-","");
    if(record.due_time)lines.push("DTSTART:"+day+"T"+String(record.due_time).slice(0,8).replaceAll(":","").padEnd(6,"0"));
    else lines.push("DTSTART;VALUE=DATE:"+day);
  }else{
    if(!record.occurred_at)throw new TerrError("forbidden","activity time unavailable");
    const time=new Date(String(record.occurred_at));
    lines.push("DTSTART:"+stamp(time));
    if(Number(record.duration_minutes)>0)lines.push("DTEND:"+stamp(new Date(time.getTime()+Number(record.duration_minutes)*60000)));
  }
  if(record.status==="cancelled")lines.push("STATUS:CANCELLED");
  lines.push("END:VEVENT","END:VCALENDAR");
  return lines.map(fold).join("\r\n")+"\r\n";
}
export function calendarFileCommand(){
  return defineCommand({
    name:"calendar.export",objectType:"calendar",objectTypeOf:(input:{object:string})=>input.object,
    kind:"read",rbacAction:"export",auditRead:true,humanOnly:true,defaultPolicy:"auto",
    input:z.object({id:z.uuid(),object:z.enum(["task","activity"])}).strict(),
    auditResult:()=>({count:1}),
    handler:async({db,actor},i)=>{
      const scope=can(actor,i.object,"export");
      if(!scope||!can(actor,i.object,"read"))throw new TerrError("forbidden","missing calendar export access");
      const selection=i.object==="task"?"id,version,subject,due_date,due_time,status from tasks":
        "id,version,subject,type,occurred_at,duration_minutes,status from activities";
      const limit=scope==="all"?"true":scope==="own"?"owner_id=app.user_id()":"(owner_id=app.user_id() or team_id=any(app.team_ids()))";
      const {rows}=await db.query<Row>(`select ${selection} where id=$1 and deleted_at is null and ${limit}`,[i.id]);
      if(!rows.length)throw new TerrError("not_found","calendar item not available for export");
      const [record]=await visibleFields(db,actor,i.object,rows);
      return {content:eventFile(i.object,i.id,record!,new Date())};
    }
  });
}
