/* Tiny ERP (Olist ERP), API v3.

   Ligação por OAuth 2 com um aplicativo privado criado na conta da CapsBR.
   - TINY_CLIENT_ID e TINY_CLIENT_SECRET vêm das variáveis de ambiente.
   - O Admin clica em "Conectar", faz login no Tiny e autoriza. O Tiny volta para
     /admin/tiny-retorno.html com um código de uso único, trocado aqui pelos tokens.
   - O token de acesso dura 4 horas e o de renovação, 1 dia. Os dois ficam no banco
     criptografados (AES-256-GCM, chave derivada do TINY_CLIENT_SECRET) e nunca vão
     para o log nem para o navegador. O cron renova duas vezes por dia.
   - Custos e fornecedores nunca vão para o Tiny.

   Documentação: https://api-docs.erp.olist.com/documentacao/comecando/autenticacao */
import crypto from 'node:crypto';
import { kvGet, kvSet, kvDel } from './store.js';

export const AUTH_URL = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect';
export const API_URL = 'https://api.tiny.com.br/public-api/v3';
const CFG_KEY = 'capsbr:tiny:cfg';
const TOKEN_KEY = 'capsbr:tiny:token';
const PRODUTOS_KEY = 'capsbr:tiny:produtos';
const STATE_KEY = s => `capsbr:tiny:state:${s}`;
const TIMEOUT = 8000; // as funções da Vercel têm prazo curto
export const LOTE_PRODUTOS = 5;

const clientId = () => String(process.env.TINY_CLIENT_ID || '').trim();
const clientSecret = () => String(process.env.TINY_CLIENT_SECRET || '').trim();
export const tinyConfigurado = () => clientId().length >= 4 && clientSecret().length >= 8;

export class ErroTiny extends Error {
  constructor(message, { status = 502, codigo = '' } = {}) { super(message); this.status = status; this.codigo = codigo; }
}

/** endereço de retorno cadastrado no aplicativo do Tiny (tem que ser idêntico) */
export function redirectUri(req) {
  const s = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  const base = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s) ? s : (req ? new URL(req.url).origin : 'https://www.capsbr.com.br');
  return `${base}/admin/tiny-retorno.html`;
}

/* ---------- configuração (dados fiscais padrão dos produtos) ---------- */
export const CFG_PADRAO = { ncm: '2106.90.30', origem: 0, unidade: 'UN' };
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
export async function getCfgTiny() { return { ...CFG_PADRAO, ...(parseJSON(await kvGet(CFG_KEY)) || {}) }; }
async function saveCfgTiny(cfg) { await kvSet(CFG_KEY, JSON.stringify(cfg)); }
/** NCM com 8 dígitos, no formato 0000.00.00 */
export function normalizarNcm(s) {
  const d = String(s || '').replace(/\D/g, '');
  return d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : '';
}
export async function salvarFiscal({ ncm, origem, unidade } = {}) {
  const cfg = await getCfgTiny();
  const n = normalizarNcm(ncm);
  if (!n) return { error: 'NCM inválido: informe os 8 dígitos (ex.: 2106.90.30).' };
  const o = Number(origem);
  if (!Number.isInteger(o) || o < 0 || o > 8) return { error: 'Origem inválida: use um número de 0 a 8 (0 é nacional).' };
  const u = String(unidade || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!u) return { error: 'Informe a unidade (ex.: UN).' };
  const novo = { ...cfg, ncm: n, origem: o, unidade: u };
  await saveCfgTiny(novo);
  return { cfg: novo };
}

/* ---------- tokens criptografados ---------- */
const chave = () => crypto.createHash('sha256').update(`capsbr-tiny-token:${clientSecret()}`).digest();
function cifrar(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chave(), iv);
  const dados = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), dados]).toString('base64');
}
function decifrar(s) {
  try {
    const b = Buffer.from(String(s || ''), 'base64');
    if (b.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', chave(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; } // chave trocada ou dado corrompido: precisa reconectar
}
async function getToken() { return decifrar(await kvGet(TOKEN_KEY)); }
async function saveToken(t) { await kvSet(TOKEN_KEY, cifrar(t)); }

function tokenDe(resp, agora = Date.now()) {
  if (!resp || !resp.access_token || !resp.refresh_token) throw new ErroTiny('O Tiny não devolveu os tokens de acesso.');
  return {
    access: String(resp.access_token),
    accessExp: agora + Math.max(60, Number(resp.expires_in) || 14400) * 1000,
    refresh: String(resp.refresh_token),
    refreshExp: agora + Math.max(60, Number(resp.refresh_expires_in) || 86400) * 1000,
  };
}

async function pedirToken(params) {
  const body = new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), ...params });
  let r;
  try {
    r = await fetch(`${AUTH_URL}/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch { throw new ErroTiny('Não foi possível falar com o login do Tiny. Tente de novo em instantes.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const invalido = data.error === 'invalid_grant';
    throw new ErroTiny(invalido ? 'A autorização do Tiny venceu ou foi revogada. Clique em Reconectar.' : `O login do Tiny recusou o pedido (HTTP ${r.status}).`, { status: invalido ? 409 : 502, codigo: invalido ? 'reconectar' : 'auth' });
  }
  return data;
}

/* ---------- conectar ---------- */
/** inicia a autorização: devolve o endereço do login do Tiny (o state vale 10 minutos, uso único) */
export async function iniciarConexao(req) {
  if (!tinyConfigurado()) throw new ErroTiny('Configure TINY_CLIENT_ID e TINY_CLIENT_SECRET na Vercel.', { status: 503 });
  const state = crypto.randomBytes(18).toString('base64url');
  await kvSet(STATE_KEY(state), '1', 600);
  const q = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri(req), scope: 'openid', response_type: 'code', state });
  return `${AUTH_URL}/auth?${q}`;
}

/** volta do Tiny: confere o state, troca o código pelos tokens e lê os dados da conta */
export async function concluirConexao(req, { code, state }) {
  if (!tinyConfigurado()) throw new ErroTiny('Configure TINY_CLIENT_ID e TINY_CLIENT_SECRET na Vercel.', { status: 503 });
  const s = String(state || '');
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(s) || !(await kvGet(STATE_KEY(s)))) throw new ErroTiny('Este retorno do Tiny venceu ou já foi usado. Clique em Conectar de novo.', { status: 400 });
  await kvDel(STATE_KEY(s));
  const c = String(code || '');
  if (!c || c.length > 4096) throw new ErroTiny('O Tiny não enviou o código de autorização.', { status: 400 });
  await saveToken(tokenDe(await pedirToken({ grant_type: 'authorization_code', redirect_uri: redirectUri(req), code: c })));
  const conta = await lerConta().catch(() => null);
  const cfg = await getCfgTiny();
  const agora = new Date().toISOString();
  await saveCfgTiny({ ...cfg, conectadoEm: agora, renovadoEm: agora, conta, erro: '' });
  return { conta };
}

export async function desconectar() {
  await kvDel(TOKEN_KEY);
  const cfg = await getCfgTiny();
  delete cfg.conectadoEm; delete cfg.renovadoEm; delete cfg.conta; delete cfg.erro;
  await saveCfgTiny(cfg);
}

/** renova o token de acesso (usado antes de vencer e pelo cron) */
export async function renovar({ forcar = false } = {}) {
  const t = await getToken();
  if (!t) throw new ErroTiny('O Tiny não está conectado.', { status: 409, codigo: 'reconectar' });
  if (!forcar && t.accessExp - Date.now() > 5 * 60 * 1000) return t;
  try {
    const novo = tokenDe(await pedirToken({ grant_type: 'refresh_token', refresh_token: t.refresh }));
    await saveToken(novo);
    const cfg = await getCfgTiny();
    await saveCfgTiny({ ...cfg, renovadoEm: new Date().toISOString(), erro: '' });
    return novo;
  } catch (err) {
    // outra chamada pode ter renovado ao mesmo tempo: usa o token mais novo, se houver
    const atual = await getToken();
    if (atual && atual.refresh !== t.refresh && atual.accessExp - Date.now() > 60 * 1000) return atual;
    if (err.codigo === 'reconectar') { const cfg = await getCfgTiny(); await saveCfgTiny({ ...cfg, erro: err.message }); }
    throw err;
  }
}

/* ---------- chamadas à API ---------- */
function mensagemErro(data, status) {
  const det = data && Array.isArray(data.detalhes) ? data.detalhes.map(d => [d.campo, d.mensagem].filter(Boolean).join(': ')).filter(Boolean) : [];
  const base = (data && (data.mensagem || data.message)) || `HTTP ${status}`;
  return det.length ? `${base} (${det.slice(0, 3).join('; ')})` : base;
}
/** chamada autenticada; renova o token e repete uma vez se o Tiny responder 401 */
export async function tinyApi(method, path, body, { tentativa = 0 } = {}) {
  const t = await renovar();
  let r;
  try {
    r = await fetch(`${API_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${t.access}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch { throw new ErroTiny('O Tiny não respondeu. Tente de novo em instantes.', { status: 504, codigo: 'sem_resposta' }); }
  if (r.status === 401 && tentativa === 0) { await renovar({ forcar: true }); return tinyApi(method, path, body, { tentativa: 1 }); }
  const texto = await r.text();
  const data = texto ? parseJSON(texto) : {};
  if (r.status === 429) {
    const seg = Number(r.headers.get('x-ratelimit-reset')) || 60;
    throw new ErroTiny(`Limite de chamadas do Tiny atingido. Aguarde ${seg} segundos.`, { status: 429, codigo: 'limite' });
  }
  if (!r.ok) throw new ErroTiny(`Tiny: ${mensagemErro(data, r.status)}`, { status: r.status >= 500 ? 502 : 422, codigo: `http${r.status}` });
  return data || {};
}

async function lerConta() {
  const i = await tinyApi('GET', '/info');
  return { razaoSocial: i.razaoSocial || '', fantasia: i.fantasia || '' };
}
/** botão "Testar conexão" */
export async function testarConexao() {
  const conta = await lerConta();
  const cfg = await getCfgTiny();
  await saveCfgTiny({ ...cfg, conta, erro: '' });
  return { conta };
}

/** há uma ligação válida (sem chamar o Tiny) */
export async function estaConectado() {
  if (!tinyConfigurado()) return false;
  const t = await getToken();
  return !!t && t.refreshExp > Date.now();
}
/** o resultado de uma chamada que falhou é incerto (o Tiny pode ter feito a operação) */
export const incerto = err => err instanceof ErroTiny && (err.codigo === 'sem_resposta' || /^http5/.test(err.codigo || ''));

/** situação para o card do Admin (nunca inclui tokens) */
export async function statusTiny(req) {
  const [cfg, t] = await Promise.all([getCfgTiny(), getToken()]);
  const conectado = !!t && t.refreshExp > Date.now();
  return {
    configurado: tinyConfigurado(), redirectUri: redirectUri(req), conectado,
    expirou: !!t && !conectado,
    conta: cfg.conta || null, conectadoEm: cfg.conectadoEm || null, renovadoEm: cfg.renovadoEm || null,
    renovacaoVenceEm: t ? new Date(t.refreshExp).toISOString() : null, erro: cfg.erro || '',
    fiscal: { ncm: cfg.ncm, origem: cfg.origem, unidade: cfg.unidade },
  };
}

/* ---------- produtos ---------- */
const round2 = n => Math.round(Number(n) * 100) / 100;
/** preço de lista: o preço por unidade da menor faixa do catálogo */
export function precoLista(p) {
  const qs = Object.keys(p.volumes || {}).map(Number).filter(q => q > 0).sort((a, b) => a - b);
  const v = qs.length ? p.volumes[qs[0]] : null;
  const preco = Array.isArray(v) ? Number(v[0]) : Number(v);
  return Number.isFinite(preco) && preco > 0 ? round2(preco) : 0;
}
export const descricaoProduto = p => [p.titulo, p.tamanho ? `(${p.tamanho})` : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 120);
/** o que vai para o Tiny: código, nome, unidade, dados fiscais e preço de lista. Nada de custo ou fornecedor. */
export function produtoParaTiny(p, cfg, pesos) {
  const out = {
    sku: String(p.id), descricao: descricaoProduto(p), tipo: 'S',
    unidade: cfg.unidade || 'UN', ncm: cfg.ncm, origem: Number(cfg.origem) || 0,
    precos: { preco: precoLista(p) },
  };
  // pesos já preenchidos vão junto no cadastro (em kg, como o Tiny guarda)
  const pr = pesos && pesos.produtos[p.id], bruto = pesos ? pesoBruto(pr, pesos.embalagens) : null;
  if (pr && pr.liquidoG > 0 && bruto) out.dimensoes = { pesoLiquido: Math.round(pr.liquidoG) / 1000, pesoBruto: Math.round(bruto) / 1000 };
  return out;
}

export async function getMapaProdutos() { return parseJSON(await kvGet(PRODUTOS_KEY)) || {}; }
export async function saveMapaProdutos(m) { await kvSet(PRODUTOS_KEY, JSON.stringify(m)); }

/** todos os produtos do Tiny, por código (sku) */
export async function listarProdutosTiny() {
  const mapa = {};
  for (let offset = 0, pag = 0; pag < 50; pag++, offset += 100) {
    const r = await tinyApi('GET', `/produtos?limit=100&offset=${offset}`);
    const itens = Array.isArray(r.itens) ? r.itens : [];
    for (const it of itens) if (it && it.sku) mapa[String(it.sku).trim().toUpperCase()] = { id: it.id, situacao: it.situacao || '', descricao: it.descricao || '' };
    const total = r.paginacao && Number(r.paginacao.total);
    if (!itens.length || itens.length < 100 || (total && offset + itens.length >= total)) break;
  }
  return mapa;
}

/** compara o catálogo com o Tiny: o que já existe e o que falta cadastrar */
export async function previaProdutos(catalog) {
  const [doTiny, cfg] = await Promise.all([listarProdutosTiny(), getCfgTiny()]);
  const mapa = await getMapaProdutos();
  for (const [sku, v] of Object.entries(doTiny)) mapa[sku] = v.id;
  await saveMapaProdutos(mapa);
  const itens = catalog.products.filter(p => p.ativo !== false).map(p => {
    const t = doTiny[String(p.id).toUpperCase()];
    const env = produtoParaTiny(p, cfg);
    return {
      codigo: p.id, descricao: env.descricao, preco: env.precos.preco, tipo: p.tipo,
      situacao: t ? (t.situacao === 'E' ? 'excluido' : t.situacao === 'I' ? 'inativo' : 'existe') : 'falta',
      idTiny: t ? t.id : null,
    };
  });
  return { itens, fiscal: { ncm: cfg.ncm, origem: cfg.origem, unidade: cfg.unidade }, noTiny: Object.keys(doTiny).length, lote: LOTE_PRODUTOS };
}

/** cadastra até LOTE_PRODUTOS produtos por chamada (a tela repete até acabar) */
export async function cadastrarProdutos(catalog, codigos) {
  const [cfg, pesos] = await Promise.all([getCfgTiny(), getPesos()]);
  const lista = [...new Set((Array.isArray(codigos) ? codigos : []).map(c => String(c || '').trim().toUpperCase()))].filter(Boolean).slice(0, LOTE_PRODUTOS);
  if (!lista.length) return { resultados: [] };
  const mapa = await getMapaProdutos();
  const resultados = [];
  for (const codigo of lista) {
    const p = catalog.products.find(x => String(x.id).toUpperCase() === codigo);
    if (!p) { resultados.push({ codigo, ok: false, erro: 'Código fora do catálogo.' }); continue; }
    if (mapa[codigo]) { resultados.push({ codigo, ok: true, id: mapa[codigo], jaExistia: true }); continue; }
    const env = produtoParaTiny(p, cfg, pesos);
    if (!(env.precos.preco > 0)) { resultados.push({ codigo, ok: false, erro: 'Produto sem preço no catálogo.' }); continue; }
    try {
      // confere antes de criar, para nunca duplicar
      const achado = await tinyApi('GET', `/produtos?codigo=${encodeURIComponent(codigo)}&limit=5`);
      const ja = (achado.itens || []).find(it => String(it.sku || '').toUpperCase() === codigo);
      if (ja) { mapa[codigo] = ja.id; resultados.push({ codigo, ok: true, id: ja.id, jaExistia: true }); continue; }
      const criado = await tinyApi('POST', '/produtos', env);
      mapa[codigo] = criado.id;
      if (env.dimensoes) pesos.enviados[p.id] = { assinatura: assinatura(pesos.produtos[p.id].liquidoG, pesoBruto(pesos.produtos[p.id], pesos.embalagens)), em: new Date().toISOString() };
      resultados.push({ codigo, ok: true, id: criado.id });
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      resultados.push({ codigo, ok: false, erro: err.message });
      if (err.codigo === 'limite' || err.codigo === 'reconectar') break; // para o lote; a tela espera ou pede reconexão
    }
  }
  await saveMapaProdutos(mapa);
  if (Object.keys(pesos.enviados).length) await savePesos(pesos);
  return { resultados };
}

/* ---------- pesos para a nota fiscal ----------
   Por unidade, em gramas no painel (o Tiny guarda em kg). Bruto = líquido + embalagem vazia.
   Ficam só no painel: não aparecem no site nem para o vendedor. */
const PESOS_KEY = 'capsbr:tiny:pesos';
const MAX_EMB = 60;
const num = v => { const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const gramas = (v, max) => { if (v === null || v === undefined || v === '') return null; const n = num(v); return n > 0 && n <= max ? Math.round(n * 10) / 10 : NaN; };
const tamanhoBase = t => String(t || '').replace(/^\s*pó\s*·\s*/i, '').replace(/\s+/g, ' ').trim();
/** nome sugerido da embalagem pelo tamanho da fórmula */
export function embalagemSugerida(p) {
  const t = tamanhoBase(p.tamanho);
  if (!t) return 'Embalagem padrão';
  if (/sach/i.test(t)) return `Caixa ${t}`;
  if (/ml\b/i.test(t)) return `Frasco ${t}`;
  return `Pote ${t}`;
}
/** peso líquido que sai do próprio tamanho (pós e sachês em gramas) */
export function liquidoDoTamanho(p) {
  const t = tamanhoBase(p.tamanho).toLowerCase();
  let m = t.match(/^(\d+)\s*sach[êe]s?\s*de\s*([\d.,]+)\s*g$/);
  if (m) return Math.round(Number(m[1]) * num(m[2]) * 10) / 10;
  m = t.match(/^([\d.,]+)\s*(kg|g)$/);
  if (m) { const n = num(m[1]) * (m[2] === 'kg' ? 1000 : 1); return n > 0 ? Math.round(n * 10) / 10 : null; }
  return null;
}
const slugEmb = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'emb';

export async function getPesos() {
  const d = parseJSON(await kvGet(PESOS_KEY)) || {};
  return { embalagens: Array.isArray(d.embalagens) ? d.embalagens : [], produtos: d.produtos && typeof d.produtos === 'object' ? d.produtos : {}, enviados: d.enviados && typeof d.enviados === 'object' ? d.enviados : {} };
}
async function savePesos(d) { await kvSet(PESOS_KEY, JSON.stringify(d)); }

/** primeira vez: uma embalagem por tamanho, já ligada às fórmulas (sem peso; o Admin pesa e preenche) */
function semear(d, catalog) {
  if (d.embalagens.length) return d;
  const usados = new Set();
  for (const p of catalog.products.filter(x => x.ativo !== false)) {
    const nome = embalagemSugerida(p);
    let id = slugEmb(nome);
    if (!usados.has(id)) { usados.add(id); d.embalagens.push({ id, nome, pesoG: null }); }
    if (!d.produtos[p.id]) d.produtos[p.id] = { liquidoG: null, embalagem: id };
    else if (!d.produtos[p.id].embalagem) d.produtos[p.id].embalagem = id;
  }
  return d;
}
export function pesoBruto(prod, embs) {
  if (!prod || !(prod.liquidoG > 0)) return null;
  const e = embs.find(x => x.id === prod.embalagem);
  return e && e.pesoG > 0 ? Math.round((prod.liquidoG + e.pesoG) * 10) / 10 : null;
}
const assinatura = (liq, bruto) => `${liq}|${bruto}`;

/** tela de pesos: embalagens e uma linha por fórmula ativa */
export async function verPesos(catalog) {
  const d = semear(await getPesos(), catalog);
  const mapa = await getMapaProdutos();
  const itens = catalog.products.filter(p => p.ativo !== false).map(p => {
    const pr = d.produtos[p.id] || { liquidoG: null, embalagem: '' };
    const bruto = pesoBruto(pr, d.embalagens);
    const env = d.enviados[p.id];
    return {
      codigo: p.id, descricao: descricaoProduto(p), tamanho: p.tamanho || '', tipo: p.tipo,
      liquidoG: pr.liquidoG ?? null, embalagem: pr.embalagem || '', brutoG: bruto, sugeridoG: liquidoDoTamanho(p),
      noTiny: !!mapa[String(p.id).toUpperCase()],
      tiny: !env ? 'nao' : env.assinatura === assinatura(pr.liquidoG, bruto) ? 'ok' : 'desatualizado',
      enviadoEm: env ? env.em : null,
    };
  });
  const uso = {};
  for (const i of itens) if (i.embalagem) uso[i.embalagem] = (uso[i.embalagem] || 0) + 1;
  return { embalagens: d.embalagens.map(e => ({ ...e, usos: uso[e.id] || 0 })), itens, lote: LOTE_PRODUTOS };
}

/** salva embalagens e pesos líquidos; devolve a tela atualizada */
export async function salvarPesos(catalog, body = {}) {
  const d = semear(await getPesos(), catalog);
  if (Array.isArray(body.embalagens)) {
    if (body.embalagens.length > MAX_EMB) throw new ErroTiny(`No máximo ${MAX_EMB} embalagens.`, { status: 422 });
    const out = [], ids = new Set();
    for (const e of body.embalagens) {
      const nome = String((e && e.nome) || '').replace(/\s+/g, ' ').trim().slice(0, 50);
      if (!nome) throw new ErroTiny('Toda embalagem precisa de um nome.', { status: 422 });
      const pesoG = gramas(e.pesoG, 5000);
      if (Number.isNaN(pesoG)) throw new ErroTiny(`Peso inválido na embalagem "${nome}" (gramas, até 5 kg).`, { status: 422 });
      let id = String(e.id || '').trim().slice(0, 50) || slugEmb(nome);
      while (ids.has(id)) id = `${id}-2`;
      ids.add(id); out.push({ id, nome, pesoG });
    }
    d.embalagens = out;
  }
  const embIds = new Set(d.embalagens.map(e => e.id));
  const ativos = new Map(catalog.products.filter(p => p.ativo !== false).map(p => [String(p.id).toUpperCase(), p.id]));
  if (body.produtos && typeof body.produtos === 'object') {
    for (const [cod, v] of Object.entries(body.produtos)) {
      const id = ativos.get(String(cod).trim().toUpperCase());
      if (!id || !v || typeof v !== 'object') continue;
      const atual = d.produtos[id] || { liquidoG: null, embalagem: '' };
      if ('liquidoG' in v) {
        const g = gramas(v.liquidoG, 50000);
        if (Number.isNaN(g)) throw new ErroTiny(`Peso líquido inválido em ${id} (gramas, até 50 kg).`, { status: 422 });
        atual.liquidoG = g;
      }
      if ('embalagem' in v) atual.embalagem = embIds.has(String(v.embalagem)) ? String(v.embalagem) : '';
      d.produtos[id] = atual;
    }
  }
  // fórmula ligada a uma embalagem removida fica sem embalagem
  for (const pr of Object.values(d.produtos)) if (pr.embalagem && !embIds.has(pr.embalagem)) pr.embalagem = '';
  await savePesos(d);
  return verPesos(catalog);
}

/** envia os pesos de até LOTE_PRODUTOS produtos ao Tiny (a tela repete até acabar) */
export async function enviarPesos(catalog, codigos) {
  const d = await getPesos();
  const mapa = await getMapaProdutos();
  const lista = [...new Set((Array.isArray(codigos) ? codigos : []).map(c => String(c || '').trim().toUpperCase()))].filter(Boolean).slice(0, LOTE_PRODUTOS);
  const resultados = [];
  for (const codigo of lista) {
    const p = catalog.products.find(x => String(x.id).toUpperCase() === codigo && x.ativo !== false);
    if (!p) { resultados.push({ codigo, ok: false, erro: 'Código fora do catálogo.' }); continue; }
    const pr = d.produtos[p.id];
    const bruto = pesoBruto(pr, d.embalagens);
    if (!pr || !(pr.liquidoG > 0) || !bruto) { resultados.push({ codigo, ok: false, erro: 'Falta o peso líquido ou o peso da embalagem.' }); continue; }
    try {
      let id = mapa[codigo];
      if (!id) {
        const achado = await tinyApi('GET', `/produtos?codigo=${encodeURIComponent(codigo)}&limit=5`);
        const ja = (achado.itens || []).find(it => String(it.sku || '').toUpperCase() === codigo);
        if (!ja) { resultados.push({ codigo, ok: false, erro: 'Produto ainda não cadastrado no Tiny.' }); continue; }
        id = mapa[codigo] = ja.id;
      }
      // lê o produto para manter o nome e as medidas que já estão no Tiny
      const atual = await tinyApi('GET', `/produtos/${encodeURIComponent(id)}`);
      const dim = atual.dimensoes || {};
      const dimensoes = { pesoLiquido: Math.round(pr.liquidoG) / 1000, pesoBruto: Math.round(bruto) / 1000 };
      for (const k of ['largura', 'altura', 'comprimento', 'diametro']) if (dim[k] !== null && dim[k] !== undefined) dimensoes[k] = dim[k];
      if (dim.embalagem && (dim.embalagem.id || dim.embalagem.tipo)) dimensoes.embalagem = { id: dim.embalagem.id ?? null, tipo: dim.embalagem.tipo ?? null };
      await tinyApi('PUT', `/produtos/${encodeURIComponent(id)}`, { descricao: atual.descricao || descricaoProduto(p), dimensoes });
      d.enviados[p.id] = { assinatura: assinatura(pr.liquidoG, bruto), em: new Date().toISOString() };
      resultados.push({ codigo, ok: true, liquidoG: pr.liquidoG, brutoG: bruto });
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      resultados.push({ codigo, ok: false, erro: err.message });
      if (err.codigo === 'limite' || err.codigo === 'reconectar') break;
    }
  }
  await Promise.all([savePesos(d), saveMapaProdutos(mapa)]);
  return { resultados };
}
