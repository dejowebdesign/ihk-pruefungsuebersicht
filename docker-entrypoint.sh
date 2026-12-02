#!/bin/sh
# Container entrypoint: ensure the SQLite schema exists, then launch the API.
# Runs from /app/backend so prisma/schema.prisma resolves.
set -e

# Generate the Prisma client for the container's runtime. The client is also
# copied from the build stage, so a generation warning is not fatal.
npx prisma generate >/dev/null 2>&1 || echo "prisma generate warning" >&2

# Sync the schema. This is the only schema step for legacy volumes created by
# `db push`; they have no `_prisma_migrations` history, so `migrate deploy`
# would fail with P3005. The data migration (9 -> 8 themes, orderKey repair,
# scoringVersion classification, missing seed rows) runs transactionally in
# serve.ts before the HTTP listener starts.
#
# Deliberately NOT suppressed: a schema failure must stop the container instead
# of leaving a healthy-looking API on an old database.
npx prisma db push --accept-data-loss

# Hand off to the API server. $@ forwards CMD args (e.g. --with-scheduler).
exec npx tsx src/scripts/serve.ts "$@"
