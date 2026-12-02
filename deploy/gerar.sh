#!/usr/bin/env bash
# Gera docker-compose.yml e Caddyfile a partir de clinicas.conf e sobe tudo.
set -euo pipefail
cd "$(dirname "$0")"

CONF=clinicas.conf
[ -f "$CONF" ] || { echo "Arquivo $CONF não existe. Use ./nova-clinica.sh para cadastrar a primeira clínica."; exit 1; }

if ! docker image inspect zapflow:latest >/dev/null 2>&1; then
  echo "Construindo a imagem do ZapFlow (primeira vez demora alguns minutos)..."
  docker build -t zapflow:latest ..
fi

{
  echo "{"
  [ -n "${ACME_EMAIL:-}" ] && echo "  email ${ACME_EMAIL}"
  [ "${TESTE_LOCAL:-0}" = "1" ] && echo "  local_certs"
  echo "}"
} > Caddyfile.tmp

cat > docker-compose.yml.tmp <<'YML'
# Arquivo gerado por gerar.sh — não edite à mão.
name: zapflow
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
  reverse_proxy zf-$slug:4180
}
CADDY
  cat >> docker-compose.yml.tmp <<YML
  zf-$slug:
    image: zapflow:latest
    init: true
    restart: unless-stopped
    environment:
      APP_URL: "https://$dominio"
      ZAPFLOW_SEM_EXEMPLOS: "1"
    volumes:
      - ./clinicas/$slug:/app/data
    mem_limit: 768m
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
YML
  n=$((n+1))
done < "$CONF"

cat >> docker-compose.yml.tmp <<'YML'
volumes:
  caddy_data:
  caddy_config:
YML

# Reescreve no lugar (sem trocar o arquivo): o Caddy monta este arquivo e só enxerga o mesmo inode.
touch Caddyfile
cat Caddyfile.tmp > Caddyfile && rm -f Caddyfile.tmp
mv docker-compose.yml.tmp docker-compose.yml
docker compose up -d --remove-orphans
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
echo "Pronto: $n clínica(s) no ar."
