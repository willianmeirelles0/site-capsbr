/* CapsBR · área do vendedor
   Fase 1: entrar, sair, trocar senha.
   Fase 2A: fórmulas com comissão, novo pedido (calculado no servidor) e propostas.
   Fase 2B.1: vendas (rascunho, envio, cancelamento) e conta de comissões.
   Fase 2B.2: extrato com saldo, CSV e impressão (PDF).
   Fase 3: cobranças ao cliente (link InfinitePay e Pix direto). */
import { baixarCSV, imprimir, periodo, periodoTxt, extratoCSV, extratoHtml, hojeArquivo } from '/admin/relatorio.js';
import { painelCobrancas } from '/admin/cobrancas.js';
import { OBJETIVOS, objetivosDaBusca } from '/admin/objetivos.js';
import { montarSino, textoAbertura, rastreada } from '/admin/atividade.js';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const nf = n => Number(n).toLocaleString('pt-BR');
const pct = n => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%';

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'x-capsbr-vendedor': '1', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { }
  return { ok: res.ok, status: res.status, data };
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' toast--' + kind : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, kind === 'err' ? 5000 : 2800);
}
const showErr = (el, msg) => { el.hidden = !msg; el.textContent = msg || ''; };

function showLogin(msg = '', lock = false) {
  $('#app').hidden = true;
  $('#login').hidden = false;
  showErr($('#loginErr'), msg);
  $('#loginEmail').disabled = lock; $('#loginPw').disabled = lock; $('#loginBtn').disabled = lock;
  if (!lock) setTimeout(() => ($('#loginEmail').value ? $('#loginPw') : $('#loginEmail')).focus(), 30);
}

function showApp(user) {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#userName').textContent = user.nome;
  $('#hello').textContent = `Olá, ${user.nome.split(/\s+/)[0]}!`;
  loadCatalogo();
  if (!sino) sino = montarSino({ mount: $('#sinoBox'), api, rota: '/api/vendedor/app', onItem: abrirAviso });
}
let sino = null;
/* aviso do sininho: leva à proposta ou à venda */
function abrirAviso(it) {
  if (it.tipo === 'proposta.aberta') { tab('propostas'); return; }
  if (!it.vendaId) return;
  vs.aberta = it.vendaId; tab('vendas');
  let n = 0;
  const t = setInterval(() => { const d = $('#vDet'); if ((d && !d.hidden) || ++n > 30) { clearInterval(t); if (d && !d.hidden) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, 100);
}

async function boot() {
  const r = await api('/api/vendedor/session').catch(() => ({ data: {} }));
  if (r.data.configured === false) return showLogin('A área do vendedor ainda não foi configurada. Fale com a CapsBR.', true);
  if (r.data.authed && r.data.user) return showApp(r.data.user);
  showLogin(r.data.error || '');
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn');
  btn.disabled = true; btn.textContent = 'Entrando…';
  const r = await api('/api/vendedor/session', { method: 'POST', body: { email: $('#loginEmail').value, senha: $('#loginPw').value } }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false; btn.textContent = 'Entrar';
  if (!r.ok) { $('#loginPw').value = ''; return showLogin(r.data.error || 'Não foi possível entrar. Tente de novo.'); }
  $('#loginPw').value = '';
  showApp(r.data.user);
});

$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/vendedor/session', { method: 'DELETE' }).catch(() => {});
  showLogin();
});

$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#pwErr');
  const nova = $('#pwNova').value, nova2 = $('#pwNova2').value;
  if (nova !== nova2) return showErr(err, 'As duas senhas novas não são iguais.');
  if (nova.length < 10) return showErr(err, 'A nova senha precisa ter pelo menos 10 caracteres.');
  showErr(err, '');
  const btn = $('#pwBtn'); btn.disabled = true;
  const r = await api('/api/vendedor/session', { method: 'PUT', body: { senhaAtual: $('#pwAtual').value, novaSenha: nova } }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false;
  if (r.status === 401 && !r.data.error?.includes('senha atual')) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return showErr(err, r.data.error || 'Não foi possível trocar a senha.');
  $('#pwForm').reset();
  $('#pwOk').hidden = false;
  $('#pwAvancar').focus();
});
$('#pwAvancar').addEventListener('click', () => { $('#pwOk').hidden = true; tab('formulas'); });


/* ---------- abas ---------- */
function tab(name) {
  if (name !== 'conta') $('#pwOk').hidden = true;
  $$('#tabs button').forEach(b => b.classList.toggle('is-active', b.dataset.tab === name));
  $$('.vtab').forEach(v => { v.hidden = v.dataset.tab !== name; });
  if (name === 'propostas') loadPropostas();
  if (name === 'vendas') loadVendas();
  window.scrollTo(0, 0);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) tab(b.dataset.tab); });
const sessaoExpirou = r => { if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo.'); return true; } return false; };

/* ---------- fórmulas e comissões ---------- */
const cat = { produtos: [], q: '', tipo: '', obj: '' };
const OBJ_NOME = Object.fromEntries(OBJETIVOS.map(o => [o.id, o.nome]));
async function loadCatalogo() {
  $('#flist').innerHTML = '<p class="muted">Carregando…</p>';
  const r = await api('/api/vendedor/app?r=catalogo').catch(() => ({ ok: false, data: {} }));
  if (sessaoExpirou(r)) return;
  if (!r.ok) { $('#flist').innerHTML = `<p class="err">${esc(r.data.error || 'Não foi possível carregar as fórmulas.')}</p>`; return; }
  cat.produtos = r.data.produtos || [];
  renderCatalogo();
  renderAddSelect();
}
const tag = f => `<span class="ctag ctag--${String(f.comissaoPct).replace('.', '_')}">${pct(f.comissaoPct)}</span>`;
function renderCatalogo() {
  const q = cat.q.trim().toLowerCase();
  const objQ = objetivosDaBusca(q);
  const textoBate = p => [p.codigo, p.titulo, p.categoria].join(' ').toLowerCase().includes(q) || (p.objetivos || []).some(o => objQ.includes(o));
  const list = cat.produtos.filter(p => (!cat.tipo || p.tipo === cat.tipo) && (!cat.obj || (p.objetivos || []).includes(cat.obj)) && (!q || textoBate(p)));
  $('#fempty').hidden = list.length > 0;
  $('#flist').innerHTML = list.map(p => `<article class="fcard">
    <header><div><b>${esc(p.titulo)}</b><small>${esc(p.codigo)} · ${esc(p.tipo)} · ${esc(p.tamanho)}</small>${(p.objetivos || []).length ? `<div class="fobjs">${p.objetivos.map(o => `<button type="button" class="fobj" data-fobj="${esc(o)}">${esc(OBJ_NOME[o] || o)}</button>`).join('')}</div>` : ''}</div></header>
    <div class="table-wrap"><table class="table ftable"><thead><tr><th>Quantidade</th><th class="num">Preço un.</th><th class="num">Total dos produtos</th><th class="num">Sua comissão</th><th class="num">Desconto sozinho</th><th></th></tr></thead><tbody>
    ${p.faixas.map(f => f.disponivel ? `<tr><td>${nf(f.qtd)} un.</td><td class="num">${brl(f.precoUnit)}</td><td class="num">${brl(f.totalProdutos)}</td>
      <td class="num">${tag(f)} <b>${brl(f.comissaoValor)}</b></td><td class="num">${f.descontoAutoPct > 0 ? 'até ' + pct(f.descontoAutoPct) : 'sem desconto'}</td>
      <td class="num"><button class="btn btn--sm btn--ghost" data-add="${esc(p.codigo)}" data-q="${f.qtd}">Adicionar ao pedido</button></td></tr>`
      : `<tr class="is-off"><td>${nf(f.qtd)} un.</td><td class="num">${brl(f.precoUnit)}</td><td colspan="4" class="muted">Indisponível no momento. Consulte a CapsBR.</td></tr>`).join('')}
    </tbody></table></div></article>`).join('');
}
$('#fq').addEventListener('input', e => { cat.q = e.target.value; renderCatalogo(); });
$('#fobjSel').innerHTML = '<option value="">Todos os objetivos</option>' + OBJETIVOS.map(o => `<option value="${o.id}">${esc(o.nome)}</option>`).join('');
$('#fobjSel').addEventListener('change', e => { cat.obj = e.target.value; renderCatalogo(); });
$('#ftipo').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  cat.tipo = b.dataset.v; $$('#ftipo button').forEach(x => x.classList.toggle('is-active', x === b)); renderCatalogo();
});
$('#flist').addEventListener('click', e => {
  const fo = e.target.closest('[data-fobj]');
  if (fo) { cat.obj = fo.dataset.fobj; $('#fobjSel').value = cat.obj; renderCatalogo(); $('#fobjSel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
  const b = e.target.closest('[data-add]'); if (!b) return;
  addItem(b.dataset.add, Number(b.dataset.q));
  tab('pedido');
});

/* ---------- novo pedido ---------- */
// modo 'proposta' (link para o cliente) ou 'venda' (registro da venda fechada)
const ped = { modo: 'proposta', id: null, propLiberada: false, vendaId: null, venda: null, propostaId: null, travado: false, itens: [], calc: null, timer: 0, seq: 0 };
const prodDe = cod => cat.produtos.find(p => p.codigo === cod);
const faixasOk = p => p.faixas.filter(f => f.disponivel);
function renderAddSelect() {
  const usados = new Set(ped.itens.map(i => i.codigo));
  $('#pedAdd').innerHTML = '<option value="">Escolha uma fórmula…</option>' + cat.produtos.filter(p => faixasOk(p).length && !usados.has(p.codigo))
    .map(p => `<option value="${esc(p.codigo)}">${esc(p.codigo)} · ${esc(p.titulo)}</option>`).join('');
}
$('#pedAdd').addEventListener('change', e => { if (e.target.value) addItem(e.target.value); });
function addItem(codigo, qtd) {
  const p = prodDe(codigo); if (!p) return;
  if (ped.travado) limparPedido();
  if (ped.itens.some(i => i.codigo === codigo)) { if (qtd) ped.itens.find(i => i.codigo === codigo).quantidade = qtd; }
  else ped.itens.push({ codigo, quantidade: qtd || faixasOk(p)[0].qtd, descontoPct: 0, rotulo: p.rotulos[0] });
  renderPedido(); recalc();
}
function renderPedido() {
  $('#pedVazio').hidden = ped.itens.length > 0;
  $('#pedRes').hidden = !ped.itens.length;
  $('#pedTitle').textContent = ped.modo === 'venda'
    ? (ped.travado ? `Venda enviada · ${STN[ped.venda.status] || ped.venda.status}` : ped.vendaId ? 'Venda em rascunho' : 'Nova venda')
    : (ped.id ? 'Editar proposta' : 'Novo pedido');
  if (ped.travado) {
    // venda enviada: mostra as linhas congeladas, sem edição
    $('#pedItens').innerHTML = ((ped.calc && ped.calc.linhas) || []).map(l => `<div class="pitem">
      <div class="pitem__h"><div><b>${esc(l.titulo || l.codigo)}</b><small>${esc(l.codigo)} · ${nf(l.quantidade)} un. · rótulos ${nf(l.rotulo || 0)} un.${l.descontoPct ? ' · desconto ' + pct(l.descontoPct) : ''}</small></div></div>
      <div class="pitem__c"><span>${nf(l.quantidade)} × ${brl(l.precoUnit)} = <b>${brl(l.produtos)}</b></span>
        <span>Rótulos ${brl(l.rotuloImpresso)} · ANVISA ${brl(l.anvisa)} · Arte ${l.arte ? brl(l.arte) : 'cortesia'}</span>
        <span>Comissão ${tag(l)} <b>${brl(l.comissaoValor)}</b></span></div></div>`).join('');
    return;
  }
  $('#pedItens').innerHTML = ped.itens.map((it, i) => {
    const p = prodDe(it.codigo);
    if (!p) return `<div class="pitem"><b>${esc(it.codigo)}</b> <span class="err">não está mais disponível</span> <button class="icon-btn icon-btn--del" data-rm="${i}">✕</button></div>`;
    const f = p.faixas.find(x => x.qtd === it.quantidade) || {};
    const l = ped.calc && ped.calc.linhas.find(x => x.codigo === it.codigo);
    return `<div class="pitem" data-i="${i}">
      <div class="pitem__h"><div><b>${esc(p.titulo)}</b><small>${esc(p.codigo)} · ${esc(p.tamanho)}</small></div><button class="icon-btn icon-btn--del" data-rm="${i}" title="Remover">✕</button></div>
      <div class="pitem__f">
        <label class="field"><span>Quantidade</span><select data-k="quantidade">${faixasOk(p).map(x => `<option value="${x.qtd}" ${x.qtd === it.quantidade ? 'selected' : ''}>${nf(x.qtd)} un.</option>`).join('')}</select></label>
        <label class="field"><span>Rótulos impressos</span><select data-k="rotulo">${p.rotulos.map(q => `<option value="${q}" ${q === it.rotulo ? 'selected' : ''}>${nf(q)} un.</option>`).join('')}</select></label>
        <label class="field"><span>Desconto</span><div class="affix"><input type="number" min="0" max="50" step="0.1" data-k="descontoPct" value="${it.descontoPct || ''}" placeholder="0"><em>%</em></div>
          <small class="help">${f.descontoAutoPct > 0 ? `Até ${pct(f.descontoAutoPct)} sem aprovação.` : f.podePedirDesconto ? 'Qualquer desconto vai para aprovação.' : 'Esta faixa não aceita desconto.'}</small></label>
      </div>
      ${l ? `<div class="pitem__c">
        <span>${nf(l.quantidade)} × ${brl(l.precoUnit)} = <b>${brl(l.produtos)}</b></span>
        <span>Rótulos ${brl(l.rotuloImpresso)} · ANVISA ${brl(l.anvisa)} · Arte ${l.arte ? brl(l.arte) : 'cortesia'}</span>
        <span>Comissão ${tag(l)} <b>${brl(l.comissaoValor)}</b></span>
        ${l.precisaAprovacao ? '<span class="pill pill--ended">Precisa de aprovação</span>' : ''}
      </div>` : ''}
    </div>`;
  }).join('');
  renderAddSelect();
}
$('#pedItens').addEventListener('click', e => {
  const b = e.target.closest('[data-rm]'); if (!b) return;
  ped.itens.splice(Number(b.dataset.rm), 1); renderPedido(); recalc();
});
$('#pedItens').addEventListener('change', e => {
  const el = e.target.closest('[data-k]'); if (!el) return;
  const it = ped.itens[Number(el.closest('[data-i]').dataset.i)];
  it[el.dataset.k] = Number(el.value) || 0;
  recalc(el.dataset.k !== 'descontoPct');
});
$('#pedItens').addEventListener('input', e => {
  const el = e.target.closest('[data-k="descontoPct"]'); if (!el) return;
  ped.itens[Number(el.closest('[data-i]').dataset.i)].descontoPct = Number(el.value) || 0;
  recalc(false);
});
function recalc(redraw = true) {
  clearTimeout(ped.timer);
  if (ped.travado) return;
  ped.timer = setTimeout(async () => {
    const seq = ++ped.seq;
    if (!ped.itens.length) { ped.calc = null; renderPedido(); return; }
    const corpo = ped.modo === 'venda' ? { id: ped.propostaId, vendaId: ped.vendaId, itens: ped.itens } : { id: ped.id, itens: ped.itens };
    const r = await api('/api/vendedor/app?r=calcular', { method: 'POST', body: corpo }).catch(() => ({ ok: false, data: {} }));
    if (seq !== ped.seq) return;
    if (sessaoExpirou(r)) return;
    if (!r.ok) return showErr($('#pedErr'), r.data.error || 'Não foi possível calcular.');
    ped.calc = r.data;
    renderResumo();
    // redesenha os itens sem roubar o foco do campo de desconto
    const foco = document.activeElement && document.activeElement.dataset.k === 'descontoPct' ? document.activeElement.closest('[data-i]').dataset.i : null;
    renderPedido();
    if (foco !== null) { const inp = $(`[data-i="${foco}"] [data-k="descontoPct"]`); if (inp) { inp.focus(); const v = inp.value; inp.value = ''; inp.value = v; } }
  }, redraw ? 50 : 350);
}
function renderResumo() {
  const c = ped.calc; if (!c) return;
  const venda = ped.modo === 'venda';
  const interna = venda && $('#vdInterna').checked;
  $('#totProd').textContent = brl(c.totais.produtos);
  $('#totRep').textContent = brl(c.totais.repasses);
  $('#totTot').textContent = brl(c.totais.produtos + c.totais.repasses + (venda ? freteVal() : 0));
  $('#totCom').textContent = brl(interna ? 0 : c.totais.comissao);
  $('#pedAprov').hidden = !c.precisaAprovacao;
  showErr($('#pedErr'), c.erros && c.erros.length ? c.erros.join(' ') : '');
  $('#pedSalvar').disabled = !!(c.erros && c.erros.length);
  $('#pedSalvar').textContent = venda ? (ped.travado ? 'Salvar alterações' : 'Salvar rascunho') : 'Salvar proposta';
}
const INTRO_PROP = $('#pedIntro').textContent;
const INTRO_VENDA = 'Monte o pedido com o que o cliente fechou, preencha os dados da venda e salve como rascunho. Quando estiver tudo certo, envie para a CapsBR. No envio, preços e comissão ficam congelados.';
function aplicarModo() {
  const v = ped.modo === 'venda';
  $('#pedClienteBox').hidden = v;
  $('#vendaBox').hidden = !v;
  $('#pedTravado').hidden = !ped.travado;
  $('#pedAddBox').hidden = !!ped.travado;
  $('#pedVenda').hidden = v;
  if (v) $('#pedLink').hidden = true;
  $('#pedIntro').textContent = v ? INTRO_VENDA : INTRO_PROP;
  $('#totTotNota').textContent = v ? 'Com o frete' : 'Frete não incluso';
  $('#vdInterna').disabled = !!ped.travado;
  $('#vdDoc').disabled = !!ped.travado;
  $('#pedAprov .banner').textContent = v
    ? 'Há desconto acima do automático. Ao salvar, a venda vai para aprovação e só pode ser enviada depois que a CapsBR aprovar.'
    : 'Há desconto acima do automático. Ao salvar, a proposta vai para aprovação e o link só abre para o cliente depois que a CapsBR aprovar.';
  if (!v) { $('#pedPend').hidden = true; $('#pedEnviar').hidden = true; }
}
function preencherVenda(c = {}, v = {}) {
  $('#vdNome').value = c.nome || ''; $('#vdDoc').value = c.documento || '';
  $('#vdContato').value = c.contato || ''; $('#vdEmail').value = c.email || '';
  $('#vdOrigem').value = v.origemLead || ''; $('#vdForma').value = v.formaPagamento || 'pix';
  $('#vdFrete').value = v.frete && v.frete.valor ? String(v.frete.valor).replace('.', ',') : '';
  $('#vdFreteDesc').value = (v.frete && v.frete.descricao) || '';
  $('#vdObs').value = v.observacao || ''; $('#vdInterna').checked = !!v.vendaInterna;
}
function limparPedido() {
  Object.assign(ped, { modo: 'proposta', id: null, propLiberada: false, vendaId: null, venda: null, propostaId: null, travado: false, itens: [], calc: null });
  $('#pedCliente').value = ''; $('#pedJust').value = '';
  preencherVenda();
  $('#pedLink').hidden = true; showErr($('#pedErr'), '');
  aplicarModo();
  renderPedido();
}
$('#pedLimpar').addEventListener('click', limparPedido);

const linkDe = id => `${location.origin}/proposta.html?id=${encodeURIComponent(id)}`;
function mostrarLink(doc) {
  const box = $('#pedLink'); box.hidden = false;
  if (!doc.linkLiberado) {
    box.innerHTML = `<p class="banner banner--warn">Proposta salva e enviada para aprovação. Você recebe a resposta em "Minhas propostas". O link só abre depois de aprovada.</p>`;
    return;
  }
  const url = linkDe(doc.id);
  const msg = `Olá${doc.cliente ? ', ' + doc.cliente : ''}! Segue a proposta da CapsBR com as fórmulas e valores que conversamos: ${url}`;
  box.innerHTML = `<p class="banner banner--info">Proposta salva. Envie o link para o cliente:</p>
    <code class="vlink">${esc(url)}</code>
    <div class="ped-acts"><button class="btn btn--primary btn--sm" data-copy="${esc(url)}">Copiar link</button>
    <a class="btn btn--ghost btn--sm" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Enviar no WhatsApp ↗</a>
    <a class="btn btn--ghost btn--sm" href="${esc(url)}" target="_blank" rel="noopener">Abrir ↗</a></div>`;
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast('Link copiado', 'ok'); } catch { prompt('Copie o link:', b.dataset.copy); }
});

$('#pedSalvar').addEventListener('click', async () => {
  if (ped.modo === 'venda') { if (await salvarVenda()) toast(ped.travado ? 'Venda atualizada.' : 'Rascunho da venda salvo.', 'ok'); return; }
  const body = { cliente: $('#pedCliente').value.trim(), itens: ped.itens, justificativa: $('#pedJust').value.trim() };
  const btn = $('#pedSalvar'); btn.disabled = true; btn.textContent = 'Salvando…';
  const r = ped.id
    ? await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(ped.id)}`, { method: 'PUT', body }).catch(() => ({ ok: false, data: {} }))
    : await api('/api/vendedor/app?r=propostas', { method: 'POST', body }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false; btn.textContent = 'Salvar proposta';
  if (sessaoExpirou(r)) return;
  if (!r.ok) return showErr($('#pedErr'), r.data.error || 'Não foi possível salvar.');
  showErr($('#pedErr'), '');
  ped.id = r.data.id; ped.propLiberada = !!r.data.linkLiberado;
  renderPedido();
  mostrarLink(r.data);
  toast('Proposta salva.', 'ok');
});

/* ---------- minhas propostas ---------- */
const SITU = {
  liberada: '<span class="pill pill--on">Link ativo</span>',
  aprovada: '<span class="pill pill--on">Desconto aprovado</span>',
  pendente: '<span class="pill pill--ended">Aguardando aprovação</span>',
  recusada: '<span class="pill pill--off">Desconto recusado</span>',
};
let props = [];
async function loadPropostas() {
  $('#propBody').innerHTML = '<tr><td colspan="6" class="muted">Carregando…</td></tr>';
  const r = await api('/api/vendedor/app?r=propostas').catch(() => ({ ok: false, data: {} }));
  if (sessaoExpirou(r)) return;
  if (!r.ok) { $('#propBody').innerHTML = `<tr><td colspan="6" class="err">${esc(r.data.error || 'Erro ao carregar.')}</td></tr>`; return; }
  props = r.data.propostas || [];
  $('#propEmpty').hidden = props.length > 0;
  $('#propBody').innerHTML = props.map(p => `<tr data-id="${esc(p.id)}">
    <td><b>${esc(p.cliente || '(sem nome)')}</b><br><small class="muted">${p.formulas} ${p.formulas === 1 ? 'fórmula' : 'fórmulas'}</small>${p.abertura ? `<br><span class="abt">${esc(textoAbertura(p.abertura, { nome: 'Cliente abriu' }))}</span>` : (p.linkLiberado && rastreada(p.criadoEm) ? '<br><span class="abt abt--nao">Cliente ainda não abriu</span>' : '')}</td>
    <td>${SITU[p.status] || esc(p.status)}${p.aprovacao && p.aprovacao.nota ? `<br><small class="muted">CapsBR: ${esc(p.aprovacao.nota)}</small>` : ''}</td>
    <td class="num">${p.totais ? brl(p.totais.total) : ''}</td>
    <td class="num">${p.totais ? brl(p.totais.comissao) : ''}</td>
    <td>${p.atualizadoEm ? new Date(p.atualizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
    <td><div class="acts">
      ${p.linkLiberado ? `<button class="btn btn--sm btn--ghost" data-vender="${esc(p.id)}" title="O cliente fechou: registrar a venda">Registrar venda</button>` : ''}
      ${p.linkLiberado ? `<button class="icon-btn" data-copy="${esc(linkDe(p.id))}" title="Copiar link">⎘</button><a class="icon-btn" href="${esc(linkDe(p.id))}&interno=1" target="_blank" rel="noopener" title="Abrir">↗</a>` : ''}
      <button class="icon-btn" data-ed="${esc(p.id)}" title="Editar">✎</button>
      <button class="icon-btn icon-btn--del" data-del="${esc(p.id)}" title="Excluir">🗑</button>
    </div></td></tr>`).join('');
}
$('#propReload').addEventListener('click', loadPropostas);
$('#propBody').addEventListener('click', async e => {
  const ed = e.target.closest('[data-ed]'), del = e.target.closest('[data-del]'), vend = e.target.closest('[data-vender]');
  if (vend) {
    const r = await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(vend.dataset.vender)}`);
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
    abrirVenda(null, r.data);
  } else if (ed) {
    const r = await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(ed.dataset.ed)}`);
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
    limparPedido();
    Object.assign(ped, { id: r.data.id, propLiberada: !!r.data.linkLiberado, itens: r.data.itens.map(i => ({ ...i })), calc: null });
    $('#pedCliente').value = r.data.cliente || '';
    $('#pedJust').value = (r.data.aprovacao && r.data.aprovacao.justificativa) || '';
    $('#pedLink').hidden = true;
    tab('pedido'); renderPedido(); recalc();
    if (r.data.linkLiberado) mostrarLink(r.data);
  } else if (del) {
    const p = props.find(x => x.id === del.dataset.del);
    if (!confirm(`Excluir a proposta${p && p.cliente ? ' de ' + p.cliente : ''}? O link para de funcionar.`)) return;
    const r = await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(del.dataset.del)}`, { method: 'DELETE' });
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao excluir.', 'err');
    if (ped.id === del.dataset.del) limparPedido();
    toast('Proposta excluída.');
    loadPropostas();
  }
});

/* ---------- vendas ---------- */
const STN = { rascunho: 'Rascunho', aguardando_sinal: 'Aguardando sinal', sinal_pago: 'Sinal pago', em_producao: 'Em produção', faturado: 'Faturado', quitado: 'Quitado', cancelado: 'Cancelada', devolvido: 'Devolvida' };
const FORMA = { pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', transferencia: 'Transferência', outro: 'Outro' };
const SIT = { prevista: 'Prevista', liberada: 'A receber', paga: 'Paga', debito: 'Débito', anulada: 'Anulada' };
const EDITAVEL = ['rascunho', 'aguardando_sinal', 'sinal_pago', 'em_producao'];
const stPill = s => `<span class="st st--${esc(s)}">${esc(STN[s] || s)}</span>`;
const dBR = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
const dhBR = iso => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const mesNome = m => (m ? `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}` : '');
function freteVal() {
  let s = String($('#vdFrete').value || '').replace(/[^\d,.]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}
$('#vdFrete').addEventListener('input', renderResumo);
$('#vdInterna').addEventListener('change', renderResumo);

/** abre o montador no modo venda: venda existente, proposta de origem ou do zero */
function abrirVenda(doc, prop) {
  limparPedido();
  const origem = doc || prop;
  Object.assign(ped, {
    modo: 'venda', vendaId: doc ? doc.id : null, venda: doc || null,
    propostaId: doc ? doc.propostaId : (prop && prop.id) || null,
    travado: !!doc && doc.status !== 'rascunho',
    itens: origem && origem.itens ? origem.itens.map(i => ({ ...i })) : [],
  });
  if (doc) preencherVenda(doc.cliente, doc);
  else preencherVenda({ nome: (prop && prop.cliente) || '' });
  $('#pedJust').value = (origem && origem.aprovacao && origem.aprovacao.justificativa) || '';
  if (ped.travado) ped.calc = { linhas: doc.linhas, totais: doc.totais, erros: [], precisaAprovacao: false };
  aplicarModo();
  tab('pedido');
  renderPedido();
  if (ped.travado) renderResumo(); else recalc();
  mostrarPend(doc);
}
$('#pedVenda').addEventListener('click', () => {
  // o pedido montado vira uma venda; uma proposta já aprovada leva os descontos aprovados
  const prop = { id: ped.id && ped.propLiberada ? ped.id : null, cliente: $('#pedCliente').value.trim(), itens: ped.itens, aprovacao: { justificativa: $('#pedJust').value } };
  abrirVenda(null, prop);
});

function corpoVenda() {
  const b = {
    cliente: { nome: $('#vdNome').value.trim(), documento: $('#vdDoc').value.trim(), contato: $('#vdContato').value.trim(), email: $('#vdEmail').value.trim() },
    origemLead: $('#vdOrigem').value.trim(), formaPagamento: $('#vdForma').value,
    frete: { valor: freteVal(), descricao: $('#vdFreteDesc').value.trim() },
    observacao: $('#vdObs').value.trim(),
  };
  if (!ped.travado) { b.itens = ped.itens; b.justificativa = $('#pedJust').value.trim(); b.vendaInterna = $('#vdInterna').checked; }
  if (!ped.vendaId && ped.propostaId) b.propostaId = ped.propostaId;
  return b;
}
async function salvarVenda() {
  if (!$('#vdNome').value.trim()) { showErr($('#pedErr'), 'Informe o nome ou a razão social do cliente.'); $('#vdNome').focus(); return null; }
  const btn = $('#pedSalvar'); btn.disabled = true;
  const url = ped.vendaId ? `/api/vendedor/app?r=vendas&id=${encodeURIComponent(ped.vendaId)}` : '/api/vendedor/app?r=vendas';
  const r = await api(url, { method: ped.vendaId ? 'PUT' : 'POST', body: corpoVenda() }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false;
  if (sessaoExpirou(r)) return null;
  if (!r.ok) { showErr($('#pedErr'), r.data.error || 'Não foi possível salvar a venda.'); return null; }
  showErr($('#pedErr'), '');
  ped.vendaId = r.data.id; ped.venda = r.data;
  renderPedido(); renderResumo();
  mostrarPend(r.data);
  return r.data;
}
function mostrarPend(doc) {
  const box = $('#pedPend'), env = $('#pedEnviar');
  if (ped.modo !== 'venda' || !doc || doc.status !== 'rascunho') { box.hidden = true; env.hidden = true; return; }
  env.hidden = false; box.hidden = false;
  box.innerHTML = doc.pendencias.length
    ? `<p class="banner banner--warn">Rascunho salvo. Para enviar à CapsBR, falta:</p><ul>${doc.pendencias.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`
    : '<p class="banner banner--info">Rascunho salvo e completo. Confira e envie para a CapsBR. Depois do envio, fórmulas, quantidades e descontos não mudam mais.</p>';
}
async function acaoVenda(id, acao, motivo) {
  const r = await api(`/api/vendedor/app?r=vendas-status&id=${encodeURIComponent(id)}`, { method: 'POST', body: { acao, motivo } }).catch(() => ({ ok: false, data: {} }));
  if (sessaoExpirou(r)) return null;
  if (!r.ok) { toast(r.data.error || 'Não foi possível concluir.', 'err'); return null; }
  return r.data;
}
$('#pedEnviar').addEventListener('click', async () => {
  const doc = await salvarVenda(); if (!doc) return;
  if (doc.pendencias.length) return toast('Complete o que falta antes de enviar.', 'err');
  if (!confirm('Enviar a venda para a CapsBR? Depois do envio, fórmulas, quantidades e descontos não mudam mais.')) return;
  const v = await acaoVenda(doc.id, 'enviar'); if (!v) return;
  toast('Venda enviada para a CapsBR.', 'ok');
  limparPedido();
  vs.aberta = v.id;
  tab('vendas');
});

const vs = { vendas: [], conta: null, aberta: null };
async function loadVendas() {
  const [a, b] = await Promise.all([api('/api/vendedor/app?r=vendas'), api('/api/vendedor/app?r=comissoes')].map(p => p.catch(() => ({ ok: false, data: {} }))));
  if (sessaoExpirou(a) || sessaoExpirou(b)) return;
  if (!a.ok || !b.ok) { $('#vSum').innerHTML = `<p class="err">${esc(a.data.error || b.data.error || 'Erro ao carregar.')}</p>`; return; }
  vs.vendas = a.data.vendas || []; vs.conta = b.data;
  renderConta(); renderVendas(); renderDetalhe();
  loadExtrato();
}
$('#vReload').addEventListener('click', loadVendas);
$('#vNova').addEventListener('click', () => abrirVenda(null, null));

function renderConta() {
  const c = vs.conta, t = c.totais, m = c.mes, px = c.proximo;
  const pctMeta = Math.min(100, m.meta ? (m.vendas / m.meta) * 100 : 0);
  $('#vSum').innerHTML = `
    <div class="is-main"><span>A receber</span><b>${brl(t.liberada)}</b><small>Liberada, aguardando o dia do pagamento.</small></div>
    <div><span>Próximo pagamento</span><b>${px ? brl(px.valor) : brl(0)}</b><small>${px ? `Em ${dBR(px.data)}. Nota fiscal até ${dBR(px.prazoNF)}.` : 'Nada agendado por enquanto.'}</small></div>
    <div><span>Prevista</span><b>${brl(t.prevista)}</b><small>Vendas em andamento. Libera quando o pagamento do cliente compensar.</small></div>
    <div><span>Já recebida</span><b>${brl(t.paga)}</b><small>Soma de todos os pagamentos.</small></div>
    ${t.debito > 0 ? `<div class="is-neg"><span>Débito</span><b>${brl(t.debito)}</b><small>Estornos ou ajustes negativos. Sai do próximo pagamento.</small></div>` : ''}
    <div><span>Vendas de ${esc(mesNome(m.mes))}</span><b>${brl(m.vendas)}</b><div class="vbar"><i style="width:${pctMeta.toFixed(1)}%"></i></div>
      <small>${m.bonusPrevisto > 0 ? `Meta batida! Bônus previsto: ${brl(m.bonusPrevisto)}.` : `Faltam ${brl(m.falta)} para o bônus de ${pct(m.pp)} sobre o mês (meta ${brl(m.meta)}).`} Conta o valor dos produtos das vendas quitadas no mês.</small></div>`;
}
function rotuloLanc(l) {
  if (l.tipo === 'comissao') return `Comissão · ${l.cliente || 'venda'}${l.situacao === 'anulada' ? ` (${STN[l.status] || l.status})` : ''}`;
  if (l.tipo === 'estorno') return `Estorno · ${l.cliente || 'venda'}${l.status ? ` (${STN[l.status] || l.status})` : ''}`;
  if (l.tipo === 'bonus') return `Bônus de ${mesNome(l.competencia)} · ${pct(l.pp)} sobre ${brl(l.base)}`;
  if (l.tipo === 'ajuste') return `Ajuste · ${l.motivo || ''}`;
  return l.tipo;
}
const lancDaVenda = id => vs.conta && vs.conta.lancamentos.find(l => l.id === `v:${id}`);
const ENCERRADA = s => s === 'cancelado' || s === 'devolvido';
function comissaoTxt(v) {
  if (v.vendaInterna) return '<small class="muted">venda interna</small>';
  const l = lancDaVenda(v.id);
  if (ENCERRADA(v.status) && !(l && l.pago)) return '<small class="muted">sem comissão</small>';
  const sit = v.status === 'rascunho' ? 'se fechar' : l ? SIT[l.situacao] : (['cancelado', 'devolvido'].includes(v.status) ? 'sem comissão' : '');
  return `${brl(v.totais.comissao)}${sit ? `<br><small class="muted">${esc(sit)}</small>` : ''}`;
}
function recebidoTxt(v) {
  const p = v.pagamento;
  if (!p || v.status === 'rascunho' || (!p.recebido && !p.pendentes)) return '';
  return `<br><small class="${p.pagoIntegral ? 'cob-rec is-ok' : 'cob-rec'}">${p.pagoIntegral ? 'pago por inteiro' : `recebido ${brl(p.recebido)}`}</small>`;
}
function renderVendas() {
  $('#vEmpty').hidden = vs.vendas.length > 0;
  $('#vBody').innerHTML = vs.vendas.map(v => `<tr data-id="${esc(v.id)}">
    <td><b>${esc(v.cliente.nome || '(sem nome)')}</b><br><small class="muted">${v.itens.length} ${v.itens.length === 1 ? 'fórmula' : 'fórmulas'}</small></td>
    <td>${stPill(v.status)}${v.aprovacao && v.aprovacao.status === 'pendente' ? '<br><small class="muted">desconto em aprovação</small>' : v.aprovacao && v.aprovacao.status === 'recusada' ? '<br><small class="err">desconto recusado</small>' : ''}</td>
    <td class="num">${brl(v.totais.total)}${recebidoTxt(v)}</td>
    <td class="num">${comissaoTxt(v)}</td>
    <td>${dhBR(v.datas.atualizadaEm)}</td>
    <td><div class="acts"><button class="btn btn--sm btn--ghost" data-ver="${esc(v.id)}">Ver</button></div></td></tr>`).join('');
}
$('#vBody').addEventListener('click', e => {
  const b = e.target.closest('[data-ver]'); if (!b) return;
  vs.aberta = b.dataset.ver; renderDetalhe();
  $('#vDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
function renderDetalhe() {
  const box = $('#vDet'), v = vs.vendas.find(x => x.id === vs.aberta);
  if (!v) { box.hidden = true; vs.aberta = null; return; }
  box.hidden = false;
  const a = v.aprovacao, l = lancDaVenda(v.id), d = v.datas || {};
  const datas = [['Criada', d.criadaEm && dhBR(d.criadaEm)], ['Enviada', dBR(d.enviadaEm)], ['Sinal pago', dBR(d.sinalEm)], ['Em produção', dBR(d.producaoEm)], ['Faturada', dBR(d.faturadoEm)], ['Pago por inteiro', dBR(d.pagoIntegralEm)], ['Pagamento compensado', dBR(d.quitadoEm)], ['Cancelada', dBR(d.canceladoEm)], ['Devolvida', dBR(d.devolvidoEm)]].filter(x => x[1]);
  box.innerHTML = `
    <div class="vdet__head"><div><h3>${esc(v.cliente.nome || '(sem nome)')}</h3><div>${stPill(v.status)}${v.vendaInterna ? ' <span class="st">Venda interna</span>' : ''}</div></div>
      <button class="icon-btn" data-vx title="Fechar">✕</button></div>
    ${a && a.status === 'pendente' ? '<p class="banner banner--warn mt">Desconto aguardando aprovação da CapsBR.</p>' : ''}
    ${a && a.status === 'recusada' ? `<p class="banner banner--error mt">Desconto recusado.${a.nota ? ' CapsBR: ' + esc(a.nota) : ''} Edite a venda e ajuste o desconto.</p>` : ''}
    ${a && a.status === 'aprovada' && a.nota ? `<p class="banner banner--info mt">Desconto aprovado. CapsBR: ${esc(a.nota)}</p>` : ''}
    ${v.motivo ? `<p class="banner banner--info mt">Motivo: ${esc(v.motivo)}</p>` : ''}
    ${v.pendencias.length ? `<div class="ped-pend"><p class="banner banner--warn">Para enviar, falta:</p><ul>${v.pendencias.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}
    <dl class="vdet__grid">
      <div><dt>CPF ou CNPJ</dt><dd>${esc(v.cliente.documento || 'não informado')}</dd></div>
      <div><dt>Contato</dt><dd>${esc([v.cliente.contato, v.cliente.email].filter(Boolean).join(' · ') || 'não informado')}</dd></div>
      <div><dt>Origem do lead</dt><dd>${esc(v.origemLead || 'não informada')}</dd></div>
      <div><dt>Forma de pagamento</dt><dd>${esc(FORMA[v.formaPagamento] || v.formaPagamento || '')}</dd></div>
      <div><dt>Frete</dt><dd>${v.frete && v.frete.valor ? `${brl(v.frete.valor)}${v.frete.descricao ? ' · ' + esc(v.frete.descricao) : ''}` : 'não informado'}</dd></div>
      ${v.observacao ? `<div><dt>Observação</dt><dd>${esc(v.observacao)}</dd></div>` : ''}
    </dl>
    <div class="table-wrap"><table class="table"><thead><tr><th>Fórmula</th><th class="num">Qtd</th><th class="num">Desconto</th><th class="num">Produtos</th><th class="num">Comissão</th></tr></thead><tbody>
      ${v.linhas.map(x => `<tr><td><b>${esc(x.codigo)}</b> ${esc(x.titulo || '')}</td><td class="num">${nf(x.quantidade)}</td><td class="num">${x.descontoPct ? pct(x.descontoPct) : ''}</td><td class="num">${brl(x.produtos)}</td><td class="num">${brl(x.comissaoValor)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="ped-tot mt">
      <div><span>Produtos</span><b>${brl(v.totais.produtos)}</b></div>
      <div><span>Rótulo, ANVISA, arte e frete</span><b>${brl(v.totais.repasses + (v.totais.frete || 0))}</b></div>
      <div><span>Total para o cliente</span><b>${brl(v.totais.total)}</b></div>
      <div class="ped-com"><span>Sua comissão</span><b>${brl(ENCERRADA(v.status) && !(l && l.pago) ? 0 : v.totais.comissao)}</b><small>${v.vendaInterna ? 'Venda interna: sem comissão.' : ENCERRADA(v.status) ? (l && l.pago ? 'Já paga: o valor volta como estorno no próximo pagamento.' : `Venda ${STN[v.status].toLowerCase()}: sem comissão.`) : l ? `${esc(SIT[l.situacao] || '')}${l.dataPagamento && l.situacao !== 'paga' && l.situacao !== 'prevista' ? ', até ' + dBR(l.dataPagamento) : ''}` : v.status === 'rascunho' ? 'Prevista se a venda fechar.' : ''}</small></div>
    </div>
    ${datas.length ? `<p class="hint">${datas.map(([k, x]) => `${k}: <b>${esc(x)}</b>`).join(' · ')}</p>` : ''}
    ${v.status !== 'rascunho' ? '<div data-cob></div>' : ''}
    <h4 class="vsub mt">Histórico</h4>
    <ul class="vhist">${v.historico.slice().reverse().map(h => `<li>${stPill(h.status)} <small>${dhBR(h.em)} · ${esc(h.quem)}</small>${h.nota ? `<br><small>${esc(h.nota)}</small>` : ''}</li>`).join('')}</ul>
    <div class="ped-acts">
      ${EDITAVEL.includes(v.status) ? `<button class="btn btn--ghost btn--sm" data-va="editar">${v.status === 'rascunho' ? 'Editar' : 'Corrigir cliente ou frete'}</button>` : ''}
      ${v.status === 'rascunho' ? `<button class="btn btn--primary btn--sm" data-va="enviar" ${v.pendencias.length ? 'disabled' : ''}>Enviar para a CapsBR</button>` : ''}
      ${['rascunho', 'aguardando_sinal'].includes(v.status) ? '<button class="btn btn--danger-ghost btn--sm" data-va="cancelar">Cancelar venda</button>' : ''}
      ${v.status === 'rascunho' ? '<button class="btn btn--danger-ghost btn--sm" data-va="apagar">Apagar rascunho</button>' : ''}
    </div>`;
  const cob = box.querySelector('[data-cob]');
  if (cob) painelCobrancas(cob, {
    api, rota: '/api/vendedor/app', vendaId: v.id, cliente: v.cliente, toast, sessaoExpirou,
    onMudou: d => { if (d.estado === 'pago' || (d.resumo && d.resumo.recebido !== v.pagamento.recebido)) loadVendas(); },
  });
}
$('#vDet').addEventListener('click', async e => {
  if (e.target.closest('[data-vx]')) { vs.aberta = null; renderDetalhe(); return; }
  const b = e.target.closest('[data-va]'); if (!b) return;
  const v = vs.vendas.find(x => x.id === vs.aberta); if (!v) return;
  const acao = b.dataset.va;
  if (acao === 'editar') {
    const r = await api(`/api/vendedor/app?r=vendas&id=${encodeURIComponent(v.id)}`);
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
    return abrirVenda(r.data, null);
  }
  if (acao === 'enviar') {
    if (!confirm('Enviar a venda para a CapsBR? Depois do envio, fórmulas, quantidades e descontos não mudam mais.')) return;
    if (await acaoVenda(v.id, 'enviar')) { toast('Venda enviada para a CapsBR.', 'ok'); loadVendas(); }
  } else if (acao === 'cancelar') {
    const motivo = prompt(v.pagamento && v.pagamento.pendentes ? 'Por que a venda foi cancelada? As cobranças em aberto desta venda também serão canceladas.' : 'Por que a venda foi cancelada?');
    if (motivo === null) return;
    if (motivo.trim().length < 3) return toast('Informe o motivo do cancelamento.', 'err');
    if (await acaoVenda(v.id, 'cancelar', motivo.trim())) { toast('Venda cancelada.'); loadVendas(); }
  } else if (acao === 'apagar') {
    if (!confirm('Apagar este rascunho de venda?')) return;
    const r = await api(`/api/vendedor/app?r=vendas&id=${encodeURIComponent(v.id)}`, { method: 'DELETE' });
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao apagar.', 'err');
    if (ped.vendaId === v.id) limparPedido();
    vs.aberta = null; toast('Rascunho apagado.'); loadVendas();
  }
});

/* ---------- extrato ---------- */
const ex = { dados: null, seq: 0 };
async function loadExtrato() {
  const seq = ++ex.seq, de = $('#exDe').value, ate = $('#exAte').value;
  const r = await api(`/api/vendedor/app?r=extrato&de=${encodeURIComponent(de)}&ate=${encodeURIComponent(ate)}`).catch(() => ({ ok: false, data: {} }));
  if (seq !== ex.seq || sessaoExpirou(r)) return;
  if (!r.ok) { $('#exBody').innerHTML = `<tr><td colspan="5" class="err">${esc(r.data.error || 'Erro ao carregar o extrato.')}</td></tr>`; return; }
  ex.dados = r.data;
  const e = r.data, t = e.totais, neg = n => (n < 0 ? 'neg' : '');
  $('#exSum').innerHTML = `<span>${esc(periodoTxt(e))}</span><span>Saldo anterior <b>${brl(e.saldoInicial)}</b></span><span>Créditos <b>${brl(t.creditos)}</b></span><span>Débitos <b>${brl(t.debitos)}</b></span><span>Pagamentos <b>${brl(t.pagamentos)}</b></span><span>Saldo final <b class="${neg(e.saldoFinal)}">${brl(e.saldoFinal)}</b></span>`;
  $('#exBody').innerHTML = (e.de ? `<tr><td>${dBR(e.de)}</td><td class="muted">Saldo anterior</td><td></td><td class="num ${neg(e.saldoInicial)}">${brl(e.saldoInicial)}</td><td></td></tr>` : '')
    + (e.linhas.length ? e.linhas.map(l => `<tr><td>${dBR(l.data)}</td><td>${esc(l.descricao)}</td><td class="num ${neg(l.valor)}">${brl(l.valor)}</td><td class="num ${neg(l.saldo)}"><b>${brl(l.saldo)}</b></td>
      <td>${l.tipo === 'pagamento' ? '<span class="muted">pago</span>' : l.situacao === 'paga' ? '<span class="muted">já pago</span>' : l.pagarAte ? dBR(l.pagarAte) : ''}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">Nenhuma movimentação no período.</td></tr>');
  $('#exPrev').innerHTML = e.previstas.length ? `<p class="hint">Comissões previstas, ainda fora do saldo (vendas em andamento): <b>${brl(t.previstas)}</b> em ${e.previstas.length} ${e.previstas.length === 1 ? 'venda' : 'vendas'}.</p>` : '';
}
$('#exAtalho').addEventListener('click', e => {
  const b = e.target.closest('[data-p]'); if (!b) return;
  $$('#exAtalho button').forEach(x => x.classList.toggle('is-active', x === b));
  const p = periodo(b.dataset.p); $('#exDe').value = p.de; $('#exAte').value = p.ate;
  loadExtrato();
});
['#exDe', '#exAte'].forEach(id => $(id).addEventListener('change', () => { $$('#exAtalho button').forEach(x => x.classList.remove('is-active')); loadExtrato(); }));
$('#exCsv').addEventListener('click', () => { if (ex.dados) baixarCSV(`extrato-comissoes-${hojeArquivo()}.csv`, extratoCSV(ex.dados)); });
$('#exPdf').addEventListener('click', () => {
  if (!ex.dados) return;
  if (!imprimir({ titulo: 'Extrato de comissões', subtitulo: `${$('#userName').textContent} · ${periodoTxt(ex.dados)}`, html: extratoHtml(ex.dados) })) toast('O navegador bloqueou a janela. Libere pop-ups para este site.', 'err');
});
$('#vCsv').addEventListener('click', () => {
  if (!vs.vendas.length) return toast('Nenhuma venda para exportar.');
  const rows = [['Criada em', 'Cliente', 'CPF/CNPJ', 'Situação', 'Fórmulas', 'Produtos', 'Rótulo, ANVISA e arte', 'Frete', 'Total', 'Comissão', 'Comissão: situação', 'Pagamento compensado em']];
  for (const v of vs.vendas) {
    const l = lancDaVenda(v.id), enc = ENCERRADA(v.status) && !(l && l.pago);
    rows.push([dBR(new Date(v.datas.criadaEm).toLocaleDateString('en-CA')), v.cliente.nome, v.cliente.documento, STN[v.status], v.itens.length, v.totais.produtos, v.totais.repasses, v.totais.frete || 0, v.totais.total,
      v.vendaInterna || enc ? 0 : v.totais.comissao, v.vendaInterna ? 'Venda interna' : enc ? 'Sem comissão' : v.status === 'rascunho' ? 'Rascunho' : l ? SIT[l.situacao] : '', dBR(v.datas.quitadoEm)]);
  }
  baixarCSV(`minhas-vendas-${hojeArquivo()}.csv`, rows);
});

boot();
