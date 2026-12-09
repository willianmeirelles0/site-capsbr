/* Planilha de custos no Google: leitura privada e sincronização.

   A planilha fica fechada e é compartilhada (como Leitor) só com uma conta de
   serviço do Google. A chave dessa conta vem de GOOGLE_SERVICE_ACCOUNT_JSON
   (variável de ambiente, nunca no código). O painel só lê: nunca escreve na
   planilha.

   Formato: primeira aba (ou a aba do link, se tiver #gid=), colunas A a D:
   código, fornecedor, quantidade, custo. Uma linha por faixa. Linha de títulos
   é ignorada.

   Na sincronização a planilha manda nos custos e no fornecedor. Comissão fixa,
   desconto máximo e "esconder do vendedor" continuam sendo do Admin. */
import { kvGet, kvSet } from './store.js';
import { FORNECEDORES, getCustos, saveCustos, normalizarItemCusto } from './comercial.js';

const CFG_KEY = 'capsbr:comercial:planilha';
const MAX_LINHAS = 5000;
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

export class ErroPlanilha extends Error {}

/* ---------- linhas → custos ---------- */
const fornDe = s => {
  const k = String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!k) return null;
  return Object.keys(FORNECEDORES).find(f => f === k || FORNECEDORES[f].toLowerCase().replace(/\s+/g, '') === k);
};
const numDe = v => (typeof v === 'number' ? v
  : Number(String(v ?? '').replace(/[R$\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')));

/** rows: arrays de células (texto ou número). Devolve linhas válidas e erros por linha (1 = primeira). */
export function lerLinhas(rows) {
  const ok = [], erros = [];
  (rows || []).slice(0, MAX_LINHAS).forEach((row, i) => {
    const cols = (Array.isArray(row) ? row : []).map(c => (typeof c === 'number' ? c : String(c ?? '').trim()));
    if (!cols.some(c => c !== '')) return;
    if (/^c[oó]digo/i.test(String(cols[0])) || String(cols[0]).startsWith('#')) return;
    const linha = i + 1;
    if (cols.length < 4) { erros.push({ linha, erro: 'Esperado: código, fornecedor, quantidade, custo' }); return; }
    const [codigo, f, q, c] = cols;
    const fornecedor = fornDe(f);
    const quantidade = typeof q === 'number' ? Math.round(q) : Math.round(Number(String(q).replace(/\./g, '')));
    const custo = numDe(c);
    if (!/^[A-Z]{1,3}-\d{1,4}$/i.test(String(codigo))) erros.push({ linha, erro: `Código inválido: ${codigo}` });
    else if (fornecedor === undefined) erros.push({ linha, erro: `Fornecedor desconhecido: ${f}` });
    else if (!(quantidade > 0)) erros.push({ linha, erro: `Quantidade inválida: ${q}` });
    else if (!(custo > 0)) erros.push({ linha, erro: `Custo inválido: ${c}` });
    else ok.push({ codigo: String(codigo).toUpperCase(), fornecedor, quantidade, custo });
  });
  return { ok, erros };
}

/** CSV/linhas coladas: aceita ; , ou tab e vírgula decimal */
export function parseCsv(text) {
  const rows = String(text || '').split(/\r?\n/).slice(0, MAX_LINHAS).map(l => {
    const t = l.trim();
    const sep = t.includes(';') ? ';' : t.includes('\t') ? '\t' : ',';
    return t ? t.split(sep) : [];
  });
  return lerLinhas(rows);
}

/* ---------- configuração ---------- */
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export function extrairPlanilha(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/) || s.match(/^([A-Za-z0-9_-]{25,})$/);
  if (!m) return null;
  const g = s.match(/[#&?]gid=(\d+)/);
  return { sheetId: m[1], gid: g ? g[1] : null };
}

export async function getPlanilhaCfg() {
  const c = parseJSON(await kvGet(CFG_KEY)) || {};
  return { url: c.url || '', sheetId: c.sheetId || '', gid: c.gid || null, auto: c.auto !== false, ultima: c.ultima || null };
}
async function savePlanilhaCfg(cfg) { await kvSet(CFG_KEY, JSON.stringify(cfg)); return cfg; }

export async function configurarPlanilha({ url, auto }) {
  const atual = await getPlanilhaCfg();
  if (!String(url || '').trim()) return savePlanilhaCfg({ url: '', sheetId: '', gid: null, auto: auto !== false, ultima: atual.ultima });
  const p = extrairPlanilha(url);
  if (!p) throw new ErroPlanilha('Link de planilha não reconhecido. Copie o endereço da planilha aberta no Google Planilhas.');
  const mudou = p.sheetId !== atual.sheetId || p.gid !== atual.gid;
  return savePlanilhaCfg({ url: String(url).trim().slice(0, 500), ...p, auto: auto !== false, ultima: mudou ? null : atual.ultima });
}
export const planilhaLigada = cfg => !!(cfg && cfg.sheetId);

/* ---------- Google: conta de serviço ---------- */
function contaServico() {
  try {
    const j = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '');
    return j && j.client_email && j.private_key ? j : null;
  } catch { return null; }
}
export const googleConfigurado = () => !!contaServico();
export const emailContaServico = () => (contaServico() || {}).client_email || '';

const b64url = v => Buffer.from(v).toString('base64url');
async function tokenGoogle(sa) {
  const agora = Math.floor(Date.now() / 1000);
  const cab = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const corpo = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600 }));
  let chave;
  try {
    const der = Buffer.from(String(sa.private_key).replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
    chave = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch { throw new ErroPlanilha('A chave em GOOGLE_SERVICE_ACCOUNT_JSON não é válida. Cole o arquivo .json inteiro, como foi baixado.'); }
  const assinatura = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', chave, new TextEncoder().encode(`${cab}.${corpo}`));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cab}.${corpo}.${b64url(assinatura)}` }),
  }).catch(() => null);
  if (!r || !r.ok) throw new ErroPlanilha('O Google recusou a conta de serviço. Confira se a chave em GOOGLE_SERVICE_ACCOUNT_JSON está ativa.');
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new ErroPlanilha('O Google não devolveu acesso. Tente de novo em alguns minutos.');
  return j.access_token;
}

/** lê a aba e devolve { titulo, aba, rows } */
export async function lerPlanilha(cfg) {
  const sa = contaServico();
  if (!sa) throw new ErroPlanilha('Falta configurar GOOGLE_SERVICE_ACCOUNT_JSON na Vercel.');
  if (!planilhaLigada(cfg)) throw new ErroPlanilha('Nenhuma planilha ligada.');
  const token = await tokenGoogle(sa);
  const H = { authorization: `Bearer ${token}` };
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cfg.sheetId)}`;
  const semAcesso = `Sem acesso à planilha. Compartilhe com ${sa.client_email} como Leitor e confira se a "Google Sheets API" está ativada no projeto.`;

  const meta = await fetch(`${base}?fields=properties.title,sheets.properties(sheetId,title,index)`, { headers: H }).catch(() => null);
  if (!meta) throw new ErroPlanilha('Não consegui falar com o Google. Tente de novo.');
  if (meta.status === 403 || meta.status === 404) throw new ErroPlanilha(semAcesso);
  if (!meta.ok) throw new ErroPlanilha(`O Google respondeu com erro (${meta.status}). Tente de novo.`);
  const m = await meta.json();
  const abas = ((m.sheets || []).map(s => s.properties)).sort((a, b) => a.index - b.index);
  const aba = (cfg.gid != null && abas.find(a => String(a.sheetId) === String(cfg.gid))) || abas[0];
  if (!aba) throw new ErroPlanilha('A planilha não tem abas.');

  const range = `'${aba.title.replace(/'/g, "''")}'!A1:D${MAX_LINHAS}`;
  const v = await fetch(`${base}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&majorDimension=ROWS`, { headers: H }).catch(() => null);
  if (!v) throw new ErroPlanilha('Não consegui falar com o Google. Tente de novo.');
  if (v.status === 403 || v.status === 404) throw new ErroPlanilha(semAcesso);
  if (!v.ok) throw new ErroPlanilha(`O Google respondeu com erro (${v.status}). Tente de novo.`);
  const vals = await v.json();
  return { titulo: (m.properties && m.properties.title) || '', aba: aba.title, rows: vals.values || [] };
}

/* ---------- sincronização ---------- */
/** monta a nova tabela a partir das linhas da planilha, mantendo os ajustes do Admin, e calcula a diferença */
export function montarSync(atual, linhas) {
  const itens = {};
  for (const [cod, it] of Object.entries(atual.itens || {})) itens[cod] = { ...it, faixas: {} };
  for (const l of linhas) {
    const it = itens[l.codigo] || (itens[l.codigo] = { fornecedor: null, faixas: {}, comissaoPct: null, descontoMaxPct: null, bloqueado: false });
    if (l.fornecedor) it.fornecedor = l.fornecedor;
    it.faixas[l.quantidade] = l.custo;
  }
  for (const cod of Object.keys(itens)) itens[cod] = normalizarItemCusto(itens[cod]);

  const mudancas = [];
  let alteradas = 0, novas = 0, removidas = 0, antes = 0;
  const cods = new Set([...Object.keys(atual.itens || {}), ...Object.keys(itens)]);
  for (const cod of [...cods].sort()) {
    const a = (atual.itens[cod] && atual.itens[cod].faixas) || {}, b = (itens[cod] && itens[cod].faixas) || {};
    antes += Object.keys(a).length;
    for (const q of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const va = a[q], vb = b[q];
      if (va === vb) continue;
      if (va == null) novas++; else if (vb == null) removidas++; else alteradas++;
      mudancas.push({ codigo: cod, quantidade: Number(q), antes: va ?? null, depois: vb ?? null });
    }
    const fa = (atual.itens[cod] && atual.itens[cod].fornecedor) || null, fb = (itens[cod] && itens[cod].fornecedor) || null;
    if (fa && fb && fa !== fb) mudancas.push({ codigo: cod, fornecedor: { antes: fa, depois: fb } });
  }
  mudancas.sort((x, y) => x.codigo.localeCompare(y.codigo) || (x.quantidade || 0) - (y.quantidade || 0));
  return { itens, resumo: { linhas: linhas.length, alteradas, novas, removidas, faixasAntes: antes, fornecedores: mudancas.filter(m => m.fornecedor).length }, mudancas };
}

/** trava da sincronização automática: não aplica se a planilha parece quebrada */
export function motivoParaNaoAplicar({ ok, erros }, resumo) {
  if (!ok.length) return 'a planilha não tem nenhuma linha válida';
  if (erros.length) return `${erros.length} linha${erros.length > 1 ? 's' : ''} com erro (primeira: linha ${erros[0].linha})`;
  if (resumo.faixasAntes >= 10 && resumo.removidas > resumo.faixasAntes * 0.3) return `removeria ${resumo.removidas} de ${resumo.faixasAntes} faixas`;
  return '';
}

/**
 * Lê a planilha e calcula as mudanças. Com aplicar=true grava.
 * origem: 'manual' | 'automatica'. Na automática, só aplica se passar pela trava.
 * Valores de custo nunca vão para o log.
 */
export async function sincronizar({ aplicar = false, origem = 'manual' } = {}) {
  const cfg = await getPlanilhaCfg();
  const registrar = async ultima => { if (aplicar || origem === 'automatica') await savePlanilhaCfg({ ...cfg, ultima }); };
  let lida;
  try { lida = await lerPlanilha(cfg); }
  catch (err) {
    const msg = err instanceof ErroPlanilha ? err.message : 'Erro inesperado ao ler a planilha.';
    if (!(err instanceof ErroPlanilha)) console.error('[planilha]', err.message);
    await registrar({ em: new Date().toISOString(), origem, resultado: 'erro', erro: msg });
    throw new ErroPlanilha(msg);
  }
  const lidas = lerLinhas(lida.rows);
  const atual = await getCustos();
  const { itens, resumo, mudancas } = montarSync(atual, lidas.ok);
  const base = { titulo: lida.titulo, aba: lida.aba, resumo, mudancas: mudancas.slice(0, 300), erros: lidas.erros.slice(0, 50), totalErros: lidas.erros.length };

  if (!aplicar) return { ...base, aplicado: false };
  if (origem === 'automatica') {
    const motivo = motivoParaNaoAplicar(lidas, resumo);
    if (motivo) {
      await registrar({ em: new Date().toISOString(), origem, resultado: 'bloqueada', erro: `Não apliquei: ${motivo}. Confira a planilha e sincronize manualmente.`, resumo });
      return { ...base, aplicado: false, bloqueada: motivo };
    }
  } else if (!lidas.ok.length) {
    throw new ErroPlanilha('A planilha não tem nenhuma linha válida. Nada foi alterado.');
  }
  const mudou = mudancas.length > 0;
  if (mudou) await saveCustos(itens);
  await registrar({ em: new Date().toISOString(), origem, resultado: 'ok', resumo });
  return { ...base, aplicado: true, mudou };
}
