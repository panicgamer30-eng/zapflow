#!/usr/bin/env bash
# Cadastra uma clínica nova, sobe a instância e já cria a conta de administrador
# (assim ninguém consegue criar a conta antes da clínica).
# Uso: ./nova-clinica.sh identificador dominio email-do-responsavel "Nome do responsável"
set -euo pipefail
cd "$(dirname "$0")"

slug="${1:-}"; dominio="${2:-}"; email="${3:-}"; nome="${4:-}"
if [ -z "$slug" ] || [ -z "$dominio" ] || [ -z "$email" ] || [ -z "$nome" ]; then
  echo 'Uso: ./nova-clinica.sh identificador dominio email "Nome do responsável"'; exit 1
fi
touch clinicas.conf
if awk -v s="$slug" '$1==s' clinicas.conf | grep -q .; then echo "Já existe uma clínica '$slug'."; exit 1; fi
echo "$slug $dominio" >> clinicas.conf
./gerar.sh

echo "Esperando a instância de $slug ficar pronta..."
for _ in $(seq 1 60); do
  st=$(docker inspect -f '{{.State.Health.Status}}' "zapflow-zf-$slug-1" 2>/dev/null || true)
  [ "$st" = "healthy" ] && break
  sleep 2
done

senha="Zf$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)7"
docker compose exec -T -e ZF_NOME="$nome" -e ZF_EMAIL="$email" -e ZF_SENHA="$senha" "zf-$slug" node -e '
fetch("http://127.0.0.1:4180/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: process.env.ZF_NOME, email: process.env.ZF_EMAIL, password: process.env.ZF_SENHA }) })
  .then(async (r) => { const o = await r.json().catch(() => ({})); if (!r.ok) { console.error(o.error || r.status); process.exit(1); } })
  .catch((e) => { console.error(e.message); process.exit(1); });'

cat <<MSG

Clínica '$slug' no ar em https://$dominio
  Login: $email
  Senha provisória: $senha

Entregue a senha à clínica por um canal seguro e peça para trocá-la no primeiro acesso
(menu do usuário → alterar senha). Esta senha não fica salva em nenhum arquivo.
MSG
