#!/usr/bin/env bash
# Configura os avisos do painel (o painel precisa estar ligado: ./painel.sh).
# Uso:
#   ./alertas.sh email        → e-mail pelo Resend ou Brevo
#   ./alertas.sh whatsapp     → WhatsApp no seu número pelo CallMeBot
#   ./alertas.sh telegram     → Telegram por um bot seu
#   ./alertas.sh webhook      → POST em JSON para n8n, Zapier, Make, Evolution API…
#   ./alertas.sh resumo 8     → resumo diário às 8 h (horário de Brasília); "resumo off" desliga
#   ./alertas.sh desligar email|whatsapp|telegram|webhook
#   ./alertas.sh testar       → envia um aviso de teste por todos os canais ativos
#   ./alertas.sh status       → mostra os canais configurados (sem mostrar chaves)
# As chaves são pedidas sem aparecer na tela e ficam só em deploy/.env.
set -euo pipefail
cd "$(dirname "$0")"
umask 077   # .env e temporários com chaves: só o root lê
[ -f .env ] || { echo "Ligue o painel antes: ./painel.sh painel.seudominio.com.br"; exit 1; }

definir() { # definir CHAVE valor  (grava em .env com aspas simples)
  local k="$1" v="$2"
  [[ "$v" != *"'"* ]] || { echo "O valor de $k não pode conter aspas simples."; exit 1; }
  grep -v -E "^$k=" .env > .env.tmp || true
  [ -n "$v" ] && echo "$k='$v'" >> .env.tmp
  mv .env.tmp .env; chmod 600 .env
}
apagar() { for k in "$@"; do definir "$k" ""; done; }
perguntar() { local __v; read -r -p "$1: " __v; echo "$__v"; }
segredo() { local __v; read -r -s -p "$1 (não aparece na tela): " __v; echo >&2; echo "$__v"; }
aplicar() { local out; out=$(./gerar.sh 2>&1) || { echo "$out"; exit 1; }; echo "Pronto. Teste com: ./alertas.sh testar"; }

case "${1:-status}" in
  email)
    echo "Crie uma conta grátis no Resend (resend.com) ou no Brevo (brevo.com), verifique o domínio do remetente e gere uma chave de API."
    prov=$(perguntar "Provedor [resend/brevo]")
    de=$(perguntar "Remetente (ex.: alertas@seudominio.com.br)")
    para=$(perguntar "Enviar para (um ou mais e-mails separados por vírgula)")
    chave=$(segredo "Chave de API")
    case "$prov" in
      resend) definir RESEND_API_KEY "$chave"; apagar BREVO_API_KEY ;;
      brevo)  definir BREVO_API_KEY "$chave"; apagar RESEND_API_KEY ;;
      *) echo "Provedor deve ser resend ou brevo."; exit 1 ;;
    esac
    definir ALERTA_EMAIL_DE "$de"; definir ALERTA_EMAIL_PARA "$para"; aplicar ;;
  whatsapp)
    echo "No seu WhatsApp, adicione o contato do CallMeBot e mande a mensagem de ativação,"
    echo "como explicado em https://www.callmebot.com/blog/free-api-whatsapp-messages/ ."
    echo "Ele responde com a sua apikey. É um serviço gratuito e não oficial, para uso pessoal."
    fone=$(perguntar "Seu número com DDI e DDD, só números (ex.: 5511999998888)")
    [[ "$fone" =~ ^[0-9]{10,15}$ ]] || { echo "Número inválido."; exit 1; }
    chave=$(segredo "apikey do CallMeBot")
    definir CALLMEBOT_FONE "$fone"; definir CALLMEBOT_APIKEY "$chave"; aplicar ;;
  telegram)
    echo "Crie um bot com o @BotFather, mande uma mensagem para ele e descubra seu chat_id"
    echo "(por exemplo com o @userinfobot)."
    tok=$(segredo "Token do bot")
    chat=$(perguntar "chat_id")
    definir TELEGRAM_BOT_TOKEN "$tok"; definir TELEGRAM_CHAT_ID "$chat"; aplicar ;;
  webhook)
    url=$(perguntar "URL que vai receber o POST (https://…)")
    [[ "$url" =~ ^https?:// ]] || { echo "URL inválida."; exit 1; }
    definir ALERTA_WEBHOOK_URL "$url"; aplicar ;;
  resumo)
    h="${2:-}"
    if [ "$h" = "off" ]; then apagar PAINEL_RESUMO_HORA
    elif [[ "$h" =~ ^([0-9]|1[0-9]|2[0-3])$ ]]; then definir PAINEL_RESUMO_HORA "$h"
    else echo "Uso: ./alertas.sh resumo 8   (ou: ./alertas.sh resumo off)"; exit 1; fi
    aplicar ;;
  desligar)
    case "${2:-}" in
      email) apagar RESEND_API_KEY BREVO_API_KEY ALERTA_EMAIL_DE ALERTA_EMAIL_PARA ;;
      whatsapp) apagar CALLMEBOT_FONE CALLMEBOT_APIKEY ;;
      telegram) apagar TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID ;;
      webhook) apagar ALERTA_WEBHOOK_URL ;;
      *) echo "Uso: ./alertas.sh desligar email|whatsapp|telegram|webhook"; exit 1 ;;
    esac
    out=$(./gerar.sh 2>&1) || { echo "$out"; exit 1; }; echo "Canal desligado." ;;
  testar)
    docker compose exec -T painel node -e '
      fetch("http://127.0.0.1:8080/api/alertas/testar", { method: "POST", headers: { "X-Painel": "1", "X-Painel-Chave": process.env.PAINEL_CHAVE || "" } })
        .then((r) => r.json()).then((o) => {
          if (o.erro) { console.log(o.erro); process.exit(1); }
          for (const r of o.resultados) console.log(`${r.canal}: ${r.ok ? "enviado" : "falhou (" + r.erro + ")"}`);
          process.exit(o.resultados.every((r) => r.ok) ? 0 : 1);
        }).catch((e) => { console.log("Painel não respondeu: " + e.message); process.exit(1); });' < /dev/null ;;
  status)
    docker compose exec -T painel node -e '
      fetch("http://127.0.0.1:8080/api/alertas", { headers: { "X-Painel-Chave": process.env.PAINEL_CHAVE || "" } }).then((r) => r.json()).then((a) => {
        console.log(a.canais.length ? "Canais: " + a.canais.map((c) => c.nome + " (" + c.destino + ")").join(", ") : "Nenhum canal configurado.");
        console.log("Resumo diário: " + (a.resumoHora != null ? a.resumoHora + " h" : "desligado"));
        console.log("Problemas avisados e ainda abertos: " + a.abertos.length);
      }).catch((e) => console.log("Painel não respondeu: " + e.message));' < /dev/null ;;
  *) sed -n '2,13p' "$0" ;;
esac
