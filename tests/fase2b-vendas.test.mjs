/* Fase 2B.1: registro de vendas, status, comissão congelada, calendário,
   pagamentos, estorno por compensação, bônus mensal e venda interna. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-fase2b-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

const vSession = await import('../api/vendedor/session.js');
const vApp = await import('../api/vendedor/app.js');
const aSession = await import('../api/admin/session.js');
const equipe = await import('../api/admin/equipe.js');
const aCom = await import('../api/admin/comercial.js');
const com = await import('../api/_lib/comercial.js');
const cm = await import('../api/_lib/comissoes.js');
const vd = await import('../api/_lib/vendas.js');

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.3.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' }, VEN = { 'x-capsbr-vendedor': '1' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const PROIBIDO = /"[^"]*(custo|fornecedor|margem|liquido|acrescimo|_interno|imposto|absorv)[^"]*"\s*:|alphafitus|capsexpress|haga7/i;
const CPF = '529.982.247-25', CNPJ = '11.222.333/0001-81';

let adm, venA, venB, idA;
const vget = (ck, url) => vApp.GET(req('GET', url, { cookie: ck }));
const vsend = (ck, method, url, body) => vApp[method](req(method, url, { cookie: ck, headers: VEN, body }));
const aget = url => aCom.GET(req('GET', url, { cookie: adm }));
const asend = (method, url, body) => aCom[method](req(method, url, { cookie: adm, headers: ADM, body }));
const status = (id, s, extra = {}) => asend('POST', `/api/admin/comercial?r=vendas-status&id=${id}`, { status: s, ...extra });

/* ---------- 1. calendário ---------- */
test('calendário: compensado até o dia 10 paga dia 15; depois, dia 10 do mês seguinte; NF 2 dias úteis antes', () => {
  assert.equal(cm.dataPagamento('2026-11-01'), '2026-11-15');
  assert.equal(cm.dataPagamento('2026-11-10'), '2026-11-15');
  assert.equal(cm.dataPagamento('2026-11-11'), '2026-12-10');
  assert.equal(cm.dataPagamento('2026-12-31'), '2027-01-10');
  assert.equal(cm.dataPagamentoBonus('2026-12'), '2027-01-10');
  assert.equal(cm.prazoNF('2026-12-15'), '2026-12-11'); // terça → sexta anterior
  assert.equal(cm.prazoNF('2027-01-10'), '2027-01-07'); // domingo → quinta
  assert.equal(cm.prazoNF('2026-04-22'), '2026-04-17'); // pula Tiradentes (21/04)
  assert.equal(cm.prazoNF('2026-11-15'), '2026-11-12'); // domingo, feriado
  assert.equal(cm.diaUtil('2026-02-17'), false, 'carnaval');
  assert.equal(cm.diaUtil('2026-04-03'), false, 'sexta-feira santa');
  assert.deepEqual(cm.proximasDatas('2026-12-11', 3), ['2026-12-15', '2027-01-10', '2027-01-15']);
});

/* ---------- 2. conta-corrente (cálculo puro) ---------- */
const params = com.normalizarParams({});
const venda = (id, status, produtos, comissao, quitadoEm, extra = {}) => ({ id, status, vendedorId: 'u1', cliente: { nome: 'Cliente ' + id }, resumo: { totais: { produtos, comissao } }, datas: { quitadoEm, ...(extra.datas || {}) }, ...extra });

test('conta: prevista, liberada, paga; estorno depois de pago vira débito compensado no próximo pagamento', () => {
  const vendas = [venda('a', 'quitado', 10000, 500, '2026-10-05'), venda('b', 'faturado', 4000, 200)];
  let dados = { ajustes: [], pagamentos: [] };
  let c = cm.montarConta({ vendas, dados, params, hoje: '2026-10-08' });
  assert.equal(c.totais.prevista, 200);
  assert.equal(c.totais.liberada, 500);
  const la = c.lancamentos.find(l => l.id === 'v:a');
  assert.equal(la.dataPagamento, '2026-10-15');
  assert.deepEqual(c.proximo, { data: '2026-10-15', prazoNF: '2026-10-13', valor: 500, compensado: 0 });

  // paga dia 15
  let p = cm.propostaPagamento(c, '2026-10-15');
  dados.pagamentos.push({ id: 'p1', data: '2026-10-15', itens: p.itens, total: p.total });
  c = cm.montarConta({ vendas, dados, params, hoje: '2026-10-16' });
  assert.equal(c.lancamentos.find(l => l.id === 'v:a').situacao, 'paga');
  assert.equal(c.totais.paga, 500);

  // venda a devolvida depois de paga; venda b quitada em 20/10 (paga 10/11)
  vendas[0] = { ...vendas[0], status: 'devolvido', datas: { quitadoEm: '2026-10-05', devolvidoEm: '2026-10-18' } };
  vendas[1] = { ...vendas[1], status: 'quitado', datas: { quitadoEm: '2026-10-20' } };
  c = cm.montarConta({ vendas, dados, params, hoje: '2026-10-21' });
  const est = c.lancamentos.find(l => l.id === 'e:a');
  assert.equal(est.valor, -500);
  assert.equal(est.situacao, 'debito');
  assert.equal(c.totais.debito, 500);
  p = cm.propostaPagamento(c, '2026-11-10');
  assert.equal(p.bruto, 200);
  assert.equal(p.compensado, 200);
  assert.equal(p.total, 0, 'débito maior que o crédito: nada a pagar');
  assert.equal(p.debitoRestante, 300);
  assert.equal(c.proximo, null);

  // nova venda c de 1.000 de comissão compensa o resto do débito
  vendas.push(venda('c', 'quitado', 20000, 1000, '2026-10-25'));
  c = cm.montarConta({ vendas, dados, params, hoje: '2026-10-26' });
  p = cm.propostaPagamento(c, '2026-11-10');
  assert.equal(p.bruto, 1200);
  assert.equal(p.compensado, 500);
  assert.equal(p.total, 700);
  dados.pagamentos.push({ id: 'p2', data: '2026-11-10', itens: p.itens, total: p.total });
  c = cm.montarConta({ vendas, dados, params, hoje: '2026-11-11' });
  assert.equal(c.totais.debito, 0);
  assert.equal(c.totais.liberada, 0);
  assert.equal(c.lancamentos.find(l => l.id === 'e:a').situacao, 'paga');
});

test('conta: cancelada antes de pagar só anula; ajuste manual entra no próximo pagamento', () => {
  const vendas = [venda('a', 'cancelado', 10000, 500, '2026-10-05', { datas: { quitadoEm: '2026-10-05', canceladoEm: '2026-10-07' } })];
  const dados = { ajustes: [{ id: 'x', valor: -50, motivo: 'acerto', data: '2026-10-08' }, { id: 'y', valor: 120, motivo: 'bônus extra', data: '2026-10-12' }], pagamentos: [] };
  const c = cm.montarConta({ vendas, dados, params, hoje: '2026-10-12' });
  assert.equal(c.lancamentos.find(l => l.id === 'v:a').situacao, 'anulada');
  assert.equal(c.lancamentos.some(l => l.id === 'e:a'), false);
  assert.equal(c.totais.debito, 50);
  const p = cm.propostaPagamento(c, '2026-11-10');
  assert.equal(p.total, 70);
});

test('bônus: passa de R$ 100 mil no mês (data de compensação) e vale sobre todas as vendas do mês; venda interna fica fora', () => {
  const vendas = [
    venda('a', 'quitado', 60000, 3000, '2026-09-03'),
    venda('b', 'quitado', 45000, 2250, '2026-09-28'),
    venda('i', 'quitado', 50000, 0, '2026-09-10', { vendaInterna: true }),
    venda('c', 'quitado', 90000, 4500, '2026-10-02'),
    venda('d', 'faturado', 30000, 1500),
  ];
  const c = cm.montarConta({ vendas, dados: { ajustes: [], pagamentos: [] }, params, hoje: '2026-10-15' });
  const b9 = c.lancamentos.find(l => l.id === 'b:2026-09');
  assert.equal(b9.base, 105000);
  assert.equal(b9.valor, 525); // 0,5% de 105.000
  assert.equal(b9.dataPagamento, '2026-10-10');
  assert.equal(c.lancamentos.some(l => l.id === 'b:2026-10'), false, 'mês aberto ainda não gera bônus');
  assert.equal(c.mes.vendas, 90000);
  assert.equal(c.mes.falta, 10000.01);
  assert.equal(c.lancamentos.find(l => l.id === 'v:i'), undefined, 'venda interna sem comissão');

  // bônus pago e depois uma venda do mês devolvida: base cai abaixo da meta → débito do bônus
  const p = cm.propostaPagamento(c, '2026-10-15');
  const dados = { ajustes: [], pagamentos: [{ id: 'p', data: '2026-10-15', itens: p.itens, total: p.total }] };
  vendas[1] = { ...vendas[1], status: 'devolvido', datas: { quitadoEm: '2026-09-28', devolvidoEm: '2026-10-20' } };
  const c2 = cm.montarConta({ vendas, dados, params: com.normalizarParams({ bonusPp: 2 }), hoje: '2026-10-21' });
  const b = c2.lancamentos.find(l => l.id === 'b:2026-09');
  assert.equal(b.valor, 0);
  assert.equal(b.pp, 0.5, 'bônus pago fica com a regra da época');
  assert.equal(b.aberto, -525);
  assert.equal(c2.lancamentos.find(l => l.id === 'e:b').valor, -2250);
});

/* ---------- 3. rotas ---------- */
test('preparação: admin, custos e dois vendedores', async () => {
  const r = await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM }));
  adm = cookieOf(r);
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } }, 'C-004': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } } });
  for (const [email, set] of [['a@teste.local', c => { venA = c; }], ['b@teste.local', c => { venB = c; }]]) {
    const u = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vend ' + email, email, senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
    assert.equal(u.status, 201);
    const l = await vSession.POST(req('POST', '/api/vendedor/session', { body: { email, senha: 'senha-forte-123' }, headers: VEN }));
    set(cookieOf(l));
  }
});

test('vendedor cria rascunho, não envia sem CPF/CNPJ válido e envia com ele; comissão congela', async () => {
  let r = await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome: 'Marca Boa Ltda', contato: '(54) 99999-0000' }, origemLead: 'Instagram', itens: [{ codigo: 'C-002', quantidade: 500, descontoPct: 0 }], frete: { valor: '180,50', descricao: 'Transportadora X, 5 dias' }, formaPagamento: 'pix' });
  assert.equal(r.status, 201);
  let v = await r.json();
  idA = v.id;
  assert.equal(v.status, 'rascunho');
  assert.equal(v.totais.produtos, 7450);
  assert.equal(v.totais.frete, 180.5);
  assert.equal(v.totais.comissao, 372.5);
  assert.equal(v.totais.total, round(v.totais.produtos + v.totais.repasses + 180.5));
  assert.ok(v.pendencias.some(p => /CPF ou CNPJ/.test(p)));

  r = await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${idA}`, { acao: 'enviar' });
  assert.equal(r.status, 409);
  r = await vsend(venA, 'PUT', `/api/vendedor/app?r=vendas&id=${idA}`, { cliente: { nome: 'Marca Boa Ltda', contato: '(54) 99999-0000', documento: '111.111.111-11' } });
  r = await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${idA}`, { acao: 'enviar' });
  assert.equal(r.status, 409, 'CPF inválido');
  await vsend(venA, 'PUT', `/api/vendedor/app?r=vendas&id=${idA}`, { cliente: { nome: 'Marca Boa Ltda', contato: '(54) 99999-0000', documento: '52998224725', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } } });
  r = await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${idA}`, { acao: 'enviar' });
  assert.equal(r.status, 200);
  v = await r.json();
  assert.equal(v.status, 'aguardando_sinal');
  assert.equal(v.cliente.documento, '***.982.***-**', 'documento mascarado depois do envio');

  // custo e parâmetro mudam depois: a venda não muda
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 13.8, 1000: 10 } } });
  v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.equal(v.totais.comissao, 372.5);
  // itens não mudam fora do rascunho, e o documento mascarado não sobrescreve o salvo
  r = await vsend(venA, 'PUT', `/api/vendedor/app?r=vendas&id=${idA}`, { itens: [{ codigo: 'C-002', quantidade: 1000 }], cliente: { ...v.cliente, contato: 'novo contato' }, frete: { valor: 200, descricao: 'Opção 2' } });
  v = await r.json();
  assert.equal(v.itens[0].quantidade, 500);
  assert.equal(v.frete.valor, 200);
  const salvo = await vd.getVenda(idA);
  assert.equal(salvo.cliente.documento, CPF);
  assert.equal(salvo.cliente.contato, 'novo contato');
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } }, 'C-004': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } } });
});
const round = n => Math.round(n * 100) / 100;

test('vendedor nunca marca sinal, faturado ou quitado; vendedor B não vê a venda de A; rotas do Admin recusam vendedor', async () => {
  for (const acao of ['faturar', 'quitar', 'sinal_pago']) assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${idA}`, { acao })).status, 422);
  const s = vd.mudarStatus(await vd.getVenda(idA), 'quitado', { ator: { tipo: 'vendedor', id: 'x' }, data: '2026-01-05' });
  assert.equal(s.status, 403);
  assert.equal((await vget(venB, `/api/vendedor/app?r=vendas&id=${idA}`)).status, 404);
  assert.deepEqual((await (await vget(venB, '/api/vendedor/app?r=vendas')).json()).vendas, []);
  assert.equal((await vsend(venB, 'PUT', `/api/vendedor/app?r=vendas&id=${idA}`, { frete: { valor: 1 } })).status, 404);
  assert.equal((await vsend(venB, 'POST', `/api/vendedor/app?r=vendas-status&id=${idA}`, { acao: 'cancelar', motivo: 'teste' })).status, 404);
  const asVend = await aCom.POST(req('POST', `/api/admin/comercial?r=vendas-status&id=${idA}`, { cookie: venA, headers: { ...ADM, ...VEN }, body: { status: 'quitado', data: '2026-01-05' } }));
  assert.equal(asVend.status, 401);
  assert.equal((await aCom.GET(req('GET', '/api/admin/comercial?r=vendas', { cookie: venA }))).status, 401);
});

test('admin leva a venda até quitado; comissão liberada no calendário; pagamento; devolução vira estorno', async () => {
  for (const s of ['sinal_pago', 'em_producao', 'faturado']) assert.equal((await status(idA, s)).status, 200);
  assert.equal((await status(idA, 'quitado')).status, 409, 'quitado exige data de compensação');
  assert.equal((await status(idA, 'quitado', { data: '2999-01-01' })).status, 409, 'sem data futura');
  assert.equal((await status(idA, 'quitado', { data: '2026-11-05' })).status, 200);

  const vid = (await vd.getVenda(idA)).vendedorId;
  let c = await (await aget(`/api/admin/comercial?r=comissoes&vendedor=${vid}&data=2026-11-15`)).json();
  const l = c.conta.lancamentos.find(x => x.id === `v:${idA}`);
  assert.equal(l.situacao, 'liberada');
  assert.equal(l.dataPagamento, '2026-11-15');
  assert.equal(c.proposta.total, 372.5);
  assert.equal(c.proposta.prazoNF, '2026-11-12');

  // vendedor vê a conta dele, sem dados internos
  const cv = await vget(venA, '/api/vendedor/app?r=comissoes');
  const txt = await cv.text();
  assert.ok(!PROIBIDO.test(txt), txt.match(PROIBIDO)?.[0]);
  assert.equal(JSON.parse(txt).totais.liberada, 372.5);
  const lista = await (await vget(venA, '/api/vendedor/app?r=vendas')).text();
  assert.ok(!PROIBIDO.test(lista), lista.match(PROIBIDO)?.[0]);

  assert.equal((await asend('POST', '/api/admin/comercial?r=pagamentos', { vendedorId: vid, data: '2026-11-10', nf: '12' })).status, 422, 'nada a pagar até 10/11');
  const pg = await asend('POST', '/api/admin/comercial?r=pagamentos', { vendedorId: vid, data: '2026-11-15', nf: '123' });
  assert.equal(pg.status, 201);
  const pgId = (await pg.json()).pagamento.id;

  // comissão paga: não volta para produção
  assert.equal((await status(idA, 'em_producao')).status, 409);
  assert.equal((await status(idA, 'devolvido')).status, 409, 'devolvido exige motivo');
  assert.equal((await status(idA, 'devolvido', { motivo: 'Cliente devolveu o lote' })).status, 200);
  c = await (await aget(`/api/admin/comercial?r=comissoes&vendedor=${vid}`)).json();
  assert.equal(c.conta.totais.debito, 372.5);
  assert.equal(c.conta.lancamentos.find(x => x.id === `e:${idA}`).tipo, 'estorno');

  // desfazer pagamento: só o último
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=pagamentos&vendedor=${vid}&id=xyz`)).status, 409);
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=pagamentos&vendedor=${vid}&id=${pgId}`)).status, 200);
  c = await (await aget(`/api/admin/comercial?r=comissoes&vendedor=${vid}`)).json();
  assert.equal(c.conta.totais.debito, 0, 'sem pagamento, a devolução só anula');
});

test('desconto acima do automático na venda: pendente, não envia; admin aprova; vendedor envia', async () => {
  let r = await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome: 'Outra Marca', documento: CNPJ, contato: 'x@y.com', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } }, itens: [{ codigo: 'C-004', quantidade: 500, descontoPct: 9 }] });
  assert.equal(r.status, 422, 'exige justificativa');
  r = await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome: 'Outra Marca', documento: CNPJ, contato: 'x@y.com', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } }, itens: [{ codigo: 'C-004', quantidade: 500, descontoPct: 9 }], justificativa: 'Fecha hoje' });
  const v = await r.json();
  assert.equal(v.aprovacao.status, 'pendente');
  assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' })).status, 409);
  const ap = await (await aget('/api/admin/comercial?r=aprovacoes')).json();
  const item = ap.pendentes.find(p => p.id === v.id);
  assert.equal(item.tipo, 'venda');
  assert.ok(item.linhas[0].liquido !== undefined, 'admin vê o líquido');
  assert.equal((await asend('POST', `/api/admin/comercial?r=aprovacoes&id=${v.id}&tipo=venda`, { acao: 'aprovar' })).status, 200);
  r = await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, 'aguardando_sinal');
  // vendedor pode cancelar enquanto aguarda sinal; depois do sinal, não
  await status(v.id, 'sinal_pago');
  assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'cancelar', motivo: 'desistiu' })).status, 403);
});

test('venda a partir de proposta; venda interna sem comissão; ajuste de comissão do Admin exige motivo', async () => {
  const p = await vsend(venA, 'POST', '/api/vendedor/app?r=propostas', { cliente: 'Cliente da Proposta', itens: [{ codigo: 'C-002', quantidade: 300, descontoPct: 0 }] });
  const prop = await p.json();
  let r = await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { propostaId: prop.id });
  assert.equal(r.status, 201);
  let v = await r.json();
  assert.equal(v.cliente.nome, 'Cliente da Proposta');
  assert.equal(v.itens[0].quantidade, 300);
  assert.equal(v.propostaId, prop.id);
  assert.equal((await vsend(venB, 'POST', '/api/vendedor/app?r=vendas', { propostaId: prop.id })).status, 404, 'proposta de outro vendedor');

  r = await vsend(venA, 'PUT', `/api/vendedor/app?r=vendas&id=${v.id}`, { vendaInterna: true });
  v = await r.json();
  assert.equal(v.vendaInterna, true);
  assert.equal(v.totais.comissao, 0);

  assert.equal((await asend('PUT', `/api/admin/comercial?r=vendas&id=${v.id}`, { vendaInterna: false, comissaoAjuste: { valor: 99, motivo: '' } })).status, 422);
  r = await asend('PUT', `/api/admin/comercial?r=vendas&id=${v.id}`, { vendaInterna: false, comissaoAjuste: { valor: '99,90', motivo: 'Negociado à parte' } });
  const adm1 = await r.json();
  assert.equal(adm1.comissao.valor, 99.9);
  v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${v.id}`)).json();
  assert.equal(v.totais.comissao, 99.9);
  // rascunho pode ser apagado pelo vendedor; venda enviada, não
  assert.equal((await vsend(venA, 'DELETE', `/api/vendedor/app?r=vendas&id=${v.id}`)).status, 200);
  assert.equal((await vsend(venA, 'DELETE', `/api/vendedor/app?r=vendas&id=${idA}`)).status, 409);
});

test('ajuste manual entra na conta; apagar só se não foi pago; toda ação fica no log', async () => {
  const vid = (await vd.getVenda(idA)).vendedorId;
  assert.equal((await asend('POST', '/api/admin/comercial?r=ajustes', { vendedorId: vid, valor: 50, motivo: '' })).status, 422);
  const r = await asend('POST', '/api/admin/comercial?r=ajustes', { vendedorId: vid, valor: '50', motivo: 'Ajuda de custo de amostras' });
  assert.equal(r.status, 201);
  const aj = (await r.json()).ajuste;
  let c = await (await aget(`/api/admin/comercial?r=comissoes&vendedor=${vid}`)).json();
  assert.equal(c.conta.lancamentos.find(l => l.id === `a:${aj.id}`).valor, 50);
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=ajustes&vendedor=${vid}&id=${aj.id}`)).status, 200);
  const resumo = await (await aget('/api/admin/comercial?r=comissoes')).json();
  assert.ok(resumo.vendedores.some(x => x.vendedorId === vid));
  const { listAudit } = await import('../api/_lib/audit.js');
  const { itens } = await listAudit({ limit: 300 });
  for (const a of ['venda.criar', 'venda.editar', 'venda.status.aguardando_sinal', 'venda.status.quitado', 'venda.status.devolvido', 'comissao.pagamento', 'comissao.pagamento.desfazer', 'comissao.ajuste', 'desconto.aprovar']) assert.ok(itens.some(e => e.acao === a), a);
});
