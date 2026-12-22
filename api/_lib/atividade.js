/* Atividade: aviso de que o cliente abriu a proposta ou o pagamento, e
   pagamentos confirmados. Aparece no sininho do Admin (tudo) e do vendedor
   (só os clientes dele).

   - Abertura: guarda só quando (primeira, última) e quantas vezes. Sem IP,
     sem aparelho, sem nada que identifique quem abriu.
   - Quem abre de dentro do sistema (Admin ou vendedor no mesmo navegador)
     não conta: as páginas mandam interno=1.
   - O feed guarda só referências (proposta, venda, cobrança). O nome do
     cliente é lido na hora de mostrar; se o cliente for apagado (LGPD), o
     nome some do feed junto.
   - Para não lotar o feed, a mesma proposta/cobrança gera no máximo um aviso
     a cada 3 horas (a contagem segue subindo). */
import crypto from 'node:crypto';
import { kvGet, kvSet, kvLpush, kvLrange } from './store.js';

const FEED = 'capsbr:atividade';
const MAX = 400;
const INTERVALO_AVISO = 3 * 3600e3;
const AB = (tipo, id) => `capsbr:abertura:${tipo}:${id}`;
const LIDO = quem => `capsbr:atividade:lido:${quem}`;
const parse = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export const TIPOS = ['proposta.aberta', 'pagamento.aberto', 'pagamento.confirmado'];

export async function getAbertura(tipo, id) {
  const a = parse(await kvGet(AB(tipo, id)));
  return a ? { primeira: a.primeira, ultima: a.ultima, total: a.total } : null;
}
export async function aberturas(tipo, ids) {
  const out = {};
  await Promise.all([...new Set(ids)].map(async id => { const a = await getAbertura(tipo, id); if (a) out[id] = a; }));
  return out;
}

export async function evento(e, agora = new Date()) {
  const doc = { id: crypto.randomBytes(6).toString('hex'), em: agora.toISOString(), ...e };
  await kvLpush(FEED, JSON.stringify(doc), MAX);
  return doc;
}

/**
 * Registra uma abertura pelo cliente.
 * tipo: 'proposta' | 'pagamento'; ref: id da proposta ou da cobrança.
 */
export async function registrarAbertura({ tipo, ref, vendaId = null, vendedorId = null }, agora = new Date()) {
  const now = agora.toISOString();
  const cur = parse(await kvGet(AB(tipo, ref))) || { total: 0 };
  const avisar = !cur.avisadoEm || agora - Date.parse(cur.avisadoEm) >= INTERVALO_AVISO;
  const out = { primeira: cur.primeira || now, ultima: now, total: (cur.total || 0) + 1, avisadoEm: avisar ? now : cur.avisadoEm };
  await kvSet(AB(tipo, ref), JSON.stringify(out));
  if (avisar) {
    await evento({ tipo: tipo === 'proposta' ? 'proposta.aberta' : 'pagamento.aberto', ref, vendaId, vendedorId: vendedorId || null, vez: out.total }, agora);
  }
  return out;
}

/** eventos crus, mais recente primeiro; vendedorId filtra os do vendedor */
export async function listarEventos({ vendedorId = null, limite = 40 } = {}) {
  const todos = (await kvLrange(FEED, 0, MAX - 1)).map(parse).filter(e => e && TIPOS.includes(e.tipo));
  return (vendedorId ? todos.filter(e => e.vendedorId === vendedorId) : todos).slice(0, limite);
}

export async function getLido(quem) { return (await kvGet(LIDO(quem))) || ''; }
export async function marcarLido(quem, ate = new Date().toISOString()) { await kvSet(LIDO(quem), String(ate).slice(0, 30)); }

/**
 * Feed pronto para a tela. resolver: { proposta(id) → doc|null, venda(id) → doc|null, cobranca(id) → doc|null }
 * Cada item: { id, em, tipo, texto, cliente, ref, vendaId, propostaId, vez, valor, descricao, naoLido }
 */
export async function montarFeed({ quem, vendedorId = null, limite = 40, resolver }) {
  const [evs, lido] = await Promise.all([listarEventos({ vendedorId, limite }), getLido(quem)]);
  const cache = new Map();
  const pega = (k, fn) => { if (!cache.has(k)) cache.set(k, fn().catch(() => null)); return cache.get(k); };
  const itens = await Promise.all(evs.map(async e => {
    const base = { id: e.id, em: e.em, tipo: e.tipo, ref: e.ref, vendaId: e.vendaId || null, vez: e.vez || 0, naoLido: !lido || e.em > lido };
    if (e.tipo === 'proposta.aberta') {
      const p = await pega('p' + e.ref, () => resolver.proposta(e.ref));
      return { ...base, propostaId: e.ref, cliente: (p && p.cliente) || '', existe: !!p };
    }
    const [v, c] = await Promise.all([
      e.vendaId ? pega('v' + e.vendaId, () => resolver.venda(e.vendaId)) : null,
      pega('c' + e.ref, () => resolver.cobranca(e.ref)),
    ]);
    return { ...base, cliente: (v && v.cliente && v.cliente.nome) || '', descricao: (c && c.descricao) || '', valor: (c && c.valor) || 0, existe: !!v };
  }));
  return { itens, naoLidas: itens.filter(i => i.naoLido).length, lidoAte: lido };
}
