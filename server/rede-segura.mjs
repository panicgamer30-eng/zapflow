// Buscas a endereços digitados por usuários (ferramentas personalizadas, auditoria de site,
// leitura de páginas pela Consulta, links enviados por pacientes) só podem ir para a internet
// pública. Sem esta trava, alguém poderia fazer o servidor acessar a rede interna:
// o painel do revendedor, outras clínicas no mesmo servidor ou os metadados da nuvem.
// Para ligar integrações locais de propósito (ex.: n8n em 127.0.0.1), defina
// CLOSRFLOW_PERMITIR_REDE_INTERNA=1.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

const permitirInterna = () => process.env.CLOSRFLOW_PERMITIR_REDE_INTERNA === '1';
const BLOQUEADO = 'Endereço de rede interna bloqueado por segurança.';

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

/** Expande um IPv6 para 8 blocos de 16 bits. Devolve null se não for válido. */
function blocosIPv6(ip) {
  let v = ip.toLowerCase().split('%')[0];
  const v4 = v.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (!net.isIPv4(v4[2])) return null;
    const [a, b, c, d] = v4[2].split('.').map(Number);
    v = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const partes = v.split('::');
  if (partes.length > 2) return null;
  const esq = partes[0] ? partes[0].split(':') : [];
  const dir = partes.length === 2 && partes[1] ? partes[1].split(':') : [];
  const faltam = 8 - esq.length - dir.length;
  if (partes.length === 1 ? faltam !== 0 : faltam < 1) return null;
  const todos = [...esq, ...Array(partes.length === 2 ? faltam : 0).fill('0'), ...dir];
  const nums = todos.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

const v4DeBlocos = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function ipPrivado(ip) {
  if (net.isIPv4(ip)) return ipv4Privado(ip);
  if (!net.isIPv6(ip)) return true;
  const h = blocosIPv6(ip);
  if (!h) return true;
  const zerosAte = (n) => h.slice(0, n).every((x) => x === 0);
  if (zerosAte(8)) return true; // ::
  if (zerosAte(7) && h[7] === 1) return true; // ::1
  if (zerosAte(5) && h[5] === 0xffff) return ipv4Privado(v4DeBlocos(h[6], h[7])); // ::ffff:a.b.c.d
  if (zerosAte(6)) return true; // ::a.b.c.d (compatível, obsoleto)
  if (h[0] === 0x64 && h[1] === 0xff9b) return true; // NAT64 (alcança IPv4 por tradução)
  if (h[0] === 0x2002) return ipv4Privado(v4DeBlocos(h[1], h[2])); // 6to4
  if (h[0] === 0x2001 && h[1] === 0) return true; // Teredo
  if (h[0] === 0x2001 && h[1] === 0xdb8) return true; // documentação
  if ((h[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // site-local (obsoleto)
  if ((h[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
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
    if (ipPrivado(host)) throw new Error(BLOQUEADO);
    return u;
  }
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost') || host === 'localhost') {
    throw new Error(BLOQUEADO);
  }
  let ips;
  try {
    ips = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Não encontrei o endereço ${host}.`);
  }
  if (!ips.length || ips.some((r) => ipPrivado(r.address))) throw new Error(BLOQUEADO);
  return u;
}

/**
 * Resolve o nome e recusa a conexão se algum endereço for interno. Como é a própria
 * conexão que usa este resultado, um DNS que muda de resposta entre a checagem e o
 * acesso (DNS rebinding) não consegue desviar para a rede interna.
 */
function lookupSeguro(hostname, opcoes, cb) {
  dns.lookup(hostname, { ...opcoes, all: true, verbatim: true }, (err, enderecos) => {
    if (err) return cb(err);
    if (!enderecos.length || enderecos.some((e) => ipPrivado(e.address))) {
      const e = new Error(BLOQUEADO);
      e.code = 'EBLOQUEADO';
      return cb(e);
    }
    if (opcoes?.all) return cb(null, enderecos);
    return cb(null, enderecos[0].address, enderecos[0].family);
  });
}

function cabecalhosComoObjeto(h) {
  if (!h) return {};
  return Object.fromEntries(new Headers(h).entries());
}

function requisicao(url, { method = 'GET', headers, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && ipPrivado(host) && !permitirInterna()) return reject(new Error(BLOQUEADO));
    const cab = cabecalhosComoObjeto(headers);
    let corpo = body;
    if (corpo != null && typeof corpo !== 'string' && !Buffer.isBuffer(corpo)) corpo = String(corpo);
    if (corpo != null && !Object.keys(cab).some((k) => k.toLowerCase() === 'content-length')) {
      cab['content-length'] = String(Buffer.byteLength(corpo));
    }
    const req = mod.request(u, {
      method,
      headers: cab,
      signal,
      lookup: permitirInterna() ? undefined : lookupSeguro,
    });
    req.on('error', reject);
    req.on('response', (res) => {
      let fluxo = res;
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip' || enc === 'x-gzip') fluxo = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') fluxo = res.pipe(zlib.createInflate());
      else if (enc === 'br') fluxo = res.pipe(zlib.createBrotliDecompress());
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (v == null || (fluxo !== res && (k === 'content-encoding' || k === 'content-length'))) continue;
        for (const item of Array.isArray(v) ? v : [v]) h.append(k, String(item));
      }
      const status = res.statusCode || 500;
      const semCorpo = [101, 204, 205, 304].includes(status) || method === 'HEAD';
      if (semCorpo) res.resume();
      const r = new Response(semCorpo ? null : Readable.toWeb(fluxo), { status, statusText: res.statusMessage || '', headers: h });
      Object.defineProperty(r, 'url', { value: url });
      resolve(r);
    });
    if (corpo != null) req.write(corpo);
    req.end();
  });
}

const CABECALHOS_SENSIVEIS = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'api-key', 'apikey', 'x-auth-token', 'token'];

/** fetch que valida o destino (e o IP de fato conectado) em cada redirecionamento (até 4). */
export async function fetchPublico(url, opcoes = {}, maxRedirecionamentos = 4) {
  let atual = String(url);
  let op = { ...opcoes };
  for (let i = 0; i <= maxRedirecionamentos; i++) {
    await exigirUrlPublica(atual);
    const r = await requisicao(atual, op);
    const destino = r.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(r.status) && destino) {
      try { await r.body?.cancel(); } catch {}
      const proximo = new URL(destino, atual);
      // Chaves de API não seguem um redirecionamento para outro site.
      if (proximo.origin !== new URL(atual).origin && op.headers) {
        const cab = cabecalhosComoObjeto(op.headers);
        for (const k of Object.keys(cab)) if (CABECALHOS_SENSIVEIS.includes(k.toLowerCase())) delete cab[k];
        op = { ...op, headers: cab };
      }
      if (r.status === 303 || ([301, 302].includes(r.status) && op.method && op.method !== 'GET' && op.method !== 'HEAD')) {
        op = { ...op, method: 'GET', body: undefined };
      }
      atual = proximo.toString();
      continue;
    }
    return r;
  }
  throw new Error('Redirecionamentos demais.');
}
