// Relatório de suporte para o painel do revendedor.
// Só números agregados: nenhum nome, telefone, conversa ou áudio de paciente sai daqui.
// Ligado apenas quando CLOSRFLOW_SUPORTE_TOKEN está definido; o Caddy bloqueia /api/suporte/
// para quem vem da internet, então só o painel (rede interna do Docker) alcança esta rota.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, getSetting } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function tokenOk(req) {
  const expected = String(process.env.CLOSRFLOW_SUPORTE_TOKEN || '');
  const header = String(req.headers.authorization || '');
  const got = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!expected || !got) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(got).digest();
  return crypto.timingSafeEqual(a, b);
}

function dirSizeMb(dir) {
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch {} }
    }
  };
  walk(dir);
  return Number((total / 1048576).toFixed(1));
}

function fileMb(...files) {
  let total = 0;
  for (const f of files) { try { total += fs.statSync(f).size; } catch {} }
  return Number((total / 1048576).toFixed(1));
}

const one = (sql, ...p) => db.prepare(sql).get(...p) || {};

export function buildSupportReport({ days = 30, getWhatsAppStatus } = {}) {
  const win = Math.max(1, Math.min(365, Number(days) || 30));
  const since = new Date(Date.now() - win * 86400_000).toISOString();
  const since7 = new Date(Date.now() - 7 * 86400_000).toISOString();

  const wa = (() => { try { return getWhatsAppStatus?.() || {}; } catch { return {}; } })();
  const lastIn = one("SELECT max(created_at) t FROM messages WHERE sender = 'client'").t || null;
  const lastOut = one("SELECT max(created_at) t FROM messages WHERE sender IN ('ai','human')").t || null;

  const msgs = one(
    `SELECT
       sum(sender = 'client') recebidas,
       sum(sender IN ('ai','human')) enviadas,
       sum(sender = 'ai' AND json_extract(meta_json, '$.automatica') = 1) automaticas,
       sum(sender = 'ai' AND coalesce(json_extract(meta_json, '$.automatica'), 0) = 0) ia,
       count(DISTINCT CASE WHEN sender = 'client' THEN contact_id END) conversas
     FROM messages WHERE created_at >= ?`,
    since
  );

  const aud = one(
    `SELECT
       count(*) recebidos,
       sum(json_extract(meta_json, '$.transcription') IS NOT NULL) transcritos,
       sum(json_extract(meta_json, '$.transcriptionError') IS NOT NULL) semTranscricao,
       sum(coalesce(json_extract(meta_json, '$.seconds'), 0)) segundos
     FROM messages WHERE sender = 'client' AND json_extract(meta_json, '$.inboundAudio') = 1 AND created_at >= ?`,
    since
  );
  const audPorProvedor = db
    .prepare(
      `SELECT json_extract(meta_json, '$.transcriptionProvider') provedor, count(*) qtd,
              sum(coalesce(json_extract(meta_json, '$.seconds'), 0)) segundos
       FROM messages WHERE sender = 'client' AND json_extract(meta_json, '$.transcriptionProvider') IS NOT NULL
         AND created_at >= ? GROUP BY 1`
    )
    .all(since)
    .map((r) => ({ provedor: r.provedor, qtd: r.qtd, minutos: Number((r.segundos / 60).toFixed(1)) }));
  // Falha por chave/provedor fora do ar (não conta "transcrição desligada", que é escolha da clínica).
  const audFalhas = one(
    `SELECT count(*) n FROM messages WHERE sender = 'client' AND created_at >= ?
       AND json_extract(meta_json, '$.transcriptionError') IS NOT NULL
       AND json_extract(meta_json, '$.transcriptionError') NOT LIKE 'Transcrição desligada%'`,
    since
  ).n || 0;

  const store = getSetting('garimpo_connections', { active: {} }) || {};
  const aiCfg = getSetting('ai_config', {}) || {};

  let ia = { chamadas: 0, erros: 0, tokensEntrada: 0, tokensSaida: 0, custoBrl: 0, porProvedor: [] };
  try {
    const t = one(
      `SELECT sum(calls_count) chamadas, sum(status <> 'ok') erros, sum(input_tokens) ent, sum(output_tokens) sai,
              sum(coalesce(confirmed_cost_brl_micro, estimated_cost_brl_micro, 0)) micro
       FROM ai_usage_events WHERE created_at >= ?`,
      since
    );
    ia = {
      chamadas: t.chamadas || 0,
      erros: t.erros || 0,
      tokensEntrada: t.ent || 0,
      tokensSaida: t.sai || 0,
      custoBrl: Number(((t.micro || 0) / 1_000_000).toFixed(2)),
      porProvedor: db
        .prepare(
          `SELECT provider provedor, used_model modelo, sum(calls_count) chamadas,
                  sum(coalesce(confirmed_cost_brl_micro, estimated_cost_brl_micro, 0)) micro
           FROM ai_usage_events WHERE created_at >= ? GROUP BY 1, 2 ORDER BY micro DESC LIMIT 8`
        )
        .all(since)
        .map((r) => ({ provedor: r.provedor, modelo: r.modelo, chamadas: r.chamadas, custoBrl: Number((r.micro / 1_000_000).toFixed(2)) })),
    };
  } catch {
    // tabela de consumo ainda não criada nesta instalação
  }

  const etapas = getSetting('commercial_stages', []) || [];
  const porEtapa = new Map(db.prepare('SELECT stage, count(*) n FROM contacts GROUP BY stage').all().map((r) => [r.stage, r.n]));
  const funil = etapas.map((s) => ({ etapa: s.id, rotulo: s.label, qtd: porEtapa.get(s.id) || 0 }));

  // Últimas 24 h: base dos alertas de falha (o período escolhido no painel não serve para alertar).
  const since24 = new Date(Date.now() - 86400_000).toISOString();
  const aud24 = one(
    `SELECT count(*) recebidos,
            sum(json_extract(meta_json, '$.transcriptionError') IS NOT NULL
                AND json_extract(meta_json, '$.transcriptionError') NOT LIKE 'Transcrição desligada%') falhas
     FROM messages WHERE sender = 'client' AND json_extract(meta_json, '$.inboundAudio') = 1 AND created_at >= ?`,
    since24
  );
  let ia24 = { chamadas: 0, erros: 0 };
  try {
    const t = one("SELECT sum(calls_count) chamadas, sum(status <> 'ok') erros FROM ai_usage_events WHERE created_at >= ?", since24);
    ia24 = { chamadas: t.chamadas || 0, erros: t.erros || 0 };
  } catch {}

  const ultimoLogin = one("SELECT max(created_at) t FROM auth_audit_log WHERE event = 'login_ok'").t || null;
  const falhasLogin7d = one("SELECT count(*) n FROM auth_audit_log WHERE event = 'login_fail' AND created_at >= ?", since7).n || 0;

  return {
    geradoEm: new Date().toISOString(),
    periodoDias: win,
    instancia: {
      versao: PKG.version,
      build: process.env.CLOSRFLOW_BUILD || null,
      node: process.version,
      ligadoHaHoras: Number((process.uptime() / 3600).toFixed(1)),
      memoriaMb: Math.round(process.memoryUsage().rss / 1048576),
    },
    empresa: (getSetting('workspace_profile', {}) || {}).businessName || null,
    whatsapp: {
      provedor: wa.activeProvider || null,
      oficial: Boolean(wa.official),
      status: wa.status || 'desconhecido',
      conectado: wa.status === 'connected',
      ultimaEntrada: lastIn,
      ultimaSaida: lastOut,
    },
    uso: {
      mensagensRecebidas: msgs.recebidas || 0,
      mensagensEnviadas: msgs.enviadas || 0,
      respostasAutomaticas: msgs.automaticas || 0,
      respostasIA: msgs.ia || 0,
      conversasAtivas: msgs.conversas || 0,
      contatosNovos: one('SELECT count(*) n FROM contacts WHERE created_at >= ?', since).n || 0,
      contatosTotal: one('SELECT count(*) n FROM contacts').n || 0,
    },
    audio: {
      provedorAtivo: store.active?.transcricao || null,
      recebidos: aud.recebidos || 0,
      transcritos: aud.transcritos || 0,
      semTranscricao: aud.semTranscricao || 0,
      falhas: audFalhas,
      minutos: Number(((aud.segundos || 0) / 60).toFixed(1)),
      porProvedor: audPorProvedor,
    },
    ia: { ...ia, configurada: Boolean(store.active?.ia || aiCfg.apiKey) },
    funil,
    ultimas24h: {
      audiosRecebidos: aud24.recebidos || 0,
      falhasTranscricao: aud24.falhas || 0,
      chamadasIA: ia24.chamadas,
      errosIA: ia24.erros,
    },
    acessos: { ultimoLogin, falhasLogin7d },
    armazenamento: {
      bancoMb: fileMb(path.join(DATA_DIR, 'crm.sqlite'), path.join(DATA_DIR, 'crm.sqlite-wal')),
      audiosMb: dirSizeMb(path.join(DATA_DIR, 'audio')),
      midiasMb: dirSizeMb(path.join(DATA_DIR, 'media')),
    },
  };
}

export function registerSupportRoutes(app, deps = {}) {
  app.get('/api/suporte/resumo', (req, res) => {
    // Sem token configurado a rota nem existe; token errado recebe a mesma resposta.
    if (!tokenOk(req)) return res.status(404).json({ error: 'Não encontrado.' });
    try {
      res.json(buildSupportReport({ days: req.query?.dias, getWhatsAppStatus: deps.getWhatsAppStatus }));
    } catch (err) {
      console.error('[suporte] falha ao montar relatório:', err?.message || err);
      res.status(500).json({ error: 'Falha ao montar o relatório.' });
    }
  });
}
