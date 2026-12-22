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
   GET    ?r=cobrancas&venda=..        → cobranças ao cliente de uma venda dele
   POST   ?r=cobrancas { vendaId, tipo, metodo, valor, descricao } → gera link InfinitePay ou Pix
   POST   ?r=cobranca-cancelar { id } / ?r=cobranca-verificar { id }
          (verificar só consulta a InfinitePay: o vendedor nunca confirma pagamento)

   Nenhuma resposta daqui traz custo, fornecedor ou margem: os dados passam
   por visaoVendedor / resumoPedidoVendedor / propostaParaVendedor, que só
   copiam campos de uma lista fechada.
   GET    ?r=atividade                → sininho: só os clientes deste vendedor
   POST   ?r=atividade-lida { ate }   → marca os avisos como lidos */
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
import { objetivosPublicos } from '../../admin/objetivos.js';
import { montarFeed, marcarLido, aberturas } from '../_lib/atividade.js';
import {
  listCobrancas, cobrancasDaVenda, resumoPagamento, painelCobrancas, criarCobranca, cancelarCobranca, getCobranca,
  processarInfinitePay, cobrancaView, baseUrl, ErroPagamento, encerrarCobrancasDaVenda,
} from '../_lib/cobrancas.js';

const rota = req => new URL(req.url).searchParams.get('r') || '';
const idDe = req => new URL(req.url).searchParams.get('id') || '';
const readBody = async req => { try { return await req.json(); } catch { return null; } };
const dele = (doc, user) => isDoVendedor(doc) && doc.vendedorId === user.id;
const minha = (venda, user) => !!venda && venda.vendedorId === user.id;
const ator = user => ({ tipo: 'vendedor', id: user.id, nome: user.nome });
const verVenda = (v, cobs = []) => ({ ...vendaParaVendedor(v, { comissao: comissaoDaVenda(v) }), pagamento: resumoPagamento(v, cobs) });

async function contaDo(user) {
  const [vendas, dados, params] = await Promise.all([listVendas(), getDadosComissao(user.id), getParams()]);
  return montarConta({ vendas: vendas.filter(v => v.vendedorId === user.id), dados, params, hoje: hojeSP() });
}

async function base() {
  const [{ catalog }, custos, params] = await Promise.all([getCatalog(), getCustos(), getParams()]);
  return { catalog, custos, params };
}

const RESOLVER = { proposta: getProposta, venda: getVenda, cobranca: getCobranca };

export const GET = vendedorOnly(async (req, { user }) => {
  if (new URL(req.url).searchParams.get('r') === 'atividade') {
    // só os clientes deste vendedor
    return json(await montarFeed({ quem: 'v:' + user.id, vendedorId: user.id, limite: 40, resolver: RESOLVER }));
  }
  const r = rota(req);
  if (r === 'catalogo') {
    const { catalog, custos, params } = await base();
    const costs = custosDoSite(catalog.site);
    const produtos = catalog.products
      .filter(p => p.ativo !== false && p.volumes && Object.keys(p.volumes).length)
      .map(p => ({ p, a: analisarProduto(p, custos, params) }))
      .filter(({ a }) => !a.bloqueado)
      .map(({ p, a }) => visaoVendedor(p, a, costs));
    return json({ produtos, anvisaPadrao: costs.anvisa, objetivos: objetivosPublicos() });
  }
  if (r === 'propostas') {
    const id = idDe(req);
    if (id) {
      const doc = await getProposta(id);
      if (!doc || !dele(doc, user)) return json({ error: 'Proposta não encontrada.' }, 404);
      return json(propostaParaVendedor(doc, true));
    }
    const minhas = (await listPropostas()).filter(d => dele(d, user));
    const ab = await aberturas('proposta', minhas.map(d => d.id)).catch(() => ({}));
    return json({ propostas: minhas.map(d => ({ ...propostaParaVendedor(d), abertura: ab[d.id] || null })) });
  }
  if (r === 'vendas') {
    const id = idDe(req);
    if (id) {
      const v = await getVenda(id);
      if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
      return json(verVenda(v, await cobrancasDaVenda(v.id)));
    }
    const [todas, cobs] = await Promise.all([listVendas(), listCobrancas()]);
    return json({ vendas: todas.filter(v => minha(v, user)).map(v => verVenda(v, cobs)) });
  }
  if (r === 'cobrancas') {
    const v = await getVenda(new URL(req.url).searchParams.get('venda'));
    if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
    return json(await painelCobrancas(v, baseUrl(req)));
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
  return json(verVenda(res.doc, await cobrancasDaVenda(res.doc.id)), existing ? 200 : 201);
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
  if (r === 'atividade-lida') {
    const body = await readBody(req) || {};
    await marcarLido('v:' + user.id, typeof body.ate === 'string' && body.ate ? body.ate : undefined);
    return json({ ok: true });
  }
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
    if (novo === 'cancelado') {
      const enc = await encerrarCobrancasDaVenda(v.id, ator(user), 'Venda cancelada');
      if (enc.canceladas) await audit({ ator: atorDe(user), acao: 'cobranca.cancelar', alvo: `venda ${v.id}`, detalhe: `${enc.canceladas} em aberto, junto com a venda` });
    }
    return json(verVenda(res.doc, await cobrancasDaVenda(v.id)));
  }
  if (r === 'cobrancas') {
    const body = await readBody(req) || {};
    const v = await getVenda(String(body.vendaId || ''));
    if (!minha(v, user)) return json({ error: 'Venda não encontrada.' }, 404);
    const res = await criarCobranca({ venda: v, body, ator: ator(user), base: baseUrl(req) });
    if (res.error) return json({ error: res.error }, res.status || 422);
    await audit({ ator: atorDe(user), acao: 'cobranca.criar', alvo: `venda ${v.id}`, detalhe: `cobrança ${res.cob.id}, ${res.cob.tipo}, ${res.cob.metodo}` });
    return json({ cobranca: cobrancaView(res.cob, baseUrl(req)), aviso: res.aviso, ...(await painelCobrancas(v, baseUrl(req))) }, 201);
  }
  if (r === 'cobranca-cancelar' || r === 'cobranca-verificar') {
    const body = await readBody(req) || {};
    const cob = await getCobranca(String(body.id || ''));
    if (!cob || cob.vendedorId !== user.id) return json({ error: 'Cobrança não encontrada.' }, 404);
    const v = await getVenda(cob.vendaId);
    if (!minha(v, user)) return json({ error: 'Cobrança não encontrada.' }, 404);
    if (r === 'cobranca-cancelar') {
      const res = await cancelarCobranca(cob, ator(user));
      if (res.error) return json({ error: res.error }, res.status || 409);
      await audit({ ator: atorDe(user), acao: 'cobranca.cancelar', alvo: `venda ${v.id}`, detalhe: `cobrança ${cob.id}` });
    } else {
      let res;
      try { res = await processarInfinitePay(cob, {}, { origem: 'vendedor' }); } catch (err) { if (err instanceof ErroPagamento) return json({ error: err.message }, 502); throw err; }
      if (res.estado === 'pago') await audit({ ator: { tipo: 'sistema', id: 'infinitepay', nome: 'InfinitePay' }, acao: 'cobranca.paga', alvo: `venda ${v.id}`, detalhe: `cobrança ${cob.id} (verificação do vendedor)` });
      const p = await painelCobrancas(await getVenda(v.id), baseUrl(req));
      return json({ estado: res.estado, ...p });
    }
    return json(await painelCobrancas(v, baseUrl(req)));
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
