// O que cada perfil vê no app. Espelha server/permissoes.mjs: a tela só esconde,
// quem bloqueia de verdade é o servidor.
export type Perfil = 'admin' | 'recepcao' | 'suporte' | string;

export interface AcessoSuporte {
  ativo: boolean;
  ate: string | null;
  liberadoPor: string | null;
}

const RECEPCAO = ['inbox', 'kanban', 'proposals', 'customers', 'meetings', 'catalog'];
const SUPORTE = ['connections', 'agents', 'workflow', 'operations'];

export function abasDoPerfil(perfil: Perfil, acesso?: AcessoSuporte | null): string[] | '*' {
  if (perfil === 'admin') return '*';
  if (perfil === 'recepcao') return RECEPCAO;
  if (perfil === 'suporte') return acesso?.ativo ? [...RECEPCAO, ...SUPORTE] : SUPORTE;
  return ['inbox'];
}

export function podeAba(perfil: Perfil, acesso: AcessoSuporte | null | undefined, aba: string): boolean {
  const abas = abasDoPerfil(perfil, acesso);
  return abas === '*' || abas.includes(aba);
}

/** A Consulta lê dados de pacientes: só administrador ou suporte com acesso liberado. */
export function podeConsulta(perfil: Perfil, acesso?: AcessoSuporte | null): boolean {
  return perfil === 'admin' || (perfil === 'suporte' && Boolean(acesso?.ativo));
}

export const NOME_PERFIL: Record<string, string> = {
  admin: 'Administrador da clínica',
  recepcao: 'Recepção',
  suporte: 'Suporte técnico',
};
