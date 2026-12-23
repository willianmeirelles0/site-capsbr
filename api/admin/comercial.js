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
   GET  ?r=cron                       → sincronização automática diária (Vercel Cron, com CRON_SECRET)
   GET  ?r=vendas[&id=..]             → todas as vendas (ou uma), com a comissão
   PUT  ?r=vendas&id=..               → edita (itens só no rascunho; comissaoAjuste { valor, motivo })
   POST ?r=vendas-status&id=.. { status, data, motivo } → muda o status
   GET  ?r=comissoes[&vendedor=..&data=..] → resumo por vendedor, ou a conta de um vendedor com a proposta de pagamento
   POST ?r=pagamentos { vendedorId, data, nf, obs } / DELETE ?r=pagamentos&vendedor=..&id=..
   POST ?r=ajustes    { vendedorId, valor, motivo } / DELETE ?r=ajustes&vendedor=..&id=..
   GET  ?r=extrato&vendedor=..[&de=..&ate=..] → extrato do vendedor com saldo
   DELETE ?r=vendas&id=..             → exclui rascunho ou venda cancelada sem comissão paga (venda de teste)
   GET  ?r=lgpd&venda=..              → exporta os dados do cliente (todas as vendas do mesmo CPF/CNPJ)
   POST ?r=lgpd-anonimizar { vendaId } → anonimiza o cliente (só com todas as vendas dele encerradas)
   GET  ?r=encerramento&vendedor=..   → situação para o encerramento e o extrato final
   POST ?r=encerrar { vendedorId, data, regra, transferirPara } / DELETE ?r=encerrar&vendedor=..
   GET  ?r=cobranca-cfg / PUT ?r=cobranca-cfg { handle, sinalPct, pix, quitarAntesDeFaturar } → configuração de pagamentos
   GET  ?r=cobrancas&venda=..         → cobranças ao cliente de uma venda
   POST ?r=cobrancas { vendaId, tipo, metodo, valor, descricao } → gera link InfinitePay ou Pix
   POST ?r=cobranca-cancelar { id } / ?r=cobranca-verificar { id }
   POST ?r=cobranca-recebida { id, data, obs } → registra o recebimento (Pix direto)
   POST ?r=cobranca-desfazer { id }   → desfaz um recebimento registrado à mão
   GET  ?r=atividade                  → sininho: cliente abriu proposta/pagamento, pagamento confirmado
   POST ?r=atividade-lida { ate }     → marca os avisos como lidos
   POST ?r=cobranca-estorno { id, data, obs } → registra o estorno feito no app da InfinitePay (ou Pix devolvido)
   POST ?r=cobranca-estorno-desfazer { id }  → desfaz um estorno registrado por engano
   POST ?r=cobranca-consultar { id }  → consulta na InfinitePay um pagamento já confirmado (detecta estorno)
   GET  ?r=tiny                       → situação da ligação com o Tiny ERP (nunca devolve tokens)
   PUT  ?r=tiny { ncm, origem, unidade } → dados fiscais padrão dos produtos enviados ao Tiny
   POST ?r=tiny-conectar              → endereço do login do Tiny (OAuth)
   POST ?r=tiny-retorno { code, state } → conclui a ligação (chamado por /admin/tiny-retorno.html)
   POST ?r=tiny-testar / ?r=tiny-desconectar
   GET  ?r=tiny-produtos              → catálogo comparado com os produtos do Tiny
   POST ?r=tiny-produtos { codigos }  → cadastra no Tiny (até 5 por chamada)
   GET  ?r=tiny-pesos                 → embalagens e pesos por fórmula (só no painel)
   PUT  ?r=tiny-pesos { embalagens, produtos } → salva os pesos (gramas)
   POST ?r=tiny-pesos { codigos }     → envia os pesos ao Tiny (até 5 por chamada)
   GET/PUT ?r=tiny-vendas             → pedidos automáticos, frete na nota, contas a receber
   GET  ?r=tiny-opcoes                → formas de recebimento e categorias do Tiny
   POST ?r=tiny-pedido { vendaId }    → envia o pedido da venda ao Tiny (uma vez só)
   POST ?r=tiny-nota-gerar { vendaId } → cria a nota no Tiny como rascunho (só com tudo pago)
   POST ?r=tiny-nota-emitir { vendaId, confirmarValor } → manda a nota conferida para a SEFAZ
   POST ?r=tiny-nota-atualizar { vendaId } → consulta a nota; autorizada, a venda vira Faturado
   POST ?r=tiny-contas { vendaId }    → lança no Tiny os pagamentos da venda que faltam
   O cron diário também confere os estornos dos pagamentos pela InfinitePay e renova a ligação com o Tiny.
   Cancelar ou devolver a venda cancela as cobranças em aberto dela. */
import crypto from 'node:crypto';
import { getCfgVendas, salvarCfgVendas, opcoesTiny, enviarPedido, gerarNota, emitirNota, sincronizarNota, lancarConta, aposStatus, cronVendasTiny, tinyDaVenda, TINY } from '../_lib/tinyVendas.js';
import { guarded, json } from '../_lib/auth.js';
import { getCatalog } from '../_lib/catalog.js';
import { getProposta, saveProposta, listPropostas } from '../_lib/store.js';
import { revokeAll } from '../_lib/vsession.js';
import { montarFeed, marcarLido } from '../_lib/atividade.js';
import { audit, ADMIN } from '../_lib/audit.js';
import {
  FORNECEDORES, getParams, saveParams, getCustos, saveCustos, normalizarItemCusto,
  analisarProduto, fornecedorPadrao, calcularPedido, round2,
} from '../_lib/comercial.js';
import { isDoVendedor, decidirAprovacao, statusProposta } from '../_lib/propvendedor.js';
import { listUsers, getUser, updateUser } from '../_lib/users.js';
import { getVenda, saveVenda, deleteVenda, listVendas, montarVenda, mudarStatus, STATUS, vendasDoTitular, anonimizarVenda, ANONIMO } from '../_lib/vendas.js';
import {
  montarConta, propostaPagamento, getDadosComissao, registrarPagamento, excluirPagamento, lancarAjuste, excluirAjuste,
  comissaoDaVenda, valorPagoDe, hojeSP, dataValida, montarExtrato, salvarEncerramento, REGRAS_SAIDA, ENCERRADA,
} from '../_lib/comissoes.js';
import {
  getCfgPagamentos, saveCfgPagamentos, pagamentosConfigurado, apiKeyConfigurada, PARCELAS_ASSUMIDAS, listCobrancas, cobrancasDaVenda,
  excluirCobrancasDaVenda, resumoPagamento, painelCobrancas, criarCobranca, cancelarCobranca, getCobranca, processarInfinitePay,
  registrarRecebimento, desfazerRecebimento, atualizarVenda, cobrancaView, baseUrl, ErroPagamento, SISTEMA, AUTOMATICO,
  registrarEstorno, desfazerEstorno, encerrarCobrancasDaVenda, verificarEstorno, verificarEstornosDoDia,
} from '../_lib/cobrancas.js';
import {
  tinyConfigurado, statusTiny, salvarFiscal, iniciarConexao, concluirConexao, desconectar as desconectarTiny,
  testarConexao, renovar as renovarTiny, previaProdutos, cadastrarProdutos, verPesos, salvarPesos, enviarPesos, ErroTiny,
} from '../_lib/tiny.js';
import {
  parseCsv, getPlanilhaCfg, configurarPlanilha, planilhaLigada, googleConfigurado, emailContaServico,
  sincronizar, ErroPlanilha,
} from '../_lib/planilha.js';

async function baseComercial() {
  const [{ catalog }, custos, params] = await Promise.all([getCatalog(), getCustos(), getParams()]);
  return { catalog, custos, params };
}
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
  const estornos = await cronEstornos();
  const tiny = await cronTiny();
  try { tiny.vendas = await cronVendasTiny(); } catch (err) { console.error('[cron] tiny vendas', err && err.message); tiny.vendas = { erro: true }; }
  const cfg = await getPlanilhaCfg();
  if (!planilhaLigada(cfg) || !cfg.auto) return json({ ok: true, estornos, tiny, feito: 'nada na planilha: desligada ou sem sincronização automática' });
  try {
    const r = await sincronizar({ aplicar: true, origem: 'automatica' });
    await audit({ ator: { tipo: 'sistema', id: 'cron', nome: 'Sincronização automática' }, acao: 'custos.sincronizar', resultado: r.aplicado ? 'ok' : 'bloqueada',
      alvo: `${r.resumo.alteradas} alteradas, ${r.resumo.novas} novas, ${r.resumo.removidas} removidas`, detalhe: r.bloqueada || '' });
    return json({ ok: true, estornos, tiny, aplicado: r.aplicado, resumo: r.resumo });
  } catch (err) {
    await audit({ ator: { tipo: 'sistema', id: 'cron', nome: 'Sincronização automática' }, acao: 'custos.sincronizar', resultado: 'erro', detalhe: err instanceof ErroPlanilha ? err.message : 'erro interno' });
    if (err instanceof ErroPlanilha) return json({ ok: false, error: err.message }, 200);
    throw err;
  }
}

/** parte do cron: mantém a ligação com o Tiny viva (a renovação vale 1 dia; o cron roda 2 vezes por dia) */
async function cronTiny() {
  if (!tinyConfigurado()) return { ligado: false };
  const st = await statusTiny();
  if (!st.conectado) return { ligado: false };
  try { await renovarTiny({ forcar: true }); return { renovado: true }; } catch (err) {
    await audit({ ator: SISTEMA, acao: 'tiny.renovar', resultado: 'erro', detalhe: err instanceof ErroTiny ? err.message : 'erro interno' });
    return { renovado: false };
  }
}

/** rotas do Tiny ERP (GET, PUT e POST) */
async function rotaTiny(req, r, body) {
  try {
    if (req.method === 'GET' && r === 'tiny') return json(await statusTiny(req));
    if (req.method === 'GET' && r === 'tiny-produtos') {
      const { catalog } = await getCatalog();
      return json(await previaProdutos(catalog));
    }
    if (r === 'tiny-pesos' && req.method !== 'POST') {
      const { catalog } = await getCatalog();
      if (req.method === 'GET') return json(await verPesos(catalog));
      const res = await salvarPesos(catalog, body);
      await audit({ ator: ADMIN, acao: 'tiny.pesos', alvo: `${res.embalagens.length} embalagens, ${res.itens.filter(i => i.liquidoG).length} pesos líquidos` });
      return json(res);
    }
    if (r === 'tiny-vendas' && req.method !== 'POST') {
      if (req.method === 'GET') return json(await getCfgVendas());
      const antes = await getCfgVendas();
      const cfg = await salvarCfgVendas(body);
      const mud = [];
      if (cfg.pedidosAtivo !== antes.pedidosAtivo) mud.push(`pedidos automáticos ${cfg.pedidosAtivo ? 'ligados' : 'desligados'}`);
      if (cfg.contasAtivo !== antes.contasAtivo) mud.push(`contas a receber ${cfg.contasAtivo ? 'ligadas' : 'desligadas'}`);
      if (cfg.frete !== antes.frete) mud.push(`frete ${cfg.frete}`);
      await audit({ ator: ADMIN, acao: 'tiny.vendas', alvo: mud.join(', ') || 'formas e categoria' });
      return json(cfg);
    }
    if (req.method === 'GET' && r === 'tiny-opcoes') return json(await opcoesTiny());
    if (req.method === 'PUT' && r === 'tiny') {
      const res = await salvarFiscal(body);
      if (res.error) return json({ error: res.error }, 422);
      await audit({ ator: ADMIN, acao: 'tiny.fiscal', alvo: `NCM ${res.cfg.ncm}, origem ${res.cfg.origem}, ${res.cfg.unidade}` });
      return json(await statusTiny(req));
    }
    if (req.method !== 'POST') return null;
    if (r === 'tiny-conectar') return json({ url: await iniciarConexao(req) });
    if (r === 'tiny-retorno') {
      const { conta } = await concluirConexao(req, body);
      await audit({ ator: ADMIN, acao: 'tiny.conectar', alvo: (conta && (conta.fantasia || conta.razaoSocial)) || 'Tiny' });
      return json(await statusTiny(req));
    }
    if (r === 'tiny-testar') { await testarConexao(); return json(await statusTiny(req)); }
    if (r === 'tiny-desconectar') { await desconectarTiny(); await audit({ ator: ADMIN, acao: 'tiny.desconectar', alvo: 'Tiny' }); return json(await statusTiny(req)); }
    if (['tiny-pedido', 'tiny-nota-gerar', 'tiny-nota-emitir', 'tiny-nota-atualizar', 'tiny-contas'].includes(r)) {
      const id = String(body.vendaId || '');
      const v0 = await getVenda(id);
      if (!v0) return json({ error: 'Venda não encontrada.' }, 404);
      const antes = v0.status;
      let detalhe = '', erroContas = '';
      try {
      if (r === 'tiny-pedido') { const v = await enviarPedido(id, { origem: 'admin' }); detalhe = `pedido ${v.tiny.pedido.numero || v.tiny.pedido.id}`; }
      else if (r === 'tiny-nota-gerar') { const v = await gerarNota(id); detalhe = `nota ${(v.tiny.nota && v.tiny.nota.numero) || ''} gerada (rascunho)${v.tiny.nota && v.tiny.nota.adotada ? ', já existia no Tiny' : ''}`; }
      else if (r === 'tiny-nota-emitir') { const v = await emitirNota(id, { confirmarValor: body.confirmarValor === true }); detalhe = `nota ${v.tiny.nota.numero}: ${v.tiny.nota.situacao}`; }
      else if (r === 'tiny-nota-atualizar') { const v = await sincronizarNota(id); detalhe = v.tiny && v.tiny.nota ? `nota ${v.tiny.nota.numero || ''}: ${v.tiny.nota.situacao || v.tiny.nota.estado}` : 'sem nota'; }
      else {
        let n = 0;
        for (const c of await cobrancasDaVenda(id)) {
          if (c.status !== 'pago' || (c.tiny && c.tiny.baixadaEm)) continue;
          try { await lancarConta(c.id); n++; } catch (err) { if (!(err instanceof ErroTiny)) throw err; erroContas = err.message; }
        }
        detalhe = `${n} contas lançadas${erroContas ? `, erro: ${erroContas}` : ''}`;
      }
      } catch (err) {
        // toda tentativa de nota fica registrada, inclusive as recusadas
        if (err instanceof ErroTiny) await audit({ ator: ADMIN, acao: r.replace(/-/g, '.'), alvo: `venda ${id}`, resultado: 'erro', detalhe: err.message });
        throw err;
      }
      const depois = await getVenda(id);
      await audit({ ator: ADMIN, acao: r.replace(/-/g, '.'), alvo: `venda ${id}`, detalhe });
      if (depois.status !== antes) await audit({ ator: TINY, acao: `venda.status.${depois.status}`, alvo: id, detalhe: 'nota fiscal autorizada no Tiny' });
      if (erroContas) return json({ error: erroContas, venda: await vendaAdminDe(id) }, 409);
      return json(await vendaAdminDe(id));
    }
    if (r === 'tiny-pesos') {
      const { catalog } = await getCatalog();
      const res = await enviarPesos(catalog, body.codigos);
      const ok = res.resultados.filter(x => x.ok).length, erros = res.resultados.filter(x => !x.ok).length;
      if (ok || erros) await audit({ ator: ADMIN, acao: 'tiny.pesos.enviar', resultado: erros ? 'parcial' : 'ok', alvo: `${ok} enviados${erros ? `, ${erros} com erro` : ''}` });
      return json(res);
    }
    if (r === 'tiny-produtos') {
      const { catalog } = await getCatalog();
      const res = await cadastrarProdutos(catalog, body.codigos);
      const ok = res.resultados.filter(x => x.ok && !x.jaExistia).length, erros = res.resultados.filter(x => !x.ok).length;
      if (ok || erros) await audit({ ator: ADMIN, acao: 'tiny.produtos', resultado: erros ? 'parcial' : 'ok', alvo: `${ok} cadastrados${erros ? `, ${erros} com erro` : ''}` });
      return json(res);
    }
    return null;
  } catch (err) {
    if (err instanceof ErroTiny) return json({ error: err.message, codigo: err.codigo || '' }, err.status || 502);
    throw err;
  }
}

/** parte do cron: estornos feitos no app da InfinitePay */
async function cronEstornos() {
  if (!pagamentosConfigurado()) return { consultadas: 0 };
  try {
    const r = await verificarEstornosDoDia();
    for (const c of r.estornos) await audit({ ator: SISTEMA, acao: 'cobranca.estorno', alvo: `venda ${c.vendaId}`, detalhe: `cobrança ${c.id}: estorno detectado na consulta diária à InfinitePay` });
    return { consultadas: r.consultadas, estornos: r.estornos.length, erros: r.erros };
  } catch (err) {
    console.error('[cron estornos]', err.message);
    return { erro: true };
  }
}

async function listarAprovacoes() {
  const [{ catalog }, custos, params, todas, vendas] = await Promise.all([getCatalog(), getCustos(), getParams(), listPropostas(), listVendas()]);
  const docs = [
    ...todas.filter(d => isDoVendedor(d) && d.aprovacao).map(d => ({ d, tipo: 'proposta', status: statusProposta(d), cliente: d.cliente })),
    ...vendas.filter(v => v.aprovacao && v.aprovacao.status).map(v => ({ d: v, tipo: 'venda', status: v.aprovacao.status, cliente: (v.cliente && v.cliente.nome) || '' })),
  ];
  const pendentes = [], recentes = [];
  for (const { d, tipo, status, cliente } of docs) {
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
      id: d.id, tipo, cliente, vendedorNome: d.vendedorNome, status,
      justificativa: d.aprovacao.justificativa || '', nota: d.aprovacao.nota || '',
      pedidoEm: d.aprovacao.pedidoEm, decididoEm: d.aprovacao.decididoEm || null,
      totais: d.resumo ? d.resumo.totais : null, linhas,
    };
    (item.status === 'pendente' ? pendentes : recentes).push(item);
  }
  recentes.sort((a, b) => (b.decididoEm || '').localeCompare(a.decididoEm || ''));
  return { pendentes, recentes: recentes.slice(0, 30) };
}

/* ---------- vendas e comissões ---------- */
const ATOR_ADMIN = { tipo: 'admin', id: 'admin', nome: 'Admin' };
function vendaAdmin(v, dados, cobs = [], cfgTiny = null) {
  const pagamento = resumoPagamento(v, cobs);
  const out = { ...v, comissao: { valor: comissaoDaVenda(v), pago: dados ? valorPagoDe(dados, `v:${v.id}`) : undefined }, pagamento };
  if (cfgTiny) out.tinyInfo = tinyDaVenda(v, cobs.filter(c => c.vendaId === v.id), pagamento, cfgTiny);
  return out;
}
const vendaAdminDe = async id => { const v = await getVenda(id); return v ? vendaAdmin(v, await getDadosComissao(v.vendedorId), await cobrancasDaVenda(id), await getCfgVendas()) : null; };
async function infoPagamentos(req) {
  return { cfg: await getCfgPagamentos(), configurado: pagamentosConfigurado(), apiKey: apiKeyConfigurada(), parcelasAssumidas: PARCELAS_ASSUMIDAS, site: baseUrl(req) };
}
async function contaDe(vid, todas, params) {
  const [vendas, dados] = await Promise.all([todas ? Promise.resolve(todas) : listVendas(), getDadosComissao(vid)]);
  return { conta: montarConta({ vendas: vendas.filter(v => v.vendedorId === vid), dados, params: params || await getParams(), hoje: hojeSP() }), dados };
}
async function painelComissoes() {
  const [usuarios, vendas, params] = await Promise.all([listUsers(), listVendas(), getParams()]);
  const ids = new Set([...usuarios.map(u => u.id), ...vendas.map(v => v.vendedorId)]);
  const out = [];
  for (const id of ids) {
    const u = usuarios.find(x => x.id === id);
    const { conta } = await contaDe(id, vendas, params);
    out.push({ vendedorId: id, nome: u ? u.nome : (vendas.find(v => v.vendedorId === id) || {}).vendedorNome || id, ativo: u ? u.ativo : false, totais: conta.totais, proximo: conta.proximo, mes: conta.mes });
  }
  return { vendedores: out.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), hoje: hojeSP() };
}

/* ---------- LGPD ---------- */
const FINAIS = ['quitado', ...ENCERRADA];
function exportarTitular(venda, todas, propostas, cobs = []) {
  const doVenda = vendasDoTitular(venda, todas);
  const ids = new Set(doVenda.map(v => v.propostaId).filter(Boolean));
  return {
    geradoEm: new Date().toISOString(),
    aviso: 'Dados pessoais do cliente guardados pela CapsBR na área comercial.',
    titular: venda.cliente,
    vendas: doVenda.map(v => ({
      id: v.id, status: v.status, vendedor: v.vendedorNome, cliente: v.cliente, origemLead: v.origemLead, formaPagamento: v.formaPagamento,
      frete: v.frete, observacao: v.observacao || '', datas: v.datas, totais: { produtos: v.totais.produtos, repasses: v.totais.repasses, frete: v.totais.frete, total: v.totais.total },
      itens: ((v.resumo && v.resumo.linhas) || []).map(l => ({ codigo: l.codigo, titulo: l.titulo, quantidade: l.quantidade, precoUnit: l.precoUnit, descontoPct: l.descontoPct, total: l.total })),
    })),
    pagamentos: cobs.filter(c => doVenda.some(v => v.id === c.vendaId)).map(c => ({ vendaId: c.vendaId, descricao: c.descricao, valor: c.valor, metodo: c.metodo, status: c.status, criadaEm: c.criadaEm, pagoData: c.pagoData || null })),
    propostas: propostas.filter(p => ids.has(p.id)).map(p => ({ id: p.id, cliente: p.cliente, criadaEm: p.criadoEm || null, atualizadaEm: p.atualizadoEm || null })),
  };
}

/* ---------- encerramento do vendedor ---------- */
async function situacaoEncerramento(vid) {
  const [u, vendas, dados, params, propostas, usuarios] = await Promise.all([getUser(vid), listVendas(), getDadosComissao(vid), getParams(), listPropostas(), listUsers()]);
  const minhas = vendas.filter(v => v.vendedorId === vid);
  if (!u && !minhas.length) return null;
  const conta = montarConta({ vendas: minhas, dados, params, hoje: hojeSP() });
  return {
    vendedor: { id: vid, nome: u ? u.nome : (minhas[0] && minhas[0].vendedorNome) || vid, email: u ? u.email : '', ativo: u ? u.ativo : false, criadoEm: u ? u.criadoEm : null },
    encerramento: dados.encerramento, regras: REGRAS_SAIDA, conta, extrato: montarExtrato({ conta, dados }),
    vendasAndamento: minhas.filter(v => !['rascunho', ...FINAIS].includes(v.status)).map(v => ({ id: v.id, cliente: v.cliente.nome, status: v.status, comissao: comissaoDaVenda(v) })),
    rascunhos: minhas.filter(v => v.status === 'rascunho').length,
    propostas: propostas.filter(p => isDoVendedor(p) && p.vendedorId === vid).length,
    outros: usuarios.filter(x => x.id !== vid && x.ativo).map(x => ({ id: x.id, nome: x.nome })),
    hoje: hojeSP(),
  };
}


/* atividade (sininho): resolve as referências do feed na hora de mostrar */
const RESOLVER = { proposta: getProposta, venda: getVenda, cobranca: getCobranca };

const getAdmin = guarded(async req => {
  const r = rota(req);
  if (r === 'atividade') return json(await montarFeed({ quem: 'admin', limite: 40, resolver: RESOLVER }));
  if (r.startsWith('tiny')) { const t = await rotaTiny(req, r, null); if (t) return t; }
  if (r === 'custos') return json(await painelCustos());
  if (r === 'planilha') return json(await infoPlanilha());
  if (r === 'parametros') return json({ params: await getParams(), fornecedores: FORNECEDORES });
  if (r === 'aprovacoes') return json(await listarAprovacoes());
  if (r === 'vendas') {
    const id = new URL(req.url).searchParams.get('id');
    if (id) {
      const v = await getVenda(id);
      if (!v) return json({ error: 'Venda não encontrada.' }, 404);
      return json(await vendaAdminDe(v.id));
    }
    const [vendas, cobs] = await Promise.all([listVendas(), listCobrancas()]);
    const dados = new Map();
    for (const vid of new Set(vendas.map(v => v.vendedorId))) dados.set(vid, await getDadosComissao(vid));
    const cfgTiny = await getCfgVendas();
    return json({ vendas: vendas.map(v => vendaAdmin(v, dados.get(v.vendedorId), cobs, cfgTiny)), status: STATUS, vendedores: (await listUsers()).map(u => ({ id: u.id, nome: u.nome, ativo: u.ativo })) });
  }
  if (r === 'comissoes') {
    const sp = new URL(req.url).searchParams, vid = sp.get('vendedor');
    if (!vid) return json(await painelComissoes());
    const { conta, dados } = await contaDe(vid);
    const data = dataValida(sp.get('data')) ? sp.get('data') : (conta.proximo ? conta.proximo.data : hojeSP());
    const u = await getUser(vid);
    return json({ vendedor: { id: vid, nome: u ? u.nome : vid, ativo: u ? u.ativo : false }, conta, proposta: propostaPagamento(conta, data), pagamentos: dados.pagamentos.slice().reverse(), ajustes: dados.ajustes.slice().reverse(), hoje: hojeSP() });
  }
  if (r === 'extrato') {
    const sp = new URL(req.url).searchParams, vid = sp.get('vendedor') || '';
    if (!vid) return json({ error: 'Informe o vendedor.' }, 422);
    const { conta, dados } = await contaDe(vid);
    const u = await getUser(vid);
    return json({ vendedor: { id: vid, nome: u ? u.nome : vid }, ...montarExtrato({ conta, dados, de: sp.get('de'), ate: sp.get('ate'), interno: true }) });
  }
  if (r === 'lgpd') {
    const v = await getVenda(new URL(req.url).searchParams.get('venda'));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const [todas, propostas, cobs] = await Promise.all([listVendas(), listPropostas(), listCobrancas()]);
    const out = exportarTitular(v, todas, propostas, cobs);
    await audit({ ator: ADMIN, acao: 'lgpd.exportar', alvo: `venda ${v.id}`, detalhe: `${out.vendas.length} vendas` });
    return json(out);
  }
  if (r === 'cobranca-cfg') return json(await infoPagamentos(req));
  if (r === 'cobrancas') {
    const v = await getVenda(new URL(req.url).searchParams.get('venda'));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    return json(await painelCobrancas(v, baseUrl(req), { interno: true }));
  }
  if (r === 'encerramento') {
    const s = await situacaoEncerramento(new URL(req.url).searchParams.get('vendedor') || '');
    return s ? json(s) : json({ error: 'Vendedor não encontrado.' }, 404);
  }
  return json({ error: 'Rota desconhecida.' }, 404);
});
export const GET = req => (rota(req) === 'cron' ? cron(req).catch(err => { console.error('[cron]', err.message); return json({ error: 'Erro interno.' }, 500); }) : getAdmin(req));

export const PUT = guarded(async req => {
  const r = rota(req);
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido.' }, 400);
  if (r.startsWith('tiny')) { const t = await rotaTiny(req, r, body); if (t) return t; }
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
  if (r === 'vendas') {
    const v = await getVenda(new URL(req.url).searchParams.get('id'));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const { catalog, custos, params } = await baseComercial();
    if (v.anonimizadaEm) { delete body.cliente; delete body.observacao; }
    const res = montarVenda({ existing: v, body, ator: ATOR_ADMIN, catalog, custos, params });
    if (res.error) return json({ error: res.error }, res.status || 422);
    const doc = res.doc;
    let detalhe = '';
    if (body.comissaoAjuste !== undefined) {
      if (body.comissaoAjuste === null) { delete doc.comissaoAjuste; detalhe = 'comissão volta ao cálculo'; }
      else {
        const valor = r2(Number(String(body.comissaoAjuste.valor).replace(',', '.')));
        const motivo = String(body.comissaoAjuste.motivo || '').trim().slice(0, 300);
        if (!Number.isFinite(valor) || valor < 0 || valor > 1e7) return json({ error: 'Valor de comissão inválido.' }, 422);
        if (motivo.length < 3) return json({ error: 'Explique o motivo do ajuste da comissão.' }, 422);
        doc.comissaoAjuste = { valor, motivo, em: new Date().toISOString() };
        detalhe = `comissão ajustada: ${motivo}`;
      }
    }
    await saveVenda(doc);
    await audit({ ator: ADMIN, acao: 'venda.editar', alvo: doc.id, detalhe });
    return json(await vendaAdminDe(doc.id));
  }
  if (r === 'cobranca-cfg') {
    const res = await saveCfgPagamentos(body);
    if (res.error) return json({ error: res.error }, 422);
    await audit({ ator: ADMIN, acao: 'pagamentos.configurar', detalhe: `InfiniteTag ${res.cfg.handle || '(vazia)'}, sinal ${res.cfg.sinalPct}%, Pix direto ${res.cfg.pix.chave ? 'ligado' : 'desligado'}, quitar antes de faturar: ${res.cfg.quitarAntesDeFaturar ? 'sim' : 'não'}` });
    return json(await infoPagamentos(req));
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
  if (r.startsWith('tiny')) { const t = await rotaTiny(req, r, body); if (t) return t; }
  if (r === 'atividade-lida') { await marcarLido('admin', typeof body.ate === 'string' && body.ate ? body.ate : undefined); return json({ ok: true }); }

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

  if (r === 'vendas-status') {
    const v = await getVenda(new URL(req.url).searchParams.get('id'));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const { catalog, custos, params } = await baseComercial();
    const congelar = d => montarVenda({ existing: d, body: { itens: d.itens }, ator: ATOR_ADMIN, catalog, custos, params });
    const dados = await getDadosComissao(v.vendedorId);
    const res = mudarStatus(v, String(body.status || ''), { ator: ATOR_ADMIN, data: body.data, motivo: body.motivo, congelar, comissaoPaga: valorPagoDe(dados, `v:${v.id}`) });
    if (res.error) return json({ error: res.error }, 409);
    await saveVenda(res.doc);
    await audit({ ator: ADMIN, acao: `venda.status.${res.doc.status}`, alvo: v.id, detalhe: res.doc.motivo && ['cancelado', 'devolvido'].includes(res.doc.status) ? res.doc.motivo : '' });
    if (['cancelado', 'devolvido'].includes(res.doc.status)) {
      const enc = await encerrarCobrancasDaVenda(v.id, ATOR_ADMIN, res.doc.status === 'cancelado' ? 'Venda cancelada' : 'Venda devolvida');
      if (enc.canceladas) await audit({ ator: ADMIN, acao: 'cobranca.cancelar', alvo: `venda ${v.id}`, detalhe: `${enc.canceladas} em aberto, junto com a venda` });
    }
    if (['sinal_pago', 'em_producao'].includes(res.doc.status)) {
      const t = await aposStatus(v.id);
      if (t) await audit({ ator: TINY, acao: 'tiny.pedido', alvo: `venda ${v.id}`, resultado: t === 'pedido' ? 'ok' : 'erro', detalhe: t === 'pedido' ? 'enviado ao marcar o sinal pago' : t });
    }
    if (res.doc.status === 'faturado' && res.doc.datas.pagoIntegralEm) {
      // já estava pago por inteiro: quita na hora
      const auto = await atualizarVenda(v.id, { ator: AUTOMATICO, nota: 'Pagamento integral já recebido' });
      if (auto && auto.passos.includes('quitado')) await audit({ ator: AUTOMATICO, acao: 'venda.status.quitado', alvo: v.id, detalhe: 'pago por inteiro antes do faturamento' });
    }
    return json(await vendaAdminDe(v.id));
  }
  if (r === 'pagamentos' || r === 'ajustes') {
    const vid = String(body.vendedorId || '');
    if (!vid || !(await getUser(vid)) && !(await listVendas()).some(v => v.vendedorId === vid)) return json({ error: 'Vendedor não encontrado.' }, 404);
    if (r === 'ajustes') {
      const res = await lancarAjuste({ vid, valor: body.valor, motivo: body.motivo, hoje: hojeSP(), por: 'admin' });
      if (res.error) return json({ error: res.error }, 422);
      await audit({ ator: ADMIN, acao: 'comissao.ajuste', alvo: vid, detalhe: res.ajuste.motivo });
      return json({ ajuste: res.ajuste }, 201);
    }
    if (!dataValida(body.data)) return json({ error: 'Informe a data do pagamento.' }, 422);
    const { conta } = await contaDe(vid);
    const res = await registrarPagamento({ vid, conta, data: body.data, nf: body.nf, obs: body.obs, por: 'admin' });
    if (res.error) return json({ error: res.error }, 422);
    await audit({ ator: ADMIN, acao: 'comissao.pagamento', alvo: vid, detalhe: `pagamento ${res.pagamento.id} de ${res.pagamento.data}${res.pagamento.nf ? `, NF ${res.pagamento.nf}` : ''}` });
    return json({ pagamento: res.pagamento }, 201);
  }
  if (r === 'cobrancas') {
    const v = await getVenda(String(body.vendaId || ''));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const res = await criarCobranca({ venda: v, body, ator: ATOR_ADMIN, base: baseUrl(req) });
    if (res.error) return json({ error: res.error }, res.status || 422);
    await audit({ ator: ADMIN, acao: 'cobranca.criar', alvo: `venda ${v.id}`, detalhe: `cobrança ${res.cob.id}, ${res.cob.tipo}, ${res.cob.metodo}` });
    return json({ cobranca: cobrancaView(res.cob, baseUrl(req), { interno: true }), aviso: res.aviso, ...(await painelCobrancas(v, baseUrl(req), { interno: true })) }, 201);
  }
  if (['cobranca-cancelar', 'cobranca-verificar', 'cobranca-recebida', 'cobranca-desfazer', 'cobranca-estorno', 'cobranca-estorno-desfazer', 'cobranca-consultar'].includes(r)) {
    const cob = await getCobranca(String(body.id || ''));
    if (!cob) return json({ error: 'Cobrança não encontrada.' }, 404);
    let res, acao = '';
    if (r === 'cobranca-cancelar') { res = await cancelarCobranca(cob, ATOR_ADMIN); acao = 'cobranca.cancelar'; }
    else if (r === 'cobranca-recebida') { res = await registrarRecebimento(cob, { data: body.data, obs: body.obs, ator: ATOR_ADMIN }); acao = 'cobranca.recebida'; }
    else if (r === 'cobranca-desfazer') { res = await desfazerRecebimento(cob); acao = 'cobranca.recebida.desfazer'; }
    else if (r === 'cobranca-estorno') { res = await registrarEstorno(cob, { data: body.data, obs: body.obs, ator: ATOR_ADMIN }); acao = 'cobranca.estorno'; }
    else if (r === 'cobranca-estorno-desfazer') { res = await desfazerEstorno(cob, { ator: ATOR_ADMIN }); acao = 'cobranca.estorno.desfazer'; }
    else if (r === 'cobranca-consultar') {
      try { res = await verificarEstorno(cob, { origem: 'admin' }); } catch (err) { if (err instanceof ErroPagamento) return json({ error: err.message }, 502); throw err; }
      if (res.estado === 'ignorado' || res.estado === 'sem_aviso') return json({ error: 'Só dá para consultar pagamentos confirmados pela InfinitePay.' }, 409);
      if (res.estado === 'estorno_detectado') await audit({ ator: SISTEMA, acao: 'cobranca.estorno', alvo: `venda ${cob.vendaId}`, detalhe: `cobrança ${cob.id}: estorno detectado na consulta do Admin` });
    }
    else {
      try { res = await processarInfinitePay(cob, {}, { origem: 'admin' }); } catch (err) { if (err instanceof ErroPagamento) return json({ error: err.message }, 502); throw err; }
      if (res.estado === 'pago') await audit({ ator: SISTEMA, acao: 'cobranca.paga', alvo: `venda ${cob.vendaId}`, detalhe: `cobrança ${cob.id} (verificação do Admin)${res.aEstornar ? ', venda cancelada: estornar no app da InfinitePay' : ''}` });
      if (res.estado === 'divergente') await audit({ ator: SISTEMA, acao: 'cobranca.divergente', alvo: `venda ${cob.vendaId}`, resultado: 'bloqueada', detalhe: `cobrança ${cob.id}: valor pago diferente do cobrado` });
    }
    if (res.error) return json({ error: res.error }, res.status || 409);
    if (acao) await audit({ ator: ADMIN, acao, alvo: `venda ${cob.vendaId}`, detalhe: `cobrança ${cob.id}${res.venda && res.venda.passos && res.venda.passos.length ? `, venda: ${res.venda.passos.join(', ')}` : ''}` });
    const v = await getVenda(cob.vendaId);
    return json({ estado: res.estado || 'ok', ...(res.conclusao ? { consulta: { conclusao: res.conclusao, campos: res.campos } } : {}), ...(v ? await painelCobrancas(v, baseUrl(req), { interno: true }) : {}), venda: v ? await vendaAdminDe(v.id) : null });
  }
  if (r === 'lgpd-anonimizar') {
    const v = await getVenda(String(body.vendaId || ''));
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const todas = await listVendas();
    const alvo = vendasDoTitular(v, todas);
    const abertas = alvo.filter(x => !FINAIS.includes(x.status));
    if (abertas.length) return json({ error: abertas.length === 1 ? 'Uma venda deste cliente ainda não foi encerrada. Anonimize depois que ela for quitada, cancelada ou devolvida.' : `${abertas.length} vendas deste cliente ainda não foram encerradas. Anonimize depois que forem quitadas, canceladas ou devolvidas.` }, 409);
    const quando = new Date().toISOString();
    for (const x of alvo) await saveVenda(anonimizarVenda(x, quando));
    let nProp = 0;
    for (const pid of new Set(alvo.map(x => x.propostaId).filter(Boolean))) {
      const p = await getProposta(pid);
      if (p && p.cliente !== ANONIMO) { p.cliente = ANONIMO; await saveProposta(p); nProp++; }
    }
    await audit({ ator: ADMIN, acao: 'lgpd.anonimizar', alvo: `venda ${v.id}`, detalhe: `${alvo.length} vendas, ${nProp} propostas` });
    return json({ vendas: alvo.length, propostas: nProp, venda: await vendaAdminDe(v.id) });
  }
  if (r === 'encerrar') {
    const vid = String(body.vendedorId || '');
    const u = await getUser(vid);
    if (!u) return json({ error: 'Vendedor não encontrado.' }, 404);
    const hoje = hojeSP();
    if (!dataValida(body.data) || body.data > hoje) return json({ error: 'Informe a data de saída (hoje ou antes).' }, 422);
    if (!REGRAS_SAIDA[body.regra]) return json({ error: 'Escolha a regra das vendas em andamento.' }, 422);
    let destino = null;
    if (body.transferirPara) {
      destino = await getUser(String(body.transferirPara));
      if (!destino || !destino.ativo || destino.id === vid) return json({ error: 'Escolha um vendedor ativo para receber as propostas.' }, 422);
    }
    const dados = await getDadosComissao(vid);
    if (dados.encerramento) return json({ error: 'Este vendedor já foi encerrado. Desfaça o encerramento para mudar.' }, 409);
    await updateUser(vid, { ativo: false });
    await revokeAll(vid);
    let nProp = 0;
    if (destino) {
      for (const p of await listPropostas()) if (isDoVendedor(p) && p.vendedorId === vid) {
        p.vendedorId = destino.id; p.vendedorNome = destino.nome; p.transferidaDe = { id: vid, nome: u.nome, em: new Date().toISOString() };
        await saveProposta(p); nProp++;
      }
    }
    await salvarEncerramento(vid, { data: body.data, regra: body.regra, em: new Date().toISOString(), ...(destino ? { propostasPara: { id: destino.id, nome: destino.nome, quantidade: nProp } } : {}) });
    await audit({ ator: ADMIN, acao: 'usuario.encerrar', alvo: vid, detalhe: `saída ${body.data}, regra ${body.regra}${destino ? `, ${nProp} propostas para ${destino.id}` : ''}` });
    return json(await situacaoEncerramento(vid));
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
    const sp = new URL(req.url).searchParams, id = sp.get('id'), ehVenda = sp.get('tipo') === 'venda';
    const doc = id && (ehVenda ? await getVenda(id) : await getProposta(id));
    if (!doc || (!ehVenda && !isDoVendedor(doc))) return json({ error: ehVenda ? 'Venda não encontrada.' : 'Proposta não encontrada.' }, 404);
    const acao = body.acao === 'aprovar' ? 'aprovar' : body.acao === 'recusar' ? 'recusar' : '';
    const res = decidirAprovacao(doc, acao, body.nota);
    if (res.error) return json({ error: res.error }, 409);
    if (ehVenda) {
      res.doc.datas.atualizadaEm = res.doc.atualizadoEm; delete res.doc.atualizadoEm;
      res.doc.historico = [...(res.doc.historico || []), { status: res.doc.status, em: res.doc.datas.atualizadaEm, por: ATOR_ADMIN, nota: acao === 'aprovar' ? 'desconto aprovado' : 'desconto recusado' }];
      await saveVenda(res.doc);
    } else await saveProposta(res.doc);
    await audit({ ator: ADMIN, acao: acao === 'aprovar' ? 'desconto.aprovar' : 'desconto.recusar', alvo: ehVenda ? `venda ${doc.id}` : doc.id, detalhe: res.doc.aprovacao.nota });
    return json(await listarAprovacoes());
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });

export const DELETE = guarded(async req => {
  const sp = new URL(req.url).searchParams, r = rota(req), vid = sp.get('vendedor') || '', id = sp.get('id') || '';
  if (r === 'vendas') {
    const v = await getVenda(id);
    if (!v) return json({ error: 'Venda não encontrada.' }, 404);
    const pago = valorPagoDe(await getDadosComissao(v.vendedorId), `v:${v.id}`);
    if (!(v.status === 'rascunho' || (v.status === 'cancelado' && !pago))) return json({ error: 'Só dá para excluir rascunhos e vendas canceladas sem comissão paga. Cancele a venda antes.' }, 409);
    if ((await cobrancasDaVenda(v.id)).some(c => c.status === 'pago')) return json({ error: 'Esta venda tem pagamento do cliente que não foi estornado. Estorne no app da InfinitePay (ou devolva o Pix), use "Registrar estorno" no pagamento e depois exclua.' }, 409);
    if (v.tiny && v.tiny.nota && (v.tiny.nota.id || v.tiny.nota.estado)) return json({ error: 'Esta venda tem nota fiscal no Tiny. Ela fica no painel como registro; trate a nota direto no Tiny.' }, 409);
    await excluirCobrancasDaVenda(v.id);
    await deleteVenda(v.id);
    await audit({ ator: ADMIN, acao: 'venda.excluir', alvo: v.id, detalhe: v.status });
    return json({ ok: true });
  }
  if (r === 'encerrar') {
    const dados = await getDadosComissao(vid);
    if (!dados.encerramento) return json({ error: 'Este vendedor não está encerrado.' }, 409);
    await salvarEncerramento(vid, null);
    await audit({ ator: ADMIN, acao: 'usuario.encerrar.desfazer', alvo: vid });
    return json(await situacaoEncerramento(vid));
  }
  if (r === 'pagamentos') {
    const res = await excluirPagamento(vid, id);
    if (res.error) return json({ error: res.error }, 409);
    await audit({ ator: ADMIN, acao: 'comissao.pagamento.desfazer', alvo: vid, detalhe: `pagamento ${id}` });
    return json({ ok: true });
  }
  if (r === 'ajustes') {
    const res = await excluirAjuste(vid, id);
    if (res.error) return json({ error: res.error }, 409);
    await audit({ ator: ADMIN, acao: 'comissao.ajuste.excluir', alvo: vid, detalhe: `ajuste ${id}` });
    return json({ ok: true });
  }
  return json({ error: 'Rota desconhecida.' }, 404);
}, { mutating: true });
