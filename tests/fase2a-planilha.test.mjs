/* Planilha do Google: leitura privada, sincronização manual e automática.
   O Google é simulado (fetch falso) e a chave da conta de serviço é gerada aqui. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-planilha-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];
process.env.ADMIN_PASSWORD = 'senha-do-admin-teste';
process.env.VENDEDOR_SESSION_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
delete process.env.CRON_SECRET;

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const EMAIL = 'painel@capsbr-teste.iam.gserviceaccount.com';
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });

const SHEET = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const google = { linhas: [], status: 200, chamadas: [], tokens: 0 };
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, opt = {}) => {
  url = String(url);
  google.chamadas.push(url);
  if (url === 'https://oauth2.googleapis.com/token') {
    const jwt = new URLSearchParams(opt.body.toString()).get('assertion');
    const [h, c, s] = jwt.split('.');
    const valido = crypto.verify('sha256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url'));
    const claim = JSON.parse(Buffer.from(c, 'base64url').toString());
    if (!valido || claim.iss !== EMAIL || !claim.scope.includes('spreadsheets.readonly')) return new Response('{}', { status: 400 });
    google.tokens++;
    return Response.json({ access_token: 'tok-123', expires_in: 3600 });
  }
  if (url.startsWith(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET}`)) {
    if ((opt.headers || {}).authorization !== 'Bearer tok-123') return new Response('{}', { status: 401 });
    if (google.status !== 200) return new Response('{}', { status: google.status });
    if (url.includes('/values/')) return Response.json({ values: google.linhas });
    return Response.json({ properties: { title: 'Custos CapsBR' }, sheets: [{ properties: { sheetId: 0, title: 'Custos', index: 0 } }, { properties: { sheetId: 77, title: 'Rascunho', index: 1 } }] });
  }
  return fetchReal(url, opt);
};

const aSession = await import('../api/admin/session.js');
const aCom = await import('../api/admin/comercial.js');
const pl = await import('../api/_lib/planilha.js');
const com = await import('../api/_lib/comercial.js');
const { listAudit } = await import('../api/_lib/audit.js');

let ipSeq = 0;
function req(method, url, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'x-forwarded-for': `10.2.0.${++ipSeq}`, ...headers });
  if (cookie) h.set('cookie', cookie);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request('http://localhost' + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const ADM = { 'x-capsbr-admin': '1' };
let adm;
const send = (method, r, body) => aCom[method](req(method, `/api/admin/comercial?r=${r}`, { body, cookie: adm, headers: ADM }));

const BASE = [
  ['Código', 'Fornecedor', 'Quantidade', 'Custo'],
  ['C-002', 'CapsExpress', 100, 15], ['C-002', 'CapsExpress', 300, 12], ['C-002', 'CapsExpress', 500, 11], ['C-002', 'CapsExpress', 1000, 10],
  ['C-004', 'CapsExpress', 100, 15], ['C-004', 'CapsExpress', 300, 12], ['C-004', 'CapsExpress', 500, 11], ['C-004', 'CapsExpress', 1000, 10],
  ['C-006', 'Alphafitus', 500, 22.5], ['C-006', 'Alphafitus', 1000, '21,9'], ['C-006', 'Alphafitus', 3000, 'R$ 20,90'],
  ['C-007', 'CapsExpress', 500, 16], ['C-007', 'CapsExpress', 1000, 12.75], ['C-007', 'CapsExpress', 3000, 9.4],
];

test('link da planilha e leitura de linhas', () => {
  assert.deepEqual(pl.extrairPlanilha(`https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=77`), { sheetId: SHEET, gid: '77' });
  assert.deepEqual(pl.extrairPlanilha(`https://docs.google.com/spreadsheets/d/${SHEET}/edit`), { sheetId: SHEET, gid: null });
  assert.equal(pl.extrairPlanilha('https://exemplo.com/planilha'), null);
  const { ok, erros } = pl.lerLinhas([...BASE, [], ['X', 'CapsExpress', 100, 1], ['C-009', 'Fulano', 100, 1], ['C-009', '', 100, 0]]);
  assert.equal(ok.length, 14);
  assert.deepEqual(ok.find(l => l.codigo === 'C-006' && l.quantidade === 3000), { codigo: 'C-006', fornecedor: 'alphafitus', quantidade: 3000, custo: 20.9 });
  assert.equal(ok.find(l => l.codigo === 'C-006' && l.quantidade === 1000).custo, 21.9);
  assert.deepEqual(erros.map(e => e.linha), [17, 18, 19]);
});

test('ligar a planilha, ver a prévia e aplicar, mantendo os ajustes do Admin', async () => {
  const r = await aSession.POST(req('POST', '/api/admin/session', { body: { password: process.env.ADMIN_PASSWORD }, headers: ADM }));
  adm = (r.headers.get('set-cookie') || '').split(';')[0];

  // situação anterior: custos antigos + ajustes do Admin
  await com.saveCustos({ 'C-002': { fornecedor: 'capsexpress', faixas: { 100: 14, 300: 12, 500: 11, 1000: 10, 2000: 9 }, comissaoPct: 4, descontoMaxPct: 2, bloqueado: true } });

  let info = await (await aCom.GET(req('GET', '/api/admin/comercial?r=planilha', { cookie: adm }))).json();
  assert.equal(info.ligada, false);
  assert.equal(info.googleConfigurado, true);
  assert.equal(info.email, EMAIL);
  assert.ok(!JSON.stringify(info).includes('PRIVATE KEY'));

  assert.equal((await send('PUT', 'planilha', { url: 'qualquer coisa' })).status, 422);
  info = await (await send('PUT', 'planilha', { url: `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=0`, auto: true })).json();
  assert.equal(info.ligada, true);

  google.linhas = BASE;
  const prev = await (await send('POST', 'sincronizar', { aplicar: false })).json();
  assert.equal(prev.aplicado, false);
  assert.equal(prev.aba, 'Custos');
  assert.deepEqual([prev.resumo.alteradas, prev.resumo.novas, prev.resumo.removidas], [1, 10, 1]);
  assert.deepEqual(prev.mudancas.find(m => m.codigo === 'C-002' && m.quantidade === 100), { codigo: 'C-002', quantidade: 100, antes: 14, depois: 15 });
  assert.equal((await com.getCustos()).itens['C-002'].faixas[100], 14, 'prévia não grava');

  const ap = await send('POST', 'sincronizar', { aplicar: true });
  assert.equal(ap.status, 200);
  const custos = (await com.getCustos()).itens;
  assert.deepEqual(custos['C-002'].faixas, { 100: 15, 300: 12, 500: 11, 1000: 10 });
  assert.equal(custos['C-002'].comissaoPct, 4);
  assert.equal(custos['C-002'].descontoMaxPct, 2);
  assert.equal(custos['C-002'].bloqueado, true);
  assert.equal(custos['C-006'].fornecedor, 'alphafitus');
  assert.equal(custos['C-007'].faixas[1000], 12.75);
  const pan = await ap.json();
  assert.equal(pan.planilha.ultima.resultado, 'ok');
  assert.equal(pan.planilha.ultima.origem, 'manual');
});

test('com a planilha ligada, o Admin não muda custo nem fornecedor, só os ajustes', async () => {
  const itens = JSON.parse(JSON.stringify((await com.getCustos()).itens));
  itens['C-002'].faixas[100] = 1; itens['C-002'].fornecedor = 'haga7'; itens['C-002'].comissaoPct = 3; itens['C-002'].bloqueado = false;
  assert.equal((await send('PUT', 'custos', { itens })).status, 200);
  const c = (await com.getCustos()).itens['C-002'];
  assert.equal(c.faixas[100], 15);
  assert.equal(c.fornecedor, 'capsexpress');
  assert.equal(c.comissaoPct, 3);
  assert.equal(c.bloqueado, false);
  const imp = await send('POST', 'importar', { csv: 'C-002;CapsExpress;100;1' });
  assert.equal(imp.status, 409);
});

test('sem acesso à planilha: mensagem com o e-mail para compartilhar', async () => {
  google.status = 403;
  const r = await send('POST', 'sincronizar', { aplicar: false });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /painel@capsbr-teste/);
  google.status = 200;
});

test('sincronização automática: exige CRON_SECRET, aplica e trava planilha quebrada', async () => {
  const cron = auth => aCom.GET(req('GET', '/api/admin/comercial?r=cron', { headers: auth ? { authorization: auth } : {} }));
  assert.equal((await cron('Bearer x')).status, 503);
  process.env.CRON_SECRET = 'segredo-do-cron-de-teste-123456';
  assert.equal((await cron()).status, 401);
  assert.equal((await cron('Bearer errado')).status, 401);

  google.linhas = BASE.map(l => (l[0] === 'C-004' && l[2] === 100 ? ['C-004', 'CapsExpress', 100, 16] : l));
  let r = await cron('Bearer segredo-do-cron-de-teste-123456');
  assert.equal(r.status, 200);
  let j = await r.json();
  assert.equal(j.aplicado, true);
  assert.equal((await com.getCustos()).itens['C-004'].faixas[100], 16);

  // planilha apagada pela metade: não aplica
  google.linhas = BASE.slice(0, 5);
  j = await (await cron('Bearer segredo-do-cron-de-teste-123456')).json();
  assert.equal(j.aplicado, false);
  assert.equal(Object.keys((await com.getCustos()).itens['C-004'].faixas).length, 4);
  const info = await (await aCom.GET(req('GET', '/api/admin/comercial?r=planilha', { cookie: adm }))).json();
  assert.equal(info.ultima.resultado, 'bloqueada');
  assert.match(info.ultima.erro, /removeria/);

  // automática desligada: não faz nada
  await send('PUT', 'planilha', { url: `https://docs.google.com/spreadsheets/d/${SHEET}/edit`, auto: false });
  const antes = google.tokens;
  j = await (await cron('Bearer segredo-do-cron-de-teste-123456')).json();
  assert.match(j.feito, /nada/);
  assert.equal(google.tokens, antes);
});

test('log de auditoria registra a sincronização sem valores de custo', async () => {
  const { itens } = await listAudit({ limit: 200 });
  const sync = itens.filter(e => e.acao === 'custos.sincronizar');
  assert.ok(sync.length >= 3);
  for (const e of sync) assert.ok(!/12[.,]75|22[.,]5|R\$/.test(JSON.stringify(e)), JSON.stringify(e));
  assert.ok(itens.some(e => e.acao === 'planilha.ligar'));
});

test('desligar a planilha volta a liberar a edição', async () => {
  const info = await (await send('PUT', 'planilha', { url: '' })).json();
  assert.equal(info.ligada, false);
  assert.equal((await send('POST', 'importar', { csv: 'C-002;CapsExpress;100;14' })).status, 200);
  assert.equal((await com.getCustos()).itens['C-002'].faixas[100], 14);
});
