/* Fase 4B e 4C: pedido no Tiny no "Sinal pago", nota fiscal só com tudo pago e
   nunca em duplicidade, retorno da nota (Faturado e Quitado) e pagamentos como
   contas a receber baixadas. O Tiny é simulado, inclusive falhas de rede. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-tinyv-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL', 'SITE_URL', 'INFINITEPAY_API_KEY']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
process.env.PAGAMENTOS_SECRET = 'segredo-de-pagamentos-de-teste-com-32+';
process.env.TINY_CLIENT_ID = 'capsbr-app';
process.env.TINY_CLIENT_SECRET = 'segredo-do-app-tiny-de-teste';
process.env.CRON_SECRET = 'segredo-do-cron-de-teste';

const aSession = await import('../api/admin/session.js');
const aCom = await import('../api/admin/comercial.js');
const vSession = await import('../api/vendedor/session.js');
const vApp = await import('../api/vendedor/app.js');
const equipe = await import('../api/admin/equipe.js');
const tiny = await import('../api/_lib/tiny.js');
const tv = await import('../api/_lib/tinyVendas.js');
const vd = await import('../api/_lib/vendas.js');
const com = await import('../api/_lib/comercial.js');
const cm = await import('../api/_lib/comissoes.js');
const cb = await import('../api/_lib/cobrancas.js');

/* ---------- Tiny simulado ---------- */
const T = { seq: 1000, contatos: [], pedidos: [], notas: [], contas: [], baixas: [], produtos: [], emitir: 0, falha: {}, log: [] };
const novoId = () => ++T.seq;
const resp = (obj, status = 200) => new Response(obj === null ? null : JSON.stringify(obj), { status });
const corpo = o => JSON.parse(o.body || '{}');
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(tiny.AUTH_URL + '/token')) return resp({ access_token: 'acc-' + novoId(), expires_in: 14400, refresh_token: 'ref-x', refresh_expires_in: 86400 });
  if (!u.startsWith(tiny.API_URL)) return fetchReal(url, opts);
  const m = opts.method || 'GET', full = new URL('http://x' + u.slice(tiny.API_URL.length)), rota = full.pathname, q = full.searchParams;
  T.log.push(`${m} ${rota}`);
  // falha de rede: 'antes' (nada acontece) ou 'depois' (o Tiny fez, mas a resposta se perdeu)
  const f = T.falha[`${m} ${rota.replace(/\d+/g, ':id')}`];
  if (f === 'antes') { delete T.falha[`${m} ${rota.replace(/\d+/g, ':id')}`]; throw new TypeError('fetch failed'); }
  const depois = f === 'depois' ? () => { delete T.falha[`${m} ${rota.replace(/\d+/g, ':id')}`]; throw new TypeError('fetch failed'); } : () => {};
  let x;
  if (rota === '/info') return resp({ razaoSocial: 'CapsBR Teste', fantasia: 'CapsBR' });
  if (rota === '/produtos' && m === 'GET') {
    const it = T.produtos.filter(p => !q.get('codigo') || p.sku === q.get('codigo'));
    return resp({ itens: it.map(p => ({ id: p.id, sku: p.sku, descricao: p.descricao, situacao: 'A' })), paginacao: { limit: 100, offset: 0, total: it.length } });
  }
  if (rota === '/contatos' && m === 'GET') return resp({ itens: T.contatos.filter(c => c.cpfCnpj === q.get('cpfCnpj')) });
  if (rota === '/contatos' && m === 'POST') { const c = { id: novoId(), ...corpo(opts) }; T.contatos.push(c); return resp({ id: c.id }); }
  if ((x = rota.match(/^\/contatos\/(\d+)$/)) && m === 'PUT') { Object.assign(T.contatos.find(c => c.id === +x[1]), corpo(opts)); return resp(null, 204); }
  if (rota === '/pedidos' && m === 'POST') {
    const b = corpo(opts);
    if (!T.contatos.some(c => c.id === b.idContato)) return resp({ mensagem: 'contato inválido' }, 400);
    if (b.itens.some(i => !T.produtos.some(p => p.id === i.produto.id))) return resp({ mensagem: 'produto inválido' }, 400);
    const cpf = T.contatos.find(c => c.id === b.idContato).cpfCnpj;
    const valor = Math.round((b.itens.reduce((s, i) => s + i.valorUnitario * i.quantidade, 0) + b.valorFrete + b.valorOutrasDespesas - b.valorDesconto) * 100) / 100;
    const p = { id: novoId(), numeroPedido: T.pedidos.length + 1, ...b, cpf, valor, idNotaFiscal: null };
    T.pedidos.push(p); depois(); return resp({ id: p.id, numeroPedido: p.numeroPedido });
  }
  if (rota === '/pedidos' && m === 'GET') return resp({ itens: T.pedidos.filter(p => p.cpf === q.get('cpfCnpj')).reverse().map(p => ({ id: p.id, numeroPedido: p.numeroPedido })) });
  if ((x = rota.match(/^\/pedidos\/(\d+)$/)) && m === 'GET') { const p = T.pedidos.find(y => y.id === +x[1]); return p ? resp(p) : resp({ mensagem: 'não encontrado' }, 404); }
  if ((x = rota.match(/^\/pedidos\/(\d+)\/gerar-nota-fiscal$/)) && m === 'POST') {
    const p = T.pedidos.find(y => y.id === +x[1]);
    if (p.idNotaFiscal) return resp({ mensagem: 'O pedido já possui nota fiscal' }, 400);
    const n = { id: novoId(), numero: String(T.notas.length + 501), serie: '1', situacao: '1', valor: T.valorNota ?? p.valor, idVenda: p.id, dataEmissao: '' };
    T.notas.push(n); p.idNotaFiscal = n.id; depois(); return resp({ id: n.id, numero: +n.numero, serie: 1 });
  }
  if (rota === '/notas' && m === 'GET') return resp({ itens: T.notas.filter(n => String(n.idVenda) === q.get('idVenda')).map(n => ({ id: n.id, numero: n.numero, situacao: n.situacao })) });
  if ((x = rota.match(/^\/notas\/(\d+)$/)) && m === 'GET') return resp(T.notas.find(n => n.id === +x[1]));
  if ((x = rota.match(/^\/notas\/(\d+)\/emitir$/)) && m === 'POST') {
    const n = T.notas.find(y => y.id === +x[1]); T.emitir++;
    n.situacao = T.sefaz || '6'; n.chaveAcesso = '4326' + String(n.id).padStart(40, '0'); n.dataEmissao = cm.hojeSP() + ' 10:00:00';
    depois(); return resp({ id: n.id, situacao: +n.situacao, chaveAcesso: n.chaveAcesso, linkAcesso: '' });
  }
  if ((x = rota.match(/^\/notas\/(\d+)\/link$/)) && m === 'GET') return resp({ link: `https://erp.tiny.com.br/nota/${x[1]}` });
  if (rota === '/contas-receber' && m === 'POST') { const c = { id: novoId(), ...corpo(opts), situacao: 'aberto' }; T.contas.push(c); depois(); return resp({ id: c.id }); }
  if (rota === '/contas-receber' && m === 'GET') return resp({ itens: T.contas.filter(c => c.numeroDocumento === q.get('numeroDocumento')) });
  if ((x = rota.match(/^\/contas-receber\/(\d+)\/baixar$/)) && m === 'POST') { const c = T.contas.find(y => y.id === +x[1]); c.situacao = 'pago'; T.baixas.push({ id: c.id, ...corpo(opts) }); return resp(null, 204); }
  if (rota === '/formas-recebimento') return resp({ itens: [{ id: 11, nome: 'Pix' }, { id: 12, nome: 'Cartão de crédito' }] });
  if (rota === '/categorias-receita-despesa') return resp({ itens: [{ id: 21, descricao: 'Vendas', grupo: 'Receitas' }] });
  return resp({ mensagem: 'rota não simulada ' + rota }, 404);
};

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.7.0.${++ipSeq % 250}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('https://www.capsbr.com.br' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1', origin: 'https://www.capsbr.com.br' }, VEN = { 'x-capsbr-vendedor': '1', origin: 'https://www.capsbr.com.br' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
let adm = '', ven = '';
const asend = (method, url, body) => aCom[method](req(method, url, { cookie: adm, headers: ADM, body }));
const vsend = (method, url, body) => vApp[method](req(method, url, { cookie: ven, headers: VEN, body }));
const CPF = '529.982.247-25', CNPJ = '11.222.333/0001-81';
const END = { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' };
const PROIBIDO = /custo|fornecedor|margem|comiss|capsexpress|alphafitus|haga7/i;

async function novaVenda(nome, { doc = CPF, frete = 0, qtd = 300 } = {}) {
  const v = await (await vsend('POST', '/api/vendedor/app?r=vendas', { cliente: { nome, documento: doc, contato: '(54) 99999-0000', email: 'cliente@exemplo.com', endereco: END, ie: doc === CNPJ ? 'isento' : '' }, frete: { valor: frete, descricao: 'Transportadora' }, itens: [{ codigo: 'C-002', quantidade: qtd }, { codigo: 'C-004', quantidade: 100 }] })).json();
  const r = await vsend('POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' });
  assert.equal(r.status, 200, await r.clone().text());
  return (await r.json()).id;
}
async function pagar(vendaId, tipo) {
  const c = (await (await asend('POST', '/api/admin/comercial?r=cobrancas', { vendaId, tipo, metodo: 'pix' })).json()).cobranca;
  const r = await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: c.id, data: cm.hojeSP() });
  assert.equal(r.status, 200, await r.clone().text());
  return c.id;
}
const venda = id => vd.getVenda(id);
const acao = (r, vendaId, extra = {}) => asend('POST', `/api/admin/comercial?r=${r}`, { vendaId, ...extra });

test('preparação: Tiny conectado, produtos no Tiny, vendedor e Pix direto', async () => {
  adm = cookieOf(await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM })));
  const { url } = await (await asend('POST', '/api/admin/comercial?r=tiny-conectar', {})).json();
  assert.equal((await asend('POST', '/api/admin/comercial?r=tiny-retorno', { code: 'x', state: new URL(url).searchParams.get('state') })).status, 200);
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } }, 'C-004': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } } });
  await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vend Tiny', email: 'vt@teste.local', senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
  ven = cookieOf(await vSession.POST(req('POST', '/api/vendedor/session', { body: { email: 'vt@teste.local', senha: 'senha-forte-123' }, headers: VEN })));
  assert.equal((await asend('PUT', '/api/admin/comercial?r=cobranca-cfg', { pix: { chave: CNPJ, nome: 'CapsBR', cidade: 'Caxias do Sul' } })).status, 200);
  T.produtos.push({ id: 9002, sku: 'C-002', descricao: 'C-002' }, { id: 9004, sku: 'C-004', descricao: 'C-004' });
  const op = await (await asend('GET', '/api/admin/comercial?r=tiny-opcoes')).json();
  assert.deepEqual(op.formas.map(f => f.id), [11, 12]);
  const cfg = await (await asend('GET', '/api/admin/comercial?r=tiny-vendas')).json();
  assert.equal(cfg.pedidosAtivo, false, 'desligado até o Admin ligar');
  assert.equal(cfg.contasAtivo, false);
});

let antiga;
test('venda com sinal antes de ligar: nada vai sozinho para o Tiny', async () => {
  antiga = await novaVenda('Cliente Antigo');
  await pagar(antiga, 'sinal');
  const v = await venda(antiga);
  assert.equal(v.status, 'sinal_pago');
  assert.equal(v.tiny, undefined);
  assert.equal(T.pedidos.length, 0);
});

let idA, sinalA;
test('sinal pago: pedido no Tiny com preço diluído (produto + rótulo + frete) e conta a receber baixada', async () => {
  const cfg = await (await asend('PUT', '/api/admin/comercial?r=tiny-vendas', { pedidosAtivo: true, contasAtivo: true, formaPix: 11, categoria: 21 })).json();
  assert.equal(cfg.pedidosAtivo, true);
  assert.ok(cfg.pedidosDesde && cfg.contasDesde);
  idA = await novaVenda('Marca Boa Ltda', { doc: CNPJ, frete: 187.4, qtd: 300 });
  assert.equal(T.pedidos.length, 0, 'aguardando sinal: ainda não');
  sinalA = await pagar(idA, 'sinal');
  const v = await venda(idA);
  assert.equal(v.status, 'sinal_pago');
  assert.ok(v.tiny.pedido.id, 'pedido enviado na hora');
  assert.equal(T.pedidos.length, 1);
  const p = T.pedidos[0];
  assert.equal(p.numeroOrdemCompra, `CAPSBR-${idA}`);
  assert.equal(p.valorFrete, 0, 'frete diluído no preço');
  assert.equal(p.valor, v.totais.total, 'o total do pedido bate com a venda');
  assert.ok(p.valorDesconto + p.valorOutrasDespesas <= 0.005 * (300 + 100), 'só o arredondamento dos centavos');
  const linhaC2 = v.resumo.linhas.find(l => l.codigo === 'C-002');
  assert.ok(p.itens[0].valorUnitario > linhaC2.precoUnit, 'rótulo, ANVISA, arte e frete entram no preço por unidade');
  assert.deepEqual(p.pagamento, { formaRecebimento: { id: 11 }, categoria: { id: 21 } });
  assert.equal(p.pagamento.parcelas, undefined, 'sem parcelas: as contas vêm dos pagamentos (4C), sem duplicar');
  assert.ok(!JSON.stringify(p).match(PROIBIDO), 'nada de custo, fornecedor ou comissão no Tiny');
  // cliente
  assert.equal(T.contatos.length, 1);
  const c = T.contatos[0];
  assert.equal(c.cpfCnpj, '11222333000181');
  assert.equal(c.tipoPessoa, 'J');
  assert.equal(c.inscricaoEstadual, 'ISENTO');
  assert.equal(c.endereco.municipio, 'Caxias do Sul');
  assert.equal(c.endereco.cep, '95010000');
  // conta a receber do sinal, já baixada
  assert.equal(T.contas.length, 1);
  assert.equal(T.contas[0].numeroDocumento, `CB${sinalA.slice(0, 12)}`);
  assert.equal(T.contas[0].contato.id, c.id);
  assert.equal(T.contas[0].formaRecebimento, 11);
  assert.equal(T.contas[0].situacao, 'pago');
  assert.equal((await cb.getCobranca(sinalA)).tiny.contaId, T.contas[0].id);
  // o vendedor não vê nada do Tiny
  const vv = await (await vsend('GET', `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.ok(!JSON.stringify(vv).match(/contatoId|numeroOrdemCompra|"tiny"/));
});

test('nota bloqueada enquanto o cliente não pagou tudo', async () => {
  const r = await acao('tiny-nota-gerar', idA);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /pago por inteiro/);
  assert.equal(T.notas.length, 0);
  const v = await (await asend('GET', `/api/admin/comercial?r=vendas&id=${idA}`)).json();
  assert.equal(v.tinyInfo.prontaParaNota, false);
});

test('saldo pago: pronta para nota; gera como rascunho uma vez só, emite e a venda fatura e quita', async () => {
  await asend('POST', `/api/admin/comercial?r=vendas-status&id=${idA}`, { status: 'em_producao' });
  await pagar(idA, 'saldo');
  assert.equal(T.pedidos.length, 1, 'o pedido não é enviado de novo');
  assert.equal(T.contas.length, 2, 'a conta do saldo também');
  let v = await (await asend('GET', `/api/admin/comercial?r=vendas&id=${idA}`)).json();
  assert.equal(v.status, 'em_producao', 'pago por inteiro não fatura sozinho');
  assert.equal(v.tinyInfo.prontaParaNota, true);

  // dois cliques ao mesmo tempo: uma nota só
  const [r1, r2] = await Promise.all([acao('tiny-nota-gerar', idA), acao('tiny-nota-gerar', idA)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal(T.notas.length, 1);
  v = await (await asend('GET', `/api/admin/comercial?r=vendas&id=${idA}`)).json();
  assert.equal(v.tiny.nota.situacao, 1, 'rascunho: ainda não foi para a SEFAZ');
  assert.equal(v.tinyInfo.nota.podeEmitir, true);
  assert.equal(v.status, 'em_producao');
  // gerar de novo: recusado
  const r3 = await acao('tiny-nota-gerar', idA);
  assert.equal(r3.status, 409);
  assert.match((await r3.json()).error, /já tem nota/);
  assert.equal(T.notas.length, 1);

  // emitir
  v = await (await acao('tiny-nota-emitir', idA)).json();
  assert.equal(T.emitir, 1);
  assert.equal(v.tiny.nota.situacao, 6);
  assert.equal(v.tiny.nota.numero, '501');
  assert.match(v.tiny.nota.link, /nota\//);
  assert.equal(v.status, 'quitado', 'autorizada + paga por inteiro: Faturado e depois Quitado');
  assert.equal(v.datas.faturadoEm, cm.hojeSP());
  assert.ok(v.historico.some(h => h.status === 'faturado' && h.por.id === 'tiny'));
  // emitir de novo não manda nada para a SEFAZ
  await acao('tiny-nota-emitir', idA);
  assert.equal(T.emitir, 1);
});

test('geração sem resposta (o Tiny criou a nota): a próxima tentativa adota a nota, sem criar outra', async () => {
  const id = await novaVenda('Cliente Rede Ruim');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  const notasAntes = T.notas.length;
  T.falha['POST /pedidos/:id/gerar-nota-fiscal'] = 'depois';
  const r = await acao('tiny-nota-gerar', id);
  assert.equal(r.status, 504);
  assert.equal((await venda(id)).tiny.nota.estado, 'gerando');
  assert.equal(T.notas.length, notasAntes + 1);
  const v = await (await acao('tiny-nota-gerar', id)).json();
  assert.equal(T.notas.length, notasAntes + 1, 'nenhuma nota nova');
  assert.equal(v.tiny.nota.adotada, true);
  assert.equal(v.tiny.nota.situacao, 1);
});

test('emissão sem resposta: nunca reenvia às cegas; a consulta traz a autorização', async () => {
  const id = await novaVenda('Cliente Emissao Lenta');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  await acao('tiny-nota-gerar', id);
  const antes = T.emitir;
  T.falha['POST /notas/:id/emitir'] = 'depois';
  const v = await (await acao('tiny-nota-emitir', id)).json();
  assert.equal(T.emitir, antes + 1);
  assert.equal(v.tiny.nota.situacao, 6, 'a consulta logo depois já mostra autorizada');
  assert.equal(v.status, 'quitado');
  await acao('tiny-nota-emitir', id);
  assert.equal(T.emitir, antes + 1);
});

test('envio do pedido sem resposta: a próxima tentativa acha o pedido criado, sem duplicar', async () => {
  const id = await novaVenda('Cliente Pedido Perdido');
  const antes = T.pedidos.length;
  T.falha['POST /pedidos'] = 'depois';
  await pagar(id, 'sinal');
  let v = await venda(id);
  assert.equal(v.status, 'sinal_pago', 'o pagamento nunca falha por causa do Tiny');
  assert.equal(v.tiny.pedido.estado, 'enviando');
  assert.equal(T.pedidos.length, antes + 1);
  v = await (await acao('tiny-pedido', id)).json();
  assert.equal(T.pedidos.length, antes + 1, 'nenhum pedido novo');
  assert.equal(v.tiny.pedido.recuperado, true);
  assert.ok(v.tiny.pedido.id);
});

test('outra nota já autorizada no Tiny para o pedido: nada é emitido', async () => {
  const id = await novaVenda('Cliente Nota Manual');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  await acao('tiny-nota-gerar', id);
  const v = await venda(id);
  T.notas.push({ id: novoId(), numero: '999', serie: '1', situacao: '6', valor: 1, idVenda: v.tiny.pedido.id });
  const antes = T.emitir;
  const r = await acao('tiny-nota-emitir', id);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /outra nota/);
  assert.equal(T.emitir, antes);
});

test('valor da nota diferente da venda: pede confirmação antes de emitir', async () => {
  const id = await novaVenda('Cliente Valor Errado');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  T.valorNota = 10;
  await acao('tiny-nota-gerar', id);
  delete T.valorNota;
  const antes = T.emitir;
  const r = await acao('tiny-nota-emitir', id);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /diferente do total/);
  assert.equal(T.emitir, antes);
  const ok = await acao('tiny-nota-emitir', id, { confirmarValor: true });
  assert.equal(ok.status, 200);
  assert.equal(T.emitir, antes + 1);
});

test('SEFAZ demora: o cron consulta e fatura quando autoriza; venda antiga vai pelo botão', async () => {
  const id = await novaVenda('Cliente Sefaz Lenta');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  await acao('tiny-nota-gerar', id);
  T.sefaz = '4';
  let v = await (await acao('tiny-nota-emitir', id)).json();
  delete T.sefaz;
  assert.equal(v.tiny.nota.situacao, 4);
  assert.equal(v.status, 'sinal_pago');
  T.notas.find(n => n.id === v.tiny.nota.id).situacao = '6';
  const cr = await (await aCom.GET(req('GET', '/api/admin/comercial?r=cron', { headers: { authorization: 'Bearer segredo-do-cron-de-teste' } }))).json();
  assert.ok(cr.tiny.vendas.notas >= 1);
  assert.ok(cr.tiny.vendas.faturadas >= 1);
  v = await venda(id);
  assert.equal(v.status, 'quitado');
  // a venda antiga não foi sozinha, mas o botão envia
  assert.equal((await venda(antiga)).tiny, undefined);
  v = await (await acao('tiny-pedido', antiga)).json();
  assert.ok(v.tiny.pedido.id);
});

test('pedido sem endereço: fica pendente com o motivo; venda cancelada não gera nota', async () => {
  const id = await novaVenda('Cliente Cancelado');
  await pagar(id, 'sinal'); await pagar(id, 'saldo');
  await asend('POST', `/api/admin/comercial?r=vendas-status&id=${id}`, { status: 'cancelado', motivo: 'Cliente desistiu' });
  const r = await acao('tiny-nota-gerar', id);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /cancelada/);
  // sem endereço (venda antiga, de antes da 4A)
  const v = await venda(antiga);
  const semEnd = { ...v, id: 'semend1', tiny: undefined, cliente: { ...v.cliente, endereco: null } };
  await vd.saveVenda(semEnd);
  const r2 = await acao('tiny-pedido', 'semend1');
  assert.equal(r2.status, 409);
  assert.match((await r2.json()).error, /endereço/);
  assert.equal((await venda('semend1')).tiny.pedido.estado, 'pendente');
});

test('conta a receber sem resposta: a próxima tentativa acha a conta, sem lançar duas vezes', async () => {
  const id = await novaVenda('Cliente Conta Perdida');
  T.falha['POST /contas-receber'] = 'depois';
  const cob = await pagar(id, 'sinal');
  const antes = T.contas.length;
  let c = await cb.getCobranca(cob);
  assert.equal(c.tiny.estado, 'criando');
  assert.ok(!c.tiny.baixadaEm);
  const r = await (await acao('tiny-contas', id)).json();
  assert.equal(T.contas.length, antes, 'nenhuma conta nova');
  c = await cb.getCobranca(cob);
  assert.ok(c.tiny.baixadaEm);
  assert.equal(r.tinyInfo.contas.find(x => x.id === cob).baixada, true);
});

test('montarPedido: frete destacado e arredondamento sempre fecham o total', () => {
  const venda = { id: 'x', datas: {}, totais: { total: 1000.01 + 50, frete: 50 }, resumo: { linhas: [{ codigo: 'C-002', quantidade: 333, total: 700.01 }, { codigo: 'C-004', quantidade: 7, total: 300 }] } };
  const mapa = { 'C-002': 1, 'C-004': 2 };
  for (const frete of ['diluido', 'destacado']) {
    const { corpo, erros, totalPedido } = tv.montarPedido(venda, { mapa, cfg: { frete } });
    assert.deepEqual(erros, []);
    assert.equal(totalPedido, 1050.01, frete);
    assert.equal(corpo.valorFrete, frete === 'destacado' ? 50 : 0);
  }
  assert.match(tv.montarPedido(venda, { mapa: { 'C-002': 1 }, cfg: {} }).erros[0], /C-004 ainda não está cadastrada/);
});
