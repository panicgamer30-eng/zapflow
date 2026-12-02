// Transcrição de áudios recebidos no WhatsApp.
// Só funciona quando a clínica salva uma chave em Configurações → Conexões → Transcrição
// (é opt-in: sem provedor ativo, nada sai do servidor). O áudio do paciente é enviado
// ao provedor escolhido, sob os termos dele.
import fs from 'node:fs';
import path from 'node:path';
import { getSetting, uid } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { AUDIO_DIR } from './voice.mjs';

const MAX_BYTES = 25 * 1024 * 1024; // limite de Groq/OpenAI
const TIMEOUT_MS = 60_000;

const DEFAULT_MODELS = {
  groq: 'whisper-large-v3-turbo',
  openai: 'gpt-4o-mini-transcribe',
  elevenlabs: 'scribe_v1',
  deepgram: 'nova-3',
};

/** Provedor de transcrição ativo e com chave salva, ou null. */
export function getTranscriptionProvider() {
  const store = getSetting('garimpo_connections', { active: {}, providers: {} }) || {};
  const id = store.active?.transcricao;
  if (!id || !DEFAULT_MODELS[id]) return null;
  const cfg = getDecryptedConnectionConfig('transcricao', id);
  if (!cfg.chave) return null;
  return { id, key: cfg.chave, model: cfg.modelo || DEFAULT_MODELS[id] };
}

function extFor(mimetype = '') {
  const m = mimetype.toLowerCase();
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('amr')) return 'amr';
  if (m.includes('wav')) return 'wav';
  if (m.includes('webm')) return 'webm';
  return 'ogg';
}

/** Salva o áudio recebido em data/audio e devolve a URL servida pelo app. */
export function saveInboundAudio(buffer, mimetype) {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const file = `in_${uid('aud')}.${extFor(mimetype)}`;
  fs.writeFileSync(path.join(AUDIO_DIR, file), buffer);
  return { audioUrl: `/api/audio/${file}`, file };
}

async function postJson(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = out?.error?.message || out?.detail?.message || out?.err_msg || out?.message || `HTTP ${r.status}`;
      throw new Error(String(msg));
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

function audioForm(buffer, mimetype, fields) {
  const form = new FormData();
  const type = (mimetype || 'audio/ogg').split(';')[0];
  form.append('file', new Blob([buffer], { type }), `audio.${extFor(mimetype)}`);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return form;
}

/**
 * Transcreve um áudio. Retorna { ok, text, provider } ou { ok:false, error }.
 * Nunca lança: falha de transcrição não pode derrubar o recebimento da mensagem.
 */
export async function transcribeAudio(buffer, mimetype) {
  const p = getTranscriptionProvider();
  if (!p) return { ok: false, error: 'Transcrição desligada (nenhum provedor em Conexões → Transcrição).' };
  if (!buffer?.length) return { ok: false, provider: p.id, error: 'Áudio vazio.' };
  if (buffer.length > MAX_BYTES) return { ok: false, provider: p.id, error: 'Áudio maior que 25 MB.' };
  try {
    let text = '';
    if (p.id === 'groq' || p.id === 'openai') {
      const base = p.id === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1';
      const out = await postJson(`${base}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${p.key}` },
        body: audioForm(buffer, mimetype, { model: p.model, language: 'pt', response_format: 'json' }),
      });
      text = out.text;
    } else if (p.id === 'elevenlabs') {
      const out = await postJson('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': p.key },
        body: audioForm(buffer, mimetype, { model_id: p.model, language_code: 'por' }),
      });
      text = out.text;
    } else if (p.id === 'deepgram') {
      const qs = new URLSearchParams({ model: p.model, language: 'pt-BR', smart_format: 'true' });
      const out = await postJson(`https://api.deepgram.com/v1/listen?${qs}`, {
        method: 'POST',
        headers: { Authorization: `Token ${p.key}`, 'Content-Type': (mimetype || 'audio/ogg').split(';')[0] },
        body: buffer,
      });
      text = out?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    }
    text = String(text || '').trim();
    if (!text) return { ok: false, provider: p.id, error: 'O provedor não reconheceu fala no áudio.' };
    return { ok: true, provider: p.id, text };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'Tempo esgotado ao transcrever.' : err?.message || 'Falha ao transcrever.';
    return { ok: false, provider: p.id, error: msg };
  }
}

/** Testa a chave do provedor com uma chamada leve (sem enviar áudio). */
export async function testTranscriptionProvider(providerId) {
  const cfg = getDecryptedConnectionConfig('transcricao', providerId);
  if (!cfg.chave) return { ok: false, error: 'Salve a chave de API antes de testar.' };
  const checks = {
    groq: ['https://api.groq.com/openai/v1/models', { Authorization: `Bearer ${cfg.chave}` }],
    openai: ['https://api.openai.com/v1/models', { Authorization: `Bearer ${cfg.chave}` }],
    elevenlabs: ['https://api.elevenlabs.io/v1/user', { 'xi-api-key': cfg.chave }],
    deepgram: ['https://api.deepgram.com/v1/projects', { Authorization: `Token ${cfg.chave}` }],
  };
  const c = checks[providerId];
  if (!c) return { ok: false, error: 'Provedor de transcrição desconhecido.' };
  try {
    const r = await fetch(c[0], { headers: c[1], signal: AbortSignal.timeout(15_000) });
    if (r.ok) return { ok: true, message: 'Chave válida. Os áudios recebidos no WhatsApp serão transcritos.' };
    return { ok: false, error: r.status === 401 || r.status === 403 ? 'Chave recusada pelo provedor.' : `Provedor respondeu HTTP ${r.status}.` };
  } catch (err) {
    return { ok: false, error: `Não consegui falar com o provedor: ${err?.message || err}` };
  }
}
