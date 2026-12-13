# Terr developer entry points. Nothing here talks to AWS.
COMPOSE_DEV = docker compose -f compose.yaml -f compose.dev.yaml

.PHONY: help install check test test-rls db-up db-down migrate up down logs backup restore-drill infra-synth

help:
	@grep -E '^[a-z-]+:' Makefile | cut -d: -f1

install:
	pnpm install

check:            ## per-item gate: lint, typecheck, unit tests, licence gate
	pnpm check

test:
	pnpm test

db-up:            ## local Postgres 18 + pgvector on 127.0.0.1:5432
	$(COMPOSE_DEV) up -d postgres

db-down:
	$(COMPOSE_DEV) down

test-rls: db-up   ## blocking RLS tests on real Postgres
	pnpm test:rls

test-e2e: db-up   ## browser tests for the web app (D41); PW_CHANNEL=chrome uses the installed Chrome
	pnpm e2e

migrate:
	pnpm db:migrate

up:               ## whole bundle locally (caddy + api + worker + omy + postgres)
	$(COMPOSE_DEV) up -d --build

down:
	$(COMPOSE_DEV) down

logs:
	$(COMPOSE_DEV) logs -f --tail=100

backup:           ## pg_dump + checksum + manifest into ./backups (Compose postgres, or TERR_BACKUP_DATABASE_URL)
	./scripts/backup.sh

restore-drill:    ## milestone A acceptance: rebuild a scratch stack from the latest backup
	./scripts/restore-drill.sh

infra-synth:      ## CDK synth only. Deploy/bootstrap are blocked until milestone A.5 + Juan's go.
	pnpm --filter @terr/infra synth
