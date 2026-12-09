/* Cálculo do pedido para o cliente, igual ao do catálogo (assets/js/catalog.js,
   função calcFor). Fica aqui para rodar no servidor (área do vendedor); os
   testes de paridade comparam os dois para todos os produtos e quantidades.
   O catálogo nunca usa a "promoção" (volumes[q][1]); sempre volumes[q][0]. */

export const COSTS_PADRAO = {
  rotulo: {
    'Cápsulas': { 500: 650, 1000: 750 },
    'Líquidos': { 500: 600, 1000: 650 },
    'Gomas e Pastilhas': { 500: 650, 1000: 750 },
    'Solúveis': { 500: 790, 1000: 950 },
  },
  anvisa: 300,
  arteMin: 300,
  artePreco: 150,
};

export const custosDoSite = site => Object.assign({}, COSTS_PADRAO, (site && site.costs) || {});

export const volumesDe = p => Object.keys(p.volumes || {}).map(Number).sort((a, b) => a - b);
export const precoNaFaixa = (p, q) => { const par = (p.volumes || {})[q]; return Array.isArray(par) ? par[0] : null; };
export const tabelaRotulo = (p, costs) => (p.fornecedor && p.fornecedor.rotulo) || costs.rotulo[p.tipo] || costs.rotulo['Cápsulas'];
export const qtdsRotulo = (p, costs) => Object.keys(tabelaRotulo(p, costs)).map(Number).sort((a, b) => a - b);
export const anvisaDe = (p, costs) => (p.fornecedor && p.fornecedor.anvisa) || costs.anvisa;
export const arteDe = (p, q, costs) => (p.fornecedor && p.fornecedor.arteGratis) ? 0 : (q >= costs.arteMin ? 0 : costs.artePreco);

/** mesmo resultado de calcFor(p, v, rq) do catálogo; `unit` pode vir com desconto */
export function calcPedido(p, q, rq, costs, unit = precoNaFaixa(p, q)) {
  const fab = unit * q;
  const rot = tabelaRotulo(p, costs)[rq];
  const anvisa = anvisaDe(p, costs);
  const arte = arteDe(p, q, costs);
  return { unit, fab, rot, anvisa, arte, total: fab + rot + anvisa + arte };
}
