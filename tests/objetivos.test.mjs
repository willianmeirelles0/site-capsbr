/* Entrega 2: objetivos das fórmulas (classificação, gravação e o que sai nas rotas públicas). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CAPSBR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'capsbr-objetivos-'));
for (const k of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'VERCEL']) delete process.env[k];

const obj = await import('../admin/objetivos.js');
const { normalizeProduct } = await import('../admin/validate.js');
const catalogApi = await import('../api/catalog.js');

test('limpa ids desconhecidos, repetidos e mantém a ordem (primeiro = principal)', () => {
  assert.deepEqual(obj.limparObjetivos(['sono', 'xyz', 'foco', 'sono']), ['sono', 'foco']);
  assert.deepEqual(obj.limparObjetivos(['foco', 'sono', 'energia', 'beleza', 'imunidade']).length, 4);
  assert.deepEqual(obj.limparObjetivos('sono'), []);
});

test('sem campo salvo vale o padrão; salvo (mesmo vazio) vale o salvo', () => {
  assert.deepEqual(obj.objetivosDe({ id: 'L-005' }), ['feminino', 'beleza']);
  assert.deepEqual(obj.objetivosDe({ id: 'L-005', objetivos: [] }), []);
  assert.deepEqual(obj.objetivosDe({ id: 'L-005', objetivos: ['antioxidante'] }), ['antioxidante']);
  assert.deepEqual(obj.objetivosDe({ id: 'X-999' }), []);
});

test('busca por palavra do cliente encontra o objetivo', () => {
  assert.deepEqual(obj.objetivosDaBusca('menopausa'), ['feminino']);
  assert.deepEqual(obj.objetivosDaBusca('Insônia'), ['sono']);
  assert.deepEqual(obj.objetivosDaBusca('fórmula para queda de cabelo'), ['beleza']);
  assert.deepEqual(obj.objetivosDaBusca('ab'), []);
});

test('normalizeProduct só grava objetivos quando vierem do Admin', () => {
  const base = { id: 'C-001', titulo: 'Teste', tipo: 'Cápsulas', categoria: 'X', tamanho: '60 cápsulas', descricao: 'd', volumes: { 300: [10, 9] } };
  assert.equal('objetivos' in normalizeProduct(base).product, false);
  assert.deepEqual(normalizeProduct({ ...base, objetivos: ['beleza', 'nada'] }).product.objetivos, ['beleza']);
});

test('catálogo público leva objetivos e a lista, sem nome de fornecedor', async () => {
  const r = await catalogApi.GET(new Request('http://x/api/catalog?format=json'));
  const j = await r.json();
  assert.equal(j.objetivos.length, obj.OBJETIVOS.length);
  assert.ok(j.products.every(p => Array.isArray(p.objetivos)));
  assert.ok(j.products.every(p => !p.fornecedor || !('nome' in p.fornecedor)));
  const js = await (await catalogApi.GET(new Request('http://x/api/catalog'))).text();
  assert.match(js, /window\.OBJETIVOS=\[/);
});
