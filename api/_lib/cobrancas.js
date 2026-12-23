/* Cobranças ao cliente (Fase 3): link da InfinitePay e Pix direto.

   Cada cobrança é um documento próprio (capsbr:cobranca:<id>), ligado a uma
   venda enviada. Tipos: sinal (percentual padrão do total), saldo (total menos
   o que já foi pago e o que já está cobrado) e valor livre (frete, unidades a
   mais...). O id da cobrança é o order_nsu enviado à InfinitePay.

   Confirmação:
   - InfinitePay: o aviso (webhook) e a volta do cliente só disparam uma
     consulta à própria InfinitePay (payment_check). Só conta como pago quando
     ela responde paid = true com valor igual ou maior que o cobrado.
   - Pix direto: não há aviso automático. Só o Admin marca "Pix recebido".
   O vendedor nunca confirma pagamento.

   Status automático da venda (decisão do dono):
   - primeiro pagamento confirmado em "aguardando sinal" → "sinal pago";
   - pago 100%: se a venda já está faturada, vira "quitado" na hora; se ainda
     não, fica marcada "pago integral" e vira "quitado" quando for faturada
     (ou na hora, se o Admin ligar essa opção em Pagamentos).

   Taxas: todo link sai com options.assured_installments = 0, isto é, os
   juros do parcelamento ficam sempre com o cliente, e com
   options.single_payment = true (um pagamento por link). Não há opção para
   mudar isso. As opções avançadas só valem com a chave da API
   (INFINITEPAY_API_KEY, cabeçalho X-Api-Key); sem ela, o link InfinitePay
   fica indisponível, para nunca sair um link com a taxa por conta da CapsBR.

   Validade: todo link InfinitePay vence em 30 dias (options.valid_until).
   Vencido, ele deixa de contar como "em aberto"; se o pagamento tiver sido
   feito antes do vencimento, a consulta ainda confirma.

   Cancelamento e estorno:
   - cancelar ou devolver a venda cancela as cobranças em aberto;
   - a API da InfinitePay não estorna nem desliga links: o estorno é feito no
     app da InfinitePay (ou devolvendo o Pix) e depois o Admin usa
     "Registrar estorno", que tira o valor do recebido;
   - pagamento que chega com a venda cancelada é registrado, não muda o status
     da venda e fica marcado "a estornar" para o Admin.

   Estorno detectado pela InfinitePay: a mesma consulta (payment_check, pelo
   NSU da venda) é refeita nos pagamentos já confirmados, pelo botão
   "Consultar na InfinitePay" (Admin) e uma vez por dia (cron), nos últimos
   ESTORNO_JANELA_DIAS dias. Se ela responder que não está mais pago, ou com
   uma situação de cancelado/estornado, o estorno é registrado sozinho
   (por "InfinitePay"). O Admin pode desfazer; aí a detecção automática
   deixa aquela cobrança de lado. */
import crypto from 'node:crypto';
import { clean } from '../../admin/validate.js';
import { kvGet, kvSet, kvDel, kvSadd, kvSrem, kvSmembers, kvIncr } from './store.js';
import { round2 } from './comercial.js';
import { hojeSP, dataValida } from './comissoes.js';
import { mudarStatus, documentoValido, getVenda, saveVenda } from './vendas.js';
import { evento, aberturas } from './atividade.js';

const CFG_KEY = 'capsbr:pagamentos:cfg';
const KEY = id => `capsbr:cobranca:${id}`;
const INDEX = 'capsbr:cobrancas';
const LOCK = id => `capsbr:cobranca:${id}:lock`;
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export const API_INFINITEPAY = 'https://api.checkout.infinitepay.io';
/** quantas parcelas a CapsBR assume os juros: 0 = cliente sempre paga as taxas */
export const PARCELAS_ASSUMIDAS = 0;
export const SISTEMA = { tipo: 'sistema', id: 'infinitepay', nome: 'InfinitePay' };
/** mudança automática que não veio da InfinitePay (ex.: faturou uma venda já paga) */
export const AUTOMATICO = { tipo: 'sistema', id: 'pagamentos', nome: 'Automático' };
export const COBRAVEL = ['aguardando_sinal', 'sinal_pago', 'em_producao', 'faturado'];
export const TIPOS = { sinal: 'Sinal', saldo: 'Saldo', livre: 'Valor livre' };
export const METODOS = { infinitepay: 'Link InfinitePay (cartão ou Pix)', pix: 'Pix direto' };
export const MAX_ABERTAS = 10;
export const VALOR_MIN = 1;
export const VALIDADE_DIAS = 30;
export const ENCERRADA = ['cancelado', 'devolvido'];
/** link InfinitePay vencido e ainda sem pagamento */
export const expirada = (c, agora = Date.now()) => c.status === 'pendente' && !!c.expiraEm && Date.parse(c.expiraEm) <= agora;
const emAbertoAgora = (c, agora) => c.status === 'pendente' && !expirada(c, agora);
const FEITA = ['pago', 'estornada'];

export class ErroPagamento extends Error {}

/* ---------- configuração ---------- */
export const CFG_PADRAO = { handle: 'capsbr-nutraceuticos', sinalPct: 50, pix: { chave: '', nome: '', cidade: '' }, quitarAntesDeFaturar: false };
const ascii = (s, max) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .-]/g, '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, max);
const digitos = s => String(s || '').replace(/\D/g, '');

/** normaliza a chave Pix: e-mail, CPF, CNPJ, telefone (+55...) ou chave aleatória */
export function normalizarChavePix(s) {
  const t = String(s || '').trim();
  if (!t) return { chave: '', tipo: '' };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return { chave: t.toLowerCase(), tipo: 'aleatoria' };
  if (t.includes('@')) {
    const e = t.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 77 ? { chave: e, tipo: 'email' } : { error: 'E-mail da chave Pix inválido.' };
  }
  const d = digitos(t);
  if (t.startsWith('+')) return d.length >= 12 && d.length <= 13 && d.startsWith('55') ? { chave: '+' + d, tipo: 'telefone' } : { error: 'Telefone da chave Pix inválido. Use +55, DDD e número.' };
  if (d.length === 14 && documentoValido(d)) return { chave: d, tipo: 'cnpj' };
  if (d.length === 11 && documentoValido(d)) return { chave: d, tipo: 'cpf' };
  if (d.length === 10 || d.length === 11) return { chave: '+55' + d, tipo: 'telefone' };
  return { error: 'Chave Pix inválida. Use CNPJ, CPF, e-mail, telefone ou chave aleatória.' };
}

export function normalizarCfg(raw = {}, atual = CFG_PADRAO) {
  const out = JSON.parse(JSON.stringify({ ...CFG_PADRAO, ...atual, pix: { ...CFG_PADRAO.pix, ...(atual.pix || {}) } }));
  if (raw.handle !== undefined) {
    const h = String(raw.handle || '').trim().replace(/^\$/, '').toLowerCase();
    if (h && !/^[a-z0-9._-]{3,40}$/.test(h)) return { error: 'InfiniteTag inválida. Use só letras, números, ponto, hífen ou sublinhado, sem o $.' };
    out.handle = h;
  }
  if (raw.sinalPct !== undefined) {
    const p = Number(String(raw.sinalPct).replace(',', '.'));
    if (!Number.isFinite(p) || p < 1 || p > 100) return { error: 'O sinal padrão precisa ficar entre 1% e 100%.' };
    out.sinalPct = round2(p);
  }
  if (raw.quitarAntesDeFaturar !== undefined) out.quitarAntesDeFaturar = raw.quitarAntesDeFaturar === true;
  if (raw.pix !== undefined) {
    const p = raw.pix || {};
    const k = normalizarChavePix(p.chave);
    if (k.error) return { error: k.error };
    const nome = ascii(p.nome, 25), cidade = ascii(p.cidade, 15);
    if (k.chave && (nome.length < 2 || cidade.length < 2)) return { error: 'Para o Pix direto, informe também o nome do recebedor e a cidade.' };
    out.pix = { chave: k.chave, tipo: k.tipo, nome, cidade };
  }
  return { cfg: out };
}
export async function getCfgPagamentos() { return normalizarCfg({}, parseJSON(await kvGet(CFG_KEY)) || {}).cfg; }
export async function saveCfgPagamentos(raw) {
  const r = normalizarCfg(raw, await getCfgPagamentos());
  if (r.error) return r;
  await kvSet(CFG_KEY, JSON.stringify(r.cfg));
  return r;
}

/* ---------- segredo e links ---------- */
const segredo = () => process.env.PAGAMENTOS_SECRET || '';
export const pagamentosConfigurado = () => segredo().length >= 32;
export const apiKeyConfigurada = () => !!(process.env.INFINITEPAY_API_KEY || '').trim();
const SEM_CHAVE = 'O link InfinitePay ainda não está liberado: falta a chave da API da InfinitePay na configuração da CapsBR.';
export function tokenCobranca(id) {
  return crypto.createHmac('sha256', 'capsbr-cobranca:' + segredo()).update(String(id)).digest('base64url').slice(0, 32);
}
export function tokenValido(id, t) {
  if (!pagamentosConfigurado() || !id || !t) return false;
  const a = crypto.createHash('sha256').update(String(t)).digest(), b = crypto.createHash('sha256').update(tokenCobranca(id)).digest();
  return crypto.timingSafeEqual(a, b);
}
/** endereço do site: SITE_URL (se houver) ou a origem da requisição */
export function baseUrl(req) {
  const s = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s)) return s;
  return new URL(req.url).origin;
}
export const linkPublico = (id, base) => `${base}/pagamento.html?c=${encodeURIComponent(id)}&t=${tokenCobranca(id)}`;
export const urlWebhook = (id, base) => `${base}/api/pagamento?r=webhook&c=${encodeURIComponent(id)}&t=${tokenCobranca(id)}`;
export const refPedido = vendaId => String(vendaId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();
export const centavos = v => Math.round(Number(v) * 100);

/* ---------- Pix (BR Code estático, padrão EMV do Banco Central) ---------- */
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
export function crc16(s) {
  let crc = 0xFFFF;
  for (const b of Buffer.from(s, 'utf8')) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
export function brCode({ chave, nome, cidade, valor, txid }) {
  const id = String(txid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***';
  const p = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', chave)) + tlv('52', '0000') + tlv('53', '986')
    + (valor ? tlv('54', Number(valor).toFixed(2)) : '') + tlv('58', 'BR') + tlv('59', ascii(nome, 25)) + tlv('60', ascii(cidade, 15))
    + tlv('62', tlv('05', id)) + '6304';
  return p + crc16(p);
}

/* ---------- armazenamento ---------- */
export async function getCobranca(id) { return id ? parseJSON(await kvGet(KEY(String(id)))) : null; }
export async function saveCobranca(doc) { await kvSet(KEY(doc.id), JSON.stringify(doc)); await kvSadd(INDEX, doc.id); }
export async function listCobrancas() {
  const ids = await kvSmembers(INDEX);
  const docs = await Promise.all(ids.map(getCobranca));
  return docs.filter(Boolean).sort((a, b) => (a.criadaEm || '').localeCompare(b.criadaEm || ''));
}
export async function cobrancasDaVenda(vendaId) { return (await listCobrancas()).filter(c => c.vendaId === vendaId); }
export async function excluirCobrancasDaVenda(vendaId) {
  for (const c of await cobrancasDaVenda(vendaId)) { await kvDel(KEY(c.id)); await kvSrem(INDEX, c.id); }
}
/** trava curta para duas confirmações simultâneas não se atropelarem */
async function comTrava(id, fn) {
  const n = await kvIncr(LOCK(id), 15);
  if (n > 1) return { ocupada: true };
  try { return await fn(); } finally { await kvDel(LOCK(id)); }
}

/* ---------- resumo e valores ---------- */
export function resumoPagamento(venda, cobrancas, agora = Date.now()) {
  const doVenda = cobrancas.filter(c => c.vendaId === venda.id);
  const abertas = doVenda.filter(c => emAbertoAgora(c, agora));
  const soma = l => round2(l.reduce((s, c) => s + c.valor, 0));
  const total = round2((venda.totais && venda.totais.total) || 0);
  const recebido = soma(doVenda.filter(c => c.status === 'pago'));
  return {
    total, recebido, emAberto: soma(abertas), saldo: round2(Math.max(0, total - recebido)),
    pagoIntegral: total > 0 && recebido >= total - 0.009,
    cobrancas: doVenda.length, pendentes: abertas.length,
    divergentes: doVenda.filter(c => c.status === 'pendente' && c.divergencia).length,
    expiradas: doVenda.filter(c => expirada(c, agora)).length,
    estornado: soma(doVenda.filter(c => c.status === 'estornada')),
    // venda cancelada ou devolvida com dinheiro do cliente ainda não estornado
    aEstornar: ENCERRADA.includes(venda.status) ? recebido : 0,
  };
}
export function sugestoes(venda, resumo, cfg) {
  return {
    sinalPct: cfg.sinalPct,
    sinal: round2(resumo.total * cfg.sinalPct / 100),
    saldo: round2(Math.max(0, resumo.total - resumo.recebido - resumo.emAberto)),
  };
}
const numero = v => {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return s ? Number(s) : NaN;
};

/**
 * Monta uma cobrança nova (ainda sem link). ator: { tipo, id, nome }.
 * Devolve { doc, aviso } ou { error, status }.
 */
export function novaCobranca({ venda, body = {}, cfg, cobrancas, ator, agora = new Date().toISOString() }) {
  if (!COBRAVEL.includes(venda.status)) return { error: venda.status === 'rascunho' ? 'Envie a venda para a CapsBR antes de cobrar o cliente.' : 'Esta venda não está mais em andamento.', status: 409 };
  const tipo = TIPOS[body.tipo] ? body.tipo : '';
  if (!tipo) return { error: 'Escolha o que cobrar: sinal, saldo ou outro valor.', status: 422 };
  const metodo = METODOS[body.metodo] ? body.metodo : '';
  if (!metodo) return { error: 'Escolha a forma: link da InfinitePay ou Pix direto.', status: 422 };
  if (metodo === 'pix' && !cfg.pix.chave) return { error: 'O Pix direto ainda não foi configurado pela CapsBR.', status: 409 };
  if (metodo === 'infinitepay' && !cfg.handle) return { error: 'A InfiniteTag da CapsBR ainda não foi configurada.', status: 409 };
  if (metodo === 'infinitepay' && !apiKeyConfigurada()) return { error: SEM_CHAVE, status: 409 };
  const doVenda = cobrancas.filter(c => c.vendaId === venda.id);
  if (doVenda.filter(c => emAbertoAgora(c, Date.parse(agora))).length >= MAX_ABERTAS) return { error: `Esta venda já tem ${MAX_ABERTAS} cobranças em aberto. Cancele as que não valem mais.`, status: 409 };
  const resumo = resumoPagamento(venda, doVenda, Date.parse(agora)), sug = sugestoes(venda, resumo, cfg);
  let valor, descricao;
  if (tipo === 'sinal') { valor = sug.sinal; descricao = `Sinal de ${String(cfg.sinalPct).replace('.', ',')}% do pedido`; }
  else if (tipo === 'saldo') {
    valor = sug.saldo; descricao = 'Saldo do pedido';
    if (valor < 0.01) return { error: resumo.emAberto > 0 ? 'Não há saldo a cobrar: o restante já está em cobranças abertas.' : 'Não há saldo a cobrar: o pedido já foi pago.', status: 409 };
  } else {
    valor = round2(numero(body.valor));
    descricao = clean(body.descricao, 80);
    if (!Number.isFinite(valor) || valor <= 0 || valor > 1e6) return { error: 'Informe um valor válido.', status: 422 };
    if (descricao.length < 3) return { error: 'Diga o que está sendo cobrado (ex.: frete, unidades a mais).', status: 422 };
  }
  if (valor < VALOR_MIN) return { error: `O valor mínimo de uma cobrança é R$ ${VALOR_MIN},00.`, status: 422 };
  let aviso = '';
  if (tipo === 'sinal' && resumo.recebido + resumo.emAberto > 0) aviso = 'Já existe pagamento ou cobrança nesta venda. Confira se o sinal não está sendo cobrado duas vezes.';
  if (tipo === 'livre' && valor > sug.saldo + 0.009) aviso = 'O valor passa do saldo do pedido. Confira se é isso mesmo (frete, unidades a mais...).';
  const doc = {
    id: crypto.randomBytes(9).toString('hex'), vendaId: venda.id, vendedorId: venda.vendedorId,
    tipo, descricao, valor, metodo, status: 'pendente', criadaEm: agora,
    criadaPor: { tipo: ator.tipo, id: ator.id, nome: ator.nome },
    ...(metodo === 'infinitepay' ? { handle: cfg.handle, expiraEm: new Date(Date.parse(agora) + VALIDADE_DIAS * 864e5).toISOString() } : {}),
  };
  if (metodo === 'pix') doc.pix = { codigo: brCode({ chave: cfg.pix.chave, nome: cfg.pix.nome, cidade: cfg.pix.cidade, valor, txid: doc.id }), nome: cfg.pix.nome, chave: cfg.pix.chave };
  return { doc, aviso };
}

/* ---------- InfinitePay ---------- */
const httpsOk = s => { try { return new URL(s).protocol === 'https:'; } catch { return false; } };
export const reciboOk = s => { try { const u = new URL(s); return u.protocol === 'https:' && (u.hostname === 'infinitepay.io' || u.hostname.endsWith('.infinitepay.io')); } catch { return false; } };
function headersIP() {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (apiKeyConfigurada()) h['X-Api-Key'] = process.env.INFINITEPAY_API_KEY.trim();
  return h;
}
const msgDe = data => clean((data && (data.message || data.error || (Array.isArray(data.errors) && data.errors.join(', ')))) || '', 160);

/** cria o link de pagamento; devolve { url, slug } */
export async function criarLinkInfinitePay(cob, venda, base, fetchImpl = fetch) {
  if (!apiKeyConfigurada()) throw new ErroPagamento(SEM_CHAVE);
  const c = venda.cliente || {};
  const body = {
    handle: cob.handle,
    order_nsu: cob.id,
    items: [{ quantity: 1, price: centavos(cob.valor), description: clean(`${cob.descricao} · Pedido CapsBR ${refPedido(venda.id)}`, 120) }],
    redirect_url: linkPublico(cob.id, base),
    webhook_url: urlWebhook(cob.id, base),
    options: { assured_installments: PARCELAS_ASSUMIDAS, single_payment: true },
  };
  if (cob.expiraEm) body.options.valid_until = cob.expiraEm;
  const customer = {};
  if (c.nome) customer.name = c.nome;
  if (c.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) customer.email = c.email;
  if (Object.keys(customer).length) body.customer = customer;
  let res;
  try { res = await fetchImpl(`${API_INFINITEPAY}/links`, { method: 'POST', headers: headersIP(), body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
  catch { throw new ErroPagamento('Não foi possível falar com a InfinitePay agora. Tente de novo em instantes.'); }
  let data = {}; try { data = await res.json(); } catch { }
  if (!res.ok) throw new ErroPagamento(`A InfinitePay não criou o link (HTTP ${res.status}).${msgDe(data) ? ' ' + msgDe(data) : ''}`);
  const url = data.url || data.link || data.checkout_url || (data.data && data.data.url) || '';
  if (!httpsOk(url)) throw new ErroPagamento('A InfinitePay respondeu sem o endereço do link.');
  return { url, slug: String(data.slug || data.invoice_slug || '').slice(0, 80) };
}

/** pergunta à InfinitePay como está o pagamento; devolve { http, data } */
async function consultaCrua(cob, { transactionNsu, slug }, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${API_INFINITEPAY}/payment_check`, {
      method: 'POST', headers: headersIP(), signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ handle: cob.handle, order_nsu: cob.id, transaction_nsu: transactionNsu, slug }),
    });
  } catch { throw new ErroPagamento('Não foi possível falar com a InfinitePay agora.'); }
  let data = {}; try { data = await res.json(); } catch { }
  if (res.status >= 500) throw new ErroPagamento(`A InfinitePay está fora do ar (HTTP ${res.status}).`);
  return { http: res.status, data: data && typeof data === 'object' ? data : {} };
}
/** pergunta à InfinitePay se o pagamento foi feito */
export async function consultarInfinitePay(cob, ref, fetchImpl = fetch) {
  return (await consultaCrua(cob, ref, fetchImpl)).data;
}

/* ---------- estorno detectado pela InfinitePay ---------- */
export const ESTORNO_JANELA_DIAS = 120;
const SITUACAO_ESTORNO = /cancel|estorn|refund|revers|chargeback|devolv|void/i;
/**
 * Lê a resposta do payment_check de um pagamento já confirmado.
 * conclusao: 'pago' | 'estornado' | 'indefinido'. campos: só valores simples, para o Admin conferir.
 */
export function lerConsultaEstorno(http, data = {}) {
  const campos = {};
  for (const [k, v] of Object.entries(data || {}).slice(0, 20)) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) continue;
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) campos[k] = v;
    else if (typeof v === 'string') campos[k] = clean(v, 60);
  }
  const situacoes = Object.entries(campos).filter(([k, v]) => typeof v === 'string' && /status|state|situa/i.test(k)).map(([, v]) => v);
  let conclusao = 'indefinido';
  if (http >= 200 && http < 300 && data.success !== false) {
    if (situacoes.some(t => SITUACAO_ESTORNO.test(t)) || [data.refunded, data.canceled, data.cancelled].includes(true) || data.paid === false) conclusao = 'estornado';
    else if (data.paid === true) conclusao = 'pago';
  }
  return { conclusao, campos };
}

/**
 * Consulta um pagamento já confirmado (ou estornado) para ver se foi estornado.
 * Devolve { cob, estado, conclusao, campos }. estado: 'estorno_detectado' | 'segue_pago' |
 * 'estornada_segue_paga' | 'confirmado' | 'indefinido' | 'sem_aviso' | 'limite' | 'ocupada' | 'ignorado'.
 */
export async function verificarEstorno(cob, { fetchImpl = fetch, origem = 'admin', automatico = false } = {}) {
  if (!cob || cob.metodo !== 'infinitepay' || !FEITA.includes(cob.status)) return { cob, estado: 'ignorado' };
  const ip0 = cob.infinitepay || {};
  if (!ip0.transactionNsu || !ip0.slug) return { cob, estado: 'sem_aviso' };
  const n = await kvIncr(`capsbr:cobranca:${cob.id}:consultas`, 600);
  if (n > 30) return { cob, estado: 'limite' };
  const r = await comTrava(cob.id, async () => {
    const atual = await getCobranca(cob.id);
    if (!atual || !FEITA.includes(atual.status)) return { cob: atual || cob, estado: 'ignorado' };
    const { http, data } = await consultaCrua(atual, { transactionNsu: ip0.transactionNsu, slug: ip0.slug }, fetchImpl);
    const { conclusao, campos } = lerConsultaEstorno(http, data);
    const agora = new Date().toISOString();
    let out = { ...atual, ultimaConsulta: { em: agora, origem, http, conclusao, campos } };
    let estado = conclusao === 'indefinido' ? 'indefinido' : 'segue_pago';
    if (atual.status === 'pago' && conclusao === 'estornado' && !(automatico && atual.estornoIgnorado)) {
      out = { ...out, status: 'estornada', estorno: { data: hojeSP() < (atual.pagoData || '') ? atual.pagoData : hojeSP(), em: agora, por: { ...SISTEMA }, obs: 'Detectado na consulta à InfinitePay', automatico: true } };
      estado = 'estorno_detectado';
    } else if (atual.status === 'estornada') estado = conclusao === 'pago' ? 'estornada_segue_paga' : conclusao === 'estornado' ? 'confirmado' : 'indefinido';
    await saveCobranca(out);
    if (estado === 'estorno_detectado') await revisarPagoIntegral(out.vendaId);
    return { cob: out, estado, conclusao, campos };
  });
  return r.ocupada ? { cob, estado: 'ocupada' } : r;
}

/** cron: confere estornos dos pagamentos pela InfinitePay dos últimos dias (os mais antigos sem consulta primeiro) */
export async function verificarEstornosDoDia({ fetchImpl = fetch, limite = 40, hoje = hojeSP() } = {}) {
  const desde = new Date(Date.parse(hoje + 'T12:00:00Z') - ESTORNO_JANELA_DIAS * 864e5).toISOString().slice(0, 10);
  const alvo = (await listCobrancas())
    .filter(c => c.metodo === 'infinitepay' && c.status === 'pago' && !c.estornoIgnorado && (c.pagoData || '') >= desde && c.infinitepay && c.infinitepay.transactionNsu && c.infinitepay.slug)
    .sort((a, b) => ((a.ultimaConsulta && a.ultimaConsulta.em) || '').localeCompare((b.ultimaConsulta && b.ultimaConsulta.em) || ''))
    .slice(0, limite);
  const out = { consultadas: 0, estornos: [], erros: 0 };
  for (const c of alvo) {
    try {
      const r = await verificarEstorno(c, { fetchImpl, origem: 'automatica', automatico: true });
      out.consultadas++;
      if (r.estado === 'estorno_detectado') out.estornos.push(r.cob);
    } catch (err) { if (err instanceof ErroPagamento) out.erros++; else throw err; }
  }
  return out;
}

/** decide a partir da resposta do payment_check */
export function avaliarConsulta(cob, data) {
  if (!data || data.paid !== true || data.success === false) return { pago: false };
  const esperado = centavos(cob.valor);
  const vals = [data.amount, data.paid_amount].map(Number).filter(Number.isFinite);
  if (!vals.length || Math.max(...vals) < esperado) return { pago: false, divergente: true, recebidoCentavos: vals.length ? Math.max(...vals) : null };
  return { pago: true };
}

const idTransacao = s => String(s || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);

/**
 * Processa um aviso da InfinitePay (webhook, volta do cliente ou "verificar agora").
 * ref: { transactionNsu, slug, receiptUrl }. Devolve { cob, mudouVenda, estado }.
 */
export async function processarInfinitePay(cob, ref = {}, { fetchImpl = fetch, origem = 'webhook' } = {}) {
  if (!cob || cob.metodo !== 'infinitepay') return { cob, estado: 'ignorado' };
  if (FEITA.includes(cob.status)) return { cob, estado: 'ja_pago' };
  const transactionNsu = idTransacao(ref.transactionNsu) || (cob.infinitepay && cob.infinitepay.transactionNsu) || '';
  const slug = idTransacao(ref.slug) || (cob.infinitepay && cob.infinitepay.slug) || '';
  if (!transactionNsu || !slug) return { cob, estado: 'sem_aviso' };
  const n = await kvIncr(`capsbr:cobranca:${cob.id}:consultas`, 600);
  if (n > 30) return { cob, estado: 'limite' };
  const r = await comTrava(cob.id, async () => {
    const atual = await getCobranca(cob.id);
    if (!atual || FEITA.includes(atual.status)) return { cob: atual || cob, estado: 'ja_pago' };
    const data = await consultarInfinitePay(atual, { transactionNsu, slug }, fetchImpl);
    const av = avaliarConsulta(atual, data);
    const ip = { ...(atual.infinitepay || {}), transactionNsu, slug, consultadoEm: new Date().toISOString(), origem };
    if (ref.receiptUrl && reciboOk(ref.receiptUrl)) ip.receiptUrl = String(ref.receiptUrl).slice(0, 300);
    if (!av.pago) {
      const out = { ...atual, infinitepay: ip };
      if (av.divergente) out.divergencia = { em: new Date().toISOString(), recebidoCentavos: av.recebidoCentavos };
      await saveCobranca(out);
      return { cob: out, estado: av.divergente ? 'divergente' : 'nao_pago' };
    }
    if (data.capture_method) ip.metodoCaptura = clean(data.capture_method, 30);
    if (Number.isFinite(Number(data.installments))) ip.parcelas = Number(data.installments);
    if (Number.isFinite(Number(data.paid_amount))) ip.pagoCentavos = Number(data.paid_amount);
    const vendaAtual = await getVenda(atual.vendaId);
    const out = marcarPago(atual, { por: 'infinitepay', data: hojeSP(), infinitepay: ip, vendaEncerrada: !!vendaAtual && ENCERRADA.includes(vendaAtual.status) });
    await saveCobranca(out);
    const venda = await atualizarVenda(out.vendaId, { data: out.pagoData, ator: SISTEMA, nota: 'Pagamento confirmado pela InfinitePay' });
    await avisarPago(out);
    return { cob: out, estado: 'pago', venda, aEstornar: !!out.pagaComVendaEncerrada };
  });
  if (r.estado === 'pago') r.tiny = await posPagamento(r.cob);
  return r.ocupada ? { cob, estado: 'ocupada' } : r;
}

/**
 * Depois de um pagamento confirmado: pedido e conta a receber no Tiny (Fase 4B/4C).
 * Nunca atrasa nem derruba a confirmação: tempo curto e erros só registrados na venda.
 */
async function posPagamento(cob) {
  try {
    const { aposPagamento } = await import('./tinyVendas.js');
    return await Promise.race([aposPagamento(cob), new Promise(r => setTimeout(() => r({ feito: ['tempo esgotado: o cron completa'] }), 7000))]);
  } catch (err) { console.error('[cobrancas] tiny', err && err.message); return { feito: [] }; }
}

/** aviso no feed de atividade (nunca impede a confirmação) */
async function avisarPago(cob) {
  try { await evento({ tipo: 'pagamento.confirmado', ref: cob.id, vendaId: cob.vendaId, vendedorId: cob.vendedorId || null }); } catch (err) { console.error('[cobrancas] aviso', err.message); }
}

function marcarPago(cob, { por, data, infinitepay, obs, vendaEncerrada }) {
  const out = { ...cob, status: 'pago', pagoEm: new Date().toISOString(), pagoData: data, confirmadoPor: por };
  if (cob.status === 'cancelada') out.pagaDepoisDeCancelada = true;
  if (vendaEncerrada) out.pagaComVendaEncerrada = true;
  if (infinitepay) out.infinitepay = infinitepay;
  if (obs) out.obs = obs;
  delete out.divergencia;
  return out;
}

/** o Admin registra um recebimento (Pix direto, ou link com divergência conferida no app) */
export async function registrarRecebimento(cob, { data, obs, ator }) {
  if (cob.status === 'pago') return { error: 'Esta cobrança já está paga.', status: 409 };
  if (cob.status === 'estornada') return { error: 'Esta cobrança foi estornada.', status: 409 };
  if (!dataValida(data) || data > hojeSP()) return { error: 'Informe a data em que o dinheiro entrou (hoje ou antes).', status: 422 };
  const r = await comTrava(cob.id, async () => {
    const atual = await getCobranca(cob.id);
    if (!atual || FEITA.includes(atual.status)) return { error: 'Esta cobrança já está paga.', status: 409 };
    const out = marcarPago(atual, { por: 'admin', data, obs: clean(obs, 200) });
    await saveCobranca(out);
    const venda = await atualizarVenda(out.vendaId, { data, ator, nota: atual.metodo === 'pix' ? 'Pix recebido, registrado pela CapsBR' : 'Pagamento registrado pela CapsBR' });
    await avisarPago(out);
    return { cob: out, venda };
  });
  if (r.cob) r.tiny = await posPagamento(r.cob);
  return r.ocupada ? { error: 'Esta cobrança está sendo atualizada. Tente de novo.', status: 409 } : r;
}

/** desfaz um recebimento registrado à mão (o status da venda não volta sozinho) */
export async function desfazerRecebimento(cob) {
  if (cob.status !== 'pago' || cob.confirmadoPor !== 'admin') return { error: 'Só dá para desfazer um recebimento registrado à mão.', status: 409 };
  const out = { ...cob, status: 'pendente' };
  for (const k of ['pagoEm', 'pagoData', 'confirmadoPor', 'obs', 'pagaDepoisDeCancelada']) delete out[k];
  await saveCobranca(out);
  await revisarPagoIntegral(out.vendaId);
  return { cob: out };
}

/** tira a marca "pago por inteiro" se o recebido baixou (o status da venda não volta sozinho) */
async function revisarPagoIntegral(vendaId) {
  const venda = await getVenda(vendaId);
  if (!venda || !venda.datas.pagoIntegralEm) return;
  const resumo = resumoPagamento(venda, await cobrancasDaVenda(venda.id));
  if (!resumo.pagoIntegral) { const v = JSON.parse(JSON.stringify(venda)); delete v.datas.pagoIntegralEm; await saveVenda(v); }
}

/**
 * O Admin registra que devolveu o dinheiro ao cliente (estorno feito no app da
 * InfinitePay, ou Pix devolvido). O valor sai do recebido.
 */
export async function registrarEstorno(cob, { data, obs, ator }) {
  if (cob.status !== 'pago') return { error: 'Só dá para registrar estorno de uma cobrança paga.', status: 409 };
  const br = d => d.split('-').reverse().join('/');
  if (!dataValida(data)) return { error: 'Informe a data em que você fez o estorno no app.', status: 422 };
  if (data > hojeSP()) return { error: `A data do estorno não pode ser depois de hoje (${br(hojeSP())}). Use o dia em que você pediu o estorno no app, mesmo que o dinheiro caia depois.`, status: 422 };
  if (cob.pagoData && data < cob.pagoData) return { error: `O estorno não pode ser antes do pagamento (${br(cob.pagoData)}).`, status: 422 };
  const r = await comTrava(cob.id, async () => {
    const atual = await getCobranca(cob.id);
    if (!atual || atual.status !== 'pago') return { error: 'Esta cobrança não está mais como paga.', status: 409 };
    const out = { ...atual, status: 'estornada', estorno: { data, em: new Date().toISOString(), por: { tipo: ator.tipo, id: ator.id, nome: ator.nome }, obs: clean(obs, 200) } };
    await saveCobranca(out);
    await revisarPagoIntegral(out.vendaId);
    return { cob: out };
  });
  return r.ocupada ? { error: 'Esta cobrança está sendo atualizada. Tente de novo.', status: 409 } : r;
}

/** desfaz um estorno registrado por engano: a cobrança volta a contar como paga */
export async function desfazerEstorno(cob, { ator }) {
  if (cob.status !== 'estornada') return { error: 'Esta cobrança não está estornada.', status: 409 };
  const r = await comTrava(cob.id, async () => {
    const atual = await getCobranca(cob.id);
    if (!atual || atual.status !== 'estornada') return { error: 'Esta cobrança não está estornada.', status: 409 };
    const out = { ...atual, status: 'pago' };
    if (atual.estorno && atual.estorno.automatico) out.estornoIgnorado = true;
    delete out.estorno;
    await saveCobranca(out);
    const venda = await atualizarVenda(out.vendaId, { data: out.pagoData, ator, nota: 'Estorno desfeito pela CapsBR' });
    return { cob: out, venda };
  });
  return r.ocupada ? { error: 'Esta cobrança está sendo atualizada. Tente de novo.', status: 409 } : r;
}

/**
 * Venda cancelada ou devolvida: cancela as cobranças em aberto (vencidas
 * também). Uma cobrança sendo confirmada neste instante fica como está.
 */
export async function encerrarCobrancasDaVenda(vendaId, ator, motivo = 'Venda cancelada') {
  let canceladas = 0;
  for (const c of await cobrancasDaVenda(vendaId)) {
    if (c.status !== 'pendente') continue;
    const r = await comTrava(c.id, async () => {
      const atual = await getCobranca(c.id);
      if (!atual || atual.status !== 'pendente') return {};
      await saveCobranca({ ...atual, status: 'cancelada', canceladaEm: new Date().toISOString(), canceladaPor: { tipo: ator.tipo, id: ator.id, nome: ator.nome }, motivoCancelamento: clean(motivo, 80) });
      return { ok: true };
    });
    if (r.ok) canceladas++;
  }
  return { canceladas };
}

export async function cancelarCobranca(cob, ator) {
  if (cob.status !== 'pendente') return { error: 'Só cobranças em aberto podem ser canceladas.', status: 409 };
  const out = { ...cob, status: 'cancelada', canceladaEm: new Date().toISOString(), canceladaPor: { tipo: ator.tipo, id: ator.id, nome: ator.nome } };
  await saveCobranca(out);
  return { cob: out };
}

/* ---------- status automático da venda ---------- */
/**
 * Aplica o que já foi recebido ao status da venda (função pura).
 * Devolve { doc, mudou, passos }.
 */
export function aplicarRecebimento(venda, resumo, { data, cfg = CFG_PADRAO, ator = SISTEMA, nota = '', hoje = hojeSP() }) {
  let doc = venda, mudou = false;
  const passos = [];
  if (!COBRAVEL.includes(doc.status)) return { doc, mudou, passos };
  const quando = dataValida(data) && data <= hoje ? data : hoje;
  if (resumo.pagoIntegral && !doc.datas.pagoIntegralEm) {
    doc = JSON.parse(JSON.stringify(doc)); doc.datas.pagoIntegralEm = quando; mudou = true; passos.push('pago_integral');
  } else if (!resumo.pagoIntegral && doc.datas.pagoIntegralEm) {
    doc = JSON.parse(JSON.stringify(doc)); delete doc.datas.pagoIntegralEm; mudou = true;
  }
  if (doc.status === 'aguardando_sinal' && resumo.recebido > 0) {
    const r = mudarStatus(doc, 'sinal_pago', { ator, data: quando, motivo: nota, hoje });
    if (r.doc) { doc = r.doc; mudou = true; passos.push('sinal_pago'); }
  }
  if (resumo.pagoIntegral && (doc.status === 'faturado' || cfg.quitarAntesDeFaturar)) {
    const base = [doc.datas.pagoIntegralEm || quando, doc.status === 'faturado' ? (doc.datas.faturadoEm || '') : ''].sort().pop();
    const r = mudarStatus(doc, 'quitado', { ator, data: base > hoje ? hoje : base, motivo: nota || 'Pagamento integral recebido', hoje });
    if (r.doc) { doc = r.doc; mudou = true; passos.push('quitado'); }
  }
  return { doc, mudou, passos };
}

/** relê a venda e as cobranças e grava o novo status, se mudou */
export async function atualizarVenda(vendaId, { data, ator = SISTEMA, nota = '' } = {}) {
  const [venda, cfg] = await Promise.all([getVenda(vendaId), getCfgPagamentos()]);
  if (!venda) return null;
  const resumo = resumoPagamento(venda, await cobrancasDaVenda(vendaId));
  const r = aplicarRecebimento(venda, resumo, { data, cfg, ator, nota });
  if (r.mudou) await saveVenda(r.doc);
  return { status: r.doc.status, passos: r.passos };
}

/* ---------- visões ---------- */
export function cobrancaView(c, base, { interno = false } = {}) {
  const out = {
    id: c.id, tipo: c.tipo, descricao: c.descricao, valor: c.valor, metodo: c.metodo, status: expirada(c) ? 'expirada' : c.status,
    expiraEm: c.expiraEm || null, estornoData: (c.estorno && c.estorno.data) || null,
    pagaComVendaEncerrada: !!c.pagaComVendaEncerrada, motivoCancelamento: c.motivoCancelamento || '',
    criadaEm: c.criadaEm, criadaPor: c.criadaPor ? (interno ? c.criadaPor.nome : (c.criadaPor.tipo === 'admin' ? 'CapsBR' : c.criadaPor.nome)) : '',
    pagoData: c.pagoData || null, confirmadoPor: c.confirmadoPor || null, canceladaEm: c.canceladaEm || null,
    pagaDepoisDeCancelada: !!c.pagaDepoisDeCancelada, divergente: !!c.divergencia,
    link: c.metodo === 'infinitepay' ? ((c.infinitepay && c.infinitepay.url) || '') : (base ? linkPublico(c.id, base) : ''),
    paginaCliente: base ? linkPublico(c.id, base) : '',
    pix: c.pix ? { codigo: c.pix.codigo, nome: c.pix.nome } : null,
    recibo: (c.infinitepay && c.infinitepay.receiptUrl) || '',
    parcelas: (c.infinitepay && c.infinitepay.parcelas) || null,
    metodoCaptura: (c.infinitepay && c.infinitepay.metodoCaptura) || '',
    avisada: !!(c.infinitepay && c.infinitepay.transactionNsu),
  };
  if (interno) {
    out.obs = c.obs || '';
    if (c.divergencia) out.divergencia = c.divergencia;
    if (c.canceladaPor) out.canceladaPor = c.canceladaPor.nome;
    if (c.estorno) { out.estornadoPor = c.estorno.por.nome; out.estornoObs = c.estorno.obs || ''; out.estornoAutomatico = !!c.estorno.automatico; }
    if (c.ultimaConsulta) out.ultimaConsulta = c.ultimaConsulta;
    if (c.estornoIgnorado) out.estornoIgnorado = true;
  }
  return out;
}

/** painel de cobranças de uma venda (Admin e vendedor) */
export async function painelCobrancas(venda, base, { interno = false } = {}) {
  const [cfg, cobs] = await Promise.all([getCfgPagamentos(), cobrancasDaVenda(venda.id)]);
  const resumo = resumoPagamento(venda, cobs);
  const ab = await aberturas('pagamento', cobs.map(c => c.id)).catch(() => ({}));
  return {
    resumo, sugestoes: sugestoes(venda, resumo, cfg), cobravel: COBRAVEL.includes(venda.status), encerrada: ENCERRADA.includes(venda.status), validadeDias: VALIDADE_DIAS,
    metodos: { infinitepay: !!cfg.handle && apiKeyConfigurada() && pagamentosConfigurado(), pix: !!cfg.pix.chave && pagamentosConfigurado() },
    configurado: pagamentosConfigurado(),
    cobrancas: cobs.slice().reverse().map(c => ({ ...cobrancaView(c, base, { interno }), abertura: ab[c.id] || null })),
  };
}

/** cria a cobrança e, se for InfinitePay, o link */
export async function criarCobranca({ venda, body, ator, base, fetchImpl = fetch }) {
  if (!pagamentosConfigurado()) return { error: 'Pagamentos sem configuração. A CapsBR precisa definir PAGAMENTOS_SECRET.', status: 503 };
  const [cfg, cobs] = await Promise.all([getCfgPagamentos(), cobrancasDaVenda(venda.id)]);
  const n = novaCobranca({ venda, body, cfg, cobrancas: cobs, ator });
  if (n.error) return n;
  const doc = n.doc;
  if (doc.metodo === 'infinitepay') {
    try { doc.infinitepay = await criarLinkInfinitePay(doc, venda, base, fetchImpl); }
    catch (err) { if (err instanceof ErroPagamento) return { error: err.message, status: 502 }; throw err; }
  }
  await saveCobranca(doc);
  return { cob: doc, aviso: n.aviso };
}
