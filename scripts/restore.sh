#!/usr/bin/env sh
# Restore a backup into the running database: scripts/restore.sh backups/exam-....sql.gz
# Replaces all current data. Use on a copy first (restore test).
set -e
[ -f "$1" ] || { echo "usage: $0 <backup.sql.gz>"; exit 1; }
cd "$(dirname "$0")/.."
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"'
gunzip -c "$1" | docker compose exec -T db sh -c 'psql -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
echo "Restored $1"
