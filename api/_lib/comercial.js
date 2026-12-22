/* Regras comerciais da área do vendedor: tabela de custos (privada),
   parâmetros, desconto automático e comissão.

   Tudo que está aqui é interno. As rotas do vendedor só devolvem o que sai
   de `visaoVendedor` / `resumoPedidoVendedor`, que nunca trazem custo,
   fornecedor nem margem. A tabela de custos fica numa chave própria do banco,
   separada do catálogo: nunca entra no catálogo público nem nas propostas. */
import { kvGet, kvSet } from './store.js';
import { custosDoSite, precoNaFaixa, volumesDe, qtdsRotulo, calcPedido } from './preco.js';
import { objetivosDe } from '../../admin/objetivos.js';

const PARAMS_KEY = 'capsbr:comercial:params';
const CUSTOS_KEY = 'capsbr:comercial:custos';

export const FORNECEDORES = {
  capsexpress: 'CapsExpress',
  alphafitus: 'Alphafitus',
  haga7: 'Haga7',
  outro: 'Outro fornecedor',
};

export const PARAMS_PADRAO = {
  impostoPct: 3,
  rotuloAbsorvido: 150,
  rotuloAbsorvidoMinQtd: 300,
  margemMinimaPct: 4,
  tetoDescontoPct: 5,
  margemBaixaLimitePct: 6,
  comissaoMargemBaixaPct: 2,
  bonusPp: 0.5,
  bonusMetaMensal: 100000,
  fornecedores: {
    capsexpress: { acrescimoPct: 5, absorveRotulo: true, comissaoPct: 5, descontoPermitido: true },
    alphafitus: { acrescimoPct: 0, absorveRotulo: false, comissaoPct: 3, descontoPermitido: false },
    haga7: { acrescimoPct: 0, absorveRotulo: false, comissaoPct: 5, descontoPermitido: true },
    outro: { acrescimoPct: 0, absorveRotulo: true, comissaoPct: 5, descontoPermitido: true },
  },
};

const num = (v, min, max, def) => { const n = Number(typeof v === 'string' ? v.replace(',', '.') : v); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
export const round2 = n => Math.round(Number((n * 100).toPrecision(12))) / 100;
const floor1 = n => Math.floor(Number((n * 10).toPrecision(12))) / 10;

/** normaliza parâmetros vindos do Admin; valores fora da faixa voltam ao padrão */
export function normalizarParams(raw = {}) {
  const P = PARAMS_PADRAO, out = {};
  out.impostoPct = num(raw.impostoPct, 0, 50, P.impostoPct);
  out.rotuloAbsorvido = num(raw.rotuloAbsorvido, 0, 100000, P.rotuloAbsorvido);
  out.rotuloAbsorvidoMinQtd = Math.round(num(raw.rotuloAbsorvidoMinQtd, 0, 1000000, P.rotuloAbsorvidoMinQtd));
  out.margemMinimaPct = num(raw.margemMinimaPct, -50, 90, P.margemMinimaPct);
  out.tetoDescontoPct = num(raw.tetoDescontoPct, 0, 90, P.tetoDescontoPct);
  out.margemBaixaLimitePct = num(raw.margemBaixaLimitePct, -50, 90, P.margemBaixaLimitePct);
  out.comissaoMargemBaixaPct = num(raw.comissaoMargemBaixaPct, 0, 50, P.comissaoMargemBaixaPct);
  out.bonusPp = num(raw.bonusPp, 0, 20, P.bonusPp);
  out.bonusMetaMensal = num(raw.bonusMetaMensal, 0, 1e9, P.bonusMetaMensal);
  out.fornecedores = {};
  for (const k of Object.keys(FORNECEDORES)) {
    const d = P.fornecedores[k], r = (raw.fornecedores && raw.fornecedores[k]) || {};
    out.fornecedores[k] = {
      acrescimoPct: num(r.acrescimoPct, 0, 100, d.acrescimoPct),
      absorveRotulo: typeof r.absorveRotulo === 'boolean' ? r.absorveRotulo : d.absorveRotulo,
      comissaoPct: num(r.comissaoPct, 0, 50, d.comissaoPct),
      descontoPermitido: typeof r.descontoPermitido === 'boolean' ? r.descontoPermitido : d.descontoPermitido,
    };
  }
  return out;
}

const parseJSON = s => { if (!s) return null; if (typeof s === 'object') return s; try { return JSON.parse(s); } catch { return null; } };

export async function getParams() { return normalizarParams(parseJSON(await kvGet(PARAMS_KEY)) || {}); }
export async function saveParams(raw) { const p = normalizarParams(raw); await kvSet(PARAMS_KEY, JSON.stringify(p)); return p; }

/** tabela de custos: { itens: { [codigo]: { fornecedor, faixas: {qtd: custo}, comissaoPct, descontoMaxPct, bloqueado } }, atualizadoEm } */
export async function getCustos() {
  const doc = parseJSON(await kvGet(CUSTOS_KEY)) || {};
  return { itens: doc.itens && typeof doc.itens === 'object' ? doc.itens : {}, atualizadoEm: doc.atualizadoEm || null };
}

const CODIGO_RE = /^[A-Z]{1,3}-\d{1,4}$/;
export function normalizarItemCusto(raw = {}) {
  const fornecedor = FORNECEDORES[raw.fornecedor] ? raw.fornecedor : null;
  const faixas = {};
  for (const [k, v] of Object.entries(raw.faixas || {})) {
    const q = Math.round(Number(k));
    if (!(q >= 1 && q <= 1000000)) continue;
    if (v === null || v === '' || v === undefined) continue;
    const c = num(v, 0.0001, 100000, null);
    if (c !== null) faixas[q] = Math.round(c * 10000) / 10000;
  }
  const opt = (v, min, max) => (v === null || v === '' || v === undefined) ? null : num(v, min, max, null);
  return {
    fornecedor,
    faixas,
    comissaoPct: opt(raw.comissaoPct, 0, 50),
    descontoMaxPct: opt(raw.descontoMaxPct, 0, 90),
    bloqueado: raw.bloqueado === true,
  };
}

export async function saveCustos(itensRaw) {
  const itens = {};
  for (const [codigo, raw] of Object.entries(itensRaw || {})) {
    const c = String(codigo).toUpperCase();
    if (CODIGO_RE.test(c)) itens[c] = normalizarItemCusto(raw);
  }
  const doc = { itens, atualizadoEm: new Date().toISOString() };
  await kvSet(CUSTOS_KEY, JSON.stringify(doc));
  return doc;
}

/** fornecedor padrão de um produto do catálogo (quando a tabela não diz) */
export function fornecedorPadrao(p) {
  const nome = String((p.fornecedor && p.fornecedor.nome) || '').toLowerCase();
  if (nome.includes('alpha')) return 'alphafitus';
  if (nome.includes('haga')) return 'haga7';
  return 'capsexpress';
}

/* ---------- cálculo de uma linha (produto + faixa) ----------
   Fórmulas do documento da área do vendedor:
     receita  = P * q
     imposto  = imposto% * receita
     comissao = c * receita
     liquido  = (P - custo_ajustado) * q - imposto - rotulo_absorvido - comissao
   A taxa c cai para a "comissão de margem baixa" quando a margem antes da
   comissão (já com o desconto) fica abaixo do limite. Uma comissão fixa
   definida no produto substitui a regra automática. */
export function calcLinha({ precoUnit, q, custoBase, fornecedor, params, item = {} }) {
  const fc = params.fornecedores[fornecedor] || params.fornecedores.capsexpress;
  const custoUnit = custoBase * (1 + fc.acrescimoPct / 100);
  const rotulo = fc.absorveRotulo && q >= params.rotuloAbsorvidoMinQtd ? params.rotuloAbsorvido : 0;
  const receita = precoUnit * q;
  const imposto = params.impostoPct / 100 * receita;
  const antes = (precoUnit - custoUnit) * q - imposto - rotulo;
  const margemAntesPct = receita > 0 ? antes / receita * 100 : 0;
  let comissaoPct;
  if (item.comissaoPct !== null && item.comissaoPct !== undefined) comissaoPct = item.comissaoPct;
  else comissaoPct = margemAntesPct < params.margemBaixaLimitePct ? params.comissaoMargemBaixaPct : fc.comissaoPct;
  const comissao = comissaoPct / 100 * receita;
  const liquido = antes - comissao;
  return {
    q, precoUnit, receita, imposto, custoUnit, custoTotal: custoUnit * q, rotuloAbsorvido: rotulo,
    margemAntesPct, comissaoPct, comissao, liquido, margemLiquidaPct: receita > 0 ? liquido / receita * 100 : 0,
  };
}

/** maior desconto (%) que o vendedor aplica sozinho nessa faixa */
export function calcDescontoAuto({ preco, q, custoBase, fornecedor, params, item = {} }) {
  if (item.descontoMaxPct !== null && item.descontoMaxPct !== undefined) return item.descontoMaxPct;
  const fc = params.fornecedores[fornecedor] || params.fornecedores.capsexpress;
  if (!fc.descontoPermitido) return 0;
  const base = calcLinha({ precoUnit: preco, q, custoBase, fornecedor, params, item });
  if (base.margemAntesPct < params.margemBaixaLimitePct || base.margemLiquidaPct < params.margemMinimaPct) return 0;
  // P_min = (custo_ajustado + rotulo/q) / (1 - imposto - c - f)
  const c = base.comissaoPct / 100, t = params.impostoPct / 100, f = params.margemMinimaPct / 100;
  const den = 1 - t - c - f;
  if (den <= 0) return 0;
  const pMin = (base.custoUnit + base.rotuloAbsorvido / q) / den;
  let d = Math.max(0, Math.min(params.tetoDescontoPct, (1 - pMin / preco) * 100));
  d = floor1(d);
  // confere com o cálculo completo (a taxa pode mudar com o desconto)
  for (let i = 0; i < 1000 && d > 0; i++) {
    const l = calcLinha({ precoUnit: preco * (1 - d / 100), q, custoBase, fornecedor, params, item });
    if (l.margemLiquidaPct >= params.margemMinimaPct - 1e-9 && (item.comissaoPct != null || l.comissaoPct === base.comissaoPct)) break;
    d = floor1(d - 0.1);
  }
  return Math.max(0, d);
}

/** análise completa de um produto do catálogo (uso interno e do Admin) */
export function analisarProduto(p, custos, params) {
  const item = (custos.itens && custos.itens[p.id]) || {};
  const fornecedor = item.fornecedor || fornecedorPadrao(p);
  const faixas = volumesDe(p).map(q => {
    const preco = precoNaFaixa(p, q);
    const custoBase = item.faixas ? item.faixas[q] : undefined;
    if (!(custoBase > 0) || !(preco > 0)) return { q, preco, disponivel: false, motivo: 'sem_custo' };
    const l = calcLinha({ precoUnit: preco, q, custoBase, fornecedor, params, item });
    const descontoAutoPct = calcDescontoAuto({ preco, q, custoBase, fornecedor, params, item });
    const fc = params.fornecedores[fornecedor];
    const podePedirDesconto = !!fc.descontoPermitido && !item.bloqueado && l.margemAntesPct >= params.margemBaixaLimitePct && l.liquido > 0;
    return { ...l, preco, custoBase, disponivel: !item.bloqueado, descontoAutoPct, podePedirDesconto, prejuizo: l.liquido < 0 };
  });
  return { codigo: p.id, fornecedor, bloqueado: !!item.bloqueado, item, faixas };
}

/* ---------- o que o vendedor pode ver ----------
   Lista branca de campos: nada de custo, fornecedor, margem ou líquido. */
export function visaoVendedor(p, analise, costs) {
  return {
    codigo: p.id,
    titulo: p.titulo,
    tipo: p.tipo,
    categoria: p.categoria,
    objetivos: objetivosDe(p),
    tamanho: p.tamanho,
    rotulos: qtdsRotulo(p, costs),
    faixas: analise.faixas.map(f => f.disponivel ? {
      qtd: f.q,
      precoUnit: f.preco,
      totalProdutos: round2(f.preco * f.q),
      comissaoPct: f.comissaoPct,
      comissaoValor: round2(f.comissao),
      descontoAutoPct: f.descontoAutoPct,
      podePedirDesconto: f.podePedirDesconto,
      disponivel: true,
    } : { qtd: f.q, precoUnit: f.preco, disponivel: false }),
  };
}

export const MAX_DESCONTO_PEDIDO = 50;

/** calcula um pedido do vendedor: itens [{ codigo, quantidade, descontoPct, rotulo }] */
export function calcularPedido({ produtos, site, custos, params, itens, aprovados = [] }) {
  const costs = custosDoSite(site);
  const byId = new Map(produtos.map(p => [p.id, p]));
  const linhas = [], erros = [];
  for (const it of itens) {
    const p = byId.get(it.codigo);
    if (!p || p.ativo === false) { erros.push(`Fórmula indisponível: ${it.codigo}`); continue; }
    const a = analisarProduto(p, custos, params);
    if (a.bloqueado) { erros.push(`${p.id} não está liberada para venda pela área do vendedor.`); continue; }
    const f = a.faixas.find(x => x.q === it.quantidade);
    if (!f) { erros.push(`${p.id}: quantidade ${it.quantidade} não existe no catálogo.`); continue; }
    if (!f.disponivel) { erros.push(`${p.id}: a faixa de ${it.quantidade} un. ainda não está liberada.`); continue; }
    const descontoPct = Math.min(MAX_DESCONTO_PEDIDO, Math.max(0, Math.round((Number(it.descontoPct) || 0) * 10) / 10));
    const rqs = qtdsRotulo(p, costs);
    const rotulo = rqs.includes(it.rotulo) ? it.rotulo : rqs[0];
    const unit = round2(f.preco * (1 - descontoPct / 100));
    const cli = calcPedido(p, f.q, rotulo, costs, unit);
    const l = calcLinha({ precoUnit: unit, q: f.q, custoBase: f.custoBase, fornecedor: a.fornecedor, params, item: a.item });
    const acima = descontoPct > f.descontoAutoPct + 1e-9;
    const aprovado = acima && aprovados.some(x => x.codigo === p.id && x.quantidade === f.q && descontoPct <= x.descontoPct + 1e-9);
    if (acima && !f.podePedirDesconto && !aprovado) { erros.push(`${p.id}: esta faixa não aceita desconto acima de ${f.descontoAutoPct.toLocaleString('pt-BR')}%.`); continue; }
    linhas.push({
      codigo: p.id, titulo: p.titulo, quantidade: f.q, rotulo, descontoPct, descontoAutoPct: f.descontoAutoPct,
      precisaAprovacao: acima && !aprovado,
      precoUnit: unit, produtos: round2(cli.fab), rotuloImpresso: cli.rot, anvisa: cli.anvisa, arte: cli.arte, total: round2(cli.total),
      comissaoPct: l.comissaoPct, comissaoValor: round2(l.comissao),
      _interno: l,
    });
  }
  const soma = k => round2(linhas.reduce((s, l) => s + l[k], 0));
  const totais = { produtos: soma('produtos'), repasses: round2(soma('total') - soma('produtos')), total: soma('total'), comissao: soma('comissaoValor') };
  return { linhas, erros, totais, precisaAprovacao: linhas.some(l => l.precisaAprovacao) };
}

/** versão do pedido sem nenhum dado interno (para o vendedor) */
export function resumoPedidoVendedor(r) {
  return {
    linhas: r.linhas.map(({ _interno, ...l }) => l),
    erros: r.erros,
    totais: r.totais,
    precisaAprovacao: r.precisaAprovacao,
  };
}
