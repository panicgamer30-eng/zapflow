#!/usr/bin/env bash
# Liga o painel do revendedor num domínio seu, com usuário e senha.
# Uso: ./painel.sh painel.seudominio.com.br [usuario]
# Crie antes o registro DNS do tipo A do domínio apontando para este servidor.
set -euo pipefail
cd "$(dirname "$0")"
umask 077   # .env e temporários com chaves: só o root lê
dominio="${1:-}"; usuario="${2:-admin}"
[[ "$dominio" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Uso: ./painel.sh painel.seudominio.com.br [usuario]"; exit 1; }
[[ "$usuario" =~ ^[A-Za-z0-9._-]{3,32}$ ]] || { echo "Usuário inválido (3 a 32 letras, números, . _ -)."; exit 1; }
[ -f clinicas.conf ] || touch clinicas.conf
[ -f .env ] || { echo "SUPORTE_TOKEN='$(openssl rand -hex 32)'" > .env; chmod 600 .env; }

senha="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 20)"
hash="$(docker run --rm caddy:2 caddy hash-password --plaintext "$senha")"
grep -v -E '^(PAINEL_DOMINIO|PAINEL_USUARIO|PAINEL_SENHA_HASH)=' .env > .env.tmp || true
{
  cat .env.tmp
  echo "PAINEL_DOMINIO='$dominio'"
  echo "PAINEL_USUARIO='$usuario'"
  echo "PAINEL_SENHA_HASH='$hash'"
} > .env
rm -f .env.tmp; chmod 600 .env
./gerar.sh

cat <<MSG

Painel no ar em https://$dominio
  Usuário: $usuario
  Senha:   $senha

Guarde a senha num gerenciador de senhas: ela não fica salva em nenhum arquivo
(só o hash). Para trocar, rode ./painel.sh de novo.
MSG
