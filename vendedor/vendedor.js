/* CapsBR · área do vendedor
   Fase 1: entrar, sair, trocar senha.
   Fase 2A: fórmulas com comissão, novo pedido (calculado no servidor) e propostas. */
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
  window.scrollTo(0, 0);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) tab(b.dataset.tab); });
const sessaoExpirou = r => { if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo.'); return true; } return false; };

/* ---------- fórmulas e comissões ---------- */
const cat = { produtos: [], q: '', tipo: '' };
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
  const list = cat.produtos.filter(p => (!cat.tipo || p.tipo === cat.tipo) && (!q || [p.codigo, p.titulo, p.categoria].join(' ').toLowerCase().includes(q)));
  $('#fempty').hidden = list.length > 0;
  $('#flist').innerHTML = list.map(p => `<article class="fcard">
    <header><div><b>${esc(p.titulo)}</b><small>${esc(p.codigo)} · ${esc(p.tipo)} · ${esc(p.tamanho)}</small></div></header>
    <div class="table-wrap"><table class="table ftable"><thead><tr><th>Quantidade</th><th class="num">Preço un.</th><th class="num">Total dos produtos</th><th class="num">Sua comissão</th><th class="num">Desconto sozinho</th><th></th></tr></thead><tbody>
    ${p.faixas.map(f => f.disponivel ? `<tr><td>${nf(f.qtd)} un.</td><td class="num">${brl(f.precoUnit)}</td><td class="num">${brl(f.totalProdutos)}</td>
      <td class="num">${tag(f)} <b>${brl(f.comissaoValor)}</b></td><td class="num">${f.descontoAutoPct > 0 ? 'até ' + pct(f.descontoAutoPct) : 'sem desconto'}</td>
      <td class="num"><button class="btn btn--sm btn--ghost" data-add="${esc(p.codigo)}" data-q="${f.qtd}">Adicionar ao pedido</button></td></tr>`
      : `<tr class="is-off"><td>${nf(f.qtd)} un.</td><td class="num">${brl(f.precoUnit)}</td><td colspan="4" class="muted">Indisponível no momento. Consulte a CapsBR.</td></tr>`).join('')}
    </tbody></table></div></article>`).join('');
}
$('#fq').addEventListener('input', e => { cat.q = e.target.value; renderCatalogo(); });
$('#ftipo').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  cat.tipo = b.dataset.v; $$('#ftipo button').forEach(x => x.classList.toggle('is-active', x === b)); renderCatalogo();
});
$('#flist').addEventListener('click', e => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  addItem(b.dataset.add, Number(b.dataset.q));
  tab('pedido');
});

/* ---------- novo pedido ---------- */
const ped = { id: null, itens: [], calc: null, timer: 0, seq: 0 };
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
  if (ped.itens.some(i => i.codigo === codigo)) { if (qtd) ped.itens.find(i => i.codigo === codigo).quantidade = qtd; }
  else ped.itens.push({ codigo, quantidade: qtd || faixasOk(p)[0].qtd, descontoPct: 0, rotulo: p.rotulos[0] });
  renderPedido(); recalc();
}
function renderPedido() {
  $('#pedVazio').hidden = ped.itens.length > 0;
  $('#pedRes').hidden = !ped.itens.length;
  $('#pedTitle').textContent = ped.id ? 'Editar proposta' : 'Novo pedido';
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
  ped.timer = setTimeout(async () => {
    const seq = ++ped.seq;
    if (!ped.itens.length) { ped.calc = null; renderPedido(); return; }
    const r = await api('/api/vendedor/app?r=calcular', { method: 'POST', body: { id: ped.id, itens: ped.itens } }).catch(() => ({ ok: false, data: {} }));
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
  $('#totProd').textContent = brl(c.totais.produtos);
  $('#totRep').textContent = brl(c.totais.repasses);
  $('#totTot').textContent = brl(c.totais.total);
  $('#totCom').textContent = brl(c.totais.comissao);
  $('#pedAprov').hidden = !c.precisaAprovacao;
  showErr($('#pedErr'), c.erros && c.erros.length ? c.erros.join(' ') : '');
  $('#pedSalvar').disabled = !!(c.erros && c.erros.length);
}
function limparPedido() {
  Object.assign(ped, { id: null, itens: [], calc: null });
  $('#pedCliente').value = ''; $('#pedJust').value = '';
  $('#pedLink').hidden = true; showErr($('#pedErr'), '');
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
  const body = { cliente: $('#pedCliente').value.trim(), itens: ped.itens, justificativa: $('#pedJust').value.trim() };
  const btn = $('#pedSalvar'); btn.disabled = true; btn.textContent = 'Salvando…';
  const r = ped.id
    ? await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(ped.id)}`, { method: 'PUT', body }).catch(() => ({ ok: false, data: {} }))
    : await api('/api/vendedor/app?r=propostas', { method: 'POST', body }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false; btn.textContent = 'Salvar proposta';
  if (sessaoExpirou(r)) return;
  if (!r.ok) return showErr($('#pedErr'), r.data.error || 'Não foi possível salvar.');
  showErr($('#pedErr'), '');
  ped.id = r.data.id;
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
    <td><b>${esc(p.cliente || '(sem nome)')}</b><br><small class="muted">${p.formulas} ${p.formulas === 1 ? 'fórmula' : 'fórmulas'}</small></td>
    <td>${SITU[p.status] || esc(p.status)}${p.aprovacao && p.aprovacao.nota ? `<br><small class="muted">CapsBR: ${esc(p.aprovacao.nota)}</small>` : ''}</td>
    <td class="num">${p.totais ? brl(p.totais.total) : ''}</td>
    <td class="num">${p.totais ? brl(p.totais.comissao) : ''}</td>
    <td>${p.atualizadoEm ? new Date(p.atualizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
    <td><div class="acts">
      ${p.linkLiberado ? `<button class="icon-btn" data-copy="${esc(linkDe(p.id))}" title="Copiar link">⎘</button><a class="icon-btn" href="${esc(linkDe(p.id))}" target="_blank" rel="noopener" title="Abrir">↗</a>` : ''}
      <button class="icon-btn" data-ed="${esc(p.id)}" title="Editar">✎</button>
      <button class="icon-btn icon-btn--del" data-del="${esc(p.id)}" title="Excluir">🗑</button>
    </div></td></tr>`).join('');
}
$('#propReload').addEventListener('click', loadPropostas);
$('#propBody').addEventListener('click', async e => {
  const ed = e.target.closest('[data-ed]'), del = e.target.closest('[data-del]');
  if (ed) {
    const r = await api(`/api/vendedor/app?r=propostas&id=${encodeURIComponent(ed.dataset.ed)}`);
    if (sessaoExpirou(r)) return;
    if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
    Object.assign(ped, { id: r.data.id, itens: r.data.itens.map(i => ({ ...i })), calc: null });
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

boot();
