/**
 * CSV import jobs (D23): claims queued jobs across tenants (terr_system), then works each one as the user who
 * started it (terr_app, RLS, their current permissions) through the normal record commands. A preview runs every
 * row in one transaction that is rolled back, so its report is what the run will do (rows that depend on earlier
 * rows included); a run commits in batches. Each row has its own savepoint, so a bad row never spoils the rest.
 * The file is cleared once its run finishes. Logs carry ids and counts only.
 */
import { createLogger, executeCommand, type CommandRegistry } from "@terr/core";
import { loadActor, pgCommandPorts, withActor } from "@terr/db";
import {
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
  created_by: string;
}

async function claim(system: Pool): Promise<ClaimedJob | undefined> {
  const { rows } = await system.query<ClaimedJob>(
    `update import_jobs set status = 'running', started_at = now()
      where (tenant_id, id) = (select tenant_id, id from import_jobs where status = 'queued' order by created_at limit 1 for update skip locked)
      returning tenant_id, id, mode, preview_id, object_type, mapping, created_by`,
  );
  return rows[0];
}

async function finish(system: Pool, job: ClaimedJob, fields: { status: "done" | "failed"; report?: ImportReportEntry[]; errorsCsv?: string | null; error?: string }) {
  const report = fields.report ?? [];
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
  let done = 0;
  for (let n = 0; n < (opts.maxJobs ?? 1); n++) {
    const job = await claim(system);
    if (!job) break;
    try {
      await work(system, app, registry, job, opts.batchRows ?? IMPORT_BATCH_ROWS);
      log.info("import finished", { tenantId: job.tenant_id, jobId: job.id, mode: job.mode });
    } catch (err) {
      log.error("import failed", { tenantId: job.tenant_id, jobId: job.id, error: (err as Error).name });
      await finish(system, job, { status: "failed", error: (err as { code?: string }).code ?? (err as Error).name });
    }
    done++;
  }
  return done;
}

async function work(system: Pool, app: Pool, registry: CommandRegistry, job: ClaimedJob, batchRows: number): Promise<void> {
  const fileJob = job.mode === "run" ? job.preview_id! : job.id;
  const file = (await system.query<{ content: string | null }>("select content from import_jobs where tenant_id = $1 and id = $2", [job.tenant_id, fileJob])).rows[0];
  if (!file?.content) return finish(system, job, { status: "failed", error: "file_discarded" });
  const actor = await loadActor(app, { tenantId: job.tenant_id, userId: job.created_by });
  if (!actor) return finish(system, job, { status: "failed", error: "importer_not_a_member" });
  const csv = parseCsv(file.content, IMPORT_MAX_ROWS);
  const mapping = importMapping.parse(job.mapping);
  const report: ImportReportEntry[] = [];

  const rows = async (db: PoolClient, from: number, to: number) => {
    const ctx = {
      db,
      actor,
      mapping,
      headers: csv.headers,
      targets: await importTargets(db, job.object_type),
      execute: (name: string, input: unknown) => executeCommand(registry, pgCommandPorts(db), actor, name, input),
    };
    for (let i = from; i < to; i++) {
      await db.query("savepoint import_row");
      const entry = await importRow(ctx, csv.rows[i]!, i + 1);
      await db.query(entry.action === "error" ? "rollback to savepoint import_row" : "release savepoint import_row");
      report.push(entry);
    }
  };

  if (job.mode === "preview") {
    await withActor(app, actor, (db) => rows(db, 0, csv.rows.length), { rollback: true });
  } else {
    for (let from = 0; from < csv.rows.length; from += batchRows) {
      await withActor(app, actor, (db) => rows(db, from, Math.min(from + batchRows, csv.rows.length)));
    }
  }
  await finish(system, job, { status: "done", report, errorsCsv: errorsCsv(csv.headers, csv.rows, report, csv.delimiter) });
}
