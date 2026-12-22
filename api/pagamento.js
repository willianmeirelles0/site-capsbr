/* Pagamento do cliente (público, sem login).
   GET  ?r=status&c=..&t=..[&transaction_nsu=..&slug=..&receipt_url=..]
        → dados mínimos da cobrança para a página /pagamento.html. Quando o
          cliente volta da InfinitePay com os dados da transação, consulta a
          InfinitePay antes de responder.
   POST ?r=webhook&c=..&t=..   → aviso da InfinitePay. Só dispara a consulta
          (payment_check); o corpo do aviso nunca é tomado como prova de pagamento.

   O token t é um HMAC do id da cobrança com PAGAMENTOS_SECRET: sem ele, nada
   é mostrado nem consultado. Nenhuma resposta traz dados do cliente; quando
   pago, vai junto o WhatsApp público da CapsBR (o mesmo do site). */
import { json } from './_lib/auth.js';
import { storeKind } from './_lib/store.js';
import { audit } from './_lib/audit.js';
import { getCatalog } from './_lib/catalog.js';
import { registrarAbertura } from './_lib/atividade.js';
import {
  getCobranca, tokenValido, pagamentosConfigurado, processarInfinitePay, refPedido, reciboOk, ErroPagamento, SISTEMA, expirada,
} from './_lib/cobrancas.js';

const params = req => new URL(req.url).searchParams;
const naoEncontrada = () => json({ error: 'Cobrança não encontrada.' }, 404);

async function carregar(req) {
  if (!pagamentosConfigurado() || storeKind() === 'none') return { erro: json({ error: 'Pagamentos indisponíveis no momento.' }, 503) };
  const sp = params(req), id = (sp.get('c') || '').slice(0, 40);
  if (!tokenValido(id, sp.get('t') || '')) return { erro: naoEncontrada() };
  const cob = await getCobranca(id);
  return cob ? { cob } : { erro: naoEncontrada() };
}

function publico(cob, extra = {}) {
  const out = {
    ref: refPedido(cob.vendaId), descricao: cob.descricao, valor: cob.valor, metodo: cob.metodo,
    status: ['pago', 'cancelada', 'estornada'].includes(cob.status) ? cob.status : expirada(cob) ? 'expirada' : 'pendente',
    pagoData: cob.status === 'pago' ? cob.pagoData : null,
  };
  if (out.status === 'pendente' && cob.metodo === 'pix' && cob.pix) out.pix = { codigo: cob.pix.codigo, nome: cob.pix.nome };
  if (out.status === 'pendente' && cob.metodo === 'infinitepay' && cob.infinitepay && cob.infinitepay.url) out.checkout = cob.infinitepay.url;
  const recibo = cob.infinitepay && cob.infinitepay.receiptUrl;
  if (out.status === 'pago' && recibo && reciboOk(recibo)) out.recibo = recibo;
  return { ...out, ...extra };
}
/** WhatsApp público da CapsBR (o mesmo do site), para o cliente avisar que pagou */
async function comWhatsapp(out) {
  if (out.status !== 'pago') return out;
  try {
    const wa = String(((await getCatalog()).catalog.site || {}).whatsapp || '').replace(/\D/g, '');
    if (/^\d{10,15}$/.test(wa)) out.whatsapp = wa;
  } catch { }
  return out;
}

async function registrar(res, origem) {
  if (res.estado === 'pago') await audit({ ator: SISTEMA, acao: 'cobranca.paga', alvo: `venda ${res.cob.vendaId}`, detalhe: `cobrança ${res.cob.id} (${origem})${res.venda && res.venda.passos.length ? `, venda: ${res.venda.passos.join(', ')}` : ''}${res.aEstornar ? ', venda cancelada: estornar no app da InfinitePay' : ''}` });
  if (res.estado === 'divergente') await audit({ ator: SISTEMA, acao: 'cobranca.divergente', alvo: `venda ${res.cob.vendaId}`, resultado: 'bloqueada', detalhe: `cobrança ${res.cob.id}: valor pago diferente do cobrado` });
}

export async function GET(req) {
  try {
    if (params(req).get('r') !== 'status') return json({ error: 'Rota desconhecida.' }, 404);
    const { cob, erro } = await carregar(req);
    if (erro) return erro;
    const sp = params(req), tx = sp.get('transaction_nsu'), slug = sp.get('slug') || sp.get('invoice_slug');
    // a página manda a=1 só quando o cliente abre o link (não na volta da InfinitePay nem nas novas tentativas)
    if (sp.get('a') === '1' && sp.get('interno') !== '1' && !tx) {
      try { await registrarAbertura({ tipo: 'pagamento', ref: cob.id, vendaId: cob.vendaId, vendedorId: cob.vendedorId || null }); } catch (err) { console.error('[pagamento] abertura', err.message); }
    }
    if (cob.metodo === 'infinitepay' && !['pago', 'estornada'].includes(cob.status) && tx && slug) {
      try {
        const res = await processarInfinitePay(cob, { transactionNsu: tx, slug, receiptUrl: sp.get('receipt_url') }, { origem: 'retorno' });
        await registrar(res, 'retorno do cliente');
        return json(await comWhatsapp(publico(res.cob || cob, { confirmando: res.estado !== 'pago' && res.estado !== 'ja_pago' })));
      } catch (err) {
        if (!(err instanceof ErroPagamento)) throw err;
        return json(publico(cob, { confirmando: true }));
      }
    }
    return json(await comWhatsapp(publico(cob)));
  } catch (err) {
    console.error('[pagamento]', err.message);
    return json({ error: 'Erro interno. Tente de novo.' }, 500);
  }
}

export async function POST(req) {
  try {
    if (params(req).get('r') !== 'webhook') return json({ error: 'Rota desconhecida.' }, 404);
    const { cob, erro } = await carregar(req);
    if (erro) return erro;
    let body = {};
    try { body = await req.json(); } catch { }
    if (!body || typeof body !== 'object') body = {};
    if (body.order_nsu && String(body.order_nsu) !== cob.id) return json({ error: 'Aviso não corresponde à cobrança.' }, 422);
    const res = await processarInfinitePay(cob, {
      transactionNsu: body.transaction_nsu, slug: body.invoice_slug || body.slug, receiptUrl: body.receipt_url,
    }, { origem: 'webhook' });
    await registrar(res, 'aviso da InfinitePay');
    // 400 pede para a InfinitePay reenviar o aviso mais tarde
    // (ainda em processamento, ou a consulta ainda não mostra o pagamento)
    if (res.estado === 'ocupada' || res.estado === 'nao_pago') return json({ ok: false, estado: res.estado }, 400);
    return json({ ok: true, estado: res.estado });
  } catch (err) {
    if (err instanceof ErroPagamento) return json({ ok: false, error: err.message }, 400);
    console.error('[pagamento]', err.message);
    return json({ ok: false, error: 'Erro interno.' }, 500);
  }
}
