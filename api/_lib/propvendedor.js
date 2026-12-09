/* Propostas criadas pelo vendedor.
   Usam o mesmo armazenamento e a mesma página pública das propostas do
   Admin (proposta.html?id=...), com três diferenças:
   - cada fórmula vai numa quantidade escolhida (o cliente vê só essa faixa);
   - o desconto é validado no servidor contra o desconto automático;
   - desconto acima do automático deixa a proposta "pendente" até o Admin
     aprovar. Enquanto não for aprovada, o link público não abre. */
import crypto from 'node:crypto';
import { clean } from '../../admin/validate.js';
import { calcularPedido, resumoPedidoVendedor, round2 } from './comercial.js';

export const MAX_ITENS_VENDEDOR = 30;
const newId = () => crypto.randomBytes(6).toString('base64url');

export function parseItensVendedor(body) {
  const arr = Array.isArray(body && body.itens) ? body.itens : [];
  const out = [], seen = new Set();
  for (const it of arr) {
    const codigo = clean(it && it.codigo, 16).toUpperCase();
    const quantidade = Math.round(Number(it && it.quantidade));
    if (!codigo || !(quantidade > 0) || seen.has(codigo)) continue;
    seen.add(codigo);
    const d = Number(it && it.descontoPct);
    out.push({ codigo, quantidade, descontoPct: Number.isFinite(d) ? d : 0, rotulo: Math.round(Number(it && it.rotulo)) || 0 });
  }
  return out.slice(0, MAX_ITENS_VENDEDOR);
}

export const isDoVendedor = doc => !!(doc && doc.origem === 'vendedor');

/** status para exibir: rascunho de aprovação, aprovada, recusada ou liberada */
export function statusProposta(doc) {
  const a = doc && doc.aprovacao;
  if (!a) return 'liberada';
  return a.status; // pendente | aprovada | recusada
}

/** o link público só abre propostas sem pendência de aprovação */
export const linkLiberado = doc => !doc.aprovacao || doc.aprovacao.status === 'aprovada';

/**
 * Monta (ou atualiza) a proposta do vendedor.
 * Retorna { doc, calculo } ou { error, status }.
 */
export function montarPropostaVendedor({ existing, body, user, catalog, custos, params }) {
  const itens = parseItensVendedor(body);
  if (!itens.length) return { error: 'Selecione ao menos uma fórmula com a quantidade.', status: 422 };
  const aprovadosAntes = (existing && existing.aprovacao && existing.aprovacao.aprovadas) || [];
  const calc = calcularPedido({ produtos: catalog.products, site: catalog.site, custos, params, itens, aprovados: aprovadosAntes });
  if (calc.erros.length) return { error: calc.erros[0], status: 422, calculo: calc };
  if (!calc.linhas.length) return { error: 'Nenhuma fórmula válida.', status: 422 };
  const justificativa = clean(body.justificativa, 400);
  if (calc.precisaAprovacao && !justificativa) return { error: 'Explique o motivo do desconto acima do automático. O pedido vai para aprovação.', status: 422, calculo: calc };

  const byId = new Map(catalog.products.map(p => [p.id, p]));
  const produtos = calc.linhas.map(l => {
    const p = JSON.parse(JSON.stringify(byId.get(l.codigo)));
    if (p.fornecedor) { const { nome, ...resto } = p.fornecedor; p.fornecedor = resto; } // nome do fornecedor é confidencial
    p.volumes = { [l.quantidade]: [l.precoUnit, l.precoUnit] };
    if (l.descontoPct > 0) p.desconto = Math.round(l.descontoPct);
    return p;
  });

  const now = new Date().toISOString();
  let aprovacao = null;
  if (calc.precisaAprovacao) {
    aprovacao = {
      status: 'pendente', justificativa, pedidoEm: now,
      linhas: calc.linhas.filter(l => l.precisaAprovacao).map(l => ({ codigo: l.codigo, quantidade: l.quantidade, descontoPct: l.descontoPct, descontoAutoPct: l.descontoAutoPct })),
      aprovadas: aprovadosAntes,
    };
  } else if (aprovadosAntes.length && calc.linhas.some(l => l.descontoPct > l.descontoAutoPct)) {
    aprovacao = { ...existing.aprovacao, status: 'aprovada', linhas: [] };
  }

  const doc = {
    id: existing ? existing.id : newId(),
    origem: 'vendedor',
    vendedorId: existing ? existing.vendedorId : user.id,
    vendedorNome: existing ? existing.vendedorNome : user.nome,
    cliente: clean(body.cliente, 60),
    mostrarPrecos: true,
    itens: calc.linhas.map(l => ({ codigo: l.codigo, quantidade: l.quantidade, descontoPct: l.descontoPct, rotulo: l.rotulo })),
    produtos,
    resumo: resumoPedidoVendedor(calc),
    aprovacao,
    criadoEm: existing ? existing.criadoEm : now,
    atualizadoEm: now,
  };
  return { doc, calculo: calc };
}

/** o que o vendedor vê de uma proposta dele (sem os produtos congelados) */
export function propostaParaVendedor(doc, comDetalhe = false) {
  const a = doc.aprovacao;
  const out = {
    id: doc.id,
    cliente: doc.cliente,
    status: statusProposta(doc),
    linkLiberado: linkLiberado(doc),
    criadoEm: doc.criadoEm,
    atualizadoEm: doc.atualizadoEm,
    totais: doc.resumo ? doc.resumo.totais : null,
    formulas: (doc.itens || []).length,
  };
  if (a) out.aprovacao = { status: a.status, justificativa: a.justificativa || '', nota: a.nota || '', decididoEm: a.decididoEm || null };
  if (comDetalhe) {
    out.itens = doc.itens;
    out.resumo = doc.resumo;
  }
  return out;
}

/** decisão do Admin sobre o pedido de desconto */
export function decidirAprovacao(doc, acao, nota) {
  const a = doc.aprovacao;
  if (!a || a.status !== 'pendente') return { error: 'Esta proposta não tem pedido de aprovação pendente.' };
  const now = new Date().toISOString();
  if (acao === 'aprovar') {
    const aprovadas = [...(a.aprovadas || [])];
    for (const l of a.linhas || []) {
      const i = aprovadas.findIndex(x => x.codigo === l.codigo && x.quantidade === l.quantidade);
      const v = { codigo: l.codigo, quantidade: l.quantidade, descontoPct: l.descontoPct };
      if (i >= 0) aprovadas[i] = v; else aprovadas.push(v);
    }
    doc.aprovacao = { ...a, status: 'aprovada', aprovadas, nota: clean(nota, 300), decididoEm: now };
    if (doc.resumo) doc.resumo = { ...doc.resumo, precisaAprovacao: false, linhas: doc.resumo.linhas.map(l => ({ ...l, precisaAprovacao: false })) };
  } else if (acao === 'recusar') {
    doc.aprovacao = { ...a, status: 'recusada', nota: clean(nota, 300), decididoEm: now };
  } else return { error: 'Ação inválida.' };
  doc.atualizadoEm = now;
  return { doc };
}

export { round2 };
