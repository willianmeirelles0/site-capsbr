/* CapsBR · Admin · Tiny ERP dentro da venda (pedido, nota fiscal e contas a receber)
   A nota sai em duas etapas: gerar (rascunho no Tiny, para conferir) e emitir (SEFAZ).
   O servidor recusa nota duplicada; aqui a tela também pede confirmação antes de emitir. */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dBR = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
const dh = iso => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const ROTA = '/api/admin/comercial?r=';
const TIPO = { sinal: 'Sinal', saldo: 'Saldo', livre: 'Pagamento' };

/** situação curta para a lista de vendas */
export function seloTiny(v) {
  const t = v.tinyInfo;
  if (!t) return '';
  if (t.nota && t.nota.autorizada) return `<span class="st st--ok" title="Nota fiscal autorizada">NF ${esc(t.nota.numero)}</span>`;
  if (t.nota && t.nota.id) return `<span class="st st--warn" title="Nota no Tiny, ainda não autorizada">NF ${esc(t.nota.numero || '')} ${esc(t.nota.situacaoNome || '')}</span>`;
  if (t.prontaParaNota) return '<span class="st st--nf" title="Pago por inteiro: gere a nota no Tiny">Pronta para nota fiscal</span>';
  return '';
}

export function painelTiny(mount, venda, { api, toast, sessaoExpirou, onMudou }) {
  const render = v => {
    const t = v.tinyInfo || {}, p = t.pedido || {}, n = t.nota;
    const encerrada = ['cancelado', 'devolvido'].includes(v.status);
    const pedidoHTML = p.id
      ? `<p><span class="pill pill--on">Pedido nº ${esc(p.numero || p.id)}</span> <small class="muted">enviado em ${esc(dh(p.enviadoEm))}${p.recuperado ? ', recuperado depois de uma falha de rede' : ''}</small></p>
         ${encerrada ? '<p class="banner banner--warn">Venda encerrada: cancele ou ajuste o pedido direto no Tiny.</p>' : ''}`
      : `<p>${p.estado === 'enviando' ? '<span class="pill pill--ended">Envio sem resposta do Tiny</span> <small class="muted">Antes de reenviar, o painel confere se o pedido chegou.</small>'
          : p.estado === 'pendente' || p.estado === 'erro' ? `<span class="pill pill--ended">Pedido não enviado</span> <small class="err">${esc(p.erro || '')}</small>`
          : t.automatico ? '<span class="pill pill--off">Vai sozinho no sinal pago</span>' : '<span class="pill pill--off">Pedido ainda não enviado</span>'}</p>
         ${t.pendencias && t.pendencias.length && v.status !== 'rascunho' && v.status !== 'aguardando_sinal' ? `<p class="hint">${esc(t.pendencias[0])}</p>` : ''}
         ${['sinal_pago', 'em_producao', 'faturado', 'quitado'].includes(v.status) ? '<div class="acts"><button type="button" class="btn btn--sm btn--ghost" data-tv="tiny-pedido">Enviar pedido ao Tiny</button></div>' : ''}`;

    let notaHTML = '';
    if (n && n.autorizada) {
      notaHTML = `<p><span class="pill pill--on">Nota nº ${esc(n.numero)} autorizada</span> <small class="muted">série ${esc(n.serie)}${n.dataEmissao ? `, emitida em ${esc(dBR(n.dataEmissao))}` : ''}</small></p>
        ${n.chave ? `<p class="hint tv-chave">Chave: <code>${esc(n.chave)}</code></p>` : ''}
        <div class="acts">${n.link ? `<a class="btn btn--sm btn--primary" href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">Abrir DANFE</a>` : ''}<button type="button" class="btn btn--sm btn--ghost" data-tv="tiny-nota-atualizar">Atualizar</button></div>
        ${encerrada ? '<p class="banner banner--warn">Venda encerrada com nota autorizada: trate o cancelamento ou a devolução no Tiny, dentro do prazo, para evitar multa.</p>' : ''}`;
    } else if (n && n.id) {
      const rej = Number(n.situacao) === 5;
      notaHTML = `<p><span class="pill pill--ended">Nota nº ${esc(n.numero)}: ${esc(n.situacaoNome)}</span>${n.valor !== undefined ? ` <small class="muted">valor ${brl(n.valor)}</small>` : ''}</p>
        ${n.estado === 'emitindo' ? '<p class="hint">A emissão ficou sem resposta. Clique em Atualizar: o painel consulta o Tiny e nunca reenvia às cegas.</p>' : ''}
        ${n.aguardando ? '<p class="hint">A SEFAZ está processando. Clique em Atualizar em alguns instantes (o painel também confere sozinho duas vezes por dia).</p>' : ''}
        ${n.podeEmitir ? `<p class="hint">${rej ? 'A SEFAZ rejeitou a nota. Corrija no Tiny e emita de novo.' : 'A nota está no Tiny como rascunho. Confira cliente, itens, valores, pesos e frete no Tiny antes de emitir.'}</p>` : ''}
        ${n.erro ? `<p class="err">${esc(n.erro)}</p>` : ''}
        <div class="acts">${n.podeEmitir && !encerrada ? `<button type="button" class="btn btn--sm btn--primary" data-tv="tiny-nota-emitir">${rej ? 'Emitir de novo' : 'Emitir nota'}</button>` : ''}<button type="button" class="btn btn--sm btn--ghost" data-tv="tiny-nota-atualizar">Atualizar</button></div>`;
    } else if (n && n.estado === 'gerando') {
      notaHTML = `<p><span class="pill pill--ended">Geração sem resposta do Tiny</span></p><p class="hint">Clique em Atualizar: se a nota foi criada, o painel adota a que existe, sem criar outra.</p>
        <div class="acts"><button type="button" class="btn btn--sm btn--ghost" data-tv="tiny-nota-atualizar">Atualizar</button></div>`;
    } else if (t.prontaParaNota) {
      notaHTML = `<p><span class="st st--nf">Pronta para nota fiscal</span> <small class="muted">O cliente pagou tudo.</small></p>
        ${n && n.erro ? `<p class="err">${esc(n.erro)}</p>` : ''}
        <div class="acts"><button type="button" class="btn btn--sm btn--primary" data-tv="tiny-nota-gerar">Gerar nota no Tiny</button></div>
        <p class="hint">Cria a nota no Tiny como rascunho, ligada ao pedido. Ela só vai para a SEFAZ quando você clicar em Emitir.</p>`;
    } else if (!encerrada) {
      const s = v.pagamento ? v.pagamento.saldo : 0;
      notaHTML = `<p class="muted">A nota fiscal libera quando o cliente pagar tudo${s > 0 ? ` (falta ${brl(s)})` : ''}.</p>`;
    }

    const contas = t.contas || [];
    const contasHTML = contas.length ? `<ul class="tv-contas">${contas.map(c => `<li><span>${esc(TIPO[c.tipo] || 'Pagamento')} ${brl(c.valor)} <small class="muted">${esc(dBR(c.pagoData))}</small></span>
        ${c.estornoNoTiny ? '<span class="pill pill--ended" title="O pagamento foi estornado no painel">Estornado: ajuste a conta no Tiny</span>' : c.baixada ? '<span class="pill pill--on">Recebida no Tiny</span>' : c.contaId ? '<span class="pill pill--ended">Lançada, falta a baixa</span>' : `<span class="pill pill--off">Não lançada</span>${c.erro ? ` <small class="err">${esc(c.erro)}</small>` : ''}`}</li>`).join('')}</ul>
        ${contas.some(c => c.status === 'pago' && !c.baixada) ? '<div class="acts"><button type="button" class="btn btn--sm btn--ghost" data-tv="tiny-contas">Lançar no Tiny</button></div>' : ''}` : '<p class="muted">Nenhum pagamento confirmado ainda.</p>';

    mount.innerHTML = `<h4>Tiny ERP</h4>
      <div class="tv-bloco"><h5>Pedido</h5>${pedidoHTML}</div>
      ${v.status !== 'rascunho' && v.status !== 'aguardando_sinal' ? `<div class="tv-bloco"><h5>Nota fiscal</h5>${notaHTML}</div>` : ''}
      <div class="tv-bloco"><h5>Contas a receber</h5>${contasHTML}</div>`;
  };

  let atual = venda;
  render(atual);
  mount.addEventListener('click', async e => {
    const b = e.target.closest('[data-tv]'); if (!b || b.disabled) return;
    const r = b.dataset.tv, v = atual, n = (v.tinyInfo && v.tinyInfo.nota) || {};
    const body = { vendaId: v.id };
    if (r === 'tiny-nota-gerar' && !confirm(`Gerar a nota fiscal no Tiny para ${v.cliente.nome}, no valor de ${brl(v.totais.total)}?\n\nEla fica como rascunho no Tiny até você conferir e clicar em Emitir.`)) return;
    if (r === 'tiny-nota-emitir') {
      const e2 = v.cliente.endereco || {};
      const ok = confirm(`Emitir a nota nº ${n.numero} na SEFAZ?\n\nCliente: ${v.cliente.nome}\nCPF/CNPJ: ${v.cliente.documento}\nEndereço: ${[e2.logradouro, e2.numero, e2.bairro, e2.cidade, e2.uf].filter(Boolean).join(', ')}\nValor da venda: ${brl(v.totais.total)}${n.valor !== undefined ? `\nValor da nota no Tiny: ${brl(n.valor)}` : ''}\n\nDepois de autorizada, corrigir exige cancelar a nota (com multa).`);
      if (!ok) return;
    }
    b.disabled = true; const txt = b.textContent; b.textContent = 'Aguarde…';
    let res = await api(ROTA + r, { method: 'POST', body });
    if (sessaoExpirou(res)) return;
    if (!res.ok && res.data && res.data.codigo === 'valor_diferente' && confirm(`${res.data.error}\n\nSe você já conferiu no Tiny e o valor está certo, clique em OK para emitir mesmo assim.`)) {
      res = await api(ROTA + r, { method: 'POST', body: { ...body, confirmarValor: true } });
      if (sessaoExpirou(res)) return;
    }
    b.disabled = false; b.textContent = txt;
    const dados = res.ok ? res.data : res.data && res.data.venda;
    if (!res.ok) toast(res.data.error || 'O Tiny não respondeu. Tente de novo.', 'err');
    else toast({ 'tiny-pedido': 'Pedido enviado ao Tiny.', 'tiny-nota-gerar': 'Nota criada no Tiny como rascunho. Confira e emita.', 'tiny-nota-emitir': 'Nota enviada para a SEFAZ.', 'tiny-nota-atualizar': 'Situação atualizada.', 'tiny-contas': 'Pagamentos lançados no Tiny.' }[r], 'ok');
    if (dados && dados.id) { atual = dados; onMudou(dados); }
    else if (!res.ok) { const r2 = await api(`${ROTA}vendas&id=${encodeURIComponent(v.id)}`); if (r2.ok) { atual = r2.data; onMudou(r2.data); } }
  });
  return { atualizar: v => { atual = v; render(v); } };
}
