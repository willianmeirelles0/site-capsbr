/* =========================================================
   CapsBR · painel administrativo
   Edita um rascunho local do catálogo; "Salvar e publicar" valida
   e grava no servidor (PUT /api/admin/catalog).
   ========================================================= */
import { TIPOS, ROTULO_QTYS, DESTAQUES, LIMITS, clean, slugify, toNumber, brl, maxDiscount, normalizeProduct, normalizeCatalog } from './validate.js';
import { baixarCSV, baixarJSON, imprimir, periodo, periodoTxt, extratoCSV, extratoHtml, hojeArquivo } from './relatorio.js';
import { painelCobrancas } from './cobrancas.js';
import { OBJETIVOS, objetivosDe, objetivosDaBusca } from './objetivos.js';
import { montarSino, textoAbertura, rastreada } from './atividade.js';
import { montarTiny } from './tiny.js';
import { montarPesos } from './pesos.js';
import { painelTiny, seloTiny } from './tinyVenda.js';
import { enderecoHTML, lerEndereco, ligarCep } from './endereco.js';
const OBJ_NOME = Object.fromEntries(OBJETIVOS.map(o => [o.id, o.nome]));

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = v => JSON.parse(JSON.stringify(v));
const fmtInt = n => Number(n).toLocaleString('pt-BR');
const money = n => Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '';
const LS_KEY = 'capsbr-admin-draft';

const state = {
  catalog: null,     // última versão publicada (normalizada pelo servidor)
  meta: { rev: 0 },
  defaults: null,
  store: 'file',
  draft: null,       // o que está sendo editado
  baseJSON: '',
  errors: [],
  view: 'produtos',
  q: '', tipo: '', forn: '',
  sel: new Set(),    // códigos marcados para edição em massa
  saving: false,
};

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'x-capsbr-admin': '1', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { }
  return { ok: res.ok, status: res.status, data };
}

/* ---------- toast / modal ---------- */
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' toast--' + kind : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, kind === 'err' ? 5000 : 2800);
}

let modalResolve = null;
function modal({ title, html, ok = 'Confirmar', cancel = 'Cancelar', danger = false, input = null }) {
  $('#mTitle').textContent = title;
  $('#mBody').innerHTML = html || '';
  if (input) $('#mBody').insertAdjacentHTML('beforeend', `<label class="field"><span>${esc(input.label)}</span><input type="text" id="mInput" maxlength="${input.max || 120}" placeholder="${esc(input.placeholder || '')}"></label>`);
  const okBtn = $('#mOk');
  okBtn.textContent = ok;
  okBtn.className = 'btn ' + (danger ? 'btn--danger' : 'btn--primary');
  $('#mCancel').textContent = cancel;
  $('#mCancel').hidden = cancel === null;
  $('#modal').hidden = false;
  setTimeout(() => (input ? $('#mInput') : okBtn).focus(), 30);
  return new Promise(r => { modalResolve = r; });
}
function closeModal(val) {
  if (!modalResolve) return;
  const input = $('#mInput');
  const r = modalResolve; modalResolve = null;
  $('#modal').hidden = true;
  r(val ? (input ? { value: input.value } : true) : false);
}
$('#mOk').addEventListener('click', () => closeModal(true));
$('#mCancel').addEventListener('click', () => closeModal(false));
$('.modal__veil').addEventListener('click', () => closeModal(false));
$('#mBody').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'mInput') { e.preventDefault(); closeModal(true); } });

/* ---------- login ---------- */
let sino = null;
async function boot() {
  const { data } = await api('/api/admin/session').catch(() => ({ data: {} }));
  state.store = data.store || 'file';
  if (!data.configured) {
    showLogin('O painel ainda não tem senha. Defina a variável ADMIN_PASSWORD (mínimo 8 caracteres) na Vercel e publique de novo.', true);
    return;
  }
  if (!data.authed) return showLogin();
  await loadAll();
}

function showLogin(msg = '', lock = false) {
  $('#app').hidden = true;
  $('#login').hidden = false;
  const err = $('#loginErr');
  err.hidden = !msg; err.textContent = msg;
  $('#loginPw').disabled = lock; $('#loginBtn').disabled = lock;
  if (!lock) setTimeout(() => $('#loginPw').focus(), 50);
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn'), pw = $('#loginPw').value;
  if (!pw) return;
  btn.disabled = true; btn.textContent = 'Entrando…';
  const r = await api('/api/admin/session', { method: 'POST', body: { password: pw } }).catch(() => ({ ok: false, data: { error: 'Sem conexão. Tente de novo.' } }));
  btn.disabled = false; btn.textContent = 'Entrar';
  if (!r.ok) {
    $('#loginErr').hidden = false; $('#loginErr').textContent = r.data.error || 'Não foi possível entrar.';
    $('#loginPw').select();
    return;
  }
  $('#loginPw').value = '';
  if (state.draft) { $('#login').hidden = true; $('#app').hidden = false; toast('Sessão renovada. Suas alterações continuam aqui.', 'ok'); return; }
  await loadAll();
});

$('#logoutBtn').addEventListener('click', async () => {
  if (isDirty() && !(await modal({ title: 'Sair sem salvar?', html: '<p>Há alterações que ainda não foram publicadas. Elas ficam guardadas neste navegador e podem ser recuperadas no próximo acesso.</p>', ok: 'Sair' }))) return;
  await api('/api/admin/session', { method: 'DELETE' }).catch(() => { });
  state.draft = null;
  showLogin();
});

/* ---------- carga ---------- */
async function loadAll() {
  const r = await api('/api/admin/catalog');
  if (r.status === 401) return showLogin();
  if (!r.ok) { showLogin(r.data.error || 'Erro ao carregar o catálogo.'); return; }
  state.catalog = r.data.catalog;
  state.meta = r.data.meta || { rev: 0 };
  state.defaults = r.data.defaults;
  setDraft(clone(state.catalog), true);
  $('#login').hidden = true;
  $('#app').hidden = false;
  if (!sino) sino = montarSino({
    mount: $('.top__actions'), api, rota: '/api/admin/comercial',
    onItem: it => {
      if (it.tipo === 'proposta.aberta') { go('propostas'); return; }
      if (it.vendaId) { go('vendas'); abrirVendaAdm(it.vendaId); }
    },
  });
  offerRecovery();
  go(location.hash.slice(1) || 'produtos');
  loadAprovacoes(true); // contador de pedidos de desconto no menu
}

function setDraft(cat, asBase = false) {
  state.draft = cat;
  if (asBase) state.baseJSON = JSON.stringify(cat);
  refresh();
}

/* rascunho guardado no navegador (fechou a aba sem salvar) */
function persistDraft() {
  try {
    if (isDirty()) localStorage.setItem(LS_KEY, JSON.stringify({ rev: state.meta.rev, at: Date.now(), draft: state.draft }));
    else localStorage.removeItem(LS_KEY);
  } catch { }
}
function offerRecovery() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch { }
  if (!saved || !saved.draft || JSON.stringify(saved.draft) === state.baseJSON) return;
  const when = new Date(saved.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const stale = saved.rev !== state.meta.rev;
  showBanner('info', `Há alterações não publicadas de ${when}${stale ? ' (feitas sobre uma versão mais antiga)' : ''}.`, [
    ['Recuperar', () => { setDraft(saved.draft); hideBanner(); toast('Alterações recuperadas. Revise e salve.', 'ok'); }],
    ['Descartar', () => { localStorage.removeItem(LS_KEY); hideBanner(); }],
  ]);
}

/* ---------- estado geral ---------- */
const isDirty = () => !!state.draft && JSON.stringify(state.draft) !== state.baseJSON;

let refreshT = 0;
function refresh() {
  state.errors = normalizeCatalog(state.draft).errors;
  updateChrome();
  renderView();
  clearTimeout(refreshT);
  refreshT = setTimeout(persistDraft, 400);
}
// atualizações leves enquanto digita (sem redesenhar a tela)
function touch() {
  state.errors = normalizeCatalog(state.draft).errors;
  updateChrome();
  showSiteErrors();
  renderSiteDerived();
  clearTimeout(refreshT);
  refreshT = setTimeout(persistDraft, 400);
}

function updateChrome() {
  const dirty = isDirty(), nErr = state.errors.length;
  $('#saveBtn').disabled = !dirty || state.saving;
  $('#discardBtn').disabled = !dirty || state.saving;
  const st = $('#status');
  if (nErr && dirty) { st.className = 'status status--error'; st.textContent = nErr === 1 ? '1 problema para corrigir' : `${nErr} problemas para corrigir`; }
  else if (dirty) { st.className = 'status status--dirty'; st.textContent = 'Alterações não publicadas'; }
  else { st.className = 'status status--clean'; st.textContent = 'Tudo publicado'; }
  const m = state.meta;
  $('#metaInfo').textContent = m.rev ? `Versão ${m.rev} · publicada em ${new Date(m.savedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : 'Catálogo padrão do site (ainda não editado)';
  $('#navCount').textContent = state.draft.products.length;
  if (state.store === 'none' && !$('#banner').dataset.kind) showBanner('error', 'O banco de dados não está conectado, então salvar não vai funcionar. Na Vercel, abra o projeto, vá em Storage e conecte o Upstash Redis.');
}

function showBanner(kind, text, actions = []) {
  const b = $('#banner');
  b.className = 'banner banner--' + kind; b.dataset.kind = kind;
  b.innerHTML = `<span>${esc(text)}</span>`;
  actions.forEach(([label, fn]) => { const btn = document.createElement('button'); btn.className = 'btn btn--ghost'; btn.textContent = label; btn.onclick = fn; b.append(btn); });
  b.hidden = false;
}
function hideBanner() { const b = $('#banner'); b.hidden = true; delete b.dataset.kind; }

/* ---------- navegação ---------- */
const TITLES = { produtos: 'Produtos', campanha: 'Campanha', valores: 'Custos do pedido', contato: 'Contato e avisos', catalogo: 'Catálogo', propostas: 'Propostas', historico: 'Histórico', backup: 'Backup', equipe: 'Equipe', auditoria: 'Auditoria', aprovacoes: 'Aprovações', vendas: 'Vendas', comissoes: 'Comissões', custos: 'Custos e comissões', parametros: 'Parâmetros comerciais' };
function go(view) {
  if (!TITLES[view]) view = 'produtos';
  state.view = view;
  $$('#nav button').forEach(b => b.classList.toggle('is-active', b.dataset.view === view));
  $$('.view').forEach(v => { v.hidden = v.dataset.view !== view; });
  $('#viewTitle').textContent = TITLES[view];
  if (location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
  $('#app').classList.remove('is-menu');
  renderView();
  if (view === 'historico') loadHistory();
  if (view === 'catalogo') renderCatalogLink();
  if (view === 'propostas') loadPropostas();
  if (view === 'equipe') loadEquipe();
  if (view === 'auditoria') loadAuditoria(true);
  if (view === 'aprovacoes') loadAprovacoes();
  if (view === 'vendas') loadVendasAdm();
  if (view === 'comissoes') loadComissoes();
  if (view === 'custos') loadCustos();
  if (view === 'parametros') loadParametros();
  window.scrollTo(0, 0);
}
$('#nav').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b) go(b.dataset.view); });
$('#menuBtn').addEventListener('click', () => $('#app').classList.toggle('is-menu'));
window.addEventListener('hashchange', () => go(location.hash.slice(1)));

function renderView() {
  if (!state.draft) return;
  if (state.view === 'produtos') renderProducts();
  else if (['campanha', 'valores', 'contato'].includes(state.view)) renderSite();
}

/* =========================================================
   PRODUTOS
   ========================================================= */
const productErrors = i => state.errors.filter(e => e.index === i);

function renderProducts() {
  const list = state.draft.products;
  const q = state.q.trim().toLowerCase();
  const filtering = !!(q || state.tipo || state.forn);
  renderFornFilter();
  const rows = list.map((p, i) => ({ p, i })).filter(({ p }) =>
    (!state.tipo || p.tipo === state.tipo) && fornMatch(p) &&
    (!q || [p.titulo, p.nome, p.id, p.categoria, p.slug, ...objetivosDe(p).map(o => OBJ_NOME[o])].join(' ').toLowerCase().includes(q) || objetivosDe(p).some(o => objetivosDaBusca(q).includes(o))));
  $('#pTable tbody').innerHTML = rows.map(({ p, i }) => {
    const errs = productErrors(i);
    const keys = Object.keys(p.volumes || {}).map(Number).sort((a, b) => a - b);
    const last = keys.length ? p.volumes[keys[keys.length - 1]] : null;
    const img = /sach[eê]/i.test(p.tamanho || '') ? 'saches' : IMG_BY_TIPO[p.tipo] || 'capsulas';
    return `<tr data-i="${i}" class="${errs.length ? 'is-err' : ''}${p.ativo === false ? ' is-off' : ''}">
      <td class="c-sel"><input type="checkbox" data-act="sel" ${state.sel.has(p.id) ? 'checked' : ''} aria-label="Selecionar ${esc(p.id)}"></td>
      <td><div class="ord"><input type="number" class="ord-pos" inputmode="numeric" min="1" max="${list.length}" value="${i + 1}" data-i="${i}" title="Posição" ${filtering ? 'disabled' : ''}>
        <button class="icon-btn" data-act="up" title="Subir" ${i === 0 || filtering ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-act="down" title="Descer" ${i === list.length - 1 || filtering ? 'disabled' : ''}>↓</button></div></td>
      <td><div class="prod"><img src="/assets/img/${img}-card.jpg" alt="" loading="lazy"><div><b>${esc(p.titulo || 'Sem nome')}</b><small>${esc(p.id || 'sem código')}${errs.length ? `<span class="tag-err">${errs.length === 1 ? '1 problema' : errs.length + ' problemas'}</span>` : ''}</small></div></div></td>
      <td>${esc(p.tipo)} · <span class="muted">${esc(p.categoria)}</span></td>
      <td class="num">${last ? `<b>${brl(last[1])}</b><br><small class="muted"><s>${brl(last[0])}</s> · ${fmtInt(keys[keys.length - 1])} un.</small>` : '<span class="muted">sem preço</span>'}</td>
      <td class="num">${p.desconto ? `-${p.desconto}%` : '<span class="muted">sem selo</span>'}</td>
      <td>${p.destaque ? esc(p.destaque) : '<span class="muted">sem destaque</span>'}</td>
      <td class="c-hot"><label class="switch-row mini-switch" title="Ativo no catálogo"><input type="checkbox" data-act="ativo" ${p.ativo !== false ? 'checked' : ''}><span class="switch"></span></label></td>
      <td><div class="acts">
        <button class="icon-btn" data-act="edit" title="Editar">✎</button>
        <button class="icon-btn" data-act="dup" title="Duplicar">⧉</button>
        <a class="icon-btn" href="/produto.html?p=${encodeURIComponent(p.slug)}" target="_blank" rel="noopener" title="Ver no site (versão publicada)">↗</a>
        <button class="icon-btn icon-btn--del" data-act="del" title="Excluir">🗑</button></div></td>
    </tr>`;
  }).join('');
  $('#pEmpty').hidden = rows.length > 0;
  $('#pEmpty').textContent = list.length ? 'Nenhum produto encontrado com esse filtro.' : 'Nenhum produto. Clique em "+ Novo produto".';
  visibleIds = rows.map(({ p }) => p.id);
  updateBulkBar();
}

$('#q').addEventListener('input', e => { state.q = e.target.value; renderProducts(); });
$('#fTipo').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  state.tipo = b.dataset.v;
  $$('#fTipo button').forEach(x => x.classList.toggle('is-active', x === b));
  renderProducts();
});

$('#pTable tbody').addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el || el.tagName === 'INPUT') return;
  const i = +el.closest('tr').dataset.i, list = state.draft.products, p = list[i];
  const act = el.dataset.act;
  if (act === 'edit') openEditor(i);
  else if (act === 'up' && i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; refresh(); }
  else if (act === 'down' && i < list.length - 1) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; refresh(); }
  else if (act === 'dup') {
    if (list.length >= LIMITS.products) return toast(`Limite de ${LIMITS.products} produtos.`, 'err');
    const c = clone(p);
    c.titulo = (p.titulo + ' (cópia)').slice(0, 80); c.nome = c.titulo;
    c.id = nextId(p.tipo); c.slug = uniqueSlug(slugify(c.titulo));
    c.destaque = ''; c.ativo = false;
    list.splice(i + 1, 0, c); refresh();
    openEditor(i + 1);
    toast('Produto duplicado. Ajuste o nome e o código.', 'ok');
  } else if (act === 'del') {
    if (list.length <= 1) return toast('O catálogo precisa de ao menos um produto.', 'err');
    const ok = await modal({ title: 'Excluir produto?', html: `<p><b>${esc(p.titulo)}</b> (${esc(p.id)}) vai sair do site quando você salvar. Links já compartilhados para esse produto deixam de funcionar.</p>`, ok: 'Excluir', danger: true });
    if (!ok) return;
    list.splice(i, 1); refresh();
    toast('Produto removido do rascunho.');
  }
});
$('#pTable tbody').addEventListener('change', e => {
  if (e.target.classList.contains('ord-pos')) return moveProduct(e.target);
  if (e.target.dataset.act === 'sel') {
    const p = state.draft.products[+e.target.closest('tr').dataset.i];
    if (e.target.checked) state.sel.add(p.id); else state.sel.delete(p.id);
    return updateBulkBar();
  }
  if (e.target.dataset.act !== 'ativo') return;
  const i = +e.target.closest('tr').dataset.i;
  state.draft.products[i].ativo = e.target.checked;
  refresh();
});
// Enter confirma a posição digitada (o "change" de verdade só dispara ao perder o foco)
$('#pTable tbody').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.classList.contains('ord-pos')) { e.preventDefault(); e.target.blur(); }
});
function moveProduct(inp) {
  const list = state.draft.products;
  const from = +inp.dataset.i;
  const raw = Math.round(+inp.value);
  if (!Number.isFinite(raw)) return renderProducts();
  const to = Math.max(1, Math.min(list.length, raw)) - 1;
  if (to === from) return renderProducts();
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  refresh();
  toast(`"${item.titulo}" movido para a posição ${to + 1}.`, 'ok');
}

const ID_PREFIX = { 'Cápsulas': 'C', 'Líquidos': 'L', 'Gomas e Pastilhas': 'G', 'Solúveis': 'S' };
const IMG_BY_TIPO = { 'Cápsulas': 'capsulas', 'Líquidos': 'liquidos', 'Gomas e Pastilhas': 'gomas', 'Solúveis': 'soluveis' };
function nextId(tipo) {
  const pre = ID_PREFIX[tipo] || 'C';
  const used = new Set(state.draft.products.map(p => p.id));
  let n = Math.max(0, ...state.draft.products.map(p => (p.id.match(new RegExp(`^${pre}-(\\d+)$`)) || [])[1] | 0)) + 1;
  while (used.has(`${pre}-${String(n).padStart(3, '0')}`)) n++;
  return `${pre}-${String(n).padStart(3, '0')}`;
}
function uniqueSlug(base, skip = -1) {
  const used = new Set(state.draft.products.filter((_, i) => i !== skip).map(p => p.slug));
  let s = base || 'produto', n = 2;
  while (used.has(s)) s = `${base}-${n++}`;
  return s;
}

/* ---------- editor (gaveta) ---------- */
const form = $('#pForm');
let ed = null; // { index, isNew, slugTouched, startJSON }

$('#newBtn').addEventListener('click', () => {
  if (state.draft.products.length >= LIMITS.products) return toast(`Limite de ${LIMITS.products} produtos.`, 'err');
  const tipo = state.tipo || 'Cápsulas';
  openEditor(-1, {
    id: nextId(tipo), slug: '', titulo: '', nome: '', tipo, categoria: '', tamanho: tipo === 'Líquidos' ? '30 mL' : '60 cápsulas',
    destaque: '', ativo: false, descricao: '', beneficios: [''], volumes: { 300: ['', ''], 500: ['', ''], 1000: ['', ''] }, desconto: '',
    porcao: '', porcoes: '', tabela: [], naoContem: '',
  });
});

function openEditor(index, blank) {
  const p = blank || clone(state.draft.products[index]);
  ed = { index, isNew: index < 0, slugTouched: index >= 0 };
  $('#dMode').textContent = ed.isNew ? 'Novo produto' : `Editando · ${p.id}`;
  $('#dTitle').textContent = p.titulo || 'Novo produto';
  const f = form.elements;
  f.titulo.value = p.titulo; f.nome.value = p.nome && p.nome !== p.titulo ? p.nome : '';
  f.id.value = p.id; f.slug.value = p.slug; f.tipo.value = TIPOS.includes(p.tipo) ? p.tipo : TIPOS[0];
  f.categoria.value = p.categoria; f.tamanho.value = p.tamanho; f.destaque.value = DESTAQUES.includes(p.destaque) ? p.destaque : ''; f.ativo.checked = p.ativo !== false;
  f.descricao.value = p.descricao; f.porcao.value = p.porcao || ''; f.porcoes.value = p.porcoes || ''; f.naoContem.value = p.naoContem || '';
  const objs = objetivosDe(p);
  $('#objGrid').innerHTML = OBJETIVOS.map(o => `<label class="objchk"><input type="checkbox" data-obj="${o.id}"${objs.includes(o.id) ? ' checked' : ''}><span>${esc(o.nome)}</span></label>`).join('');
  // desconto: vazio quando igual ao automático
  const auto = maxDiscount(numVolumes(p.volumes));
  f.desconto.value = p.desconto === '' || p.desconto === auto ? '' : p.desconto;
  f.desconto.placeholder = String(auto);
  $('#catList').innerHTML = [...new Set(state.draft.products.map(x => x.categoria).filter(Boolean))].sort().map(c => `<option value="${esc(c)}">`).join('');
  renderVolRows(Object.entries(p.volumes || {}).map(([q, [de, por]]) => [q, typeof de === 'number' ? money(de) : de, typeof por === 'number' ? money(por) : por]));
  f.fornNome.value = p.fornecedor?.nome || '';
  f.fornAnvisa.value = typeof p.fornecedor?.anvisa === 'number' ? money(p.fornecedor.anvisa) : (p.fornecedor?.anvisa || '');
  f.fornArteGratis.checked = !!p.fornecedor?.arteGratis;
  renderFornRotRows(Object.entries(p.fornecedor?.rotulo || {}).map(([q, preco]) => [q, typeof preco === 'number' ? money(preco) : preco]));
  renderListInputs('#benList', p.beneficios?.length ? p.beneficios : [''], 120, 'Benefício');
  renderNutRows(p.tabela || []);
  $('#drawer').hidden = false;
  document.body.style.overflow = 'hidden';
  ed.startJSON = JSON.stringify(readForm());
  validateForm(false);
  setTimeout(() => f.titulo.focus(), 60);
}

const numVolumes = v => Object.fromEntries(Object.entries(v || {}).map(([q, [de, por]]) => [q, [toNumber(de), toNumber(por)]]).filter(([, [de, por]]) => de > 0 && por > 0));

function renderVolRows(rows) {
  $('#volBody').innerHTML = rows.map(([q, de, por]) => `<tr>
    <td><div class="affix"><input type="text" inputmode="numeric" data-v="q" value="${esc(q)}" maxlength="7" aria-label="Quantidade"><em>un.</em></div></td>
    <td><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" data-v="de" value="${esc(de)}" maxlength="10" aria-label="Preço normal"></div></td>
    <td><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" data-v="por" value="${esc(por)}" maxlength="10" aria-label="Preço na campanha"></div></td>
    <td class="off"></td>
    <td><button type="button" class="icon-btn icon-btn--del" data-rm title="Remover faixa">✕</button></td></tr>`).join('');
  updateVolOffs();
}
function updateVolOffs() {
  $$('#volBody tr').forEach(tr => {
    const deInput = $('[data-v=de]', tr), porInput = $('[data-v=por]', tr);
    const de = toNumber(deInput.value), porTyped = porInput.value.trim();
    porInput.placeholder = de > 0 ? money(de) : '';
    const por = porTyped ? toNumber(porTyped) : de;
    const cell = $('.off', tr);
    if (de > 0 && por > 0) {
      const off = Math.round((1 - por / de) * 100);
      cell.textContent = !porTyped ? 'sem promo' : off < 0 ? 'maior!' : `-${off}%`;
      cell.classList.toggle('is-bad', off < 0);
    } else { cell.textContent = ''; cell.classList.remove('is-bad'); }
  });
}
function renderFornRotRows(rows) {
  $('#fornRotBody').innerHTML = rows.map(([q, preco]) => `<tr>
    <td><div class="affix"><input type="text" inputmode="numeric" data-fr="q" value="${esc(q)}" maxlength="7" aria-label="Quantidade de rótulos"><em>un.</em></div></td>
    <td><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" data-fr="preco" value="${esc(preco)}" maxlength="10" aria-label="Preço"></div></td>
    <td><button type="button" class="icon-btn icon-btn--del" data-rm title="Remover quantidade">✕</button></td></tr>`).join('');
  $('#addFornRot').disabled = rows.length >= LIMITS.volumes;
}
function renderNutRows(rows) {
  $('#nutBody').innerHTML = rows.map(r => `<tr>
    <td><input type="text" data-n="0" value="${esc(r[0])}" maxlength="60" aria-label="Nutriente"></td>
    <td><input type="text" data-n="1" value="${esc(r[1])}" maxlength="20" aria-label="Quantidade"></td>
    <td><input type="text" data-n="2" value="${esc(r[2])}" maxlength="20" aria-label="%VD"></td>
    <td><button type="button" class="icon-btn icon-btn--del" data-rm title="Remover linha">✕</button></td></tr>`).join('');
}
function renderListInputs(sel, items, max, label) {
  $(sel).innerHTML = items.map((t, i) => `<li>
    <input type="text" value="${esc(t)}" maxlength="${max}" aria-label="${label} ${i + 1}">
    <button type="button" class="icon-btn" data-mv="-1" title="Subir" ${i === 0 ? 'disabled' : ''}>↑</button>
    <button type="button" class="icon-btn" data-mv="1" title="Descer" ${i === items.length - 1 ? 'disabled' : ''}>↓</button>
    <button type="button" class="icon-btn icon-btn--del" data-rm title="Remover">✕</button></li>`).join('');
}
const listValues = sel => $$(sel + ' input').map(i => i.value);

function readForm() {
  const f = form.elements;
  const volumes = {};
  $$('#volBody tr').forEach(tr => {
    const q = parseInt($('[data-v=q]', tr).value.replace(/\D/g, ''), 10);
    if (q > 0 && volumes[q] === undefined) volumes[q] = [$('[data-v=de]', tr).value, $('[data-v=por]', tr).value];
  });
  const fornRot = {};
  $$('#fornRotBody tr').forEach(tr => {
    const q = parseInt($('[data-fr=q]', tr).value.replace(/\D/g, ''), 10);
    if (q > 0 && fornRot[q] === undefined) fornRot[q] = $('[data-fr=preco]', tr).value;
  });
  return {
    titulo: f.titulo.value, nome: f.nome.value, id: f.id.value, slug: f.slug.value, tipo: f.tipo.value,
    categoria: f.categoria.value, tamanho: f.tamanho.value, destaque: f.destaque.value, ativo: f.ativo.checked,
    descricao: f.descricao.value, beneficios: listValues('#benList'),
    volumes, desconto: f.desconto.value.trim(),
    fornecedor: { nome: f.fornNome.value, anvisa: f.fornAnvisa.value.trim(), rotulo: fornRot, arteGratis: f.fornArteGratis.checked },
    porcao: f.porcao.value, porcoes: f.porcoes.value,
    tabela: $$('#nutBody tr').map(tr => $$('input', tr).map(i => i.value)),
    naoContem: f.naoContem.value,
    objetivos: (() => {
      // mantém a ordem que já existia (o primeiro é o principal) e põe os novos no fim
      const marcados = $$('#objGrid [data-obj]').filter(i => i.checked).map(i => i.dataset.obj);
      const antes = ed.index >= 0 ? objetivosDe(state.draft.products[ed.index]) : [];
      return [...antes.filter(o => marcados.includes(o)), ...marcados.filter(o => !antes.includes(o))];
    })(),
  };
}

function validateForm(show = true) {
  const raw = readForm();
  const { product, errors } = normalizeProduct(raw, ed.index);
  // código e endereço únicos
  state.draft.products.forEach((p, i) => {
    if (i === ed.index) return;
    if (product.id && p.id === product.id) errors.push({ field: 'id', msg: `O código ${product.id} já é usado em "${p.titulo}".` });
    if (product.slug && p.slug === product.slug) errors.push({ field: 'slug', msg: `O endereço "${product.slug}" já é usado em "${p.titulo}".` });
  });
  const qs = $$('#volBody tr').map(tr => $('[data-v=q]', tr).value.replace(/\D/g, ''));
  if (qs.some(q => !(+q > 0))) errors.push({ field: 'volumes', msg: 'Preencha a quantidade em todas as faixas.' });
  const dupQ = qs.filter((q, i) => q && qs.indexOf(q) !== i);
  if (dupQ.length) errors.push({ field: 'volumes', msg: `Quantidade repetida: ${fmtInt(+dupQ[0])}.` });
  // evita mensagens repetidas: sem nome não há endereço; erros de faixa já explicam a falta de preço
  const has = f => errors.some(e => e.field === f && !/^Cadastre/.test(e.msg));
  for (let k = errors.length - 1; k >= 0; k--) {
    const e = errors[k];
    if ((e.field === 'slug' && has('titulo') && !raw.slug) || (e.field === 'volumes' && /^Cadastre ao menos uma faixa de preço/.test(e.msg) && has('volumes'))) errors.splice(k, 1);
  }
  const byField = {};
  errors.forEach(e => { (byField[e.field] ||= []).push(e.msg); });
  $$('[data-perr]', form).forEach(el => {
    const msgs = byField[el.dataset.perr];
    el.textContent = show && msgs ? [...new Set(msgs)].join(' ') : '';
    const input = form.elements[el.dataset.perr];
    if (input && input.classList) (input.closest('.affix') || input).classList.toggle('is-invalid', !!(show && msgs));
  });
  const auto = maxDiscount(product.volumes);
  form.elements.desconto.placeholder = String(auto);
  $('#autoOff').textContent = form.elements.desconto.value.trim() === '' ? `Automático: maior desconto da tabela (${auto}%)` : `Voltar ao automático (${auto}%)`;
  $('#dErrSum').textContent = show && errors.length ? (errors.length === 1 ? '1 campo precisa de atenção' : `${errors.length} campos precisam de atenção`) : '';
  $('#idHint').textContent = ed.isNew ? 'Sugerido automaticamente. Use C- para cápsulas e L- para líquidos.' : '';
  $('#dTitle').textContent = clean(raw.titulo, 80) || (ed.isNew ? 'Novo produto' : 'Produto');
  // limites das listas
  $('#addBen').disabled = $$('#benList li').length >= LIMITS.beneficios;
  $('#addVol').disabled = $$('#volBody tr').length >= LIMITS.volumes;
  $('#addFornRot').disabled = $$('#fornRotBody tr').length >= LIMITS.volumes;
  $('#addRow').disabled = $$('#nutBody tr').length >= LIMITS.tabela;
  return { product, errors };
}

let showErr = false;
form.addEventListener('input', e => {
  const f = form.elements;
  if (e.target === f.slug) ed.slugTouched = true;
  if (e.target === f.titulo && !ed.slugTouched) f.slug.value = uniqueSlug(slugify(f.titulo.value), ed.index);
  if (e.target === f.id) { const pos = e.target.selectionStart; e.target.value = e.target.value.toUpperCase(); e.target.setSelectionRange(pos, pos); }
  if (e.target.closest('#volBody')) updateVolOffs();
  validateForm(showErr || !ed.isNew);
});
form.addEventListener('change', e => {
  const f = form.elements;
  if (e.target === f.tipo && ed.isNew && /^[CLGS]-\d+$/.test(f.id.value)) f.id.value = nextId(f.tipo.value);
  if (e.target === f.slug) f.slug.value = slugify(f.slug.value);
  validateForm(showErr || !ed.isNew);
});
form.addEventListener('click', e => {
  const rm = e.target.closest('[data-rm]'), mv = e.target.closest('[data-mv]');
  if (rm) {
    const row = rm.closest('tr, li');
    if (row.closest('#volBody') && $$('#volBody tr').length <= 1) return toast('Deixe ao menos uma faixa de preço.', 'err');
    const inBen = !!row.closest('#benList');
    row.remove();
    if (inBen) renderListInputs('#benList', listValues('#benList'), 120, 'Benefício');
    updateVolOffs(); validateForm(showErr || !ed.isNew);
  } else if (mv) {
    const vals = listValues('#benList'), i = $$('#benList li').indexOf(mv.closest('li')), j = i + +mv.dataset.mv;
    if (j < 0 || j >= vals.length) return;
    [vals[i], vals[j]] = [vals[j], vals[i]];
    renderListInputs('#benList', vals, 120, 'Benefício');
    $$('#benList input')[j].focus();
  }
});
$('#addVol').addEventListener('click', () => {
  const rows = $$('#volBody tr').map(tr => ['q', 'de', 'por'].map(k => $(`[data-v=${k}]`, tr).value));
  const maxQ = Math.max(0, ...rows.map(r => toNumber(r[0]) || 0));
  rows.push([String(maxQ ? maxQ * 2 : 300), '', '']);
  renderVolRows(rows);
  $$('#volBody tr').at(-1).querySelector('[data-v=de]').focus();
  validateForm(showErr || !ed.isNew);
});
$('#addFornRot').addEventListener('click', () => {
  const rows = $$('#fornRotBody tr').map(tr => ['q', 'preco'].map(k => $(`[data-fr=${k}]`, tr).value));
  const used = rows.map(r => toNumber(r[0]) || 0);
  rows.push([String(used.includes(1000) ? '' : 1000), '']);
  renderFornRotRows(rows);
  $$('#fornRotBody tr').at(-1).querySelector('[data-fr=preco]').focus();
  validateForm(showErr || !ed.isNew);
});
$('#addBen').addEventListener('click', () => {
  const vals = listValues('#benList'); vals.push('');
  renderListInputs('#benList', vals, 120, 'Benefício');
  $$('#benList input').at(-1).focus();
  validateForm(showErr || !ed.isNew);
});
$('#addRow').addEventListener('click', () => {
  const rows = $$('#nutBody tr').map(tr => $$('input', tr).map(i => i.value)); rows.push(['', '', '']);
  renderNutRows(rows);
  $$('#nutBody tr').at(-1).querySelector('input').focus();
  validateForm(showErr || !ed.isNew);
});
$('#autoOff').addEventListener('click', () => { form.elements.desconto.value = ''; validateForm(showErr || !ed.isNew); });
// preços: formata ao sair do campo (12.5 → 12,50)
form.addEventListener('focusout', e => {
  const v = e.target.dataset && e.target.dataset.v;
  if (v === 'de' || v === 'por') { const n = toNumber(e.target.value); if (n > 0) e.target.value = money(Math.round(n * 100) / 100); updateVolOffs(); }
  const fr = e.target.dataset && e.target.dataset.fr;
  if (fr === 'preco') { const n = toNumber(e.target.value); if (n > 0) e.target.value = money(Math.round(n * 100) / 100); }
  if (e.target.name === 'fornAnvisa') { const n = toNumber(e.target.value); if (n > 0) e.target.value = money(Math.round(n * 100) / 100); }
});

form.addEventListener('submit', e => {
  e.preventDefault();
  showErr = true;
  const { product, errors } = validateForm(true);
  if (errors.length) {
    const first = $('.err:not(:empty)', form);
    if (first) first.closest('.field, .dsec').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return toast('Corrija os campos em vermelho.', 'err');
  }
  if (ed.isNew) state.draft.products.push(product);
  else state.draft.products[ed.index] = product;
  const wasNew = ed.isNew;
  closeEditor(true);
  refresh();
  toast(wasNew ? 'Produto adicionado. Clique em "Salvar e publicar" para ir ao site.' : 'Alterações aplicadas. Falta publicar.', 'ok');
});

async function closeEditor(force = false) {
  if (!ed) return;
  if (!force && JSON.stringify(readForm()) !== ed.startJSON) {
    const ok = await modal({ title: 'Descartar alterações deste produto?', html: '<p>O que você mudou neste formulário ainda não foi aplicado.</p>', ok: 'Descartar', danger: true });
    if (!ok) return;
  }
  ed = null; showErr = false;
  $('#drawer').hidden = true;
  document.body.style.overflow = '';
}
$$('[data-close]', $('#drawer')).forEach(b => b.addEventListener('click', () => closeEditor()));

/* =========================================================
   CONFIGURAÇÕES DO SITE (campanha, custos, contato)
   ========================================================= */
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; };
const BRT = 3 * 3600 * 1000;
const toBRT = iso => { const d = new Date(iso); return isNaN(d) ? ['', ''] : new Date(d.getTime() - BRT).toISOString().slice(0, 16).split('T'); };

$('#rotTableBody').innerHTML = TIPOS.map(tipo => `<tr>
  <td>${esc(tipo)}</td>
  ${ROTULO_QTYS.map(q => `<td class="num"><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" data-site="costs.rotulo.${esc(tipo)}.${q}" data-money aria-label="${esc(tipo)}, ${q} un."></div></td>`).join('')}
</tr>`).join('');

function renderSite() {
  const s = state.draft.site;
  $$('[data-site]').forEach(el => {
    if (document.activeElement === el) return;
    const v = getPath(s, el.dataset.site);
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v == null ? '' : (el.hasAttribute('data-money') && typeof v === 'number' ? money(v) : String(v));
  });
  const [d, t] = toBRT(s.promo.end);
  if (document.activeElement !== $('#promoDate')) $('#promoDate').value = d;
  if (document.activeElement !== $('#promoTime')) $('#promoTime').value = t;
  renderAnnounce();
  showSiteErrors();
  renderSiteDerived();
}

function renderSiteDerived() {
  const s = state.draft.site, pr = s.promo;
  const end = new Date(pr.end), now = Date.now();
  const pill = $('#promoState');
  const endTxt = isNaN(end) ? '' : end.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (!pr.enabled) { pill.className = 'pill pill--off'; pill.textContent = 'Desligada'; }
  else if (isNaN(end) || end.getTime() <= now) { pill.className = 'pill pill--ended'; pill.textContent = 'Encerrada pela data'; }
  else { pill.className = 'pill pill--on'; pill.textContent = 'No ar até ' + endTxt; }
  const realMax = Math.max(0, ...state.draft.products.map(p => maxDiscount(p.volumes)));
  $('#maxHelp').textContent = `Usado nos textos "até X% off". Maior desconto real entre os produtos: ${realMax}%.`;
  const endDM = isNaN(end) ? '--/--' : end.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
  $('#bannerAuto').textContent = `${clean(pr.name, 40) || 'Campanha'} CapsBR: até ${Math.round(toNumber(pr.max)) || 0}% off até ${endDM}`;
  // whatsapp
  const wa = String(s.whatsapp || '').replace(/\D/g, '');
  const m = wa.match(/^(\d{2})(\d{2})(\d{4,5})(\d{4})$/);
  $('#waFmt').textContent = m ? `+${m[1]} (${m[2]}) ${m[3]}-${m[4]}` : 'Ex.: 55 + DDD + número, só dígitos.';
  $('#waTest').href = 'https://wa.me/' + wa;
  $('#waTest').classList.toggle('is-disabled', wa.length < 10);
}

function showSiteErrors() {
  const map = {};
  state.errors.filter(e => e.index === undefined).forEach(e => { (map[e.field] ||= []).push(e.msg); });
  $$('[data-err]').forEach(el => {
    const msgs = map[el.dataset.err];
    el.textContent = msgs ? msgs.join(' ') : '';
    const input = $(`[data-site="${el.dataset.err}"]`) || (el.dataset.err === 'promo.end' ? $('#promoDate') : null);
    if (input) (input.closest('.affix') || input).classList.toggle('is-invalid', !!msgs);
  });
}

document.addEventListener('input', e => {
  const el = e.target;
  if (!el.dataset || !el.dataset.site || !state.draft) return;
  const path = el.dataset.site;
  let v;
  if (el.type === 'checkbox') v = el.checked;
  else if (/^(costs\.|promo\.max)/.test(path)) { const n = toNumber(el.value); v = el.value.trim() === '' ? '' : (Number.isFinite(n) ? n : el.value); }
  else if (path === 'whatsapp') v = el.value.replace(/\D/g, '');
  else v = el.value;
  setPath(state.draft.site, path, v);
  touch();
});
document.addEventListener('change', e => {
  if (e.target.matches('[data-money]')) { const n = toNumber(e.target.value); if (Number.isFinite(n) && e.target.value.trim()) e.target.value = money(n); }
  if (e.target.id === 'promoDate' || e.target.id === 'promoTime') {
    const d = $('#promoDate').value, t = $('#promoTime').value || '23:59';
    const iso = d ? new Date(`${d}T${t}:${t === '23:59' ? '59' : '00'}-03:00`) : null;
    state.draft.site.promo.end = iso && !isNaN(iso) ? iso.toISOString() : 'data inválida';
    touch();
  }
});
$('#promoOn').addEventListener('change', touch);

/* avisos do topo */
function renderAnnounce() {
  const items = state.draft.site.announce;
  $('#annList').innerHTML = items.map((t, i) => `<li>
    <input type="text" value="${esc(t)}" maxlength="90" data-ann="${i}" aria-label="Aviso ${i + 1}">
    <button class="icon-btn" data-amv="-1" ${i === 0 ? 'disabled' : ''} title="Subir">↑</button>
    <button class="icon-btn" data-amv="1" ${i === items.length - 1 ? 'disabled' : ''} title="Descer">↓</button>
    <button class="icon-btn icon-btn--del" data-arm title="Remover">✕</button></li>`).join('');
  $('#addAnn').disabled = items.length >= LIMITS.announce;
}
$('#annList').addEventListener('input', e => {
  const i = e.target.dataset.ann; if (i === undefined) return;
  state.draft.site.announce[+i] = e.target.value; touch();
});
$('#annList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  const i = $$('#annList li').indexOf(li), a = state.draft.site.announce;
  if (e.target.closest('[data-arm]')) { a.splice(i, 1); refresh(); }
  const mv = e.target.closest('[data-amv]');
  if (mv) { const j = i + +mv.dataset.amv; if (j >= 0 && j < a.length) { [a[i], a[j]] = [a[j], a[i]]; refresh(); } }
});
$('#addAnn').addEventListener('click', () => {
  const a = state.draft.site.announce;
  if (a.length >= LIMITS.announce) return;
  a.push(''); refresh();
  $$('#annList input').at(-1).focus();
});

/* =========================================================
   SALVAR / DESCARTAR
   ========================================================= */
async function save() {
  if (!isDirty() || state.saving) return;
  if (ed) { toast('Aplique ou feche o produto aberto antes de salvar.', 'err'); return; }
  const { errors } = normalizeCatalog(state.draft);
  if (errors.length) return showErrorList(errors);
  const r0 = await modal({ title: 'Publicar alterações?', html: `<p>${describeChanges()}</p><p class="muted">O site atualiza em até 1 minuto.</p>`, ok: 'Publicar', input: { label: 'Descrição para o histórico (opcional)', placeholder: 'Ex.: preços de dezembro', max: 120 } });
  if (!r0) return;
  state.saving = true; updateChrome();
  $('#saveBtn').textContent = 'Publicando…';
  let r;
  try { r = await api('/api/admin/catalog', { method: 'PUT', body: { catalog: state.draft, baseRev: state.meta.rev, note: r0.value || '' } }); }
  catch { r = { ok: false, status: 0, data: { error: 'Sem conexão com o servidor. Suas alterações continuam aqui; tente de novo.' } }; }
  state.saving = false;
  $('#saveBtn').textContent = 'Salvar e publicar';
  if (r.ok) {
    state.catalog = r.data.catalog; state.meta = r.data.meta;
    setDraft(clone(r.data.catalog), true);
    try { localStorage.removeItem(LS_KEY); } catch { }
    if ($('#banner').dataset.kind !== 'error' || state.store !== 'none') hideBanner();
    toast(`Publicado! Versão ${r.data.meta.rev}.`, 'ok');
    return;
  }
  updateChrome();
  if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo; as alterações não foram perdidas.'); return; }
  if (r.status === 422 && r.data.errors) return showErrorList(r.data.errors);
  if (r.status === 409) {
    const reload = await modal({ title: 'Versão desatualizada', html: `<p>${esc(r.data.error)}</p><p>Recomendado: baixe um backup do seu rascunho antes, depois recarregue.</p>`, ok: 'Recarregar versão nova', cancel: 'Baixar backup primeiro', danger: true });
    if (reload) { try { localStorage.removeItem(LS_KEY); } catch { } await loadAll(); toast('Carregada a versão mais nova.'); }
    else exportJSON();
    return;
  }
  modal({ title: 'Não foi possível publicar', html: `<p>${esc(r.data.error || 'Erro inesperado (' + r.status + ').')}</p>`, ok: 'Entendi', cancel: null });
}

function describeChanges() {
  const a = JSON.parse(state.baseJSON), b = state.draft;
  const bi = new Map(a.products.map(p => [p.id, JSON.stringify(p)]));
  const ids = new Set(b.products.map(p => p.id));
  const added = b.products.filter(p => !bi.has(p.id)).length;
  const removed = a.products.filter(p => !ids.has(p.id)).length;
  const changed = b.products.filter(p => bi.has(p.id) && bi.get(p.id) !== JSON.stringify(p)).length;
  const order = a.products.map(p => p.id).join() !== b.products.filter(p => bi.has(p.id)).map(p => p.id).join() && !added && !removed;
  const parts = [];
  if (changed) parts.push(`${changed} produto${changed > 1 ? 's' : ''} alterado${changed > 1 ? 's' : ''}`);
  if (added) parts.push(`${added} novo${added > 1 ? 's' : ''}`);
  if (removed) parts.push(`${removed} excluído${removed > 1 ? 's' : ''}`);
  if (order) parts.push('ordem dos produtos');
  if (JSON.stringify(a.site) !== JSON.stringify(b.site)) parts.push('configurações do site');
  return parts.length ? 'Mudanças: ' + esc(parts.join(', ')) + '.' : 'Publicar o catálogo atual.';
}

function showErrorList(errors) {
  const P = state.draft.products;
  const items = errors.slice(0, 12).map(e => `<li>${e.index !== undefined && P[e.index] ? `<b>${esc(P[e.index].titulo || P[e.index].id || 'Produto ' + (e.index + 1))}</b>: ` : ''}${esc(e.msg)}</li>`).join('');
  modal({ title: 'Corrija antes de publicar', html: `<ul>${items}</ul>${errors.length > 12 ? `<p class="muted">e mais ${errors.length - 12}.</p>` : ''}<p class="muted">Produtos com problema ficam marcados em vermelho na lista.</p>`, ok: 'Entendi', cancel: null });
}

$('#saveBtn').addEventListener('click', save);
$('#discardBtn').addEventListener('click', async () => {
  if (!(await modal({ title: 'Descartar alterações?', html: '<p>Tudo volta para a versão publicada agora no site.</p>', ok: 'Descartar', danger: true }))) return;
  setDraft(clone(state.catalog), true);
  try { localStorage.removeItem(LS_KEY); } catch { }
  toast('Alterações descartadas.');
});
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (ed) form.requestSubmit(); else save();
  }
  if (e.key === 'Escape') { if (!$('#modal').hidden) closeModal(false); else if (ed) closeEditor(); }
});
window.addEventListener('beforeunload', e => { if (isDirty() || (ed && JSON.stringify(readForm()) !== ed.startJSON)) { persistDraft(); e.preventDefault(); e.returnValue = ''; } });

/* =========================================================
   HISTÓRICO
   ========================================================= */
async function loadHistory() {
  $('#histBody').innerHTML = '<tr><td colspan="5" class="muted">Carregando…</td></tr>';
  const r = await api('/api/admin/history').catch(() => ({ ok: false, data: {} }));
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#histBody').innerHTML = `<tr><td colspan="5" class="err">${esc(r.data.error || 'Erro ao carregar o histórico.')}</td></tr>`; return; }
  const v = r.data.versions || [];
  $('#histEmpty').hidden = v.length > 0;
  $('#histBody').innerHTML = v.map(x => `<tr data-rev="${x.rev}">
    <td><b>v${x.rev}</b>${x.rev === state.meta.rev ? ' <span class="pill pill--on">no ar</span>' : ''}</td>
    <td>${new Date(x.savedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td>
    <td>${esc(x.note) || '<span class="muted">sem descrição</span>'}</td>
    <td class="num">${x.count}</td>
    <td><div class="acts"><button class="btn btn--sm btn--ghost" data-h="load">Carregar</button><button class="icon-btn" data-h="dl" title="Baixar">⇩</button></div></td></tr>`).join('');
}
$('#histReload').addEventListener('click', loadHistory);
$('#histBody').addEventListener('click', async e => {
  const b = e.target.closest('[data-h]'); if (!b) return;
  const rev = b.closest('tr').dataset.rev;
  const r = await api('/api/admin/history?rev=' + encodeURIComponent(rev));
  if (!r.ok) return toast(r.data.error || 'Versão não encontrada.', 'err');
  if (b.dataset.h === 'dl') return download(`capsbr-v${rev}.json`, { app: 'capsbr', rev: +rev, catalog: r.data.catalog });
  if (isDirty() && !(await modal({ title: `Carregar a versão ${rev}?`, html: '<p>Isso substitui as alterações não publicadas que estão no editor.</p>', ok: 'Carregar', danger: true }))) return;
  setDraft(clone(r.data.catalog));
  go('produtos');
  toast(`Versão ${rev} carregada no editor. Clique em "Salvar e publicar" para voltar o site a ela.`, 'ok');
});

/* =========================================================
   BACKUP
   ========================================================= */
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportJSON() {
  const d = new Date().toISOString().slice(0, 10);
  download(`capsbr-backup-${d}.json`, { app: 'capsbr', exportedAt: new Date().toISOString(), catalog: state.draft });
  toast('Backup baixado.', 'ok');
}
$('#exportBtn').addEventListener('click', exportJSON);
$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (file.size > 1_500_000) return toast('Arquivo grande demais.', 'err');
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('Esse arquivo não é um JSON válido.', 'err'); }
  const cat = data && data.catalog ? data.catalog : data;
  if (!cat || !Array.isArray(cat.products)) return toast('Arquivo não reconhecido: não encontrei a lista de produtos.', 'err');
  const { catalog, errors } = normalizeCatalog(cat);
  const ok = await modal({ title: 'Importar backup?', html: `<p>${catalog.products.length} produtos encontrados${errors.length ? `, com <b>${errors.length} problema${errors.length > 1 ? 's' : ''}</b> para corrigir antes de publicar` : ', tudo certo'}.</p><p>Isso substitui o conteúdo do editor. O site só muda quando você salvar.</p>`, ok: 'Importar' });
  if (!ok) return;
  setDraft(catalog);
  go('produtos');
  toast('Backup carregado no editor.', 'ok');
});
$('#factoryBtn').addEventListener('click', async () => {
  if (!(await modal({ title: 'Carregar o catálogo padrão?', html: '<p>O editor recebe os 16 produtos e as configurações originais. Para valer no site, clique em "Salvar e publicar" depois.</p>', ok: 'Carregar padrão', danger: true }))) return;
  setDraft(clone(state.defaults));
  go('produtos');
  toast('Catálogo padrão carregado no editor.', 'ok');
});

boot().catch(err => { console.error(err); showLogin('Erro ao abrir o painel. Recarregue a página.'); });

/* =========================================================
   CATÁLOGO: gerador de link
   ========================================================= */
const cat = { linha: 'todas' };
function catalogUrl(extra = {}) {
  const u = new URL('/catalogo.html', location.origin);
  const para = $('#catPara').value.trim().replace(/\s+/g, ' ');
  if (para) u.searchParams.set('para', para);
  if (cat.linha !== 'todas') u.searchParams.set('linha', cat.linha);
  if (!$('#catPrecos').checked) u.searchParams.set('precos', '0');
  Object.entries(extra).forEach(([k, v]) => u.searchParams.set(k, v));
  return u.toString();
}
function renderCatalogLink() {
  const url = catalogUrl();
  $('#catUrl').textContent = url;
  $('#catOpen').href = url;
  $('#catPdf').href = catalogUrl({ print: '1', intro: '0' });
  const para = $('#catPara').value.trim().split(/\s+/)[0];
  const msg = (para ? `Olá, ${para}! ` : 'Olá! ') + `Segue o catálogo de fórmulas da CapsBR para a sua marca: ${url}`;
  $('#catWa').href = 'https://wa.me/?text=' + encodeURIComponent(msg);
}
$('#catPara').addEventListener('input', renderCatalogLink);
$('#catPrecos').addEventListener('change', renderCatalogLink);
$('#catLinha').addEventListener('click', e => {
  const b = e.target.closest('button[data-v]'); if (!b) return;
  cat.linha = b.dataset.v;
  $$('#catLinha button').forEach(x => x.classList.toggle('is-active', x === b));
  renderCatalogLink();
});
$('#catCopy').addEventListener('click', async () => {
  const url = catalogUrl();
  try { await navigator.clipboard.writeText(url); toast('Link copiado'); }
  catch {
    const r = document.createRange(); r.selectNodeContents($('#catUrl'));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    toast('Selecionei o link: copie com Ctrl/Cmd + C');
  }
});
renderCatalogLink();

/* =========================================================
   PROPOSTAS: links fixos com uma seleção de fórmulas por cliente
   Documento à parte do catálogo (api/admin/propostas.js); editar e salvar
   atualiza o mesmo link, sem precisar mandar um novo.
   ========================================================= */
const prop = { list: [], current: null, picked: new Map(), q: '', tipo: '', saving: false };

async function loadPropostas() {
  const r = await api('/api/admin/propostas');
  if (!r.ok) { toast(r.data.error || 'Erro ao carregar propostas.', 'err'); return; }
  prop.list = r.data.propostas || [];
  renderPropostas();
}
function renderPropostas() {
  const ST = { pendente: '<span class="pill pill--ended">Aguardando aprovação</span>', recusada: '<span class="pill pill--off">Desconto recusado</span>' };
  $('#propBody').innerHTML = prop.list.map(p => `<tr data-id="${esc(p.id)}">
    <td><b>${esc(p.cliente || '(sem nome)')}</b>${p.abertura ? `<br><span class="abt">${esc(textoAbertura(p.abertura, { nome: 'Cliente abriu' }))}</span>` : (rastreada(p.criadoEm) ? '<br><span class="abt abt--nao">Cliente ainda não abriu</span>' : '')}${p.origem === 'vendedor' ? `<br><small class="muted">Vendedor: ${esc(p.vendedorNome || '')}${p.resumo && p.resumo.totais ? ` · comissão ${brl(p.resumo.totais.comissao)}` : ''}</small> ${(p.aprovacao && ST[p.aprovacao.status]) || ''}` : ''}</td>
    <td class="num">${(p.produtos || []).length}</td>
    <td>${p.mostrarPrecos === false ? 'Ocultos' : 'Visíveis'}</td>
    <td>${p.atualizadoEm ? new Date(p.atualizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
    <td><div class="acts">
      <button class="icon-btn" data-act="copy" title="Copiar link">⎘</button>
      <a class="icon-btn" href="/proposta.html?id=${encodeURIComponent(p.id)}&interno=1" target="_blank" rel="noopener" title="Abrir">↗</a>
      ${p.origem === 'vendedor' ? (p.aprovacao && p.aprovacao.status === 'pendente' ? '<button class="icon-btn" data-act="aprov" title="Ver pedido de desconto">✓</button>' : '') : '<button class="icon-btn" data-act="edit" title="Editar">✎</button>'}
      <button class="icon-btn icon-btn--del" data-act="del" title="Excluir">🗑</button>
    </div></td>
  </tr>`).join('');
  $('#propEmpty').hidden = prop.list.length > 0;
}

function propostaLink(id) { return `${location.origin}/proposta.html?id=${encodeURIComponent(id)}`; }

$('#propBody').addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const id = el.closest('tr').dataset.id;
  const doc = prop.list.find(p => p.id === id);
  if (!doc) return;
  if (el.dataset.act === 'edit') openPropEditor(doc);
  else if (el.dataset.act === 'aprov') go('aprovacoes');
  else if (el.dataset.act === 'copy') {
    const url = propostaLink(id);
    try { await navigator.clipboard.writeText(url); toast('Link copiado'); } catch { prompt('Copie o link da proposta:', url); }
  } else if (el.dataset.act === 'del') {
    const ok = await modal({ title: 'Excluir proposta?', html: `<p>O link desta proposta para <b>${esc(doc.cliente || '(sem nome)')}</b> para de funcionar.</p>`, ok: 'Excluir', danger: true });
    if (!ok) return;
    const r = await api(`/api/admin/propostas?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!r.ok) return toast(r.data.error || 'Erro ao excluir.', 'err');
    toast('Proposta excluída.');
    loadPropostas();
  }
});

/* ---------- editor (gaveta) ---------- */
function renderPropPicker() {
  const list = (state.draft && state.draft.products) || [];
  const q = prop.q.trim().toLowerCase();
  const rows = list.filter(p => (!prop.tipo || p.tipo === prop.tipo) &&
    (!q || [p.titulo, p.nome, p.id, p.categoria].join(' ').toLowerCase().includes(q)));
  $('#propPickList').innerHTML = rows.map(p => {
    const checked = prop.picked.has(p.id);
    const pct = checked ? prop.picked.get(p.id) : 0;
    return `<li data-id="${esc(p.id)}">
      <label class="chk"><input type="checkbox" data-pick="${esc(p.id)}" ${checked ? 'checked' : ''}><span><b>${esc(p.id)}</b> ${esc(p.titulo)}<small class="muted"> · ${esc(p.tipo)}</small></span></label>
      <label class="prop-disc-field" ${checked ? '' : 'hidden'}><input type="number" min="0" max="95" step="1" data-disc="${esc(p.id)}" value="${pct || ''}" placeholder="0">% off</label>
    </li>`;
  }).join('');
  if (!rows.length) $('#propPickList').innerHTML = '<li class="muted" style="justify-content:center">Nenhuma fórmula encontrada.</li>';
  $('#propPickCount').textContent = `${prop.picked.size} selecionada${prop.picked.size === 1 ? '' : 's'}`;
}
$('#propPickList').addEventListener('change', e => {
  const chk = e.target.closest('[data-pick]');
  if (chk) {
    if (chk.checked) prop.picked.set(chk.dataset.pick, 0); else prop.picked.delete(chk.dataset.pick);
    renderPropPicker();
    return;
  }
  const disc = e.target.closest('[data-disc]');
  if (disc) prop.picked.set(disc.dataset.disc, Math.min(95, Math.max(0, Math.round(Number(disc.value) || 0))));
});
$('#propFTipo').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  prop.tipo = b.dataset.v;
  $$('#propFTipo button').forEach(x => x.classList.toggle('is-active', x === b));
  renderPropPicker();
});
$('#propQ').addEventListener('input', e => { prop.q = e.target.value; renderPropPicker(); });

function openPropEditor(doc) {
  prop.current = doc ? doc.id : null;
  prop.picked = new Map((doc ? doc.itens : []).map(it => [it.codigo, it.descontoPct || 0]));
  prop.tipo = ''; prop.q = '';
  $('#propMode').textContent = doc ? 'Editar proposta' : 'Nova proposta';
  $('#propTitle').textContent = doc ? (doc.cliente || 'Proposta sem nome') : 'Nova proposta';
  $('#propCliente').value = doc ? (doc.cliente || '') : '';
  $('#propPrecos').checked = doc ? doc.mostrarPrecos !== false : true;
  $('#propQ').value = '';
  $$('#propFTipo button').forEach(x => x.classList.toggle('is-active', x.dataset.v === ''));
  $('#propErr').textContent = '';
  renderPropPicker();
  $('#propDrawer').hidden = false;
}
function closePropEditor() { $('#propDrawer').hidden = true; }
$$('[data-close-prop]').forEach(el => el.addEventListener('click', closePropEditor));
$('#propNewBtn').addEventListener('click', () => openPropEditor(null));

$('#propForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (prop.saving) return;
  if (!prop.picked.size) { $('#propErr').textContent = 'Selecione ao menos uma fórmula.'; return; }
  const body = {
    cliente: $('#propCliente').value.trim(),
    mostrarPrecos: $('#propPrecos').checked,
    itens: [...prop.picked.entries()].map(([codigo, descontoPct]) => ({ codigo, descontoPct })),
  };
  prop.saving = true;
  const btn = $('#propSaveBtn'); btn.disabled = true; btn.textContent = 'Salvando…';
  const r = prop.current
    ? await api(`/api/admin/propostas?id=${encodeURIComponent(prop.current)}`, { method: 'PUT', body })
    : await api('/api/admin/propostas', { method: 'POST', body });
  prop.saving = false; btn.disabled = false; btn.textContent = 'Salvar proposta';
  if (!r.ok) { $('#propErr').textContent = r.data.error || 'Erro ao salvar.'; return; }
  toast(prop.current ? 'Proposta atualizada. O link enviado antes já mostra a versão nova.' : 'Proposta criada.', 'ok');
  closePropEditor();
  loadPropostas();
});

/* =========================================================
   EQUIPE (vendedores)
   ========================================================= */
const eq = { list: [] };
const fmtData = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
function gerarSenha() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const v = crypto.getRandomValues(new Uint32Array(14));
  return [...v].map(n => abc[n % abc.length]).join('');
}

async function loadEquipe() {
  $('#eqBody').innerHTML = '<tr><td colspan="5" class="muted">Carregando…</td></tr>';
  const r = await api('/api/admin/equipe?r=usuarios');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#eqBody').innerHTML = `<tr><td colspan="5" class="err">${esc(r.data.error || 'Erro ao carregar a equipe.')}</td></tr>`; return; }
  eq.list = r.data.usuarios || [];
  $('#eqEmpty').hidden = eq.list.length > 0;
  $('#eqBody').innerHTML = eq.list.map(u => `<tr data-id="${esc(u.id)}">
    <td><b>${esc(u.nome)}</b></td>
    <td>${esc(u.email)}</td>
    <td>${u.ativo ? '<span class="pill pill--on">Ativo</span>' : '<span class="pill pill--off">Desativado</span>'}</td>
    <td>${fmtData(u.criadoEm)}</td>
    <td><div class="acts">
      <button class="btn btn--sm btn--ghost" data-eq="senha">Redefinir senha</button>
      <button class="btn btn--sm btn--ghost" data-eq="saida">Encerramento</button>
      ${u.ativo ? '<button class="btn btn--sm btn--danger-ghost" data-eq="off">Desativar</button>' : '<button class="btn btn--sm btn--ghost" data-eq="on">Reativar</button>'}
    </div></td></tr>`).join('');
}

function senhaHtml(label, senha) {
  return `<label class="field"><span>${esc(label)}</span><input type="text" id="eqSenha" value="${esc(senha)}" minlength="10" maxlength="200" autocomplete="off"></label>
    <p class="help">Mínimo de 10 caracteres. Copie e envie ao vendedor por um canal seguro; ela não aparece de novo depois de salvar.</p>`;
}

$('#eqNewBtn').addEventListener('click', async () => {
  const ok = await modal({
    title: 'Novo vendedor', ok: 'Criar',
    html: `<div class="eq-form">
      <label class="field"><span>Nome</span><input type="text" id="eqNome" maxlength="60" autocomplete="off"></label>
      <label class="field"><span>E-mail</span><input type="email" id="eqEmail" maxlength="120" autocomplete="off"></label>
      ${senhaHtml('Senha inicial', gerarSenha())}
    </div>`,
  });
  if (!ok) return;
  const body = { nome: $('#eqNome').value, email: $('#eqEmail').value, senha: $('#eqSenha').value };
  const r = await api('/api/admin/equipe?r=usuarios', { method: 'POST', body });
  if (!r.ok) return toast(r.data.error || 'Erro ao criar o vendedor.', 'err');
  toast(`Vendedor criado. Acesso em ${location.origin}/vendedor`, 'ok');
  loadEquipe();
});

$('#eqBody').addEventListener('click', async e => {
  const b = e.target.closest('[data-eq]'); if (!b) return;
  const u = eq.list.find(x => x.id === b.closest('tr').dataset.id); if (!u) return;
  if (b.dataset.eq === 'saida') return abrirEncerramento(u.id);
  let body, msg;
  if (b.dataset.eq === 'off') {
    const ok = await modal({ title: 'Desativar vendedor?', html: `<p><b>${esc(u.nome)}</b> perde o acesso na hora, inclusive em sessões abertas. O histórico dele continua guardado e dá para reativar depois.</p>`, ok: 'Desativar', danger: true });
    if (!ok) return;
    body = { ativo: false }; msg = 'Vendedor desativado. O acesso foi encerrado.';
  } else if (b.dataset.eq === 'on') {
    body = { ativo: true }; msg = 'Vendedor reativado.';
  } else {
    const ok = await modal({ title: `Nova senha para ${u.nome}`, ok: 'Salvar senha', html: senhaHtml('Nova senha', gerarSenha()) + '<p class="help">As sessões abertas dele são encerradas.</p>' });
    if (!ok) return;
    body = { senha: $('#eqSenha').value }; msg = 'Senha redefinida.';
  }
  const r = await api(`/api/admin/equipe?r=usuarios&id=${encodeURIComponent(u.id)}`, { method: 'PUT', body });
  if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
  toast(msg, 'ok');
  loadEquipe();
});

/* =========================================================
   AUDITORIA
   ========================================================= */
const AUD_ACOES = {
  'admin.login': 'Entrada no painel (admin)',
  'vendedor.login': 'Entrada do vendedor',
  'vendedor.logout': 'Saída do vendedor',
  'vendedor.trocar_senha': 'Vendedor trocou a senha',
  'usuario.criar': 'Vendedor criado',
  'usuario.editar': 'Vendedor editado',
  'usuario.desativar': 'Vendedor desativado',
  'usuario.reativar': 'Vendedor reativado',
  'usuario.redefinir_senha': 'Senha redefinida pelo admin',
  'catalogo.publicar': 'Catálogo publicado',
  'proposta.criar': 'Proposta criada',
  'proposta.editar': 'Proposta editada',
  'proposta.excluir': 'Proposta excluída',
};
const AUD_RES = { ok: '<span class="pill pill--on">ok</span>', negado: '<span class="pill pill--ended">negado</span>', erro: '<span class="pill pill--off">erro</span>' };
const aud = { proximo: 0, carregando: false };

async function loadAuditoria(reset) {
  if (aud.carregando) return;
  if (reset) { aud.proximo = 0; $('#audBody').innerHTML = '<tr><td colspan="5" class="muted">Carregando…</td></tr>'; }
  aud.carregando = true;
  if (!eq.list.length) { const u = await api('/api/admin/equipe?r=usuarios'); if (u.ok) eq.list = u.data.usuarios || []; }
  const q = encodeURIComponent($('#audQ').value.trim());
  const r = await api(`/api/admin/equipe?r=auditoria&offset=${aud.proximo}&q=${q}`);
  aud.carregando = false;
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#audBody').innerHTML = `<tr><td colspan="5" class="err">${esc(r.data.error || 'Erro ao carregar o log.')}</td></tr>`; return; }
  const nomes = new Map(eq.list.map(u => [u.id, u.nome]));
  const linhas = (r.data.itens || []).map(e => `<tr>
    <td>${fmtData(e.ts)}</td>
    <td>${e.ator && e.ator.nome ? esc(e.ator.nome) : '<span class="muted">não identificado</span>'}</td>
    <td>${esc(AUD_ACOES[e.acao] || e.acao)}${e.detalhe ? `<br><small class="muted">${esc(e.detalhe)}</small>` : ''}</td>
    <td>${e.alvo ? esc(nomes.get(e.alvo) || e.alvo) : ''}</td>
    <td>${AUD_RES[e.resultado] || esc(e.resultado)}</td></tr>`).join('');
  if (reset) $('#audBody').innerHTML = linhas; else $('#audBody').insertAdjacentHTML('beforeend', linhas);
  $('#audEmpty').hidden = $('#audBody').children.length > 0;
  aud.proximo = r.data.proximo;
  $('#audMore').hidden = aud.proximo == null;
}
$('#audReload').addEventListener('click', () => loadAuditoria(true));
$('#audMore').addEventListener('click', () => loadAuditoria(false));
let audTimer;
$('#audQ').addEventListener('input', () => { clearTimeout(audTimer); audTimer = setTimeout(() => loadAuditoria(true), 300); });

/* =========================================================
   PRODUTOS · filtro por fornecedor e edição de preços em massa
   A edição muda só o rascunho; nada vai ao site até "Salvar e publicar".
   ========================================================= */
const SEM_FORN = '__padrao';
let visibleIds = [];
const fornNome = p => (p.fornecedor && p.fornecedor.nome) || '';
const fornMatch = p => !state.forn || (state.forn === SEM_FORN ? !fornNome(p) : fornNome(p) === state.forn);
function renderFornFilter() {
  const sel = $('#fForn');
  const nomes = [...new Set(state.draft.products.map(fornNome).filter(Boolean))].sort();
  const html = `<option value="">Todos os fornecedores</option><option value="${SEM_FORN}">Sem fornecedor próprio (CapsExpress)</option>` + nomes.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  sel.value = state.forn;
}
$('#fForn').addEventListener('change', e => { state.forn = e.target.value; renderProducts(); });

function updateBulkBar() {
  const ids = new Set(state.draft.products.map(p => p.id));
  for (const id of [...state.sel]) if (!ids.has(id)) state.sel.delete(id);
  const n = state.sel.size;
  $('#bulkBar').hidden = n === 0;
  $('#bulkCount').textContent = `${n} ${n === 1 ? 'selecionado' : 'selecionados'}`;
  const all = $('#selAll');
  const vis = visibleIds.filter(id => state.sel.has(id)).length;
  all.checked = visibleIds.length > 0 && vis === visibleIds.length;
  all.indeterminate = vis > 0 && vis < visibleIds.length;
}
$('#selAll').addEventListener('change', e => {
  for (const id of visibleIds) e.target.checked ? state.sel.add(id) : state.sel.delete(id);
  renderProducts();
});
$('#bulkAll').addEventListener('click', () => { visibleIds.forEach(id => state.sel.add(id)); renderProducts(); });
$('#bulkNone').addEventListener('click', () => { state.sel.clear(); renderProducts(); });

const round2 = n => Math.round(Number((n * 100).toPrecision(12))) / 100;
const to90 = n => { const v = Math.floor(n) + 0.9; return round2(v + 1e-9 < n ? v + 1 : v); };
function bulkNovoPreco(v, op, valor, arred) {
  let n = op === 'soma' ? v + valor : op === 'pct' ? v * (1 + valor / 100) : valor;
  n = round2(n);
  if (arred === '90') n = to90(n);
  return n;
}
function bulkPlano(cfg) {
  const out = [];
  for (const p of state.draft.products) {
    if (!state.sel.has(p.id)) continue;
    for (const [q, par] of Object.entries(p.volumes || {})) {
      if (!cfg.faixas.has(Number(q))) continue;
      const [de, por] = par.map(Number);
      const semPromo = por === de;
      let nde = de, npor = por;
      if (cfg.alvo !== 'campanha') nde = bulkNovoPreco(de, cfg.op, cfg.valor, cfg.arred);
      if (cfg.alvo === 'ambos' || (cfg.alvo === 'campanha' && !semPromo)) npor = bulkNovoPreco(por, cfg.op, cfg.valor, cfg.arred);
      if (cfg.alvo === 'normal' && semPromo) npor = nde;
      if (cfg.alvo === 'ambos' && semPromo) npor = nde;
      if (nde !== de || npor !== por) out.push({ p, q, de, por, nde, npor });
    }
  }
  return out;
}

$('#bulkEdit').addEventListener('click', async () => {
  const sel = state.draft.products.filter(p => state.sel.has(p.id));
  if (!sel.length) return;
  const qtds = [...new Set(sel.flatMap(p => Object.keys(p.volumes || {}).map(Number)))].sort((a, b) => a - b);
  const html = `<div class="bulk-form">
    <p class="muted">${sel.length} ${sel.length === 1 ? 'fórmula selecionada' : 'fórmulas selecionadas'}. A mudança entra no rascunho; confira e depois clique em <b>Salvar e publicar</b>.</p>
    <label class="field"><span>O que fazer com o preço por unidade</span><select id="bkOp">
      <option value="soma">Somar um valor em R$ (use negativo para reduzir)</option>
      <option value="pct">Somar um percentual (use negativo para reduzir)</option>
      <option value="fixo">Definir um valor fixo em R$</option></select></label>
    <label class="field"><span>Valor</span><input type="text" id="bkVal" inputmode="decimal" placeholder="1,00"></label>
    <div class="field"><span>Faixas de quantidade</span><div class="bk-qtds">${qtds.map(q => `<label class="chk-inline"><input type="checkbox" value="${q}" checked> ${fmtInt(q)} un.</label>`).join('')}</div></div>
    <label class="field"><span>Aplicar em</span><select id="bkAlvo">
      <option value="normal">Preço normal (usado no catálogo e nas propostas)</option>
      <option value="ambos">Preço normal e preço da campanha</option>
      <option value="campanha">Só o preço da campanha (onde houver)</option></select></label>
    <label class="field"><span>Arredondamento</span><select id="bkArred"><option value="">Nenhum</option><option value="90">Para cima, terminando em ,90</option></select></label>
    <div class="bk-prev" id="bkPrev"></div>
  </div>`;
  const read = () => ({
    op: $('#bkOp').value, valor: toNumber($('#bkVal').value), alvo: $('#bkAlvo').value, arred: $('#bkArred').value,
    faixas: new Set($$('.bk-qtds input:checked').map(i => Number(i.value))),
  });
  const preview = () => {
    const cfg = read();
    if (!Number.isFinite(cfg.valor) || (cfg.op === 'fixo' && !(cfg.valor > 0))) { $('#bkPrev').innerHTML = '<span class="muted">Informe o valor.</span>'; return; }
    const plano = bulkPlano(cfg);
    const neg = plano.filter(x => !(x.nde > 0) || !(x.npor > 0)).length;
    $('#bkPrev').innerHTML = `<b>${plano.length} ${plano.length === 1 ? 'preço muda' : 'preços mudam'}.</b>${neg ? ` <span class="err">${neg} ficariam zerados ou negativos e serão ignorados.</span>` : ''}
      <ul>${plano.slice(0, 6).map(x => `<li>${esc(x.p.id)} · ${fmtInt(x.q)} un.: ${brl(x.de)} → <b>${brl(x.nde)}</b>${x.por !== x.de || x.npor !== x.nde ? ` <small class="muted">(campanha ${brl(x.por)} → ${brl(x.npor)})</small>` : ''}</li>`).join('')}${plano.length > 6 ? `<li class="muted">e mais ${plano.length - 6}…</li>` : ''}</ul>`;
  };
  setTimeout(() => { const f = $('#mBody .bulk-form'); f.addEventListener('input', preview); f.addEventListener('change', preview); preview(); $('#bkVal').focus(); });
  const ok = await modal({ title: 'Editar preços em massa', html, ok: 'Aplicar no rascunho' });
  if (!ok) return;
  const cfg = read(); // o corpo do modal continua no DOM depois de fechar
  if (!Number.isFinite(cfg.valor) || (cfg.op === 'fixo' && !(cfg.valor > 0))) return toast('Valor inválido. Nada foi alterado.', 'err');
  const plano = bulkPlano(cfg).filter(x => x.nde > 0 && x.npor > 0);
  for (const x of plano) x.p.volumes[x.q] = [x.nde, x.npor];
  if (plano.length) { refresh(); toast(`${plano.length} preços alterados no rascunho. Clique em "Salvar e publicar" para valer no site.`, 'ok'); }
  else toast('Nenhum preço mudou.');
});

/* =========================================================
   COMERCIAL · aprovações de desconto
   ========================================================= */
const pct = n => (n == null ? '' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%');
const aprov = { pendentes: [], recentes: [] };
async function loadAprovacoes(silent) {
  const r = await api('/api/admin/comercial?r=aprovacoes');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { if (!silent) toast(r.data.error || 'Erro ao carregar aprovações.', 'err'); return; }
  Object.assign(aprov, r.data);
  renderAprovCount();
  if (state.view === 'aprovacoes') renderAprovacoes();
}
function renderAprovCount() {
  const n = aprov.pendentes.length, b = $('#aprovCount');
  b.hidden = !n; b.textContent = n;
}
const tipoTag = a => (a.tipo === 'venda' ? '<span class="st st--venda">Venda</span>' : '<span class="st">Proposta</span>');
function renderAprovacoes() {
  $('#aprovEmpty').hidden = aprov.pendentes.length > 0;
  $('#aprovPend').innerHTML = aprov.pendentes.map(a => `<div class="aprov" data-id="${esc(a.id)}" data-tipo="${esc(a.tipo || 'proposta')}">
    <div class="aprov__head"><div>${tipoTag(a)} <b>${esc(a.cliente || '(sem nome)')}</b> <span class="muted">· ${esc(a.vendedorNome || '')} · ${fmtData(a.pedidoEm)}</span></div>
      <div class="acts"><button class="btn btn--sm btn--danger-ghost" data-ap="recusar">Recusar</button><button class="btn btn--sm btn--primary" data-ap="aprovar">Aprovar</button></div></div>
    <p class="aprov__just">“${esc(a.justificativa)}”</p>
    <div class="table-wrap"><table class="table"><thead><tr><th>Fórmula</th><th class="num">Qtd</th><th class="num">Desconto</th><th class="num">Automático</th><th class="num">Preço final</th><th class="num">Produtos</th><th class="num">Comissão</th><th class="num">Líquido CapsBR</th><th class="num">Margem líq.</th></tr></thead><tbody>
      ${a.linhas.map(l => `<tr class="${l.pedido ? 'is-ask' : ''}"><td><b>${esc(l.codigo)}</b> ${esc(l.titulo || '')}${l.erro ? `<br><small class="err">${esc(l.erro)}</small>` : ''}</td>
        <td class="num">${fmtInt(l.quantidade)}</td><td class="num"><b>${pct(l.descontoPct)}</b></td><td class="num">${pct(l.descontoAutoPct)}</td>
        <td class="num">${l.precoUnit != null ? brl(l.precoUnit) : ''}</td><td class="num">${l.produtos != null ? brl(l.produtos) : ''}</td>
        <td class="num">${l.comissao != null ? `${brl(l.comissao)} <small class="muted">${pct(l.comissaoPct)}</small>` : ''}</td>
        <td class="num ${l.liquido < 0 ? 'neg' : ''}">${l.liquido != null ? brl(l.liquido) : ''}</td><td class="num ${l.margemLiquidaPct < 0 ? 'neg' : ''}">${pct(l.margemLiquidaPct)}</td></tr>`).join('')}
    </tbody></table></div>
    ${a.totais ? `<p class="hint">Produtos ${brl(a.totais.produtos)} · total ao cliente ${brl(a.totais.total)} · comissão ${brl(a.totais.comissao)}</p>` : ''}
  </div>`).join('');
  $('#aprovHist').innerHTML = aprov.recentes.length ? aprov.recentes.map(a => `<tr><td>${tipoTag(a)} ${esc(a.cliente || '(sem nome)')}</td><td>${esc(a.vendedorNome || '')}</td>
    <td>${a.status === 'aprovada' ? '<span class="pill pill--on">Aprovado</span>' : a.status === 'recusada' ? '<span class="pill pill--off">Recusado</span>' : esc(a.status)}</td>
    <td>${esc(a.nota || '')}</td><td>${fmtData(a.decididoEm)}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">Nada decidido ainda.</td></tr>';
}
$('#aprovReload').addEventListener('click', () => loadAprovacoes());
$('#aprovPend').addEventListener('click', async e => {
  const b = e.target.closest('[data-ap]'); if (!b) return;
  const box = b.closest('[data-id]'), id = box.dataset.id, acao = b.dataset.ap, venda = box.dataset.tipo === 'venda';
  const res = await modal({
    title: acao === 'aprovar' ? 'Aprovar o desconto?' : 'Recusar o desconto?',
    html: acao === 'aprovar'
      ? (venda ? '<p>A venda fica liberada para o vendedor enviar com esse desconto.</p>' : '<p>O link da proposta passa a abrir para o cliente com esse desconto.</p>')
      : (venda ? '<p>O vendedor vê a recusa e precisa ajustar o desconto da venda.</p>' : '<p>O vendedor vê a recusa e precisa ajustar a proposta.</p>'),
    ok: acao === 'aprovar' ? 'Aprovar' : 'Recusar', danger: acao !== 'aprovar',
    input: { label: 'Observação para o vendedor (opcional)', max: 300 },
  });
  if (!res) return;
  const r = await api(`/api/admin/comercial?r=aprovacoes&id=${encodeURIComponent(id)}${venda ? '&tipo=venda' : ''}`, { method: 'POST', body: { acao, nota: res.value || '' } });
  if (!r.ok) return toast(r.data.error || 'Erro ao decidir.', 'err');
  Object.assign(aprov, r.data); renderAprovCount(); renderAprovacoes();
  toast(acao === 'aprovar' ? (venda ? 'Desconto aprovado. O vendedor já pode enviar a venda.' : 'Desconto aprovado. O link já abre.') : 'Desconto recusado.', 'ok');
});

/* =========================================================
   COMERCIAL · vendas
   ========================================================= */
const VSTN = { rascunho: 'Rascunho', aguardando_sinal: 'Aguardando sinal', sinal_pago: 'Sinal pago', em_producao: 'Em produção', faturado: 'Faturado', quitado: 'Quitado', cancelado: 'Cancelado', devolvido: 'Devolvido' };
const VFORMA = { pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', transferencia: 'Transferência', outro: 'Outro' };
const VANDAMENTO = ['aguardando_sinal', 'sinal_pago', 'em_producao', 'faturado'];
const vstPill = s => `<span class="st st--${esc(s)}">${esc(VSTN[s] || s)}</span>`;
const dBR = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
const hojeLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const mesNome = m => (m ? `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}` : '');
const dinheiro = v => { const n = toNumber(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
const freteIn = n => (n ? money(n) : '');

const va = { vendas: [], vendedores: [], aberta: null };
async function loadVendasAdm() {
  $('#vaBody').innerHTML = '<tr><td colspan="8" class="muted">Carregando…</td></tr>';
  const r = await api('/api/admin/comercial?r=vendas');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#vaBody').innerHTML = `<tr><td colspan="8" class="err">${esc(r.data.error || 'Erro ao carregar as vendas.')}</td></tr>`; return; }
  va.vendas = r.data.vendas || []; va.vendedores = r.data.vendedores || [];
  const sel = $('#vaVend'), atual = sel.value;
  const nomes = new Map(va.vendedores.map(u => [u.id, u.nome]));
  for (const v of va.vendas) if (!nomes.has(v.vendedorId)) nomes.set(v.vendedorId, v.vendedorNome || v.vendedorId);
  sel.innerHTML = '<option value="">Todos os vendedores</option>' + [...nomes].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')).map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
  sel.value = atual;
  renderVendasAdm();
}
function vendasFiltradas() {
  const q = $('#vaQ').value.trim().toLowerCase(), st = $('#vaSt').value, vend = $('#vaVend').value, mes = $('#vaMes').value;
  return va.vendas.filter(v => {
    if (st === '' && v.status === 'rascunho') return false;
    if (st === 'andamento' && !VANDAMENTO.includes(v.status)) return false;
    if (st && st !== 'andamento' && v.status !== st) return false;
    if (vend && v.vendedorId !== vend) return false;
    if (mes && !String(v.datas.criadaEm || '').startsWith(mes) && !String(v.datas.quitadoEm || '').startsWith(mes)) return false;
    if (q && ![v.cliente && v.cliente.nome, v.vendedorNome].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
}
function renderVendasAdm() {
  const list = vendasFiltradas();
  const soma = f => list.reduce((s, v) => s + (f(v) || 0), 0);
  $('#vaEmpty').hidden = list.length > 0;
  $('#vaSum').innerHTML = list.length ? `<span><b>${list.length}</b> ${list.length === 1 ? 'venda' : 'vendas'}</span><span>Produtos <b>${brl(soma(v => v.totais.produtos))}</b></span><span>Total aos clientes <b>${brl(soma(v => v.totais.total))}</b></span><span>Recebido dos clientes <b>${brl(soma(v => v.pagamento && v.pagamento.recebido))}</b></span><span>Comissões <b>${brl(soma(v => (['cancelado', 'devolvido'].includes(v.status) ? 0 : v.comissao.valor)))}</b></span>${list.some(v => v.pagamento && v.pagamento.aEstornar > 0) ? `<span class="err">A estornar aos clientes <b>${brl(soma(v => v.pagamento && v.pagamento.aEstornar))}</b></span>` : ''}` : '';
  $('#vaBody').innerHTML = list.map(v => `<tr data-id="${esc(v.id)}">
    <td><b>${esc((v.cliente && v.cliente.nome) || '(sem nome)')}</b>${v.vendaInterna ? ' <span class="st">interna</span>' : ''}<br><small class="muted">${v.itens.length} ${v.itens.length === 1 ? 'fórmula' : 'fórmulas'}${v.aprovacao && v.aprovacao.status === 'pendente' ? ' · desconto em aprovação' : ''}</small></td>
    <td>${esc(v.vendedorNome || '')}</td>
    <td>${vstPill(v.status)}${seloTiny(v) ? `<br>${seloTiny(v)}` : ''}</td>
    <td class="num">${brl(v.totais.total)}</td>
    <td class="num">${recebidoTxt(v)}</td>
    <td class="num">${brl(v.comissao.valor)}${v.comissao.pago ? `<br><small class="muted">paga ${brl(v.comissao.pago)}</small>` : v.comissaoAjuste ? '<br><small class="muted">ajustada</small>' : ''}</td>
    <td><small>Criada ${dBR(fmtDataISO(v.datas.criadaEm))}${v.datas.quitadoEm ? `<br>Quitada ${dBR(v.datas.quitadoEm)}` : ''}</small></td>
    <td><div class="acts"><button class="btn btn--sm btn--ghost" data-va="${esc(v.id)}">Abrir</button></div></td></tr>`).join('');
}
function recebidoTxt(v) {
  const p = v.pagamento;
  if (!p || (!p.recebido && !p.pendentes)) return v.status === 'rascunho' ? '' : '<small class="muted">nada ainda</small>';
  const extra = p.pagoIntegral ? '<small class="cob-rec is-ok">pago por inteiro</small>' : `<small class="cob-rec">falta ${brl(p.saldo)}${p.pendentes ? ` · ${p.pendentes} em aberto` : ''}</small>`;
  if (p.aEstornar > 0) return `${brl(p.recebido)}<br><small class="err">estornar ao cliente</small>`;
  return `${brl(p.recebido)}<br>${extra}${p.divergentes ? '<br><small class="err">valor a conferir</small>' : ''}`;
}
const fmtDataISO = iso => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : '');
['#vaQ', '#vaSt', '#vaVend', '#vaMes'].forEach(id => $(id).addEventListener('input', renderVendasAdm));
$('#vaReload').addEventListener('click', loadVendasAdm);
$('#vaBody').addEventListener('click', e => { const b = e.target.closest('[data-va]'); if (b) abrirVendaAdm(b.dataset.va); });

async function abrirVendaAdm(id) {
  const r = await api(`/api/admin/comercial?r=vendas&id=${encodeURIComponent(id)}`);
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Erro ao abrir a venda.', 'err');
  va.aberta = r.data;
  renderVendaAdm();
  $('#vaDrawer').hidden = false;
  $('#vaBodyDet').scrollTop = 0;
}
function fecharVendaAdm() { $('#vaDrawer').hidden = true; va.aberta = null; }
$$('[data-close-va]').forEach(el => el.addEventListener('click', fecharVendaAdm));

function renderVendaAdm() {
  const v = va.aberta, c = v.cliente || {}, f = v.frete || {}, aj = v.comissaoAjuste;
  const calc = (v.resumo && v.resumo.totais && v.resumo.totais.comissao) || 0;
  $('#vaMode').textContent = `Venda de ${v.vendedorNome || ''}`;
  $('#vaTitle').textContent = c.nome || '(sem nome)';
  $('#vaErr').textContent = '';
  const opcoes = Object.keys(VSTN).filter(s => s !== v.status);
  const PROXIMO = { rascunho: 'aguardando_sinal', aguardando_sinal: 'sinal_pago', sinal_pago: 'em_producao', em_producao: 'faturado', faturado: 'quitado' };
  const sugerido = PROXIMO[v.status] || opcoes[0];
  const d = v.datas || {};
  const datas = [['Criada', fmtData(d.criadaEm)], ['Enviada', dBR(d.enviadaEm)], ['Sinal pago', dBR(d.sinalEm)], ['Em produção', dBR(d.producaoEm)], ['Faturada', dBR(d.faturadoEm)], ['Pago por inteiro', dBR(d.pagoIntegralEm)], ['Pagamento compensado', dBR(d.quitadoEm)], ['Cancelada', dBR(d.canceladoEm)], ['Devolvida', dBR(d.devolvidoEm)]].filter(x => x[1]);
  $('#vaBodyDet').innerHTML = `
    <div class="dsec">
      <div class="dsec__head"><h4>Status</h4>${vstPill(v.status)}</div>
      ${v.aprovacao && v.aprovacao.status === 'pendente' ? '<p class="banner banner--warn">Desconto aguardando aprovação. A venda só pode ser enviada depois que você decidir em Aprovações. <button type="button" class="btn btn--ghost btn--sm" data-go-aprov>Abrir Aprovações</button></p>' : ''}
      ${v.motivo ? `<p class="hint">Motivo: ${esc(v.motivo)}</p>` : ''}
      ${v.comissao.pago ? `<p class="hint">Comissão já paga ao vendedor: <b>${brl(v.comissao.pago)}</b>. Para estornar, use Cancelado ou Devolvido: o valor vira débito no próximo pagamento.</p>` : ''}
      <div class="va-st">
        <label class="field"><span>Mudar para</span><select id="vaNovo">${opcoes.map(s => `<option value="${s}" ${s === sugerido ? 'selected' : ''}>${esc(VSTN[s])}</option>`).join('')}</select></label>
        <label class="field"><span id="vaDataLbl">Data</span><input type="date" id="vaData" value="${hojeLocal()}" max="${hojeLocal()}"></label>
        <label class="field" id="vaMotivoBox"><span>Motivo</span><input type="text" id="vaMotivo" maxlength="300" placeholder="Obrigatório para cancelar ou devolver"></label>
        <button type="button" class="btn btn--primary" id="vaMudar">Mudar status</button>
      </div>
      ${datas.length ? `<p class="hint">${datas.map(([k, x]) => `${k}: <b>${esc(x)}</b>`).join(' · ')}</p>` : ''}
      ${d.pagoIntegralEm && !['faturado', 'quitado', 'cancelado', 'devolvido'].includes(v.status) ? '<p class="hint">O cliente já pagou tudo. Quando a venda for marcada como faturada, ela vira "Quitado" sozinha.</p>' : ''}
    </div>
    ${v.status !== 'rascunho' ? '<div class="dsec" id="vaCob"></div>' : ''}
    ${v.tinyInfo && v.status !== 'rascunho' ? '<div class="dsec tv" id="vaTiny"></div>' : ''}
    <div class="dsec">
      <h4>Cliente</h4>
      <div class="grid2">
        <label class="field"><span>Nome ou razão social</span><input type="text" id="vaNome" maxlength="120" value="${esc(c.nome || '')}"></label>
        <label class="field"><span>CPF ou CNPJ</span><input type="text" id="vaDoc" maxlength="20" value="${esc(c.documento || '')}"></label>
        <label class="field"><span>Telefone ou WhatsApp</span><input type="text" id="vaContato" maxlength="80" value="${esc(c.contato || '')}"></label>
        <label class="field"><span>E-mail</span><input type="email" id="vaEmail" maxlength="120" value="${esc(c.email || '')}"></label>
        <label class="field field--full"><span>Origem do lead</span><input type="text" id="vaOrigem" maxlength="120" value="${esc(v.origemLead || '')}"></label>
      </div>
      <h4 class="mt">Endereço <small class="muted">vai na nota fiscal</small></h4>
      <div id="vaEnd">${enderecoHTML('va', c.endereco, c.ie)}</div>
    </div>
    <div class="dsec">
      <h4>Fórmulas</h4>
      <div class="table-wrap"><table class="table"><thead><tr><th>Fórmula</th><th class="num">Qtd</th><th class="num">Desconto</th><th class="num">Preço un.</th><th class="num">Produtos</th><th class="num">Comissão</th></tr></thead><tbody>
        ${((v.resumo && v.resumo.linhas) || []).map(l => `<tr><td><b>${esc(l.codigo)}</b> ${esc(l.titulo || '')}</td><td class="num">${fmtInt(l.quantidade)}</td><td class="num">${l.descontoPct ? pct(l.descontoPct) : ''}</td><td class="num">${brl(l.precoUnit)}</td><td class="num">${brl(l.produtos)}</td><td class="num">${brl(l.comissaoValor)} <small class="muted">${pct(l.comissaoPct)}</small></td></tr>`).join('')}
      </tbody></table></div>
      <div class="va-tot"><span>Produtos <b>${brl(v.totais.produtos)}</b></span><span>Rótulo, ANVISA e arte <b>${brl(v.totais.repasses)}</b></span><span>Frete <b>${brl(v.totais.frete || 0)}</b></span><span>Total ao cliente <b>${brl(v.totais.total)}</b></span></div>
      ${v.status === 'rascunho' ? '<p class="hint">Rascunho: preços e comissão ainda podem mudar. Ficam congelados quando o vendedor envia.</p>' : ''}
    </div>
    <div class="dsec">
      <h4>Frete e pagamento</h4>
      <div class="grid2">
        <label class="field"><span>Valor do frete</span><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" id="vaFrete" value="${freteIn(f.valor)}"></div></label>
        <label class="field"><span>Opção escolhida</span><input type="text" id="vaFreteDesc" maxlength="120" value="${esc(f.descricao || '')}"></label>
        <label class="field"><span>Forma de pagamento</span><select id="vaForma">${Object.entries(VFORMA).map(([k, n]) => `<option value="${k}" ${k === v.formaPagamento ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="switch-row"><input type="checkbox" id="vaInterna" ${v.vendaInterna ? 'checked' : ''}><span class="switch"></span><span><b>Venda interna</b><small>Sem comissão e fora da base do bônus.</small></span></label>
        <label class="field field--full"><span>Observação</span><textarea id="vaObs" rows="2" maxlength="400">${esc(v.observacao || '')}</textarea></label>
      </div>
    </div>
    <div class="dsec">
      <h4>Comissão do vendedor</h4>
      <p class="hint">Calculada: <b>${brl(calc)}</b> · valendo agora: <b>${brl(v.comissao.valor)}</b>${v.comissao.pago ? ` · já paga: <b>${brl(v.comissao.pago)}</b>` : ''}</p>
      <label class="switch-row"><input type="checkbox" id="vaAjOn" ${aj ? 'checked' : ''}><span class="switch"></span><span><b>Definir a comissão manualmente</b><small>Substitui o valor calculado desta venda. Desligue para voltar ao cálculo.</small></span></label>
      <div class="grid2 mt" id="vaAjBox" ${aj ? '' : 'hidden'}>
        <label class="field"><span>Comissão desta venda</span><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" id="vaAjValor" value="${aj ? money(aj.valor) : ''}"></div></label>
        <label class="field"><span>Motivo</span><input type="text" id="vaAjMotivo" maxlength="300" value="${esc(aj ? aj.motivo : '')}"></label>
      </div>
    </div>
    <div class="dsec">
      <h4>Histórico</h4>
      <ul class="va-hist">${(v.historico || []).slice().reverse().map(h => `<li>${vstPill(h.status)} <small>${fmtData(h.em)} · ${esc(h.por && h.por.tipo === 'admin' ? 'Admin' : (h.por && h.por.nome) || '')}${h.data ? ' · compensado em ' + dBR(h.data) : ''}</small>${h.nota ? `<br><small>${esc(h.nota)}</small>` : ''}</li>`).join('')}</ul>
    </div>
    <div class="dsec">
      <h4>Dados do cliente (LGPD)</h4>
      ${v.anonimizadaEm ? `<p class="hint">Cliente anonimizado em ${fmtData(v.anonimizadaEm)}. Valores, datas e comissão continuam guardados.</p>` : `<p class="hint">Os dados pessoais são da CapsBR. Se o cliente pedir, exporte o que existe sobre ele ou anonimize. A anonimização vale para todas as vendas do mesmo CPF/CNPJ e só é possível depois que todas forem quitadas, canceladas ou devolvidas. Não dá para desfazer.</p>
      <div class="acts"><button type="button" class="btn btn--ghost btn--sm" data-lgpd="exportar">Exportar dados do cliente</button><button type="button" class="btn btn--danger-ghost btn--sm" data-lgpd="anonimizar">Anonimizar cliente</button></div>`}
    </div>
    ${v.status === 'rascunho' || (v.status === 'cancelado' && !v.comissao.pago) ? `<div class="dsec">
      <h4>Excluir venda</h4>
      <p class="hint">Para vendas de teste ou lançadas por engano. Some da lista do vendedor e das comissões. Não dá para desfazer.${v.pagamento && v.pagamento.recebido > 0 ? ' Com pagamento do cliente, só depois de registrar o estorno.' : ''}</p>
      <button type="button" class="btn btn--danger-ghost btn--sm" data-va-del>Excluir esta venda</button>
    </div>` : ''}`;
  ajustarStatusForm();
  if ($('#vaCob')) {
    painelCobrancas($('#vaCob'), {
      api, rota: '/api/admin/comercial', vendaId: v.id, interno: true, cliente: c, toast,
      sessaoExpirou: r => { if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo.'); return true; } return false; },
      onMudou: d => {
        loadVendasAdm();
        if (d.venda && va.aberta && d.venda.id === va.aberta.id && (d.venda.status !== va.aberta.status || d.venda.datas.pagoIntegralEm !== va.aberta.datas.pagoIntegralEm)) {
          const mudouStatus = d.venda.status !== va.aberta.status;
          va.aberta = d.venda; renderVendaAdm();
          if (mudouStatus) toast(`Status da venda: ${VSTN[d.venda.status]}.`, 'ok');
        } else if (d.venda && va.aberta && d.venda.id === va.aberta.id) va.aberta = d.venda;
      },
    });
  }
  if ($('#vaTiny')) {
    const pt = painelTiny($('#vaTiny'), v, {
      api, toast,
      sessaoExpirou: r => { if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo.'); return true; } return false; },
      onMudou: d => {
        loadVendasAdm();
        if (!va.aberta || d.id !== va.aberta.id) return;
        const mudouStatus = d.status !== va.aberta.status;
        va.aberta = d;
        if (mudouStatus) { renderVendaAdm(); toast(`Status da venda: ${VSTN[d.status]}.`, 'ok'); }
        else pt.atualizar(d);
      },
    });
  }
  ligarCep($('#vaEnd'), 'va');
}
function ajustarStatusForm() {
  const novo = $('#vaNovo') && $('#vaNovo').value;
  if (!novo) return;
  $('#vaMotivoBox').hidden = !['cancelado', 'devolvido'].includes(novo);
  $('#vaDataLbl').textContent = novo === 'quitado' ? 'Pagamento compensado em' : 'Data';
}
$('#vaBodyDet').addEventListener('change', e => {
  if (e.target.id === 'vaNovo') ajustarStatusForm();
  if (e.target.id === 'vaAjOn') $('#vaAjBox').hidden = !e.target.checked;
});
$('#vaBodyDet').addEventListener('click', async e => {
  if (e.target.closest('[data-go-aprov]')) { fecharVendaAdm(); go('aprovacoes'); return; }
  const lg = e.target.closest('[data-lgpd]');
  if (lg) return acaoLgpd(lg.dataset.lgpd);
  if (e.target.closest('[data-va-del]')) return excluirVendaAdm();
  if (!e.target.closest('#vaMudar')) return;
  const v = va.aberta, novo = $('#vaNovo').value, data = $('#vaData').value, motivo = $('#vaMotivo').value.trim();
  if (novo === 'quitado' && !data) return toast('Informe a data em que o pagamento compensou.', 'err');
  if (['cancelado', 'devolvido'].includes(novo) && motivo.length < 3) return toast('Informe o motivo.', 'err');
  const ok = await modal({
    title: `Mudar para "${VSTN[novo]}"?`,
    html: novo === 'quitado' ? `<p>A comissão de <b>${brl(v.comissao.valor)}</b> fica liberada para pagamento, contando o pagamento compensado em <b>${dBR(data)}</b>.</p>`
      : ['cancelado', 'devolvido'].includes(novo) ? `<p>A comissão desta venda deixa de valer.${v.comissao.pago ? ` O valor já pago (${brl(v.comissao.pago)}) vira débito e sai do próximo pagamento do vendedor.` : ''}</p>${v.pagamento && v.pagamento.pendentes ? `<p>As cobranças em aberto desta venda serão canceladas.</p>` : ''}${v.pagamento && v.pagamento.recebido > 0 ? `<p>O cliente já pagou <b>${brl(v.pagamento.recebido)}</b>. Mudar o status aqui <b>não devolve o dinheiro</b>: o estorno é feito no app da InfinitePay (ou devolvendo o Pix). Depois, registre o estorno em cada pagamento.</p>` : ''}`
      : '<p>O vendedor vê a mudança na lista de vendas dele.</p>',
    ok: 'Mudar status', danger: ['cancelado', 'devolvido'].includes(novo),
  });
  if (!ok) return;
  const r = await api(`/api/admin/comercial?r=vendas-status&id=${encodeURIComponent(v.id)}`, { method: 'POST', body: { status: novo, data, motivo } });
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Não foi possível mudar o status.', 'err');
  va.aberta = r.data; renderVendaAdm(); $('#vaBodyDet').scrollTop = 0;
  if (r.data.pagamento && r.data.pagamento.aEstornar > 0) toast(`Status alterado para ${VSTN[r.data.status]}. Falta estornar ${brl(r.data.pagamento.aEstornar)} ao cliente no app da InfinitePay.`, 'err');
  else toast(`Status alterado para ${VSTN[r.data.status]}.`, 'ok');
  loadVendasAdm();
});
async function acaoLgpd(acao) {
  const v = va.aberta; if (!v) return;
  if (acao === 'exportar') {
    const r = await api(`/api/admin/comercial?r=lgpd&venda=${encodeURIComponent(v.id)}`);
    if (!r.ok) return toast(r.data.error || 'Não foi possível exportar.', 'err');
    baixarJSON(`dados-cliente-${hojeArquivo()}.json`, r.data);
    return toast(`Arquivo gerado com ${r.data.vendas.length} ${r.data.vendas.length === 1 ? 'venda' : 'vendas'}.`, 'ok');
  }
  const ok = await modal({
    title: 'Anonimizar o cliente?', danger: true, ok: 'Anonimizar',
    html: `<p>Nome, CPF/CNPJ, telefone, e-mail e observação de <b>${esc(v.cliente.nome || '')}</b> são apagados em todas as vendas do mesmo CPF/CNPJ, e o nome some das propostas ligadas a elas. Valores, datas e comissões continuam.</p><p class="help">Não dá para desfazer. Se precisar entregar os dados ao cliente, exporte antes.</p>`,
  });
  if (!ok) return;
  const r = await api('/api/admin/comercial?r=lgpd-anonimizar', { method: 'POST', body: { vendaId: v.id } });
  if (!r.ok) return toast(r.data.error || 'Não foi possível anonimizar.', 'err');
  va.aberta = r.data.venda; renderVendaAdm();
  toast(`Cliente anonimizado em ${r.data.vendas} ${r.data.vendas === 1 ? 'venda' : 'vendas'}.`, 'ok');
  loadVendasAdm();
}
async function excluirVendaAdm() {
  const v = va.aberta; if (!v) return;
  if (!(await modal({ title: 'Excluir a venda?', danger: true, ok: 'Excluir', html: `<p>A venda de <b>${esc(v.cliente.nome || '')}</b> (${esc(VSTN[v.status])}) é apagada de vez.</p>` }))) return;
  const r = await api(`/api/admin/comercial?r=vendas&id=${encodeURIComponent(v.id)}`, { method: 'DELETE' });
  if (!r.ok) return toast(r.data.error || 'Não foi possível excluir.', 'err');
  fecharVendaAdm(); toast('Venda excluída.'); loadVendasAdm();
}
$('#vaCsv').addEventListener('click', () => {
  const list = vendasFiltradas();
  if (!list.length) return toast('Nenhuma venda com esse filtro.');
  const rows = [['Criada em', 'Vendedor', 'Cliente', 'CPF/CNPJ', 'Telefone', 'E-mail', 'Origem do lead', 'Status', 'Forma de pagamento', 'Produtos', 'Rótulo, ANVISA e arte', 'Frete', 'Opção de frete', 'Total', 'Recebido do cliente', 'Comissão', 'Comissão paga', 'Venda interna', 'Pagamento compensado em', 'Cancelada ou devolvida em', 'Motivo']];
  for (const v of list) {
    const c = v.cliente || {}, d = v.datas || {};
    rows.push([dBR(fmtDataISO(d.criadaEm)), v.vendedorNome, c.nome, c.documento, c.contato, c.email, v.origemLead, VSTN[v.status], VFORMA[v.formaPagamento] || '', v.totais.produtos, v.totais.repasses, v.totais.frete || 0, (v.frete && v.frete.descricao) || '', v.totais.total, (v.pagamento && v.pagamento.recebido) || 0,
      ['cancelado', 'devolvido'].includes(v.status) && !v.comissao.pago ? 0 : v.comissao.valor, v.comissao.pago || 0, v.vendaInterna ? 'sim' : 'não', dBR(d.quitadoEm), dBR(d.canceladoEm || d.devolvidoEm), v.motivo || '']);
  }
  baixarCSV(`vendas-${hojeArquivo()}.csv`, rows);
});

$('#vaForm').addEventListener('submit', async e => {
  e.preventDefault();
  const v = va.aberta; if (!v) return;
  const frete = $('#vaFrete').value.trim() ? dinheiro($('#vaFrete').value) : 0;
  if (!Number.isFinite(frete) || frete < 0) { $('#vaErr').textContent = 'Valor de frete inválido.'; return; }
  const body = {
    cliente: { nome: $('#vaNome').value.trim(), documento: $('#vaDoc').value.trim(), contato: $('#vaContato').value.trim(), email: $('#vaEmail').value.trim(), ...lerEndereco($('#vaEnd'), 'va') },
    origemLead: $('#vaOrigem').value.trim(), formaPagamento: $('#vaForma').value, vendaInterna: $('#vaInterna').checked,
    frete: { valor: frete, descricao: $('#vaFreteDesc').value.trim() }, observacao: $('#vaObs').value.trim(),
  };
  if ($('#vaAjOn').checked) {
    const valor = dinheiro($('#vaAjValor').value);
    if (!Number.isFinite(valor) || valor < 0) { $('#vaErr').textContent = 'Informe o valor da comissão.'; return; }
    body.comissaoAjuste = { valor, motivo: $('#vaAjMotivo').value.trim() };
  } else if (v.comissaoAjuste) body.comissaoAjuste = null;
  const btn = $('#vaSalvar'); btn.disabled = true;
  const r = await api(`/api/admin/comercial?r=vendas&id=${encodeURIComponent(v.id)}`, { method: 'PUT', body });
  btn.disabled = false;
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#vaErr').textContent = r.data.error || 'Não foi possível salvar.'; return; }
  va.aberta = r.data; renderVendaAdm();
  toast('Venda atualizada.', 'ok');
  loadVendasAdm();
});

/* =========================================================
   COMERCIAL · comissões (conta-corrente por vendedor)
   ========================================================= */
const SITU_CO = { prevista: 'Prevista', liberada: 'A pagar', paga: 'Paga', debito: 'Débito', anulada: 'Anulada' };
function rotuloLanc(l) {
  if (l.tipo === 'comissao') return `Comissão · ${l.cliente || 'venda'}${l.status && l.situacao !== 'liberada' && l.situacao !== 'paga' && l.status !== 'quitado' ? ` (${VSTN[l.status] || l.status})` : ''}`;
  if (l.tipo === 'estorno') return `Estorno · ${l.cliente || 'venda'}${l.status ? ` (${VSTN[l.status] || l.status})` : ''}`;
  if (l.tipo === 'bonus') return `Bônus de ${mesNome(l.competencia)} · ${pct(l.pp)} sobre ${brl(l.base)}`;
  if (l.tipo === 'ajuste') return `Ajuste · ${l.motivo || ''}`;
  return l.tipo;
}
const co = { lista: null, det: null };
async function loadComissoes() {
  if (co.det) return abrirComissoes(co.det.vendedor.id, $('#coData') && $('#coData').value);
  $('#coBody').innerHTML = '<tr><td colspan="8" class="muted">Carregando…</td></tr>';
  const r = await api('/api/admin/comercial?r=comissoes');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#coBody').innerHTML = `<tr><td colspan="8" class="err">${esc(r.data.error || 'Erro ao carregar.')}</td></tr>`; return; }
  co.lista = r.data;
  const vs = r.data.vendedores || [];
  $('#coEmpty').hidden = vs.length > 0;
  $('#coBody').innerHTML = vs.map(x => `<tr>
    <td><b>${esc(x.nome)}</b>${x.ativo ? '' : ' <span class="pill pill--off">inativo</span>'}</td>
    <td class="num">${brl(x.totais.prevista)}</td>
    <td class="num"><b>${brl(x.totais.liberada)}</b></td>
    <td class="num ${x.totais.debito ? 'neg' : ''}">${x.totais.debito ? brl(x.totais.debito) : ''}</td>
    <td class="num">${brl(x.totais.paga)}</td>
    <td>${x.proximo ? `${dBR(x.proximo.data)} · <b>${brl(x.proximo.valor)}</b><br><small class="muted">NF até ${dBR(x.proximo.prazoNF)}</small>` : '<span class="muted">nada agendado</span>'}</td>
    <td class="num">${brl(x.mes.vendas)}${x.mes.bonusPrevisto ? `<br><small class="muted">bônus ${brl(x.mes.bonusPrevisto)}</small>` : ''}</td>
    <td><div class="acts"><button class="btn btn--sm btn--ghost" data-co="${esc(x.vendedorId)}">Abrir</button></div></td></tr>`).join('');
}
$('#coReload').addEventListener('click', () => loadComissoes());
$('#coBody').addEventListener('click', e => { const b = e.target.closest('[data-co]'); if (b) abrirComissoes(b.dataset.co); });

async function abrirComissoes(vid, data) {
  const r = await api(`/api/admin/comercial?r=comissoes&vendedor=${encodeURIComponent(vid)}${data ? '&data=' + encodeURIComponent(data) : ''}`);
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
  co.det = r.data;
  $('#coLista').hidden = true;
  $('#coDet').hidden = false;
  renderComissoes();
  loadExtratoAdm();
}
async function loadExtratoAdm() {
  const d = co.det; if (!d) return;
  const seq = co.exSeq = (co.exSeq || 0) + 1;
  const r = await api(`/api/admin/comercial?r=extrato&vendedor=${encodeURIComponent(d.vendedor.id)}&de=${encodeURIComponent(co.exDe || '')}&ate=${encodeURIComponent(co.exAte || '')}`);
  if (seq !== co.exSeq || !$('#coExBody')) return;
  if (!r.ok) { $('#coExBody').innerHTML = `<tr><td colspan="5" class="err">${esc(r.data.error || 'Erro ao carregar o extrato.')}</td></tr>`; return; }
  const e = co.ex = r.data, t = e.totais, neg = n => (n < 0 ? 'neg' : '');
  $('#coExSum').innerHTML = `<span>${esc(periodoTxt(e))}</span><span>Saldo anterior <b>${brl(e.saldoInicial)}</b></span><span>Créditos <b>${brl(t.creditos)}</b></span><span>Débitos <b>${brl(t.debitos)}</b></span><span>Pagamentos <b>${brl(t.pagamentos)}</b></span><span>Saldo final <b class="${neg(e.saldoFinal)}">${brl(e.saldoFinal)}</b></span>${t.previstas ? `<span>Previstas fora do saldo <b>${brl(t.previstas)}</b></span>` : ''}`;
  $('#coExBody').innerHTML = (e.de ? `<tr><td>${dBR(e.de)}</td><td class="muted">Saldo anterior</td><td></td><td class="num ${neg(e.saldoInicial)}">${brl(e.saldoInicial)}</td><td></td></tr>` : '')
    + (e.linhas.length ? e.linhas.map(l => `<tr><td>${dBR(l.data)}</td><td>${esc(l.descricao)}${l.obs ? `<br><small class="muted">${esc(l.obs)}</small>` : ''}</td><td class="num ${neg(l.valor)}">${brl(l.valor)}</td><td class="num ${neg(l.saldo)}"><b>${brl(l.saldo)}</b></td><td>${l.tipo === 'pagamento' || l.situacao === 'paga' ? '' : dBR(l.pagarAte)}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">Nenhuma movimentação no período.</td></tr>');
}
function fecharComissoes() { co.det = null; $('#coDet').hidden = true; $('#coLista').hidden = false; loadComissoes(); }
function renderComissoes() {
  const d = co.det, c = d.conta, t = c.totais, p = d.proposta;
  const lanc = new Map(c.lancamentos.map(l => [l.id, l]));
  const ultimo = d.pagamentos[0];
  $('#coDet').innerHTML = `
    <button class="btn btn--ghost btn--sm co-back" data-co-back>← Todos os vendedores</button>
    <div class="card">
      <h3>${esc(d.vendedor.nome)}</h3>
      <div class="co-cards">
        <div><span>A pagar</span><b>${brl(t.liberada)}</b><small>Liberada, ainda não paga.</small></div>
        <div><span>Prevista</span><b>${brl(t.prevista)}</b><small>Vendas em andamento.</small></div>
        <div><span>Débito</span><b class="${t.debito ? 'neg' : ''}">${brl(t.debito)}</b><small>Sai do próximo pagamento.</small></div>
        <div><span>Já paga</span><b>${brl(t.paga)}</b><small>${d.pagamentos.length} ${d.pagamentos.length === 1 ? 'pagamento' : 'pagamentos'}.</small></div>
      </div>
      <p class="hint">Vendas quitadas em ${esc(mesNome(c.mes.mes))}: <b>${brl(c.mes.vendas)}</b> de ${brl(c.mes.meta)} da meta${c.mes.bonusPrevisto ? `. Bônus previsto: <b>${brl(c.mes.bonusPrevisto)}</b>` : ''}.</p>
    </div>
    <div class="card">
      <h3>Registrar pagamento</h3>
      <p class="muted">Entra tudo o que está liberado até a data escolhida. Débitos de estorno são descontados até zerar o pagamento; o que sobrar fica para o próximo.</p>
      <div class="co-pay">
        <label class="field"><span>Data do pagamento</span><input type="date" id="coData" value="${esc(p.data)}"></label>
        <div class="field"><span>Nota fiscal até</span><b>${dBR(p.prazoNF)}</b></div>
        <span></span>
      </div>
      <div class="table-wrap mt"><table class="table"><thead><tr><th>Lançamento</th><th>Data</th><th class="num">Valor</th></tr></thead><tbody>
        ${p.itens.length ? p.itens.map(it => { const l = lanc.get(it.lancId) || { tipo: '' }; return `<tr><td>${esc(rotuloLanc(l))}</td><td>${dBR(l.data)}</td><td class="num ${it.valor < 0 ? 'neg' : ''}">${brl(it.valor)}</td></tr>`; }).join('') : '<tr><td colspan="3" class="muted">Nada liberado até essa data.</td></tr>'}
      </tbody></table></div>
      <div class="co-pay-tot"><span>Comissões <b>${brl(p.bruto)}</b></span><span>Débito descontado <b class="${p.compensado ? 'neg' : ''}">${p.compensado ? '- ' + brl(p.compensado) : brl(0)}</b></span><span class="co-big">A pagar <b>${brl(p.total)}</b></span>${p.debitoRestante > 0 ? `<span class="muted">Débito que continua: ${brl(p.debitoRestante)}</span>` : ''}</div>
      <div class="grid2">
        <label class="field"><span>Número da nota fiscal <em class="opt">opcional</em></span><input type="text" id="coNF" maxlength="40"></label>
        <label class="field"><span>Observação <em class="opt">opcional</em></span><input type="text" id="coObs" maxlength="300" placeholder="Ex.: Pix enviado"></label>
      </div>
      <div class="mt"><button class="btn btn--primary" id="coPagar" ${p.total > 0 ? '' : 'disabled'}>Registrar pagamento de ${brl(p.total)}</button></div>
    </div>
    <div class="card">
      <h3>Lançamentos</h3>
      <div class="table-wrap"><table class="table"><thead><tr><th>Data</th><th>Lançamento</th><th>Situação</th><th class="num">Valor</th><th class="num">Pago</th><th class="num">Em aberto</th><th>Pagar até</th></tr></thead><tbody>
        ${c.lancamentos.length ? c.lancamentos.map(l => `<tr><td>${dBR(l.data) || '<span class="muted">em andamento</span>'}</td><td>${esc(rotuloLanc(l))}${l.vendaInterna ? ' <span class="st">interna</span>' : ''}</td><td>${esc(SITU_CO[l.situacao] || '')}</td>
          <td class="num ${l.valor < 0 ? 'neg' : ''}">${brl(l.valor)}</td><td class="num">${l.pago ? brl(l.pago) : ''}</td><td class="num ${l.aberto < 0 ? 'neg' : ''}">${l.aberto ? brl(l.aberto) : ''}</td><td>${l.situacao === 'paga' || l.situacao === 'prevista' ? '' : dBR(l.dataPagamento)}</td></tr>`).join('') : '<tr><td colspan="7" class="muted">Nenhum lançamento ainda.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="card__head"><div><h3>Extrato</h3><p class="muted">Lançamentos e pagamentos em ordem de data, com o saldo depois de cada linha. É o mesmo extrato que o vendedor vê, mais a observação dos pagamentos.</p></div>
        <div class="acts"><button class="btn btn--ghost btn--sm" id="coExCsv">Baixar CSV</button><button class="btn btn--ghost btn--sm" id="coExPdf">Imprimir ou PDF</button></div></div>
      <div class="ex-per">
        <div class="seg" id="coExAtalho"><button data-p="tudo">Tudo</button><button data-p="mes">Este mês</button><button data-p="ant">Mês passado</button><button data-p="ano">Este ano</button></div>
        <label class="field"><span>De</span><input type="date" id="coExDe" value="${esc(co.exDe || '')}"></label>
        <label class="field"><span>Até</span><input type="date" id="coExAte" value="${esc(co.exAte || '')}"></label>
      </div>
      <div class="cu-sum" id="coExSum"></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Data</th><th>Descrição</th><th class="num">Valor</th><th class="num">Saldo</th><th>Pagar até</th></tr></thead><tbody id="coExBody"></tbody></table></div>
    </div>
    <div class="card">
      <h3>Ajustes manuais</h3>
      <p class="muted">Crédito (valor positivo) ou desconto (valor negativo) na conta do vendedor. Entra no pagamento seguindo o calendário, pela data de hoje.</p>
      <div class="co-aj">
        <label class="field"><span>Valor</span><div class="affix affix--pre"><em>R$</em><input type="text" inputmode="decimal" id="coAjValor" placeholder="-50,00 ou 120,00"></div></label>
        <label class="field"><span>Motivo</span><input type="text" id="coAjMotivo" maxlength="300"></label>
        <button class="btn btn--ghost" id="coAjAdd">Lançar ajuste</button>
      </div>
      ${d.ajustes.length ? `<div class="table-wrap mt"><table class="table"><thead><tr><th>Data</th><th>Motivo</th><th class="num">Valor</th><th class="c-act"></th></tr></thead><tbody>
        ${d.ajustes.map(a => `<tr><td>${dBR(a.data)}</td><td>${esc(a.motivo)}</td><td class="num ${a.valor < 0 ? 'neg' : ''}">${brl(a.valor)}</td><td><div class="acts"><button class="icon-btn icon-btn--del" data-aj-del="${esc(a.id)}" title="Excluir ajuste">✕</button></div></td></tr>`).join('')}
      </tbody></table></div>` : ''}
    </div>
    <div class="card">
      <h3>Pagamentos registrados</h3>
      ${d.pagamentos.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Data</th><th>Nota fiscal</th><th class="num">Pago</th><th class="num">Débito descontado</th><th>Observação</th><th>Registrado em</th><th class="c-act"></th></tr></thead><tbody>
        ${d.pagamentos.map(pg => `<tr><td>${dBR(pg.data)}</td><td>${esc(pg.nf || '')}</td><td class="num"><b>${brl(pg.total)}</b></td><td class="num">${pg.compensado ? brl(pg.compensado) : ''}</td><td>${esc(pg.obs || '')}</td><td>${fmtData(pg.em)}</td>
          <td>${ultimo && pg.id === ultimo.id ? `<button class="btn btn--sm btn--danger-ghost" data-pg-del="${esc(pg.id)}">Desfazer</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div><p class="hint">Só o último pagamento pode ser desfeito.</p>` : '<p class="muted">Nenhum pagamento registrado ainda.</p>'}
    </div>`;
}
$('#coDet').addEventListener('change', e => {
  if (e.target.id === 'coData' && e.target.value) abrirComissoes(co.det.vendedor.id, e.target.value);
  if (e.target.id === 'coExDe' || e.target.id === 'coExAte') { co.exDe = $('#coExDe').value; co.exAte = $('#coExAte').value; loadExtratoAdm(); }
});
$('#coDet').addEventListener('click', async e => {
  const d = co.det; if (!d) return;
  const vid = d.vendedor.id;
  if (e.target.closest('[data-co-back]')) return fecharComissoes();
  const at = e.target.closest('#coExAtalho [data-p]');
  if (at) { const p = periodo(at.dataset.p); co.exDe = p.de; co.exAte = p.ate; $('#coExDe').value = p.de; $('#coExAte').value = p.ate; return loadExtratoAdm(); }
  if (e.target.closest('#coExCsv') && co.ex) return baixarCSV(`extrato-${d.vendedor.nome.replace(/[^\p{L}\d]+/gu, '-').toLowerCase()}-${hojeArquivo()}.csv`, extratoCSV(co.ex));
  if (e.target.closest('#coExPdf') && co.ex) { if (!imprimir({ titulo: 'Extrato de comissões', subtitulo: `${d.vendedor.nome} · ${periodoTxt(co.ex)}`, html: extratoHtml(co.ex) })) toast('O navegador bloqueou a janela. Libere pop-ups para este site.', 'err'); return; }
  if (e.target.closest('#coPagar')) {
    const p = d.proposta;
    const ok = await modal({ title: 'Registrar pagamento?', html: `<p>${esc(d.vendedor.nome)} recebe <b>${brl(p.total)}</b> no pagamento de ${dBR(p.data)}.${p.compensado ? ` Já descontado ${brl(p.compensado)} de débito.` : ''}</p><p class="help">Registre depois de fazer a transferência. Dá para desfazer o último pagamento.</p>`, ok: 'Registrar' });
    if (!ok) return;
    const r = await api('/api/admin/comercial?r=pagamentos', { method: 'POST', body: { vendedorId: vid, data: p.data, nf: $('#coNF').value.trim(), obs: $('#coObs').value.trim() } });
    if (!r.ok) return toast(r.data.error || 'Não foi possível registrar.', 'err');
    toast('Pagamento registrado.', 'ok');
    return abrirComissoes(vid);
  }
  if (e.target.closest('#coAjAdd')) {
    const valor = dinheiro($('#coAjValor').value), motivo = $('#coAjMotivo').value.trim();
    if (!Number.isFinite(valor) || !valor) return toast('Informe um valor diferente de zero.', 'err');
    if (motivo.length < 3) return toast('Explique o motivo do ajuste.', 'err');
    const r = await api('/api/admin/comercial?r=ajustes', { method: 'POST', body: { vendedorId: vid, valor, motivo } });
    if (!r.ok) return toast(r.data.error || 'Não foi possível lançar.', 'err');
    toast('Ajuste lançado.', 'ok');
    return abrirComissoes(vid, $('#coData').value);
  }
  const aj = e.target.closest('[data-aj-del]'), pg = e.target.closest('[data-pg-del]');
  if (aj) {
    if (!(await modal({ title: 'Excluir o ajuste?', html: '<p>O valor sai da conta do vendedor.</p>', ok: 'Excluir', danger: true }))) return;
    const r = await api(`/api/admin/comercial?r=ajustes&vendedor=${encodeURIComponent(vid)}&id=${encodeURIComponent(aj.dataset.ajDel)}`, { method: 'DELETE' });
    if (!r.ok) return toast(r.data.error || 'Não foi possível excluir.', 'err');
    toast('Ajuste excluído.');
    return abrirComissoes(vid, $('#coData').value);
  }
  if (pg) {
    if (!(await modal({ title: 'Desfazer o último pagamento?', html: '<p>Os lançamentos desse pagamento voltam a ficar em aberto. Use só se o pagamento foi registrado por engano.</p>', ok: 'Desfazer', danger: true }))) return;
    const r = await api(`/api/admin/comercial?r=pagamentos&vendedor=${encodeURIComponent(vid)}&id=${encodeURIComponent(pg.dataset.pgDel)}`, { method: 'DELETE' });
    if (!r.ok) return toast(r.data.error || 'Não foi possível desfazer.', 'err');
    toast('Pagamento desfeito.');
    return abrirComissoes(vid);
  }
});

/* =========================================================
   COMERCIAL · custos e comissões (tabela privada)
   ========================================================= */
const cu = { data: null, itens: {}, baseJSON: '', q: '', f: 'ativos' };
const cuDirty = () => !!cu.data && JSON.stringify(cu.itens) !== cu.baseJSON;
function cuSet(data) {
  cu.data = data;
  cu.itens = clone(data.custos.itens || {});
  // garante uma entrada por produto, com o fornecedor sugerido
  for (const p of data.produtos) if (!cu.itens[p.codigo]) cu.itens[p.codigo] = { fornecedor: null, faixas: {}, comissaoPct: null, descontoMaxPct: null, bloqueado: false };
  cu.baseJSON = JSON.stringify(cu.itens);
  renderCustos();
}
async function loadCustos() {
  if (cuDirty()) return renderCustos();
  $('#cuBody').innerHTML = '<tr><td colspan="9" class="muted">Carregando…</td></tr>';
  const r = await api('/api/admin/comercial?r=custos');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { $('#cuBody').innerHTML = `<tr><td colspan="9" class="err">${esc(r.data.error || 'Erro ao carregar.')}</td></tr>`; return; }
  cuSet(r.data);
}
const cuNum = v => (v === '' || v == null ? null : toNumber(v));
const moneyIn = v => (v == null || v === '' ? '' : String(v).replace('.', ','));
function cuFiltro(p) {
  const q = cu.q.trim().toLowerCase();
  if (q && ![p.codigo, p.titulo].join(' ').toLowerCase().includes(q)) return false;
  if (cu.f === 'todos') return true;
  if (!p.ativo) return false;
  if (cu.f === 'prejuizo') return p.faixas.some(f => f.prejuizo);
  if (cu.f === 'baixa') return p.faixas.some(f => f.disponivel && f.comissaoPct === cu.data.params.comissaoMargemBaixaPct);
  if (cu.f === 'semcusto') return p.faixas.some(f => f.motivo === 'sem_custo');
  return true;
}
function renderCustos() {
  if (!cu.data) return;
  const { produtos, fornecedores, params } = cu.data;
  const ativos = produtos.filter(p => p.ativo);
  const cont = k => ativos.filter(p => p.faixas.some(k)).length;
  $('#cuSum').innerHTML = `<span><b>${ativos.length}</b> fórmulas ativas</span>
    <span class="neg"><b>${cont(f => f.prejuizo)}</b> com prejuízo em alguma faixa</span>
    <span><b>${cont(f => f.disponivel && f.comissaoPct === params.comissaoMargemBaixaPct)}</b> com comissão de ${pct(params.comissaoMargemBaixaPct)}</span>
    <span><b>${cont(f => f.motivo === 'sem_custo')}</b> com faixa sem custo</span>
    ${cuDirty() ? '<span class="pill pill--ended">Alterações não salvas</span>' : ''}`;
  const rows = produtos.filter(cuFiltro);
  const ligada = !!(cu.data.planilha && cu.data.planilha.ligada);
  const trava = ligada ? 'disabled title="Vem da planilha do Google"' : '';
  $('#cuImport').disabled = ligada;
  $('#cuImport').title = ligada ? 'Com a planilha do Google ligada, os custos vêm dela.' : '';
  renderPlanilha();
  $('#cuEmpty').hidden = rows.length > 0;
  $('#cuBody').innerHTML = rows.map(p => {
    const it = cu.itens[p.codigo];
    const forn = it.fornecedor || p.fornecedorSugerido;
    const fsel = Object.entries(fornecedores).map(([k, n]) => `<option value="${k}" ${k === forn ? 'selected' : ''}>${esc(n)}</option>`).join('');
    const head = `<tr class="cu-prod${p.ativo ? '' : ' is-off'}" data-cod="${esc(p.codigo)}"><td colspan="9"><div class="cu-prod__in">
      <div class="cu-prod__t"><b>${esc(p.codigo)}</b> ${esc(p.titulo)} ${p.ativo ? '' : '<span class="pill pill--off">inativo</span>'}${p.fornecedorCatalogo ? ` <small class="muted">· catálogo: ${esc(p.fornecedorCatalogo)}</small>` : ''}</div>
      <label class="mini">Fornecedor <select data-cu="fornecedor" ${trava}>${fsel}</select></label>
      <label class="mini">Comissão fixa <span class="affix affix--sm"><input data-cu="comissaoPct" inputmode="decimal" placeholder="auto" value="${moneyIn(it.comissaoPct)}"><em>%</em></span></label>
      <label class="mini">Desconto máx. <span class="affix affix--sm"><input data-cu="descontoMaxPct" inputmode="decimal" placeholder="auto" value="${moneyIn(it.descontoMaxPct)}"><em>%</em></span></label>
      <label class="mini"><input type="checkbox" data-cu="bloqueado" ${it.bloqueado ? 'checked' : ''}> Esconder do vendedor</label>
    </div></td></tr>`;
    const faixas = p.faixas.map(f => {
      const custo = it.faixas ? it.faixas[f.q] : undefined;
      const ok = f.disponivel || f.custoBase > 0;
      const cls = f.prejuizo ? 'is-loss' : (ok && f.comissaoPct === params.comissaoMargemBaixaPct ? 'is-low' : (!ok ? 'is-missing' : ''));
      return `<tr class="cu-row ${cls}" data-cod="${esc(p.codigo)}" data-q="${f.q}">
        <td>${fmtInt(f.q)} un.</td><td class="num">${f.preco ? brl(f.preco) : ''}</td>
        <td class="num"><span class="affix affix--sm affix--pre"><em>R$</em><input data-cu="custo" inputmode="decimal" value="${moneyIn(custo)}" placeholder="sem custo" ${trava}></span></td>
        ${ok ? `<td class="num">${brl(f.custoUnit)}</td><td class="num">${pct(f.margemAntesPct)}</td>
        <td class="num">${pct(f.comissaoPct)} <small class="muted">${brl(f.comissao)}</small></td>
        <td class="num ${f.liquido < 0 ? 'neg' : ''}">${brl(f.liquido)}</td><td class="num ${f.margemLiquidaPct < 0 ? 'neg' : ''}">${pct(f.margemLiquidaPct)}</td><td class="num">${pct(f.descontoAutoPct)}</td>`
        : '<td colspan="6" class="muted">Indisponível para o vendedor até ter custo</td>'}</tr>`;
    }).join('');
    return head + faixas;
  }).join('');
  $('#cuSave').disabled = !cuDirty();
}
/* ---------- planilha do Google ---------- */
const fmtDH = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const resumoTxt = r => `${r.alteradas} faixa${r.alteradas === 1 ? '' : 's'} alterada${r.alteradas === 1 ? '' : 's'}, ${r.novas} nova${r.novas === 1 ? '' : 's'}, ${r.removidas} removida${r.removidas === 1 ? '' : 's'}`;
function renderPlanilha() {
  const pl = cu.data && cu.data.planilha; if (!pl) return;
  const u = pl.ultima;
  const ultima = !u ? (pl.ligada ? '<p class="muted">Ainda não sincronizada.</p>' : '')
    : u.resultado === 'ok' ? `<p class="muted">Última sincronização: <b>${esc(fmtDH(u.em))}</b> (${u.origem === 'automatica' ? 'automática' : 'manual'}). ${u.resumo ? esc(resumoTxt(u.resumo)) + '.' : ''}</p>`
    : `<div class="banner banner--${u.resultado === 'bloqueada' ? 'warn' : 'error'}">Sincronização ${u.origem === 'automatica' ? 'automática' : 'manual'} de ${esc(fmtDH(u.em))}: ${esc(u.erro || 'erro')}</div>`;
  $('#plBody').innerHTML = `
    ${pl.googleConfigurado
      ? `<p class="pl-mail">Compartilhe a planilha com este e-mail, como <b>Leitor</b>: <code id="plMail">${esc(pl.email)}</code> <button class="btn btn--ghost btn--sm" type="button" id="plCopy">Copiar</button></p>`
      : '<div class="banner banner--warn">Falta a chave da conta de serviço do Google. Cadastre <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> nas variáveis de ambiente da Vercel e faça um novo deploy.</div>'}
    <div class="pl-form">
      <label class="field"><span>Link da planilha</span><input type="text" id="plUrl" placeholder="https://docs.google.com/spreadsheets/d/…" value="${esc(pl.url || '')}" maxlength="500"></label>
      <label class="chk-inline"><input type="checkbox" id="plAuto" ${pl.auto ? 'checked' : ''}> Sincronizar sozinho todo dia, por volta das 6h</label>
      <div class="acts">
        <button class="btn btn--primary" type="button" id="plSalvar">${pl.ligada ? 'Salvar' : 'Ligar planilha'}</button>
        ${pl.ligada ? '<button class="btn btn--primary" type="button" id="plSync">Sincronizar agora</button><button class="btn btn--ghost" type="button" id="plOff">Desligar</button>' : ''}
      </div>
    </div>
    ${ultima}`;
}
$('#plBody').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'plCopy') { navigator.clipboard.writeText($('#plMail').textContent).then(() => toast('E-mail copiado.', 'ok'), () => toast('Não consegui copiar.', 'err')); return; }
  if (b.id === 'plSalvar' || b.id === 'plOff') {
    if (cuDirty()) return toast('Salve ou descarte as alterações de custo antes.', 'err');
    const off = b.id === 'plOff';
    if (off && !await modal({ title: 'Desligar a planilha?', html: '<p>Os custos atuais ficam como estão e voltam a ser editáveis aqui. A sincronização automática para.</p>', ok: 'Desligar' })) return;
    const url = off ? '' : $('#plUrl').value.trim();
    if (!off && !url) return toast('Cole o link da planilha.', 'err');
    b.disabled = true;
    const r = await api('/api/admin/comercial?r=planilha', { method: 'PUT', body: { url, auto: $('#plAuto').checked } });
    b.disabled = false;
    if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
    cu.data.planilha = r.data; renderCustos();
    if (off) return toast('Planilha desligada.', 'ok');
    toast('Planilha ligada. Lendo…', 'ok');
    return sincronizarPlanilha();
  }
  if (b.id === 'plSync') sincronizarPlanilha();
});
$('#plBody').addEventListener('change', async e => {
  if (e.target.id !== 'plAuto' || !cu.data.planilha.ligada) return;
  const r = await api('/api/admin/comercial?r=planilha', { method: 'PUT', body: { url: cu.data.planilha.url, auto: e.target.checked } });
  if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
  cu.data.planilha = r.data; toast(r.data.auto ? 'Sincronização automática ligada.' : 'Sincronização automática desligada.', 'ok');
});
async function sincronizarPlanilha() {
  if (cuDirty()) return toast('Salve ou descarte as alterações de custo antes.', 'err');
  const btn = $('#plSync'); if (btn) { btn.disabled = true; btn.textContent = 'Lendo a planilha…'; }
  const r = await api('/api/admin/comercial?r=sincronizar', { method: 'POST', body: { aplicar: false } });
  if (btn) { btn.disabled = false; btn.textContent = 'Sincronizar agora'; }
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) { await loadPlanilhaInfo(); return toast(r.data.error || 'Erro ao ler a planilha.', 'err'); }
  const d = r.data, rs = d.resumo, nomeF = k => (cu.data.fornecedores[k] || k);
  const val = v => (v == null ? '<span class="muted">sem custo</span>' : brl(v));
  const linhas = d.mudancas.map(m => m.fornecedor
    ? `<tr><td><b>${esc(m.codigo)}</b></td><td>fornecedor</td><td class="num">${esc(nomeF(m.fornecedor.antes))}</td><td class="num"><b>${esc(nomeF(m.fornecedor.depois))}</b></td></tr>`
    : `<tr><td><b>${esc(m.codigo)}</b></td><td>${fmtInt(m.quantidade)} un.</td><td class="num">${val(m.antes)}</td><td class="num"><b>${val(m.depois)}</b></td></tr>`).join('');
  const nada = !d.mudancas.length;
  const ok = await modal({
    title: nada ? 'Nada mudou' : 'Aplicar custos da planilha?', ok: nada ? 'Ok' : 'Aplicar', cancel: nada ? null : 'Cancelar',
    html: `<p class="muted">${esc(d.titulo)} · aba ${esc(d.aba)} · ${rs.linhas} linha${rs.linhas === 1 ? '' : 's'} válida${rs.linhas === 1 ? '' : 's'}</p>
      ${nada ? '<p>Os custos do painel já estão iguais aos da planilha.</p>' : `<p><b>${esc(resumoTxt(rs))}</b>${rs.fornecedores ? `, ${rs.fornecedores} troca${rs.fornecedores > 1 ? 's' : ''} de fornecedor` : ''}.</p>
      <div class="table-wrap pl-diff"><table class="table"><thead><tr><th>Código</th><th>Faixa</th><th class="num">Antes</th><th class="num">Depois</th></tr></thead><tbody>${linhas}</tbody></table></div>
      ${d.mudancas.length >= 300 ? '<p class="muted">Mostrando as primeiras 300 mudanças.</p>' : ''}`}
      ${d.totalErros ? `<div class="banner banner--warn">${d.totalErros} linha${d.totalErros > 1 ? 's' : ''} da planilha ${d.totalErros > 1 ? 'foram ignoradas' : 'foi ignorada'}: ${d.erros.slice(0, 5).map(x => `linha ${x.linha} (${esc(x.erro)})`).join('; ')}${d.totalErros > 5 ? '…' : ''}</div>` : ''}
      ${rs.removidas ? '<p class="muted">Faixa removida fica indisponível para o vendedor até ter custo de novo.</p>' : ''}`,
  });
  if (nada) { await aplicarPlanilha(true); return; }
  if (!ok) return;
  await aplicarPlanilha(false);
}
async function aplicarPlanilha(silencioso) {
  const r = await api('/api/admin/comercial?r=sincronizar', { method: 'POST', body: { aplicar: true } });
  if (!r.ok) { await loadPlanilhaInfo(); return toast(r.data.error || 'Erro ao sincronizar.', 'err'); }
  if (r.data.produtos) cuSet(r.data);
  if (!silencioso) toast(`Custos atualizados: ${resumoTxt(r.data.resumo)}.`, 'ok');
}
async function loadPlanilhaInfo() {
  const r = await api('/api/admin/comercial?r=planilha');
  if (r.ok && cu.data) { cu.data.planilha = r.data; renderPlanilha(); }
}
$('#cuQ').addEventListener('input', e => { cu.q = e.target.value; renderCustos(); });
$('#cuF').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  cu.f = b.dataset.v; $$('#cuF button').forEach(x => x.classList.toggle('is-active', x === b)); renderCustos();
});
$('#cuBody').addEventListener('change', e => {
  const el = e.target.closest('[data-cu]'); if (!el) return;
  const tr = el.closest('tr'), cod = tr.dataset.cod, it = cu.itens[cod];
  const k = el.dataset.cu;
  if (k === 'custo') { const v = cuNum(el.value); it.faixas = { ...(it.faixas || {}) }; if (v > 0) it.faixas[tr.dataset.q] = v; else delete it.faixas[tr.dataset.q]; }
  else if (k === 'fornecedor') it.fornecedor = el.value;
  else if (k === 'bloqueado') it.bloqueado = el.checked;
  else { const v = cuNum(el.value); it[k] = Number.isFinite(v) ? v : null; }
  $('#cuSave').disabled = !cuDirty();
  $('#cuSum .pill') || renderCustosSumOnly();
});
function renderCustosSumOnly() { const s = $('#cuSum'); if (cuDirty() && !s.querySelector('.pill')) s.insertAdjacentHTML('beforeend', '<span class="pill pill--ended">Alterações não salvas</span>'); }
$('#cuSave').addEventListener('click', async () => {
  const btn = $('#cuSave'); btn.disabled = true; btn.textContent = 'Salvando…';
  // fornecedor vazio = segue o sugerido; grava o que está na tela
  const itens = {};
  for (const p of cu.data.produtos) { const it = cu.itens[p.codigo]; itens[p.codigo] = { ...it, fornecedor: it.fornecedor || p.fornecedorSugerido }; }
  const r = await api('/api/admin/comercial?r=custos', { method: 'PUT', body: { itens } });
  btn.textContent = 'Salvar e recalcular';
  if (!r.ok) { btn.disabled = false; return toast(r.data.error || 'Erro ao salvar.', 'err'); }
  cuSet(r.data);
  toast('Custos salvos. Comissões e descontos recalculados.', 'ok');
});
$('#cuExport').addEventListener('click', () => {
  if (!cu.data) return;
  const linhas = ['codigo;fornecedor;quantidade;custo'];
  for (const p of cu.data.produtos) { const it = cu.itens[p.codigo]; for (const [q, c] of Object.entries(it.faixas || {})) linhas.push(`${p.codigo};${it.fornecedor || p.fornecedorSugerido};${q};${String(c).replace('.', ',')}`); }
  const blob = new Blob([linhas.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `capsbr-custos-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
/* ---------- leitura de planilha no navegador (sem bibliotecas) ---------- */
const isZip = buf => buf.byteLength > 4 && new DataView(buf).getUint32(0, true) === 0x04034b50;
function textoDoArquivo(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
function linhasDoCsv(txt) {
  const primeira = txt.split(/\r?\n/).find(l => l.trim()) || '';
  const conta = ch => primeira.split(ch).length;
  const sep = conta(';') > 1 ? ';' : conta('\t') > 1 ? '\t' : ',';
  const out = []; let row = [], cel = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { cel += '"'; i++; } else q = false; } else cel += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cel); cel = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && txt[i + 1] === '\n') i++; row.push(cel); out.push(row); row = []; cel = ''; }
    else cel += ch;
  }
  if (cel || row.length) { row.push(cel); out.push(row); }
  return out;
}
async function linhasDoXlsx(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let fim = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { fim = i; break; }
  if (fim < 0) throw new Error('zip');
  const arqs = {}; let p = dv.getUint32(fim + 16, true);
  for (let k = dv.getUint16(fim + 10, true); k > 0; k--) {
    const nl = dv.getUint16(p + 28, true);
    arqs[new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl))] = { metodo: dv.getUint16(p + 10, true), tam: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) };
    p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  const ler = async nome => {
    const f = arqs[nome]; if (!f) return null;
    const ini = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
    const dados = u8.subarray(ini, ini + f.tam);
    if (f.metodo === 0) return new TextDecoder().decode(dados);
    return new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const xml = t => new DOMParser().parseFromString(t, 'application/xml');
  // primeira aba, na ordem do arquivo
  let alvo = 'xl/worksheets/sheet1.xml';
  const wb = await ler('xl/workbook.xml'), rels = await ler('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const sh = xml(wb).getElementsByTagName('sheet')[0];
    const rid = sh && (sh.getAttribute('r:id') || [...sh.attributes].find(a => a.name.endsWith(':id'))?.value);
    const rel = [...xml(rels).getElementsByTagName('Relationship')].find(r => r.getAttribute('Id') === rid);
    if (rel) { const t = rel.getAttribute('Target').replace(/^\//, ''); alvo = t.startsWith('xl/') ? t : 'xl/' + t; }
  }
  const ssTxt = await ler('xl/sharedStrings.xml');
  const ss = ssTxt ? [...xml(ssTxt).getElementsByTagName('si')].map(si => [...si.getElementsByTagName('t')].map(t => t.textContent).join('')) : [];
  const sheet = await ler(alvo); if (!sheet) throw new Error('aba');
  const col = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  return [...xml(sheet).getElementsByTagName('row')].map(r => {
    const linha = [];
    [...r.getElementsByTagName('c')].forEach((c, i) => {
      const t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0], idx = c.getAttribute('r') ? col(c.getAttribute('r')) : i;
      let val = '';
      if (t === 's') val = v ? ss[Number(v.textContent)] || '' : '';
      else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map(x => x.textContent).join('');
      else if (v) val = t === 'str' || t === 'b' || t === 'e' ? v.textContent : String(Math.round(Number(v.textContent) * 10000) / 10000).replace('.', ',');
      linha[idx] = val;
    });
    return Array.from(linha, x => x ?? '');
  });
}
$('#cuImport').addEventListener('click', async () => {
  if (cuDirty()) return toast('Salve ou recarregue as alterações antes de importar.', 'err');
  const pend = modal({
    title: 'Importar custos', ok: 'Importar',
    html: `<p class="muted">Anexe a planilha ou cole as linhas. Colunas, nesta ordem: <b>código, fornecedor, quantidade, custo</b> (uma linha por faixa). Fornecedor: CapsExpress, Alphafitus, Haga7 ou Outro. Custo sem o acréscimo da CapsExpress (o sistema soma).</p>
      <div class="cu-file"><label class="btn btn--ghost btn--sm">Anexar planilha (.xlsx ou .csv)<input type="file" id="cuFile" accept=".xlsx,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label><small class="muted" id="cuFileInfo">Dica: o botão "Baixar CSV" gera a planilha no formato certo para você editar.</small></div>
      <label class="field"><span>Linhas</span><textarea id="cuCsv" rows="10" placeholder="C-001;CapsExpress;500;10,00"></textarea></label>
      <label class="chk-inline"><input type="checkbox" id="cuSubst"> Substituir a tabela inteira (sem marcar, só atualiza as linhas enviadas)</label>`,
  });
  $('#cuFile').addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const info = $('#cuFileInfo');
    if (file.size > 5_000_000) { info.textContent = 'Arquivo grande demais (máximo 5 MB).'; return; }
    info.textContent = 'Lendo…';
    try {
      const buf = await file.arrayBuffer();
      const linhas = /\.xlsx$/i.test(file.name) || isZip(buf) ? await linhasDoXlsx(buf) : linhasDoCsv(textoDoArquivo(buf));
      const uteis = linhas.filter(l => l.some(c => String(c).trim()));
      const dados = uteis.filter(l => !/^c[oó]digo/i.test(String(l[0] || '').trim())).length;
      $('#cuCsv').value = uteis.map(l => l.slice(0, 4).map(c => String(c).replace(/;/g, ' ').trim()).join(';')).join('\n');
      info.textContent = `${file.name}: ${dados} linha${dados === 1 ? '' : 's'} de custo encontrada${dados === 1 ? '' : 's'}. Confira abaixo e clique em Importar.`;
    } catch (err) {
      info.textContent = 'Não consegui ler esse arquivo. Salve como .xlsx ou .csv e tente de novo.';
    }
  });
  const ok = await pend;
  if (!ok) return;
  const r = await api('/api/admin/comercial?r=importar', { method: 'POST', body: { csv: $('#cuCsv').value, substituir: $('#cuSubst').checked } });
  if (!r.ok) return toast(r.data.error || 'Erro ao importar.', 'err');
  cuSet(r.data);
  toast(`${r.data.importadas} linhas importadas${r.data.erros.length ? `, ${r.data.erros.length} com erro (linha ${r.data.erros.map(e => e.linha).slice(0, 5).join(', ')})` : ''}.`, r.data.erros.length ? 'err' : 'ok');
});

/* =========================================================
   COMERCIAL · parâmetros
   ========================================================= */
const par = { data: null };
const PAR_CAMPOS = ['impostoPct', 'rotuloAbsorvido', 'rotuloAbsorvidoMinQtd', 'margemMinimaPct', 'tetoDescontoPct', 'margemBaixaLimitePct', 'comissaoMargemBaixaPct', 'bonusPp', 'bonusMetaMensal'];
const pg = { data: null };
async function loadPagamentosCfg() {
  const r = await api('/api/admin/comercial?r=cobranca-cfg');
  if (!r.ok) return;
  pg.data = r.data; renderPagamentosCfg();
}
function renderPagamentosCfg() {
  const d = pg.data, c = d.cfg, f = $('#pgForm');
  f.elements.handle.value = c.handle || '';
  f.elements.sinalPct.value = moneyIn(c.sinalPct);
  f.elements.pixChave.value = c.pix.chave || '';
  f.elements.pixNome.value = c.pix.nome || '';
  f.elements.pixCidade.value = c.pix.cidade || '';
  f.elements.quitarAntesDeFaturar.checked = !!c.quitarAntesDeFaturar;
  $('#pgAviso').innerHTML = (d.configurado ? '' : '<p class="banner banner--warn">Falta a variável PAGAMENTOS_SECRET (32 caracteres ou mais) na Vercel. Sem ela, ninguém consegue gerar cobranças.</p>')
    + (d.apiKey ? '' : '<p class="banner banner--warn">Falta a variável INFINITEPAY_API_KEY na Vercel. Sem ela, o link InfinitePay fica bloqueado, porque só com a chave dá para travar o repasse das taxas ao cliente. O Pix direto continua funcionando.</p>');
  $('#pgStatus').innerHTML = `Segredo dos pagamentos: <b>${d.configurado ? 'configurado' : 'faltando'}</b> · Chave da API da InfinitePay: <b>${d.apiKey ? 'configurada' : 'faltando (obrigatória para o link)'}</b> · Avisos de pagamento chegam em <b>${esc(d.site)}/api/pagamento</b>`;
}
$('#pgForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = { handle: f.elements.handle.value, sinalPct: f.elements.sinalPct.value, quitarAntesDeFaturar: f.elements.quitarAntesDeFaturar.checked, pix: { chave: f.elements.pixChave.value, nome: f.elements.pixNome.value, cidade: f.elements.pixCidade.value } };
  const btn = $('#pgSave'); btn.disabled = true;
  const r = await api('/api/admin/comercial?r=cobranca-cfg', { method: 'PUT', body });
  btn.disabled = false;
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
  pg.data = r.data; renderPagamentosCfg();
  toast('Pagamentos salvos.', 'ok');
});
let tinyCard = null, pesosCard = null;
async function loadParametros() {
  loadPagamentosCfg();
  const sessaoExpirou = r => { if (r.status === 401) { showLogin('Sua sessão expirou. Entre de novo.'); return true; } return false; };
  if (!pesosCard) pesosCard = montarPesos({ mount: $('#pesosCard'), api, toast, sessaoExpirou });
  if (!tinyCard) tinyCard = montarTiny({ mount: $('#tinyCard'), api, toast, sessaoExpirou, onMudou: () => pesosCard.carregar() });
  tinyCard.carregar(); pesosCard.carregar();
  const r = await api('/api/admin/comercial?r=parametros');
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Erro ao carregar parâmetros.', 'err');
  par.data = r.data; renderParametros();
}
function renderParametros() {
  const { params, fornecedores } = par.data, f = $('#parForm');
  for (const k of PAR_CAMPOS) f.elements[k].value = moneyIn(params[k]);
  $('#parForn').innerHTML = Object.entries(fornecedores).map(([k, nome]) => { const c = params.fornecedores[k]; return `<tr data-f="${k}"><td><b>${esc(nome)}</b></td>
    <td class="num"><span class="affix affix--sm"><input data-pf="acrescimoPct" inputmode="decimal" value="${moneyIn(c.acrescimoPct)}"><em>%</em></span></td>
    <td class="num"><span class="affix affix--sm"><input data-pf="comissaoPct" inputmode="decimal" value="${moneyIn(c.comissaoPct)}"><em>%</em></span></td>
    <td><label class="switch-row mini-switch"><input type="checkbox" data-pf="absorveRotulo" ${c.absorveRotulo ? 'checked' : ''}><span class="switch"></span></label></td>
    <td><label class="switch-row mini-switch"><input type="checkbox" data-pf="descontoPermitido" ${c.descontoPermitido ? 'checked' : ''}><span class="switch"></span></label></td></tr>`; }).join('');
}
$('#parForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, params = { fornecedores: {} };
  for (const k of PAR_CAMPOS) params[k] = toNumber(f.elements[k].value);
  for (const tr of $$('#parForn tr')) {
    const c = {};
    for (const el of $$('[data-pf]', tr)) c[el.dataset.pf] = el.type === 'checkbox' ? el.checked : toNumber(el.value);
    params.fornecedores[tr.dataset.f] = c;
  }
  const btn = $('#parSave'); btn.disabled = true;
  const r = await api('/api/admin/comercial?r=parametros', { method: 'PUT', body: { params } });
  btn.disabled = false;
  if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
  par.data = r.data; renderParametros();
  cu.data = null; cu.baseJSON = ''; // força recálculo da aba de custos
  toast('Parâmetros salvos. Valores fora da faixa voltaram ao padrão.', 'ok');
});

/* =========================================================
   EQUIPE · encerramento do vendedor e extrato final
   ========================================================= */
const enc = { s: null };
async function abrirEncerramento(vid) {
  const r = await api(`/api/admin/comercial?r=encerramento&vendedor=${encodeURIComponent(vid)}`);
  if (r.status === 401) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return toast(r.data.error || 'Erro ao abrir.', 'err');
  enc.s = r.data;
  renderEncerramento();
  $('#encDet').hidden = false;
  $('#encDet').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function aPagarPorData(conta) {
  const m = new Map();
  for (const l of conta.lancamentos) if (l.aberto > 0) m.set(l.dataPagamento, (m.get(l.dataPagamento) || 0) + l.aberto);
  return [...m].sort((a, b) => a[0].localeCompare(b[0]));
}
function renderEncerramento() {
  const s = enc.s, c = s.conta, t = c.totais, e = s.encerramento;
  const prev = s.vendasAndamento.reduce((x, v) => x + v.comissao, 0);
  const cards = `<div class="co-cards">
      <div><span>Já pago</span><b>${brl(t.paga)}</b></div>
      <div><span>A pagar</span><b>${brl(t.liberada)}</b><small>Liberado, segue o calendário.</small></div>
      <div><span>Débito</span><b class="${t.debito ? 'neg' : ''}">${brl(t.debito)}</b><small>${t.debito ? 'Fica registrado para acerto.' : 'Nenhum.'}</small></div>
      <div><span>Vendas em andamento</span><b>${s.vendasAndamento.length}</b><small>Comissão prevista ${brl(prev)}.</small></div>
    </div>`;
  if (!e) {
    $('#encDet').innerHTML = `<div class="card">
      <div class="card__head"><div><h3>Encerrar ${esc(s.vendedor.nome)}</h3><p class="muted">Corta o acesso na hora, guarda a data de saída e a regra das vendas em andamento, e gera o extrato final para assinatura. O vendedor não é apagado e dá para desfazer.</p></div><button class="icon-btn" data-enc-x title="Fechar">✕</button></div>
      ${cards}
      <div class="enc-form mt">
        <label class="field"><span>Data de saída</span><input type="date" id="encData" value="${esc(s.hoje)}" max="${esc(s.hoje)}"></label>
        <div class="field"><span>Vendas em andamento</span>
          <div class="enc-regra">
            <label><input type="radio" name="encRegra" value="mantem" checked><span><b>Continuam gerando comissão (recomendado)</b><small>${esc(s.regras.mantem)}</small></span></label>
            <label><input type="radio" name="encRegra" value="sem_comissao"><span><b>Sem comissão depois da saída</b><small>${esc(s.regras.sem_comissao)} Use só se o contrato prever.</small></span></label>
          </div></div>
        <label class="field"><span>Propostas (${s.propostas})</span><select id="encPara" ${s.propostas ? '' : 'disabled'}><option value="">Ficam paradas com ele</option>${s.outros.map(o => `<option value="${esc(o.id)}">Passar para ${esc(o.nome)}</option>`).join('')}</select></label>
        <p class="hint">As vendas continuam com quem vendeu, para a comissão ficar correta.${s.rascunhos ? ` ${s.rascunhos} ${s.rascunhos === 1 ? 'rascunho de venda fica parado' : 'rascunhos de venda ficam parados'}.` : ''} O bônus do mês é apurado normalmente no fechamento.</p>
      </div>
      <div class="mt"><button class="btn btn--danger" id="encOk">Encerrar vendedor</button></div>
    </div>`;
    return;
  }
  const agenda = aPagarPorData(c);
  $('#encDet').innerHTML = `<div class="card">
    <div class="card__head"><div><h3>${esc(s.vendedor.nome)}: encerrado</h3><p class="muted">Saída em <b>${dBR(e.data)}</b>, registrada em ${fmtData(e.em)}. ${esc(s.regras[e.regra] || '')}${e.propostasPara ? ` ${e.propostasPara.quantidade} ${e.propostasPara.quantidade === 1 ? 'proposta passou' : 'propostas passaram'} para ${esc(e.propostasPara.nome)}.` : ''}</p></div><button class="icon-btn" data-enc-x title="Fechar">✕</button></div>
    ${cards}
    ${agenda.length ? `<p class="hint">Pagamentos a fazer: ${agenda.map(([d, v]) => `${dBR(d)} <b>${brl(v)}</b>`).join(' · ')}${t.debito ? `. Débitos são descontados nesses pagamentos.` : ''}</p>` : ''}
    <div class="acts mt"><button class="btn btn--primary" id="encPdf">Extrato final (imprimir ou PDF)</button><button class="btn btn--ghost" id="encCsv">Baixar extrato CSV</button><button class="btn btn--danger-ghost" id="encDesfazer">Desfazer encerramento</button></div>
    <p class="hint">Desfazer apaga a data de saída e a regra. O acesso continua cortado até você reativar o vendedor na lista acima.</p>
  </div>`;
}
function extratoFinalHtml(s) {
  const c = s.conta, t = c.totais, e = s.encerramento, agenda = aPagarPorData(c);
  const html = x => esc(x);
  return `<table><tbody>
      <tr><td>Vendedor</td><td><b>${html(s.vendedor.nome)}</b>${s.vendedor.email ? ` · ${html(s.vendedor.email)}` : ''}</td></tr>
      ${s.vendedor.criadoEm ? `<tr><td>Cadastro</td><td>${html(dBR(fmtDataISO(s.vendedor.criadoEm)))}</td></tr>` : ''}
      <tr><td>Data de saída</td><td><b>${html(dBR(e.data))}</b></td></tr>
      <tr><td>Vendas em andamento</td><td>${html(s.regras[e.regra] || '')}</td></tr>
      ${e.propostasPara ? `<tr><td>Propostas</td><td>${e.propostasPara.quantidade} ${e.propostasPara.quantidade === 1 ? 'proposta transferida' : 'propostas transferidas'} para ${html(e.propostasPara.nome)}</td></tr>` : ''}
    </tbody></table>
    <h2>Resumo</h2>
    <div class="cards">
      <div><span>Já pago</span><b>${brl(t.paga)}</b></div>
      <div><span>A pagar</span><b>${brl(t.liberada)}</b></div>
      <div><span>Débito a acertar</span><b class="${t.debito ? 'neg' : ''}">${brl(t.debito)}</b></div>
      <div><span>Saldo</span><b>${brl(t.liberada - t.debito)}</b></div>
    </div>
    ${agenda.length ? `<h2>Pagamentos a fazer</h2><table><thead><tr><th>Até</th><th class="num">Valor</th></tr></thead><tbody>${agenda.map(([d, v]) => `<tr><td>${html(dBR(d))}</td><td class="num">${brl(v)}</td></tr>`).join('')}</tbody></table>${t.debito ? '<p class="nota">O débito é descontado desses pagamentos. O que sobrar fica para acerto entre as partes.</p>' : ''}` : ''}
    ${!agenda.length && t.debito ? '<p class="nota">O débito acima fica para acerto entre as partes.</p>' : ''}
    ${s.vendasAndamento.length ? `<h2>Vendas em andamento</h2><p class="nota">${e.regra === 'mantem' ? 'A comissão destas vendas é paga no calendário normal quando cada venda for quitada. Se alguma for cancelada ou devolvida, não há comissão.' : 'Pela regra combinada, estas vendas não geram comissão.'}</p>
      <table><thead><tr><th>Cliente</th><th>Situação</th><th class="num">Comissão prevista</th></tr></thead><tbody>${s.vendasAndamento.map(v => `<tr><td>${html(v.cliente)}</td><td>${html(VSTN[v.status] || v.status)}</td><td class="num">${e.regra === 'mantem' ? brl(v.comissao) : 'sem comissão'}</td></tr>`).join('')}</tbody></table>` : ''}
    <h2>Extrato completo</h2>
    ${extratoHtml(s.extrato, { previstas: false })}
    <div class="ass"><div>CapsBR</div><div>${html(s.vendedor.nome)}</div></div>`;
}
$('#encDet').addEventListener('click', async ev => {
  const s = enc.s; if (!s) return;
  if (ev.target.closest('[data-enc-x]')) { $('#encDet').hidden = true; enc.s = null; return; }
  const vid = s.vendedor.id;
  if (ev.target.closest('#encOk')) {
    const data = $('#encData').value, regra = (document.querySelector('input[name="encRegra"]:checked') || {}).value, para = $('#encPara').value;
    if (!data) return toast('Informe a data de saída.', 'err');
    const destino = s.outros.find(o => o.id === para);
    const ok = await modal({
      title: `Encerrar ${s.vendedor.nome}?`, danger: true, ok: 'Encerrar',
      html: `<ul><li>O acesso é cortado agora, inclusive em sessões abertas.</li><li>Saída em <b>${esc(dBR(data))}</b>.</li><li>${esc(s.regras[regra])}</li>${destino ? `<li>${s.propostas} ${s.propostas === 1 ? 'proposta passa' : 'propostas passam'} para ${esc(destino.nome)}.</li>` : ''}</ul>`,
    });
    if (!ok) return;
    const r = await api('/api/admin/comercial?r=encerrar', { method: 'POST', body: { vendedorId: vid, data, regra, transferirPara: para || null } });
    if (!r.ok) return toast(r.data.error || 'Não foi possível encerrar.', 'err');
    enc.s = r.data; renderEncerramento(); loadEquipe();
    return toast('Vendedor encerrado. Gere o extrato final para assinatura.', 'ok');
  }
  if (ev.target.closest('#encPdf')) {
    if (!imprimir({ titulo: 'Extrato final de comissões', subtitulo: `${s.vendedor.nome} · saída em ${dBR(s.encerramento.data)}`, html: extratoFinalHtml(s) })) toast('O navegador bloqueou a janela. Libere pop-ups para este site.', 'err');
    return;
  }
  if (ev.target.closest('#encCsv')) return baixarCSV(`extrato-final-${hojeArquivo()}.csv`, extratoCSV(s.extrato));
  if (ev.target.closest('#encDesfazer')) {
    if (!(await modal({ title: 'Desfazer o encerramento?', html: '<p>A data de saída e a regra são apagadas. Propostas transferidas continuam com quem recebeu. O acesso só volta se você reativar o vendedor.</p>', ok: 'Desfazer' }))) return;
    const r = await api(`/api/admin/comercial?r=encerrar&vendedor=${encodeURIComponent(vid)}`, { method: 'DELETE' });
    if (!r.ok) return toast(r.data.error || 'Não foi possível desfazer.', 'err');
    enc.s = r.data; renderEncerramento();
    toast('Encerramento desfeito.');
  }
});
