#!/bin/sh
# Backup diário do banco (cópia consistente via SQLite online backup). Guarda 14 dias.
set -eu
DEST=/var/backups/amigo-secreto
mkdir -p "$DEST"; chmod 700 "$DEST"
F="$DEST/amigo-$(date +%Y%m%d).db"
sqlite3 /var/lib/amigo-secreto/amigo.db ".backup '$F'"
gzip -f "$F"
find "$DEST" -name 'amigo-*.db.gz' -mtime +14 -delete
