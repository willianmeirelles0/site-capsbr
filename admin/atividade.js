/* =========================================================
   CapsBR · sininho de atividade (Admin e área do vendedor)
   - aviso quando o cliente abre a proposta ou o pagamento, e pagamentos
     confirmados. O Admin vê tudo; o vendedor só os clientes dele.
   - Também marca este navegador como "interno": as páginas públicas
     (proposta e pagamento) não contam aberturas feitas por quem é da CapsBR.
   ========================================================= */

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** este navegador é de alguém da CapsBR: aberturas daqui não contam */
export function marcarInterno() { try { localStorage.setItem('capsbr_interno', '1'); } catch { } }

/** "há 5 min", "ontem às 14:02", "12/01 às 09:30" */
export function quando(iso, agora = Date.now()) {
  const t = Date.parse(iso); if (!t) return '';
  const s = Math.max(0, (agora - t) / 1000);
  if (s < 60) return 'há instantes';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  const d = new Date(t), hoje = new Date(agora);
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === hoje.toDateString()) return s < 3 * 3600 ? `há ${Math.floor(s / 3600)} h` : `hoje às ${hm}`;
  const ontem = new Date(agora - 864e5);
  if (d.toDateString() === ontem.toDateString()) return `ontem às ${hm}`;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hm}`;
}

/** a contagem de aberturas começou com esta versão: antes disso, "ainda não abriu" não dá para afirmar */
export const RASTREIO_DESDE = '2026-12-22T12:00:00.000Z';
export const rastreada = iso => !!iso && iso >= RASTREIO_DESDE;

/** texto curto da abertura para listas ("Aberta 3x · última há 2 h") */
export function textoAbertura(ab, { nome = 'Aberta' } = {}) {
  if (!ab || !ab.total) return '';
  return `${nome} ${ab.total}x · ${ab.total > 1 ? 'última ' : ''}${quando(ab.ultima)}`;
}

const IC = {
  'proposta.aberta': '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10z"/><circle cx="10" cy="10" r="2.6"/></svg>',
  'pagamento.aberto': '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4.5" width="16" height="11" rx="2"/><path d="M2 8.5h16M5.5 12.5h3"/></svg>',
  'pagamento.confirmado': '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.5"/><path d="M6.6 10.2l2.3 2.3 4.6-4.8"/></svg>',
};
const BELL = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8a5 5 0 0 1 10 0c0 4.5 1.8 5.8 1.8 5.8H3.2S5 12.5 5 8z"/><path d="M8.3 16.6a1.9 1.9 0 0 0 3.4 0"/></svg>';

/** frase do item (o nome do cliente vai em negrito) */
export function fraseItem(it) {
  const quem = it.cliente ? `<b>${esc(it.cliente)}</b>` : '<b>Cliente</b>';
  const vez = it.vez > 1 ? ` <span class="atv__vez">${it.vez}ª vez</span>` : '';
  if (it.tipo === 'proposta.aberta') return `${quem} abriu a proposta${vez}`;
  const oque = it.descricao ? `${esc(it.descricao.charAt(0).toLowerCase() + it.descricao.slice(1))}${it.valor ? `, ${brl(it.valor)}` : ''}` : 'o pagamento';
  if (it.tipo === 'pagamento.aberto') return `${quem} abriu o pagamento: ${oque}${vez}`;
  return `${quem} pagou: ${oque}`;
}

export const itemHTML = it => `<button type="button" class="atv__it${it.naoLido ? ' is-new' : ''}${it.existe === false ? ' is-gone' : ''}" data-atv="${esc(it.id)}">
    <span class="atv__ic atv__ic--${it.tipo.replace('.', '-')}">${IC[it.tipo] || ''}</span>
    <span class="atv__tx">${fraseItem(it)}<small>${esc(quando(it.em))}</small></span>
  </button>`;

/**
 * Monta o sininho.
 * mount: elemento onde entra o botão; api(path, opts) → { ok, status, data };
 * rota: '/api/admin/comercial' ou '/api/vendedor/app'; onItem(item): abrir o que o aviso fala;
 * onFeed(feed): opcional, recebe o feed a cada atualização (para o painel do vendedor).
 */
export function montarSino({ mount, api, rota, onItem, onFeed, intervalo = 60000 }) {
  marcarInterno();
  const box = document.createElement('div');
  box.className = 'atv';
  box.innerHTML = `<button type="button" class="atv__btn" aria-label="Atividade dos clientes" aria-haspopup="true" aria-expanded="false">${BELL}<b class="atv__n" hidden></b></button>
    <div class="atv__panel" hidden role="dialog" aria-label="Atividade">
      <div class="atv__head"><b>Atividade dos clientes</b><button type="button" class="atv__all">Marcar como lido</button></div>
      <div class="atv__list"><p class="atv__empty">Carregando…</p></div>
      <p class="atv__foot">Aparece aqui quando o cliente abre a proposta ou o link de pagamento, e quando o pagamento é confirmado.</p>
    </div>`;
  mount.prepend(box);
  const btn = box.querySelector('.atv__btn'), panel = box.querySelector('.atv__panel'), list = box.querySelector('.atv__list'), n = box.querySelector('.atv__n');
  let feed = { itens: [], naoLidas: 0 }, timer = 0;

  const pinta = () => {
    n.hidden = !feed.naoLidas; n.textContent = feed.naoLidas > 9 ? '9+' : String(feed.naoLidas);
    btn.classList.toggle('has-new', feed.naoLidas > 0);
    list.innerHTML = feed.itens.length ? feed.itens.map(itemHTML).join('') : '<p class="atv__empty">Nenhuma atividade ainda.</p>';
  };
  const carregar = async () => {
    const r = await api(`${rota}?r=atividade`).catch(() => null);
    if (!r || !r.ok) return;
    feed = r.data; pinta();
    if (onFeed) onFeed(feed);
  };
  const marcarLido = async () => {
    if (!feed.naoLidas || !feed.itens.length) return;
    const ate = feed.itens[0].em;
    await api(`${rota}?r=atividade-lida`, { method: 'POST', body: { ate } }).catch(() => null);
    feed = { ...feed, naoLidas: 0, itens: feed.itens.map(i => ({ ...i, naoLido: false })) };
    n.hidden = true; btn.classList.remove('has-new');
    if (onFeed) onFeed(feed);
  };
  const abrir = v => {
    panel.hidden = !v; btn.setAttribute('aria-expanded', String(v));
    if (v) { pinta(); setTimeout(marcarLido, 1500); }
  };
  btn.addEventListener('click', e => { e.stopPropagation(); abrir(panel.hidden); });
  box.querySelector('.atv__all').addEventListener('click', () => { marcarLido().then(pinta); });
  document.addEventListener('click', e => { if (!panel.hidden && !box.contains(e.target)) abrir(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) abrir(false); });
  list.addEventListener('click', e => {
    const b = e.target.closest('[data-atv]'); if (!b) return;
    const it = feed.itens.find(x => x.id === b.dataset.atv);
    if (it && it.existe !== false) { abrir(false); onItem(it); }
  });
  const ciclo = () => { clearTimeout(timer); timer = setTimeout(async () => { if (!document.hidden) await carregar(); ciclo(); }, intervalo); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) carregar(); });
  carregar(); ciclo();
  return { recarregar: carregar, get feed() { return feed; } };
}
