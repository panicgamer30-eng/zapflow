// Painel do revendedor: consulta o relatório de suporte de cada clínica pela rede interna
// do Docker e mostra estado, consumo e métricas. Sem dependências além do Node.
// O acesso pela internet passa pelo Caddy, com usuário e senha (basic_auth).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.SUPORTE_TOKEN || '';
const CONF = process.env.CLINICAS_CONF || '/config/clinicas.conf';
const BACKUPS = process.env.BACKUPS_DIR || '/backups';
const LIMITE_IA_BRL = Number(process.env.PAINEL_LIMITE_IA_BRL || 100);
const DOLAR = Number(process.env.PAINEL_DOLAR || 5.5);
const CACHE_MS = 20_000;

// Preço de tabela por minuto de áudio, em dólar (estimativa; confira no provedor).
const PRECO_MIN_USD = {
  groq: 0.04 / 60,
  openai: 0.003,
  elevenlabs: 0.4 / 60,
  deepgram: 0.0043,
  ...(() => { try { return JSON.parse(process.env.PAINEL_PRECOS_JSON || '{}'); } catch { return {}; } })(),
};

function lerClinicas() {
  let txt = '';
  try { txt = fs.readFileSync(CONF, 'utf8'); } catch { return []; }
  return txt
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => { const [slug, dominio] = l.split(/\s+/); return { slug, dominio }; })
    .filter((c) => /^[a-z0-9][a-z0-9-]{1,40}$/.test(c.slug || ''));
}

function ultimoBackup(slug) {
  try {
    const dir = path.join(BACKUPS, slug);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.tar.gz'));
    let melhor = null;
    for (const f of files) {
      const st = fs.statSync(path.join(dir, f));
      if (!melhor || st.mtimeMs > melhor.ms) melhor = { ms: st.mtimeMs, mb: st.size / 1048576 };
    }
    return melhor ? { em: new Date(melhor.ms).toISOString(), mb: Number(melhor.mb.toFixed(1)), quantidade: files.length } : null;
  } catch {
    return null;
  }
}

const horasDesde = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 3600_000 : Infinity);

function alertas(c) {
  const a = [];
  const r = c.relatorio;
  if (!r) {
    a.push({ nivel: 'critico', texto: 'Instância fora do ar ou sem resposta' });
    return a;
  }
  if (!r.whatsapp.conectado) a.push({ nivel: 'critico', texto: 'WhatsApp desconectado' });
  if (horasDesde(c.backup?.em) > 30) a.push({ nivel: 'atencao', texto: c.backup ? 'Último backup há mais de 30 h' : 'Nenhum backup encontrado' });
  if (r.audio.falhas > 0 && r.audio.falhas / Math.max(1, r.audio.recebidos) > 0.2) a.push({ nivel: 'atencao', texto: `Transcrição falhando (${r.audio.falhas} de ${r.audio.recebidos})` });
  if (r.ia.chamadas > 10 && r.ia.erros / r.ia.chamadas > 0.1) a.push({ nivel: 'atencao', texto: `IA com erros (${r.ia.erros} de ${r.ia.chamadas})` });
  if (c.custoTotalBrl > LIMITE_IA_BRL) a.push({ nivel: 'atencao', texto: `Consumo acima de R$ ${LIMITE_IA_BRL} no período` });
  if (r.instancia.memoriaMb > 600) a.push({ nivel: 'atencao', texto: `Memória alta (${r.instancia.memoriaMb} MB)` });
  if (!r.acessos.ultimoLogin) a.push({ nivel: 'info', texto: 'A clínica ainda não entrou no sistema' });
  else if (horasDesde(r.acessos.ultimoLogin) > 24 * 7) a.push({ nivel: 'info', texto: 'Clínica sem entrar no sistema há mais de 7 dias' });
  if (r.acessos.falhasLogin7d >= 10) a.push({ nivel: 'atencao', texto: `${r.acessos.falhasLogin7d} tentativas de login erradas em 7 dias` });
  return a;
}

async function consultar(clinica, dias) {
  const url = `http://zf-${clinica.slug}:4180/api/suporte/resumo?dias=${dias}`;
  const inicio = Date.now();
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { relatorio: await r.json(), respostaMs: Date.now() - inicio, erro: null };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? 'A instância demorou mais de 6 s para responder.'
      : /HTTP 404/.test(err?.message || '') ? 'A instância respondeu, mas o token do painel não confere (rode ./gerar.sh).'
      : 'Sem resposta: a instância está parada, reiniciando ou travada.';
    return { relatorio: null, respostaMs: null, erro: msg };
  }
}

let cache = { chave: '', em: 0, dados: null };

async function painel(dias) {
  const chave = String(dias);
  if (cache.dados && cache.chave === chave && Date.now() - cache.em < CACHE_MS) return cache.dados;
  const clinicas = lerClinicas();
  const itens = await Promise.all(
    clinicas.map(async (c) => {
      const res = await consultar(c, dias);
      const r = res.relatorio;
      const custoTranscricaoBrl = r
        ? Number(r.audio.porProvedor.reduce((s, p) => s + p.minutos * (PRECO_MIN_USD[p.provedor] || 0) * DOLAR, 0).toFixed(2))
        : 0;
      const item = {
        ...c,
        ...res,
        backup: ultimoBackup(c.slug),
        custoTranscricaoBrl,
        custoTotalBrl: Number(((r?.ia.custoBrl || 0) + custoTranscricaoBrl).toFixed(2)),
      };
      item.alertas = alertas(item);
      return item;
    })
  );
  const dados = { geradoEm: new Date().toISOString(), dias, limiteIaBrl: LIMITE_IA_BRL, dolar: DOLAR, clinicas: itens };
  cache = { chave, em: Date.now(), dados };
  return dados;
}

const pagina = fs.readFileSync(path.join(__dirname, 'index.html'));

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, 'http://painel');
    const sec = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    if (u.pathname === '/') {
      res.writeHead(200, { ...sec, 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(pagina);
    }
    if (u.pathname === '/api/clinicas') {
      const dias = [7, 30, 90].includes(Number(u.searchParams.get('dias'))) ? Number(u.searchParams.get('dias')) : 30;
      if (u.searchParams.has('atualizar')) cache.em = 0;
      const dados = await painel(dias);
      res.writeHead(200, { ...sec, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(dados));
    }
    res.writeHead(404, sec);
    res.end('Não encontrado');
  })
  .listen(PORT, () => {
    console.log(`[painel] no ar na porta ${PORT} · ${lerClinicas().length} clínica(s) em ${CONF}`);
    if (!TOKEN) console.warn('[painel] SUPORTE_TOKEN vazio: as clínicas vão aparecer como fora do ar.');
  });
