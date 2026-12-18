/**
 * CSV import jobs (D23): claims queued jobs across tenants (terr_system), then works each one as the user who
 * started it (terr_app, RLS, their current permissions) through the normal record commands. A preview runs every
 * row in one transaction that is rolled back, so its report is what the run will do (rows that depend on earlier
 * rows included); a run commits in batches. Each row has its own savepoint, so a bad row never spoils the rest.
 * The file is cleared once its run finishes. Logs carry ids and counts only.
 */
import { createHash } from "node:crypto";
import { createLogger, TerrError, executeCommand, type CommandRegistry } from "@terr/core";
import { loadActor, pgCommandPorts, withActor } from "@terr/db";
import {
  assertReview,
  type MappingReview,
  countActions,
  errorsCsv,
  IMPORT_MAX_ROWS,
  importMapping,
  importRow,
  importTargets,
  parseCsv,
  type ImportReportEntry,
} from "@terr/domain";
import type { Pool, PoolClient } from "pg";

const log = createLogger("imports");
/** Rows per committed transaction in a run (initial default, not measured). */
export const IMPORT_BATCH_ROWS = 500;

interface ClaimedJob {
  tenant_id: string;
  id: string;
  mode: "preview" | "run";
  preview_id: string | null;
  object_type: string;
  mapping: unknown;
  file_sha256:string;
  review:MappingReview|null;
  mapping_id:string|null;
  mapping_version:number|null;
  report:ImportReportEntry[];
  next_row:number;
  created_by: string;
}

/** A process crash drops the session lock. Another worker then resumes the
 * committed prefix, even if the previous process died before updating status. */
async function claim(system:PoolClient):Promise<ClaimedJob|undefined>{
  const candidates=await system.query<{id:string;tenant_id:string}>(`select id,tenant_id from import_jobs
    where status in ('queued','running') order by created_at,id limit 32`);
  for(const candidate of candidates.rows){
    const params=[candidate.tenant_id,candidate.id];
    const key="import:"+params.join(":");
    if(!(await system.query("select pg_try_advisory_lock(hashtextextended($1, 0)) as ok",[key])).rows[0].ok)continue;
    const {rows}=await system.query<ClaimedJob>(`update import_jobs set status='running',started_at=coalesce(started_at,now())
      where tenant_id=$1 and id=$2 and status in ('queued','running')
      returning tenant_id,id,mode,preview_id,object_type,mapping,created_by,next_row,report,
        review,file_sha256,mapping_id,mapping_version`,params);
    if(rows[0])return rows[0];
    await system.query("select pg_advisory_unlock(hashtextextended($1, 0))",[key]);
  }
  return undefined;
}

async function finish(system: PoolClient, job: ClaimedJob, fields: { status: "done" | "failed"; report?: ImportReportEntry[]; errorsCsv?: string | null; error?: string }) {
  const report = fields.report ?? job.report;
  await system.query(
    `update import_jobs set status = $3, counts = $4, report = $5, errors_csv = $6, error = $7, finished_at = now() where tenant_id = $1 and id = $2`,
    [job.tenant_id, job.id, fields.status, JSON.stringify(countActions(report)), JSON.stringify(report), fields.errorsCsv ?? null, fields.error ?? null],
  );
  // A finished run no longer needs the file (personal data).
  if (job.mode === "run" && job.preview_id) {
    await system.query("update import_jobs set content = null where tenant_id = $1 and id = $2", [job.tenant_id, job.preview_id]);
  }
}

/** Works queued import jobs one at a time; returns how many it finished. */
export async function processImportJobs(system: Pool, app: Pool, registry: CommandRegistry, opts: { maxJobs?: number; batchRows?: number } = {}): Promise<number> {
  let done=0;
  for(let n=0;n<(opts.maxJobs??1);n++){
    const client=await system.connect();
    let job:ClaimedJob|undefined;
    let discard=false;
    try{
      job=await claim(client);
      if(!job)break;
      try{
        await work(client,app,registry,job,Math.max(1,opts.batchRows??IMPORT_BATCH_ROWS));
        log.info("import finished",{tenantId:job.tenant_id,jobId:job.id,mode:job.mode});
      }catch(err){
        // A dropped database connection must not overwrite progress or discard
        // the input file. Leave the claim recoverable on the next tick.
        const stale=err instanceof TerrError;
        log.error("import failed",{tenantId:job.tenant_id,jobId:job.id,error:stale?err.code:"transaction_failed"});
        if(!stale)throw err;
        await finish(client,job,{status:"failed",error:err.code==="conflict"?"mapping_out_of_date":err.code});
      }
      done++;
    }catch(error){discard=true;throw error;}
    finally{
      if(job&&!discard){
        try{await client.query("select pg_advisory_unlock(hashtextextended($1, 0))",["import:"+job.tenant_id+":"+job.id]);}
        catch{discard=true;}
      }
      client.release(discard);
    }
  }
  return done;
}

async function work(system: PoolClient, app: Pool, registry: CommandRegistry, job: ClaimedJob, batchRows: number): Promise<void> {
  const fileJob = job.mode === "run" ? job.preview_id! : job.id;
  const file = (await system.query<{ content: string | null }>("select content from import_jobs where tenant_id = $1 and id = $2", [job.tenant_id, fileJob])).rows[0];
  if (!file?.content) return finish(system, job, { status: "failed", error: "file_discarded" });
  if(createHash("sha256").update(file.content).digest("hex")!==job.file_sha256)
    throw new TerrError("conflict","File changed.");
  const csv=parseCsv(file.content,IMPORT_MAX_ROWS);
  const mapping=importMapping.parse(job.mapping);
  const report=job.report;
  const preview=job.mode==="preview";
  if(!job.review)throw new TerrError("conflict","Preview this file again.");
  for(let from=job.next_row;from<csv.rows.length;from+=batchRows){
    const actor=await loadActor(app,{tenantId:job.tenant_id,userId:job.created_by});
    if(!actor)return finish(system,job,{status:"failed",error:"importer_not_a_member"});
    const to=preview?csv.rows.length:Math.min(csv.rows.length,from+batchRows);
    const entries=await withActor(app,actor,async db=>{
      const targets=await importTargets(db,job.object_type);
      // A preview can show duplicate key or conversion issues but cannot authorize a run.
      await assertReview({db,actor},targets,mapping,csv,preview?{...job.review!,issues:[]}:job.review,job);
      const ctx={db,actor,mapping,headers:csv.headers,targets,
        execute:(name:string,input:unknown)=>executeCommand(registry,pgCommandPorts(db),actor,name,input)};
      const batch:ImportReportEntry[]=[];
      for(let i=from;i<to;i++){
        await db.query("savepoint import_row");
        const entry=await importRow(ctx,csv.rows[i]!,i+1);
        if(entry.action==="error")await db.query("rollback to savepoint import_row");
        await db.query("release savepoint import_row");
        batch.push(entry);
      }
      if(!preview){
        const moved=await db.query(`update import_jobs set next_row=$3,report=report||$4::jsonb
          where id=$1 and next_row=$2 and status='running' and mode='run' returning id`,[job.id,from,to,JSON.stringify(batch)]);
        if(!moved.rowCount)throw new Error("Import checkpoint moved");
      }
      return batch;
    },{rollback:preview});
    report.push(...entries);
    if(preview)break;
  }
  await finish(system, job, { status: "done", report, errorsCsv: errorsCsv(csv.headers, csv.rows, report, csv.delimiter) });
}
