#!/usr/bin/env bash
# Gera docker-compose.yml e Caddyfile a partir de clinicas.conf e sobe tudo.
set -euo pipefail
cd "$(dirname "$0")"
# Tudo o que este script grava (Caddyfile com a chave do painel, compose com tokens) fica só para o root.
umask 077

CONF=clinicas.conf
[ -f "$CONF" ] || { echo "Arquivo $CONF não existe. Use ./nova-clinica.sh para cadastrar a primeira clínica."; exit 1; }

# Segredos do servidor em deploy/.env (fora do git; o Docker Compose lê sozinho): token interno do painel e acesso ao painel.
if [ ! -f .env ]; then
  echo "SUPORTE_TOKEN='$(openssl rand -hex 32)'" > .env
  chmod 600 .env
fi
# shellcheck disable=SC1091
. ./.env
# Chave que só o Caddy envia ao painel: sem ela o painel não responde, nem de dentro do servidor.
if [ -z "${PAINEL_CHAVE:-}" ]; then
  echo "PAINEL_CHAVE='$(openssl rand -hex 32)'" >> .env
  . ./.env
fi
mkdir -p backups && chgrp 1000 backups 2>/dev/null || true; chmod 750 backups
chmod 700 clinicas 2>/dev/null || true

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

# O endereço /mcp (assistentes de IA externos com acesso total) fica fechado, a menos que
# MCP_PUBLICO=1 esteja no deploy/.env.
if [ "${MCP_PUBLICO:-0}" = "1" ]; then MCP_BLOQUEIO=""; else MCP_BLOQUEIO="  respond /mcp* 404"; fi
: > servicos.tmp
redes=""
n=0
while read -r slug dominio _; do
  [[ -z "${slug:-}" || "$slug" == \#* ]] && continue
  [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "Identificador inválido: $slug"; exit 1; }
  [[ "${dominio:-}" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Domínio inválido para $slug: ${dominio:-}"; exit 1; }
  mkdir -p "clinicas/$slug"
  chown 1000:1000 "clinicas/$slug" 2>/dev/null || true
  chmod 700 "clinicas/$slug"   # banco, chaves e sessão do WhatsApp: só o dono do container lê
  # Token do painel próprio de cada clínica (derivado do mestre): uma clínica não sabe o da outra.
  token_clinica=$(printf '%s' "$slug" | openssl dgst -sha256 -hmac "$SUPORTE_TOKEN" -r | cut -d' ' -f1)
  cat >> Caddyfile.tmp <<CADDY

$dominio {
  encode gzip
  # O relatório de suporte só é lido pelo painel, pela rede interna. Pela internet: não existe.
  respond /api/suporte/* 404
  # A conta de administrador é criada pelo ./nova-clinica.sh por dentro do servidor;
  # pela internet ninguém consegue "chegar primeiro" e criar a conta.
  respond /api/auth/setup* 404
$MCP_BLOQUEIO
  reverse_proxy zf-$slug:4180
}
CADDY
  redes="$redes rede-$slug"
  cat >> servicos.tmp <<YML
  zf-$slug:
    image: closrflow:latest
    init: true
    restart: unless-stopped
    environment:
      APP_URL: "https://$dominio"
      CLOSRFLOW_SEM_EXEMPLOS: "1"
      CLOSRFLOW_SUPORTE_TOKEN: "$token_clinica"
    volumes:
      - ./clinicas/$slug:/app/data
    # Cada clínica numa rede própria: uma não enxerga a outra.
    networks: [rede-$slug]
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
  reverse_proxy painel:8080 {
    header_up X-Painel-Chave "$PAINEL_CHAVE"
  }
}
CADDY
  cat >> servicos.tmp <<'YML'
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
    networks: [REDES_TODAS]
YML
fi

# Lista YAML com todas as redes das clínicas (Caddy e painel participam de todas)
lista=$(echo $redes | sed 's/ /, /g')
{
  echo "# Arquivo gerado por gerar.sh — não edite à mão."
  echo "name: closrflow"
  echo "services:"
  echo "  caddy:"
  echo "    image: caddy:2"
  echo "    restart: unless-stopped"
  echo '    ports: ["80:80", "443:443", "443:443/udp"]'
  echo "    volumes:"
  echo "      - ./Caddyfile:/etc/caddy/Caddyfile:ro"
  echo "      - caddy_data:/data"
  echo "      - caddy_config:/config"
  [ -n "$lista" ] && echo "    networks: [$lista]"
  if [ -n "$lista" ]; then sed "s/REDES_TODAS/$lista/" servicos.tmp; else sed "/networks: \[REDES_TODAS\]/d" servicos.tmp; fi
  echo "volumes:"
  echo "  caddy_data:"
  echo "  caddy_config:"
  if [ -n "$lista" ]; then
    echo "networks:"
    for r in $redes; do echo "  $r: {}"; done
  fi
} > docker-compose.yml.tmp
rm -f servicos.tmp

# Reescreve no lugar (sem trocar o arquivo): o Caddy monta este arquivo e só enxerga o mesmo inode.
touch Caddyfile
cat Caddyfile.tmp > Caddyfile && rm -f Caddyfile.tmp
mv docker-compose.yml.tmp docker-compose.yml
chmod 600 Caddyfile docker-compose.yml
docker compose up -d --remove-orphans   # lê SUPORTE_TOKEN e afins de deploy/.env
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
echo "Pronto: $n clínica(s) no ar."
