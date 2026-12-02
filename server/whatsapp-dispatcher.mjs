import crypto from 'crypto';
import { getSetting } from './db.mjs';
import { getDecryptedConnectionConfig, getWebhookToken } from './garimpo-system.mjs';
import { sendWhatsAppText as sendBaileysText, getWhatsAppStatus } from './baileys.mjs';

function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function getActiveWhatsAppProvider() {
  const store = getSetting('garimpo_connections', {}) || {};
  const explicit = store.active?.whatsapp;
  if (explicit) return explicit;
  const metaCfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (metaCfg.phoneNumberId && metaCfg.token) return 'meta';
  return 'baileys';
}

export async function sendWhatsAppTextUnified(phone, text) {
  const digits = cleanDigits(phone);
  if (!digits || !text) return { sent: false, reason: 'Telefone ou mensagem vazios.' };

  const provider = getActiveWhatsAppProvider();

  if (provider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (!cfg.phoneNumberId || !cfg.token) {
      return { sent: false, provider: 'meta', reason: 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).' };
    }
    try {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: digits,
          type: 'text',
          text: { preview_url: false, body: String(text) },
        }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          sent: false,
          provider: 'meta',
          reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}`,
        };
      }
      return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
    } catch (err) {
      return { sent: false, provider: 'meta', reason: err?.message || 'Erro de rede na Meta Cloud API.' };
    }
  }

  if (provider === 'evolution') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'evolution');
    if (!cfg.url || !cfg.apiKey || !cfg.instancia) {
      return { sent: false, provider: 'evolution', reason: 'Evolution API incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'evolution', reason: `Evolution HTTP ${resp.status}` };
      return { sent: true, provider: 'evolution', official: false };
    } catch (err) {
      return { sent: false, provider: 'evolution', reason: err?.message || 'Erro Evolution API' };
    }
  }

  if (provider === 'zapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'zapi');
    if (!cfg.instancia || !cfg.token) {
      return { sent: false, provider: 'zapi', reason: 'Z-API incompleta.' };
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.clientToken) headers['Client-Token'] = cfg.clientToken;
      const resp = await fetch(
        `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: digits, message: String(text) }),
          signal: AbortSignal.timeout(12000),
        }
      );
      if (!resp.ok) return { sent: false, provider: 'zapi', reason: `Z-API HTTP ${resp.status}` };
      return { sent: true, provider: 'zapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'zapi', reason: err?.message || 'Erro Z-API' };
    }
  }

  if (provider === 'uazapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'uazapi');
    if (!cfg.url || !cfg.token) {
      return { sent: false, provider: 'uazapi', reason: 'UAZAPI incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: cfg.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'uazapi', reason: `UAZAPI HTTP ${resp.status}` };
      return { sent: true, provider: 'uazapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'uazapi', reason: err?.message || 'Erro UAZAPI' };
    }
  }

  if (provider === 'waha') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'waha');
    if (!cfg.url) {
      return { sent: false, provider: 'waha', reason: 'WAHA não configurado.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      const resp = await fetch(`${base}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session: cfg.session || 'default',
          chatId: `${digits}@c.us`,
          text: String(text),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'waha', reason: `WAHA HTTP ${resp.status}` };
      return { sent: true, provider: 'waha', official: false };
    } catch (err) {
      return { sent: false, provider: 'waha', reason: err?.message || 'Erro WAHA' };
    }
  }

  // Fallback: Baileys local (não oficial)
  const res = await sendBaileysText(phone, text);
  return { ...res, provider: 'baileys', official: false };
}

export function getWhatsAppStatusUnified() {
  const base = getWhatsAppStatus();
  const activeProvider = getActiveWhatsAppProvider();
  if (activeProvider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const configured = Boolean(cfg.phoneNumberId && cfg.token);
    return {
      ...base,
      activeProvider: 'meta',
      official: true,
      status: configured ? 'connected' : 'disconnected',
      connectedUser: configured ? { id: cfg.phoneNumberId, name: `Meta Cloud API (${cfg.phoneNumberId})` } : null,
    };
  }
  return {
    ...base,
    activeProvider,
    official: false,
  };
}

/** Baixa uma mídia recebida pela Cloud API (2 passos: id → URL assinada → bytes). */
async function downloadMetaMedia(mediaId) {
  const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (!cfg.token || !mediaId) return null;
  const auth = { Authorization: `Bearer ${cfg.token}` };
  const info = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(20_000) });
  if (!info.ok) throw new Error(`Meta media HTTP ${info.status}`);
  const meta = await info.json();
  if (!meta?.url) throw new Error('Meta não devolveu a URL da mídia.');
  const file = await fetch(meta.url, { headers: auth, signal: AbortSignal.timeout(60_000) });
  if (!file.ok) throw new Error(`Download da mídia HTTP ${file.status}`);
  return { buffer: Buffer.from(await file.arrayBuffer()), mimetype: meta.mime_type || 'audio/ogg' };
}

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage }) {
  // Official Meta Cloud API Webhook Verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const igual = (a, b) =>
      crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
    if (mode === 'subscribe' && cfg.verifyToken && token && igual(token, cfg.verifyToken)) {
      return res.status(200).type('text/plain').send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verify token inválido para o webhook da Meta.' });
  });

  // Official Meta Cloud API Webhook Receiver (+ generic JSON webhook for Evolution/Z-API/WAHA)
  app.post('/api/whatsapp/webhook', async (req, res) => {
    try {
      const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
      // Autorização: a chave do webhook (?token= ou cabeçalho X-Webhook-Token) OU a assinatura
      // HMAC válida da Meta (App Secret). Sem uma das duas, a mensagem é recusada.
      const sameText = (a, b) => {
        const x = crypto.createHash('sha256').update(String(a)).digest();
        const y = crypto.createHash('sha256').update(String(b)).digest();
        return crypto.timingSafeEqual(x, y);
      };
      const given = String(req.query?.token || req.headers['x-webhook-token'] || '');
      const tokenOk = Boolean(given) && sameText(given, getWebhookToken());
      const sig = req.headers['x-hub-signature-256'];
      let sigOk = false;
      if (cfg.appSecret && sig && req.rawBody) {
        const expected = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(req.rawBody).digest('hex');
        if (!sameText(sig, expected)) return res.status(401).json({ error: 'Assinatura X-Hub-Signature-256 inválida.' });
        sigOk = true;
      }
      if (!tokenOk && !sigOk) {
        return res.status(401).json({ error: 'Webhook não autorizado. Use o endereço com a chave mostrado em Configurações → Conexões → WhatsApp.' });
      }

      const body = req.body || {};
      // 1) Official Meta Cloud API payload
      if (Array.isArray(body.entry)) {
        for (const entry of body.entry) {
          for (const change of entry.changes || []) {
            const val = change.value || {};
            const contacts = val.contacts || [];
            for (const msg of val.messages || []) {
              const from = cleanDigits(msg.from);
              const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
              let audio = null;
              if (msg.type === 'audio' && msg.audio?.id) {
                try {
                  audio = await downloadMetaMedia(msg.audio.id);
                } catch (err) {
                  console.error('[meta] não consegui baixar o áudio:', err?.message || err);
                }
              }
              if (!from || (!text && !audio)) continue;
              const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
              if (typeof onIncomingMessage === 'function') {
                await onIncomingMessage({ phone: from, name: contactName, text, audio, waId: msg.id, provider: 'meta' });
              }
            }
          }
        }
        return res.status(200).json({ ok: true, provider: 'meta' });
      }

      // 2) Generic webhook payload (Evolution / Z-API / UAZAPI / WAHA)
      const phone = cleanDigits(body.phone || body.from || body.data?.key?.remoteJid || '');
      const text =
        body.text?.message ||
        body.message?.conversation ||
        body.data?.message?.conversation ||
        body.data?.message?.extendedTextMessage?.text ||
        body.body ||
        '';
      if (phone && text && typeof onIncomingMessage === 'function') {
        await onIncomingMessage({
          phone,
          name: body.pushName || body.senderName || phone,
          text: String(text),
          provider: getActiveWhatsAppProvider(),
        });
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}
