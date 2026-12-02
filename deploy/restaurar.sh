#!/usr/bin/env bash
# Restaura uma clínica a partir de um arquivo de backup.
# Uso: ./restaurar.sh identificador backups/<identificador>/<arquivo>.tar.gz
set -euo pipefail
cd "$(dirname "$0")"
slug="${1:-}"; arq="${2:-}"
[ -n "$slug" ] && [ -f "$arq" ] || { echo "Uso: ./restaurar.sh identificador caminho-do-backup.tar.gz"; exit 1; }
[[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "Identificador inválido: $slug"; exit 1; }
awk -v s="$slug" '$1==s' clinicas.conf | grep -q . || { echo "A clínica '$slug' não está no clinicas.conf."; exit 1; }
# Só aceita backup da própria clínica: evita restaurar os dados de uma clínica em outra.
case "$(realpath "$arq")" in
  "$(realpath "backups/$slug")"/*) ;;
  *) echo "O arquivo precisa estar em backups/$slug/ (é um backup desta clínica?)."; exit 1 ;;
esac
# Recusa arquivos com caminhos absolutos, "..", links ou dispositivos.
if tar -tzvf "$arq" | awk '{print substr($1,1,1)}' | grep -qv '^[-d]$' || tar -tzf "$arq" | grep -qE '(^/|(^|/)\.\.(/|$))'; then
  echo "Backup recusado: contém caminhos ou tipos de arquivo inesperados."; exit 1
fi
umask 077
dir="clinicas/$slug"
docker compose stop "zf-$slug"
mv "$dir" "$dir.antes-da-restauracao-$(date +%s)"
mkdir -p "$dir"
tar -xzf "$arq" -C "$dir" --no-same-owner --no-same-permissions
mv "$dir/.backup.sqlite" "$dir/crm.sqlite"
chown -R 1000:1000 "$dir" 2>/dev/null || true
chmod 700 "$dir"
docker compose start "zf-$slug"
echo "Restaurado. A versão anterior ficou em $dir.antes-da-restauracao-*"
