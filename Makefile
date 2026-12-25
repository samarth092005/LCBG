# LCBG Control Tower — One-command dev & verification helpers

AS_OF ?= 2027-03-24
SEED ?= 42
DATA_INBOX ?= ./data/inbox/sap
DATABASE_URL ?= postgresql://lcbg:lcbg@localhost:5432/lcbg

.PHONY: dev up seed dummy pipeline test-engine build-api build-web

up:
	docker compose -f infra/docker-compose.yml up -d db mailhog

seed:
	cd apps/api && npx prisma generate && npx prisma db push && npm run prisma:seed

dummy:
	PYTHONPATH=services/engine python -m lcbg_engine.cli generate-dummy --as-of $(AS_OF) --seed $(SEED) --out $(DATA_INBOX)

pipeline:
	PYTHONPATH=services/engine DATABASE_URL=$(DATABASE_URL) python -m lcbg_engine.cli run-pipeline --as-of $(AS_OF) --source excel --inbox $(DATA_INBOX)

dev: up seed dummy pipeline
	@echo "Backend DB & pipeline ready. Starting API and Web..."
	npm run dev:api & npm run dev:web

test-engine:
	PYTHONPATH=services/engine python -m unittest discover -s services/engine/tests -v

build-api:
	npm --workspace apps/api run build

build-web:
	npm --workspace apps/web run build
