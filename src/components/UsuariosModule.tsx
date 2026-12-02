import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, UserPlus, Users } from 'lucide-react';
import type { AcessoSuporte } from '../lib/perfis';

type Usuario = {
  id: string;
  nome: string;
  email: string;
  perfil: string;
  perfilNome: string;
  ativo: boolean;
  trocarSenha: boolean;
  criadoEm: string;
  ultimoAcesso: string | null;
};
type PerfilInfo = { id: string; nome: string; descricao: string };
type Evento = { event: string; email: string | null; ip: string | null; detail: string | null; created_at: string };

const EVENTOS: Record<string, string> = {
  login_ok: 'Entrou',
  login_fail: 'Tentativa de login errada',
  logout: 'Saiu',
  logout_all: 'Encerrou todas as sessões',
  password_change: 'Trocou a própria senha',
  setup: 'Conta inicial criada',
  setup_blocked: 'Tentativa de criar conta inicial bloqueada',
  csrf_blocked: 'Requisição de outro site bloqueada',
  usuario_criado: 'Criou usuário',
  usuario_alterado: 'Alterou usuário',
  senha_redefinida: 'Redefiniu senha de',
  suporte_acesso_liberado: 'Liberou acesso do suporte aos dados',
  suporte_acesso_encerrado: 'Encerrou acesso do suporte aos dados',
};

const quando = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca';

async function api(path: string, init?: RequestInit) {
  const r = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
  return j;
}

export function UsuariosModule({ meuId, toast, onAcessoSuporte }: { meuId: string; toast: (m: string) => void; onAcessoSuporte: (a: AcessoSuporte) => void }) {
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [perfis, setPerfis] = useState<PerfilInfo[]>([]);
  const [acesso, setAcesso] = useState<AcessoSuporte | null>(null);
  const [historico, setHistorico] = useState<Evento[]>([]);
  const [novo, setNovo] = useState({ nome: '', email: '', perfil: 'recepcao' });
  const [senhaMostrada, setSenhaMostrada] = useState<{ email: string; senha: string } | null>(null);
  const [horas, setHoras] = useState('4');
  const [ocupado, setOcupado] = useState(false);

  const carregar = async () => {
    try {
      const j = await api('/api/usuarios');
      setUsuarios(j.usuarios);
      setPerfis(j.perfis);
      setAcesso(j.acessoSuporte);
      onAcessoSuporte(j.acessoSuporte);
      setHistorico((await api('/api/usuarios/historico')).items);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  useEffect(() => {
    carregar();
  }, []);

  const executar = async (fn: () => Promise<void>) => {
    setOcupado(true);
    try {
      await fn();
      await carregar();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setOcupado(false);
    }
  };

  const criar = (ev: React.FormEvent) => {
    ev.preventDefault();
    executar(async () => {
      const j = await api('/api/usuarios', { method: 'POST', body: JSON.stringify(novo) });
      setSenhaMostrada({ email: j.usuario.email, senha: j.senhaProvisoria });
      setNovo({ nome: '', email: '', perfil: novo.perfil });
      toast('Usuário criado.');
    });
  };

  const alterar = (u: Usuario, patch: Record<string, unknown>, msg: string) =>
    executar(async () => {
      await api(`/api/usuarios/${u.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      toast(msg);
    });

  const redefinir = (u: Usuario) => {
    if (!window.confirm(`Gerar uma senha provisória nova para ${u.nome}? As sessões abertas dessa pessoa serão encerradas.`)) return;
    executar(async () => {
      const j = await api(`/api/usuarios/${u.id}/redefinir-senha`, { method: 'POST' });
      setSenhaMostrada({ email: u.email, senha: j.senhaProvisoria });
    });
  };

  const temSuporte = usuarios.some((u) => u.perfil === 'suporte' && u.ativo);

  return (
    <div className="usr-wrap">
      {senhaMostrada && (
        <section className="folha usr-senha" role="status">
          <div>
            <strong>Senha provisória de {senhaMostrada.email}</strong>
            <p>Ela aparece só agora. Entregue à pessoa por um canal seguro; no primeiro acesso o sistema pede para trocar.</p>
          </div>
          <code className="usr-senha-cod">{senhaMostrada.senha}</code>
          <div className="usr-senha-acoes">
            <button className="btn" type="button" onClick={() => navigator.clipboard?.writeText(senhaMostrada.senha).then(() => toast('Senha copiada.'))}>
              Copiar
            </button>
            <button className="btn btn-quieto" type="button" onClick={() => setSenhaMostrada(null)}>
              Fechar
            </button>
          </div>
        </section>
      )}

      <section className="folha">
        <div className="folha-titulo">
          <span className="usr-tit"><Users size={16} /> Pessoas com acesso</span>
          <span className="selo">{usuarios.filter((u) => u.ativo).length} ativo(s)</span>
        </div>
        <div className="usr-lista">
          {usuarios.map((u) => (
            <div key={u.id} className={`usr-item ${u.ativo ? '' : 'inativo'}`}>
              <div className="usr-id">
                <strong>
                  {u.nome} {u.id === meuId && <span className="selo">você</span>}
                </strong>
                <span>{u.email}</span>
                <small>
                  {u.ativo ? `Último acesso: ${quando(u.ultimoAcesso)}` : 'Desativado'}
                  {u.ativo && u.trocarSenha ? ' · ainda não trocou a senha provisória' : ''}
                </small>
              </div>
              <div className="usr-acoes">
                <label className="sr-only" htmlFor={`perfil-${u.id}`}>Perfil de {u.nome}</label>
                <select
                  id={`perfil-${u.id}`}
                  className="select"
                  value={u.perfil}
                  disabled={ocupado || u.id === meuId}
                  onChange={(e) => alterar(u, { perfil: e.target.value }, 'Perfil alterado.')}
                >
                  {perfis.map((p) => (
                    <option key={p.id} value={p.id}>{p.nome}</option>
                  ))}
                </select>
                {u.id !== meuId && (
                  <>
                    <button className="btn" type="button" disabled={ocupado || !u.ativo} onClick={() => redefinir(u)} title="Gerar senha provisória">
                      <KeyRound size={14} /> Nova senha
                    </button>
                    <button
                      className="btn btn-quieto"
                      type="button"
                      disabled={ocupado}
                      onClick={() => alterar(u, { ativo: !u.ativo }, u.ativo ? 'Usuário desativado.' : 'Usuário reativado.')}
                    >
                      {u.ativo ? 'Desativar' : 'Reativar'}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="usr-duas">
        <form className="folha usr-form" onSubmit={criar}>
          <div className="folha-titulo">
            <span className="usr-tit"><UserPlus size={16} /> Adicionar pessoa</span>
          </div>
          <label className="rotulo" htmlFor="usr-nome">Nome</label>
          <input id="usr-nome" className="input" value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} required minLength={2} />
          <label className="rotulo" htmlFor="usr-email">E-mail</label>
          <input id="usr-email" className="input" type="email" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} required />
          <label className="rotulo" htmlFor="usr-perfil">Perfil</label>
          <select id="usr-perfil" className="select" value={novo.perfil} onChange={(e) => setNovo({ ...novo, perfil: e.target.value })}>
            {perfis.map((p) => (
              <option key={p.id} value={p.id}>{p.nome}</option>
            ))}
          </select>
          <p className="usr-desc">{perfis.find((p) => p.id === novo.perfil)?.descricao}</p>
          <button className="btn btn-acao" type="submit" disabled={ocupado}>Criar e gerar senha provisória</button>
        </form>

        <section className="folha">
          <div className="folha-titulo">
            <span className="usr-tit"><ShieldCheck size={16} /> Suporte técnico e dados de pacientes</span>
            <span className={`selo ${acesso?.ativo ? 'selo-ok' : ''}`}>{acesso?.ativo ? 'Liberado' : 'Bloqueado'}</span>
          </div>
          <p className="usr-desc">
            O suporte técnico mexe em configurações e conexões, mas não vê conversas, pacientes nem agenda. Se precisar investigar um
            problema nos atendimentos, libere por algumas horas: o acesso termina sozinho e fica registrado no histórico.
          </p>
          {acesso?.ativo ? (
            <>
              <p className="usr-forte">Liberado até {quando(acesso.ate)}{acesso.liberadoPor ? ` por ${acesso.liberadoPor}` : ''}.</p>
              <button className="btn" type="button" disabled={ocupado} onClick={() => executar(async () => { await api('/api/usuarios/suporte-acesso', { method: 'DELETE' }); toast('Acesso do suporte encerrado.'); })}>
                Encerrar agora
              </button>
            </>
          ) : (
            <div className="usr-linha">
              <label className="rotulo" htmlFor="usr-horas">Liberar por</label>
              <select id="usr-horas" className="select" value={horas} onChange={(e) => setHoras(e.target.value)}>
                {['1', '4', '8', '24', '72'].map((h) => (
                  <option key={h} value={h}>{h} hora{h === '1' ? '' : 's'}</option>
                ))}
              </select>
              <button
                className="btn btn-acao"
                type="button"
                disabled={ocupado || !temSuporte}
                title={temSuporte ? '' : 'Não há usuário de suporte ativo'}
                onClick={() => executar(async () => { await api('/api/usuarios/suporte-acesso', { method: 'POST', body: JSON.stringify({ horas: Number(horas) }) }); toast('Acesso do suporte liberado.'); })}
              >
                Liberar acesso
              </button>
            </div>
          )}
        </section>
      </div>

      <section className="folha">
        <div className="folha-titulo">
          <span className="usr-tit">Histórico de acessos</span>
        </div>
        <div className="usr-hist">
          {historico.length === 0 && <p className="usr-desc">Nada registrado ainda.</p>}
          {historico.map((h, i) => (
            <div key={i} className="usr-hist-item">
              <span className="mono">{quando(h.created_at)}</span>
              <span>
                <strong>{h.email || '—'}</strong> · {EVENTOS[h.event] || h.event}
                {h.detail && !['Login realizado', 'Credenciais inválidas', 'Sessão encerrada'].includes(h.detail) ? ` · ${h.detail}` : ''}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
