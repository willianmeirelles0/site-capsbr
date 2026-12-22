/* Fase 2B.2: extrato, LGPD (exportar e anonimizar), exclusão de venda de teste e encerramento do vendedor. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-fase2b2-'));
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
  const h = new Headers({ 'x-forwarded-for': `10.4.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' }, VEN = { 'x-capsbr-vendedor': '1' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const PROIBIDO = /"[^"]*(custo|fornecedor|margem|liquido|acrescimo|_interno|imposto|absorv)[^"]*"\s*:|alphafitus|capsexpress|haga7/i;
const CPF = '529.982.247-25';
const params = com.normalizarParams({});

/* ---------- 1. extrato (cálculo puro) ---------- */
const venda = (id, status, produtos, comissao, quitadoEm, extra = {}) => ({ id, status, vendedorId: 'u1', cliente: { nome: 'Cliente ' + id }, resumo: { totais: { produtos, comissao } }, datas: { quitadoEm, ...(extra.datas || {}) }, ...extra });

test('extrato: saldo inicial, lançamentos e pagamentos em ordem, saldo linha a linha e saldo final', () => {
  const vendas = [venda('a', 'quitado', 10000, 500, '2026-09-05'), venda('b', 'quitado', 4000, 200, '2026-10-20'), venda('c', 'faturado', 1000, 50)];
  const dados = { ajustes: [], pagamentos: [] };
  let conta = cm.montarConta({ vendas, dados, params, hoje: '2026-09-14' });
  const p = cm.propostaPagamento(conta, '2026-09-15');
  dados.pagamentos.push({ id: 'p1', data: '2026-09-15', nf: '77', obs: 'Pix', itens: p.itens, total: p.total, compensado: 0 });
  dados.ajustes.push({ id: 'x', valor: -30, motivo: 'Amostra', data: '2026-10-02' });
  conta = cm.montarConta({ vendas, dados, params, hoje: '2026-10-21' });

  const e = cm.montarExtrato({ conta, dados });
  assert.deepEqual(e.linhas.map(l => [l.data, l.tipo, l.valor, l.saldo]), [
    ['2026-09-05', 'comissao', 500, 500],
    ['2026-09-15', 'pagamento', -500, 0],
    ['2026-10-02', 'ajuste', -30, -30],
    ['2026-10-20', 'comissao', 200, 170],
  ]);
  assert.equal(e.saldoFinal, 170);
  assert.equal(e.linhas[1].descricao, 'Pagamento (NF 77)');
  assert.equal(e.linhas[1].obs, undefined, 'observação do pagamento só para o Admin');
  assert.equal(e.previstas.length, 1);
  assert.equal(e.totais.previstas, 50);
  assert.deepEqual(e.totais, { creditos: 700, debitos: 30, pagamentos: 500, previstas: 50 });

  const out = cm.montarExtrato({ conta, dados, de: '2026-10-01', ate: '2026-10-31', interno: true });
  assert.equal(out.saldoInicial, 0);
  assert.equal(out.linhas.length, 2);
  assert.equal(out.saldoFinal, 170);
  const set = cm.montarExtrato({ conta, dados, de: '2026-09-10', ate: '2026-09-30', interno: true });
  assert.equal(set.saldoInicial, 500);
  assert.equal(set.linhas[0].obs, 'Pix');
  assert.equal(set.saldoFinal, 0);
});

test('extrato: bônus no último dia do mês e estorno de venda paga', () => {
  const vendas = [venda('a', 'quitado', 120000, 6000, '2026-09-05')];
  const dados = { ajustes: [], pagamentos: [] };
  let conta = cm.montarConta({ vendas, dados, params, hoje: '2026-10-21' });
  const b = cm.montarExtrato({ conta, dados }).linhas.find(l => l.tipo === 'bonus');
  assert.equal(b.data, '2026-09-30');
  assert.equal(b.valor, 600);
  assert.match(b.descricao, /^Bônus de setembro de 2026 \(0,5% sobre R\$ 120\.000,00\)$/);
  const p = cm.propostaPagamento(conta, '2026-10-10');
  dados.pagamentos.push({ id: 'p1', data: '2026-10-10', itens: p.itens, total: p.total, compensado: 0 });
  vendas[0] = { ...vendas[0], status: 'devolvido', datas: { quitadoEm: '2026-09-05', devolvidoEm: '2026-10-15' } };
  conta = cm.montarConta({ vendas, dados, params, hoje: '2026-10-21' });
  const e = cm.montarExtrato({ conta, dados });
  assert.equal(e.linhas.find(l => l.tipo === 'estorno').descricao, 'Estorno: venda para Cliente a devolvida');
  assert.equal(e.saldoFinal, -6600, 'comissão e bônus pagos voltam como débito');
});

/* ---------- 2. regra de saída ---------- */
test('encerramento: "mantém" não muda nada; "sem comissão" anula o que não foi quitado até a saída e tira do bônus', () => {
  const vendas = [venda('a', 'quitado', 60000, 3000, '2026-09-05'), venda('b', 'quitado', 50000, 2500, '2026-09-25'), venda('c', 'em_producao', 1000, 50)];
  const base = { ajustes: [], pagamentos: [] };
  const mantem = cm.montarConta({ vendas, dados: { ...base, encerramento: { data: '2026-09-20', regra: 'mantem' } }, params, hoje: '2026-10-21' });
  assert.equal(mantem.totais.prevista, 50);
  assert.equal(mantem.lancamentos.find(l => l.id === 'b:2026-09').valor, 550);

  const sem = cm.montarConta({ vendas, dados: { ...base, encerramento: { data: '2026-09-20', regra: 'sem_comissao' } }, params, hoje: '2026-10-21' });
  assert.equal(sem.lancamentos.find(l => l.id === 'v:a').situacao, 'liberada');
  const lb = sem.lancamentos.find(l => l.id === 'v:b');
  assert.equal(lb.situacao, 'anulada');
  assert.equal(lb.valorOriginal, 2500);
  assert.equal(lb.motivo, 'Encerramento do vendedor');
  assert.equal(sem.lancamentos.find(l => l.id === 'v:c').situacao, 'anulada');
  assert.equal(sem.totais.prevista, 0);
  assert.equal(sem.totais.liberada, 3000);
  assert.equal(sem.lancamentos.find(l => l.id === 'b:2026-09'), undefined, 'base de 60 mil não passa da meta');
});

/* ---------- 3. rotas ---------- */
let adm, venA, venB, idA, idB, uidA, uidB;
const vget = (ck, url) => vApp.GET(req('GET', url, { cookie: ck }));
const vsend = (ck, method, url, body) => vApp[method](req(method, url, { cookie: ck, headers: VEN, body }));
const aget = url => aCom.GET(req('GET', url, { cookie: adm }));
const asend = (method, url, body) => aCom[method](req(method, url, { cookie: adm, headers: ADM, body }));
const status = (id, s, extra = {}) => asend('POST', `/api/admin/comercial?r=vendas-status&id=${id}`, { status: s, ...extra });

test('preparação: admin, custos, dois vendedores e vendas', async () => {
  adm = cookieOf(await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM })));
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } } });
  for (const [email, set] of [['a@teste.local', (c, id) => { venA = c; uidA = id; }], ['b@teste.local', (c, id) => { venB = c; uidB = id; }]]) {
    const u = await (await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vend ' + email, email, senha: 'senha-forte-123' }, cookie: adm, headers: ADM }))).json();
    const l = await vSession.POST(req('POST', '/api/vendedor/session', { body: { email, senha: 'senha-forte-123' }, headers: VEN }));
    set(cookieOf(l), u.usuario.id);
  }
  const nova = async (nome, obs) => {
    const v = await (await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome, documento: CPF, contato: '(54) 99999-0000', email: 'cliente@exemplo.com', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } }, observacao: obs, itens: [{ codigo: 'C-002', quantidade: 500 }] })).json();
    assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' })).status, 200);
    return v.id;
  };
  idA = await nova('Marca Boa Ltda', 'Cliente prefere entrega pela manhã');
  idB = await nova('Marca Boa Ltda', '');
  for (const s of ['sinal_pago', 'em_producao', 'faturado']) await status(idA, s);
  assert.equal((await status(idA, 'quitado', { data: cm.hojeSP() })).status, 200);
});

test('extrato pelas rotas: vendedor vê só o dele e sem observação interna; Admin vê a observação', async () => {
  const conta = await (await aget(`/api/admin/comercial?r=comissoes&vendedor=${uidA}`)).json();
  const r = await asend('POST', '/api/admin/comercial?r=pagamentos', { vendedorId: uidA, data: conta.proposta.data, nf: '12', obs: 'Pix pelo Itaú' });
  assert.equal(r.status, 201);
  const txt = await (await vget(venA, '/api/vendedor/app?r=extrato')).text();
  assert.doesNotMatch(txt, PROIBIDO);
  assert.doesNotMatch(txt, /Itaú|"obs"/);
  const e = JSON.parse(txt);
  assert.equal(e.linhas.length, 2);
  assert.equal(e.saldoFinal, 0);
  assert.equal(e.previstas.length, 1);
  const b = await (await vget(venB, '/api/vendedor/app?r=extrato')).json();
  assert.deepEqual(b.linhas, []);
  assert.deepEqual(b.previstas, []);
  const a = await (await aget(`/api/admin/comercial?r=extrato&vendedor=${uidA}`)).json();
  assert.equal(a.linhas.find(l => l.tipo === 'pagamento').obs, 'Pix pelo Itaú');
  assert.equal((await aCom.GET(req('GET', `/api/admin/comercial?r=extrato&vendedor=${uidA}`, { cookie: venA }))).status, 401);
});

test('excluir venda: só rascunho ou cancelada sem comissão paga', async () => {
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=vendas&id=${idA}`)).status, 409, 'quitada');
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=vendas&id=${idB}`)).status, 409, 'em andamento');
  const t = await (await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome: 'TESTE' }, itens: [{ codigo: 'C-002', quantidade: 100 }] })).json();
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=vendas&id=${t.id}`)).status, 200, 'rascunho');
  // devolvida depois de paga: não exclui
  assert.equal((await status(idA, 'cancelado', { motivo: 'teste' })).status, 200);
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=vendas&id=${idA}`)).status, 409, 'comissão já paga');
  assert.ok(await vd.getVenda(idA));
});

test('LGPD: exporta tudo do mesmo CPF; anonimiza só com as vendas encerradas; valores continuam', async () => {
  let r = await aget(`/api/admin/comercial?r=lgpd&venda=${idA}`);
  assert.equal(r.status, 200);
  const exp = await r.json();
  assert.equal(exp.vendas.length, 2);
  assert.equal(exp.titular.documento, CPF);
  assert.equal(exp.vendas[0].cliente.email, 'cliente@exemplo.com');
  assert.doesNotMatch(JSON.stringify(exp), PROIBIDO);

  r = await asend('POST', '/api/admin/comercial?r=lgpd-anonimizar', { vendaId: idA });
  assert.equal(r.status, 409, 'venda B ainda em andamento');
  assert.equal((await vd.getVenda(idA)).cliente.nome, 'Marca Boa Ltda');

  assert.equal((await status(idB, 'cancelado', { motivo: 'cliente desistiu' })).status, 200);
  const antes = await vd.getVenda(idA);
  r = await asend('POST', '/api/admin/comercial?r=lgpd-anonimizar', { vendaId: idA });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).vendas, 2);
  const depois = await vd.getVenda(idA);
  assert.deepEqual(depois.cliente, { nome: vd.ANONIMO, documento: '', contato: '', email: '', endereco: null, ie: '' });
  assert.equal(depois.observacao, '');
  assert.deepEqual(depois.totais, antes.totais);
  assert.deepEqual(depois.resumo, antes.resumo);
  // o vendedor vê anonimizado; o Admin não consegue regravar os dados pessoais
  const v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.equal(v.cliente.nome, vd.ANONIMO);
  assert.equal(v.cliente.documento, '');
  await asend('PUT', `/api/admin/comercial?r=vendas&id=${idA}`, { cliente: { nome: 'Marca Boa Ltda', documento: CPF } });
  assert.equal((await vd.getVenda(idA)).cliente.nome, vd.ANONIMO);
  // a auditoria não guarda dados do cliente
  const aud = fs.readdirSync(process.env.CAPSBR_DATA_DIR).map(f => fs.readFileSync(path.join(process.env.CAPSBR_DATA_DIR, f), 'utf8')).join('\n');
  assert.match(aud, /lgpd\.anonimizar/);
  const linhasAud = aud.split('\n').filter(l => l.includes('lgpd.'));
  for (const l of linhasAud) assert.doesNotMatch(l, /529\.982|52998224725|Marca Boa|cliente@exemplo/);
});

test('encerramento: corta o acesso, guarda a regra, transfere propostas e pode ser desfeito', async () => {
  const p = await (await vsend(venA, 'POST', '/api/vendedor/app?r=propostas', { cliente: 'Loja X', itens: [{ codigo: 'C-002', quantidade: 500 }] })).json();
  let r = await aget(`/api/admin/comercial?r=encerramento&vendedor=${uidA}`);
  let s = await r.json();
  assert.equal(s.encerramento, null);
  assert.equal(s.propostas, 1);
  assert.deepEqual(s.outros.map(x => x.id), [uidB]);

  assert.equal((await asend('POST', '/api/admin/comercial?r=encerrar', { vendedorId: uidA, data: '2999-01-01', regra: 'mantem' })).status, 422, 'data no futuro');
  assert.equal((await asend('POST', '/api/admin/comercial?r=encerrar', { vendedorId: uidA, data: cm.hojeSP(), regra: 'outra' })).status, 422);
  r = await asend('POST', '/api/admin/comercial?r=encerrar', { vendedorId: uidA, data: cm.hojeSP(), regra: 'mantem', transferirPara: uidB });
  assert.equal(r.status, 200);
  s = await r.json();
  assert.equal(s.encerramento.regra, 'mantem');
  assert.equal(s.encerramento.propostasPara.quantidade, 1);
  assert.equal(s.vendedor.ativo, false);
  assert.ok(s.extrato.linhas.length > 0);
  assert.equal((await vget(venA, '/api/vendedor/app?r=vendas')).status, 401, 'sessão encerrada');
  const props = await (await vget(venB, '/api/vendedor/app?r=propostas')).json();
  assert.ok(props.propostas.some(x => x.id === p.id), 'proposta passou para o vendedor B');
  assert.equal((await asend('POST', '/api/admin/comercial?r=encerrar', { vendedorId: uidA, data: cm.hojeSP(), regra: 'mantem' })).status, 409);

  r = await asend('DELETE', `/api/admin/comercial?r=encerrar&vendedor=${uidA}`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).encerramento, null);
  assert.equal((await asend('DELETE', `/api/admin/comercial?r=encerrar&vendedor=${uidA}`)).status, 409);
});
