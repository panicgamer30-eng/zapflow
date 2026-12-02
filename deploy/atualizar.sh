#!/usr/bin/env bash
# Atualiza o código de todas as clínicas: baixa o fork, reconstrói a imagem e reinicia.
# Faz um backup antes.
set -euo pipefail
cd "$(dirname "$0")"
./backup.sh
git -C .. pull --ff-only
docker build -t closrflow:latest ..
docker compose up -d
echo "Atualizado."
