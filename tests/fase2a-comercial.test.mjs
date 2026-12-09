/* Fase 2A: custos privados, parâmetros, desconto, comissão e propostas do vendedor.
   Roda sobre o armazenamento em arquivo, numa pasta temporária. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-fase2a-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

const vSession = await import('../api/vendedor/session.js');
const vApp = await import('../api/vendedor/app.js');
const aSession = await import('../api/admin/session.js');
const equipe = await import('../api/admin/equipe.js');
const aCatalog = await import('../api/admin/catalog.js');
const aProps = await import('../api/admin/propostas.js');
const aCom = await import('../api/admin/comercial.js');
const pub = await import('../api/proposta.js');
const com = await import('../api/_lib/comercial.js');
const preco = await import('../api/_lib/preco.js');

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.1.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' }, VEN = { 'x-capsbr-vendedor': '1' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
// chaves internas em qualquer nível do JSON e nomes de fornecedor em qualquer valor
const PROIBIDO = /"[^"]*(custo|fornecedor|margem|liquido|acrescimo|_interno|imposto|absorv)[^"]*"\s*:|alphafitus|capsexpress|haga7/i;

async function adminCookie() {
  const r = await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM }));
  assert.equal(r.status, 200);
  return cookieOf(r);
}
async function vendedor(adm, email) {
  const r = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vend ' + email, email, senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
  assert.equal(r.status, 201);
  const l = await vSession.POST(req('POST', '/api/vendedor/session', { body: { email, senha: 'senha-forte-123' }, headers: VEN }));
  assert.equal(l.status, 200);
  return cookieOf(l);
}
const vget = (ck, url) => vApp.GET(req('GET', url, { cookie: ck }));
const vsend = (ck, method, url, body) => vApp[method](req(method, url, { cookie: ck, headers: VEN, body }));

let adm, venA, venB;

/* ---------- 1. casos numéricos do documento ---------- */
test('casos de conferência: CapsExpress 500 un e Alphafitus 300 un', () => {
  const params = com.normalizarParams({});
  const r2 = com.round2;
  const a = com.calcLinha({ precoUnit: 16.9, q: 500, custoBase: 10, fornecedor: 'capsexpress', params });
  assert.equal(r2(a.custoUnit), 10.5);
  assert.deepEqual([r2(a.receita), r2(a.imposto), a.rotuloAbsorvido, a.comissaoPct, r2(a.comissao), r2(a.liquido)], [8450, 253.5, 150, 5, 422.5, 2374]);
  const b = com.calcLinha({ precoUnit: 16.9 * 0.95, q: 500, custoBase: 10, fornecedor: 'capsexpress', params });
  assert.deepEqual([r2(b.receita), r2(b.imposto), r2(b.comissao), r2(b.liquido)], [8027.5, 240.83, 401.38, 1985.3]);
  const c = com.calcLinha({ precoUnit: 21.9, q: 300, custoBase: 18.9, fornecedor: 'alphafitus', params });
  assert.deepEqual([r2(c.receita), r2(c.imposto), c.comissaoPct, r2(c.comissao), c.rotuloAbsorvido, r2(c.liquido)], [6570, 197.1, 3, 197.1, 0, 505.8]);
  assert.equal(c.margemLiquidaPct.toFixed(1), '7.7');
  assert.equal(com.calcDescontoAuto({ preco: 21.9, q: 300, custoBase: 18.9, fornecedor: 'alphafitus', params }), 0);
  assert.equal(com.calcDescontoAuto({ preco: 16.9, q: 500, custoBase: 10, fornecedor: 'capsexpress', params }), 5);
});

test('desconto automático: limitado pela margem mínima e pelo teto', () => {
  const params = com.normalizarParams({});
  // Café Verde 500 un a R$ 14,00, custo 11: margem curta, desconto abaixo do teto
  const d = com.calcDescontoAuto({ preco: 14, q: 500, custoBase: 11, fornecedor: 'capsexpress', params });
  assert.ok(d > 0 && d < 5, `desconto ${d}`);
  const l = com.calcLinha({ precoUnit: 14 * (1 - d / 100), q: 500, custoBase: 11, fornecedor: 'capsexpress', params });
  assert.ok(l.margemLiquidaPct >= 4 - 1e-9);
  const l2 = com.calcLinha({ precoUnit: 14 * (1 - (d + 0.1) / 100), q: 500, custoBase: 11, fornecedor: 'capsexpress', params });
  assert.ok(l2.margemLiquidaPct < 4);
  // teto configurável
  assert.equal(com.calcDescontoAuto({ preco: 16.9, q: 500, custoBase: 10, fornecedor: 'capsexpress', params: com.normalizarParams({ tetoDescontoPct: 2 }) }), 2);
  // Haga7: sem acréscimo e sem rótulo absorvido
  const h = com.calcLinha({ precoUnit: 16.9, q: 500, custoBase: 10, fornecedor: 'haga7', params });
  assert.equal(h.custoUnit, 10); assert.equal(h.rotuloAbsorvido, 0);
});

test('comissão: 2% com margem baixa (inclusive prejuízo), recalculada após o desconto; valor fixo do produto vence', () => {
  const params = com.normalizarParams({});
  // gomas: preço 61,90, custo 57 (+5% = 59,85): prejuízo
  const g = com.calcLinha({ precoUnit: 61.9, q: 300, custoBase: 57, fornecedor: 'capsexpress', params });
  assert.equal(g.comissaoPct, 2);
  assert.ok(g.liquido < 0);
  assert.equal(com.calcDescontoAuto({ preco: 61.9, q: 300, custoBase: 57, fornecedor: 'capsexpress', params }), 0);
  // desconto grande derruba a margem para baixo de 6%: taxa cai para 2%
  const big = com.calcLinha({ precoUnit: 16.9 * 0.7, q: 500, custoBase: 10, fornecedor: 'capsexpress', params });
  assert.equal(big.comissaoPct, 2);
  const fixo = com.calcLinha({ precoUnit: 61.9, q: 300, custoBase: 57, fornecedor: 'capsexpress', params, item: { comissaoPct: 4 } });
  assert.equal(fixo.comissaoPct, 4);
});

/* ---------- 2. paridade com o cálculo do catálogo ---------- */
function calcForDoSite(SITE) {
  const src = fs.readFileSync(new URL('../assets/js/catalog.js', import.meta.url), 'utf8');
  const pick = (start, end) => { const i = src.indexOf(start); assert.ok(i >= 0, 'trecho não encontrado: ' + start); const j = src.indexOf(end, i); return src.slice(i, j + end.length); };
  const code = [
    pick('const COSTS = Object.assign({', '}, SITE.costs || {});'),
    pick('const PROMO =', ';'),
    pick('const vols = p =>', ';\n'),
    pick('const priceAt = (p, v) =>', '};'),
    pick('const ARTE_MIN =', 'total: fab + rot + anvisa + arte };\n  };'),
    'return calcFor;',
  ].join('\n');
  return new Function('SITE', code)(SITE);
}

test('paridade: cálculo do servidor = cálculo do catálogo, todos os produtos, faixas e rótulos', async () => {
  const { getDefaults } = await import('../api/_lib/catalog.js');
  const cat = JSON.parse(JSON.stringify(await getDefaults()));
  // inclui um produto com fornecedor próprio (ANVISA, rótulo e arte diferentes)
  const alpha = JSON.parse(JSON.stringify(cat.products[0]));
  alpha.id = 'C-900'; alpha.fornecedor = { nome: 'Alphafitus', anvisa: 350, rotulo: { 1000: 700 }, arteGratis: true };
  alpha.volumes = { 300: [21.9, 21.9], 500: [20.9, 20.9], 1000: [19.9, 19.9], 2000: [18.9, 18.9] };
  cat.products.push(alpha);
  for (const site of [cat.site, { ...cat.site, costs: { ...cat.site.costs, anvisa: 410, arteMin: 500, artePreco: 199 } }]) {
    const calcFor = calcForDoSite(site);
    const costs = preco.custosDoSite(site);
    let n = 0;
    for (const p of cat.products.filter(x => x.ativo !== false)) {
      for (const q of preco.volumesDe(p)) for (const rq of preco.qtdsRotulo(p, costs)) {
        assert.deepEqual(preco.calcPedido(p, q, rq, costs), calcFor(p, q, rq), `${p.id} ${q} ${rq}`);
        n++;
      }
    }
    assert.ok(n > 100);
  }
});

/* ---------- 3. preparação: catálogo com produto Alphafitus e custos ---------- */
test('admin publica catálogo de teste, importa custos por CSV e ajusta parâmetros', async () => {
  adm = await adminCookie();
  const g = await aCatalog.GET(req('GET', '/api/admin/catalog', { cookie: adm }));
  const { catalog, meta } = await g.json();
  const alpha = JSON.parse(JSON.stringify(catalog.products.find(p => p.id === 'C-002')));
  Object.assign(alpha, { id: 'C-019', slug: 'vitaminas-mulher-teste', titulo: 'Vitaminas e Minerais MULHER', nome: 'Vitaminas e Minerais MULHER', fornecedor: { nome: 'Alphafitus', anvisa: 350, rotulo: { 1000: 700 }, arteGratis: true }, volumes: { 300: [21.9, 21.9], 500: [20.9, 20.9], 1000: [19.9, 19.9], 2000: [18.9, 18.9] } });
  catalog.products.push(alpha);
  const put = await aCatalog.PUT(req('PUT', '/api/admin/catalog', { cookie: adm, headers: ADM, body: { catalog, baseRev: meta.rev, note: 'teste' } }));
  assert.equal(put.status, 200, JSON.stringify(await put.clone().json()));

  const csv = [
    'codigo;fornecedor;quantidade;custo',
    'C-001;CapsExpress;100;15', 'C-001;CapsExpress;300;11', 'C-001;CapsExpress;500;10', 'C-001;CapsExpress;1000;9',
    'C-004;capsexpress;100;15', 'C-004;capsexpress;300;12', 'C-004;capsexpress;500;11', 'C-004;capsexpress;1000;10',
    'G-002;CapsExpress;100;58', 'G-002;CapsExpress;300;57', 'G-002;CapsExpress;500;54', 'G-002;CapsExpress;1000;50',
    'C-019;Alphafitus;300;18,90', 'C-019;Alphafitus;500;18,40', 'C-019;Alphafitus;1000;17,90',
    'X-1;CapsExpress;300;abc',
  ].join('\n');
  const imp = await aCom.POST(req('POST', '/api/admin/comercial?r=importar', { cookie: adm, headers: ADM, body: { csv } }));
  assert.equal(imp.status, 200);
  const d = await imp.json();
  assert.equal(d.importadas, 15);
  assert.equal(d.erros.length, 1);
  const c001 = d.produtos.find(p => p.codigo === 'C-001');
  const f500 = c001.faixas.find(f => f.q === 500);
  assert.equal(f500.custoUnit, 10.5);
  assert.equal(f500.comissaoPct, 5);
  const c019 = d.produtos.find(p => p.codigo === 'C-019');
  assert.equal(c019.fornecedor, 'alphafitus');
  assert.equal(c019.faixas.find(f => f.q === 2000).disponivel, false, 'faixa sem custo fica indisponível');

  const par = await aCom.PUT(req('PUT', '/api/admin/comercial?r=parametros', { cookie: adm, headers: ADM, body: { params: { ...com.PARAMS_PADRAO, impostoPct: '3', tetoDescontoPct: 5, rotuloAbsorvido: 'abc' } } }));
  const pj = await par.json();
  assert.equal(pj.params.impostoPct, 3);
  assert.equal(pj.params.rotuloAbsorvido, 150, 'valor inválido volta ao padrão');
});

test('rotas comerciais do Admin exigem admin (vendedor e anônimo recebem 401)', async () => {
  venA = await vendedor(adm, 'a@teste.com');
  venB = await vendedor(adm, 'b@teste.com');
  for (const [fn, m, url] of [[aCom.GET, 'GET', '/api/admin/comercial?r=custos'], [aCom.PUT, 'PUT', '/api/admin/comercial?r=custos'], [aCom.POST, 'POST', '/api/admin/comercial?r=importar'], [aCom.GET, 'GET', '/api/admin/comercial?r=aprovacoes']]) {
    for (const ck of [venA, undefined]) {
      const r = await fn(req(m, url, { cookie: ck, headers: { ...ADM, ...VEN }, body: m === 'GET' ? undefined : {} }));
      assert.equal(r.status, 401, `${m} ${url}`);
    }
  }
  const semLogin = await vApp.GET(req('GET', '/api/vendedor/app?r=catalogo'));
  assert.equal(semLogin.status, 401);
});

/* ---------- 4. vendedor: catálogo e calculadora sem vazamento ---------- */
test('catálogo do vendedor: preço, comissão e desconto por faixa, sem custo/fornecedor/margem', async () => {
  const r = await vget(venA, '/api/vendedor/app?r=catalogo');
  assert.equal(r.status, 200);
  const txt = await r.text();
  assert.doesNotMatch(txt, PROIBIDO);
  const { produtos } = JSON.parse(txt);
  const c001 = produtos.find(p => p.codigo === 'C-001');
  const f500 = c001.faixas.find(f => f.qtd === 500);
  assert.deepEqual(Object.keys(f500).sort(), ['comissaoPct', 'comissaoValor', 'descontoAutoPct', 'disponivel', 'podePedirDesconto', 'precoUnit', 'qtd', 'totalProdutos']);
  assert.equal(f500.comissaoPct, 5);
  assert.equal(f500.comissaoValor, 325); // 500 x 13,00 x 5%
  const g = produtos.find(p => p.codigo === 'G-002').faixas.find(f => f.qtd === 300);
  assert.equal(g.comissaoPct, 2);
  assert.equal(g.descontoAutoPct, 0);
  assert.equal(g.podePedirDesconto, false);
  const alpha = produtos.find(p => p.codigo === 'C-019');
  assert.ok(alpha.faixas.every(f => !f.disponivel || (f.descontoAutoPct === 0 && f.podePedirDesconto === false && f.comissaoPct === 3)));
  assert.equal(alpha.faixas.find(f => f.qtd === 2000).disponivel, false);
  const semCusto = produtos.find(p => p.codigo === 'C-002');
  assert.ok(semCusto.faixas.every(f => f.disponivel === false));
});

test('calculadora: comissão só sobre os produtos; rótulo, ANVISA e arte fora da base', async () => {
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=calcular', { itens: [{ codigo: 'C-001', quantidade: 500, descontoPct: 0, rotulo: 500 }, { codigo: 'C-019', quantidade: 300, descontoPct: 0, rotulo: 1000 }] });
  const txt = await r.text();
  assert.doesNotMatch(txt, PROIBIDO);
  const d = JSON.parse(txt);
  assert.equal(d.erros.length, 0);
  const [a, b] = d.linhas;
  assert.equal(a.produtos, 6500); assert.equal(a.rotuloImpresso, 650); assert.equal(a.anvisa, 300); assert.equal(a.arte, 0);
  assert.equal(a.comissaoValor, 325);
  assert.equal(b.produtos, 6570); assert.equal(b.anvisa, 350); assert.equal(b.rotuloImpresso, 700); assert.equal(b.comissaoValor, 197.1);
  assert.equal(d.totais.comissao, 522.1);
  assert.equal(d.totais.total, 6500 + 650 + 300 + 6570 + 700 + 350);
  // faixa sem custo e desconto proibido viram erro
  const e = await (await vsend(venA, 'POST', '/api/vendedor/app?r=calcular', { itens: [{ codigo: 'C-019', quantidade: 2000 }, { codigo: 'C-019', quantidade: 300, descontoPct: 2 }] })).json();
  assert.equal(e.erros.length, 1);
  const e2 = await (await vsend(venA, 'POST', '/api/vendedor/app?r=calcular', { itens: [{ codigo: 'C-019', quantidade: 300, descontoPct: 2 }] })).json();
  assert.match(e2.erros[0], /não aceita desconto/);
});

/* ---------- 5. propostas do vendedor e aprovação de desconto ---------- */
let propAuto, propPend;
test('proposta dentro do desconto automático: link liberado, só a faixa escolhida', async () => {
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=propostas', { cliente: 'Loja X', itens: [{ codigo: 'C-001', quantidade: 500, descontoPct: 5, rotulo: 500 }] });
  assert.equal(r.status, 201);
  const txt = await r.text();
  assert.doesNotMatch(txt, PROIBIDO);
  propAuto = JSON.parse(txt);
  assert.equal(propAuto.status, 'liberada');
  assert.equal(propAuto.linkLiberado, true);
  const p = await (await pub.GET(req('GET', '/api/proposta?id=' + propAuto.id))).json();
  assert.equal(p.produtos.length, 1);
  assert.deepEqual(p.produtos[0].volumes, { 500: [12.35, 12.35] });
  assert.ok(!('nome' in (p.produtos[0].fornecedor || {})));
});

test('desconto acima do automático: exige justificativa, fica pendente e o link não abre até aprovar', async () => {
  const sem = await vsend(venA, 'POST', '/api/vendedor/app?r=propostas', { cliente: 'Loja Y', itens: [{ codigo: 'C-001', quantidade: 1000, descontoPct: 8 }] });
  assert.equal(sem.status, 422);
  const r = await vsend(venA, 'POST', '/api/vendedor/app?r=propostas', { cliente: 'Loja Y', justificativa: 'Cliente fecha 3 fórmulas', itens: [{ codigo: 'C-001', quantidade: 1000, descontoPct: 8 }] });
  assert.equal(r.status, 201);
  propPend = await r.json();
  assert.equal(propPend.status, 'pendente');
  assert.equal((await pub.GET(req('GET', '/api/proposta?id=' + propPend.id))).status, 404);

  const ap = await aCom.GET(req('GET', '/api/admin/comercial?r=aprovacoes', { cookie: adm }));
  const lista = await ap.json();
  const item = lista.pendentes.find(x => x.id === propPend.id);
  assert.ok(item && item.linhas[0].pedido && typeof item.linhas[0].liquido === 'number');

  const dec = await aCom.POST(req('POST', '/api/admin/comercial?r=aprovacoes&id=' + propPend.id, { cookie: adm, headers: ADM, body: { acao: 'aprovar', nota: 'ok' } }));
  assert.equal(dec.status, 200);
  assert.equal((await pub.GET(req('GET', '/api/proposta?id=' + propPend.id))).status, 200);
  // editar mantendo o desconto aprovado não volta para a fila
  const ed = await vsend(venA, 'PUT', '/api/vendedor/app?r=propostas&id=' + propPend.id, { cliente: 'Loja Y Ltda', itens: [{ codigo: 'C-001', quantidade: 1000, descontoPct: 8 }] });
  assert.equal((await ed.json()).status, 'aprovada');
  // pedir mais desconto volta para pendente
  const ed2 = await vsend(venA, 'PUT', '/api/vendedor/app?r=propostas&id=' + propPend.id, { cliente: 'Loja Y Ltda', justificativa: 'mais', itens: [{ codigo: 'C-001', quantidade: 1000, descontoPct: 10 }] });
  assert.equal((await ed2.json()).status, 'pendente');
  const rec = await aCom.POST(req('POST', '/api/admin/comercial?r=aprovacoes&id=' + propPend.id, { cookie: adm, headers: ADM, body: { acao: 'recusar', nota: 'não' } }));
  assert.equal(rec.status, 200);
  assert.equal((await pub.GET(req('GET', '/api/proposta?id=' + propPend.id))).status, 404);
});

test('vendedor A não vê nem altera propostas do vendedor B; Admin vê todas', async () => {
  const listaB = await (await vget(venB, '/api/vendedor/app?r=propostas')).json();
  assert.equal(listaB.propostas.length, 0);
  assert.equal((await vget(venB, '/api/vendedor/app?r=propostas&id=' + propAuto.id)).status, 404);
  assert.equal((await vsend(venB, 'PUT', '/api/vendedor/app?r=propostas&id=' + propAuto.id, { itens: [{ codigo: 'C-001', quantidade: 500 }] })).status, 404);
  assert.equal((await vsend(venB, 'DELETE', '/api/vendedor/app?r=propostas&id=' + propAuto.id)).status, 404);
  const listaA = await (await vget(venA, '/api/vendedor/app?r=propostas')).json();
  assert.equal(listaA.propostas.length, 2);
  const txt = JSON.stringify(listaA) + await (await vget(venA, '/api/vendedor/app?r=propostas&id=' + propAuto.id)).text();
  assert.doesNotMatch(txt, PROIBIDO);
  const adminList = await (await aProps.GET(req('GET', '/api/admin/propostas', { cookie: adm }))).json();
  assert.ok(adminList.propostas.some(p => p.id === propAuto.id && p.vendedorNome));
  // o editor antigo do Admin não altera proposta de vendedor
  const put = await aProps.PUT(req('PUT', '/api/admin/propostas?id=' + propAuto.id, { cookie: adm, headers: ADM, body: { cliente: 'x', itens: [{ codigo: 'C-001' }] } }));
  assert.equal(put.status, 409);
});

test('vendedor sem CSRF não grava; propostas antigas do Admin continuam iguais', async () => {
  const r = await vApp.POST(req('POST', '/api/vendedor/app?r=propostas', { cookie: venA, body: { itens: [{ codigo: 'C-001', quantidade: 500 }] } }));
  assert.equal(r.status, 403);
  const cria = await aProps.POST(req('POST', '/api/admin/propostas', { cookie: adm, headers: ADM, body: { cliente: 'Antiga', itens: [{ codigo: 'C-001', descontoPct: 10 }] } }));
  assert.equal(cria.status, 201);
  const doc = await cria.json();
  const p = await (await pub.GET(req('GET', '/api/proposta?id=' + doc.id))).json();
  assert.equal(Object.keys(p.produtos[0].volumes).length, 4);
  const ed = await aProps.PUT(req('PUT', '/api/admin/propostas?id=' + doc.id, { cookie: adm, headers: ADM, body: { cliente: 'Antiga 2', itens: [{ codigo: 'C-001', descontoPct: 0 }] } }));
  assert.equal(ed.status, 200);
});

test('produto bloqueado some do catálogo do vendedor; comissão fixa do produto aparece', async () => {
  const painel = await (await aCom.GET(req('GET', '/api/admin/comercial?r=custos', { cookie: adm }))).json();
  const itens = JSON.parse(JSON.stringify(painel.custos.itens));
  itens['C-004'].bloqueado = true;
  itens['G-002'].comissaoPct = 4;
  const r = await aCom.PUT(req('PUT', '/api/admin/comercial?r=custos', { cookie: adm, headers: ADM, body: { itens } }));
  assert.equal(r.status, 200);
  const { produtos } = await (await vget(venA, '/api/vendedor/app?r=catalogo')).json();
  assert.ok(!produtos.some(p => p.codigo === 'C-004'));
  assert.equal(produtos.find(p => p.codigo === 'G-002').faixas.find(f => f.qtd === 300).comissaoPct, 4);
});
