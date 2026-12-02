#!/usr/bin/env bash
# Restaura uma clínica a partir de um arquivo de backup.
# Uso: ./restaurar.sh identificador backups/<identificador>/<arquivo>.tar.gz
set -euo pipefail
cd "$(dirname "$0")"
slug="${1:-}"; arq="${2:-}"
[ -n "$slug" ] && [ -f "$arq" ] || { echo "Uso: ./restaurar.sh identificador caminho-do-backup.tar.gz"; exit 1; }
dir="clinicas/$slug"
docker compose stop "zf-$slug"
mv "$dir" "$dir.antes-da-restauracao-$(date +%s)"
mkdir -p "$dir"
tar -xzf "$arq" -C "$dir"
mv "$dir/.backup.sqlite" "$dir/crm.sqlite"
chown -R 1000:1000 "$dir" 2>/dev/null || true
docker compose start "zf-$slug"
echo "Restaurado. A versão anterior ficou em $dir.antes-da-restauracao-*"
