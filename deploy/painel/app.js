{
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('pt-BR');
  const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const quando = (iso) => {
    if (!iso) return 'nunca';
    const h = (Date.now() - Date.parse(iso)) / 3600000;
    if (h < 1) return `há ${Math.max(1, Math.round(h * 60))} min`;
    if (h < 48) return `há ${Math.round(h)} h`;
    return `há ${Math.round(h / 24)} dias`;
  };
  const nomeDe = (c) => (c.relatorio?.empresa && c.relatorio.empresa !== 'Minha Empresa' ? c.relatorio.empresa : c.slug);
  const nivelOrd = { critico: 0, atencao: 1, info: 2 };
  let dias = 30, dados = null;

  function estado(c) {
    if (!c.relatorio) return '<span class="chip"><i class="dot critico"></i>Fora do ar</span>';
    const wa = c.relatorio.whatsapp;
    return `<span class="chip"><i class="dot ok"></i>No ar</span><br><span class="chip"><i class="dot ${wa.conectado ? 'ok' : 'critico'}"></i>WhatsApp ${wa.conectado ? (wa.oficial ? 'oficial' : 'QR') : 'desconectado'}</span>`;
  }

  function render() {
    const cs = dados.clinicas;
    const on = cs.filter((c) => c.relatorio);
    const crit = cs.flatMap((c) => c.alertas).filter((a) => a.nivel === 'critico').length;
    const soma = (f) => on.reduce((s, c) => s + (f(c.relatorio) || 0), 0);
    const custo = cs.reduce((s, c) => s + c.custoTotalBrl, 0);
    $('#kpis').innerHTML = [
      [`${on.length} de ${cs.length}`, 'clínicas no ar', on.length < cs.length],
      [num(crit), 'alertas críticos', crit > 0],
      [num(soma((r) => r.uso.mensagensRecebidas)), `mensagens recebidas (${dias} dias)`],
      [num(soma((r) => r.uso.conversasAtivas)), 'conversas com pacientes'],
      [`${num(soma((r) => r.audio.transcritos))} · ${num(Math.round(soma((r) => r.audio.minutos)))} min`, 'áudios transcritos'],
      [brl(custo), 'custo estimado de IA + transcrição'],
    ].map(([v, l, bad]) => `<div class="kpi${bad ? ' bad' : ''}"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');

    const als = cs.flatMap((c) => c.alertas.map((a) => ({ ...a, c }))).sort((a, b) => nivelOrd[a.nivel] - nivelOrd[b.nivel]);
    $('#alerts').innerHTML = als.length
      ? als.map((a) => `<div class="al ${a.nivel}"><i class="dot"></i><strong>${esc(nomeDe(a.c))}</strong><span>${esc(a.texto)}</span></div>`).join('')
      : '<div class="empty">Nenhum alerta. Tudo funcionando.</div>';

    $('#rows').innerHTML = cs.length ? cs.map((c, i) => {
      const r = c.relatorio;
      const nome = nomeDe(c);
      if (!r) return `<tr data-i="${i}" tabindex="0"><td><div class="nm">${esc(nome)}</div><div class="dm">${esc(c.dominio)}</div></td><td data-l="Estado"><span>${estado(c)}</span></td><td colspan="7" class="muted" data-l="Erro">${esc(c.erro)}</td></tr>`;
      return `<tr data-i="${i}" tabindex="0">
        <td><div class="nm">${esc(nome)}</div><div class="dm">${esc(c.dominio)}</div></td>
        <td data-l="Estado"><span>${estado(c)}</span></td>
        <td class="n" data-l="Mensagens rec. / env.">${num(r.uso.mensagensRecebidas)} / ${num(r.uso.mensagensEnviadas)}</td>
        <td class="n" data-l="Conversas">${num(r.uso.conversasAtivas)}</td>
        <td class="n" data-l="Áudios transcritos"><span>${num(r.audio.transcritos)} de ${num(r.audio.recebidos)}<span class="dm" style="display:block">${num(r.audio.minutos)} min</span></span></td>
        <td class="n" data-l="IA (chamadas)">${num(r.ia.chamadas)}</td>
        <td class="n" data-l="Custo estimado">${brl(c.custoTotalBrl)}</td>
        <td data-l="Último backup">${c.backup ? esc(quando(c.backup.em)) : '<span class="muted">nenhum</span>'}</td>
        <td data-l="Último acesso">${esc(quando(r.acessos.ultimoLogin))}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="9" class="empty">Nenhuma clínica cadastrada em clinicas.conf.</td></tr>';

    $('#upd').textContent = `Atualizado ${new Date(dados.geradoEm).toLocaleTimeString('pt-BR')} · atualiza sozinho a cada minuto`;
  }

  function detalhe(c) {
    const r = c.relatorio;
    $('#dt').textContent = nomeDe(c);
    $('#dd').textContent = `${c.dominio} · ${c.slug}`;
    if (!r) { $('#dbody').innerHTML = `<section class="full"><p>${esc(c.erro)}</p></section>`; return $('#dlg').showModal(); }
    const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
    const max = Math.max(1, ...r.funil.map((f) => f.qtd));
    $('#dbody').innerHTML = `
      <section><h3>Uso (${num(r.periodoDias)} dias)</h3>
        ${kv('Mensagens recebidas', num(r.uso.mensagensRecebidas))}${kv('Mensagens enviadas', num(r.uso.mensagensEnviadas))}
        ${kv('Respostas automáticas', num(r.uso.respostasAutomaticas))}${kv('Respostas da IA', num(r.uso.respostasIA))}
        ${kv('Conversas com pacientes', num(r.uso.conversasAtivas))}${kv('Contatos novos', num(r.uso.contatosNovos))}${kv('Contatos no total', num(r.uso.contatosTotal))}</section>
      <section><h3>Funil hoje</h3>${r.funil.map((f) => `<div class="bar"><span>${esc(f.rotulo)}<i style="width:${(f.qtd / max) * 100}%"></i></span><em>${num(f.qtd)}</em></div>`).join('') || '<div class="muted">Sem etapas.</div>'}</section>
      <section><h3>Consumo</h3>
        ${kv('IA: chamadas', num(r.ia.chamadas))}${kv('IA: erros', num(r.ia.erros))}
        ${kv('IA: tokens (entrada / saída)', `${num(r.ia.tokensEntrada)} / ${num(r.ia.tokensSaida)}`)}${kv('IA: custo', brl(r.ia.custoBrl))}
        ${r.ia.porProvedor.map((p) => kv(`· ${p.provedor} ${p.modelo}`, brl(p.custoBrl))).join('')}
        ${kv('Transcrição: provedor', r.audio.provedorAtivo || 'desligada')}${kv('Áudios: transcritos / recebidos', `${num(r.audio.transcritos)} / ${num(r.audio.recebidos)}`)}
        ${kv('Transcrição: falhas', num(r.audio.falhas))}${kv('Transcrição: minutos', num(r.audio.minutos))}${kv('Transcrição: custo estimado', brl(c.custoTranscricaoBrl))}</section>
      <section><h3>Instalação</h3>
        ${kv('WhatsApp', `${r.whatsapp.provedor || '—'} · ${r.whatsapp.status}`)}${kv('Última mensagem recebida', quando(r.whatsapp.ultimaEntrada))}
        ${kv('Último acesso da clínica', quando(r.acessos.ultimoLogin))}${kv('Logins errados (7 dias)', num(r.acessos.falhasLogin7d))}
        ${kv('Último backup', c.backup ? `${quando(c.backup.em)} · ${c.backup.mb < 0.1 ? '< 0,1' : c.backup.mb} MB` : 'nenhum')}
        ${kv('Banco / áudios / mídias', `${r.armazenamento.bancoMb} / ${r.armazenamento.audiosMb} / ${r.armazenamento.midiasMb} MB`)}
        ${kv('Memória', `${r.instancia.memoriaMb} MB`)}${kv('Ligado há', `${r.instancia.ligadoHaHoras} h`)}${kv('Versão', r.instancia.versao + (r.instancia.build ? ` (${r.instancia.build})` : ''))}
        ${kv('Tempo de resposta', `${c.respostaMs} ms`)}</section>
      ${c.alertas.length ? `<section class="full"><h3>Alertas</h3>${c.alertas.map((a) => `<div class="al ${a.nivel}"><i class="dot"></i><span>${esc(a.texto)}</span></div>`).join('')}</section>` : ''}`;
    $('#dlg').showModal();
  }

  const tipoTxt = { novo: 'Novo problema', continua: 'Lembrete', resolvido: 'Resolvido', resumo: 'Resumo do dia', teste: 'Teste' };
  async function carregarAvisos() {
    try {
      const a = await (await fetch('/api/alertas')).json();
      const canais = a.canais.length
        ? a.canais.map((c) => `<span class="chip"><i class="dot ok"></i>${esc(c.nome)} · ${esc(c.destino)}</span>`).join(' &nbsp; ')
        : '<span class="chip"><i class="dot atencao"></i>Nenhum canal configurado. No servidor, rode <code>./alertas.sh</code>.</span>';
      $('#avisos').innerHTML = `<div>${canais}</div><div class="dm" style="margin-top:6px">Verifica a cada ${esc(a.intervaloMin < 1 ? `${Math.round(a.intervaloMin * 60)} s` : `${Math.round(a.intervaloMin)} min`)} · repete a cada ${esc(a.repetirHoras < 1 ? `${Math.max(1, Math.round(a.repetirHoras * 60))} min` : `${Math.round(a.repetirHoras * 10) / 10} h`)} enquanto o problema continuar · ${a.resumoHora != null ? `resumo diário às ${esc(a.resumoHora)} h` : 'sem resumo diário'} · última verificação ${esc(a.ultimaVerificacao ? quando(a.ultimaVerificacao) : 'ainda não feita')}</div>`;
      $('#hist').innerHTML = a.historico.length
        ? '<div class="dm" style="margin-bottom:4px">Últimos envios</div>' + a.historico.map((h) => `<div class="kv"><span>${esc(tipoTxt[h.tipo] || h.tipo)} · ${esc(h.titulo.replace(/^\[ClosrFlow\]\s*/, ''))}</span><b>${esc(quando(h.em))} · ${h.resultados.map((r) => r.ok ? `${esc(r.canal)} ok` : `${esc(r.canal)} falhou: ${esc(r.erro)}`).join(', ')}</b></div>`).join('')
        : '<div class="dm">Nenhum aviso enviado ainda.</div>';
    } catch { $('#avisos').textContent = 'Não consegui carregar os avisos.'; }
  }
  $('#testar').addEventListener('click', async () => {
    $('#testeRes').textContent = 'Enviando…';
    try {
      const r = await fetch('/api/alertas/testar', { method: 'POST', headers: { 'X-Painel': '1' } });
      const o = await r.json();
      $('#testeRes').textContent = o.erro || o.resultados.map((x) => x.ok ? `${x.canal}: enviado` : `${x.canal}: falhou (${x.erro})`).join(' · ');
    } catch (e) { $('#testeRes').textContent = `Falhou: ${e.message}`; }
    carregarAvisos();
  });

  async function carregar(forcar) {
    try {
      const r = await fetch(`/api/clinicas?dias=${dias}${forcar ? '&atualizar=1' : ''}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      dados = await r.json();
      render();
      carregarAvisos();
    } catch (e) {
      $('#upd').textContent = `Não consegui atualizar (${e.message}). Tentando de novo em 1 minuto.`;
    }
  }

  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    dias = Number(b.dataset.d);
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    carregar(false);
  }));
  $('#ref').addEventListener('click', () => carregar(true));
  $('#rows').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr && dados) detalhe(dados.clinicas[Number(tr.dataset.i)]); });
  $('#rows').addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; const tr = e.target.closest('tr[data-i]'); if (tr && dados) detalhe(dados.clinicas[Number(tr.dataset.i)]); });
  $('#dclose').addEventListener('click', () => $('#dlg').close());
  carregar(false);
  setInterval(() => carregar(false), 60000);
}
