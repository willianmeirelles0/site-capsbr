/* Registro de vendas da área do vendedor.

   Status: rascunho → aguardando_sinal → sinal_pago → em_producao → faturado
           → quitado, ou cancelado / devolvido.
   - O vendedor cria e edita rascunhos, envia (aguardando_sinal) e cancela
     enquanto não houver sinal pago. Nunca marca pagamento, faturado nem quitado.
   - O Admin muda para qualquer status. "quitado" exige a data de compensação
     (é ela que define o calendário da comissão e o mês do bônus).
   - Os itens só mudam no rascunho. Ao sair do rascunho, preços e comissão
     ficam congelados: mudar custo ou preço depois não altera a venda.
   - Desconto acima do automático vai para aprovação, como nas propostas.

   Dados do cliente pertencem à CapsBR. O vendedor vê o documento mascarado
   depois que a venda sai do rascunho, e o endereço (exigido pela nota fiscal)
   só enquanto a venda ainda pode ser corrigida; depois, só cidade e UF. */
import crypto from 'node:crypto';
import { clean } from '../../admin/validate.js';
import { kvGet, kvSet, kvDel, kvSadd, kvSrem, kvSmembers } from './store.js';
import { calcularPedido, resumoPedidoVendedor, round2 } from './comercial.js';
import { parseItensVendedor } from './propvendedor.js';
import { dataValida, hojeSP } from './comissoes.js';

const KEY = id => `capsbr:venda:${id}`;
const INDEX = 'capsbr:vendas';
const newId = () => crypto.randomBytes(6).toString('base64url');
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export const STATUS = ['rascunho', 'aguardando_sinal', 'sinal_pago', 'em_producao', 'faturado', 'quitado', 'cancelado', 'devolvido'];
export const STATUS_NOME = {
  rascunho: 'Rascunho', aguardando_sinal: 'Aguardando sinal', sinal_pago: 'Sinal pago', em_producao: 'Em produção',
  faturado: 'Faturado', quitado: 'Quitado', cancelado: 'Cancelado', devolvido: 'Devolvido',
};
export const FORMAS = { pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', transferencia: 'Transferência', outro: 'Outro' };
const DATA_DO_STATUS = { aguardando_sinal: 'enviadaEm', sinal_pago: 'sinalEm', em_producao: 'producaoEm', faturado: 'faturadoEm', quitado: 'quitadoEm', cancelado: 'canceladoEm', devolvido: 'devolvidoEm' };

/* ---------- armazenamento ---------- */
export async function getVenda(id) { return id ? parseJSON(await kvGet(KEY(id))) : null; }
export async function saveVenda(doc) { await kvSet(KEY(doc.id), JSON.stringify(doc)); await kvSadd(INDEX, doc.id); }
export async function deleteVenda(id) { await kvDel(KEY(id)); await kvSrem(INDEX, id); }
export async function listVendas() {
  const ids = await kvSmembers(INDEX);
  const docs = await Promise.all(ids.map(getVenda));
  return docs.filter(Boolean).sort((a, b) => (b.datas.atualizadaEm || '').localeCompare(a.datas.atualizadaEm || ''));
}

/* ---------- cliente ---------- */
const digitos = s => String(s || '').replace(/\D/g, '');
function cpfOk(d) {
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (const n of [9, 10]) {
    let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    if ((s * 10 % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}
function cnpjOk(d) {
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = n => { const w = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]; const s = w.reduce((t, x, i) => t + x * Number(d[i]), 0) % 11; return s < 2 ? 0 : 11 - s; };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}
export const documentoValido = s => { const d = digitos(s); return d.length === 11 ? cpfOk(d) : cnpjOk(d); };
export function formatarDocumento(s) {
  const d = digitos(s);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return String(s || '').trim().slice(0, 20);
}
export function mascararDocumento(s) {
  const d = digitos(s);
  if (d.length === 11) return `***.${d.slice(3, 6)}.***-**`;
  if (d.length === 14) return `**.${d.slice(2, 5)}.***/****-${d.slice(12)}`;
  return d ? '***' : '';
}
export const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
export const formatarCep = s => { const d = digitos(s).slice(0, 8); return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : d; };
function parseEndereco(e) {
  if (!e || typeof e !== 'object') return null;
  const uf = clean(e.uf, 2).toUpperCase();
  const out = {
    cep: formatarCep(e.cep), logradouro: clean(e.logradouro, 120), numero: clean(e.numero, 20), complemento: clean(e.complemento, 60),
    bairro: clean(e.bairro, 60), cidade: clean(e.cidade, 60), uf: UFS.includes(uf) ? uf : '',
  };
  return Object.values(out).some(Boolean) ? out : null;
}
/** inscrição estadual: só dígitos, ou ISENTO */
const parseIe = s => { const t = clean(s, 20).toUpperCase(); return /ISENT/.test(t) ? 'ISENTO' : digitos(t).slice(0, 14); };
export const enderecoCompleto = e => !!(e && digitos(e.cep).length === 8 && e.logradouro && e.numero && e.bairro && e.cidade && UFS.includes(e.uf));
/** c: dados enviados; anterior: cliente já salvo (endereço e IE ausentes no envio continuam como estavam) */
function parseCliente(c = {}, anterior = {}) {
  return {
    nome: clean(c.nome, 120),
    documento: formatarDocumento(clean(c.documento, 20)),
    contato: clean(c.contato, 80),
    email: clean(c.email, 120).toLowerCase(),
    endereco: c.endereco !== undefined ? parseEndereco(c.endereco) : (anterior.endereco || null),
    ie: c.ie !== undefined ? parseIe(c.ie) : (anterior.ie || ''),
  };
}
const parseFrete = (f = {}) => {
  const v = Number(String(f.valor ?? '').replace(',', '.'));
  return { valor: Number.isFinite(v) && v >= 0 && v <= 1e6 ? round2(v) : 0, descricao: clean(f.descricao, 120) };
};

/* ---------- montar / atualizar ---------- */
function totaisDe(resumo, frete) {
  const t = resumo.totais;
  return { produtos: t.produtos, repasses: t.repasses, frete: frete.valor, total: round2(t.total + frete.valor), comissao: t.comissao };
}

/**
 * Cria ou atualiza uma venda.
 * ator: { tipo: 'vendedor'|'admin', id, nome }. proposta: proposta de origem (já validada), opcional.
 * Fora do rascunho, só cliente, frete, forma de pagamento e origem mudam (e, para o Admin, "venda interna").
 */
export function montarVenda({ existing, body, ator, catalog, custos, params, proposta = null }) {
  const now = new Date().toISOString();
  const rascunho = !existing || existing.status === 'rascunho';
  const doc = existing ? JSON.parse(JSON.stringify(existing)) : {
    id: newId(), status: 'rascunho', vendedorId: ator.id, vendedorNome: ator.nome,
    propostaId: proposta ? proposta.id : null, historico: [{ status: 'rascunho', em: now, por: ator }], datas: { criadaEm: now },
  };
  if (body.cliente !== undefined || !existing) doc.cliente = parseCliente(body.cliente || (proposta ? { nome: proposta.cliente } : {}), (existing && existing.cliente) || {});
  if (body.origemLead !== undefined || !existing) doc.origemLead = clean(body.origemLead, 120);
  if (body.frete !== undefined || !existing) doc.frete = parseFrete(body.frete);
  if (body.formaPagamento !== undefined || !existing) doc.formaPagamento = FORMAS[body.formaPagamento] ? body.formaPagamento : (doc.formaPagamento || 'pix');
  if (body.observacao !== undefined || !existing) doc.observacao = clean(body.observacao, 400);
  if ((body.vendaInterna !== undefined) && (rascunho || ator.tipo === 'admin')) doc.vendaInterna = body.vendaInterna === true;
  if (!existing && doc.vendaInterna === undefined) doc.vendaInterna = false;
  if (!doc.cliente.nome) return { error: 'Informe o nome ou a razão social do cliente.', status: 422 };

  if (rascunho && (body.itens !== undefined || !existing)) {
    const itens = parseItensVendedor(body.itens ? body : (proposta ? { itens: proposta.itens } : body));
    if (!itens.length) return { error: 'Selecione ao menos uma fórmula com a quantidade.', status: 422 };
    const aprovadosAntes = [...((existing && existing.aprovacao && existing.aprovacao.aprovadas) || []), ...((proposta && proposta.aprovacao && proposta.aprovacao.aprovadas) || [])];
    const calc = calcularPedido({ produtos: catalog.products, site: catalog.site, custos, params, itens, aprovados: aprovadosAntes });
    if (calc.erros.length) return { error: calc.erros[0], status: 422, calculo: calc };
    const justificativa = clean(body.justificativa, 400) || (existing && existing.aprovacao && existing.aprovacao.justificativa) || '';
    if (calc.precisaAprovacao && !justificativa) return { error: 'Explique o motivo do desconto acima do automático. A venda vai para aprovação.', status: 422, calculo: calc };
    doc.itens = calc.linhas.map(l => ({ codigo: l.codigo, quantidade: l.quantidade, descontoPct: l.descontoPct, rotulo: l.rotulo }));
    doc.resumo = resumoPedidoVendedor(calc);
    if (calc.precisaAprovacao) {
      doc.aprovacao = {
        status: 'pendente', justificativa, pedidoEm: now, aprovadas: aprovadosAntes,
        linhas: calc.linhas.filter(l => l.precisaAprovacao).map(l => ({ codigo: l.codigo, quantidade: l.quantidade, descontoPct: l.descontoPct, descontoAutoPct: l.descontoAutoPct })),
      };
    } else if (aprovadosAntes.length) doc.aprovacao = { ...(doc.aprovacao || {}), status: 'aprovada', aprovadas: aprovadosAntes, linhas: [] };
    else doc.aprovacao = null;
  }
  doc.totais = totaisDe(doc.resumo, doc.frete);
  doc.datas.atualizadaEm = now;
  return { doc };
}

/** o que falta para a venda sair do rascunho */
export function pendenciasParaEnviar(doc) {
  const p = [];
  if (doc.aprovacao && doc.aprovacao.status === 'pendente') p.push('O desconto ainda está em aprovação.');
  if (doc.aprovacao && doc.aprovacao.status === 'recusada') p.push('O desconto foi recusado. Ajuste o desconto e salve de novo.');
  if (!documentoValido(doc.cliente.documento)) p.push('Informe um CPF ou CNPJ válido do cliente.');
  if (!doc.cliente.contato && !doc.cliente.email) p.push('Informe um telefone ou e-mail do cliente.');
  if (!enderecoCompleto(doc.cliente.endereco)) p.push('Informe o endereço completo do cliente (CEP, rua, número, bairro, cidade e UF). A nota fiscal exige.');
  return p;
}

/**
 * Muda o status. Vendedor: rascunho → aguardando_sinal, e cancelar até aguardando_sinal.
 * Admin: qualquer status (quitado exige data de compensação; cancelado e devolvido exigem motivo).
 * comissaoPaga: valor já pago da comissão desta venda (impede voltar uma venda paga para andamento).
 * congelar: função que recalcula a venda com preços e comissão atuais (usada ao enviar).
 */
export function mudarStatus(doc, novo, { ator, data, motivo, comissaoPaga = 0, congelar, hoje = hojeSP() }) {
  if (!STATUS.includes(novo)) return { error: 'Status inválido.' };
  if (novo === doc.status) return { error: 'A venda já está nesse status.' };
  const vendedor = ator.tipo === 'vendedor';
  if (vendedor) {
    const ok = (doc.status === 'rascunho' && (novo === 'aguardando_sinal' || novo === 'cancelado')) || (doc.status === 'aguardando_sinal' && novo === 'cancelado');
    if (!ok) return { error: 'Esse status só pode ser alterado pela CapsBR.', status: 403 };
  }
  if (comissaoPaga && !['quitado', 'cancelado', 'devolvido'].includes(novo)) return { error: 'A comissão desta venda já foi paga. Use Cancelado ou Devolvido para estornar.' };
  const out = JSON.parse(JSON.stringify(doc));
  if (doc.status === 'rascunho' && novo !== 'cancelado') {
    // recalcula com os preços e a comissão de agora e congela
    if (congelar) {
      const r = congelar(out);
      if (r.error) return { error: `Não foi possível enviar: ${r.error}` };
      Object.assign(out, r.doc);
    }
    const pend = pendenciasParaEnviar(out);
    if (pend.length) return { error: pend[0] };
  }
  const nota = clean(motivo, 300);
  if ((novo === 'cancelado' || novo === 'devolvido') && nota.length < 3) return { error: 'Informe o motivo.' };
  if (novo === 'quitado') {
    if (!dataValida(data)) return { error: 'Informe a data em que o pagamento foi compensado.' };
    if (data > hoje) return { error: 'A data de compensação não pode ser no futuro.' };
  }
  const now = new Date().toISOString();
  out.status = novo;
  const campo = DATA_DO_STATUS[novo];
  if (campo) out.datas[campo] = novo === 'quitado' ? data : (dataValida(data) && !vendedor ? data : hoje);
  if (novo !== 'quitado' && !['cancelado', 'devolvido'].includes(novo)) delete out.datas.quitadoEm;
  if (novo === 'rascunho') { for (const k of Object.values(DATA_DO_STATUS)) delete out.datas[k]; }
  if (novo === 'cancelado' || novo === 'devolvido') out.motivo = nota;
  out.historico = [...(out.historico || []), { status: novo, em: now, por: ator, ...(nota ? { nota } : {}), ...(novo === 'quitado' ? { data } : {}) }].slice(-50);
  out.datas.atualizadaEm = now;
  return { doc: out };
}

/* ---------- LGPD ---------- */
export const ANONIMO = 'Cliente anonimizado';
export const documentoDigitos = s => digitos(s);
/** vendas do mesmo titular: mesmo CPF/CNPJ; sem documento, só a própria venda */
export function vendasDoTitular(venda, todas) {
  const d = digitos(venda.cliente && venda.cliente.documento);
  return d ? todas.filter(v => digitos(v.cliente && v.cliente.documento) === d) : [venda];
}
/** troca os dados pessoais do cliente; valores, datas e comissão continuam iguais */
export function anonimizarVenda(doc, quando = new Date().toISOString()) {
  const out = JSON.parse(JSON.stringify(doc));
  out.cliente = { nome: ANONIMO, documento: '', contato: '', email: '', endereco: null, ie: '' };
  out.observacao = '';
  out.anonimizadaEm = quando;
  return out;
}

/* ---------- visões ---------- */
const CAMPOS_LINHA = ['codigo', 'titulo', 'quantidade', 'rotulo', 'descontoPct', 'descontoAutoPct', 'precisaAprovacao', 'precoUnit', 'produtos', 'rotuloImpresso', 'anvisa', 'arte', 'total', 'comissaoPct', 'comissaoValor'];
const so = (o, campos) => Object.fromEntries(campos.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

/** o vendedor vê a própria venda: sem dados internos e com o documento mascarado fora do rascunho */
const CORRIGIVEL = ['rascunho', 'aguardando_sinal', 'sinal_pago', 'em_producao'];
export function vendaParaVendedor(doc, { comissao } = {}) {
  const c = doc.cliente || {};
  const corrigivel = CORRIGIVEL.includes(doc.status);
  return {
    id: doc.id, status: doc.status, propostaId: doc.propostaId || null,
    cliente: {
      nome: c.nome, contato: c.contato, email: c.email, documento: doc.status === 'rascunho' ? c.documento : mascararDocumento(c.documento),
      endereco: c.endereco ? (corrigivel ? c.endereco : { cidade: c.endereco.cidade, uf: c.endereco.uf }) : null,
      ie: corrigivel ? (c.ie || '') : (c.ie ? '***' : ''),
    },
    origemLead: doc.origemLead, formaPagamento: doc.formaPagamento, vendaInterna: !!doc.vendaInterna, observacao: doc.observacao || '',
    frete: doc.frete, itens: doc.itens,
    linhas: ((doc.resumo && doc.resumo.linhas) || []).map(l => so(l, CAMPOS_LINHA)),
    totais: { ...doc.totais, comissao: comissao !== undefined ? comissao : doc.totais.comissao },
    aprovacao: doc.aprovacao ? { status: doc.aprovacao.status, justificativa: doc.aprovacao.justificativa || '', nota: doc.aprovacao.nota || '' } : null,
    motivo: doc.motivo || '',
    datas: doc.datas,
    historico: (doc.historico || []).map(h => ({ status: h.status, em: h.em, quem: h.por && h.por.tipo === 'admin' ? 'CapsBR' : h.por && h.por.tipo === 'sistema' ? (h.por.nome || 'Sistema') : 'Você', nota: h.nota || '' })),
    pendencias: doc.status === 'rascunho' ? pendenciasParaEnviar(doc) : [],
  };
}
