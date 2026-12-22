/* CapsBR · cobranças ao cliente (Fase 3)
   Bloco "Pagamentos do cliente" usado no Admin (interno) e na área do vendedor.
   O vendedor gera e compartilha links; só o Admin registra recebimento à mão.
   A confirmação automática vem da InfinitePay, consultada pelo servidor. */
import { textoAbertura, rastreada } from './atividade.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dBR = s => (s ? s.slice(0, 10).split('-').reverse().join('/') : '');
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const pctTxt = n => String(n).replace('.', ',') + '%';

const ST = { pendente: ['Em aberto', 'st--aguardando_sinal'], pago: ['Pago', 'st--quitado'], cancelada: ['Cancelada', ''], expirada: ['Vencida', ''], estornada: ['Estornada', 'st--cancelado'] };
const METODO = { infinitepay: 'Link InfinitePay', pix: 'Pix direto' };
const CAPTURA = { credit_card: 'cartão de crédito', pix: 'Pix', debit_card: 'cartão de débito' };
const ESTADO = {
  pago: 'Pagamento confirmado pela InfinitePay.',
  ja_pago: 'Esta cobrança já estava paga.',
  nao_pago: 'A InfinitePay ainda não mostra este pagamento.',
  sem_aviso: 'A InfinitePay ainda não avisou nenhum pagamento deste link.',
  divergente: 'A InfinitePay mostra um valor pago menor que o cobrado. A CapsBR vai conferir.',
  limite: 'Muitas consultas seguidas. Tente de novo em alguns minutos.',
  ocupada: 'Esta cobrança está sendo atualizada. Tente de novo em instantes.',
  ignorado: 'Pix direto não tem consulta automática. A CapsBR confirma o recebimento.',
  estorno_detectado: 'A InfinitePay mostra este pagamento como cancelado. O estorno foi registrado.',
  segue_pago: 'A InfinitePay ainda mostra este pagamento como pago.',
  estornada_segue_paga: 'A InfinitePay ainda mostra este pagamento como pago, apesar do estorno registrado aqui.',
  confirmado: 'A InfinitePay confirma que este pagamento não está mais ativo.',
  indefinido: 'A InfinitePay não deu uma resposta clara. Veja os detalhes da consulta.',
};
const CONCLUSAO = { pago: 'pago', estornado: 'não está mais pago (cancelado ou estornado)', indefinido: 'resposta sem conclusão' };
const dataHora = iso => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/* ---------- utilidades ---------- */
export async function copiar(txt) {
  try { await navigator.clipboard.writeText(txt); return true; } catch {
    const t = document.createElement('textarea');
    t.value = txt; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.append(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { }
    t.remove(); return ok;
  }
}
let qrLib = null;
export function carregarQR() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (!qrLib) qrLib = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/assets/vendor/qrcode.min.js';
    s.onload = () => res(window.qrcode); s.onerror = rej;
    document.head.append(s);
  });
  return qrLib;
}
export async function qrSvg(txt) {
  const qrcode = await carregarQR();
  const q = qrcode(0, 'M'); q.addData(txt); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
function telefoneWa(contato) {
  const d = String(contato || '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) return '55' + d;
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d;
  return '';
}
// gerada antes de hoje: o envio vira lembrete
const ehReenvio = c => String(c.criadaEm || '').slice(0, 10) < hoje();
function mensagem(c, cliente) {
  const nome = String((cliente && cliente.nome) || '').trim().split(/\s+/)[0];
  // sempre a página da CapsBR: ela conta a abertura e leva o cliente direto à InfinitePay
  const link = c.paginaCliente || c.link;
  const como = c.metodo === 'pix' ? 'Pelo link você vê o QR Code e o Pix copia e cola' : 'Pelo link você paga no Pix ou em até 12x no cartão';
  const vence = c.expiraEm ? ` O link vale até ${dBR(c.expiraEm)}.` : '';
  const ref = `do seu pedido CapsBR: ${c.descricao.charAt(0).toLowerCase()}${c.descricao.slice(1)}, no valor de ${brl(c.valor)}`;
  if (ehReenvio(c)) return `Olá${nome ? ', ' + nome : ''}! Passando para lembrar do pagamento ${ref}. ${como}: ${link}${vence} Qualquer dúvida, é só me chamar por aqui.`;
  return `Olá${nome ? ', ' + nome : ''}! Segue o pagamento ${ref}. ${como}: ${link}${vence}`;
}
const WA_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3z"/></svg>';
const waBtn = c => `<button type="button" class="btn btn--sm btn--wa" data-c="wa">${WA_IC}${ehReenvio(c) ? 'Reenviar' : 'Enviar'} no WhatsApp</button>`;

/* ---------- painel ---------- */
/**
 * box: elemento; opts: { api, rota, vendaId, interno, cliente, toast, sessaoExpirou, onMudou }
 * api(path, { method, body }) → { ok, status, data }
 */
export function painelCobrancas(box, opts) {
  const st = { p: null, form: { tipo: 'sinal', metodo: 'infinitepay', valor: '', descricao: '' }, qr: new Set(), receber: null, estornar: null, ocupado: false };
  const url = r => `${opts.rota}?r=${r}`;
  const falhou = r => { if (opts.sessaoExpirou && opts.sessaoExpirou(r)) return true; if (!r.ok) { opts.toast(r.data.error || 'Não foi possível concluir.', 'err'); return true; } return false; };

  async function carregar() {
    const r = await opts.api(`${url('cobrancas')}&venda=${encodeURIComponent(opts.vendaId)}`).catch(() => ({ ok: false, data: {} }));
    if (opts.sessaoExpirou && opts.sessaoExpirou(r)) return;
    if (!r.ok) { box.innerHTML = `<p class="err">${esc(r.data.error || 'Erro ao carregar os pagamentos.')}</p>`; return; }
    st.p = r.data;
    if (!st.p.metodos.infinitepay && st.p.metodos.pix) st.form.metodo = 'pix';
    tipoPadrao();
    render();
  }

  // nada cobrado ainda: sinal; já tem sinal: saldo; sem saldo: outro valor
  function tipoPadrao() {
    const r = st.p.resumo, s = st.p.sugestoes;
    st.form.tipo = r.recebido + r.emAberto < 0.01 ? 'sinal' : s.saldo >= 1 ? 'saldo' : 'livre';
  }
  function linha(c) {
    const [nome, cls] = ST[c.status] || [c.status, ''];
    const acts = [];
    if (c.status === 'pendente') {
      if (c.metodo === 'infinitepay' && c.link) {
        acts.push(waBtn(c), `<button type="button" class="btn btn--sm btn--ghost" data-c="copiar">Copiar link</button>`, `<a class="btn btn--sm btn--ghost" href="${esc(c.link)}" target="_blank" rel="noopener">Abrir</a>`, `<button type="button" class="btn btn--sm btn--ghost" data-c="verificar">Verificar pagamento</button>`);
      }
      if (c.metodo === 'pix') {
        acts.push(waBtn(c), `<button type="button" class="btn btn--sm btn--ghost" data-c="copiarpix">Copiar Pix copia e cola</button>`, `<button type="button" class="btn btn--sm btn--ghost" data-c="qr">${st.qr.has(c.id) ? 'Esconder QR Code' : 'Mostrar QR Code'}</button>`, `<button type="button" class="btn btn--sm btn--ghost" data-c="copiarpag">Copiar link da página</button>`);
      }
      if (opts.interno) acts.push(`<button type="button" class="btn btn--sm btn--primary" data-c="receber">${c.metodo === 'pix' ? 'Pix recebido' : 'Registrar recebimento'}</button>`);
      acts.push(`<button type="button" class="btn btn--sm btn--danger-ghost" data-c="cancelar">Cancelar</button>`);
    }
    if (c.status === 'expirada' && c.metodo === 'infinitepay') acts.push(`<button type="button" class="btn btn--sm btn--ghost" data-c="verificar">Verificar pagamento</button>`);
    if (c.status === 'expirada' && st.p.cobravel && st.p.configurado) acts.push(`<button type="button" class="btn btn--sm btn--primary" data-c="novolink">Gerar link novo</button>`);
    if (opts.interno && c.metodo === 'infinitepay' && c.avisada && ['pago', 'estornada'].includes(c.status)) acts.push(`<button type="button" class="btn btn--sm btn--ghost" data-c="consultar">Consultar na InfinitePay</button>`);
    if (c.status === 'pago' && opts.interno) {
      acts.push(`<button type="button" class="btn btn--sm btn--ghost" data-c="estornar">Registrar estorno</button>`);
      if (c.confirmadoPor === 'admin') acts.push(`<button type="button" class="btn btn--sm btn--danger-ghost" data-c="desfazer">Desfazer recebimento</button>`);
    }
    if (c.status === 'estornada' && opts.interno) acts.push(`<button type="button" class="btn btn--sm btn--danger-ghost" data-c="desfazerestorno">Desfazer estorno</button>`);
    const info = [];
    info.push(`${esc(METODO[c.metodo] || c.metodo)}`);
    info.push(`gerada em ${dBR(c.criadaEm)}${c.criadaPor ? ' por ' + esc(c.criadaPor) : ''}`);
    if (c.status === 'pago') {
      info.push(`paga em ${dBR(c.pagoData)} (${c.confirmadoPor === 'infinitepay' ? 'confirmado pela InfinitePay' : 'registrado pela CapsBR'})`);
      if (c.metodoCaptura) info.push(CAPTURA[c.metodoCaptura] || c.metodoCaptura);
      if (c.parcelas > 1) info.push(`${c.parcelas}x`);
    }
    if (c.status === 'pendente' && c.expiraEm) info.push(`vence em ${dBR(c.expiraEm)}`);
    if (c.status === 'expirada') info.push(`venceu em ${dBR(c.expiraEm)} sem pagamento`);
    if (c.status === 'cancelada') info.push(`cancelada em ${dBR(c.canceladaEm)}${c.canceladaPor ? ' por ' + esc(c.canceladaPor) : ''}${c.motivoCancelamento ? ` (${esc(c.motivoCancelamento.toLowerCase())})` : ''}`);
    if (c.status === 'estornada') info.push(`paga em ${dBR(c.pagoData)}, estornada em ${dBR(c.estornoData)}${c.estornadoPor ? ' por ' + esc(c.estornadoPor) : ''}${c.estornoAutomatico ? ' (detectado automaticamente)' : ''}`);
    const avisos = [];
    if (c.divergente) avisos.push(`<p class="banner banner--warn">A InfinitePay mostra um valor pago menor que o cobrado.${opts.interno ? ' Confira no app da InfinitePay e, se estiver certo, registre o recebimento.' : ' A CapsBR vai conferir.'}</p>`);
    if (c.status === 'pago' && c.pagaComVendaEncerrada) avisos.push(`<p class="banner banner--warn">O cliente pagou com a venda já cancelada.${opts.interno ? ' Estorne no app da InfinitePay e depois use "Registrar estorno".' : ' A CapsBR cuida da devolução.'}</p>`);
    else if (c.status === 'pago' && c.pagaDepoisDeCancelada) avisos.push(`<p class="banner banner--warn">Esta cobrança tinha sido cancelada, mas o cliente pagou. O valor conta como recebido.${opts.interno ? ' Se não era para valer, estorne no app da InfinitePay e use "Registrar estorno".' : ''}</p>`);
    if (c.status === 'expirada') avisos.push('<p class="hint">O link venceu. Se o cliente ainda vai pagar, gere uma cobrança nova.</p>');
    const receber = st.receber === c.id ? `<div class="cob__receber">
        <label class="field"><span>Data em que o dinheiro entrou</span><input type="date" data-rc="data" value="${hoje()}" max="${hoje()}"></label>
        <label class="field"><span>Observação <i class="opt">opcional</i></span><input type="text" data-rc="obs" maxlength="200" placeholder="Ex.: conferido no extrato do banco"></label>
        <div class="field field--btn"><button type="button" class="btn btn--sm btn--primary" data-c="receberok">Confirmar recebimento</button></div>
        <div class="field field--btn"><button type="button" class="btn btn--sm btn--ghost" data-c="receberx">Voltar</button></div>
      </div>` : st.estornar === c.id ? `<div class="cob__receber">
        <p class="hint cob__full">Primeiro faça o estorno no app da InfinitePay${c.metodo === 'pix' ? ' (ou devolva o Pix pelo banco)' : ''}. Aqui você só registra que ele foi feito. Use o dia em que pediu o estorno${c.pagoData && c.pagoData < hoje() ? `, entre ${dBR(c.pagoData)} e hoje` : ' (hoje)'}, mesmo que o dinheiro volte ao cliente depois.</p>
        <label class="field"><span>Data do estorno</span><input type="date" data-rc="data" value="${hoje()}" min="${esc(c.pagoData || '')}" max="${hoje()}"></label>
        <label class="field"><span>Observação <i class="opt">opcional</i></span><input type="text" data-rc="obs" maxlength="200" placeholder="Ex.: estornado no app em 10/12"></label>
        <div class="field field--btn"><button type="button" class="btn btn--sm btn--primary" data-c="estornarok">Confirmar estorno</button></div>
        <div class="field field--btn"><button type="button" class="btn btn--sm btn--ghost" data-c="receberx">Voltar</button></div>
      </div>` : '';
    return `<li class="cob__item${['cancelada', 'expirada', 'estornada'].includes(c.status) ? ' is-off' : ''}" data-id="${esc(c.id)}">
      <div class="cob__top"><div><b>${esc(c.descricao)}</b> <span class="st ${cls}">${esc(nome)}</span><br><small class="muted">${info.join(' · ')}</small>${c.abertura ? `<br><span class="abt">${esc(textoAbertura(c.abertura, { nome: 'Cliente abriu o link' }))}</span>` : (c.status === 'pendente' && rastreada(c.criadaEm) ? '<br><span class="abt abt--nao">Cliente ainda não abriu o link</span>' : '')}
        ${opts.interno && c.obs ? `<br><small class="muted">Obs.: ${esc(c.obs)}</small>` : ''}
        ${opts.interno && c.estornoObs && !c.estornoAutomatico ? `<br><small class="muted">Estorno: ${esc(c.estornoObs)}</small>` : ''}
        ${opts.interno && c.ultimaConsulta ? `<br><small class="muted">Última consulta à InfinitePay (${dataHora(c.ultimaConsulta.em)}${c.ultimaConsulta.origem === 'automatica' ? ', automática' : ''}): <b>${esc(CONCLUSAO[c.ultimaConsulta.conclusao] || c.ultimaConsulta.conclusao)}</b>. <span class="mono">${esc(Object.entries(c.ultimaConsulta.campos || {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'sem dados')}</span></small>` : ''}
        ${c.recibo ? `<br><a class="linkish" href="${esc(c.recibo)}" target="_blank" rel="noopener">Ver comprovante</a>` : ''}</div>
        <b class="cob__val">${brl(c.valor)}</b></div>
      ${avisos.join('')}
      ${acts.length ? `<div class="acts cob__acts">${acts.join('')}</div>` : ''}
      ${receber}
      ${c.metodo === 'pix' && st.qr.has(c.id) && c.pix ? `<div class="cob__qr"><div class="cob__qrimg" data-qr="${esc(c.id)}"></div><div><p class="help">Recebedor: <b>${esc(c.pix.nome)}</b></p><textarea readonly rows="4" class="mono">${esc(c.pix.codigo)}</textarea></div></div>` : ''}
    </li>`;
  }

  function form() {
    const p = st.p, f = st.form, s = p.sugestoes;
    if (!p.cobravel) return '';
    if (!p.configurado) return '<p class="banner banner--warn">Cobranças ainda não configuradas. A CapsBR precisa definir a variável PAGAMENTOS_SECRET na Vercel.</p>';
    return `<div class="cob__form">
      <p class="label">Nova cobrança</p>
      <div class="cob__tipos">
        <label class="cob__op"><input type="radio" name="cobTipo-${esc(opts.vendaId)}" value="sinal" ${f.tipo === 'sinal' ? 'checked' : ''}><span><b>Sinal (${pctTxt(s.sinalPct)})</b><small>${brl(s.sinal)}</small></span></label>
        <label class="cob__op"><input type="radio" name="cobTipo-${esc(opts.vendaId)}" value="saldo" ${f.tipo === 'saldo' ? 'checked' : ''} ${s.saldo < 1 ? 'disabled' : ''}><span><b>Saldo restante</b><small>${brl(s.saldo)}${p.resumo.emAberto > 0 ? ' (já descontado o que está em aberto)' : ''}</small></span></label>
        <label class="cob__op"><input type="radio" name="cobTipo-${esc(opts.vendaId)}" value="livre" ${f.tipo === 'livre' ? 'checked' : ''}><span><b>Outro valor</b><small>Frete, unidades a mais...</small></span></label>
      </div>
      ${f.tipo === 'livre' ? `<div class="grid2 mt">
        <label class="field"><span>Valor</span><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" data-cf="valor" value="${esc(f.valor)}" placeholder="0,00"></div></label>
        <label class="field"><span>O que está sendo cobrado</span><input type="text" data-cf="descricao" maxlength="80" value="${esc(f.descricao)}" placeholder="Ex.: frete"></label>
      </div>` : ''}
      <div class="cob__tipos mt">
        <label class="cob__op"><input type="radio" name="cobMet-${esc(opts.vendaId)}" value="infinitepay" ${f.metodo === 'infinitepay' ? 'checked' : ''} ${p.metodos.infinitepay ? '' : 'disabled'}><span><b>Link InfinitePay</b><small>${p.metodos.infinitepay ? 'Cartão em até 12x ou Pix. Confirma sozinho.' : 'Ainda não liberado.'}</small></span></label>
        <label class="cob__op"><input type="radio" name="cobMet-${esc(opts.vendaId)}" value="pix" ${f.metodo === 'pix' ? 'checked' : ''} ${p.metodos.pix ? '' : 'disabled'}><span><b>Pix direto</b><small>${p.metodos.pix ? 'QR Code na conta da CapsBR. A CapsBR confirma.' : 'Ainda não configurado.'}</small></span></label>
      </div>
      <p class="hint">Os juros do parcelamento no cartão ficam sempre com o cliente. O link vence em ${p.validadeDias || 30} dias.</p>
      <div class="ped-acts"><button type="button" class="btn btn--primary btn--sm" data-c="gerar" ${st.ocupado ? 'disabled' : ''}>${st.ocupado ? 'Gerando…' : 'Gerar cobrança'}</button></div>
    </div>`;
  }

  function render() {
    const p = st.p, r = p.resumo;
    box.innerHTML = `<div class="cob">
      <h4 class="vsub mt">Pagamentos do cliente</h4>
      <div class="cob__sum">
        <div><span>Total do pedido</span><b>${brl(r.total)}</b></div>
        <div><span>Recebido</span><b class="${r.recebido > 0 ? 'ok' : ''}">${brl(r.recebido)}</b></div>
        ${p.encerrada ? '' : `<div><span>Em aberto</span><b>${brl(r.emAberto)}</b></div>
        <div><span>Falta receber</span><b>${brl(r.saldo)}</b></div>`}
        ${r.estornado > 0 ? `<div><span>Estornado</span><b>${brl(r.estornado)}</b></div>` : ''}
      </div>
      ${r.aEstornar > 0 ? `<p class="banner banner--warn"><span>${opts.interno ? `Esta venda foi cancelada e tem <b>${brl(r.aEstornar)}</b> recebidos do cliente. O estorno é feito no app da InfinitePay (ou devolvendo o Pix). Depois, use "Registrar estorno" em cada pagamento.` : `Esta venda foi cancelada e o cliente já tinha pago ${brl(r.aEstornar)}. A CapsBR cuida da devolução.`}</span></p>`
        : r.pagoIntegral ? '<p class="banner banner--info">Pedido pago por inteiro.</p>' : ''}
      ${p.cobrancas.length ? `<ul class="cob__list">${p.cobrancas.map(linha).join('')}</ul>` : '<p class="muted">Nenhuma cobrança gerada ainda.</p>'}
      ${form()}
    </div>`;
    box.querySelectorAll('[data-qr]').forEach(async el => {
      const c = p.cobrancas.find(x => x.id === el.dataset.qr);
      try { el.innerHTML = await qrSvg(c.pix.codigo); } catch { el.textContent = 'Não foi possível desenhar o QR Code.'; }
    });
  }

  async function acao(c, a, li) {
    if (a === 'copiar') return opts.toast(await copiar(c.paginaCliente || c.link) ? 'Link copiado.' : 'Não foi possível copiar.', 'ok');
    if (a === 'copiarpag') return opts.toast(await copiar(c.paginaCliente) ? 'Link da página copiado.' : 'Não foi possível copiar.', 'ok');
    if (a === 'copiarpix') return opts.toast(await copiar(c.pix.codigo) ? 'Pix copia e cola copiado.' : 'Não foi possível copiar.', 'ok');
    if (a === 'wa') {
      const tel = telefoneWa(opts.cliente && opts.cliente.contato);
      window.open(`https://wa.me/${tel}?text=${encodeURIComponent(mensagem(c, opts.cliente))}`, '_blank', 'noopener');
      if (!tel) opts.toast('O cadastro do cliente não tem um celular válido. Escolha o contato no WhatsApp.');
      return;
    }
    if (a === 'novolink') {
      const fm = box.querySelector('.cob__form'); if (!fm) return;
      fm.scrollIntoView({ behavior: 'smooth', block: 'center' }); fm.classList.remove('is-flash'); void fm.offsetWidth; fm.classList.add('is-flash');
      return;
    }
    if (a === 'qr') { st.qr.has(c.id) ? st.qr.delete(c.id) : st.qr.add(c.id); return render(); }
    if (a === 'receber') { st.receber = c.id; st.estornar = null; return render(); }
    if (a === 'receberx') { st.receber = null; st.estornar = null; return render(); }
    if (a === 'estornar') { st.estornar = c.id; st.receber = null; return render(); }
    let r;
    if (a === 'cancelar') {
      if (!confirm(c.metodo === 'infinitepay' ? 'Cancelar esta cobrança? O link da InfinitePay continua funcionando até vencer: avise o cliente para não usar. Se ele pagar mesmo assim, o pagamento entra normalmente.' : 'Cancelar esta cobrança Pix?')) return;
      r = await opts.api(url('cobranca-cancelar'), { method: 'POST', body: { id: c.id } });
      if (falhou(r)) return;
      opts.toast('Cobrança cancelada.');
    } else if (a === 'consultar') {
      r = await opts.api(url('cobranca-consultar'), { method: 'POST', body: { id: c.id } });
      if (falhou(r)) return;
      opts.toast(ESTADO[r.data.estado] || 'Consulta feita.', r.data.estado === 'estorno_detectado' ? 'ok' : '');
    } else if (a === 'verificar') {
      r = await opts.api(url('cobranca-verificar'), { method: 'POST', body: { id: c.id } });
      if (falhou(r)) return;
      opts.toast(ESTADO[r.data.estado] || 'Consulta feita.', r.data.estado === 'pago' ? 'ok' : '');
    } else if (a === 'receberok') {
      const data = li.querySelector('[data-rc="data"]').value, obs = li.querySelector('[data-rc="obs"]').value;
      if (!confirm(`Confirmar que ${brl(c.valor)} entrou na conta da CapsBR em ${dBR(data)}? A venda pode mudar de status sozinha.`)) return;
      r = await opts.api(url('cobranca-recebida'), { method: 'POST', body: { id: c.id, data, obs } });
      if (falhou(r)) return;
      st.receber = null;
      opts.toast('Recebimento registrado.', 'ok');
    } else if (a === 'estornarok') {
      const data = li.querySelector('[data-rc="data"]').value, obs = li.querySelector('[data-rc="obs"]').value;
      if (!data) return opts.toast('Informe a data do estorno.', 'err');
      if (data > hoje()) return opts.toast(`A data do estorno não pode ser depois de hoje (${dBR(hoje())}). Use o dia em que você pediu o estorno no app.`, 'err');
      if (c.pagoData && data < c.pagoData) return opts.toast(`O estorno não pode ser antes do pagamento (${dBR(c.pagoData)}).`, 'err');
      if (!confirm(`Confirmar que ${brl(c.valor)} já foi devolvido ao cliente em ${dBR(data)}? O valor sai do recebido. O status da venda não muda sozinho.`)) return;
      r = await opts.api(url('cobranca-estorno'), { method: 'POST', body: { id: c.id, data, obs } });
      if (falhou(r)) return;
      st.estornar = null;
      opts.toast('Estorno registrado.', 'ok');
    } else if (a === 'desfazerestorno') {
      if (!confirm(c.estornoAutomatico ? 'Desfazer este estorno? O valor volta a contar como recebido, e a consulta automática deixa de olhar este pagamento.' : 'Desfazer este estorno? O valor volta a contar como recebido.')) return;
      r = await opts.api(url('cobranca-estorno-desfazer'), { method: 'POST', body: { id: c.id } });
      if (falhou(r)) return;
      opts.toast('Estorno desfeito.');
    } else if (a === 'desfazer') {
      if (!confirm('Desfazer este recebimento? O status da venda não volta sozinho: ajuste se precisar.')) return;
      r = await opts.api(url('cobranca-desfazer'), { method: 'POST', body: { id: c.id } });
      if (falhou(r)) return;
      opts.toast('Recebimento desfeito.');
    } else return;
    st.p = { ...st.p, ...r.data };
    render();
    if (opts.onMudou) opts.onMudou(r.data);
  }

  async function gerar() {
    const f = st.form;
    if (f.tipo === 'livre' && (!f.valor || f.descricao.trim().length < 3)) return opts.toast('Informe o valor e o que está sendo cobrado.', 'err');
    const s = st.p.sugestoes;
    const valor = f.tipo === 'sinal' ? s.sinal : f.tipo === 'saldo' ? s.saldo : f.valor;
    if (!confirm(`Gerar cobrança de ${f.tipo === 'livre' ? 'R$ ' + valor : brl(valor)} por ${f.metodo === 'pix' ? 'Pix direto' : 'link da InfinitePay'}?`)) return;
    st.ocupado = true; render();
    const r = await opts.api(url('cobrancas'), { method: 'POST', body: { vendaId: opts.vendaId, ...f } }).catch(() => ({ ok: false, data: {} }));
    st.ocupado = false;
    if (falhou(r)) return render();
    st.p = r.data;
    st.form = { ...st.form, valor: '', descricao: '' };
    tipoPadrao();
    if (r.data.cobranca && r.data.cobranca.metodo === 'pix') st.qr.add(r.data.cobranca.id);
    render();
    opts.toast(r.data.aviso || 'Cobrança gerada. Copie o link ou envie pelo WhatsApp.', r.data.aviso ? '' : 'ok');
    if (opts.onMudou) opts.onMudou(r.data);
  }

  box.addEventListener('click', e => {
    const b = e.target.closest('[data-c]'); if (!b || !st.p) return;
    if (b.dataset.c === 'gerar') return gerar();
    const li = b.closest('[data-id]'); if (!li) return;
    const c = st.p.cobrancas.find(x => x.id === li.dataset.id); if (!c) return;
    acao(c, b.dataset.c, li);
  });
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.name && t.name.startsWith('cobTipo-')) { st.form.tipo = t.value; render(); }
    if (t.name && t.name.startsWith('cobMet-')) st.form.metodo = t.value;
  });
  // o bloco pode estar dentro de um formulário (gaveta do Admin): Enter não envia nada
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); });
  box.addEventListener('input', e => { const k = e.target.dataset && e.target.dataset.cf; if (k) st.form[k] = e.target.value; });

  box.innerHTML = '<p class="muted mt">Carregando pagamentos…</p>';
  carregar();
  return { recarregar: carregar };
}
