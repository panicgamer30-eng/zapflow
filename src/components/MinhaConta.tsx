import React, { useState } from 'react';
import { KeyRound, LogOut, X } from 'lucide-react';

type Props = {
  nome: string;
  email: string;
  perfil: string;
  /** Senha provisória: a janela não fecha até a pessoa trocar. */
  obrigatorio: boolean;
  onClose: () => void;
  onSenhaTrocada: () => void;
  onSair: () => void;
  toast: (m: string) => void;
};

export function MinhaConta({ nome, email, perfil, obrigatorio, onClose, onSenhaTrocada, onSair, toast }: Props) {
  const [atual, setAtual] = useState('');
  const [nova, setNova] = useState('');
  const [conf, setConf] = useState('');
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const trocar = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErro('');
    if (nova !== conf) return setErro('A confirmação não é igual à nova senha.');
    setOcupado(true);
    try {
      const r = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: atual, newPassword: nova }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
      toast('Senha alterada. Outras sessões foram encerradas.');
      setAtual(''); setNova(''); setConf('');
      onSenhaTrocada();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setOcupado(false);
    }
  };

  const sairDeTodos = async () => {
    if (!window.confirm('Encerrar a sua sessão em todos os aparelhos, inclusive neste?')) return;
    await fetch('/api/auth/logout-all', { method: 'POST' }).catch(() => {});
    onSair();
  };

  return (
    <div className="zf-modal-fundo" role="dialog" aria-modal="true" aria-labelledby="mc-titulo">
      <div className="zf-modal">
        <div className="zf-modal-topo">
          <div>
            <h2 id="mc-titulo">{obrigatorio ? 'Crie a sua senha' : 'Minha conta'}</h2>
            <p>{nome} · {email} · {perfil}</p>
          </div>
          {!obrigatorio && (
            <button className="topbar-circle-btn" type="button" onClick={onClose} aria-label="Fechar">
              <X size={16} />
            </button>
          )}
        </div>
        {obrigatorio && (
          <p className="zf-modal-aviso">Você entrou com uma senha provisória. Para continuar, escolha uma senha só sua.</p>
        )}
        <form onSubmit={trocar} className="zf-modal-form">
          <label className="rotulo" htmlFor="mc-atual">{obrigatorio ? 'Senha provisória' : 'Senha atual'}</label>
          <input id="mc-atual" className="input" type="password" autoComplete="current-password" value={atual} onChange={(e) => setAtual(e.target.value)} required />
          <label className="rotulo" htmlFor="mc-nova">Nova senha (8+ caracteres, com letra e número)</label>
          <input id="mc-nova" className="input" type="password" autoComplete="new-password" minLength={8} value={nova} onChange={(e) => setNova(e.target.value)} required />
          <label className="rotulo" htmlFor="mc-conf">Repita a nova senha</label>
          <input id="mc-conf" className="input" type="password" autoComplete="new-password" value={conf} onChange={(e) => setConf(e.target.value)} required />
          {erro && <p className="zf-modal-erro" role="alert">{erro}</p>}
          <button className="btn btn-acao" type="submit" disabled={ocupado}>
            <KeyRound size={15} /> {ocupado ? 'Salvando…' : 'Salvar nova senha'}
          </button>
        </form>
        <div className="zf-modal-rodape">
          <button className="btn btn-quieto" type="button" onClick={sairDeTodos}>
            <LogOut size={14} /> Sair de todos os aparelhos
          </button>
          {obrigatorio && (
            <button className="btn btn-quieto" type="button" onClick={onSair}>Sair</button>
          )}
        </div>
      </div>
    </div>
  );
}
