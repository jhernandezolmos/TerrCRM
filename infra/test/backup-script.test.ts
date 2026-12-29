/** scripts/backup.sh on the host path, with stand-ins for docker, aws and df: which metrics does each outcome publish? */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../scripts/backup.sh", import.meta.url));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function run(fail: "" | "dump" | "upload" | "audit" | "metric" = "") {
  const dir = mkdtempSync(join(tmpdir(), "terr-backup-"));
  dirs.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "metrics.log");
  writeFileSync(log, "");
  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  tool("df", 'printf "Use%%\\n 42%%\\n"');
  tool(
    "docker",
    `case "$*" in
  *audit-verify.js*) [[ "$FAIL" != audit ]] ;;
  *--version*) echo "pg_dump 18" ;;
  *pg_dump*) [[ "$FAIL" != dump ]] || exit 1; head -c 4096 /dev/zero ;;
  *) exit 9 ;;
esac`,
  );
  tool(
    "aws",
    `case "$1" in
  s3) [[ "$FAIL" != upload ]] ;;
  cloudwatch) [[ "$FAIL" != metric ]] || exit 1; echo "\${@: -1}" >> "$LOG" ;;
  *) exit 9 ;;
esac`,
  );
  const r = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, FAIL: fail, LOG: log, TERR_BACKUP_DIR: join(dir, "out"), TERR_BACKUP_S3_BUCKET: "test-bucket" },
  });
  return { status: r.status, stderr: r.stderr, metrics: readFileSync(log, "utf8").trim().split("\n") };
}

const DISK = "MetricName=DiskUsedPercent,Value=42,Unit=Percent";
const BACKUP = "MetricName=BackupSucceeded,Value=1,Unit=Count";
const AUDIT = "MetricName=AuditVerified,Value=1,Unit=Count";

describe("backup.sh metrics", () => {
  it("reports disk, backup and audit when all is well", () => {
    expect(run()).toMatchObject({ status: 0, metrics: [DISK, BACKUP, AUDIT] });
  });

  it.each(["dump", "upload"] as const)("does not report a backup when the %s fails, but still reports the disk", (step) => {
    const r = run(step);
    expect(r.status).not.toBe(0);
    expect(r.metrics).toEqual([DISK]);
  });

  it("keeps the backup's result when the audit check fails, without reporting the audit as verified", () => {
    const r = run("audit");
    expect(r).toMatchObject({ status: 0, metrics: [DISK, BACKUP] });
    expect(r.stderr).toContain("AUDIT CHAIN BROKEN OR NOT CHECKED");
  });

  it("does not fail the backup when a metric cannot be sent", () => {
    const r = run("metric");
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("metric BackupSucceeded not published");
  });
});
