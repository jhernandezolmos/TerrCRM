/**
 * B11 volume measurement (docs/domain-model.md §11 design targets, docs/spikes.md): seeds one tenant with 100k
 * contacts, 50k accounts, 1M activities (1.3M links) and 2.2k manual shares in a throwaway database, then times the
 * read commands people use most, through the real command layer as terr_app (forced RLS, field rules), as an owner
 * (scope all) and as a sales rep (own records, team, shares). All data is generated and fictional.
 *
 *   TERR_BENCH_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres \
 *     pnpm --filter @terr/domain bench:volume [--runs 40] [--keep]
 *
 * Numbers are for the machine it runs on. They say nothing about the production host until spike 1 repeats them there.
 */
import { cpus, totalmem } from "node:os";
import { createTenant, grantPlatformAdmin, loadActor, migrate, runCommand } from "@terr/db";
import type { ActorContext } from "@terr/core";
import pg from "pg";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_BENCH_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_BENCH_DATABASE_URL is required (a local superuser URL; a throwaway database is created)");
const argv = process.argv.slice(2);
const RUNS = Number(argv[argv.indexOf("--runs") + 1]) || 40;
const KEEP = argv.includes("--keep");
const V = { accounts: 50_000, contacts: 100_000, activities: 1_000_000, userShares: 2_000, teamShares: 200, reps: 20, managers: 4, teams: 5 };

const dbName = `terr_volume_${Date.now()}`;
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
for (const role of ["terr_owner", "terr_app", "terr_system"]) {
  await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
}
await admin.query(`create database ${dbName}`);
const url = new URL(adminUrl);
url.pathname = `/${dbName}`;
const su = new pg.Pool({ connectionString: url.toString(), max: 2 });
const app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app", max: 10 });
const system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system", max: 2 });
const registry = domainRegistry();
const log = (msg: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${msg}\n`);

async function timed<T>(fn: () => Promise<T>): Promise<[number, T]> {
  const t0 = process.hrtime.bigint();
  const out = await fn();
  return [Number(process.hrtime.bigint() - t0) / 1e6, out];
}

try {
  log(`migrating ${dbName}`);
  await migrate(su);

  // People: one owner, 4 managers, 20 reps in 5 teams (more than 20 users, D10).
  await su.query(
    `insert into users (id, email, display_name)
     select uuidv7(), 'bench' || g || '@example.test', 'Bench user ' || g from generate_series(0, $1) g`,
    [V.reps + V.managers],
  );
  const users = (await su.query<{ id: string }>("select id from users order by email")).rows.map((r) => r.id);
  const [owner, ...rest] = users as [string, ...string[]];
  const managers = rest.slice(0, V.managers);
  const reps = rest.slice(V.managers);
  await grantPlatformAdmin(system, null, owner);
  const t = await createTenant(system, owner, { name: "Volume bench", ownerUserId: owner, defaultLocale: "es", defaultCurrency: "EUR" });

  log("seeding teams, memberships, accounts, contacts");
  await su.query(
    `insert into teams (tenant_id, id, api_name, label) select $1, uuidv7(), 'team_' || g, jsonb_build_object('en', 'Team ' || g) from generate_series(1, $2) g`,
    [t, V.teams],
  );
  const teams = (await su.query<{ id: string }>("select id from teams where tenant_id = $1 order by api_name", [t])).rows.map((r) => r.id);
  for (const [i, u] of [...managers, ...reps].entries()) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [
      t,
      u,
      i < managers.length ? "sales_manager" : "sales_rep",
      [teams[i % teams.length]],
    ]);
  }
  // Owners round-robin over the reps; a record's team is its owner's team.
  await su.query("create table bench_owners as select ordinality - 1 as n, u as owner_id, $2::uuid[] as teams from unnest($1::uuid[]) with ordinality u", [reps, teams]);
  const LAST = `(array['García','López','Martínez','Sánchez','Pérez','Gómez','Fernández','Ruiz','Müller','Schmidt','Schneider','Fischer','Weber','Meyer','Wagner','Becker','Smith','Jones','Taylor','Brown','Williams','Wilson','Johnson','Davies','Moreno','Álvarez','Romero','Navarro','Torres','Domínguez'])`;
  const FIRST = `(array['María','Carmen','Ana','Laura','Lucía','José','Antonio','Manuel','Javier','David','Anna','Lena','Lukas','Jonas','Emma','Olivia','James','Oliver','Sophie','Noah'])`;
  await su.query(
    `insert into accounts (tenant_id, id, name, domain, owner_id, team_id)
     select $1, uuidv7(), 'Empresa ' || g || ' ' || ${LAST}[1 + g % 30] || case when g = 777 then ' Zubizarreta' else '' end,
            'empresa' || g || '.example', o.owner_id, o.teams[1 + (o.n % ${V.teams})]
       from generate_series(1, $2) g join bench_owners o on o.n = g % ${V.reps}`,
    [t, V.accounts],
  );
  await su.query("create table bench_accounts as select id, row_number() over (order by id) as n from accounts");
  await su.query(
    `insert into contacts (tenant_id, id, first_name, last_name, email, account_id, owner_id, team_id, lawful_basis)
     select $1, uuidv7(), ${FIRST}[1 + g % 20], ${LAST}[1 + (g / 7) % 30] || case when g = 4242 then ' Zubizarreta' else '' end,
            'person' || g || '@example.test', case when g % 2 = 0 then a.id end, o.owner_id, o.teams[1 + (o.n % ${V.teams})], 'legitimate_interest'
       from generate_series(1, $2) g
       join bench_owners o on o.n = g % ${V.reps}
       left join bench_accounts a on a.n = 1 + g % ${V.accounts}`,
    [t, V.contacts],
  );
  await su.query(
    `insert into account_contacts (tenant_id, account_id, contact_id, is_primary) select tenant_id, account_id, id, true from contacts where account_id is not null`,
  );
  await su.query("create table bench_contacts as select id, owner_id, team_id, account_id, row_number() over (order by id) as n from contacts");

  log("seeding 1M activities and their links");
  await su.query(`create table bench_acts as select uuidv7() as id, g from generate_series(1, ${V.activities}) g`);
  await su.query(
    `insert into activities (tenant_id, id, type, subject, body, occurred_at, owner_id, team_id)
     select $1, a.id, (array['note','call','meeting'])[1 + a.g % 3],
            (array['Llamada de seguimiento','Renovación anual','Consulta sobre tarifas','Visita a las instalaciones','Follow-up call','Kick-off meeting','Preise besprochen'])[1 + a.g % 7] || ' ' || a.g,
            'Notas de la conversación con ' || c.n || '. Interesado en el plan ' || (array['básico','premium','familiar'])[1 + a.g % 3] || '.',
            now() - (a.g % 1095) * interval '1 day', c.owner_id, c.team_id
       from bench_acts a join bench_contacts c on c.n = 1 + a.g % ${V.contacts}`,
    [t],
  );
  await su.query(
    `insert into activity_links (tenant_id, activity_id, object_type, record_id)
     select $1, a.id, 'contact', c.id from bench_acts a join bench_contacts c on c.n = 1 + a.g % ${V.contacts}`,
    [t],
  );
  await su.query(
    `insert into activity_links (tenant_id, activity_id, object_type, record_id)
     select $1, a.id, 'account', c.account_id from bench_acts a join bench_contacts c on c.n = 1 + a.g % ${V.contacts}
      where c.account_id is not null and a.g % 10 < 6`,
    [t],
  );
  // One big account: 5,000 extra activities on its timeline.
  const big = (await su.query<{ id: string }>("select id from bench_accounts where n = 1")).rows[0]!.id;
  await su.query(
    `insert into activity_links (tenant_id, activity_id, object_type, record_id)
     select $1, id, 'account', $2 from bench_acts where g <= 5000 on conflict do nothing`,
    [t, big],
  );

  log("seeding shares");
  await su.query(
    `insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by)
     select $1, uuidv7(), 'contact', c.id, 'user', ($2::uuid[])[1 + (c.n * 7) % ${V.reps}], (array['read','edit'])[1 + c.n % 2], $3
       from bench_contacts c where c.n % ${V.contacts / V.userShares} = 3`,
    [t, reps, owner],
  );
  await su.query(
    `insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by)
     select $1, uuidv7(), 'account', a.id, 'team', ($2::uuid[])[1 + a.n % ${V.teams}], 'read', $3
       from bench_accounts a where a.n % ${V.accounts / V.teamShares} = 5`,
    [t, teams, owner],
  );
  await su.query("drop table bench_owners, bench_accounts, bench_contacts, bench_acts");
  await su.query("vacuum analyze");

  const counts = (
    await su.query(
      `select (select count(*) from accounts)::int as accounts, (select count(*) from contacts)::int as contacts,
              (select count(*) from activities)::int as activities, (select count(*) from activity_links)::int as activity_links,
              (select count(*) from record_shares)::int as shares, (select count(*) from memberships)::int as users,
              pg_size_pretty(pg_database_size(current_database())) as db_size, current_setting('server_version') as pg`,
    )
  ).rows[0];
  log(`seeded: ${JSON.stringify(counts)}`);

  // What to time.
  const ownerActor = (await loadActor(app, { tenantId: t, userId: owner })) as ActorContext;
  const rep = reps[3]!;
  const repActor = (await loadActor(app, { tenantId: t, userId: rep })) as ActorContext;
  const deep = (await su.query<{ id: string }>("select id from contacts order by id offset 50000 limit 1")).rows[0]!.id;
  const repContact = (await su.query<{ id: string }>("select id from contacts where owner_id = $1 order by id limit 1", [rep])).rows[0]!.id;
  const repAccount = (await su.query<{ id: string }>("select id from accounts where owner_id = $1 order by id limit 1", [rep])).rows[0]!.id;
  const cases: [string, ActorContext, string, unknown][] = [
    ["contact.list, first page of 50", ownerActor, "contact.list", { limit: 50 }],
    ["contact.list, first page of 50", repActor, "contact.list", { limit: 50 }],
    ["contact.list, page after 50k rows", ownerActor, "contact.list", { limit: 50, after: deep }],
    ["contact.list, page after 50k rows", repActor, "contact.list", { limit: 50, after: deep }],
    ["account.list, first page of 50", repActor, "account.list", { limit: 50 }],
    ["contact.get", repActor, "contact.get", { id: repContact }],
    ['contact.search "garcia" (common)', ownerActor, "contact.search", { q: "garcia" }],
    ['contact.search "garcia" (common)', repActor, "contact.search", { q: "garcia" }],
    ['contact.search "maria lopez"', repActor, "contact.search", { q: "maria lopez" }],
    ['contact.search "zubizarreta" (one match)', ownerActor, "contact.search", { q: "zubizarreta" }],
    ['account.search "empresa 12"', repActor, "account.search", { q: "empresa 12" }],
    ['activity.search "renovacion"', repActor, "activity.search", { q: "renovacion" }],
    ["activity.for_record, contact timeline", repActor, "activity.for_record", { object_type: "contact", record_id: repContact }],
    ["activity.for_record, account timeline", repActor, "activity.for_record", { object_type: "account", record_id: repAccount }],
    ["activity.for_record, account with 5k activities", ownerActor, "activity.for_record", { object_type: "account", record_id: big }],
  ];
  const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;
  const rows: string[] = [];
  for (const [label, actor, command, input] of cases) {
    if (!registry.get(command)) {
      rows.push(`| ${label} | ${actor === ownerActor ? "owner" : "rep"} | not a command | | | |`);
      continue;
    }
    let items = 0;
    for (let i = 0; i < 3; i++) await runCommand(app, registry, actor, command, input); // warm up
    const ms: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const [d, out] = await timed(() => runCommand(app, registry, actor, command, input));
      ms.push(d);
      const r = out.status === "executed" ? (out.result as { items?: unknown[] }) : {};
      items = r.items?.length ?? 1;
    }
    ms.sort((a, b) => a - b);
    rows.push(`| ${label} | ${actor === ownerActor ? "owner" : "rep"} | ${items} | ${pct(ms, 50).toFixed(1)} | ${pct(ms, 95).toFixed(1)} | ${ms.at(-1)!.toFixed(1)} |`);
    log(`${label} (${actor === ownerActor ? "owner" : "rep"}): p95 ${pct(ms, 95).toFixed(1)} ms`);
  }

  // 24 people at once (every manager and rep), each listing, searching and opening timelines, pool of 10 connections.
  const people = await Promise.all([...managers, ...reps].map(async (u) => (await loadActor(app, { tenantId: t, userId: u })) as ActorContext));
  const mixed: [string, unknown][] = [
    ["contact.list", { limit: 50 }],
    ["contact.search", { q: "garcia" }],
    ["account.list", { limit: 50 }],
    ["activity.for_record", { object_type: "contact", record_id: repContact }],
  ];
  const all: number[] = [];
  const [wall] = await timed(() =>
    Promise.all(
      people.map(async (a, p) => {
        for (let i = 0; i < 20; i++) {
          const [command, input] = mixed[(i + p) % mixed.length]!;
          all.push((await timed(() => runCommand(app, registry, a, command, input)))[0]);
        }
      }),
    ),
  );
  all.sort((a, b) => a - b);
  const concurrent = `| ${people.length} people at once, ${all.length} mixed reads (list, search, timeline), 10 connections | mixed | | ${pct(all, 50).toFixed(1)} | ${pct(all, 95).toFixed(1)} | ${all.at(-1)!.toFixed(1)} |`;

  const cpu = cpus()[0]?.model ?? "unknown CPU";
  process.stdout.write(
    [
      `Volumes: ${JSON.stringify(counts)}`,
      `Machine: ${cpu}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GiB; Postgres ${counts.pg} in Docker with default settings; ${RUNS} runs per case after 3 warm-ups; ${(wall / 1000).toFixed(1)} s wall time for the concurrent run`,
      "",
      "| Read | As | Rows | p50 ms | p95 ms | max ms |",
      "|---|---|---|---|---|---|",
      ...rows,
      concurrent,
      "",
    ].join("\n"),
  );
} finally {
  await app.end();
  await system.end();
  await su.end();
  if (!KEEP) await admin.query(`drop database if exists ${dbName} with (force)`);
  else log(`kept database ${dbName}`);
  await admin.end();
}
