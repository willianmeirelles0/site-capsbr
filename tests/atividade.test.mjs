/* Entrega 3: aviso de abertura (proposta e pagamento) e feed de atividade. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-atividade-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];

const atv = await import('../api/_lib/atividade.js');
const store = await import('../api/_lib/store.js');
const pub = await import('../api/proposta.js');

const prop = (id, extra = {}) => ({ id, cliente: 'Cliente ' + id, mostrarPrecos: true, produtos: [{ id: 'C-001', titulo: 'X', tipo: 'Cápsulas', volumes: { 300: [10, 9] } }], criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString(), ...extra });
const abrir = (id, q = '&a=1') => pub.GET(new Request(`http://localhost/api/proposta?id=${id}${q}`));

test('proposta: a=1 conta, sem a=1 e com interno=1 não conta; sem IP guardado', async () => {
  await store.saveProposta(prop('propAAAA', { vendedorId: 'u1' }));
  assert.equal((await abrir('propAAAA', '')).status, 200);
  assert.equal(await atv.getAbertura('proposta', 'propAAAA'), null);
  assert.equal((await abrir('propAAAA', '&a=1&interno=1')).status, 200);
  assert.equal(await atv.getAbertura('proposta', 'propAAAA'), null);
  await abrir('propAAAA'); await abrir('propAAAA');
  const a = await atv.getAbertura('proposta', 'propAAAA');
  assert.equal(a.total, 2);
  assert.deepEqual(Object.keys(a).sort(), ['primeira', 'total', 'ultima']);
  const kv = fs.readFileSync(path.join(process.env.CAPSBR_DATA_DIR, 'kv.json'), 'utf8');
  assert.doesNotMatch(kv, /10\.\d+\.\d+\.\d+|user-agent|Mozilla/i);
});

test('proposta com link fechado (aguardando aprovação) não conta', async () => {
  await store.saveProposta(prop('propBBBB', { origem: 'vendedor', vendedorId: 'u1', aprovacao: { status: 'pendente' } }));
  assert.equal((await abrir('propBBBB')).status, 404);
  assert.equal(await atv.getAbertura('proposta', 'propBBBB'), null);
});

test('aviso no feed: um a cada 3 horas por link; a contagem segue', async () => {
  const t0 = new Date('2027-01-10T12:00:00Z');
  await atv.registrarAbertura({ tipo: 'pagamento', ref: 'cobX', vendaId: 'v9', vendedorId: 'u2' }, t0);
  await atv.registrarAbertura({ tipo: 'pagamento', ref: 'cobX', vendaId: 'v9', vendedorId: 'u2' }, new Date(+t0 + 3600e3));
  const r = await atv.registrarAbertura({ tipo: 'pagamento', ref: 'cobX', vendaId: 'v9', vendedorId: 'u2' }, new Date(+t0 + 4 * 3600e3));
  assert.equal(r.total, 3);
  const evs = (await atv.listarEventos({ vendedorId: 'u2' })).filter(e => e.ref === 'cobX');
  assert.equal(evs.length, 2);
  assert.deepEqual(evs.map(e => e.vez), [3, 1]);
});

test('feed: vendedor só vê os dele; nome do cliente vem da venda na hora (LGPD)', async () => {
  await atv.evento({ tipo: 'pagamento.confirmado', ref: 'cobY', vendaId: 'v1', vendedorId: 'u3' });
  await atv.evento({ tipo: 'proposta.aberta', ref: 'propZ', vendedorId: 'u4' });
  const vendas = { v1: { cliente: { nome: 'Loja Vida' } } };
  const resolver = { proposta: async id => (id === 'propZ' ? { cliente: 'Outra' } : null), venda: async id => vendas[id] || null, cobranca: async () => ({ descricao: 'Sinal de 50% do pedido', valor: 100 }) };
  const f = await atv.montarFeed({ quem: 'v:u3', vendedorId: 'u3', resolver });
  assert.equal(f.itens.length, 1);
  assert.equal(f.itens[0].cliente, 'Loja Vida');
  assert.equal(f.naoLidas, 1);
  const kv = fs.readFileSync(path.join(process.env.CAPSBR_DATA_DIR, 'kv.json'), 'utf8');
  assert.doesNotMatch(kv, /Loja Vida/);
  vendas.v1.cliente.nome = 'Cliente anonimizado';
  assert.equal((await atv.montarFeed({ quem: 'v:u3', vendedorId: 'u3', resolver })).itens[0].cliente, 'Cliente anonimizado');
  await atv.marcarLido('v:u3', f.itens[0].em);
  assert.equal((await atv.montarFeed({ quem: 'v:u3', vendedorId: 'u3', resolver })).naoLidas, 0);
  const adm = await atv.montarFeed({ quem: 'admin', resolver });
  assert.ok(adm.itens.length >= 3);
  assert.ok(adm.naoLidas >= 3);
});
