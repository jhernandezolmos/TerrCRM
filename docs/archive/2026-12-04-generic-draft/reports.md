# Reports, Dashboards & Forecasts

Reporting layer: what to measure, how it's computed, and how it's presented.

## Core Metrics

| Metric | Definition |
|--------|-----------|
| Pipeline value | Sum of open opportunity amounts (weighted optional) |
| Win rate | closed_won / (closed_won + closed_lost) in period |
| Deal velocity | Avg days from created to closed |
| Conversion rate | Leads converted / leads created in period |
| Activity per rep | Activities logged per user per period |
| Avg deal size | Mean amount of closed_won opportunities |
| Stage conversion | % of opportunities reaching each stage |

## Dashboards

Predefined dashboard widgets (Phase 4):

1. **Pipeline overview** — value by stage (bar), total count
2. **Win/loss trend** — closed won vs lost by month (line)
3. **Funnel** — stage-to-stage conversion (funnel chart)
4. **Top deals** — largest open opportunities (table)
5. **Activity leaderboard** — activities per rep (bar)
6. **New leads** — leads created by source (pie)

Dashboards are composed of widgets; each widget = report + chart type.
Users can create personal dashboards; admins can publish shared ones.

## Report Builder

- Source: one record type (leads, accounts, contacts, opportunities, tasks)
- Options: filters, columns, grouping, sort, aggregation (count/sum/avg)
- Output: table + chart (bar, line, pie) + CSV export
- Saved reports are reusable in dashboards

## Forecasts

- Periods: month / quarter / year
- Categories per opportunity: `pipeline`, `commit`, `best_case`, `closed`
- Rollup: sum by owner → team → org
- Views: forecast table (period × category), variance vs prior period
- Manual override allowed (rep adjusts commit amount)

## Data Access

- Reports run against read paths (optionally read replicas)
- Heavy reports (large date ranges) run as async jobs with results cached
- Dashboard widgets cache with short TTL (e.g., 5 min)

## Export

- Every report and list view exports to CSV
- Exports respect the user's permissions (no data leakage via export)