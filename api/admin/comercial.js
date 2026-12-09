/* Área comercial do Admin (somente admin).
   GET  ?r=custos                     → parâmetros, tabela de custos e a análise de cada produto/faixa
   PUT  ?r=custos       { itens }     → grava a tabela de custos inteira
   POST ?r=importar     { csv, substituir } → importa linhas "codigo;fornecedor;quantidade;custo"
   GET  ?r=parametros                 → parâmetros comerciais
   PUT  ?r=parametros   { ... }       → grava os parâmetros
   GET  ?r=aprovacoes                 → propostas do vendedor com pedido de desconto (e as decididas recentes)
   POST ?r=aprovacoes&id=..  { acao: 'aprovar'|'recusar', nota } → decide
   GET  ?r=planilha                   → planilha do Google ligada, e-mail da conta de serviço, última sincronização
   PUT  ?r=planilha     { url, auto } → liga, troca ou desliga (url vazia) a planilha
   POST ?r=sincronizar  { aplicar }   → lê a planilha; sem aplicar só mostra as mudanças
   GET  ?r=cron                       → sincronização automática diária (Vercel Cron, com CRON_SECRET) */
import crypto from 'node:crypto';
import { guarded, json } from '../_lib/auth.js';
import { getCatalog } from '../_lib/catalog.js';
import { getProposta, saveProposta, listPropostas } from '../_lib/store.js';
import { audit, ADMIN } from '../_lib/audit.js';
import {
  FORNECEDORES, getParams, saveParams, getCustos, saveCustos, normalizarItemCusto,
  analisarProduto, fornecedorPadrao, calcularPedido, round2,
} from '../_lib/comercial.js';
import { isDoVendedor, decidirAprovacao, statusProposta } from '../_lib/propvendedor.js';
import {
  parseCsv, getPlanilhaCfg, configurarPlanilha, planilhaLigada, googleConfigurado, emailContaServico,
  sincronizar, ErroPlanilha,
} from '../_lib/planilha.js';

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
  return { params, custos, produtos, fornecedores: FORNECEDORES, planilha: await infoPlanilha() };
}

async function infoPlanilha() {
  const cfg = await getPlanilhaCfg();
  return { ligada: planilhaLigada(cfg), url: cfg.url, auto: cfg.auto, ultima: cfg.ultima, googleConfigurado: googleConfigurado(), email: emailContaServico() };
}
const TRAVADA = 'Os custos vêm da planilha do Google. Altere na planilha e sincronize, ou desligue a planilha para editar aqui.';
const erroPlanilha = err => { if (err instanceof ErroPlanilha) return json({ error: err.message }, 422); throw err; };

/* Vercel Cron: GET com "Authorization: Bearer <CRON_SECRET>" */
const hash = s => crypto.createHash('sha256').update(String(s)).digest();
async function cron(req) {
  const segredo = process.env.CRON_SECRET || '';
  if (segredo.length < 16) return json({ error: 'CRON_SECRET não configurado.' }, 503);
  if (!crypto.timingSafeEqual(hash(req.headers.get('authorization') || ''), hash(`Bearer ${segredo}`))) return json({ error: 'Não autorizado.' }, 401);
  const cfg = await getPlanilhaCfg();
  if (!planilhaLigada(cfg) || !cfg.auto) return json({ ok: true, feito: 'nada: planilha desligada ou sem sincronização automática' });
  try {
    const r = await sincronizar({ aplicar: true, origem: 'automatica' });
    await audit({ ator: { tipo: 'sistema', id: 'cron', nome: 'Sincronização automática' }, acao: 'custos.sincronizar', resultado: r.aplicado ? 'ok' : 'bloqueada',
      alvo: `${r.resumo.alteradas} alteradas, ${r.resumo.novas} novas, ${r.resumo.removidas} removidas`, detalhe: r.bloqueada || '' });
    return json({ ok: true, aplicado: r.aplicado, resumo: r.resumo });
  } catch (err) {
    await audit({ ator: { tipo: 'sistema', id: 'cron', nome: 'Sincronização automática' }, acao: 'custos.sincronizar', resultado: 'erro', detalhe: err instanceof ErroPlanilha ? err.message : 'erro interno' });
    if (err instanceof ErroPlanilha) return json({ ok: false, error: err.message }, 200);
    throw err;
  }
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

const getAdmin = guarded(async req => {
  const r = rota(req);
  if (r === 'custos') return json(await painelCustos());
  if (r === 'planilha') return json(await infoPlanilha());
  if (r === 'parametros') return json({ params: await getParams(), fornecedores: FORNECEDORES });
  if (r === 'aprovacoes') return json(await listarAprovacoes());
  return json({ error: 'Rota desconhecida.' }, 404);
});
export const GET = req => (rota(req) === 'cron' ? cron(req).catch(err => { console.error('[cron]', err.message); return json({ error: 'Erro interno.' }, 500); }) : getAdmin(req));

export const PUT = guarded(async req => {
  const r = rota(req);
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);
  if (r === 'custos') {
    if (!body.itens || typeof body.itens !== 'object') return json({ error: 'Envie a tabela de custos.' }, 422);
    let itensNovos = body.itens;
    if (planilhaLigada(await getPlanilhaCfg())) {
      // com a planilha ligada, custo e fornecedor ficam como estão; só os ajustes do Admin mudam
      const atual = (await getCustos()).itens;
      itensNovos = {};
      for (const cod of new Set([...Object.keys(atual), ...Object.keys(body.itens)])) {
        const a = atual[cod] || {}, b = body.itens[cod] || {};
        itensNovos[cod] = { ...a, comissaoPct: b.comissaoPct ?? null, descontoMaxPct: b.descontoMaxPct ?? null, bloqueado: b.bloqueado === true, fornecedor: a.fornecedor ?? null, faixas: a.faixas || {} };
      }
    }
    const doc = await saveCustos(itensNovos);
    await audit({ ator: ADMIN, acao: 'custos.salvar', alvo: `${Object.keys(doc.itens).length} produtos` });
    return json(await painelCustos());
  }
  if (r === 'parametros') {
    const params = await saveParams(body.params || body);
    await audit({ ator: ADMIN, acao: 'parametros.salvar' });
    return json({ params, fornecedores: FORNECEDORES });
  }
  if (r === 'planilha') {
    try { await configurarPlanilha({ url: body.url, auto: body.auto }); } catch (err) { return erroPlanilha(err); }
    const info = await infoPlanilha();
    await audit({ ator: ADMIN, acao: info.ligada ? 'planilha.ligar' : 'planilha.desligar', detalhe: info.ligada ? `automática: ${info.auto ? 'sim' : 'não'}` : '' });
    return json(info);
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });

export const POST = guarded(async req => {
  const r = rota(req);
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);

  if (r === 'importar') {
    if (planilhaLigada(await getPlanilhaCfg())) return json({ error: TRAVADA }, 409);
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

  if (r === 'sincronizar') {
    let res;
    try { res = await sincronizar({ aplicar: body.aplicar === true, origem: 'manual' }); } catch (err) {
      if (body.aplicar === true && err instanceof ErroPlanilha) await audit({ ator: ADMIN, acao: 'custos.sincronizar', resultado: 'erro', detalhe: err.message });
      return erroPlanilha(err);
    }
    if (res.aplicado) {
      await audit({ ator: ADMIN, acao: 'custos.sincronizar', alvo: `${res.resumo.alteradas} alteradas, ${res.resumo.novas} novas, ${res.resumo.removidas} removidas` });
      return json({ ...res, ...(await painelCustos()) });
    }
    return json(res);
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
