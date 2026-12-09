/* Fase 1: usuários, sessões, permissões e auditoria.
   Roda sobre o armazenamento em arquivo, numa pasta temporária. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-fase1-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

const vSession = await import('../api/vendedor/session.js');
const aSession = await import('../api/admin/session.js');
const equipe = await import('../api/admin/equipe.js');
const aCatalog = await import('../api/admin/catalog.js');
const aProps = await import('../api/admin/propostas.js');
const aHist = await import('../api/admin/history.js');
const { hashPassword, verifyPassword } = await import('../api/_lib/users.js');

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {}, ip } = {}) {
  const h = new Headers({ 'x-forwarded-for': ip || `10.0.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' }, VEN = { 'x-capsbr-vendedor': '1' };
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const body = async res => res.json();

async function adminCookie() {
  const r = await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM }));
  assert.equal(r.status, 200);
  return cookieOf(r);
}
async function criarVendedor(adm, email, senha = 'senha-forte-123') {
  const r = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Vendedor ' + email, email, senha }, cookie: adm, headers: ADM }));
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
  return (await body(r)).usuario;
}
async function loginVendedor(email, senha = 'senha-forte-123', ip) {
  return vSession.POST(req('POST', '/api/vendedor/session', { body: { email, senha }, headers: VEN, ip }));
}
const PROIBIDO = /senhaHash|"senha"|scrypt\$|custo|fornecedor|margem/i;

test('hash de senha: scrypt com salt, confere e não guarda a senha', async () => {
  const h1 = await hashPassword('minha-senha-123'), h2 = await hashPassword('minha-senha-123');
  assert.notEqual(h1, h2);
  assert.ok(!h1.includes('minha-senha-123'));
  assert.ok(await verifyPassword('minha-senha-123', h1));
  assert.ok(!await verifyPassword('outra-senha-123', h1));
  assert.ok(!await verifyPassword('qualquer', 'lixo'));
});

test('admin cria vendedor; resposta não traz hash nem senha', async () => {
  const adm = await adminCookie();
  const r = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Ana', email: 'Ana@Exemplo.com', senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
  const txt = await r.text();
  assert.equal(r.status, 201);
  assert.doesNotMatch(txt, PROIBIDO);
  const dup = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Ana 2', email: 'ana@exemplo.com', senha: 'senha-forte-123' }, cookie: adm, headers: ADM }));
  assert.equal(dup.status, 422);
  const curta = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'Bia', email: 'bia@exemplo.com', senha: 'curta' }, cookie: adm, headers: ADM }));
  assert.equal(curta.status, 422);
  const lista = await equipe.GET(req('GET', '/api/admin/equipe?r=usuarios', { cookie: adm }));
  assert.doesNotMatch(await lista.text(), PROIBIDO);
});

test('sem sessão de admin não dá para criar vendedor nem ver auditoria', async () => {
  const r1 = await equipe.POST(req('POST', '/api/admin/equipe?r=usuarios', { body: { nome: 'X', email: 'x@exemplo.com', senha: 'senha-forte-123' }, headers: ADM }));
  assert.equal(r1.status, 401);
  const r2 = await equipe.GET(req('GET', '/api/admin/equipe?r=auditoria'));
  assert.equal(r2.status, 401);
});

test('vendedor entra, vê só os próprios dados, sem campos internos', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'carlos@exemplo.com');
  const r = await loginVendedor('CARLOS@exemplo.com');
  assert.equal(r.status, 200);
  const cookie = cookieOf(r);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);
  assert.match(r.headers.get('set-cookie'), /Path=\/api\/vendedor/);
  const me = await vSession.GET(req('GET', '/api/vendedor/session', { cookie }));
  const txt = await me.text();
  assert.equal(JSON.parse(txt).authed, true);
  assert.equal(JSON.parse(txt).user.email, 'carlos@exemplo.com');
  assert.doesNotMatch(txt, PROIBIDO);
});

test('vendedor não acessa nenhuma rota /api/admin', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'dani@exemplo.com');
  const cookie = cookieOf(await loginVendedor('dani@exemplo.com'));
  const valor = cookie.split('=')[1];
  // tanto com o cookie dele quanto tentando colocar o mesmo valor no nome do cookie do admin
  for (const c of [cookie, `capsbr_admin=${valor}`]) {
    for (const [fn, method, url] of [
      [aCatalog.GET, 'GET', '/api/admin/catalog'],
      [aCatalog.PUT, 'PUT', '/api/admin/catalog'],
      [aProps.GET, 'GET', '/api/admin/propostas'],
      [aProps.POST, 'POST', '/api/admin/propostas'],
      [aHist.GET, 'GET', '/api/admin/history'],
      [equipe.GET, 'GET', '/api/admin/equipe?r=usuarios'],
      [equipe.GET, 'GET', '/api/admin/equipe?r=auditoria'],
      [equipe.POST, 'POST', '/api/admin/equipe?r=usuarios'],
    ]) {
      const r = await fn(req(method, url, { cookie: c, headers: { ...ADM, ...VEN }, body: method === 'GET' ? undefined : {} }));
      assert.equal(r.status, 401, `${method} ${url} deveria negar o vendedor`);
    }
  }
});

test('cookie adulterado ou de admin não vale na área do vendedor', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'edu@exemplo.com');
  const cookie = cookieOf(await loginVendedor('edu@exemplo.com'));
  const [nome, valor] = cookie.split('=');
  const [sid, sig] = valor.split('.');
  const adulterados = [`${nome}=${sid}x.${sig}`, `${nome}=${sid}.${sig.slice(0, -2)}AA`, `${nome}=${sid}`, `capsbr_vend=${adm.split('=')[1]}`];
  for (const c of adulterados) {
    const r = await vSession.GET(req('GET', '/api/vendedor/session', { cookie: c }));
    assert.equal((await body(r)).authed, false, c);
  }
});

test('rotas que alteram dados exigem o cabeçalho próprio e a mesma origem', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'fabi@exemplo.com');
  const sem = await vSession.POST(req('POST', '/api/vendedor/session', { body: { email: 'fabi@exemplo.com', senha: 'senha-forte-123' } }));
  assert.equal(sem.status, 403);
  const outroSite = await vSession.POST(req('POST', '/api/vendedor/session', { body: { email: 'fabi@exemplo.com', senha: 'senha-forte-123' }, headers: { ...VEN, origin: 'https://site-malicioso.com' } }));
  assert.equal(outroSite.status, 403);
  const cookie = cookieOf(await loginVendedor('fabi@exemplo.com'));
  const troca = await vSession.PUT(req('PUT', '/api/vendedor/session', { cookie, body: { senhaAtual: 'senha-forte-123', novaSenha: 'outra-senha-456' } }));
  assert.equal(troca.status, 403);
});

test('5 senhas erradas bloqueiam o e-mail, mesmo com a senha certa depois', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'gabi@exemplo.com');
  for (let i = 0; i < 5; i++) assert.equal((await loginVendedor('gabi@exemplo.com', 'errada-errada')).status, 401);
  assert.equal((await loginVendedor('gabi@exemplo.com')).status, 429);
});

test('limite por IP: a 9ª tentativa em 10 minutos é recusada', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await loginVendedor(`ninguem${i}@exemplo.com`, 'qualquer-coisa', '10.9.9.9')).status, 401);
  assert.equal((await loginVendedor('ninguem9@exemplo.com', 'qualquer-coisa', '10.9.9.9')).status, 429);
});

test('desativar o vendedor corta o acesso na hora e impede novo login', async () => {
  const adm = await adminCookie();
  const u = await criarVendedor(adm, 'hugo@exemplo.com');
  const cookie = cookieOf(await loginVendedor('hugo@exemplo.com'));
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie })))).authed, true);
  const d = await equipe.PUT(req('PUT', `/api/admin/equipe?r=usuarios&id=${u.id}`, { body: { ativo: false }, cookie: adm, headers: ADM }));
  assert.equal(d.status, 200);
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie })))).authed, false);
  const troca = await vSession.PUT(req('PUT', '/api/vendedor/session', { cookie, headers: VEN, body: { senhaAtual: 'senha-forte-123', novaSenha: 'outra-senha-456' } }));
  assert.equal(troca.status, 401);
  assert.equal((await loginVendedor('hugo@exemplo.com')).status, 401);
  // reativado, volta a entrar
  await equipe.PUT(req('PUT', `/api/admin/equipe?r=usuarios&id=${u.id}`, { body: { ativo: true }, cookie: adm, headers: ADM }));
  assert.equal((await loginVendedor('hugo@exemplo.com')).status, 200);
});

test('redefinir a senha pelo admin encerra as sessões abertas', async () => {
  const adm = await adminCookie();
  const u = await criarVendedor(adm, 'iris@exemplo.com');
  const cookie = cookieOf(await loginVendedor('iris@exemplo.com'));
  await equipe.PUT(req('PUT', `/api/admin/equipe?r=usuarios&id=${u.id}`, { body: { senha: 'nova-senha-789' }, cookie: adm, headers: ADM }));
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie })))).authed, false);
  assert.equal((await loginVendedor('iris@exemplo.com', 'senha-forte-123')).status, 401);
  assert.equal((await loginVendedor('iris@exemplo.com', 'nova-senha-789')).status, 200);
});

test('vendedor troca a própria senha (precisa da atual) e sai', async () => {
  const adm = await adminCookie();
  await criarVendedor(adm, 'joao@exemplo.com');
  const cookie = cookieOf(await loginVendedor('joao@exemplo.com'));
  const errada = await vSession.PUT(req('PUT', '/api/vendedor/session', { cookie, headers: VEN, body: { senhaAtual: 'nao-e-essa-123', novaSenha: 'outra-senha-456' } }));
  assert.equal(errada.status, 401);
  const ok = await vSession.PUT(req('PUT', '/api/vendedor/session', { cookie, headers: VEN, body: { senhaAtual: 'senha-forte-123', novaSenha: 'outra-senha-456' } }));
  assert.equal(ok.status, 200);
  const novo = cookieOf(ok);
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie })))).authed, false, 'sessão antiga deveria cair');
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie: novo })))).authed, true);
  const sai = await vSession.DELETE(req('DELETE', '/api/vendedor/session', { cookie: novo, headers: VEN }));
  assert.equal(sai.status, 200);
  assert.equal((await body(await vSession.GET(req('GET', '/api/vendedor/session', { cookie: novo })))).authed, false);
});

test('auditoria registra as ações e não guarda senhas', async () => {
  const adm = await adminCookie();
  const u = await criarVendedor(adm, 'kaka@exemplo.com', 'senha-secreta-kaka');
  await loginVendedor('kaka@exemplo.com', 'senha-errada-kaka');
  await loginVendedor('kaka@exemplo.com', 'senha-secreta-kaka');
  await equipe.PUT(req('PUT', `/api/admin/equipe?r=usuarios&id=${u.id}`, { body: { ativo: false }, cookie: adm, headers: ADM }));
  const r = await equipe.GET(req('GET', '/api/admin/equipe?r=auditoria', { cookie: adm }));
  const txt = await r.text();
  assert.ok(!txt.includes('senha-secreta-kaka') && !txt.includes('senha-errada-kaka'));
  assert.doesNotMatch(txt, /scrypt\$|capsbr_vend=|capsbr_admin=/);
  const itens = JSON.parse(txt).itens.filter(e => e.alvo === u.id);
  const acoes = itens.map(e => `${e.acao}:${e.resultado}`);
  for (const a of ['usuario.criar:ok', 'vendedor.login:negado', 'vendedor.login:ok', 'usuario.desativar:ok']) assert.ok(acoes.includes(a), `faltou ${a}`);
  assert.ok(itens.every(e => e.ts && e.ator));
  const filtrado = await body(await equipe.GET(req('GET', '/api/admin/equipe?r=auditoria&q=desativar', { cookie: adm })));
  assert.ok(filtrado.itens.length >= 1 && filtrado.itens.every(e => e.acao.includes('desativar')));
});

test('sem VENDEDOR_SESSION_SECRET a área do vendedor fica fechada', async () => {
  const antes = process.env.VENDEDOR_SESSION_SECRET;
  process.env.VENDEDOR_SESSION_SECRET = 'curto';
  try {
    const r = await loginVendedor('carlos@exemplo.com');
    assert.equal(r.status, 503);
  } finally { process.env.VENDEDOR_SESSION_SECRET = antes; }
});
