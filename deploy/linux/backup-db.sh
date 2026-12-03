#!/usr/bin/env bash
# Daily backup of the IT Asset Management database (Linux server).
#
# - Writes a compressed dump (pg_dump custom format) to BACKUP_DIR, named by date and time.
# - Checks that the dump can be read back (pg_restore --list) before calling it good.
# - Optionally copies it to COPY_TO (e.g. a mounted NAS share).
# - Deletes dumps older than KEEP_DAYS days.
# - Exits non-zero on any failure, so cron/systemd report it.
#
# The password comes from ~/.pgpass of the account that runs this script, never from this file.
# Example cron line (02:30 every day):
#   30 2 * * * /opt/itams/deploy/linux/backup-db.sh >> /var/backups/itams/backup.log 2>&1
set -euo pipefail

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${DB_NAME:-IT_Asset_Management}"
DB_USER="${DB_USER:-itasset_backup}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/itams}"
COPY_TO="${COPY_TO:-}"
KEEP_DAYS="${KEEP_DAYS:-30}"

stamp="$(date +%Y-%m-%d_%H%M)"
file="$BACKUP_DIR/itams_$stamp.dump"
mkdir -p "$BACKUP_DIR"
umask 077

trap 'echo "$(date "+%F %T")  FAILED"; rm -f "$file"' ERR

pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -Fc -Z 6 --no-password -f "$file"
pg_restore --list "$file" > /dev/null
echo "$(date "+%F %T")  OK  $file  ($(du -h "$file" | cut -f1))"

if [[ -n "$COPY_TO" ]]; then
  mkdir -p "$COPY_TO"
  cp "$file" "$COPY_TO/"
  find "$COPY_TO" -name 'itams_*.dump' -mtime +"$KEEP_DAYS" -delete
  echo "$(date "+%F %T")  Copied to $COPY_TO"
fi

find "$BACKUP_DIR" -name 'itams_*.dump' -mtime +"$KEEP_DAYS" -print -delete
