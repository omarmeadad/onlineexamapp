#!/usr/bin/env sh
# Dump the database to backups/exam-<timestamp>.sql.gz
set -e
cd "$(dirname "$0")/.."
mkdir -p backups
FILE="backups/exam-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$FILE"
echo "Saved $FILE"
