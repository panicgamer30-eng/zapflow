#!/usr/bin/env bash
# Usuários de uma clínica, direto pelo servidor.
#   ./usuario.sh <clinica> listar
#   ./usuario.sh <clinica> criar <admin|recepcao|suporte> <email> "<nome>"
#   ./usuario.sh <clinica> redefinir <email>     → senha provisória nova (ex.: a clínica esqueceu a senha)
# A senha provisória aparece uma única vez; no primeiro acesso o sistema pede para trocar.
set -euo pipefail
cd "$(dirname "$0")"
slug="${1:-}"; shift || true
[ -n "$slug" ] && [ $# -ge 1 ] || { sed -n '2,6p' "$0"; exit 1; }
awk -v s="$slug" '$1==s' clinicas.conf 2>/dev/null | grep -q . || { echo "Clínica '$slug' não está em clinicas.conf."; exit 1; }
docker compose exec -T "zf-$slug" node --no-warnings server/cli-usuarios.mjs "$@" < /dev/null
