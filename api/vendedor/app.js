/* Área do vendedor (exige sessão de vendedor).
   GET    ?r=catalogo                  → fórmulas ativas com preço, comissão e desconto automático por faixa
   POST   ?r=calcular   { itens }      → calcula o pedido (não grava)
   GET    ?r=propostas                 → propostas do próprio vendedor
   GET    ?r=propostas&id=..           → uma proposta dele, com o cálculo
   POST   ?r=propostas  { cliente, itens, justificativa } → cria
   PUT    ?r=propostas&id=..           → atualiza (mesmo link)
   DELETE ?r=propostas&id=..           → apaga uma proposta dele
   GET    ?r=vendas[&id=..]            → vendas dele (com a comissão de cada uma)
   POST   ?r=vendas     { cliente, itens, frete, ..., propostaId } → cria rascunho
   PUT    ?r=vendas&id=..              → atualiza (itens só no rascunho)
   POST   ?r=vendas-status&id=.. { acao: 'enviar'|'cancelar', motivo }
   DELETE ?r=vendas&id=..              → apaga um rascunho
   GET    ?r=comissoes                 → conta-corrente de comissões dele
   GET    ?r=extrato[&de=..&ate=..]    → extrato de comissões dele, com saldo

   Nenhuma resposta daqui traz custo, fornecedor ou margem: os dados passam
   por visaoVendedor / resumoPedidoVendedor / propostaParaVendedor, que só
   copiam campos de uma lista fechada. */
import { json } from '../_lib/auth.js';
import { vendedorOnly } from '../_lib/vsession.js';
import { getCatalog } from '../_lib/catalog.js';
import { getProposta, saveProposta, deleteProposta, listPropostas } from '../_lib/store.js';
import { audit, atorDe } from '../_lib/audit.js';
import { custosDoSite } from '../_lib/preco.js';
import { getCustos, getParams, analisarProduto, visaoVendedor, calcularPedido, resumoPedidoVendedor } from '../_lib/comercial.js';
import { parseItensVendedor, montarPropostaVendedor, propostaParaVendedor, isDoVendedor, linkLiberado } from '../_lib/propvendedor.js';
import { getVenda, saveVenda, deleteVenda, listVendas, montarVenda, mudarStatus, vendaParaVendedor } from '../_lib/vendas.js';
import { montarConta, getDadosComissao, contaParaVendedor, comissaoDaVenda, valorPagoDe, hojeSP, montarExtrato } from '../_lib/comissoes.js';

const rota = req => new URL(req.url).searchParams.get('r') || '';
const idDe = req => new URL(req.url).searchParams.get('id') || '';
const readBody = async req => { try { return await req.json(); } catch { return null; } };
const dele = (doc, user) => isDoVendedor(doc) && doc.vendedorId === user.id;
const minha = (venda, user) => !!venda && venda.vendedorId === user.id;
const ator = user => ({ tipo: 'vendedor', id: user.id, nome: user.nome });
const verVenda = v => vendaParaVendedor(v, { comissao: comissaoDaVenda(v) });

async function contaDo(user) {
  const [vendas, dados, params] = await Promise.all([listVendas(), getDadosComissao(user.id), getParams()]);
  return montarConta({ vendas: vendas.filter(v => v.vendedorId === user.id), dados, params, hoje: hojeSP() });
}

async function base() {
  const [{ catalog }, custos, params] = await Promise.all([getCatalog(), getCustos(), getParams()]);
  return { catalog, custos, params };
}

export const GET = vendedorOnly(async (req, { user }) => {
  const r = rota(req);
  if (r === 'catalogo') {
    const { catalog, custos, params } = await base();
    const costs = custosDoSite(catalog.site);
    const produtos = catalog.products
      .filter(p => p.ativo !== false && p.volumes && Object.keys(p.volumes).length)
      .map(p => ({ p, a: analisarProduto(p, custos, params) }))
      .filter(({ a }) => !a.bloqueado)
      .map(({ p, a }) => visaoVendedor(p, a, costs));
    return json({ produtos, anvisaPadrao: costs.anvisa });
  }
  if (r === 'propostas') {
    const id = idDe(req);
    if (id) {
      const doc = await getProposta(id);
      if (!doc || !dele(doc, user)) return json({ error: 'Proposta não encontrada.' }, 404);
      return json(propostaParaVendedor(doc, true));
    }
    const minhas = (await listPropostas()).filter(d => dele(d, user)).map(d => propostaParaVendedor(d));
    return json({ propostas: minhas });
  }
  if (r === 'vendas') {
    const id = idDe(req);
    if (id) {
      const v = await getVenda(id);
      if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
      return json(verVenda(v));
    }
    const vendas = (await listVendas()).filter(v => minha(v, user)).map(verVenda);
    return json({ vendas });
  }
  if (r === 'comissoes') return json(contaParaVendedor(await contaDo(user)));
  if (r === 'extrato') {
    const sp = new URL(req.url).searchParams;
    const [conta, dados] = await Promise.all([contaDo(user), getDadosComissao(user.id)]);
    return json(montarExtrato({ conta, dados, de: sp.get('de'), ate: sp.get('ate') }));
  }
  return json({ error: 'Rota desconhecida.' }, 404);
});

async function salvarVenda(req, user, existing) {
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);
  if (existing && ['cancelado', 'devolvido', 'quitado', 'faturado'].includes(existing.status)) return json({ error: 'Esta venda não pode mais ser alterada.' }, 409);
  let proposta = null;
  if (!existing && body.propostaId) {
    proposta = await getProposta(String(body.propostaId));
    if (!proposta || !dele(proposta, user)) return json({ error: 'Proposta não encontrada.' }, 404);
    if (!linkLiberado(proposta)) return json({ error: 'Essa proposta ainda está em aprovação.' }, 409);
  }
  const { catalog, custos, params } = await base();
  // o vendedor não mexe na comissão nem em campos do Admin
  delete body.comissaoAjuste;
  // fora do rascunho ele vê o documento mascarado: o documento salvo não muda
  if (existing && existing.status !== 'rascunho' && body.cliente && typeof body.cliente === 'object') body.cliente = { ...body.cliente, documento: existing.cliente.documento };
  const res = montarVenda({ existing, body, ator: ator(user), catalog, custos, params, proposta });
  if (res.error) return json({ error: res.error, calculo: res.calculo ? resumoPedidoVendedor(res.calculo) : undefined }, res.status || 422);
  await saveVenda(res.doc);
  await audit({ ator: atorDe(user), acao: existing ? 'venda.editar' : 'venda.criar', alvo: res.doc.id, detalhe: res.doc.aprovacao && res.doc.aprovacao.status === 'pendente' ? 'pedido de desconto' : (proposta ? `da proposta ${proposta.id}` : '') });
  return json(verVenda(res.doc), existing ? 200 : 201);
}

async function salvar(req, user, existing) {
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);
  const { catalog, custos, params } = await base();
  const res = montarPropostaVendedor({ existing, body, user, catalog, custos, params });
  if (res.error) return json({ error: res.error, calculo: res.calculo ? resumoPedidoVendedor(res.calculo) : undefined }, res.status || 422);
  await saveProposta(res.doc);
  await audit({ ator: atorDe(user), acao: existing ? 'proposta.editar' : 'proposta.criar', alvo: res.doc.id, detalhe: res.doc.aprovacao && res.doc.aprovacao.status === 'pendente' ? 'pedido de desconto' : '' });
  return json(propostaParaVendedor(res.doc, true), existing ? 200 : 201);
}

export const POST = vendedorOnly(async (req, { user }) => {
  const r = rota(req);
  if (r === 'calcular') {
    const body = await readBody(req);
    const itens = parseItensVendedor(body);
    if (!itens.length) return json({ linhas: [], erros: [], totais: { produtos: 0, repasses: 0, total: 0, comissao: 0 }, precisaAprovacao: false });
    const { catalog, custos, params } = await base();
    let aprovados = [];
    const id = body && typeof body.id === 'string' ? body.id : '';
    if (id) { const doc = await getProposta(id); if (doc && dele(doc, user) && doc.aprovacao) aprovados = doc.aprovacao.aprovadas || []; }
    const vid = body && typeof body.vendaId === 'string' ? body.vendaId : '';
    if (vid) { const v = await getVenda(vid); if (minha(v, user) && v.aprovacao) aprovados = v.aprovacao.aprovadas || []; }
    const calc = calcularPedido({ produtos: catalog.products, site: catalog.site, custos, params, itens, aprovados });
    return json(resumoPedidoVendedor(calc));
  }
  if (r === 'propostas') return salvar(req, user, null);
  if (r === 'vendas') return salvarVenda(req, user, null);
  if (r === 'vendas-status') {
    const v = await getVenda(idDe(req));
    if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
    const body = await readBody(req) || {};
    const novo = body.acao === 'enviar' ? 'aguardando_sinal' : body.acao === 'cancelar' ? 'cancelado' : '';
    if (!novo) return json({ error: 'Ação inválida.' }, 422);
    const { catalog, custos, params } = await base();
    const congelar = d => montarVenda({ existing: d, body: { itens: d.itens }, ator: ator(user), catalog, custos, params });
    const res = mudarStatus(v, novo, { ator: ator(user), motivo: body.motivo, congelar, comissaoPaga: valorPagoDe(await getDadosComissao(user.id), `v:${v.id}`) });
    if (res.error) return json({ error: res.error }, res.status || 409);
    await saveVenda(res.doc);
    await audit({ ator: atorDe(user), acao: `venda.status.${novo}`, alvo: v.id, detalhe: novo === 'cancelado' ? res.doc.motivo : '' });
    return json(verVenda(res.doc));
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });

export const PUT = vendedorOnly(async (req, { user }) => {
  if (rota(req) === 'vendas') {
    const v = await getVenda(idDe(req));
    if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
    return salvarVenda(req, user, v);
  }
  if (rota(req) !== 'propostas') return json({ error: 'Rota desconhecida.' }, 404);
  const doc = await getProposta(idDe(req));
  if (!doc || !dele(doc, user)) return json({ error: 'Proposta não encontrada.' }, 404);
  return salvar(req, user, doc);
}, { mutating: true });

export const DELETE = vendedorOnly(async (req, { user }) => {
  if (rota(req) === 'vendas') {
    const v = await getVenda(idDe(req));
    if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
    if (v.status !== 'rascunho') return json({ error: 'Só rascunhos podem ser apagados. Para desistir de uma venda enviada, cancele.' }, 409);
    await deleteVenda(v.id);
    await audit({ ator: atorDe(user), acao: 'venda.excluir', alvo: v.id });
    return json({ ok: true });
  }
  if (rota(req) !== 'propostas') return json({ error: 'Rota desconhecida.' }, 404);
  const doc = await getProposta(idDe(req));
  if (!doc || !dele(doc, user)) return json({ error: 'Proposta não encontrada.' }, 404);
  await deleteProposta(doc.id);
  await audit({ ator: atorDe(user), acao: 'proposta.excluir', alvo: doc.id });
  return json({ ok: true });
}, { mutating: true });
