// Canais de aviso do painel. Todos por HTTP, sem dependências.
// Cada canal só fica ativo se as variáveis dele estiverem no deploy/.env.
// As mensagens citam só a clínica e o problema: nenhum dado de paciente.

const env = (k) => String(process.env[k] || '').trim();
const TIMEOUT = 15_000;

async function http(url, init = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  const txt = await r.text().catch(() => '');
  if (!r.ok) throw new Error(`HTTP ${r.status}${txt ? `: ${txt.slice(0, 160)}` : ''}`);
  return txt;
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const CANAIS = {
  email: {
    nome: 'E-mail',
    ativo: () => Boolean(env('ALERTA_EMAIL_PARA') && env('ALERTA_EMAIL_DE') && (env('RESEND_API_KEY') || env('BREVO_API_KEY'))),
    destino: () => env('ALERTA_EMAIL_PARA'),
    async enviar({ titulo, texto }) {
      const para = env('ALERTA_EMAIL_PARA').split(',').map((s) => s.trim()).filter(Boolean);
      const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${escHtml(texto).replace(/\n/g, '<br>')}</div>`;
      if (env('RESEND_API_KEY')) {
        return http(env('RESEND_URL') || 'https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env('ALERTA_EMAIL_DE'), to: para, subject: titulo, text: texto, html }),
        });
      }
      return http(env('BREVO_URL') || 'https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': env('BREVO_API_KEY'), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender: { email: env('ALERTA_EMAIL_DE') }, to: para.map((email) => ({ email })), subject: titulo, textContent: texto, htmlContent: html }),
      });
    },
  },
  whatsapp: {
    nome: 'WhatsApp (CallMeBot)',
    ativo: () => Boolean(env('CALLMEBOT_FONE') && env('CALLMEBOT_APIKEY')),
    destino: () => env('CALLMEBOT_FONE').replace(/\d(?=\d{4})/g, '•'),
    async enviar({ texto }) {
      const qs = new URLSearchParams({ phone: env('CALLMEBOT_FONE'), text: texto, apikey: env('CALLMEBOT_APIKEY') });
      const out = await http(`${env('CALLMEBOT_URL') || 'https://api.callmebot.com/whatsapp.php'}?${qs}`);
      // O CallMeBot responde 200 mesmo com erro; o texto diz se enfileirou.
      if (/error|invalid|not\s+allowed/i.test(out) && !/queued|sent/i.test(out)) throw new Error(out.replace(/<[^>]+>/g, ' ').trim().slice(0, 160));
      return out;
    },
  },
  telegram: {
    nome: 'Telegram',
    ativo: () => Boolean(env('TELEGRAM_BOT_TOKEN') && env('TELEGRAM_CHAT_ID')),
    destino: () => `chat ${env('TELEGRAM_CHAT_ID')}`,
    async enviar({ texto }) {
      return http(`${env('TELEGRAM_URL') || 'https://api.telegram.org'}/bot${env('TELEGRAM_BOT_TOKEN')}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env('TELEGRAM_CHAT_ID'), text: texto, disable_web_page_preview: true }),
      });
    },
  },
  webhook: {
    nome: 'Webhook',
    ativo: () => Boolean(env('ALERTA_WEBHOOK_URL')),
    destino: () => { try { return new URL(env('ALERTA_WEBHOOK_URL')).host; } catch { return 'URL inválida'; } },
    async enviar({ titulo, texto, eventos }) {
      return http(env('ALERTA_WEBHOOK_URL'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origem: 'painel-closrflow', titulo, texto, eventos: eventos || [] }),
      });
    },
  },
};

export function canaisAtivos() {
  return Object.entries(CANAIS).filter(([, c]) => c.ativo()).map(([id, c]) => ({ id, nome: c.nome, destino: c.destino() }));
}

/** Envia por todos os canais ativos. Nunca lança: devolve o resultado de cada canal. */
export async function notificar(msg) {
  const ativos = Object.entries(CANAIS).filter(([, c]) => c.ativo());
  return Promise.all(
    ativos.map(async ([id, c]) => {
      try {
        await c.enviar(msg);
        return { canal: id, ok: true };
      } catch (err) {
        return { canal: id, ok: false, erro: err?.name === 'TimeoutError' ? 'tempo esgotado' : err?.message || String(err) };
      }
    })
  );
}
