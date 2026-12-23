/* CapsBR · vendas no Tiny ERP (Fase 4B e 4C)

   4B: o pedido vai para o Tiny quando a venda chega em "Sinal pago" (sem nota).
   A nota só nasce quando o cliente pagou tudo, e em duas etapas:
     1. "Gerar nota no Tiny": cria a nota no Tiny como rascunho (Pendente), para conferir;
     2. "Emitir nota": manda para a SEFAZ.
   Nota cancelada gera multa, então nada aqui cria uma segunda nota para a mesma venda:
     - trava por venda (duas pessoas ou dois cliques ao mesmo tempo);
     - a venda guarda a nota antes e depois de cada chamada ("gerando", "emitindo");
     - antes de gerar, pergunta ao Tiny se o pedido já tem nota (e adota a que existir);
     - antes de emitir, confere se não há outra nota autorizada para o pedido;
     - uma chamada sem resposta nunca é repetida às cegas: primeiro consulta o Tiny.
   Quando a nota é autorizada, a venda vira "Faturado" e, paga por inteiro, "Quitado".

   4C: cada pagamento confirmado vira uma conta a receber já baixada no Tiny.

   Nada de custo, fornecedor ou comissão vai para o Tiny. */
import { kvGet, kvSet, kvDel, kvIncr } from './store.js';
import { tinyApi, ErroTiny, incerto, estaConectado, getMapaProdutos, saveMapaProdutos } from './tiny.js';
import { getVenda, saveVenda, listVendas, mudarStatus, documentoValido, enderecoCompleto } from './vendas.js';
import { getCobranca, saveCobranca, listCobrancas, cobrancasDaVenda, resumoPagamento, atualizarVenda } from './cobrancas.js';
import { hojeSP } from './comissoes.js';

const CFG_KEY = 'capsbr:tiny:vendas';
const LOCK = (tipo, id) => `capsbr:tiny:lock:${tipo}:${id}`;
const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const round2 = n => Math.round(Number(n) * 100) / 100;
const digitos = s => String(s || '').replace(/\D/g, '');
export const TINY = { tipo: 'sistema', id: 'tiny', nome: 'Tiny ERP' };
const INCERTO_MS = 3 * 60 * 1000; // depois disso, uma chamada sem resposta é tratada como não feita (após consultar o Tiny)

/* ---------- situação das notas no Tiny ---------- */
export const NOTA_SITUACAO = {
  1: 'Pendente', 2: 'Emitida', 3: 'Cancelada', 4: 'Enviada, aguardando recibo', 5: 'Rejeitada',
  6: 'Autorizada', 7: 'Emitida (DANFE)', 8: 'Registrada', 9: 'Enviada, aguardando protocolo', 10: 'Denegada',
};
export const autorizada = s => [2, 6, 7].includes(Number(s));
export const aguardandoSefaz = s => [4, 8, 9].includes(Number(s));
export const podeEmitir = s => [1, 5].includes(Number(s));
const encerradaNota = s => [3, 10].includes(Number(s));

/* ---------- configuração ---------- */
export const CFG_PADRAO = {
  pedidosAtivo: false, pedidosDesde: null, frete: 'diluido',
  contasAtivo: false, contasDesde: null,
  formaPix: null, formaCartao: null, categoria: null, enviarEmail: false,
};
export async function getCfgVendas() { return { ...CFG_PADRAO, ...(parseJSON(await kvGet(CFG_KEY)) || {}) }; }
const idOuNull = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
export async function salvarCfgVendas(body = {}) {
  const atual = await getCfgVendas();
  const out = { ...atual };
  const agora = new Date().toISOString();
  if (body.pedidosAtivo !== undefined) {
    out.pedidosAtivo = body.pedidosAtivo === true;
    // ao ligar, só as vendas que chegarem ao "Sinal pago" daqui em diante vão sozinhas
    if (out.pedidosAtivo && !atual.pedidosAtivo) out.pedidosDesde = agora;
  }
  if (body.contasAtivo !== undefined) {
    out.contasAtivo = body.contasAtivo === true;
    if (out.contasAtivo && !atual.contasAtivo) out.contasDesde = agora;
  }
  if (body.frete !== undefined) out.frete = body.frete === 'destacado' ? 'destacado' : 'diluido';
  for (const k of ['formaPix', 'formaCartao', 'categoria']) if (body[k] !== undefined) out[k] = idOuNull(body[k]);
  if (body.enviarEmail !== undefined) out.enviarEmail = body.enviarEmail === true;
  await kvSet(CFG_KEY, JSON.stringify(out));
  return out;
}

/** formas de recebimento e categorias do Tiny (para os campos do card) */
export async function opcoesTiny() {
  const [f, c] = await Promise.all([
    tinyApi('GET', '/formas-recebimento?situacao=1&limit=100'),
    tinyApi('GET', '/categorias-receita-despesa?limit=100'),
  ]);
  return {
    formas: (f.itens || []).map(x => ({ id: x.id, nome: x.nome })),
    categorias: (c.itens || []).map(x => ({ id: x.id, nome: [x.grupo, x.descricao].filter(Boolean).join(' · ') })),
  };
}

/* ---------- trava ---------- */
async function comTrava(tipo, id, fn) {
  const k = LOCK(tipo, id);
  const n = await kvIncr(k, 60);
  if (n > 1) throw new ErroTiny('Esta venda já está sendo enviada ao Tiny. Aguarde alguns segundos e atualize.', { status: 409, codigo: 'ocupada' });
  try { return await fn(); } finally { await kvDel(k); }
}

/** grava só a parte do Tiny na venda (relê antes, para não atropelar outras mudanças) */
async function gravarTiny(vendaId, fn) {
  const v = await getVenda(vendaId);
  if (!v) return null;
  const tiny = fn(JSON.parse(JSON.stringify(v.tiny || {})));
  v.tiny = tiny;
  await saveVenda(v);
  return v;
}
const msg = err => (err instanceof ErroTiny ? err.message : 'Erro interno ao falar com o Tiny.');

/* ---------- contato (cliente) ---------- */
function contatoParaTiny(venda) {
  const c = venda.cliente || {}, e = c.endereco || {};
  const doc = digitos(c.documento);
  const out = {
    nome: String(c.nome || '').slice(0, 120), tipoPessoa: doc.length === 14 ? 'J' : 'F', cpfCnpj: doc,
    email: c.email || '', celular: c.contato && !/@/.test(c.contato) ? String(c.contato).slice(0, 40) : '',
    endereco: { endereco: e.logradouro || '', numero: e.numero || '', complemento: e.complemento || '', bairro: e.bairro || '', municipio: e.cidade || '', cep: digitos(e.cep), uf: e.uf || '', pais: 'Brasil' },
  };
  if (doc.length === 14) out.inscricaoEstadual = c.ie || '';
  return out;
}
/** acha o cliente no Tiny pelo CPF/CNPJ ou cria; atualiza o endereço com o da venda */
export async function garantirContato(venda) {
  const doc = digitos(venda.cliente && venda.cliente.documento);
  const dados = contatoParaTiny(venda);
  const r = await tinyApi('GET', `/contatos?cpfCnpj=${doc}&limit=10`);
  const achado = (r.itens || []).find(x => digitos(x.cpfCnpj) === doc && x.situacao !== 'E');
  if (achado) {
    const corpo = { nome: achado.nome || dados.nome, endereco: dados.endereco };
    if (dados.inscricaoEstadual !== undefined) corpo.inscricaoEstadual = dados.inscricaoEstadual;
    await tinyApi('PUT', `/contatos/${achado.id}`, corpo);
    return achado.id;
  }
  const novo = await tinyApi('POST', '/contatos', dados);
  return novo.id;
}

/* ---------- pedido ---------- */
/**
 * Monta o pedido. O preço por unidade soma tudo o que o cliente paga pela fórmula
 * (produto, rótulo, ANVISA, arte e, no modo "diluído", a parte do frete) e divide
 * pela quantidade: a CapsBR não vende rótulo nem frete separados. Os centavos do
 * arredondamento entram como desconto ou outras despesas, para o total bater.
 */
export function montarPedido(venda, { mapa, cfg }) {
  const linhas = (venda.resumo && venda.resumo.linhas) || [];
  const erros = [];
  if (!linhas.length) erros.push('A venda não tem fórmulas.');
  const total = round2((venda.totais && venda.totais.total) || 0);
  const frete = round2((venda.totais && venda.totais.frete) || 0);
  const base = linhas.reduce((s, l) => s + Number(l.total || 0), 0);
  const diluir = cfg.frete !== 'destacado' && frete > 0 && base > 0;
  const itens = [];
  let soma = 0;
  for (const l of linhas) {
    const id = mapa[String(l.codigo).toUpperCase()];
    if (!id) { erros.push(`A fórmula ${l.codigo} ainda não está cadastrada no Tiny (Admin > Parâmetros > Tiny ERP).`); continue; }
    const q = Number(l.quantidade);
    if (!(q > 0)) { erros.push(`Quantidade inválida em ${l.codigo}.`); continue; }
    const alvo = Number(l.total) + (diluir ? frete * Number(l.total) / base : 0);
    const unit = round2(alvo / q);
    soma = round2(soma + unit * q);
    itens.push({ produto: { id }, quantidade: q, valorUnitario: unit });
  }
  const freteNota = diluir || cfg.frete !== 'destacado' ? 0 : frete;
  const dif = round2(total - soma - freteNota);
  if (Math.abs(dif) > Math.max(1, total * 0.005)) erros.push('Diferença de arredondamento acima do esperado. Confira os valores da venda.');
  const corpo = {
    data: (venda.datas && venda.datas.sinalEm) || hojeSP(),
    numeroOrdemCompra: `CAPSBR-${venda.id}`,
    observacoesInternas: `Venda ${venda.id} do painel CapsBR. Vendedor: ${venda.vendedorNome || ''}.`.slice(0, 500),
    situacao: 3,
    itens,
    valorFrete: freteNota,
    valorDesconto: dif < 0 ? round2(-dif) : 0,
    valorOutrasDespesas: dif > 0 ? dif : 0,
  };
  const forma = venda.formaPagamento === 'cartao' ? cfg.formaCartao : venda.formaPagamento === 'pix' ? cfg.formaPix : null;
  if (forma) corpo.pagamento = { formaRecebimento: { id: forma } };
  if (cfg.categoria) corpo.pagamento = { ...(corpo.pagamento || {}), categoria: { id: cfg.categoria } };
  return { corpo, erros, totalPedido: round2(soma + freteNota + dif) };
}

const STATUS_PEDIDO = ['sinal_pago', 'em_producao', 'faturado', 'quitado'];
function pendenciasPedido(venda) {
  const p = [];
  if (!STATUS_PEDIDO.includes(venda.status)) p.push('O pedido só vai para o Tiny depois do sinal pago.');
  if (!documentoValido(venda.cliente && venda.cliente.documento)) p.push('Falta o CPF ou CNPJ válido do cliente.');
  if (!enderecoCompleto(venda.cliente && venda.cliente.endereco)) p.push('Falta o endereço completo do cliente.');
  return p;
}

/** acha um pedido desta venda criado numa tentativa sem resposta */
async function acharPedidoPerdido(venda) {
  const doc = digitos(venda.cliente.documento);
  const r = await tinyApi('GET', `/pedidos?cpfCnpj=${doc}&orderBy=desc&limit=10`);
  for (const it of (r.itens || []).slice(0, 10)) {
    const p = await tinyApi('GET', `/pedidos/${it.id}`);
    if (p.numeroOrdemCompra === `CAPSBR-${venda.id}`) return p;
  }
  return null;
}

/** completa os códigos que faltam no mapa (produto cadastrado direto no Tiny) */
async function mapaCompleto(venda) {
  const mapa = await getMapaProdutos();
  let mudou = false;
  for (const l of (venda.resumo && venda.resumo.linhas) || []) {
    const cod = String(l.codigo).toUpperCase();
    if (mapa[cod]) continue;
    const r = await tinyApi('GET', `/produtos?codigo=${encodeURIComponent(cod)}&limit=5`);
    const ja = (r.itens || []).find(it => String(it.sku || '').toUpperCase() === cod);
    if (ja) { mapa[cod] = ja.id; mudou = true; }
  }
  if (mudou) await saveMapaProdutos(mapa);
  return mapa;
}

/** envia o pedido ao Tiny (uma vez só). Devolve a venda atualizada. */
export async function enviarPedido(vendaId, { origem = 'admin' } = {}) {
  if (!(await estaConectado())) throw new ErroTiny('O Tiny não está conectado.', { status: 409, codigo: 'desconectado' });
  return comTrava('pedido', vendaId, async () => {
    let venda = await getVenda(vendaId);
    if (!venda) throw new ErroTiny('Venda não encontrada.', { status: 404 });
    const ped = (venda.tiny && venda.tiny.pedido) || {};
    if (ped.id) return venda;
    const pend = pendenciasPedido(venda);
    if (pend.length) {
      await gravarTiny(vendaId, t => ({ ...t, pedido: { ...ped, estado: 'pendente', erro: pend[0], em: new Date().toISOString() } }));
      throw new ErroTiny(pend[0], { status: 409, codigo: 'pendente' });
    }
    let enviou = false;
    try {
      // uma tentativa anterior ficou sem resposta: o pedido pode existir
      if (ped.estado === 'enviando') {
        const achado = await acharPedidoPerdido(venda);
        if (achado) return await gravarTiny(vendaId, t => ({ ...t, pedido: { id: achado.id, numero: String(achado.numeroPedido || ''), enviadoEm: new Date().toISOString(), origem, recuperado: true } }));
        if (Date.now() - Date.parse(ped.em || 0) < INCERTO_MS) throw new ErroTiny('O envio anterior ainda está sendo processado pelo Tiny. Tente de novo em alguns minutos.', { status: 409, codigo: 'aguarde' });
      }
      const [mapa, cfg] = await Promise.all([mapaCompleto(venda), getCfgVendas()]);
      const { corpo, erros } = montarPedido(venda, { mapa, cfg });
      if (erros.length) throw new ErroTiny(erros[0], { status: 409, codigo: 'pendente' });
      const contatoId = (venda.tiny && venda.tiny.contatoId) || await garantirContato(venda);
      corpo.idContato = contatoId;
      venda = await gravarTiny(vendaId, t => ({ ...t, contatoId, pedido: { estado: 'enviando', em: new Date().toISOString() } }));
      enviou = true;
      const r = await tinyApi('POST', '/pedidos', corpo);
      return await gravarTiny(vendaId, t => ({ ...t, pedido: { id: r.id, numero: String(r.numeroPedido || ''), enviadoEm: new Date().toISOString(), origem, valor: round2(corpo.itens.reduce((s, i) => s + i.valorUnitario * i.quantidade, 0) + corpo.valorFrete + corpo.valorOutrasDespesas - corpo.valorDesconto) } }));
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      if (err.codigo === 'aguarde') throw err;
      // incerto: o POST saiu sem resposta, ou uma tentativa anterior sem resposta ainda não foi esclarecida
      const ficouIncerto = enviou ? incerto(err) : ped.estado === 'enviando';
      await gravarTiny(vendaId, t => ({ ...t, pedido: { ...(t.pedido || {}), estado: ficouIncerto ? 'enviando' : 'erro', erro: err.message, em: ficouIncerto ? (t.pedido && t.pedido.em) : new Date().toISOString() } }));
      throw err;
    }
  });
}

/* ---------- nota fiscal ---------- */
function notaDe(n, anterior = {}) {
  return {
    ...anterior,
    id: n.id || anterior.id, numero: String(n.numero || anterior.numero || ''), serie: String(n.serie || anterior.serie || ''),
    situacao: Number(n.situacao || anterior.situacao || 1), chave: n.chaveAcesso || anterior.chave || '',
    dataEmissao: n.dataEmissao || anterior.dataEmissao || '', valor: n.valor !== undefined ? round2(n.valor) : anterior.valor,
    atualizadaEm: new Date().toISOString(),
  };
}
/** a nota não pode sair se o cliente ainda não pagou tudo */
async function exigirPagoIntegral(venda) {
  if (['cancelado', 'devolvido'].includes(venda.status)) throw new ErroTiny('Venda cancelada ou devolvida: não emita nota.', { status: 409, codigo: 'encerrada' });
  const resumo = resumoPagamento(venda, await cobrancasDaVenda(venda.id));
  if (!resumo.pagoIntegral) throw new ErroTiny(`A nota só sai com o pedido pago por inteiro. Falta receber ${resumo.saldo.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}.`, { status: 409, codigo: 'nao_pago' });
  return resumo;
}
/** outras notas do mesmo pedido no Tiny (fora as canceladas) */
async function notasDoPedido(pedidoId) {
  const r = await tinyApi('GET', `/notas?idVenda=${pedidoId}&limit=20`);
  return (r.itens || []).filter(n => !encerradaNota(n.situacao));
}

/** 1ª etapa: cria a nota no Tiny como rascunho (Pendente), só com tudo pago */
export async function gerarNota(vendaId) {
  if (!(await estaConectado())) throw new ErroTiny('O Tiny não está conectado.', { status: 409, codigo: 'desconectado' });
  let venda = await getVenda(vendaId);
  if (!venda) throw new ErroTiny('Venda não encontrada.', { status: 404 });
  await exigirPagoIntegral(venda);
  if (!(venda.tiny && venda.tiny.pedido && venda.tiny.pedido.id)) venda = await enviarPedido(vendaId, { origem: 'nota' });
  return comTrava('nota', vendaId, async () => {
    venda = await getVenda(vendaId);
    await exigirPagoIntegral(venda);
    const nota = (venda.tiny && venda.tiny.nota) || {};
    if (nota.id && encerradaNota(nota.situacao)) throw new ErroTiny(`A nota nº ${nota.numero} desta venda foi ${Number(nota.situacao) === 3 ? 'cancelada' : 'denegada'}. Para uma nova nota, faça direto no Tiny e confira antes de emitir.`, { status: 409, codigo: 'cancelada' });
    if (nota.id) throw new ErroTiny(`Esta venda já tem nota no Tiny${nota.numero ? ` (nº ${nota.numero})` : ''}. Use Atualizar ou Emitir.`, { status: 409, codigo: 'ja_existe' });
    const pedidoId = venda.tiny.pedido.id;
    // o Tiny é a fonte da verdade: se o pedido já tem nota, adota a que existe
    const p = await tinyApi('GET', `/pedidos/${pedidoId}`);
    let existente = p.idNotaFiscal ? await tinyApi('GET', `/notas/${p.idNotaFiscal}`) : null;
    if (!existente) { const outras = await notasDoPedido(pedidoId); if (outras.length) existente = await tinyApi('GET', `/notas/${outras[0].id}`); }
    if (existente && !encerradaNota(existente.situacao)) {
      await gravarTiny(vendaId, t => ({ ...t, nota: { ...notaDe(existente), geradaEm: new Date().toISOString(), adotada: true } }));
      return sincronizarNota(vendaId, { dentroDaTrava: true });
    }
    if (nota.estado === 'gerando' && Date.now() - Date.parse(nota.em || 0) < INCERTO_MS) {
      throw new ErroTiny('A geração anterior ainda está sendo processada pelo Tiny. Clique em Atualizar em alguns minutos.', { status: 409, codigo: 'aguarde' });
    }
    await gravarTiny(vendaId, t => ({ ...t, nota: { estado: 'gerando', em: new Date().toISOString() } }));
    try {
      const r = await tinyApi('POST', `/pedidos/${pedidoId}/gerar-nota-fiscal`, { modelo: 55 });
      await gravarTiny(vendaId, t => ({ ...t, nota: { id: r.id, numero: String(r.numero || ''), serie: String(r.serie || ''), situacao: 1, geradaEm: new Date().toISOString() } }));
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      // sem resposta: fica "gerando" e a próxima tentativa consulta o Tiny antes de qualquer coisa
      if (!incerto(err)) await gravarTiny(vendaId, t => ({ ...t, nota: { estado: 'erro', erro: err.message, em: new Date().toISOString() } }));
      else await gravarTiny(vendaId, t => ({ ...t, nota: { ...(t.nota || {}), erro: err.message } }));
      throw err;
    }
    return sincronizarNota(vendaId, { dentroDaTrava: true });
  });
}

/** 2ª etapa: manda a nota (já conferida) para a SEFAZ */
export async function emitirNota(vendaId, { confirmarValor = false } = {}) {
  if (!(await estaConectado())) throw new ErroTiny('O Tiny não está conectado.', { status: 409, codigo: 'desconectado' });
  return comTrava('nota', vendaId, async () => {
    const venda = await getVenda(vendaId);
    if (!venda) throw new ErroTiny('Venda não encontrada.', { status: 404 });
    await exigirPagoIntegral(venda);
    const nota = (venda.tiny && venda.tiny.nota) || {};
    if (!nota.id) throw new ErroTiny('Gere a nota no Tiny primeiro.', { status: 409, codigo: 'sem_nota' });
    const atual = await tinyApi('GET', `/notas/${nota.id}`);
    const sit = Number(atual.situacao);
    await gravarTiny(vendaId, t => ({ ...t, nota: { ...notaDe(atual, t.nota), estado: '' } }));
    if (autorizada(sit) || aguardandoSefaz(sit)) return sincronizarNota(vendaId, { dentroDaTrava: true });
    if (!podeEmitir(sit)) throw new ErroTiny(`A nota está "${NOTA_SITUACAO[sit] || sit}" no Tiny e não pode ser emitida.`, { status: 409, codigo: 'situacao' });
    // nunca duas notas autorizadas para o mesmo pedido
    const outra = (await notasDoPedido(venda.tiny.pedido.id)).find(n => String(n.id) !== String(nota.id) && (autorizada(n.situacao) || aguardandoSefaz(n.situacao)));
    if (outra) throw new ErroTiny(`O pedido já tem outra nota no Tiny (nº ${outra.numero}). Nada foi emitido. Confira no Tiny.`, { status: 409, codigo: 'outra_nota' });
    const valorNota = round2(atual.valor), totalVenda = round2(venda.totais.total);
    if (Math.abs(valorNota - totalVenda) > 0.01 && !confirmarValor) {
      throw new ErroTiny(`O valor da nota no Tiny (${valorNota.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) é diferente do total da venda (${totalVenda.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Confira no Tiny antes de emitir.`, { status: 409, codigo: 'valor_diferente' });
    }
    const cfg = await getCfgVendas();
    await gravarTiny(vendaId, t => ({ ...t, nota: { ...t.nota, estado: 'emitindo', em: new Date().toISOString(), erro: '' } }));
    try {
      const r = await tinyApi('POST', `/notas/${nota.id}/emitir`, { enviarEmail: !!cfg.enviarEmail });
      await gravarTiny(vendaId, t => ({ ...t, nota: { ...t.nota, situacao: Number(r.situacao || t.nota.situacao), chave: r.chaveAcesso || t.nota.chave, link: r.linkAcesso || t.nota.link, estado: '', emitidaEm: new Date().toISOString() } }));
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      // sem resposta: fica "emitindo"; a situação real vem da consulta (nunca reenviamos às cegas)
      await gravarTiny(vendaId, t => ({ ...t, nota: { ...t.nota, estado: incerto(err) ? 'emitindo' : '', erro: err.message } }));
      if (!incerto(err)) throw err;
    }
    return sincronizarNota(vendaId, { dentroDaTrava: true });
  });
}

/** consulta a nota no Tiny; autorizada, a venda vira Faturado (e Quitado, se paga) */
export async function sincronizarNota(vendaId, { dentroDaTrava = false } = {}) {
  const rodar = async () => {
    let venda = await getVenda(vendaId);
    if (!venda) throw new ErroTiny('Venda não encontrada.', { status: 404 });
    let nota = (venda.tiny && venda.tiny.nota) || {};
    const pedidoId = venda.tiny && venda.tiny.pedido && venda.tiny.pedido.id;
    if (!nota.id && pedidoId) {
      // geração sem resposta: o Tiny diz se a nota existe
      const p = await tinyApi('GET', `/pedidos/${pedidoId}`);
      if (p.idNotaFiscal) {
        const n = await tinyApi('GET', `/notas/${p.idNotaFiscal}`);
        venda = await gravarTiny(vendaId, t => ({ ...t, nota: { ...notaDe(n), geradaEm: new Date().toISOString(), adotada: true } }));
        nota = venda.tiny.nota;
      } else if (nota.estado === 'gerando' && Date.now() - Date.parse(nota.em || 0) >= INCERTO_MS) {
        venda = await gravarTiny(vendaId, t => ({ ...t, nota: { estado: 'erro', erro: 'O Tiny não criou a nota. Pode gerar de novo.', em: new Date().toISOString() } }));
        return venda;
      }
    }
    if (!nota.id) return venda;
    const n = await tinyApi('GET', `/notas/${nota.id}`);
    let link = nota.link || '';
    if (autorizada(n.situacao) && !link) { try { link = (await tinyApi('GET', `/notas/${nota.id}/link`)).link || ''; } catch { /* o link vem depois */ } }
    venda = await gravarTiny(vendaId, t => {
      const nv = { ...notaDe(n, t.nota), link };
      if (autorizada(n.situacao) || encerradaNota(n.situacao) || n.situacao === 5) nv.estado = '';
      if (autorizada(n.situacao)) { nv.erro = ''; nv.autorizadaEm = nv.autorizadaEm || new Date().toISOString(); }
      return { ...t, nota: nv };
    });
    if (autorizada(n.situacao)) venda = await faturarPelaNota(venda);
    return venda;
  };
  return dentroDaTrava ? rodar() : comTrava('nota', vendaId, rodar);
}

/** nota autorizada: Faturado com a data da nota e, pago por inteiro, Quitado */
async function faturarPelaNota(venda) {
  if (!['sinal_pago', 'em_producao'].includes(venda.status)) return venda;
  const data = String(venda.tiny.nota.dataEmissao || '').slice(0, 10);
  const hoje = hojeSP();
  const r = mudarStatus(venda, 'faturado', { ator: TINY, data: /^\d{4}-\d{2}-\d{2}$/.test(data) && data <= hoje ? data : hoje, motivo: `Nota fiscal nº ${venda.tiny.nota.numero} autorizada` });
  if (r.error) return venda;
  await saveVenda(r.doc);
  await atualizarVenda(venda.id, { ator: TINY, nota: 'Pago por inteiro e nota autorizada' });
  return getVenda(venda.id);
}

/* ---------- 4C: contas a receber ---------- */
const docConta = cob => `CB${String(cob.id).slice(0, 12)}`;
const TIPO_COB = { sinal: 'Sinal', saldo: 'Saldo', livre: 'Pagamento' };
function formaDaCobranca(cob, cfg) {
  if (cob.metodo === 'pix') return cfg.formaPix;
  const cap = String((cob.infinitepay && cob.infinitepay.metodoCaptura) || '').toLowerCase();
  if (/pix/.test(cap)) return cfg.formaPix;
  if (/credit|card|cart/.test(cap)) return cfg.formaCartao;
  return null;
}
/** lança o pagamento como conta a receber e dá baixa (uma vez só) */
export async function lancarConta(cobId) {
  if (!(await estaConectado())) throw new ErroTiny('O Tiny não está conectado.', { status: 409, codigo: 'desconectado' });
  return comTrava('conta', cobId, async () => {
    let cob = await getCobranca(cobId);
    if (!cob || cob.status !== 'pago') throw new ErroTiny('Só pagamentos confirmados vão para o Tiny.', { status: 409 });
    const t = cob.tiny || {};
    if (t.contaId && t.baixadaEm) return cob;
    const venda = await getVenda(cob.vendaId);
    if (!venda) throw new ErroTiny('Venda não encontrada.', { status: 404 });
    const cfg = await getCfgVendas();
    const salvar = async patch => { const atual = await getCobranca(cobId); cob = { ...atual, tiny: { ...(atual.tiny || {}), ...patch } }; await saveCobranca(cob); return cob; };
    try {
      let contaId = t.contaId || null;
      if (!contaId && t.estado === 'criando') {
        const r = await tinyApi('GET', `/contas-receber?numeroDocumento=${docConta(cob)}&limit=5`);
        const achada = (r.itens || []).find(x => x.numeroDocumento === docConta(cob));
        if (achada) { contaId = achada.id; await salvar({ contaId, estado: '' }); }
        else if (Date.now() - Date.parse(t.em || 0) < INCERTO_MS) throw new ErroTiny('O lançamento anterior ainda está sendo processado pelo Tiny.', { status: 409, codigo: 'aguarde' });
      }
      if (!contaId) {
        if (pendenciasPedido({ ...venda, status: 'sinal_pago' }).length) throw new ErroTiny('Faltam dados do cliente (CPF/CNPJ ou endereço) para lançar no Tiny.', { status: 409, codigo: 'pendente' });
        let contatoId = venda.tiny && venda.tiny.contatoId;
        if (!contatoId) { contatoId = await garantirContato(venda); await gravarTiny(venda.id, x => ({ ...x, contatoId })); }
        const corpo = {
          data: cob.pagoData, dataVencimento: cob.pagoData, dataCompetencia: cob.pagoData, valor: round2(cob.valor),
          numeroDocumento: docConta(cob), contato: { id: contatoId }, ocorrencia: 'U',
          historico: `${TIPO_COB[cob.tipo] || 'Pagamento'} da venda ${venda.id}${venda.tiny && venda.tiny.pedido && venda.tiny.pedido.numero ? `, pedido ${venda.tiny.pedido.numero}` : ''} (${cob.metodo === 'pix' ? 'Pix direto' : 'InfinitePay'})`.slice(0, 200),
        };
        const forma = formaDaCobranca(cob, cfg);
        if (forma) corpo.formaRecebimento = forma;
        if (cfg.categoria) corpo.categoria = { id: cfg.categoria };
        await salvar({ estado: 'criando', em: new Date().toISOString(), erro: '' });
        const r = await tinyApi('POST', '/contas-receber', corpo);
        contaId = r.id;
        await salvar({ contaId, estado: '', lancadaEm: new Date().toISOString() });
      }
      await tinyApi('POST', `/contas-receber/${contaId}/baixar`, { data: cob.pagoData, valorPago: round2(cob.valor), historico: `Recebido: ${docConta(cob)}`, ...(cfg.categoria ? { categoria: { id: cfg.categoria } } : {}) });
      return await salvar({ contaId, baixadaEm: new Date().toISOString(), erro: '', estado: '' });
    } catch (err) {
      if (!(err instanceof ErroTiny)) throw err;
      if (err.codigo !== 'aguarde') {
        const atual = await getCobranca(cobId);
        const ficou = incerto(err) && atual.tiny && atual.tiny.estado === 'criando';
        await salvar({ erro: err.message, ...(ficou ? {} : { estado: '' }) });
      }
      throw err;
    }
  });
}

/* ---------- automático ---------- */
/** quando a venda chegou ao "Sinal pago" (hora exata, pelo histórico) */
function sinalPagoEm(venda) {
  const h = (venda.historico || []).filter(x => x.status === 'sinal_pago').pop();
  if (h && h.em) return h.em;
  // pulou direto para produção ou faturado: vale a primeira mudança depois do envio
  const p = (venda.historico || []).find(x => STATUS_PEDIDO.includes(x.status));
  return p ? p.em : '';
}
/** a venda entra no envio automático? (só as que tiveram sinal depois de ligar) */
export const pedidoAutomatico = (venda, cfg) => cfg.pedidosAtivo && !!cfg.pedidosDesde && STATUS_PEDIDO.includes(venda.status) && sinalPagoEm(venda) >= cfg.pedidosDesde && !(venda.tiny && venda.tiny.pedido && venda.tiny.pedido.id);
export const contaAutomatica = (cob, cfg) => cfg.contasAtivo && cob.status === 'pago' && !!cob.pagoEm && !!cfg.contasDesde && cob.pagoEm >= cfg.contasDesde && !(cob.tiny && cob.tiny.baixadaEm);

/** depois de um pagamento confirmado: pedido (se virou sinal pago) e conta a receber. Nunca falha o pagamento. */
export async function aposPagamento(cob) {
  if (!(await estaConectado())) return { feito: [] };
  const cfg = await getCfgVendas();
  const feito = [];
  const venda = await getVenda(cob.vendaId);
  try { if (venda && pedidoAutomatico(venda, cfg)) { await enviarPedido(venda.id, { origem: 'automatico' }); feito.push('pedido'); } } catch (err) { feito.push(`pedido: ${msg(err)}`); }
  try { const c = await getCobranca(cob.id); if (c && contaAutomatica(c, cfg)) { await lancarConta(c.id); feito.push('conta'); } } catch (err) { feito.push(`conta: ${msg(err)}`); }
  return { feito };
}
/** o Admin mudou o status à mão (ex.: marcou Sinal pago) */
export async function aposStatus(vendaId) {
  if (!(await estaConectado())) return null;
  const cfg = await getCfgVendas();
  const venda = await getVenda(vendaId);
  if (!venda || !pedidoAutomatico(venda, cfg)) return null;
  try { await enviarPedido(vendaId, { origem: 'automatico' }); return 'pedido'; } catch (err) { return `pedido: ${msg(err)}`; }
}

/** cron: repete o que ficou para trás, dentro de um tempo curto */
export async function cronVendasTiny({ prazoMs = 20000 } = {}) {
  const fim = Date.now() + prazoMs;
  const out = { pedidos: 0, notas: 0, faturadas: 0, contas: 0, erros: 0 };
  if (!(await estaConectado())) return { ...out, ligado: false };
  const cfg = await getCfgVendas();
  const [vendas, cobs] = await Promise.all([listVendas(), listCobrancas()]);
  for (const v of vendas) {
    if (Date.now() > fim) break;
    try {
      if (pedidoAutomatico(v, cfg) && ((v.tiny || {}).pedido || {}).estado !== 'pendente') { await enviarPedido(v.id, { origem: 'automatico' }); out.pedidos++; }
      const n = (v.tiny || {}).nota || {};
      const aberta = (n.id && !autorizada(n.situacao) && !encerradaNota(n.situacao)) || (!n.id && n.estado === 'gerando');
      if (aberta) {
        const antes = v.status;
        const depoisV = await sincronizarNota(v.id);
        out.notas++;
        if (depoisV && depoisV.status !== antes && ['faturado', 'quitado'].includes(depoisV.status)) out.faturadas++;
      }
    } catch (err) { if (!(err instanceof ErroTiny)) throw err; out.erros++; }
  }
  for (const c of cobs) {
    if (Date.now() > fim) break;
    if (!contaAutomatica(c, cfg) || (c.tiny && c.tiny.erro && /Faltam dados/.test(c.tiny.erro))) continue;
    try { await lancarConta(c.id); out.contas++; } catch (err) { if (!(err instanceof ErroTiny)) throw err; out.erros++; }
  }
  return out;
}

/* ---------- visão para o Admin ---------- */
export function tinyDaVenda(venda, cobs, resumo, cfg) {
  const t = venda.tiny || {}, n = t.nota || {};
  const pronta = resumo.pagoIntegral && !['cancelado', 'devolvido'].includes(venda.status) && !autorizada(n.situacao);
  return {
    pedido: t.pedido || null, contatoId: t.contatoId || null,
    nota: n.id || n.estado ? { ...n, situacaoNome: n.situacao ? NOTA_SITUACAO[n.situacao] || String(n.situacao) : '', autorizada: autorizada(n.situacao), aguardando: aguardandoSefaz(n.situacao), podeEmitir: !!n.id && podeEmitir(n.situacao) } : null,
    prontaParaNota: pronta,
    pendencias: pendenciasPedido(venda),
    automatico: pedidoAutomatico(venda, cfg),
    contas: cobs.filter(c => c.status === 'pago' || c.status === 'estornada').map(c => ({
      id: c.id, tipo: c.tipo, valor: c.valor, pagoData: c.pagoData || null, status: c.status,
      contaId: (c.tiny && c.tiny.contaId) || null, baixada: !!(c.tiny && c.tiny.baixadaEm), erro: (c.tiny && c.tiny.erro) || '',
      estornoNoTiny: c.status === 'estornada' && !!(c.tiny && c.tiny.contaId),
    })),
  };
}
