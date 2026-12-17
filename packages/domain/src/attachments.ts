/** Record files remain in the tenant database. Only a signed-in human may handle them.
 * Treat all bytes as untrusted. Never render them, forward them to a model or put names or content in events.
 */
import { can,defineCommand,TerrError,uuidv7,type ActorContext,type CommandDefinition,type Queryable } from "@terr/core";
import { z } from "zod";
import { objectName,requireObject } from "./objects.js";

const maxBytes=5*1024*1024;
const maxFiles=20;
const target={object:objectName.refine(o=>o!=="activity"&&o!=="task"),record_id:z.uuid()};
const id=z.uuid();
const common={objectType:"attachment",objectTypeOf:(input:{object:string})=>input.object,humanOnly:true,defaultPolicy:"auto"} as const;
type Parent={object:string;record_id:string};
const invalid=()=>new TerrError("validation_failed","Use a PDF, PNG, JPEG or plain text file up to 5 MiB.");

export function validatedFile(name:string,base64:string){
  if(!name||name.length>200||name.startsWith(".")||/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name)||base64.length>4*Math.ceil(maxBytes/3))throw invalid();
  const content=Buffer.from(base64,"base64");
  if(!content.length||content.length>maxBytes||content.toString("base64")!==base64)throw invalid();
  const ext=name.split(".").pop()?.toLowerCase();
  if(!name.includes("."))throw invalid();
  if(ext==="pdf"&&content.subarray(0,5).toString("latin1")==="%PDF-"&&content.subarray(-1024).includes("%%EOF"))return {content,media:"application/pdf"};
  if(ext==="png"&&content.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))&&content.subarray(12,16).toString("latin1")==="IHDR"&&content.subarray(-8,-4).toString("latin1")==="IEND")return {content,media:"image/png"};
  if((ext==="jpg"||ext==="jpeg")&&content[0]===255&&content[1]===216&&content[2]===255&&content.at(-2)===255&&content.at(-1)===217)return {content,media:"image/jpeg"};
  if(ext==="txt"&&!content.includes(0)){
    try{new TextDecoder("utf-8",{fatal:true}).decode(content);}catch{throw invalid();}
    return {content,media:"text/plain"};
  }
  throw invalid();
}

// Table names are the fixed results of app.object_table, never request strings. The parent SELECT
// uses the record's own RLS, including manual shares. The policies check it again on each file operation.
async function access({db,actor}:{db:Queryable;actor:ActorContext},target:Parent){
  if(!can(actor,target.object,"read"))throw new TerrError("forbidden","record access required");
  const {table,custom}=await requireObject(db,target.object);
  const scope=can(actor,target.object,"export");
  const downloadable=scope==="all"?"true":scope==="team"?"(owner_id=app.user_id() or team_id=any(app.team_ids()))":
    scope==="own"?"owner_id=app.user_id()":"false";
  const {rows}=await db.query<{editable:boolean;downloadable:boolean}>(`select app.can_edit($1,id,owner_id,team_id) as editable,
    ${downloadable} as downloadable from "${table}" where id=$2 and deleted_at is null ${custom?"and object_type=$1":""}`,[target.object,target.record_id]);
  if(!rows[0])throw new TerrError("not_found","record unavailable");
  return rows[0];
}

export function attachmentCommands():CommandDefinition[]{
  const list=defineCommand({
    ...common,name:"attachment.list",kind:"read",rbacAction:"read",input:z.object(target).strict(),
    handler:async(ctx,i)=>{
      const permissions=await access(ctx,i);
      const {rows}=await ctx.db.query(`select id,file_name,media_type,octet_length(content) as bytes,created_at,
        ($3 and (uploaded_by=app.user_id() or app.perm_rank(object_type,'admin')>0)) as removable
        from record_attachments where object_type=$1 and record_id=$2 order by created_at desc,id`,[i.object,i.record_id,permissions.editable]);
      return {items:rows,...permissions,limit:maxFiles};
    }
  });
  const add=defineCommand({
    ...common,name:"attachment.add",kind:"create",rbacAction:"update",event:"attachment.added",
    input:z.object({...target,file_name:z.string().trim().min(1).max(200),base64:z.string().min(1).max(4*Math.ceil(maxBytes/3))}).strict(),
    auditInput:({object,record_id})=>({object,record_id}),
    handler:async(ctx,i)=>{
      if(!(await access(ctx,i)).editable)throw new TerrError("forbidden","edit access required");
      const {content,media}=validatedFile(i.file_name,i.base64);
      await ctx.db.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[ctx.actor.tenantId+"/files/"+i.record_id]);
      const {rows}=await ctx.db.query<{count:number}>("select count(*)::int from record_attachments where object_type=$1 and record_id=$2",[i.object,i.record_id]);
      if(rows[0]!.count>=maxFiles)throw new TerrError("validation_failed","remove a file before adding another");
      const fileId=uuidv7();
      await ctx.db.query(`insert into record_attachments(tenant_id,id,object_type,record_id,file_name,media_type,content,uploaded_by)
        values(app.tenant_id(),$1,$2,$3,$4,$5,$6,app.user_id())`,[fileId,i.object,i.record_id,i.file_name,media,content]);
      return {id:fileId,object:i.object,record_id:i.record_id,bytes:content.length};
    }
  });
  const download=defineCommand({
    ...common,name:"attachment.download",kind:"read",rbacAction:"export",auditRead:true,
    input:z.object({...target,id}).strict(),auditResult:(r:{bytes:number})=>({bytes:r.bytes}),
    handler:async(ctx,i)=>{
      if(!(await access(ctx,i)).downloadable)throw new TerrError("forbidden","export access required");
      const {rows}=await ctx.db.query<{content:Buffer;file_name:string}>(`select content,file_name from record_attachments
        where object_type=$1 and record_id=$2 and id=$3`,[i.object,i.record_id,i.id]);
      if(!rows[0])throw new TerrError("not_found","file unavailable");
      return {base64:rows[0].content.toString("base64"),file_name:rows[0].file_name,bytes:rows[0].content.length};
    }
  });
  const remove=defineCommand({
    ...common,name:"attachment.remove",kind:"delete",rbacAction:"update",event:"attachment.removed",
    input:z.object({...target,id,confirm:z.literal(true)}).strict(),
    handler:async(ctx,i)=>{
      if(!(await access(ctx,i)).editable)throw new TerrError("forbidden","edit access required");
      const {rows}=await ctx.db.query(`delete from record_attachments where object_type=$1 and record_id=$2 and id=$3
        and (uploaded_by=app.user_id() or app.perm_rank(object_type,'admin')>0) returning id,object_type,record_id`,[i.object,i.record_id,i.id]);
      if(!rows[0])throw new TerrError("not_found","file unavailable");
      return rows[0];
    }
  });
  return [list,add,download,remove];
}
