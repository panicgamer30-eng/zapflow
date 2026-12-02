import crypto from 'node:crypto';
// Painel do revendedor: consulta o relatório de suporte de cada clínica pela rede interna
// do Docker e mostra estado, consumo e métricas. Sem dependências além do Node.
// O acesso pela internet passa pelo Caddy, com usuário e senha (basic_auth).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canaisAtivos, notificar } from './notificar.mjs';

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

// Cada alerta tem um tipo fixo: é a chave para saber se ele é novo, continua ou foi resolvido.
function alertas(c) {
  const a = [];
  const add = (tipo, nivel, texto) => a.push({ tipo, nivel, texto });
  const r = c.relatorio;
  if (!r) {
    add('offline', 'critico', 'Instância fora do ar ou sem resposta');
    return a;
  }
  if (!r.whatsapp.conectado) add('whatsapp', 'critico', 'WhatsApp desconectado');
  if (horasDesde(c.backup?.em) > 30) add('backup', 'atencao', c.backup ? 'Último backup há mais de 30 h' : 'Nenhum backup encontrado');
  const h = r.ultimas24h || {};
  if (h.falhasTranscricao >= 3 && h.falhasTranscricao / Math.max(1, h.audiosRecebidos) > 0.2) add('transcricao', 'atencao', `Transcrição falhando (${h.falhasTranscricao} de ${h.audiosRecebidos} áudios nas últimas 24 h)`);
  if (h.chamadasIA > 10 && h.errosIA / h.chamadasIA > 0.1) add('ia', 'atencao', `IA com erros (${h.errosIA} de ${h.chamadasIA} chamadas nas últimas 24 h)`);
  if (c.custoTotalBrl > LIMITE_IA_BRL) add('custo', 'atencao', `Consumo acima de R$ ${LIMITE_IA_BRL} no período`);
  if (r.instancia.memoriaMb > 600) add('memoria', 'atencao', `Memória alta (${r.instancia.memoriaMb} MB)`);
  if (!r.acessos.ultimoLogin) add('sem-acesso', 'info', 'A clínica ainda não entrou no sistema');
  else if (horasDesde(r.acessos.ultimoLogin) > 24 * 7) add('sem-acesso', 'info', 'Clínica sem entrar no sistema há mais de 7 dias');
  if (r.acessos.falhasLogin7d >= 10) add('logins', 'atencao', `${r.acessos.falhasLogin7d} tentativas de login erradas em 7 dias`);
  return a;
}

// Cada clínica tem um token próprio, derivado do token mestre: uma instância comprometida
// não descobre o token das outras.
function tokenDaClinica(slug) {
  return crypto.createHmac('sha256', TOKEN).update(slug).digest('hex');
}

async function consultar(clinica, dias) {
  const url = `http://zf-${clinica.slug}:4180/api/suporte/resumo?dias=${dias}`;
  const inicio = Date.now();
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${tokenDaClinica(clinica.slug)}` }, signal: AbortSignal.timeout(6000) });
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

// ---------------------------------------------------------------------------
// Alertas automáticos: verifica as clínicas de tempos em tempos e avisa pelos canais ativos.
// ---------------------------------------------------------------------------
const ESTADO_DIR = process.env.ESTADO_DIR || '/estado';
const ESTADO = path.join(ESTADO_DIR, 'alertas.json');
const INTERVALO_MS = Math.max(5, Number(process.env.PAINEL_ALERTA_SEG || 300)) * 1000;
const REPETIR_MS = Math.max(0.001, Number(process.env.PAINEL_REPETIR_HORAS || 12)) * 3600_000;
const RESUMO_HORA = process.env.PAINEL_RESUMO_HORA === '' || process.env.PAINEL_RESUMO_HORA == null ? null : Number(process.env.PAINEL_RESUMO_HORA);
const PAINEL_URL = process.env.PAINEL_DOMINIO ? `https://${process.env.PAINEL_DOMINIO}` : '';
const FUSO = 'America/Sao_Paulo';
const CONFIRMACOES = 2; // o problema precisa aparecer em 2 verificações seguidas (evita alarme numa reinicialização)

function lerEstado() {
  try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch { return { ativos: {}, historico: [], ultimoResumo: null, ultimaVerificacao: null }; }
}
function salvarEstado(e) {
  try {
    fs.mkdirSync(ESTADO_DIR, { recursive: true });
    fs.writeFileSync(`${ESTADO}.tmp`, JSON.stringify(e, null, 1));
    fs.renameSync(`${ESTADO}.tmp`, ESTADO);
  } catch (err) {
    console.error('[alertas] não consegui salvar o estado:', err?.message || err);
  }
}
let estado = lerEstado();

const hora = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const nomeDe = (c) => (c.relatorio?.empresa && c.relatorio.empresa !== 'Minha Empresa' ? c.relatorio.empresa : c.slug);
const icone = { critico: '🔴', atencao: '🟠' };

async function enviar(titulo, linhas, eventos, tipo) {
  if (!canaisAtivos().length) return false; // sem canal: só acompanha, não registra envio
  const texto = [titulo, '', ...linhas, ...(PAINEL_URL ? ['', `Painel: ${PAINEL_URL}`] : [])].join('\n');
  const resultados = await notificar({ titulo, texto, eventos });
  estado.historico.unshift({ em: new Date().toISOString(), tipo, titulo, linhas, resultados });
  estado.historico = estado.historico.slice(0, 40);
  for (const r of resultados) if (!r.ok) console.error(`[alertas] falha no canal ${r.canal}: ${r.erro}`);
  return resultados.some((r) => r.ok);
}

async function verificar() {
  const agora = new Date().toISOString();
  cache.em = 0;
  const dados = await painel(30);
  const atuais = new Map();
  for (const c of dados.clinicas) {
    for (const a of c.alertas) {
      if (a.nivel === 'info') continue; // só críticos e de atenção viram aviso
      atuais.set(`${c.slug}:${a.tipo}`, { slug: c.slug, nome: nomeDe(c), ...a });
    }
  }

  // Novos ou que continuam
  for (const [k, a] of atuais) {
    const ant = estado.ativos[k];
    estado.ativos[k] = ant ? { ...ant, texto: a.texto, nome: a.nome, nivel: a.nivel, vistos: ant.vistos + 1 } : { ...a, desde: agora, vistos: 1, notificadoEm: null };
  }
  // Resolvidos. Com a clínica fora do ar não dá para saber dos outros problemas dela:
  // eles ficam em espera em vez de virarem um "resolvido" enganoso.
  const foraDoAr = new Set(dados.clinicas.filter((c) => !c.relatorio).map((c) => c.slug));
  const resolvidos = [];
  for (const k of Object.keys(estado.ativos)) {
    if (atuais.has(k)) continue;
    if (foraDoAr.has(estado.ativos[k].slug) && estado.ativos[k].tipo !== 'offline') continue;
    if (estado.ativos[k].notificadoEm) resolvidos.push(estado.ativos[k]);
    delete estado.ativos[k];
  }

  const ativos = Object.values(estado.ativos);
  const novos = ativos.filter((a) => !a.notificadoEm && a.vistos >= CONFIRMACOES);
  const repetir = ativos.filter((a) => a.notificadoEm && Date.now() - Date.parse(a.notificadoEm) >= REPETIR_MS);
  const ordem = (x, y) => (x.nivel === y.nivel ? 0 : x.nivel === 'critico' ? -1 : 1);

  if (novos.length) {
    novos.sort(ordem);
    const titulo = novos.length === 1 ? `[ClosrFlow] ${novos[0].nome}: ${novos[0].texto}` : `[ClosrFlow] ${novos.length} problemas nas clínicas`;
    const ok = await enviar(titulo, novos.map((a) => `${icone[a.nivel]} ${a.nome}: ${a.texto} (desde ${hora(a.desde)})`), novos.map((a) => ({ evento: 'novo', ...a })), 'novo');
    if (ok) for (const a of novos) estado.ativos[`${a.slug}:${a.tipo}`].notificadoEm = agora;
  }
  if (repetir.length) {
    repetir.sort(ordem);
    const ok = await enviar(`[ClosrFlow] Ainda sem solução: ${repetir.length} problema(s)`, repetir.map((a) => `${icone[a.nivel]} ${a.nome}: ${a.texto} (desde ${hora(a.desde)})`), repetir.map((a) => ({ evento: 'continua', ...a })), 'continua');
    if (ok) for (const a of repetir) estado.ativos[`${a.slug}:${a.tipo}`].notificadoEm = agora;
  }
  if (resolvidos.length) {
    await enviar(
      resolvidos.length === 1 ? `[ClosrFlow] Resolvido: ${resolvidos[0].nome}` : `[ClosrFlow] ${resolvidos.length} problemas resolvidos`,
      resolvidos.map((a) => `✅ ${a.nome}: ${a.texto} (de ${hora(a.desde)} até ${hora(agora)})`),
      resolvidos.map((a) => ({ evento: 'resolvido', ...a })),
      'resolvido'
    );
  }

  // Resumo diário opcional (PAINEL_RESUMO_HORA, horário de Brasília)
  if (RESUMO_HORA != null && Number.isFinite(RESUMO_HORA)) {
    const partes = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    const hoje = `${partes.year}-${partes.month}-${partes.day}`;
    if (Number(partes.hour) >= RESUMO_HORA && estado.ultimoResumo !== hoje) {
      const on = dados.clinicas.filter((c) => c.relatorio);
      const soma = (f) => on.reduce((t, c) => t + (f(c) || 0), 0);
      const linhas = [
        `${on.length} de ${dados.clinicas.length} clínicas no ar · ${ativos.length} problema(s) em aberto`,
        `Últimos 30 dias: ${soma((c) => c.relatorio.uso.mensagensRecebidas).toLocaleString('pt-BR')} mensagens recebidas, ${soma((c) => c.relatorio.audio.transcritos).toLocaleString('pt-BR')} áudios transcritos`,
        `Custo estimado de IA + transcrição: ${soma((c) => c.custoTotalBrl).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`,
        '',
        ...dados.clinicas.map((c) => `${c.relatorio ? (c.alertas.some((a) => a.nivel === 'critico') ? '🔴' : '🟢') : '🔴'} ${nomeDe(c)}${c.relatorio ? ` · ${c.relatorio.uso.mensagensRecebidas} msgs · ${c.custoTotalBrl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ' · fora do ar'}`),
      ];
      if (await enviar('[ClosrFlow] Resumo do dia', linhas, [], 'resumo')) estado.ultimoResumo = hoje;
    }
  }

  estado.ultimaVerificacao = agora;
  salvarEstado(estado);
}

let verificando = false;
async function ciclo() {
  if (verificando) return;
  verificando = true;
  try { await verificar(); } catch (err) { console.error('[alertas] erro na verificação:', err?.message || err); }
  finally { verificando = false; }
}

function json(res, status, obj, sec) {
  res.writeHead(status, { ...sec, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const pagina = fs.readFileSync(path.join(__dirname, 'index.html'));
const script = fs.readFileSync(path.join(__dirname, 'app.js'));
// Só roda o script do próprio painel: um texto malicioso vindo de uma clínica não executa nada.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, 'http://painel');
    const sec = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    // Só o Caddy (depois do usuário e senha) conhece esta chave: as clínicas, mesmo na rede
    // interna, não conseguem ler o painel.
    const chave = process.env.PAINEL_CHAVE || '';
    const recebida = String(req.headers['x-painel-chave'] || '');
    const confere = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
    if (!chave || !confere(recebida, chave)) {
      res.writeHead(403, sec);
      return res.end('Acesso negado');
    }
    if (u.pathname === '/') {
      res.writeHead(200, { ...sec, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP });
      return res.end(pagina);
    }
    if (u.pathname === '/app.js') {
      res.writeHead(200, { ...sec, 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(script);
    }
    if (u.pathname === '/api/clinicas') {
      const dias = [7, 30, 90].includes(Number(u.searchParams.get('dias'))) ? Number(u.searchParams.get('dias')) : 30;
      if (u.searchParams.has('atualizar')) cache.em = 0;
      return json(res, 200, await painel(dias), sec);
    }
    if (u.pathname === '/api/alertas' && req.method === 'GET') {
      return json(res, 200, {
        canais: canaisAtivos(),
        intervaloMin: INTERVALO_MS / 60000,
        repetirHoras: REPETIR_MS / 3600_000,
        resumoHora: RESUMO_HORA,
        ultimaVerificacao: estado.ultimaVerificacao,
        abertos: Object.values(estado.ativos).filter((a) => a.notificadoEm),
        historico: estado.historico.slice(0, 15),
      }, sec);
    }
    if (u.pathname === '/api/alertas/testar' && req.method === 'POST') {
      // Só aceita chamadas da própria página (o fetch do painel envia este cabeçalho).
      if (req.headers['x-painel'] !== '1') return json(res, 403, { erro: 'Requisição recusada.' }, sec);
      if (!canaisAtivos().length) return json(res, 400, { erro: 'Nenhum canal configurado. Use ./alertas.sh no servidor.' }, sec);
      const resultados = await notificar({
        titulo: '[ClosrFlow] Teste de alerta',
        texto: `[ClosrFlow] Teste de alerta\n\nSe você recebeu esta mensagem, os avisos do painel estão funcionando.${PAINEL_URL ? `\n\nPainel: ${PAINEL_URL}` : ''}`,
        eventos: [{ evento: 'teste' }],
      });
      estado.historico.unshift({ em: new Date().toISOString(), tipo: 'teste', titulo: '[ClosrFlow] Teste de alerta', linhas: [], resultados });
      salvarEstado(estado);
      return json(res, 200, { resultados }, sec);
    }
    res.writeHead(404, sec);
    res.end('Não encontrado');
  })
  .listen(PORT, () => {
    console.log(`[painel] no ar na porta ${PORT} · ${lerClinicas().length} clínica(s) em ${CONF}`);
    if (!TOKEN) console.warn('[painel] SUPORTE_TOKEN vazio: as clínicas vão aparecer como fora do ar.');
    const canais = canaisAtivos();
    console.log(`[alertas] verificando a cada ${INTERVALO_MS / 1000} s · canais: ${canais.map((c) => c.nome).join(', ') || 'nenhum (configure com ./alertas.sh)'}`);
    setTimeout(ciclo, 15_000); // dá tempo das clínicas subirem junto com o painel
    setInterval(ciclo, INTERVALO_MS);
  });
