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
# Valida antes de gravar: uma linha errada no clinicas.conf travaria o gerar.sh, o backup e os alertas.
[[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "Identificador inválido: use letras minúsculas, números e hífen (ex.: capilar-centro)."; exit 1; }
[[ "$dominio" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Domínio inválido: $dominio"; exit 1; }
[[ "$email" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || { echo "E-mail inválido: $email"; exit 1; }
touch clinicas.conf
if awk -v s="$slug" '$1==s' clinicas.conf | grep -q .; then echo "Já existe uma clínica '$slug'."; exit 1; fi
if awk -v d="$dominio" '$2==d' clinicas.conf | grep -q .; then echo "O domínio $dominio já está em uso por outra clínica."; exit 1; fi
# Dados de uma clínica antiga com o mesmo identificador não podem ir parar na nova.
if [ -e "clinicas/$slug" ]; then
  echo "Já existe uma pasta clinicas/$slug (de uma clínica removida?). Mova ou apague essa pasta antes, ou use outro identificador."; exit 1
fi
echo "$slug $dominio" >> clinicas.conf
./gerar.sh

echo "Esperando a instância de $slug ficar pronta..."
for _ in $(seq 1 60); do
  st=$(docker inspect -f '{{.State.Health.Status}}' "closrflow-zf-$slug-1" 2>/dev/null || true)
  [ "$st" = "healthy" ] && break
  sleep 2
done

senha="Zf$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)7"
docker compose exec -T -e ZF_NOME="$nome" -e ZF_EMAIL="$email" -e ZF_SENHA="$senha" "zf-$slug" node -e '
fetch("http://127.0.0.1:4180/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: process.env.ZF_NOME, email: process.env.ZF_EMAIL, password: process.env.ZF_SENHA }) })
  .then(async (r) => { const o = await r.json().catch(() => ({})); if (!r.ok) { console.error(o.error || r.status); process.exit(1); } })
  .catch((e) => { console.error(e.message); process.exit(1); });'

# A senha acima é provisória: a clínica cria a própria no primeiro acesso.
./usuario.sh "$slug" exigir-troca "$email" >/dev/null

# Login de suporte técnico do revendedor (configure SUPORTE_EMAIL e SUPORTE_NOME no deploy/.env)
[ -f .env ] && . ./.env
suporte_msg=""
if [ -n "${SUPORTE_EMAIL:-}" ]; then
  if senha_sup=$(./usuario.sh "$slug" criar suporte "$SUPORTE_EMAIL" "${SUPORTE_NOME:-Suporte técnico}" 2>&1); then
    suporte_msg="
  Seu login de suporte: $SUPORTE_EMAIL
  Senha provisória:     $senha_sup
  (perfil Suporte técnico: configurações sem dados de pacientes)"
  else
    suporte_msg="
  Não consegui criar o login de suporte: $senha_sup"
  fi
fi

cat <<MSG

Clínica '$slug' no ar em https://$dominio
  Administrador da clínica: $email
  Senha provisória:         $senha
$suporte_msg

Entregue as senhas por um canal seguro. No primeiro acesso o sistema obriga a criar uma
senha própria. Nenhuma senha fica salva em arquivo.
MSG
