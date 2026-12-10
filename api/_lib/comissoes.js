/* Conta-corrente de comissões do vendedor.

   A conta é calculada a partir das vendas, dos ajustes manuais e dos
   pagamentos registrados pelo Admin. Cada lançamento tem um id estável:
     v:<venda>   comissão da venda
     e:<venda>   estorno (venda cancelada ou devolvida depois de paga)
     b:<AAAA-MM> bônus do mês
     a:<id>      ajuste manual do Admin
   Pagamentos guardam quanto foi pago de cada lançamento. O que falta pagar
   (aberto) é sempre valor - pago: se ficar negativo, é débito, descontado
   automaticamente do próximo pagamento.

   Calendário (documento da área do vendedor):
     compensado de 1 a 10  → pago até o dia 15 do mesmo mês
     compensado de 11 a 31 → pago até o dia 10 do mês seguinte
   A nota fiscal do MEI vai com 2 dias úteis de antecedência.

   Encerramento do vendedor (guardado junto dos ajustes e pagamentos):
     regra 'mantem'       vendas em andamento continuam gerando comissão
     regra 'sem_comissao' só vale o que foi quitado até a data de saída
   O bônus do mês segue a mesma regra; débito restante fica para acerto. */
import crypto from 'node:crypto';
import { kvGet, kvSet } from './store.js';
import { round2 } from './comercial.js';

const KEY = vid => `capsbr:comissao:${vid}`;
const newId = () => crypto.randomBytes(6).toString('base64url');
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/* ---------- datas (sempre no horário de Brasília) ---------- */
export const hojeSP = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const dataSP = iso => hojeSP(new Date(iso));
const pad = n => String(n).padStart(2, '0');
const fmt = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const partes = s => s.split('-').map(Number);
export const mesDe = s => s.slice(0, 7);
export const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
export function dataValida(s) {
  if (!DATA_RE.test(String(s || ''))) return false;
  const [y, m, d] = partes(s), dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function somaDias(s, n) { const [y, m, d] = partes(s); const dt = new Date(Date.UTC(y, m - 1, d + n)); return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()); }
const diaSemana = s => { const [y, m, d] = partes(s); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };

/** data de pagamento de algo compensado (ou lançado) na data s */
export function dataPagamento(s) {
  const [y, m, d] = partes(s);
  if (d <= 10) return fmt(y, m, 15);
  return m === 12 ? fmt(y + 1, 1, 10) : fmt(y, m + 1, 10);
}
/** dia de pagamento do bônus do mês AAAA-MM: dia 10 do mês seguinte */
export function dataPagamentoBonus(mes) { const [y, m] = partes(mes); return m === 12 ? fmt(y + 1, 1, 10) : fmt(y, m + 1, 10); }

/* feriados nacionais (fixos + Carnaval, Sexta-feira Santa e Corpus Christi) */
function pascoa(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return fmt(y, mes, dia);
}
const feriadosCache = new Map();
function feriados(y) {
  if (!feriadosCache.has(y)) {
    const p = pascoa(y);
    feriadosCache.set(y, new Set([
      ...['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map(x => `${y}-${x}`),
      somaDias(p, -48), somaDias(p, -47), somaDias(p, -2), somaDias(p, 60),
    ]));
  }
  return feriadosCache.get(y);
}
export const diaUtil = s => { const w = diaSemana(s); return w !== 0 && w !== 6 && !feriados(partes(s)[0]).has(s); };
/** prazo da nota fiscal: 2 dias úteis antes do pagamento */
export function prazoNF(pagto, dias = 2) {
  let d = pagto, n = 0;
  while (n < dias) { d = somaDias(d, -1); if (diaUtil(d)) n++; }
  return d;
}
/** próximas datas de pagamento (dias 10 e 15) a partir de hoje */
export function proximasDatas(hoje, quantas = 4) {
  const out = []; let [y, m] = partes(hoje);
  while (out.length < quantas) {
    for (const d of [10, 15]) { const s = fmt(y, m, d); if (s >= hoje) out.push(s); }
    m++; if (m > 12) { m = 1; y++; }
  }
  return out.slice(0, quantas);
}

/* ---------- dados manuais: ajustes e pagamentos ---------- */
export async function getDadosComissao(vid) {
  const d = parseJSON(await kvGet(KEY(vid))) || {};
  return { ajustes: Array.isArray(d.ajustes) ? d.ajustes : [], pagamentos: Array.isArray(d.pagamentos) ? d.pagamentos : [], encerramento: d.encerramento && dataValida(d.encerramento.data) ? d.encerramento : null };
}
async function saveDados(vid, d) { await kvSet(KEY(vid), JSON.stringify({ ajustes: d.ajustes, pagamentos: d.pagamentos, ...(d.encerramento ? { encerramento: d.encerramento } : {}) })); }
export const REGRAS_SAIDA = { mantem: 'Vendas em andamento continuam gerando comissão, paga no calendário normal quando a venda for quitada.', sem_comissao: 'Só gera comissão o que foi quitado até a data de saída.' };
/** grava (ou remove, com null) o encerramento do vendedor */
export async function salvarEncerramento(vid, enc) {
  const dados = await getDadosComissao(vid);
  dados.encerramento = enc;
  await saveDados(vid, dados);
  return dados;
}

/* ---------- comissão de uma venda ---------- */
export const ANDAMENTO = ['aguardando_sinal', 'sinal_pago', 'em_producao', 'faturado'];
export const ENCERRADA = ['cancelado', 'devolvido'];
export function comissaoDaVenda(v) {
  if (v.vendaInterna) return 0;
  if (v.comissaoAjuste && Number.isFinite(v.comissaoAjuste.valor)) return round2(v.comissaoAjuste.valor);
  return round2((v.resumo && v.resumo.totais && v.resumo.totais.comissao) || 0);
}
const baseBonusDaVenda = v => (v.vendaInterna ? 0 : round2((v.resumo && v.resumo.totais && v.resumo.totais.produtos) || 0));

/**
 * Monta a conta-corrente de um vendedor.
 * vendas: vendas dele; dados: { ajustes, pagamentos }; params: parâmetros comerciais; hoje: AAAA-MM-DD
 */
export function montarConta({ vendas, dados, params, hoje = hojeSP() }) {
  const enc = dados.encerramento || null;
  // com a regra 'sem_comissao', vale só o que foi quitado até a data de saída
  const cortada = v => !!(enc && enc.regra === 'sem_comissao' && !(v.datas && v.datas.quitadoEm && v.datas.quitadoEm <= enc.data));
  const pago = new Map(), bonusPago = new Map();
  for (const pg of dados.pagamentos) for (const it of pg.itens || []) {
    pago.set(it.lancId, round2((pago.get(it.lancId) || 0) + it.valor));
    if (it.lancId.startsWith('b:') && it.pp != null) bonusPago.set(it.lancId, { pp: it.pp, meta: it.meta });
  }
  const L = [];
  const cliente = v => (v.cliente && v.cliente.nome) || '';
  for (const v of vendas) {
    if (v.status === 'rascunho') continue;
    const id = `v:${v.id}`, valor = comissaoDaVenda(v), pg = pago.get(id) || 0;
    const base = { vendaId: v.id, cliente: cliente(v), produtos: baseBonusDaVenda(v), vendaInterna: !!v.vendaInterna };
    if (!pg && valor > 0 && cortada(v) && (ANDAMENTO.includes(v.status) || v.status === 'quitado')) {
      L.push({ id, tipo: 'comissao', situacao: 'anulada', valor: 0, valorOriginal: valor, data: (v.datas && v.datas.quitadoEm) || enc.data, status: v.status, motivo: 'Encerramento do vendedor', ...base });
    } else if (ANDAMENTO.includes(v.status)) {
      if (valor > 0 || pg) L.push({ id, tipo: 'comissao', situacao: 'prevista', valor, status: v.status, ...base });
    } else if (v.status === 'quitado' && v.datas && v.datas.quitadoEm && (valor > 0 || pg)) {
      L.push({ id, tipo: 'comissao', valor, data: v.datas.quitadoEm, competencia: mesDe(v.datas.quitadoEm), dataPagamento: dataPagamento(v.datas.quitadoEm), status: v.status, ...base });
    } else if (ENCERRADA.includes(v.status)) {
      const quando = (v.datas && (v.datas.devolvidoEm || v.datas.canceladoEm)) || hoje;
      if (pg) {
        L.push({ id, tipo: 'comissao', valor: pg, data: v.datas.quitadoEm || quando, competencia: mesDe(v.datas.quitadoEm || quando), dataPagamento: v.datas.quitadoEm ? dataPagamento(v.datas.quitadoEm) : quando, status: v.status, ...base });
        L.push({ id: `e:${v.id}`, tipo: 'estorno', valor: -pg, data: quando, competencia: mesDe(quando), dataPagamento: dataPagamento(quando), status: v.status, ...base });
      } else if (v.datas && v.datas.quitadoEm && valor > 0) {
        L.push({ id, tipo: 'comissao', situacao: 'anulada', valor: 0, valorOriginal: valor, data: quando, status: v.status, ...base });
      }
    }
  }
  // bônus: meses fechados, pela data de compensação
  const mesAtual = mesDe(hoje), bases = new Map();
  for (const v of vendas) if (v.status === 'quitado' && v.datas && v.datas.quitadoEm && !v.vendaInterna && !cortada(v)) {
    const m = mesDe(v.datas.quitadoEm); bases.set(m, round2((bases.get(m) || 0) + baseBonusDaVenda(v)));
  }
  for (const k of pago.keys()) if (k.startsWith('b:') && !bases.has(k.slice(2))) bases.set(k.slice(2), 0);
  for (const [m, baseMes] of [...bases].sort()) {
    if (m >= mesAtual) continue;
    const id = `b:${m}`, fix = bonusPago.get(id) || { pp: params.bonusPp, meta: params.bonusMetaMensal };
    const valor = baseMes > fix.meta ? round2(fix.pp / 100 * baseMes) : 0;
    if (valor || pago.get(id)) L.push({ id, tipo: 'bonus', valor, base: baseMes, pp: fix.pp, meta: fix.meta, competencia: m, data: `${m}-01`, dataPagamento: dataPagamentoBonus(m) });
  }
  for (const a of dados.ajustes) L.push({ id: `a:${a.id}`, tipo: 'ajuste', valor: round2(a.valor), motivo: a.motivo, data: a.data, competencia: mesDe(a.data), dataPagamento: dataPagamento(a.data), ajusteId: a.id });
  // pagamento sem lançamento correspondente (segurança): vira débito
  const ids = new Set(L.map(l => l.id));
  for (const [k, v] of pago) if (!ids.has(k) && v) L.push({ id: k, tipo: 'estorno', valor: 0, data: hoje, competencia: mesAtual, dataPagamento: dataPagamento(hoje) });

  for (const l of L) {
    l.pago = pago.get(l.id) || 0;
    if (l.situacao === 'prevista' || l.situacao === 'anulada') { l.aberto = 0; continue; }
    l.aberto = round2(l.valor - l.pago);
    l.situacao = l.aberto === 0 ? 'paga' : (l.aberto < 0 ? 'debito' : 'liberada');
  }
  L.sort((a, b) => (b.data || '9999').localeCompare(a.data || '9999') || a.id.localeCompare(b.id));

  const soma = f => round2(L.reduce((s, l) => s + f(l), 0));
  const totais = {
    prevista: soma(l => (l.situacao === 'prevista' ? l.valor : 0)),
    liberada: soma(l => (l.aberto > 0 ? l.aberto : 0)),
    debito: soma(l => (l.aberto < 0 ? -l.aberto : 0)),
    paga: soma(l => l.pago),
  };
  const baseMesAtual = bases.get(mesAtual) || 0;
  const mes = {
    mes: mesAtual, vendas: baseMesAtual, meta: params.bonusMetaMensal, pp: params.bonusPp,
    falta: round2(Math.max(0, params.bonusMetaMensal - baseMesAtual + 0.01)),
    bonusPrevisto: baseMesAtual > params.bonusMetaMensal ? round2(params.bonusPp / 100 * baseMesAtual) : 0,
  };
  const conta = { lancamentos: L, totais, mes, encerramento: enc };
  conta.proximo = proximoPagamento(conta, hoje);
  return conta;
}

/** o que entraria num pagamento na data: liberados até a data, menos os débitos (até zerar) */
export function propostaPagamento(conta, data) {
  const pos = conta.lancamentos.filter(l => l.aberto > 0 && l.dataPagamento <= data);
  const neg = conta.lancamentos.filter(l => l.aberto < 0).sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  const bruto = round2(pos.reduce((s, l) => s + l.aberto, 0));
  let resta = bruto;
  const itens = pos.map(l => ({ lancId: l.id, valor: l.aberto, ...(l.tipo === 'bonus' ? { pp: l.pp, meta: l.meta, base: l.base } : {}) }));
  for (const l of neg) {
    if (resta <= 0) break;
    const usa = round2(Math.min(resta, -l.aberto));
    itens.push({ lancId: l.id, valor: -usa });
    resta = round2(resta - usa);
  }
  const compensado = round2(bruto - resta);
  const debitoTotal = round2(neg.reduce((s, l) => s - l.aberto, 0));
  return { data, prazoNF: prazoNF(data), itens, bruto, compensado, total: resta, debitoRestante: round2(debitoTotal - compensado) };
}

export function proximoPagamento(conta, hoje) {
  for (const d of proximasDatas(hoje, 4)) {
    const p = propostaPagamento(conta, d);
    if (p.total > 0) return { data: d, prazoNF: p.prazoNF, valor: p.total, compensado: p.compensado };
  }
  return null;
}

/* ---------- ações do Admin ---------- */
export async function registrarPagamento({ vid, conta, data, nf, obs, por }) {
  const p = propostaPagamento(conta, data);
  if (!(p.total > 0)) return { error: 'Não há comissão a pagar até essa data.' };
  const dados = await getDadosComissao(vid);
  const pg = { id: newId(), data, nf: String(nf || '').slice(0, 40), obs: String(obs || '').slice(0, 300), itens: p.itens, total: p.total, compensado: p.compensado, em: new Date().toISOString(), por };
  dados.pagamentos.push(pg);
  await saveDados(vid, dados);
  return { pagamento: pg };
}
export async function excluirPagamento(vid, id) {
  const dados = await getDadosComissao(vid);
  const ultimo = dados.pagamentos[dados.pagamentos.length - 1];
  if (!ultimo || ultimo.id !== id) return { error: 'Só é possível desfazer o último pagamento registrado.' };
  dados.pagamentos.pop();
  await saveDados(vid, dados);
  return { ok: true };
}
export async function lancarAjuste({ vid, valor, motivo, hoje = hojeSP(), por }) {
  const v = round2(Number(valor));
  if (!Number.isFinite(v) || v === 0 || Math.abs(v) > 1e7) return { error: 'Informe um valor diferente de zero.' };
  const m = String(motivo || '').trim().slice(0, 300);
  if (m.length < 3) return { error: 'Explique o motivo do ajuste.' };
  const dados = await getDadosComissao(vid);
  const a = { id: newId(), valor: v, motivo: m, data: hoje, em: new Date().toISOString(), por };
  dados.ajustes.push(a);
  await saveDados(vid, dados);
  return { ajuste: a };
}
export async function excluirAjuste(vid, id) {
  const dados = await getDadosComissao(vid);
  if (dados.pagamentos.some(p => p.itens.some(i => i.lancId === `a:${id}`))) return { error: 'Esse ajuste já entrou num pagamento. Lance um ajuste contrário.' };
  const antes = dados.ajustes.length;
  dados.ajustes = dados.ajustes.filter(a => a.id !== id);
  if (dados.ajustes.length === antes) return { error: 'Ajuste não encontrado.' };
  await saveDados(vid, dados);
  return { ok: true };
}
export const valorPagoDe = (dados, lancId) => round2(dados.pagamentos.reduce((s, p) => s + p.itens.filter(i => i.lancId === lancId).reduce((t, i) => t + i.valor, 0), 0));

/* ---------- extrato ---------- */
const NOME_MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const mesNome = m => `${NOME_MES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
export const brlTxt = n => 'R$ ' + round2(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const pctTxt = n => String(n).replace('.', ',') + '%';
function ultimoDiaDoMes(m) { const [y, mm] = partes(m + '-01'); return fmt(y, mm, new Date(Date.UTC(y, mm, 0)).getUTCDate()); }
export function descricaoLanc(l) {
  const cli = l.cliente || 'cliente';
  if (l.tipo === 'comissao') return `Comissão da venda para ${cli}${l.vendaInterna ? ' (interna)' : ''}`;
  if (l.tipo === 'estorno') return l.status ? `Estorno: venda para ${cli} ${l.status === 'devolvido' ? 'devolvida' : 'cancelada'}` : 'Estorno';
  if (l.tipo === 'bonus') return `Bônus de ${mesNome(l.competencia)} (${pctTxt(l.pp)} sobre ${brlTxt(l.base)})`;
  if (l.tipo === 'ajuste') return `Ajuste: ${l.motivo || ''}`;
  return 'Lançamento';
}
/**
 * Extrato do período: saldo inicial, lançamentos e pagamentos em ordem de data, saldo linha a linha e saldo final.
 * Saldo positivo: a CapsBR deve ao vendedor. Negativo: débito do vendedor.
 * de/ate opcionais (AAAA-MM-DD). interno: inclui observação e id dos pagamentos (só Admin).
 */
export function montarExtrato({ conta, dados, de = '', ate = '', interno = false }) {
  de = dataValida(de) ? de : ''; ate = dataValida(ate) ? ate : '';
  const ev = [];
  for (const l of conta.lancamentos) {
    if (l.situacao === 'prevista' || l.situacao === 'anulada' || !l.valor) continue;
    ev.push({
      data: l.tipo === 'bonus' ? ultimoDiaDoMes(l.competencia) : l.data, ordem: 0, tipo: l.tipo, descricao: descricaoLanc(l), valor: round2(l.valor),
      vendaId: l.vendaId || null, situacao: l.situacao, pagarAte: l.situacao === 'paga' ? null : l.dataPagamento || null,
    });
  }
  for (const pg of dados.pagamentos) {
    ev.push({
      data: pg.data, ordem: 1, tipo: 'pagamento', valor: round2(-pg.total), nf: pg.nf || '',
      descricao: `Pagamento${pg.nf ? ` (NF ${pg.nf})` : ''}${pg.compensado ? `, com ${brlTxt(pg.compensado)} de débito descontado` : ''}`,
      ...(interno ? { obs: pg.obs || '', pagamentoId: pg.id } : {}),
    });
  }
  ev.sort((a, b) => a.data.localeCompare(b.data) || a.ordem - b.ordem);
  let saldo = 0, saldoInicial = 0;
  const linhas = [], tot = { creditos: 0, debitos: 0, pagamentos: 0 };
  for (const { ordem, ...e } of ev) {
    if (ate && e.data > ate) continue;
    saldo = round2(saldo + e.valor);
    if (de && e.data < de) { saldoInicial = saldo; continue; }
    linhas.push({ ...e, saldo });
    if (e.tipo === 'pagamento') tot.pagamentos -= e.valor; else if (e.valor > 0) tot.creditos += e.valor; else tot.debitos -= e.valor;
  }
  const previstas = conta.lancamentos.filter(l => l.situacao === 'prevista').map(l => ({ vendaId: l.vendaId, cliente: l.cliente, status: l.status, valor: l.valor }));
  return {
    de, ate, saldoInicial, saldoFinal: saldo, linhas, previstas,
    totais: { creditos: round2(tot.creditos), debitos: round2(tot.debitos), pagamentos: round2(tot.pagamentos), previstas: round2(previstas.reduce((s, p) => s + p.valor, 0)) },
  };
}

/** visão do vendedor da própria conta: sem nomes de quem lançou */
export function contaParaVendedor(conta) {
  const campos = ['id', 'tipo', 'situacao', 'valor', 'pago', 'aberto', 'data', 'competencia', 'dataPagamento', 'vendaId', 'cliente', 'produtos', 'status', 'motivo', 'base', 'pp', 'meta', 'valorOriginal', 'vendaInterna'];
  return {
    totais: conta.totais, mes: conta.mes, proximo: conta.proximo,
    lancamentos: conta.lancamentos.map(l => Object.fromEntries(campos.filter(k => l[k] !== undefined).map(k => [k, l[k]]))),
  };
}
