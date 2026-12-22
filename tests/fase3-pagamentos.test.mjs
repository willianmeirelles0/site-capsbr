/* Fase 3: cobranças ao cliente (link InfinitePay e Pix direto), confirmação
   só pela consulta à InfinitePay, status automático e BR Code do Pix.
   A InfinitePay é simulada: nenhum teste sai para a internet. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-fase3-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL', 'SITE_URL', 'INFINITEPAY_API_KEY']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
process.env.PAGAMENTOS_SECRET = 'segredo-de-pagamentos-de-teste-com-32+';

const vSession = await import('../api/vendedor/session.js');
const vApp = await import('../api/vendedor/app.js');
const aSession = await import('../api/admin/session.js');
const equipe = await import('../api/admin/equipe.js');
const aCom = await import('../api/admin/comercial.js');
const pag = await import('../api/pagamento.js');
const com = await import('../api/_lib/comercial.js');
const cm = await import('../api/_lib/comissoes.js');
const cb = await import('../api/_lib/cobrancas.js');
const audit = await import('../api/_lib/audit.js');

/* ---------- InfinitePay simulada ---------- */
const ip = { links: [], checks: [], resposta: { success: true, paid: false }, falhaLink: false };
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.checkout.infinitepay.io/')) return fetchReal(url, opts);
  const body = JSON.parse(opts.body || '{}');
  if (u.endsWith('/links')) {
    ip.links.push({ body, headers: opts.headers });
    if (ip.falhaLink) return new Response(JSON.stringify({ message: 'handle inválido' }), { status: 422 });
    return new Response(JSON.stringify({ url: `https://checkout.infinitepay.io/${body.handle}/${body.order_nsu}`, slug: 'slug-' + body.order_nsu }), { status: 200 });
  }
  if (u.endsWith('/payment_check')) {
    ip.checks.push(body);
    return new Response(JSON.stringify(ip.resposta), { status: 200 });
  }
  return new Response('{}', { status: 404 });
};

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.5.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' }, VEN = { 'x-capsbr-vendedor': '1' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const PROIBIDO = /"[^"]*(custo|fornecedor|margem|liquido|acrescimo|_interno|imposto|absorv)[^"]*"\s*:|alphafitus|capsexpress|haga7/i;
const CPF = '529.982.247-25';

/* ---------- 1. Pix: BR Code e chave ---------- */
test('BR Code: CRC16 do exemplo do Banco Central e estrutura do código', () => {
  const exemplo = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304';
  assert.equal(cb.crc16(exemplo), '1D3D');
  const c = cb.brCode({ chave: '11222333000181', nome: 'CapsBR Nutracêuticos', cidade: 'Caxias do Sul', valor: 1234.5, txid: 'abc123' });
  assert.match(c, /^000201/);
  assert.ok(c.includes('0014br.gov.bcb.pix011411222333000181'));
  assert.ok(c.includes('54071234.50'));
  assert.ok(c.includes('5920CAPSBR NUTRACEUTICOS'), 'nome sem acento e em maiúsculas');
  assert.ok(c.includes('6013CAXIAS DO SUL'));
  assert.ok(c.includes('62100506abc123'));
  assert.equal(c.slice(-4), cb.crc16(c.slice(0, -4)));
});

test('chave Pix e configuração: normaliza e recusa o que não serve', () => {
  assert.deepEqual(cb.normalizarChavePix('11.222.333/0001-81'), { chave: '11222333000181', tipo: 'cnpj' });
  assert.deepEqual(cb.normalizarChavePix(CPF), { chave: '52998224725', tipo: 'cpf' });
  assert.deepEqual(cb.normalizarChavePix('Financeiro@CapsBR.com.br'), { chave: 'financeiro@capsbr.com.br', tipo: 'email' });
  assert.deepEqual(cb.normalizarChavePix('(54) 99999-0000'), { chave: '+5554999990000', tipo: 'telefone' });
  assert.equal(cb.normalizarChavePix('123').error !== undefined, true);
  assert.equal(cb.normalizarCfg({ handle: '$capsbr-nutraceuticos' }).cfg.handle, 'capsbr-nutraceuticos');
  assert.ok(cb.normalizarCfg({ handle: 'com espaço' }).error);
  assert.ok(cb.normalizarCfg({ sinalPct: 0 }).error);
  assert.ok(cb.normalizarCfg({ pix: { chave: '11222333000181' } }).error, 'Pix direto pede nome e cidade');
  assert.equal(cb.normalizarCfg({}).cfg.sinalPct, 50);
  assert.equal(cb.PARCELAS_ASSUMIDAS, 0, 'juros do parcelamento sempre com o cliente');
});

/* ---------- 2. status automático (cálculo puro) ---------- */
const vendaBase = (status, datas = {}) => ({ id: 'v1', status, vendedorId: 'u', totais: { total: 1000 }, datas: { enviadaEm: '2026-12-01', ...datas }, historico: [] });
const res = (recebido, total = 1000) => ({ total, recebido, emAberto: 0, pagoIntegral: recebido >= total });

test('status automático: sinal, pago integral antes de faturar, quitado ao faturar ou na hora', () => {
  const hoje = '2026-12-10';
  let r = cb.aplicarRecebimento(vendaBase('aguardando_sinal'), res(500), { data: '2026-12-05', hoje });
  assert.equal(r.doc.status, 'sinal_pago');
  assert.equal(r.doc.datas.sinalEm, '2026-12-05');
  assert.equal(r.doc.historico.at(-1).por.tipo, 'sistema');

  r = cb.aplicarRecebimento(vendaBase('aguardando_sinal'), res(1000), { data: '2026-12-05', hoje });
  assert.equal(r.doc.status, 'sinal_pago', 'sem faturar, não quita');
  assert.equal(r.doc.datas.pagoIntegralEm, '2026-12-05');
  assert.deepEqual(r.passos, ['pago_integral', 'sinal_pago']);

  r = cb.aplicarRecebimento(vendaBase('em_producao'), res(1000), { data: '2026-12-05', hoje, cfg: { ...cb.CFG_PADRAO, quitarAntesDeFaturar: true } });
  assert.equal(r.doc.status, 'quitado', 'opção "quitar na hora"');
  assert.equal(r.doc.datas.quitadoEm, '2026-12-05');

  r = cb.aplicarRecebimento(vendaBase('faturado', { faturadoEm: '2026-12-08', pagoIntegralEm: '2026-12-05' }), res(1000), { hoje });
  assert.equal(r.doc.status, 'quitado');
  assert.equal(r.doc.datas.quitadoEm, '2026-12-08', 'a data mais recente entre pagamento integral e faturamento');

  r = cb.aplicarRecebimento(vendaBase('cancelado'), res(1000), { data: '2026-12-05', hoje });
  assert.equal(r.mudou, false, 'venda cancelada não muda');
  r = cb.aplicarRecebimento(vendaBase('sinal_pago'), res(300), { data: '2026-12-05', hoje });
  assert.equal(r.mudou, false);
});

/* ---------- 3. rotas ---------- */
let adm, venA, venB, idA, idB, total;
const vget = (ck, url) => vApp.GET(req('GET', url, { cookie: ck }));
const vsend = (ck, method, url, body) => vApp[method](req(method, url, { cookie: ck, headers: VEN, body }));
const aget = url => aCom.GET(req('GET', url, { cookie: adm }));
const asend = (method, url, body) => aCom[method](req(method, url, { cookie: adm, headers: ADM, body }));
const status = (id, s, extra = {}) => asend('POST', `/api/admin/comercial?r=vendas-status&id=${id}`, { status: s, ...extra });
const qs = u => Object.fromEntries(new URL(u).searchParams);
const webhook = (c, t, body) => pag.POST(req('POST', `/api/pagamento?r=webhook&c=${c}&t=${t}`, { body }));

test('preparação: admin, custos, vendedores e duas vendas enviadas', async () => {
  adm = cookieOf(await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM })));
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 15, 300: 12, 500: 11, 1000: 10 } } });
  for (const [email, set] of [['a@teste.local', c => { venA = c; }], ['b@teste.local', c => { venB = c; }]]) {
    await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vend ' + email, email, senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
    set(cookieOf(await vSession.POST(req('POST', '/api/vendedor/session', { body: { email, senha: 'senha-forte-123' }, headers: VEN }))));
  }
  const nova = async nome => {
    const v = await (await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome, documento: CPF, contato: '(54) 99999-0000', email: 'cliente@exemplo.com', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } }, itens: [{ codigo: 'C-002', quantidade: 500 }] })).json();
    assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' })).status, 200);
    return v.id;
  };
  idA = await nova('Marca Boa Ltda');
  idB = await nova('Outra Marca');
  const p = await (await vget(venA, `/api/vendedor/app?r=cobrancas&venda=${idA}`)).json();
  total = p.resumo.total;
  assert.ok(total > 0);
  assert.equal(p.sugestoes.sinal, com.round2(total / 2));
  assert.equal(p.metodos.infinitepay, false, 'sem a chave da API, link bloqueado');
  assert.equal(p.metodos.pix, false, 'Pix direto desligado até configurar');
});

test('configuração de pagamentos: só o Admin; Pix direto precisa de chave, nome e cidade', async () => {
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'sinal', metodo: 'pix' })).status, 409);
  const cfg = await (await aget('/api/admin/comercial?r=cobranca-cfg')).json();
  assert.equal(cfg.cfg.handle, 'capsbr-nutraceuticos');
  assert.equal(cfg.parcelasAssumidas, 0);
  assert.equal((await asend('PUT', '/api/admin/comercial?r=cobranca-cfg', { pix: { chave: '11222333000181' } })).status, 422);
  const r = await asend('PUT', '/api/admin/comercial?r=cobranca-cfg', { pix: { chave: '11.222.333/0001-81', nome: 'CapsBR Nutracêuticos', cidade: 'Caxias do Sul' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).cfg.pix.nome, 'CAPSBR NUTRACEUTICOS');
  assert.equal((await vApp.PUT(req('PUT', '/api/admin/comercial?r=cobranca-cfg', { cookie: venA, headers: VEN, body: {} }))).status, 404);
});

let sinal;
test('sem a chave da API, o link InfinitePay fica bloqueado (as taxas só travam com a chave)', async () => {
  delete process.env.INFINITEPAY_API_KEY;
  const antes = ip.links.length;
  const p = await (await vget(venA, `/api/vendedor/app?r=cobrancas&venda=${idA}`)).json();
  assert.equal(p.metodos.infinitepay, false);
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'sinal', metodo: 'infinitepay' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /chave da API/);
  assert.equal(ip.links.length, antes, 'nada foi enviado à InfinitePay');
  process.env.INFINITEPAY_API_KEY = 'chave-falsa-de-teste';
  assert.equal((await (await vget(venA, `/api/vendedor/app?r=cobrancas&venda=${idA}`)).json()).metodos.infinitepay, true);
});

test('link InfinitePay: valor em centavos, taxas sempre com o cliente, order_nsu, aviso e retorno com token', async () => {
  assert.equal((await vsend(venB, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'sinal', metodo: 'infinitepay' })).status, 404, 'outro vendedor não cobra venda alheia');
  assert.equal((await vget(venB, `/api/vendedor/app?r=cobrancas&venda=${idA}`)).status, 404);
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'sinal', metodo: 'infinitepay' });
  assert.equal(r.status, 201);
  const out = await r.json();
  sinal = out.cobranca;
  assert.equal(sinal.valor, com.round2(total / 2));
  assert.match(sinal.link, /^https:\/\/checkout\.infinitepay\.io\/capsbr-nutraceuticos\//);
  const enviado = ip.links.at(-1).body;
  assert.equal(enviado.handle, 'capsbr-nutraceuticos');
  assert.equal(enviado.order_nsu, sinal.id);
  const { valid_until: validade, ...opcoes } = enviado.options;
  assert.deepEqual(opcoes, { assured_installments: 0, single_payment: true }, 'taxas repassadas em todas as parcelas, um pagamento por link');
  const dias = (Date.parse(validade) - Date.now()) / 864e5;
  assert.ok(dias > 29.9 && dias <= 30, 'link vence em 30 dias');
  assert.equal(sinal.expiraEm, validade);
  assert.equal(enviado.assured_installments, undefined, 'a opção vai dentro de options');
  assert.equal(enviado.items[0].price, Math.round(sinal.valor * 100));
  assert.equal(enviado.items[0].quantity, 1);
  assert.match(enviado.redirect_url, /^http:\/\/localhost\/pagamento\.html\?c=[0-9a-f]+&t=/);
  assert.equal(qs(enviado.webhook_url).c, sinal.id);
  assert.equal(enviado.customer.email, 'cliente@exemplo.com');
  assert.equal(JSON.stringify(enviado).includes('529'), false, 'CPF não vai para a InfinitePay');
  assert.equal(ip.links.at(-1).headers['X-Api-Key'], 'chave-falsa-de-teste', 'a chave vai no cabeçalho X-Api-Key');
  assert.equal(JSON.stringify(out).includes('chave-falsa-de-teste'), false, 'a chave nunca volta na resposta');
  assert.doesNotMatch(JSON.stringify(out), PROIBIDO);
});

test('aviso falso: token errado não acessa; aviso sem pagamento ou com valor menor não confirma', async () => {
  const t = qs(ip.links.at(-1).body.webhook_url).t;
  assert.equal((await webhook(sinal.id, 'token-errado', { order_nsu: sinal.id, transaction_nsu: 'tx1', invoice_slug: 's1' })).status, 404);
  assert.equal((await webhook(sinal.id, t, { order_nsu: 'outro', transaction_nsu: 'tx1', invoice_slug: 's1' })).status, 422);
  assert.equal(ip.checks.length, 0, 'nada foi consultado');

  ip.resposta = { success: true, paid: false };
  assert.equal((await webhook(sinal.id, t, { order_nsu: sinal.id, transaction_nsu: 'tx1', invoice_slug: 's1', paid_amount: 999999 })).status, 400, 'pede para reenviar mais tarde');
  assert.deepEqual(ip.checks.at(-1), { handle: 'capsbr-nutraceuticos', order_nsu: sinal.id, transaction_nsu: 'tx1', slug: 's1' });
  let v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.equal(v.status, 'aguardando_sinal');
  assert.equal(v.pagamento.recebido, 0);

  ip.resposta = { success: true, paid: true, amount: Math.round(sinal.valor * 100) - 100, paid_amount: Math.round(sinal.valor * 100) - 100 };
  assert.equal((await webhook(sinal.id, t, { order_nsu: sinal.id, transaction_nsu: 'tx1', invoice_slug: 's1' })).status, 200);
  const p = await (await aget(`/api/admin/comercial?r=cobrancas&venda=${idA}`)).json();
  assert.equal(p.cobrancas[0].status, 'pendente');
  assert.equal(p.cobrancas[0].divergente, true);
  assert.equal(p.resumo.recebido, 0);
  v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.equal(v.status, 'aguardando_sinal');
});

test('pagamento real: confirma pela consulta, muda para sinal pago e aviso repetido não faz nada', async () => {
  const t = qs(ip.links.at(-1).body.webhook_url).t;
  ip.resposta = { success: true, paid: true, amount: Math.round(sinal.valor * 100), paid_amount: Math.round(sinal.valor * 100) + 1234, installments: 3, capture_method: 'credit_card' };
  const r = await webhook(sinal.id, t, { order_nsu: sinal.id, transaction_nsu: 'tx2', invoice_slug: 's1', receipt_url: 'https://recibo.infinitepay.io/abc' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).estado, 'pago');
  const v = await (await vget(venA, `/api/vendedor/app?r=vendas&id=${idA}`)).json();
  assert.equal(v.status, 'sinal_pago');
  assert.equal(v.datas.sinalEm, cm.hojeSP());
  assert.equal(v.pagamento.recebido, sinal.valor);
  assert.equal(v.historico.at(-1).quem, 'InfinitePay');
  assert.equal(v.historico.at(-1).nota, 'Pagamento confirmado pela InfinitePay');

  const n = ip.checks.length;
  const deNovo = await webhook(sinal.id, t, { order_nsu: sinal.id, transaction_nsu: 'tx2', invoice_slug: 's1' });
  assert.equal((await deNovo.json()).estado, 'ja_pago');
  assert.equal(ip.checks.length, n, 'não consulta de novo');
  const st = await (await pag.GET(req('GET', `/api/pagamento?r=status&c=${sinal.id}&t=${t}`))).json();
  assert.equal(st.status, 'pago');
  assert.equal(st.recibo, 'https://recibo.infinitepay.io/abc');
  assert.equal(st.whatsapp, '5554997090147', 'pago: WhatsApp público da CapsBR para o cliente avisar');
  assert.doesNotMatch(JSON.stringify(st), /Marca Boa|cliente@exemplo|529\.982|vendedor/i, 'página pública sem dados do cliente');
  const log = await audit.listAudit({ q: 'cobranca.paga' });
  assert.equal(log.itens.length, 1);
  const det = log.itens.map(e => `${e.alvo} ${e.detalhe}`).join(' ');
  for (const x of [sinal.valor.toFixed(2), sinal.valor.toFixed(2).replace('.', ','), String(Math.round(sinal.valor * 100)), 'R$']) assert.equal(det.includes(x), false, 'sem valores no log');
});

test('vendedor nunca confirma: não há rota de recebimento e "verificar" só consulta a InfinitePay', async () => {
  const sem = await vsend(venA, 'POST', '/api/vendedor/app?r=cobranca-recebida', { id: sinal.id, data: cm.hojeSP() });
  assert.equal(sem.status, 404);
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'livre', metodo: 'infinitepay', valor: '150,00', descricao: 'Frete' });
  const livre = (await r.json()).cobranca;
  assert.equal(livre.valor, 150);
  ip.resposta = { success: true, paid: false };
  const v = await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobranca-verificar', { id: livre.id })).json();
  assert.equal(v.estado, 'sem_aviso', 'sem aviso da InfinitePay não há o que consultar');
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobranca-cancelar', { id: livre.id })).status, 200);
  assert.equal((await vsend(venB, 'POST', '/api/vendedor/app?r=cobranca-cancelar', { id: sinal.id })).status, 404);
});

test('Pix direto do saldo: código válido, página pública, Admin registra e quita ao faturar', async () => {
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'saldo', metodo: 'pix' });
  assert.equal(r.status, 201);
  const saldo = (await r.json()).cobranca;
  assert.equal(saldo.valor, com.round2(total - sinal.valor));
  assert.equal(saldo.pix.codigo.slice(-4), cb.crc16(saldo.pix.codigo.slice(0, -4)));
  assert.ok(saldo.pix.codigo.includes(`54${String(saldo.valor.toFixed(2).length).padStart(2, '0')}${saldo.valor.toFixed(2)}`));
  const pub = await (await pag.GET(req('GET', `/api/pagamento?r=status&${new URL(saldo.link).search.slice(1)}`))).json();
  assert.equal(pub.pix.codigo, saldo.pix.codigo);
  assert.equal(pub.status, 'pendente');
  assert.equal(pub.whatsapp, undefined, 'em aberto: sem botão de aviso');
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idA, tipo: 'saldo', metodo: 'pix' })).status, 409, 'saldo já está cobrado');

  assert.equal((await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: saldo.id, data: '2099-01-01' })).status, 422);
  const ok = await (await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: saldo.id, data: cm.hojeSP(), obs: 'conferido no extrato' })).json();
  assert.equal(ok.resumo.pagoIntegral, true);
  assert.equal(ok.venda.status, 'sinal_pago', 'pago por inteiro, mas ainda não faturado');
  assert.equal(ok.venda.datas.pagoIntegralEm, cm.hojeSP());
  assert.equal(ok.venda.pagamento.saldo, 0);

  await status(idA, 'em_producao');
  const fat = await (await status(idA, 'faturado')).json();
  assert.equal(fat.status, 'quitado', 'faturou já pago: quita sozinho');
  assert.equal(fat.datas.quitadoEm, cm.hojeSP());
  const lista = await (await vget(venA, '/api/vendedor/app?r=vendas')).text();
  assert.doesNotMatch(lista, PROIBIDO);
});

test('desfazer recebimento, falha ao criar link e exclusão de venda com pagamento', async () => {
  const r = await (await asend('POST', '/api/admin/comercial?r=cobrancas', { vendaId: idB, tipo: 'sinal', metodo: 'pix' })).json();
  const c = r.cobranca;
  let out = await (await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: c.id, data: cm.hojeSP() })).json();
  assert.equal(out.venda.status, 'sinal_pago');
  out = await (await asend('POST', '/api/admin/comercial?r=cobranca-desfazer', { id: c.id })).json();
  assert.equal(out.resumo.recebido, 0);
  assert.equal(out.venda.status, 'sinal_pago', 'status não volta sozinho');

  ip.falhaLink = true;
  const n = (await (await aget(`/api/admin/comercial?r=cobrancas&venda=${idB}`)).json()).cobrancas.length;
  const f = await asend('POST', '/api/admin/comercial?r=cobrancas', { vendaId: idB, tipo: 'saldo', metodo: 'infinitepay' });
  assert.equal(f.status, 502);
  assert.match((await f.json()).error, /HTTP 422/);
  assert.equal((await (await aget(`/api/admin/comercial?r=cobrancas&venda=${idB}`)).json()).cobrancas.length, n, 'nada gravado');
  ip.falhaLink = false;

  await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: c.id, data: cm.hojeSP() });
  await status(idB, 'cancelado', { motivo: 'Teste' });
  const d = await asend('DELETE', `/api/admin/comercial?r=vendas&id=${idB}`);
  assert.equal(d.status, 409);
  assert.match((await d.json()).error, /pagamento do cliente/);
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: idB, tipo: 'saldo', metodo: 'pix' })).status, 409, 'venda cancelada não recebe cobrança');
});

/* ---------- 4. cancelamento, estorno e vencimento ---------- */
async function novaVenda(nome) {
  const v = await (await vsend(venA, 'POST', '/api/vendedor/app?r=vendas', { cliente: { nome, documento: CPF, contato: '(54) 99999-0000', endereco: { cep: '95010-000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'RS' } }, itens: [{ codigo: 'C-002', quantidade: 500 }] })).json();
  assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' })).status, 200);
  return v.id;
}
const painelAdm = async id => (await aget(`/api/admin/comercial?r=cobrancas&venda=${id}`)).json();
const pub = async c => (await pag.GET(req('GET', `/api/pagamento?r=status&c=${c}&t=${cb.tokenCobranca(c)}`))).json();

test('cancelar a venda cancela as cobranças em aberto; pagamento que chega depois fica "a estornar"', async () => {
  const id = await novaVenda('Cliente Cancela');
  const link = (await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: id, tipo: 'sinal', metodo: 'infinitepay' })).json()).cobranca;
  const pix = (await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: id, tipo: 'livre', metodo: 'pix', valor: '80', descricao: 'Frete' })).json()).cobranca;
  const can = await (await status(id, 'cancelado', { motivo: 'Cliente desistiu' })).json();
  assert.equal(can.status, 'cancelado');
  assert.equal(can.pagamento.pendentes, 0);
  let p = await painelAdm(id);
  for (const c of p.cobrancas) { assert.equal(c.status, 'cancelada'); assert.equal(c.motivoCancelamento, 'Venda cancelada'); }
  assert.equal((await pub(link.id)).status, 'cancelada');
  assert.equal((await pub(pix.id)).pix, undefined, 'Pix cancelado não mostra o código');
  assert.match((await audit.listAudit({ q: 'cobranca.cancelar' })).itens.map(e => e.detalhe).join(' '), /2 em aberto, junto com a venda/);

  // o cliente paga o link mesmo assim
  ip.resposta = { success: true, paid: true, amount: Math.round(link.valor * 100), paid_amount: Math.round(link.valor * 100) };
  const w = await webhook(link.id, cb.tokenCobranca(link.id), { order_nsu: link.id, transaction_nsu: 'tx-c1', invoice_slug: 'sc1' });
  assert.equal((await w.json()).estado, 'pago');
  const v = await (await aget(`/api/admin/comercial?r=vendas&id=${id}`)).json();
  assert.equal(v.status, 'cancelado', 'o status da venda não muda');
  assert.equal(v.pagamento.aEstornar, link.valor);
  p = await painelAdm(id);
  const pago = p.cobrancas.find(c => c.id === link.id);
  assert.equal(pago.status, 'pago');
  assert.equal(pago.pagaComVendaEncerrada, true);
  assert.match((await audit.listAudit({ q: 'cobranca.paga' })).itens[0].detalhe, /venda cancelada: estornar/);

  // vendedor não registra estorno; venda não sai antes do estorno
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobranca-estorno', { id: link.id, data: cm.hojeSP() })).status, 404);
  const del = await asend('DELETE', `/api/admin/comercial?r=vendas&id=${id}`);
  assert.equal(del.status, 409);
  assert.match((await del.json()).error, /Registrar estorno/);

  // Admin registra o estorno
  const fut = await asend('POST', '/api/admin/comercial?r=cobranca-estorno', { id: link.id, data: '2099-01-01' });
  assert.equal(fut.status, 422);
  assert.match((await fut.json()).error, /depois de hoje \(\d{2}\/\d{2}\/\d{4}\)/);
  assert.equal((await asend('POST', '/api/admin/comercial?r=cobranca-estorno', { id: pix.id, data: cm.hojeSP() })).status, 409, 'só cobrança paga');
  let e = await (await asend('POST', '/api/admin/comercial?r=cobranca-estorno', { id: link.id, data: cm.hojeSP(), obs: 'estornado no app' })).json();
  assert.equal(e.resumo.recebido, 0);
  assert.equal(e.resumo.estornado, link.valor);
  assert.equal(e.resumo.aEstornar, 0);
  const est = e.cobrancas.find(c => c.id === link.id);
  assert.equal(est.status, 'estornada');
  assert.equal(est.estornoData, cm.hojeSP());
  assert.equal(est.estornadoPor, 'Admin');
  const vv = (await (await vget(venA, `/api/vendedor/app?r=cobrancas&venda=${id}`)).json()).cobrancas.find(c => c.id === link.id);
  assert.equal(vv.status, 'estornada');
  assert.equal(vv.estornadoPor, undefined, 'vendedor não vê quem registrou');

  // aviso repetido depois do estorno não volta a marcar como pago
  const n = ip.checks.length;
  assert.equal((await (await webhook(link.id, cb.tokenCobranca(link.id), { order_nsu: link.id, transaction_nsu: 'tx-c1', invoice_slug: 'sc1' })).json()).estado, 'ja_pago');
  assert.equal(ip.checks.length, n);
  assert.equal((await pub(link.id)).status, 'estornada');
  assert.equal((await asend('POST', '/api/admin/comercial?r=cobranca-recebida', { id: link.id, data: cm.hojeSP() })).status, 409);

  // desfazer o estorno (engano) e registrar de novo
  e = await (await asend('POST', '/api/admin/comercial?r=cobranca-estorno-desfazer', { id: link.id })).json();
  assert.equal(e.resumo.aEstornar, link.valor);
  assert.equal(e.venda.status, 'cancelado');
  await asend('POST', '/api/admin/comercial?r=cobranca-estorno', { id: link.id, data: cm.hojeSP() });
  const log = (await audit.listAudit({ q: 'cobranca.estorno' })).itens;
  assert.equal(log.length, 3);
  assert.equal(log.map(x => `${x.alvo} ${x.detalhe}`).join(' ').includes(link.valor.toFixed(2)), false, 'sem valores no log');

  assert.equal((await asend('DELETE', `/api/admin/comercial?r=vendas&id=${id}`)).status, 200, 'tudo estornado: a venda de teste pode sair');
});

test('vencimento: link vencido sai do "em aberto", libera o saldo e ainda confirma pagamento feito antes', async () => {
  const id = await novaVenda('Cliente Vence');
  const link = (await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: id, tipo: 'saldo', metodo: 'infinitepay' })).json()).cobranca;
  let p = await painelAdm(id);
  assert.equal(p.sugestoes.saldo, 0);
  const doc = await cb.getCobranca(link.id);
  await cb.saveCobranca({ ...doc, expiraEm: new Date(Date.now() - 1000).toISOString() });
  p = await painelAdm(id);
  assert.equal(p.cobrancas[0].status, 'expirada');
  assert.equal(p.resumo.emAberto, 0);
  assert.equal(p.resumo.expiradas, 1);
  assert.equal(p.sugestoes.saldo, p.resumo.total, 'dá para cobrar o saldo de novo');
  const pg = await pub(link.id);
  assert.equal(pg.status, 'expirada');
  assert.equal(pg.checkout, undefined);
  ip.resposta = { success: true, paid: true, amount: Math.round(link.valor * 100), paid_amount: Math.round(link.valor * 100) };
  assert.equal((await (await webhook(link.id, cb.tokenCobranca(link.id), { order_nsu: link.id, transaction_nsu: 'tx-v1', invoice_slug: 'sv1' })).json()).estado, 'pago');
  const v = await (await aget(`/api/admin/comercial?r=vendas&id=${id}`)).json();
  assert.equal(v.status, 'sinal_pago');
  assert.equal(v.pagamento.pagoIntegral, true);

  // vendedor cancela uma venda aguardando sinal: as cobranças em aberto caem junto
  const id2 = await novaVenda('Cliente Desiste');
  const c2 = (await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: id2, tipo: 'sinal', metodo: 'infinitepay' })).json()).cobranca;
  assert.equal((await vsend(venA, 'POST', `/api/vendedor/app?r=vendas-status&id=${id2}`, { acao: 'cancelar', motivo: 'Desistiu' })).status, 200);
  assert.equal((await cb.getCobranca(c2.id)).status, 'cancelada');
  assert.equal((await cb.getCobranca(c2.id)).canceladaPor.tipo, 'vendedor');
});

/* ---------- 5. estorno detectado pela InfinitePay ---------- */
test('leitura da consulta: pago, estornado ou sem conclusão', () => {
  assert.equal(cb.lerConsultaEstorno(200, { success: true, paid: true, amount: 100 }).conclusao, 'pago');
  assert.equal(cb.lerConsultaEstorno(200, { success: true, paid: false }).conclusao, 'estornado');
  assert.equal(cb.lerConsultaEstorno(200, { success: true, paid: true, status: 'refunded' }).conclusao, 'estornado');
  assert.equal(cb.lerConsultaEstorno(200, { success: true, paid: true, situation: 'Cancelada' }).conclusao, 'estornado');
  assert.equal(cb.lerConsultaEstorno(200, { success: false, paid: false }).conclusao, 'indefinido', 'erro da consulta não vira estorno');
  assert.equal(cb.lerConsultaEstorno(404, { paid: false }).conclusao, 'indefinido');
  assert.equal(cb.lerConsultaEstorno(200, {}).conclusao, 'indefinido');
  const { campos } = cb.lerConsultaEstorno(200, { paid: true, amount: 100, x: { y: 1 }, 'bad key': 1, status: 'a'.repeat(200) });
  assert.deepEqual(Object.keys(campos).sort(), ['amount', 'paid', 'status']);
  assert.equal(campos.status.length <= 60, true);
});

test('"Consultar na InfinitePay" e consulta diária: estorno feito no app é registrado sozinho', async () => {
  const pagarLink = async nome => {
    const id = await novaVenda(nome);
    const link = (await (await vsend(venA, 'POST', '/api/vendedor/app?r=cobrancas', { vendaId: id, tipo: 'sinal', metodo: 'infinitepay' })).json()).cobranca;
    ip.resposta = { success: true, paid: true, amount: Math.round(link.valor * 100), paid_amount: Math.round(link.valor * 100) + 5 };
    assert.equal((await (await webhook(link.id, cb.tokenCobranca(link.id), { order_nsu: link.id, transaction_nsu: 'tx-' + link.id, invoice_slug: 'sl-' + link.id })).json()).estado, 'pago');
    return { id, link };
  };
  const { id, link } = await pagarLink('Cliente Estorno App');

  // ainda pago na InfinitePay
  let r = await (await asend('POST', '/api/admin/comercial?r=cobranca-consultar', { id: link.id })).json();
  assert.equal(r.estado, 'segue_pago');
  assert.equal(r.consulta.conclusao, 'pago');
  let c = r.cobrancas.find(x => x.id === link.id);
  assert.equal(c.status, 'pago');
  assert.equal(c.ultimaConsulta.conclusao, 'pago');
  assert.equal(ip.checks.at(-1).transaction_nsu, 'tx-' + link.id, 'consulta pelo NSU da venda');
  assert.equal((await vsend(venA, 'POST', '/api/vendedor/app?r=cobranca-consultar', { id: link.id })).status, 404, 'vendedor não consulta');
  const vv = (await (await vget(venA, `/api/vendedor/app?r=cobrancas&venda=${id}`)).json()).cobrancas[0];
  assert.equal(vv.ultimaConsulta, undefined, 'vendedor não vê a consulta');

  // cancelada no app: a consulta detecta e registra o estorno
  ip.resposta = { success: true, paid: false, amount: Math.round(link.valor * 100), paid_amount: 0 };
  r = await (await asend('POST', '/api/admin/comercial?r=cobranca-consultar', { id: link.id })).json();
  assert.equal(r.estado, 'estorno_detectado');
  c = r.cobrancas.find(x => x.id === link.id);
  assert.equal(c.status, 'estornada');
  assert.equal(c.estornadoPor, 'InfinitePay');
  assert.equal(c.estornoAutomatico, true);
  assert.equal(c.estornoData, cm.hojeSP());
  assert.equal(r.resumo.recebido, 0);
  assert.equal(r.venda.status, 'sinal_pago', 'o status da venda não volta sozinho');
  const log = (await audit.listAudit({ q: 'cobranca.estorno' })).itens.filter(e => /estorno detectado/.test(e.detalhe || ''));
  assert.equal(log.length, 1);
  assert.equal(log[0].ator.tipo, 'sistema');
  assert.equal(`${log[0].alvo} ${log[0].detalhe}`.includes(link.valor.toFixed(2)), false, 'sem valores no log');

  // consultar de novo confirma; desfazer tira da consulta automática
  assert.equal((await (await asend('POST', '/api/admin/comercial?r=cobranca-consultar', { id: link.id })).json()).estado, 'confirmado');
  r = await (await asend('POST', '/api/admin/comercial?r=cobranca-estorno-desfazer', { id: link.id })).json();
  assert.equal(r.cobrancas.find(x => x.id === link.id).status, 'pago');
  assert.equal((await cb.getCobranca(link.id)).estornoIgnorado, true);

  // consulta diária (cron): pega a outra venda estornada no app e deixa de lado a desfeita
  const outra = await pagarLink('Cliente Estorno Cron');
  ip.resposta = { success: true, paid: false };
  process.env.CRON_SECRET = 'segredo-do-cron-de-teste';
  assert.equal((await aCom.GET(req('GET', '/api/admin/comercial?r=cron', { headers: { authorization: 'Bearer errado' } }))).status, 401);
  const cr = await (await aCom.GET(req('GET', '/api/admin/comercial?r=cron', { headers: { authorization: 'Bearer segredo-do-cron-de-teste' } }))).json();
  assert.equal(cr.ok, true);
  assert.ok(cr.estornos.estornos >= 1);
  assert.equal((await cb.getCobranca(outra.link.id)).status, 'estornada');
  assert.equal((await cb.getCobranca(outra.link.id)).ultimaConsulta.origem, 'automatica');
  assert.equal((await cb.getCobranca(link.id)).status, 'pago', 'estorno desfeito pelo Admin não volta sozinho');

  // falha da InfinitePay não vira estorno
  const terceira = await pagarLink('Cliente Sem Resposta');
  ip.resposta = { success: false, message: 'not found' };
  r = await (await asend('POST', '/api/admin/comercial?r=cobranca-consultar', { id: terceira.link.id })).json();
  assert.equal(r.estado, 'indefinido');
  assert.equal((await cb.getCobranca(terceira.link.id)).status, 'pago');
});
