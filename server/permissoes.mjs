// Perfis de usuário e o que cada um pode acessar.
// A regra vale no servidor: toda rota /api passa por podeAcessar() depois do login.
// Rotas que não estão na tabela ficam só para o administrador (bloqueado por padrão).
import { getSetting, setSetting } from './db.mjs';

export const PERFIS = {
  admin: {
    nome: 'Administrador da clínica',
    descricao: 'Acesso a tudo, inclusive financeiro, configurações e usuários.',
  },
  recepcao: {
    nome: 'Recepção',
    descricao: 'Conversas, pacientes, funil, agenda, propostas e catálogo. Sem financeiro, configurações e usuários.',
  },
  suporte: {
    nome: 'Suporte técnico',
    descricao: 'Configurações, conexões e agentes, sem ver dados de pacientes. O administrador pode liberar acesso temporário.',
  },
};

export const AREAS = {
  base: 'Leituras básicas do app',
  pacientes: 'Conversas, pacientes, funil, agenda e propostas',
  catalogo: 'Catálogo e fornecedores',
  financeiro: 'Financeiro',
  config: 'Configurações e conexões',
  marketing: 'Rastreamento de campanhas',
  usuarios: 'Usuários',
};

// [método ou '*', prefixo, área] — a primeira regra que bate vale.
const REGRAS = [
  // Leituras que todo usuário logado precisa para o app abrir
  ['GET', '/api/bootstrap', 'base'],
  ['GET', '/api/whatsapp/status', 'base'],
  ['GET', '/api/voice/status', 'base'],
  ['GET', '/api/system/onboarding', 'base'],
  ['GET', '/api/system/config', 'base'],
  ['GET', '/api/company-profile', 'base'],
  ['GET', '/api/uploads/avatars/', 'base'],
  ['GET', '/api/settings/auto-reply', 'base'],
  ['GET', '/api/integrations/google-calendar/status', 'base'],
  ['GET', '/api/consult/ai/status', 'base'],
  ['GET', '/api/minha-conta', 'base'],
  ['*', '/api/minha-conta/', 'base'],

  ['*', '/api/usuarios', 'usuarios'],

  // Chaves de API e token MCP dão acesso total aos dados (inclusive de pacientes) por fora
  // destas regras: só o administrador da clínica cria, vê ou troca.
  ['*', '/api/system/keys', 'restrito'],
  ['*', '/api/mcp', 'restrito'],

  ['*', '/api/finance', 'financeiro'],
  ['*', '/api/expenses', 'financeiro'],
  ['*', '/api/daily-close', 'financeiro'],
  ['*', '/api/settings/pix', 'financeiro'],

  ['*', '/api/integrations/google-calendar/sync', 'pacientes'],
  ['*', '/api/integrations/google-calendar/calendars', 'pacientes'],
  ['*', '/api/contacts', 'pacientes'],
  ['*', '/api/customers', 'pacientes'],
  ['*', '/api/kanban', 'pacientes'],
  ['*', '/api/orders', 'pacientes'],
  ['*', '/api/meetings', 'pacientes'],
  ['*', '/api/proposals', 'pacientes'],
  ['*', '/api/documents', 'pacientes'],
  ['*', '/api/doc-templates', 'pacientes'],
  ['*', '/api/consult', 'pacientes'],
  ['*', '/api/audio/', 'pacientes'],
  ['*', '/api/media/', 'pacientes'],
  ['*', '/api/metrics', 'pacientes'],
  ['*', '/api/packs', 'pacientes'],

  ['*', '/api/catalog', 'catalogo'],
  ['*', '/api/products', 'catalogo'],
  ['*', '/api/suppliers', 'catalogo'],

  ['*', '/api/tracking', 'marketing'],

  ['*', '/api/system', 'config'],
  ['*', '/api/settings', 'config'],
  ['*', '/api/whatsapp', 'config'],
  ['*', '/api/custom-tools', 'config'],
  ['*', '/api/agents', 'config'],
  ['*', '/api/agent-skills', 'config'],
  ['*', '/api/workflows', 'config'],
  ['*', '/api/company-profile', 'config'],
  ['*', '/api/integrations', 'config'],
  ['*', '/api/voice', 'config'],
  ['*', '/api/uploads', 'config'],
];

export function areaDaRota(method, path) {
  for (const [m, prefixo, area] of REGRAS) {
    if (m !== '*' && m !== method) continue;
    if (path === prefixo || path.startsWith(prefixo.endsWith('/') ? prefixo : `${prefixo}/`)) return area;
  }
  return 'restrito';
}

// ---- Acesso temporário do suporte aos dados de pacientes (liberado pelo administrador) ----
export function acessoSuporte() {
  const ate = getSetting('suporte_acesso_ate', null);
  const ativo = Boolean(ate && Date.parse(ate) > Date.now());
  return { ativo, ate: ativo ? ate : null, liberadoPor: ativo ? getSetting('suporte_acesso_por', null) : null };
}

export function liberarAcessoSuporte(horas, porEmail) {
  const h = Math.max(1, Math.min(72, Number(horas) || 24));
  const ate = new Date(Date.now() + h * 3600_000).toISOString();
  setSetting('suporte_acesso_ate', ate);
  setSetting('suporte_acesso_por', porEmail || null);
  return acessoSuporte();
}

export function encerrarAcessoSuporte() {
  setSetting('suporte_acesso_ate', null);
  setSetting('suporte_acesso_por', null);
  return acessoSuporte();
}

/** Áreas liberadas para um perfil agora. */
export function areasDoPerfil(perfil) {
  if (perfil === 'admin') return ['*'];
  if (perfil === 'recepcao') return ['base', 'pacientes', 'catalogo'];
  if (perfil === 'suporte') return acessoSuporte().ativo ? ['base', 'config', 'pacientes', 'catalogo'] : ['base', 'config'];
  return ['base'];
}

export function podeAcessar(perfil, method, path) {
  const areas = areasDoPerfil(perfil);
  if (areas.includes('*')) return true;
  return areas.includes(areaDaRota(method, path));
}

/**
 * Remove do bootstrap o que o perfil não pode ver. A tela também esconde os menus,
 * mas a proteção de verdade é não mandar o dado.
 */
export function filtrarBootstrap(payload, perfil) {
  const areas = areasDoPerfil(perfil);
  if (areas.includes('*')) return payload;
  const out = { ...payload };
  const tem = (a) => areas.includes(a);

  if (!tem('pacientes')) {
    Object.assign(out, { contacts: [], proposals: [], meetings: [], orders: [], kanbanHistory: [] });
  }
  if (!tem('catalogo')) Object.assign(out, { products: [], suppliers: [] });
  if (!tem('financeiro')) {
    out.expenses = [];
    out.dailyClose = { ...(payload.dailyClose || {}), lowStock: tem('catalogo') ? payload.dailyClose?.lowStock || [] : [] };
    for (const k of ['totalSales', 'totalReceivedToday', 'totalExpenses', 'netProfit']) if (k in out.dailyClose) out.dailyClose[k] = 0;
    out.pixConfig = { key: payload.pixConfig?.key ? 'configurada' : '', merchantName: payload.pixConfig?.merchantName || '', city: payload.pixConfig?.city || '' };
    if (out.unifiedMetrics) {
      out.unifiedMetrics = { ...out.unifiedMetrics, finance: {} };
      if (!tem('pacientes')) out.unifiedMetrics = { ...out.unifiedMetrics, byContactFinancial: {} };
    }
  }
  // Token MCP = acesso total aos dados: só o administrador recebe.
  out.mcp = { ...(payload.mcp || {}), token: '' };
  if (!tem('config')) {
    // Segredos e detalhes técnicos só para quem configura
    out.customTools = [];
    out.voiceConfig = { ...(payload.voiceConfig || {}) };
    for (const k of Object.keys(out.voiceConfig)) if (/key|token|secret/i.test(k)) out.voiceConfig[k] = out.voiceConfig[k] ? '••••' : '';
  }
  return out;
}
