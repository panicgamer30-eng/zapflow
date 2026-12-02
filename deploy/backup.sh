#!/usr/bin/env bash
# Backup diário de todas as clínicas (banco consistente + áudios, mídias, sessão do WhatsApp e chave de criptografia).
# Guarda 14 dias em deploy/backups/<clinica>/. Agende no cron (instalar-servidor.sh já faz isso).
set -euo pipefail
cd "$(dirname "$0")"
DIAS="${BACKUP_DIAS:-14}"
data=$(date +%Y-%m-%d_%H%M)
# Arquivos de backup só legíveis pelo root (têm dados de saúde e chaves).
# As pastas ficam listáveis pelo grupo 1000, para o painel ver data e tamanho sem abrir o conteúdo.
umask 077
mkdir -p backups && chgrp 1000 backups 2>/dev/null || true; chmod 750 backups

while read -r slug _; do
  [[ -z "${slug:-}" || "$slug" == \#* ]] && continue
  dir="clinicas/$slug"; [ -d "$dir" ] || continue
  mkdir -p "backups/$slug" && chgrp 1000 "backups/$slug" 2>/dev/null || true; chmod 750 "backups/$slug"
  # Cópia consistente do SQLite feita pelo próprio container, sem parar o sistema.
  docker compose exec -T "zf-$slug" node --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const fs = require("node:fs");
    fs.rmSync("/app/data/.backup.sqlite", { force: true });
    new DatabaseSync("/app/data/crm.sqlite").exec("VACUUM INTO '"'"'/app/data/.backup.sqlite'"'"'");' < /dev/null
  tar -czf "backups/$slug/$slug-$data.tar.gz" -C "$dir" \
    --exclude=./crm.sqlite --exclude=./crm.sqlite-wal --exclude=./crm.sqlite-shm .
  rm -f "$dir/.backup.sqlite"
  find "backups/$slug" -name '*.tar.gz' -mtime +"$DIAS" -delete
  echo "$(date '+%F %T') backup ok: $slug"
done < clinicas.conf
