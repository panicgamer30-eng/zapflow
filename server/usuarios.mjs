// Gestão de usuários da clínica. Só o administrador chega aqui (área "usuarios" em permissoes.mjs).
// Senhas novas são provisórias: aparecem uma única vez e o usuário troca no primeiro acesso.
import crypto from 'node:crypto';
import { db, uid } from './db.mjs';
import { hashPassword, logAudit } from './auth-security.mjs';
import { PERFIS, acessoSuporte, encerrarAcessoSuporte, liberarAcessoSuporte } from './permissoes.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function senhaProvisoria() {
  // 14 caracteres sem símbolos ambíguos, sempre com letra e número
  const alfa = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(12)) s += alfa[b % alfa.length];
  return `${s}7k`;
}

function listar() {
  const ultimo = db.prepare("SELECT max(last_seen_at) t FROM auth_sessions WHERE user_id = ?");
  return db
    .prepare('SELECT id, name, email, role, ativo, trocar_senha, created_at FROM auth_users ORDER BY ativo DESC, created_at ASC')
    .all()
    .map((u) => ({
      id: u.id,
      nome: u.name,
      email: u.email,
      perfil: u.role,
      perfilNome: PERFIS[u.role]?.nome || u.role,
      ativo: Boolean(u.ativo),
      trocarSenha: Boolean(u.trocar_senha),
      criadoEm: u.created_at,
      ultimoAcesso: ultimo.get(u.id)?.t || null,
    }));
}

const adminsAtivos = () => db.prepare("SELECT count(*) n FROM auth_users WHERE role = 'admin' AND ativo = 1").get().n;

export function registerUserRoutes(app) {
  app.get('/api/usuarios', (_req, res) => {
    res.json({
      usuarios: listar(),
      perfis: Object.entries(PERFIS).map(([id, p]) => ({ id, ...p })),
      acessoSuporte: acessoSuporte(),
    });
  });

  app.post('/api/usuarios', (req, res) => {
    const nome = String(req.body?.nome || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 160);
    const perfil = String(req.body?.perfil || '');
    if (nome.length < 2) return res.status(400).json({ error: 'Informe o nome.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });
    if (!PERFIS[perfil]) return res.status(400).json({ error: 'Perfil inválido.' });
    if (db.prepare('SELECT 1 FROM auth_users WHERE email = ?').get(email)) {
      return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
    }
    const senha = senhaProvisoria();
    const now = new Date().toISOString();
    const id = uid('usr');
    db.prepare(
      'INSERT INTO auth_users (id, name, email, role, password_hash, ativo, trocar_senha, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)'
    ).run(id, nome, email, perfil, hashPassword(senha), now, now);
    logAudit('usuario_criado', req, req.authUser.email, `${email} (${perfil})`);
    res.json({ ok: true, usuario: listar().find((u) => u.id === id), senhaProvisoria: senha });
  });

  app.patch('/api/usuarios/:id', (req, res) => {
    const u = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'Usuário não encontrado.' });
    const proprio = u.id === req.authUser.id;
    const next = { name: u.name, role: u.role, ativo: u.ativo };
    if (req.body?.nome !== undefined) {
      const nome = String(req.body.nome).trim().slice(0, 120);
      if (nome.length < 2) return res.status(400).json({ error: 'Informe o nome.' });
      next.name = nome;
    }
    if (req.body?.perfil !== undefined) {
      if (!PERFIS[req.body.perfil]) return res.status(400).json({ error: 'Perfil inválido.' });
      next.role = req.body.perfil;
    }
    if (req.body?.ativo !== undefined) next.ativo = req.body.ativo ? 1 : 0;

    if (proprio && (next.role !== 'admin' || !next.ativo)) {
      return res.status(400).json({ error: 'Você não pode tirar o seu próprio acesso de administrador nem se desativar.' });
    }
    const deixaDeSerAdminAtivo = u.role === 'admin' && u.ativo && (next.role !== 'admin' || !next.ativo);
    if (deixaDeSerAdminAtivo && adminsAtivos() <= 1) {
      return res.status(400).json({ error: 'A clínica precisa ter pelo menos um administrador ativo.' });
    }
    db.prepare('UPDATE auth_users SET name = ?, role = ?, ativo = ?, updated_at = ? WHERE id = ?').run(
      next.name, next.role, next.ativo, new Date().toISOString(), u.id
    );
    // Desativado: derruba as sessões na hora. Mudança de perfil vale na próxima requisição.
    if (!next.ativo) db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(u.id);
    const mudou = [
      next.role !== u.role && `perfil ${u.role} → ${next.role}`,
      next.ativo !== u.ativo && (next.ativo ? 'reativado' : 'desativado'),
      next.name !== u.name && 'nome alterado',
    ].filter(Boolean).join(', ');
    if (mudou) logAudit('usuario_alterado', req, req.authUser.email, `${u.email}: ${mudou}`);
    res.json({ ok: true, usuario: listar().find((x) => x.id === u.id) });
  });

  app.post('/api/usuarios/:id/redefinir-senha', (req, res) => {
    const u = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'Usuário não encontrado.' });
    if (u.id === req.authUser.id) return res.status(400).json({ error: 'Para a sua própria senha, use Minha conta.' });
    const senha = senhaProvisoria();
    db.prepare('UPDATE auth_users SET password_hash = ?, trocar_senha = 1, updated_at = ? WHERE id = ?').run(hashPassword(senha), new Date().toISOString(), u.id);
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(u.id);
    logAudit('senha_redefinida', req, req.authUser.email, u.email);
    res.json({ ok: true, senhaProvisoria: senha });
  });

  app.post('/api/usuarios/suporte-acesso', (req, res) => {
    const a = liberarAcessoSuporte(req.body?.horas, req.authUser.email);
    logAudit('suporte_acesso_liberado', req, req.authUser.email, `até ${new Date(a.ate).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`);
    res.json({ ok: true, acessoSuporte: a });
  });

  app.delete('/api/usuarios/suporte-acesso', (req, res) => {
    encerrarAcessoSuporte();
    logAudit('suporte_acesso_encerrado', req, req.authUser.email, null);
    res.json({ ok: true, acessoSuporte: acessoSuporte() });
  });

  app.get('/api/usuarios/historico', (_req, res) => {
    const items = db
      .prepare('SELECT event, email, ip, detail, created_at FROM auth_audit_log ORDER BY created_at DESC LIMIT 100')
      .all();
    res.json({ items });
  });
}
