/* Área comercial do Admin (somente admin).
   GET  ?r=custos                     → parâmetros, tabela de custos e a análise de cada produto/faixa
   PUT  ?r=custos       { itens }     → grava a tabela de custos inteira
   POST ?r=importar     { csv, substituir } → importa linhas "codigo;fornecedor;quantidade;custo"
   GET  ?r=parametros                 → parâmetros comerciais
   PUT  ?r=parametros   { ... }       → grava os parâmetros
   GET  ?r=aprovacoes                 → propostas do vendedor com pedido de desconto (e as decididas recentes)
   POST ?r=aprovacoes&id=..  { acao: 'aprovar'|'recusar', nota } → decide */
import { guarded, json } from '../_lib/auth.js';
import { getCatalog } from '../_lib/catalog.js';
import { getProposta, saveProposta, listPropostas } from '../_lib/store.js';
import { audit, ADMIN } from '../_lib/audit.js';
import {
  FORNECEDORES, getParams, saveParams, getCustos, saveCustos, normalizarItemCusto,
  analisarProduto, fornecedorPadrao, calcularPedido, round2,
} from '../_lib/comercial.js';
import { isDoVendedor, decidirAprovacao, statusProposta } from '../_lib/propvendedor.js';

const r2 = n => (typeof n === 'number' && Number.isFinite(n) ? round2(n) : n);
const roundFaixa = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, r2(v)]));
const rota = req => new URL(req.url).searchParams.get('r') || '';
const readBody = async req => { try { return await req.json(); } catch { return null; } };

async function painelCustos() {
  const [{ catalog }, custos, params] = await Promise.all([getCatalog(), getCustos(), getParams()]);
  const produtos = catalog.products.map(p => {
    const a = analisarProduto(p, custos, params);
    return {
      codigo: p.id, titulo: p.titulo, tipo: p.tipo, ativo: p.ativo !== false,
      fornecedorCatalogo: (p.fornecedor && p.fornecedor.nome) || '',
      fornecedorSugerido: fornecedorPadrao(p),
      fornecedor: a.fornecedor, bloqueado: a.bloqueado,
      comissaoPct: a.item.comissaoPct ?? null, descontoMaxPct: a.item.descontoMaxPct ?? null,
      faixas: a.faixas.map(roundFaixa),
    };
  });
  return { params, custos, produtos, fornecedores: FORNECEDORES };
}

/* CSV: codigo;fornecedor;quantidade;custo  (aceita ; , ou tab; decimal com vírgula) */
function parseCsv(text) {
  const linhas = String(text || '').split(/\r?\n/).slice(0, 5000);
  const ok = [], erros = [];
  const forn = s => { const k = String(s || '').trim().toLowerCase().replace(/\s+/g, ''); return Object.keys(FORNECEDORES).find(f => f === k || FORNECEDORES[f].toLowerCase().replace(/\s+/g, '') === k) || (k === '' ? null : undefined); };
  linhas.forEach((raw, i) => {
    const t = raw.trim();
    if (!t || /^c[oó]digo/i.test(t) || t.startsWith('#')) return;
    const sep = t.includes(';') ? ';' : t.includes('\t') ? '\t' : ',';
    const cols = t.split(sep).map(s => s.trim());
    if (cols.length < 4) { erros.push({ linha: i + 1, erro: 'Esperado: código; fornecedor; quantidade; custo' }); return; }
    const [codigo, f, q, c] = cols;
    const fornecedor = forn(f);
    const quantidade = Math.round(Number(String(q).replace(/\./g, '')));
    const custo = Number(String(c).replace(/[R$\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!/^[A-Z]{1,3}-\d{1,4}$/i.test(codigo)) erros.push({ linha: i + 1, erro: `Código inválido: ${codigo}` });
    else if (fornecedor === undefined) erros.push({ linha: i + 1, erro: `Fornecedor desconhecido: ${f}` });
    else if (!(quantidade > 0)) erros.push({ linha: i + 1, erro: `Quantidade inválida: ${q}` });
    else if (!(custo > 0)) erros.push({ linha: i + 1, erro: `Custo inválido: ${c}` });
    else ok.push({ codigo: codigo.toUpperCase(), fornecedor, quantidade, custo });
  });
  return { ok, erros };
}

async function listarAprovacoes() {
  const [{ catalog }, custos, params, todas] = await Promise.all([getCatalog(), getCustos(), getParams(), listPropostas()]);
  const doVendedor = todas.filter(d => isDoVendedor(d) && d.aprovacao);
  const pendentes = [], recentes = [];
  for (const d of doVendedor) {
    // análise interna (custo e margem) recalculada com os parâmetros atuais
    const calc = calcularPedido({ produtos: catalog.products, site: catalog.site, custos, params, itens: d.itens || [], aprovados: d.itens || [] });
    const linhas = (d.itens || []).map(it => {
      const l = calc.linhas.find(x => x.codigo === it.codigo);
      const pedida = (d.aprovacao.linhas || []).find(x => x.codigo === it.codigo);
      return {
        codigo: it.codigo, titulo: l ? l.titulo : it.codigo, quantidade: it.quantidade, descontoPct: it.descontoPct,
        descontoAutoPct: l ? l.descontoAutoPct : null, pedido: !!pedida,
        precoUnit: l ? l.precoUnit : null, produtos: l ? l.produtos : null,
        comissaoPct: l ? l._interno.comissaoPct : null, comissao: l ? r2(l._interno.comissao) : null,
        liquido: l ? r2(l._interno.liquido) : null, margemLiquidaPct: l ? r2(l._interno.margemLiquidaPct) : null,
        erro: l ? null : (calc.erros.find(e => e.includes(it.codigo)) || 'Indisponível'),
      };
    });
    const item = {
      id: d.id, cliente: d.cliente, vendedorNome: d.vendedorNome, status: statusProposta(d),
      justificativa: d.aprovacao.justificativa || '', nota: d.aprovacao.nota || '',
      pedidoEm: d.aprovacao.pedidoEm, decididoEm: d.aprovacao.decididoEm || null,
      totais: d.resumo ? d.resumo.totais : null, linhas,
    };
    (item.status === 'pendente' ? pendentes : recentes).push(item);
  }
  recentes.sort((a, b) => (b.decididoEm || '').localeCompare(a.decididoEm || ''));
  return { pendentes, recentes: recentes.slice(0, 30) };
}

export const GET = guarded(async req => {
  const r = rota(req);
  if (r === 'custos') return json(await painelCustos());
  if (r === 'parametros') return json({ params: await getParams(), fornecedores: FORNECEDORES });
  if (r === 'aprovacoes') return json(await listarAprovacoes());
  return json({ error: 'Rota desconhecida.' }, 404);
});

export const PUT = guarded(async req => {
  const r = rota(req);
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);
  if (r === 'custos') {
    if (!body.itens || typeof body.itens !== 'object') return json({ error: 'Envie a tabela de custos.' }, 422);
    const doc = await saveCustos(body.itens);
    await audit({ ator: ADMIN, acao: 'custos.salvar', alvo: `${Object.keys(doc.itens).length} produtos` });
    return json(await painelCustos());
  }
  if (r === 'parametros') {
    const params = await saveParams(body.params || body);
    await audit({ ator: ADMIN, acao: 'parametros.salvar' });
    return json({ params, fornecedores: FORNECEDORES });
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });

export const POST = guarded(async req => {
  const r = rota(req);
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);

  if (r === 'importar') {
    const { ok, erros } = parseCsv(body.csv);
    if (!ok.length) return json({ error: erros.length ? `Nenhuma linha válida. Primeiro erro na linha ${erros[0].linha}: ${erros[0].erro}` : 'Cole as linhas do CSV.', erros }, 422);
    const atual = body.substituir ? { itens: {} } : await getCustos();
    const itens = JSON.parse(JSON.stringify(atual.itens));
    for (const l of ok) {
      const it = itens[l.codigo] || { faixas: {} };
      if (l.fornecedor) it.fornecedor = l.fornecedor;
      it.faixas = { ...(it.faixas || {}), [l.quantidade]: l.custo };
      itens[l.codigo] = normalizarItemCusto(it);
    }
    await saveCustos(itens);
    await audit({ ator: ADMIN, acao: 'custos.importar', alvo: `${ok.length} linhas`, detalhe: body.substituir ? 'substituiu a tabela' : 'mesclou' });
    return json({ importadas: ok.length, erros, ...(await painelCustos()) });
  }

  if (r === 'aprovacoes') {
    const id = new URL(req.url).searchParams.get('id');
    const doc = id && await getProposta(id);
    if (!doc || !isDoVendedor(doc)) return json({ error: 'Proposta não encontrada.' }, 404);
    const acao = body.acao === 'aprovar' ? 'aprovar' : body.acao === 'recusar' ? 'recusar' : '';
    const res = decidirAprovacao(doc, acao, body.nota);
    if (res.error) return json({ error: res.error }, 409);
    await saveProposta(res.doc);
    await audit({ ator: ADMIN, acao: acao === 'aprovar' ? 'desconto.aprovar' : 'desconto.recusar', alvo: doc.id, detalhe: res.doc.aprovacao.nota });
    return json(await listarAprovacoes());
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });
