// Usuários pela linha de comando, direto no servidor (para quem administra a instalação).
//   node server/cli-usuarios.mjs criar <admin|recepcao|suporte> <email> "<nome>"
//   node server/cli-usuarios.mjs redefinir <email>      → nova senha provisória e derruba as sessões
//   node server/cli-usuarios.mjs exigir-troca <email>   → pede troca de senha no próximo acesso
//   node server/cli-usuarios.mjs listar
// A senha provisória é impressa uma única vez; no primeiro acesso o sistema pede para trocar.
import crypto from 'node:crypto';
import { db, uid } from './db.mjs';
import { hashPassword } from './auth-security.mjs';
import { PERFIS } from './permissoes.mjs';

const [cmd, ...args] = process.argv.slice(2);
const sair = (msg, code = 1) => { console.error(msg); process.exit(code); };

function senhaProvisoria() {
  const alfa = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(12)) s += alfa[b % alfa.length];
  return `${s}7k`;
}
function registrar(evento, email, detalhe) {
  db.prepare('INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    uid('aud'), evento, 'servidor (linha de comando)', '127.0.0.1', 'cli', `${email}${detalhe ? ` · ${detalhe}` : ''}`, new Date().toISOString()
  );
}

if (cmd === 'criar') {
  const [perfil, emailBruto, ...nomeP] = args;
  const email = String(emailBruto || '').trim().toLowerCase();
  const nome = nomeP.join(' ').trim();
  if (!PERFIS[perfil]) sair(`Perfil inválido. Use: ${Object.keys(PERFIS).join(', ')}`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) sair('E-mail inválido.');
  if (nome.length < 2) sair('Informe o nome entre aspas.');
  if (db.prepare('SELECT 1 FROM auth_users WHERE email = ?').get(email)) sair(`Já existe um usuário com o e-mail ${email}.`, 3);
  const senha = senhaProvisoria();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO auth_users (id, name, email, role, password_hash, ativo, trocar_senha, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)'
  ).run(uid('usr'), nome.slice(0, 120), email.slice(0, 160), perfil, hashPassword(senha), now, now);
  registrar('usuario_criado', email, perfil);
  console.log(senha);
} else if (cmd === 'redefinir') {
  const email = String(args[0] || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email);
  if (!u) sair(`Nenhum usuário com o e-mail ${email}.`);
  const senha = senhaProvisoria();
  db.prepare('UPDATE auth_users SET password_hash = ?, trocar_senha = 1, updated_at = ? WHERE id = ?').run(hashPassword(senha), new Date().toISOString(), u.id);
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(u.id);
  registrar('senha_redefinida', email, null);
  console.log(senha);
} else if (cmd === 'exigir-troca') {
  const email = String(args[0] || '').trim().toLowerCase();
  const r = db.prepare('UPDATE auth_users SET trocar_senha = 1 WHERE email = ?').run(email);
  if (!r.changes) sair(`Nenhum usuário com o e-mail ${email}.`);
} else if (cmd === 'listar') {
  for (const u of db.prepare('SELECT name, email, role, ativo FROM auth_users ORDER BY created_at').all()) {
    console.log(`${u.ativo ? 'ativo   ' : 'inativo '} ${(PERFIS[u.role]?.nome || u.role).padEnd(26)} ${u.email}  (${u.name})`);
  }
} else {
  sair('Uso: criar <perfil> <email> "<nome>" | redefinir <email> | listar');
}
