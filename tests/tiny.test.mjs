/* Fase 4A: ligação com o Tiny ERP (OAuth), tokens protegidos, cadastro de
   produtos em lote e endereço do cliente na venda.
   O Tiny é simulado: nenhum teste sai para a internet. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-tiny-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL', 'SITE_URL', 'TINY_CLIENT_ID', 'TINY_CLIENT_SECRET']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

const aSession = await import('../api/admin/session.js');
const aCom = await import('../api/admin/comercial.js');
const vSession = await import('../api/vendedor/session.js');
const vApp = await import('../api/vendedor/app.js');
const equipe = await import('../api/admin/equipe.js');
const tiny = await import('../api/_lib/tiny.js');
const vd = await import('../api/_lib/vendas.js');
const store = await import('../api/_lib/store.js');
const { getCatalog } = await import('../api/_lib/catalog.js');

/* ---------- Tiny simulado ---------- */
const T = { tokens: 0, chamadas: [], produtos: [], puts: [], limiteEm: null, refreshInvalido: false, seq: 100, accessValido: new Set() };
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(tiny.AUTH_URL + '/token')) {
    const p = Object.fromEntries(new URLSearchParams(String(opts.body)));
    T.ultimoToken = p;
    if (p.client_secret !== process.env.TINY_CLIENT_SECRET) return new Response(JSON.stringify({ error: 'unauthorized_client' }), { status: 401 });
    if (p.grant_type === 'refresh_token' && T.refreshInvalido) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    if (p.grant_type === 'authorization_code' && p.code !== 'codigo-bom') return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    const n = ++T.tokens;
    T.accessValido.add(`acc-${n}`);
    return new Response(JSON.stringify({ access_token: `acc-${n}`, expires_in: 14400, refresh_token: `ref-${n}`, refresh_expires_in: 86400 }), { status: 200 });
  }
  if (u.startsWith(tiny.API_URL)) {
    const auth = (opts.headers || {}).Authorization || '';
    const metodo = opts.method || 'GET';
    const rota = u.slice(tiny.API_URL.length);
    T.chamadas.push({ metodo, rota, auth });
    if (!T.accessValido.has(auth.replace('Bearer ', ''))) return new Response(JSON.stringify({ mensagem: 'token inválido' }), { status: 401 });
    if (T.limiteEm !== null && T.chamadas.filter(c => c.metodo === 'POST').length > T.limiteEm && metodo === 'POST') return new Response('{}', { status: 429, headers: { 'X-RateLimit-Reset': '12' } });
    if (rota === '/info') return new Response(JSON.stringify({ razaoSocial: 'CapsBR Nutracêuticos Ltda', fantasia: 'CapsBR', cpfCnpj: 'x' }), { status: 200 });
    const porId = rota.match(/^\/produtos\/(\d+)$/);
    if (porId) {
      const p = T.produtos.find(x => String(x.id) === porId[1]);
      if (!p) return new Response(JSON.stringify({ mensagem: 'não encontrado' }), { status: 404 });
      if (metodo === 'GET') return new Response(JSON.stringify({ id: p.id, sku: p.sku, descricao: p.descricao, dimensoes: p.dimensoes || { largura: 6, altura: 9, comprimento: 6, diametro: null, pesoLiquido: null, pesoBruto: null, embalagem: { id: 3, tipo: 3, descricao: 'Pote' } } }), { status: 200 });
      if (metodo === 'PUT') { const b = JSON.parse(opts.body); T.puts.push({ id: p.id, body: b }); if (!b.descricao) return new Response('{}', { status: 400 }); Object.assign(p, b); return new Response(null, { status: 204 }); }
    }
    if (rota.startsWith('/produtos') && metodo === 'GET') {
      const q = new URL('http://x' + rota).searchParams;
      let itens = T.produtos;
      if (q.get('codigo')) itens = itens.filter(p => p.sku === q.get('codigo'));
      const off = Number(q.get('offset') || 0), lim = Number(q.get('limit') || 100);
      return new Response(JSON.stringify({ itens: itens.slice(off, off + lim).map(p => ({ id: p.id, sku: p.sku, descricao: p.descricao, situacao: 'A' })), paginacao: { limit: lim, offset: off, total: itens.length } }), { status: 200 });
    }
    if (rota === '/produtos' && metodo === 'POST') {
      const b = JSON.parse(opts.body);
      if (!b.sku || !b.descricao || !b.tipo) return new Response(JSON.stringify({ mensagem: 'Ocorreram erros de validação', detalhes: [{ campo: 'sku', mensagem: 'obrigatório' }] }), { status: 400 });
      const p = { id: ++T.seq, ...b };
      T.produtos.push(p);
      return new Response(JSON.stringify({ id: p.id, codigo: b.sku, descricao: b.descricao }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }
  return fetchReal(url, opts);
};

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.9.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('https://www.capsbr.com.br' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1', origin: 'https://www.capsbr.com.br' }, VEN = { 'x-capsbr-vendedor': '1', origin: 'https://www.capsbr.com.br' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
let adm = '';
const asend = (method, url, body) => aCom[method](req(method, url, { cookie: adm, headers: ADM, body }));
const CPF = '529.982.247-25';
const END = { cep: '95010000', logradouro: 'Rua Sinimbu', numero: '100', bairro: 'Centro', cidade: 'Caxias do Sul', uf: 'rs' };

test('sem as chaves na Vercel: o card mostra "não configurado" e conectar é recusado', async () => {
  adm = cookieOf(await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM })));
  const st = await (await asend('GET', '/api/admin/comercial?r=tiny')).json();
  assert.equal(st.configurado, false);
  assert.equal(st.conectado, false);
  assert.equal(st.redirectUri, 'https://www.capsbr.com.br/admin/tiny-retorno.html');
  assert.deepEqual(st.fiscal, { ncm: '2106.90.30', origem: 0, unidade: 'UN' });
  const r = await asend('POST', '/api/admin/comercial?r=tiny-conectar', {});
  assert.equal(r.status, 503);
  // só o Admin acessa
  assert.equal((await aCom.GET(req('GET', '/api/admin/comercial?r=tiny', { headers: ADM }))).status, 401);
});

test('conectar: state de uso único, troca do código e tokens criptografados no banco', async () => {
  process.env.TINY_CLIENT_ID = 'capsbr-app';
  process.env.TINY_CLIENT_SECRET = 'segredo-do-app-tiny-de-teste';
  const { url } = await (await asend('POST', '/api/admin/comercial?r=tiny-conectar', {})).json();
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, `${tiny.AUTH_URL}/auth`);
  assert.equal(u.searchParams.get('client_id'), 'capsbr-app');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://www.capsbr.com.br/admin/tiny-retorno.html');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.ok(!url.includes('segredo'), 'o segredo nunca vai para o navegador');
  const state = u.searchParams.get('state');

  // state inventado não serve
  let r = await asend('POST', '/api/admin/comercial?r=tiny-retorno', { code: 'codigo-bom', state: 'x'.repeat(24) });
  assert.equal(r.status, 400);
  // sem sessão do Admin, nada feito
  assert.equal((await aCom.POST(req('POST', '/api/admin/comercial?r=tiny-retorno', { headers: ADM, body: { code: 'codigo-bom', state } }))).status, 401);

  r = await asend('POST', '/api/admin/comercial?r=tiny-retorno', { code: 'codigo-bom', state });
  assert.equal(r.status, 200);
  const st = await r.json();
  assert.equal(st.conectado, true);
  assert.equal(st.conta.fantasia, 'CapsBR');
  assert.equal(T.ultimoToken.redirect_uri, 'https://www.capsbr.com.br/admin/tiny-retorno.html');
  assert.ok(!JSON.stringify(st).match(/acc-|ref-/), 'o status nunca traz tokens');

  // o mesmo state não pode ser usado de novo
  assert.equal((await asend('POST', '/api/admin/comercial?r=tiny-retorno', { code: 'codigo-bom', state })).status, 400);

  // no banco, o token está cifrado
  const bruto = await store.kvGet('capsbr:tiny:token');
  assert.ok(bruto && !bruto.includes('acc-') && !bruto.includes('ref-'));
  const kv = fs.readFileSync(path.join(process.env.CAPSBR_DATA_DIR, 'kv.json'), 'utf8');
  assert.ok(!kv.includes('acc-1') && !kv.includes('ref-1'));

  // testar conexão
  r = await (await asend('POST', '/api/admin/comercial?r=tiny-testar', {})).json();
  assert.equal(r.conta.razaoSocial, 'CapsBR Nutracêuticos Ltda');
});

test('renovação: token vencido é renovado sozinho; o cron renova; autorização revogada pede reconexão', async () => {
  // força o vencimento do token de acesso
  const t1 = T.tokens;
  T.accessValido.clear();
  let r = await (await asend('POST', '/api/admin/comercial?r=tiny-testar', {})).json();
  assert.equal(r.conectado, true, '401 do Tiny: renova e repete');
  assert.ok(T.tokens > t1);

  process.env.CRON_SECRET = 'segredo-do-cron-de-teste';
  const antes = T.tokens;
  const cr = await (await aCom.GET(req('GET', '/api/admin/comercial?r=cron', { headers: { authorization: 'Bearer segredo-do-cron-de-teste' } }))).json();
  assert.equal(cr.tiny.renovado, true);
  assert.equal(T.tokens, antes + 1);

  T.refreshInvalido = true; T.accessValido.clear();
  r = await asend('POST', '/api/admin/comercial?r=tiny-testar', {});
  assert.equal(r.status, 409);
  const e = await r.json();
  assert.equal(e.codigo, 'reconectar');
  const st = await (await asend('GET', '/api/admin/comercial?r=tiny')).json();
  assert.match(st.erro, /Reconectar/);
  T.refreshInvalido = false;
  // reconecta
  const { url } = await (await asend('POST', '/api/admin/comercial?r=tiny-conectar', {})).json();
  r = await asend('POST', '/api/admin/comercial?r=tiny-retorno', { code: 'codigo-bom', state: new URL(url).searchParams.get('state') });
  assert.equal((await r.json()).erro, '');
});

test('dados fiscais: NCM com 8 dígitos e origem de 0 a 8', async () => {
  assert.equal((await asend('PUT', '/api/admin/comercial?r=tiny', { ncm: '2106', origem: 0, unidade: 'UN' })).status, 422);
  assert.equal((await asend('PUT', '/api/admin/comercial?r=tiny', { ncm: '21069030', origem: 9, unidade: 'UN' })).status, 422);
  const st = await (await asend('PUT', '/api/admin/comercial?r=tiny', { ncm: '21069030', origem: '0', unidade: 'un' })).json();
  assert.deepEqual(st.fiscal, { ncm: '2106.90.30', origem: 0, unidade: 'UN' });
});

test('produtos: prévia compara com o Tiny, cadastra em lotes, nunca duplica e não envia custo', async () => {
  const { catalog } = await getCatalog();
  const ativos = catalog.products.filter(p => p.ativo !== false);
  T.produtos.push({ id: 7, sku: ativos[0].id, descricao: 'já existia' });
  let pv = await (await asend('GET', '/api/admin/comercial?r=tiny-produtos')).json();
  assert.equal(pv.itens.length, ativos.length);
  assert.equal(pv.itens.find(i => i.codigo === ativos[0].id).situacao, 'existe');
  const faltam = pv.itens.filter(i => i.situacao === 'falta').map(i => i.codigo);
  assert.equal(faltam.length, ativos.length - 1);
  assert.equal(pv.lote, 5);

  // um lote: no máximo 5, e o que já existe não é criado de novo
  let r = await (await asend('POST', '/api/admin/comercial?r=tiny-produtos', { codigos: [ativos[0].id, ...faltam.slice(0, 6)] })).json();
  assert.equal(r.resultados.length, 5);
  assert.equal(r.resultados[0].jaExistia, true);
  assert.equal(r.resultados.filter(x => x.ok && !x.jaExistia).length, 4);
  const criado = T.produtos.find(p => p.sku === faltam[0]);
  const p0 = ativos.find(p => p.id === faltam[0]);
  assert.equal(criado.tipo, 'S');
  assert.equal(criado.unidade, 'UN');
  assert.equal(criado.ncm, '2106.90.30');
  assert.equal(criado.origem, 0);
  assert.equal(criado.descricao, tiny.descricaoProduto(p0));
  assert.equal(criado.precos.preco, tiny.precoLista(p0));
  assert.ok(criado.precos.preco > 0);
  assert.equal(criado.precos.precoCusto, undefined, 'custo nunca vai para o Tiny');
  assert.ok(!JSON.stringify(criado).match(/fornecedor|alphafitus|capsexpress|haga7|custo/i));

  // repetir o mesmo lote não duplica
  const total = T.produtos.length;
  await asend('POST', '/api/admin/comercial?r=tiny-produtos', { codigos: faltam.slice(0, 4) });
  assert.equal(T.produtos.length, total);

  // limite de chamadas: o lote para e avisa
  T.limiteEm = T.chamadas.filter(c => c.metodo === 'POST').length + 1;
  r = await (await asend('POST', '/api/admin/comercial?r=tiny-produtos', { codigos: faltam.slice(4, 9) })).json();
  assert.equal(r.resultados.filter(x => x.ok).length, 1);
  assert.match(r.resultados[r.resultados.length - 1].erro, /Limite de chamadas/);
  T.limiteEm = null;

  pv = await (await asend('GET', '/api/admin/comercial?r=tiny-produtos')).json();
  assert.equal(pv.itens.filter(i => i.situacao === 'existe').length, 1 + 4 + 1);
});

test('pesos: embalagens sugeridas, bruto = líquido + embalagem, envio ao Tiny mantém as medidas e nome', async () => {
  const { catalog } = await getCatalog();
  const ativos = catalog.products.filter(p => p.ativo !== false);
  let v = await (await asend('GET', '/api/admin/comercial?r=tiny-pesos')).json();
  assert.equal(v.itens.length, ativos.length);
  assert.ok(v.embalagens.length >= 1 && v.embalagens.every(e => e.pesoG === null));
  assert.ok(v.itens.every(i => i.embalagem), 'toda fórmula já vem ligada a uma embalagem pelo tamanho');
  const c0 = v.itens.find(i => i.noTiny);
  const emb0 = v.embalagens.find(e => e.id === c0.embalagem);
  assert.equal(emb0.nome, tiny.embalagemSugerida(ativos.find(p => p.id === c0.codigo)));
  assert.equal(c0.tiny, 'nao');
  assert.equal(tiny.liquidoDoTamanho({ tamanho: '14 sachês de 6 g' }), 84);
  assert.equal(tiny.liquidoDoTamanho({ tamanho: 'pó · 1,2 kg' }), 1200);
  assert.equal(tiny.liquidoDoTamanho({ tamanho: '60 cápsulas' }), null);

  // validação
  assert.equal((await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { produtos: { [c0.codigo]: { liquidoG: '-3' } } })).status, 422);
  assert.equal((await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { embalagens: [{ nome: '', pesoG: 10 }] })).status, 422);

  // sem peso da embalagem: ainda não há bruto e não envia
  v = await (await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { produtos: { [c0.codigo]: { liquidoG: '30,5' }, 'X-999': { liquidoG: 1 } } })).json();
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).liquidoG, 30.5);
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).brutoG, null);
  let r = await (await asend('POST', '/api/admin/comercial?r=tiny-pesos', { codigos: [c0.codigo] })).json();
  assert.match(r.resultados[0].erro, /peso da embalagem/);

  v = await (await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { embalagens: v.embalagens.map(e => ({ ...e, pesoG: e.id === emb0.id ? '22' : e.pesoG })) })).json();
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).brutoG, 52.5);

  // envio: lê o produto, mantém descrição e medidas, grava os pesos em kg
  const tinyP = T.produtos.find(p => p.sku === c0.codigo);
  const descAntes = tinyP.descricao;
  r = await (await asend('POST', '/api/admin/comercial?r=tiny-pesos', { codigos: [c0.codigo, 'X-999'] })).json();
  assert.equal(r.resultados[0].ok, true, JSON.stringify(r.resultados[0]));
  assert.equal(r.resultados[1].ok, false);
  const put = T.puts[T.puts.length - 1].body;
  assert.equal(put.descricao, descAntes, 'o nome que está no Tiny não muda');
  assert.equal(put.dimensoes.pesoLiquido, 0.031);
  assert.equal(put.dimensoes.pesoBruto, 0.053);
  assert.equal(put.dimensoes.largura, 6);
  assert.deepEqual(put.dimensoes.embalagem, { id: 3, tipo: 3 });
  assert.ok(!JSON.stringify(put).match(/custo|fornecedor|preco/i));
  v = await (await asend('GET', '/api/admin/comercial?r=tiny-pesos')).json();
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).tiny, 'ok');

  // mudou o peso: fica desatualizado no Tiny
  v = await (await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { produtos: { [c0.codigo]: { liquidoG: 31 } } })).json();
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).tiny, 'desatualizado');

  // remover a embalagem desliga as fórmulas dela
  v = await (await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { embalagens: v.embalagens.filter(e => e.id !== emb0.id) })).json();
  assert.equal(v.itens.find(i => i.codigo === c0.codigo).embalagem, '');

  // produto novo cadastrado com pesos já vai com eles
  const falta = ativos.find(p => !T.produtos.some(x => x.sku === p.id));
  v = await (await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { embalagens: [...v.embalagens, { nome: 'Pote teste', pesoG: 20 }], produtos: {} })).json();
  const embT = v.embalagens.find(e => e.nome === 'Pote teste');
  await asend('PUT', '/api/admin/comercial?r=tiny-pesos', { produtos: { [falta.id]: { liquidoG: 40, embalagem: embT.id } } });
  await asend('POST', '/api/admin/comercial?r=tiny-produtos', { codigos: [falta.id] });
  const criado = T.produtos.find(x => x.sku === falta.id);
  assert.deepEqual(criado.dimensoes, { pesoLiquido: 0.04, pesoBruto: 0.06 });
  v = await (await asend('GET', '/api/admin/comercial?r=tiny-pesos')).json();
  assert.equal(v.itens.find(i => i.codigo === falta.id).tiny, 'ok');

  // pesos nunca aparecem para o vendedor nem no site
  assert.ok(!JSON.stringify(catalog).includes('liquidoG'));
});

test('desconectar apaga os tokens', async () => {
  const st = await (await asend('POST', '/api/admin/comercial?r=tiny-desconectar', {})).json();
  assert.equal(st.conectado, false);
  assert.equal(await store.kvGet('capsbr:tiny:token'), null);
  assert.equal((await asend('GET', '/api/admin/comercial?r=tiny-produtos')).status, 409);
});

test('endereço do cliente: obrigatório para enviar; vendedor vê completo só enquanto pode corrigir', async () => {
  const cr = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { cookie: adm, headers: ADM, body: { nome: 'Vendedora Tiny', email: 'tiny@teste.local', senha: 'senha-forte-12345' } }));
  assert.ok(cr.status < 300, 'vendedor criado');
  const ven = cookieOf(await vSession.POST(req('POST', '/api/vendedor/session', { headers: VEN, body: { email: 'tiny@teste.local', senha: 'senha-forte-12345' } })));
  const vsend = (method, url, body) => vApp[method](req(method, url, { cookie: ven, headers: VEN, body }));
  // custos para a fórmula poder ser vendida
  const { catalog } = await getCatalog();
  const p = catalog.products.find(x => x.ativo !== false);
  const qs = Object.keys(p.volumes).map(Number).sort((a, b) => a - b);
  await asend('PUT', '/api/admin/comercial?r=custos', { itens: { [p.id]: { faixas: Object.fromEntries(qs.map(q => [q, 1])) } } });

  let v = await (await vsend('POST', '/api/vendedor/app?r=vendas', { cliente: { nome: 'Cliente Endereço', documento: CPF, contato: '(54) 99999-0000' }, itens: [{ codigo: p.id, quantidade: qs[qs.length - 1] }] })).json();
  assert.ok(v.pendencias.some(x => /endereço completo/.test(x)));
  let r = await vsend('POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' });
  assert.equal(r.status, 409);

  v = await (await vsend('PUT', `/api/vendedor/app?r=vendas&id=${v.id}`, { cliente: { nome: 'Cliente Endereço', documento: CPF, contato: '(54) 99999-0000', endereco: END, ie: 'isento' } })).json();
  assert.deepEqual(v.pendencias, []);
  assert.equal(v.cliente.endereco.cep, '95010-000');
  assert.equal(v.cliente.endereco.uf, 'RS');
  assert.equal(v.cliente.ie, 'ISENTO');
  r = await vsend('POST', `/api/vendedor/app?r=vendas-status&id=${v.id}`, { acao: 'enviar' });
  assert.equal(r.status, 200);
  v = await r.json();
  assert.equal(v.cliente.endereco.logradouro, 'Rua Sinimbu', 'aguardando sinal: ainda pode corrigir');

  // corrigir só o contato não apaga o endereço
  v = await (await vsend('PUT', `/api/vendedor/app?r=vendas&id=${v.id}`, { cliente: { nome: 'Cliente Endereço', contato: '(54) 98888-0000' } })).json();
  assert.equal(v.cliente.endereco.numero, '100');

  // depois de faturada: só cidade e UF
  await asend('POST', `/api/admin/comercial?r=vendas-status&id=${v.id}`, { status: 'faturado' });
  v = await (await vsend('GET', `/api/vendedor/app?r=vendas&id=${v.id}`)).json();
  assert.deepEqual(v.cliente.endereco, { cidade: 'Caxias do Sul', uf: 'RS' });
  assert.equal(v.cliente.ie, '***');
  const salvo = await vd.getVenda(v.id);
  assert.equal(salvo.cliente.endereco.logradouro, 'Rua Sinimbu');

  // LGPD: anonimizar apaga o endereço
  assert.equal(vd.anonimizarVenda(salvo).cliente.endereco, null);
});
