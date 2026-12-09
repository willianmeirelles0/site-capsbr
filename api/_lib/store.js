/* Armazenamento do catálogo.
   Produção: Upstash Redis (integração da Vercel Marketplace) pela API REST, sem dependências.
   Local (sem variáveis): arquivo em .data/ para testar o painel. */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = 'capsbr:catalog', HIST = 'capsbr:history', HIST_MAX = 40;

export const storeKind = () => (URL_ && TOKEN ? 'redis' : (process.env.VERCEL ? 'none' : 'file'));

async function redis(...cmds) {
  const res = await fetch(URL_.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Redis HTTP ${res.status}`);
  const out = await res.json();
  const bad = out.find(r => r && r.error);
  if (bad) throw new Error(`Redis: ${bad.error}`);
  return out.map(r => r.result);
}

const DIR = process.env.CAPSBR_DATA_DIR || path.join(process.cwd(), '.data');
const FILE = path.join(DIR, 'catalog.json'), HFILE = path.join(DIR, 'history.json');
const PROP_FILE = path.join(DIR, 'propostas.json');
const PROP_KEY = id => `capsbr:proposta:${id}`, PROP_INDEX = 'capsbr:propostas:index';
const readJSON = async (f, fb) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return fb; } };
const writeJSON = async (f, v) => { await fs.mkdir(DIR, { recursive: true }); const tmp = f + '.tmp'; await fs.writeFile(tmp, JSON.stringify(v)); await fs.rename(tmp, f); };

/** documento atual: { catalog, meta: { rev, savedAt } } ou null */
export async function getCurrent() {
  const k = storeKind();
  if (k === 'redis') { const [v] = await redis(['GET', KEY]); return v ? JSON.parse(v) : null; }
  if (k === 'file') return readJSON(FILE, null);
  return null;
}

/** grava nova versão e guarda no histórico */
export async function saveCurrent(doc) {
  const k = storeKind();
  const json = JSON.stringify(doc);
  if (k === 'redis') { await redis(['SET', KEY, json], ['LPUSH', HIST, json], ['LTRIM', HIST, 0, HIST_MAX - 1]); return; }
  if (k === 'file') {
    const h = await readJSON(HFILE, []);
    h.unshift(doc); await writeJSON(HFILE, h.slice(0, HIST_MAX)); await writeJSON(FILE, doc); return;
  }
  throw new Error('NO_STORE');
}

/** limite de tentativas (login) compartilhado entre instâncias via Redis.
 *  INCR + EXPIRE NX: conta dentro da janela, define o TTL só na 1ª tentativa.
 *  Sem Redis configurado, retorna null e quem chamou usa um limite local. */
export async function rateLimitRedis(key, windowSeconds, max) {
  if (storeKind() !== 'redis') return null;
  const [count] = await redis(['INCR', key], ['EXPIRE', key, windowSeconds, 'NX']);
  return { count, allowed: count <= max };
}

/** zera o contador (ex.: após login correto) */
export async function rateLimitReset(key) {
  if (storeKind() !== 'redis') return;
  await redis(['DEL', key]);
}

/** histórico (mais recente primeiro) */
export async function getHistory() {
  const k = storeKind();
  if (k === 'redis') { const [list] = await redis(['LRANGE', HIST, 0, HIST_MAX - 1]); return (list || []).map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean); }
  if (k === 'file') return readJSON(HFILE, []);
  return [];
}

/* ---------- propostas: links fixos com uma seleção de fórmulas ----------
   Cada proposta é um documento próprio (capsbr:proposta:<id>), fora do
   catálogo publicado — editar uma proposta nunca mexe no catálogo, e
   publicar o catálogo nunca mexe nas propostas já enviadas. */
export async function getProposta(id) {
  const k = storeKind();
  if (k === 'redis') { const [v] = await redis(['GET', PROP_KEY(id)]); return v ? JSON.parse(v) : null; }
  if (k === 'file') { const all = await readJSON(PROP_FILE, {}); return all[id] || null; }
  return null;
}

export async function saveProposta(doc) {
  const k = storeKind();
  if (k === 'redis') { await redis(['SET', PROP_KEY(doc.id), JSON.stringify(doc)], ['SADD', PROP_INDEX, doc.id]); return; }
  if (k === 'file') { const all = await readJSON(PROP_FILE, {}); all[doc.id] = doc; await writeJSON(PROP_FILE, all); return; }
  throw new Error('NO_STORE');
}

export async function deleteProposta(id) {
  const k = storeKind();
  if (k === 'redis') { await redis(['DEL', PROP_KEY(id)], ['SREM', PROP_INDEX, id]); return; }
  if (k === 'file') { const all = await readJSON(PROP_FILE, {}); delete all[id]; await writeJSON(PROP_FILE, all); return; }
  throw new Error('NO_STORE');
}

/** lista de propostas (mais recente primeiro) */
export async function listPropostas() {
  const k = storeKind();
  let ids = [];
  if (k === 'redis') { const [members] = await redis(['SMEMBERS', PROP_INDEX]); ids = members || []; }
  else if (k === 'file') { ids = Object.keys(await readJSON(PROP_FILE, {})); }
  else return [];
  const docs = await Promise.all(ids.map(getProposta));
  return docs.filter(Boolean).sort((a, b) => (b.atualizadoEm || '').localeCompare(a.atualizadoEm || ''));
}

/* ---------- chave-valor genérico (usuários, sessões, auditoria) ----------
   Mesmas operações nos dois modos: Redis em produção, arquivo .data/kv.json
   em dev e nos testes. No modo arquivo, as escritas passam por uma fila para
   não se atropelarem dentro do mesmo processo. */
const KV_FILE = path.join(DIR, 'kv.json');
let kvQueue = Promise.resolve();
function fileKv(fn) {
  const run = kvQueue.then(async () => {
    const db = await readJSON(KV_FILE, { s: {}, set: {}, l: {} });
    const now = Date.now();
    for (const [k, v] of Object.entries(db.s)) if (v.exp && v.exp <= now) delete db.s[k];
    const out = await fn(db, now);
    await writeJSON(KV_FILE, db);
    return out;
  });
  kvQueue = run.catch(() => {});
  return run;
}
const needStore = () => { const k = storeKind(); if (k === 'none') throw new Error('NO_STORE'); return k; };

export async function kvGet(key) {
  if (needStore() === 'redis') return (await redis(['GET', key]))[0] ?? null;
  return fileKv(db => (db.s[key] ? db.s[key].v : null));
}

export async function kvSet(key, value, ttlSeconds = 0) {
  if (needStore() === 'redis') { await redis(ttlSeconds ? ['SET', key, value, 'EX', ttlSeconds] : ['SET', key, value]); return; }
  return fileKv((db, now) => { db.s[key] = { v: value, exp: ttlSeconds ? now + ttlSeconds * 1000 : 0 }; });
}

export async function kvDel(...keys) {
  if (!keys.length) return;
  if (needStore() === 'redis') { await redis(['DEL', ...keys]); return; }
  return fileKv(db => { for (const k of keys) { delete db.s[k]; delete db.set[k]; delete db.l[k]; } });
}

/** incrementa um contador; o prazo de expiração é definido só na criação */
export async function kvIncr(key, ttlSeconds) {
  if (needStore() === 'redis') { const [n] = await redis(['INCR', key], ['EXPIRE', key, ttlSeconds, 'NX']); return n; }
  return fileKv((db, now) => {
    const cur = db.s[key];
    const n = (cur ? Number(cur.v) : 0) + 1;
    db.s[key] = { v: String(n), exp: cur ? cur.exp : now + ttlSeconds * 1000 };
    return n;
  });
}

export async function kvSadd(key, member) {
  if (needStore() === 'redis') { await redis(['SADD', key, member]); return; }
  return fileKv(db => { const s = new Set(db.set[key] || []); s.add(member); db.set[key] = [...s]; });
}

export async function kvSrem(key, member) {
  if (needStore() === 'redis') { await redis(['SREM', key, member]); return; }
  return fileKv(db => { db.set[key] = (db.set[key] || []).filter(m => m !== member); });
}

export async function kvSmembers(key) {
  if (needStore() === 'redis') return (await redis(['SMEMBERS', key]))[0] || [];
  return fileKv(db => [...(db.set[key] || [])]);
}

/** insere no início da lista e mantém só os `max` mais recentes */
export async function kvLpush(key, value, max) {
  if (needStore() === 'redis') { await redis(['LPUSH', key, value], ['LTRIM', key, 0, max - 1]); return; }
  return fileKv(db => { db.l[key] = [value, ...(db.l[key] || [])].slice(0, max); });
}

export async function kvLrange(key, start, stop) {
  if (needStore() === 'redis') return (await redis(['LRANGE', key, start, stop]))[0] || [];
  return fileKv(db => (db.l[key] || []).slice(start, stop + 1));
}
