// Buscas a endereços digitados por usuários (ferramentas personalizadas, auditoria de site,
// leitura de páginas pela Consulta) só podem ir para a internet pública.
// Sem esta trava, alguém logado poderia fazer o servidor acessar a rede interna:
// o painel do revendedor, outras clínicas no mesmo servidor ou os metadados da nuvem.
// Para ligar integrações locais de propósito (ex.: n8n em 127.0.0.1), defina
// CLOSRFLOW_PERMITIR_REDE_INTERNA=1.
import dns from 'node:dns/promises';
import net from 'node:net';

const permitirInterna = () => process.env.CLOSRFLOW_PERMITIR_REDE_INTERNA === '1';

function ipv4Privado(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / metadados da nuvem
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast e reservados
  );
}

export function ipPrivado(ip) {
  if (net.isIPv4(ip)) return ipv4Privado(ip);
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return true;
    const mapeado = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapeado) return ipv4Privado(mapeado[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v); // ULA, link-local, multicast
  }
  return true;
}

/** Lança erro se o endereço não for http(s) público. Devolve a URL já validada. */
export async function exigirUrlPublica(bruta) {
  let u;
  try {
    u = new URL(String(bruta));
  } catch {
    throw new Error('Endereço inválido.');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Só endereços http ou https são permitidos.');
  if (permitirInterna()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) {
    if (ipPrivado(host)) throw new Error('Endereço de rede interna bloqueado por segurança.');
    return u;
  }
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') {
    throw new Error('Endereço de rede interna bloqueado por segurança.');
  }
  let ips;
  try {
    ips = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Não encontrei o endereço ${host}.`);
  }
  if (!ips.length || ips.some((r) => ipPrivado(r.address))) {
    throw new Error('Endereço de rede interna bloqueado por segurança.');
  }
  return u;
}

/** fetch que valida o destino e cada redirecionamento (até 4). */
export async function fetchPublico(url, opcoes = {}, maxRedirecionamentos = 4) {
  let atual = String(url);
  for (let i = 0; i <= maxRedirecionamentos; i++) {
    await exigirUrlPublica(atual);
    const r = await fetch(atual, { ...opcoes, redirect: 'manual' });
    const destino = r.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(r.status) && destino) {
      atual = new URL(destino, atual).toString();
      if (r.status === 303) opcoes = { ...opcoes, method: 'GET', body: undefined };
      continue;
    }
    return r;
  }
  throw new Error('Redirecionamentos demais.');
}
