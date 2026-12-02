#!/usr/bin/env bash
# Gera docker-compose.yml e Caddyfile a partir de clinicas.conf e sobe tudo.
set -euo pipefail
cd "$(dirname "$0")"

CONF=clinicas.conf
[ -f "$CONF" ] || { echo "Arquivo $CONF não existe. Use ./nova-clinica.sh para cadastrar a primeira clínica."; exit 1; }

# Segredos do servidor em deploy/.env (fora do git; o Docker Compose lê sozinho): token interno do painel e acesso ao painel.
if [ ! -f .env ]; then
  echo "SUPORTE_TOKEN='$(openssl rand -hex 32)'" > .env
  chmod 600 .env
fi
# shellcheck disable=SC1091
. ./.env
mkdir -p backups && chgrp 1000 backups 2>/dev/null || true; chmod 750 backups

if ! docker image inspect closrflow:latest >/dev/null 2>&1; then
  echo "Construindo a imagem do ClosrFlow (primeira vez demora alguns minutos)..."
  docker build -t closrflow:latest ..
fi

{
  echo "{"
  [ -n "${ACME_EMAIL:-}" ] && echo "  email ${ACME_EMAIL}"
  [ "${TESTE_LOCAL:-0}" = "1" ] && echo "  local_certs"
  echo "}"
} > Caddyfile.tmp

cat > docker-compose.yml.tmp <<'YML'
# Arquivo gerado por gerar.sh — não edite à mão.
name: closrflow
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports: ["80:80", "443:443", "443:443/udp"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
YML

n=0
while read -r slug dominio _; do
  [[ -z "${slug:-}" || "$slug" == \#* ]] && continue
  [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "Identificador inválido: $slug"; exit 1; }
  [[ "${dominio:-}" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Domínio inválido para $slug: ${dominio:-}"; exit 1; }
  mkdir -p "clinicas/$slug"
  chown 1000:1000 "clinicas/$slug" 2>/dev/null || true
  cat >> Caddyfile.tmp <<CADDY

$dominio {
  encode gzip
  # O relatório de suporte só é lido pelo painel, pela rede interna. Pela internet: não existe.
  respond /api/suporte/* 404
  reverse_proxy zf-$slug:4180
}
CADDY
  cat >> docker-compose.yml.tmp <<YML
  zf-$slug:
    image: closrflow:latest
    init: true
    restart: unless-stopped
    environment:
      APP_URL: "https://$dominio"
      CLOSRFLOW_SEM_EXEMPLOS: "1"
      CLOSRFLOW_SUPORTE_TOKEN: "\${SUPORTE_TOKEN}"
    volumes:
      - ./clinicas/$slug:/app/data
    mem_limit: 768m
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
YML
  n=$((n+1))
done < "$CONF"

# Painel do revendedor (só sobe depois de ./painel.sh definir domínio e senha)
if [ -n "${PAINEL_DOMINIO:-}" ] && [ -n "${PAINEL_SENHA_HASH:-}" ]; then
  mkdir -p painel-estado && chown 1000:1000 painel-estado 2>/dev/null || true
  cat >> Caddyfile.tmp <<CADDY

$PAINEL_DOMINIO {
  encode gzip
  basic_auth {
    ${PAINEL_USUARIO:-admin} $PAINEL_SENHA_HASH
  }
  header {
    X-Robots-Tag "noindex"
    X-Frame-Options "DENY"
  }
  reverse_proxy painel:8080
}
CADDY
  cat >> docker-compose.yml.tmp <<'YML'
  painel:
    image: node:22-bookworm-slim
    init: true
    restart: unless-stopped
    user: "1000:1000"
    working_dir: /painel
    command: ["node", "--no-warnings", "server.mjs"]
    # Canais de aviso (e-mail, WhatsApp, Telegram, webhook) vêm do deploy/.env; veja ./alertas.sh
    env_file: [.env]
    environment:
      SUPORTE_TOKEN: "${SUPORTE_TOKEN}"
      PAINEL_LIMITE_IA_BRL: "${PAINEL_LIMITE_IA_BRL:-100}"
      PAINEL_DOLAR: "${PAINEL_DOLAR:-5.5}"
      PAINEL_PRECOS_JSON: "${PAINEL_PRECOS_JSON:-}"
    volumes:
      - ./painel:/painel:ro
      - ./clinicas.conf:/config/clinicas.conf:ro
      - ./backups:/backups:ro
      - ./painel-estado:/estado
    mem_limit: 256m
YML
fi

cat >> docker-compose.yml.tmp <<'YML'
volumes:
  caddy_data:
  caddy_config:
YML

# Reescreve no lugar (sem trocar o arquivo): o Caddy monta este arquivo e só enxerga o mesmo inode.
touch Caddyfile
cat Caddyfile.tmp > Caddyfile && rm -f Caddyfile.tmp
mv docker-compose.yml.tmp docker-compose.yml
docker compose up -d --remove-orphans   # lê SUPORTE_TOKEN e afins de deploy/.env
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
echo "Pronto: $n clínica(s) no ar."
