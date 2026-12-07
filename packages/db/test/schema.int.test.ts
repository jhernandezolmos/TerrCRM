/**
 * Drift guard: src/schema.ts (Drizzle, typed queries) must describe exactly what migrations/*.sql create.
 * Every table both ways, every column's type, nullability and default, and every primary key.
 * Same setup as rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, schema } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see rls.int.test.ts header)");

const dbName = `terr_schema_${Date.now()}`;
let admin: pg.Client;
let su: pg.Pool;

const tables = (Object.values(schema) as unknown[]).filter((t): t is PgTable => t instanceof PgTable).map((t) => getTableConfig(t));

interface DbColumn {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: "YES" | "NO";
  column_default: string | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
}

let dbColumns: DbColumn[] = [];
let dbPks: Record<string, string[]> = {};

beforeAll(async () => {
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  for (const role of ["terr_owner", "terr_app", "terr_system"]) {
    await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  await admin.query(`create database ${dbName}`);
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  su = new pg.Pool({ connectionString: url.toString() });
  su.on("error", (err: Error & { code?: string }) => {
    if (err.code !== "57P01") throw err;
  });
  await migrate(su);
  dbColumns = (
    await su.query<DbColumn>(
      `select table_name, column_name, data_type, udt_name, is_nullable, column_default, numeric_precision, numeric_scale
         from information_schema.columns where table_schema = 'public' and table_name <> 'schema_migrations'`,
    )
  ).rows;
  const pks = await su.query<{ table_name: string; cols: string[] }>(
    `select tc.table_name, array_agg(k.column_name::text order by k.ordinal_position) as cols
       from information_schema.table_constraints tc
       join information_schema.key_column_usage k on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema
      where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'
      group by tc.table_name`,
  );
  dbPks = Object.fromEntries(pks.rows.map((r) => [r.table_name, [...r.cols].sort()]));
});

afterAll(async () => {
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

/** information_schema type -> the spelling Drizzle's getSQLType() uses. */
function dbType(c: DbColumn): string {
  if (c.data_type === "ARRAY") return `${c.udt_name.replace(/^_/, "")}[]`;
  if (c.data_type === "time without time zone") return "time";
  if (c.data_type === "USER-DEFINED") return c.udt_name; // extension types, e.g. pgvector `vector`
  if (c.data_type === "numeric" && c.numeric_precision !== null) return `numeric(${c.numeric_precision}, ${c.numeric_scale ?? 0})`;
  return c.data_type;
}

describe("schema.ts matches the migrations", () => {
  it("has a definition for every table and no extra ones", () => {
    const inDb = [...new Set(dbColumns.map((c) => c.table_name))].sort();
    expect(tables.map((t) => t.name).sort()).toEqual(inDb);
  });

  it.each(tables.map((t) => [t.name, t] as const))("%s: columns, types, nullability, defaults, primary key", (name, t) => {
    const actual = dbColumns.filter((c) => c.table_name === name);
    const describeDb = actual
      .map((c) => ({ name: c.column_name, type: dbType(c), notNull: c.is_nullable === "NO", hasDefault: c.column_default !== null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const describeTs = t.columns
      .map((c) => ({ name: c.name, type: c.getSQLType(), notNull: c.notNull, hasDefault: c.hasDefault }))
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(describeTs).toEqual(describeDb);

    const tsPk = (t.primaryKeys[0]?.columns.map((c) => c.name) ?? t.columns.filter((c) => c.primary).map((c) => c.name)).sort();
    expect(tsPk).toEqual(dbPks[name] ?? []);
  });
});
