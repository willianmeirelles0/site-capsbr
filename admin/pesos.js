/* CapsBR · Admin · pesos para a nota fiscal (Parâmetros, abaixo do Tiny)
   Por unidade, em gramas. Bruto = líquido + embalagem vazia. Os pesos ficam só no
   painel e vão para o cadastro do produto no Tiny, que soma pela quantidade na nota. */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const espera = ms => new Promise(r => setTimeout(r, ms));
const ROTA = '/api/admin/comercial?r=tiny-pesos';
const gIn = n => (n === null || n === undefined || n === '' ? '' : String(n).replace('.', ','));
const gNum = s => { const t = String(s ?? '').trim(); if (!t) return null; const n = Number(t.replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const gFmt = n => (n === null || n === undefined ? '' : `${String(Math.round(n * 10) / 10).replace('.', ',')} g`);
const TINY = {
  ok: '<span class="pill pill--on">Enviado</span>',
  desatualizado: '<span class="pill pill--ended">Mudou, reenviar</span>',
  nao: '<span class="pill pill--off">Não enviado</span>',
};
const novoId = () => `emb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** lê "C-002  30,5" / "C-002;30" / "C002\t1,2 kg" (uma fórmula por linha) */
export function lerColagem(texto) {
  const out = {}, ruins = [];
  for (const linha of String(texto || '').split(/\r?\n/)) {
    const l = linha.trim(); if (!l) continue;
    const m = l.match(/^([A-Za-z])\s*-?\s*(\d{1,4})\s*[\t;|,\s]\s*([\d]+(?:[.,]\d+)?)\s*(kg|g)?\b/i);
    if (!m) { ruins.push(l.slice(0, 30)); continue; }
    const cod = `${m[1].toUpperCase()}-${m[2].padStart(3, '0')}`;
    let n = Number(m[3].replace(',', '.'));
    if (m[4] && m[4].toLowerCase() === 'kg') n *= 1000;
    out[cod] = Math.round(n * 10) / 10;
  }
  return { valores: out, ruins };
}

export function montarPesos({ mount, api, toast, sessaoExpirou }) {
  const st = { d: null, conectado: false, emb: [], prod: {}, sujo: false, filtro: '', q: '', rodando: false, colar: false, log: [] };
  const $ = sel => mount.querySelector(sel);

  async function carregar() {
    const [r, s] = await Promise.all([api(ROTA), api('/api/admin/comercial?r=tiny')]);
    if (sessaoExpirou(r)) return;
    if (!r.ok) { mount.innerHTML = `<div class="card__head"><div><h3>Pesos para a nota fiscal</h3><p class="err">${esc(r.data.error || 'Erro ao carregar.')}</p></div></div>`; return; }
    st.conectado = !!(s.ok && s.data.conectado);
    aplicar(r.data); render();
  }
  function aplicar(d) {
    st.d = d; st.sujo = false;
    st.emb = d.embalagens.map(e => ({ id: e.id, nome: e.nome, pesoG: e.pesoG }));
    st.prod = Object.fromEntries(d.itens.map(i => [i.codigo, { liquidoG: i.liquidoG, embalagem: i.embalagem }]));
  }
  const brutoDe = cod => { const p = st.prod[cod]; const e = p && st.emb.find(x => x.id === p.embalagem); return p && p.liquidoG > 0 && e && e.pesoG > 0 ? p.liquidoG + e.pesoG : null; };
  const situacao = i => {
    const p = st.prod[i.codigo], orig = st.d.itens.find(x => x.codigo === i.codigo);
    const mudou = p.liquidoG !== orig.liquidoG || p.embalagem !== orig.embalagem || brutoDe(i.codigo) !== orig.brutoG;
    return mudou && i.tiny === 'ok' ? 'desatualizado' : i.tiny;
  };
  const prontos = () => st.d.itens.filter(i => i.noTiny && brutoDe(i.codigo) && situacao(i) !== 'ok');
  const usos = id => Object.values(st.prod).filter(p => p.embalagem === id).length;

  function render() {
    const itens = st.d.itens;
    const falta = itens.filter(i => !brutoDe(i.codigo)).length;
    mount.innerHTML = `
      <div class="card__head">
        <div><h3>Pesos para a nota fiscal</h3><p class="muted">Por unidade, em gramas. O peso bruto é o líquido mais a embalagem vazia (pote ou frasco, tampa, lacre e rótulo). Os pesos ficam só no painel e vão para o cadastro do produto no Tiny, que soma pela quantidade na nota.</p></div>
      </div>
      <h4 class="vsub">Embalagens</h4>
      <p class="muted">Pese uma embalagem vazia de cada tipo, já com tampa e rótulo. Fórmulas com a mesma embalagem podem usar a mesma linha: troque a embalagem na tabela de fórmulas e apague as linhas que sobrarem.</p>
      <div class="table-wrap"><table class="table pes-emb"><thead><tr><th>Embalagem</th><th class="num">Peso vazia</th><th class="num">Fórmulas</th><th class="c-act"></th></tr></thead><tbody>
        ${st.emb.map(e => `<tr data-emb="${esc(e.id)}"><td><input type="text" data-en="nome" maxlength="50" value="${esc(e.nome)}" aria-label="Nome da embalagem"></td>
          <td class="num"><span class="affix affix--sm"><input data-en="pesoG" inputmode="decimal" value="${esc(gIn(e.pesoG))}" placeholder="0" aria-label="Peso da embalagem vazia"><em>g</em></span></td>
          <td class="num">${usos(e.id)}</td>
          <td class="c-act"><button type="button" class="btn btn--sm btn--ghost" data-p="del-emb" title="Apagar embalagem">Apagar</button></td></tr>`).join('')}
      </tbody></table></div>
      <div class="acts mt"><button type="button" class="btn btn--ghost btn--sm" data-p="nova-emb">+ Nova embalagem</button></div>

      <h4 class="vsub mt">Fórmulas</h4>
      <div class="pes-bar">
        <div class="seg" role="tablist">${[['', 'Todas'], ['falta', `Faltam pesos (${falta})`], ['enviar', `Para enviar (${prontos().length})`]].map(([v, l]) => `<button type="button" data-pf="${v}" class="${st.filtro === v ? 'is-active' : ''}">${l}</button>`).join('')}</div>
        <input type="search" id="pesQ" placeholder="Buscar código ou nome" value="${esc(st.q)}" aria-label="Buscar fórmula">
        <button type="button" class="btn btn--ghost btn--sm" data-p="colar">Colar da planilha</button>
        <button type="button" class="btn btn--ghost btn--sm" data-p="tamanho" title="Pós e sachês: o peso líquido é o próprio tamanho em gramas">Preencher pelo tamanho</button>
      </div>
      <div id="pesColar" ${st.colar ? '' : 'hidden'} class="pes-colar mt">
        <label class="field"><span>Cole duas colunas da planilha: código e peso líquido em gramas (uma fórmula por linha)</span><textarea id="pesTxt" rows="5" placeholder="C-002	30,5&#10;C-004	32&#10;S-002	300"></textarea></label>
        <div class="acts"><button type="button" class="btn btn--primary btn--sm" data-p="aplicar-colagem">Aplicar</button><span class="hint" id="pesColarMsg"></span></div>
      </div>
      <div class="table-wrap mt"><table class="table pes-tab"><thead><tr><th>Código</th><th>Fórmula</th><th class="num">Peso líquido</th><th>Embalagem</th><th class="num">Peso bruto</th><th>No Tiny</th></tr></thead><tbody id="pesBody"></tbody></table></div>
      <p class="empty" id="pesVazio" hidden>Nenhuma fórmula neste filtro.</p>
      ${st.log.length ? `<ul class="tiny-log">${st.log.slice(-8).map(l => `<li class="${l.ok ? '' : 'err'}">${esc(l.txt)}</li>`).join('')}</ul>` : ''}
      <div class="acts mt pes-acts">
        <button type="button" class="btn btn--primary" data-p="salvar" ${st.rodando ? 'disabled' : ''}>Salvar pesos</button>
        <button type="button" class="btn btn--ghost" data-p="enviar" ${st.rodando || !st.conectado || !prontos().length ? 'disabled' : ''}>Enviar ao Tiny (${prontos().length})</button>
        <span class="hint" id="pesProg">${!st.conectado ? 'Conecte o Tiny acima para enviar.' : st.sujo ? 'Há mudanças não salvas.' : ''}</span>
      </div>`;
    renderLinhas();
  }

  function renderLinhas() {
    const q = st.q.trim().toLowerCase();
    const lista = st.d.itens.filter(i => {
      if (st.filtro === 'falta' && brutoDe(i.codigo)) return false;
      if (st.filtro === 'enviar' && !(i.noTiny && brutoDe(i.codigo) && situacao(i) !== 'ok')) return false;
      return !q || i.codigo.toLowerCase().includes(q) || i.descricao.toLowerCase().includes(q);
    });
    const opts = sel => `<option value="">(sem embalagem)</option>${st.emb.map(e => `<option value="${esc(e.id)}" ${sel === e.id ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}`;
    $('#pesBody').innerHTML = lista.map(i => {
      const p = st.prod[i.codigo], b = brutoDe(i.codigo);
      return `<tr data-cod="${esc(i.codigo)}"><td><b>${esc(i.codigo)}</b></td><td class="pes-nome">${esc(i.descricao)}</td>
        <td class="num"><span class="affix affix--sm"><input data-pn="liquidoG" inputmode="decimal" value="${esc(gIn(p.liquidoG))}" placeholder="${i.sugeridoG ? esc(gIn(i.sugeridoG)) : ''}" aria-label="Peso líquido de ${esc(i.codigo)}"><em>g</em></span></td>
        <td><select data-pn="embalagem" aria-label="Embalagem de ${esc(i.codigo)}">${opts(p.embalagem)}</select></td>
        <td class="num" data-bruto>${b ? gFmt(b) : '<span class="muted">falta</span>'}</td>
        <td>${i.noTiny ? (TINY[situacao(i)] || '') : '<span class="pill pill--off">Não cadastrado</span>'}</td></tr>`;
    }).join('');
    $('#pesVazio').hidden = lista.length > 0;
  }

  function marcarSujo() {
    st.sujo = true;
    const h = $('#pesProg'); if (h && !st.rodando) h.textContent = 'Há mudanças não salvas.';
  }
  function atualizarContadores() {
    const env = mount.querySelector('[data-p="enviar"]'); if (env) { env.textContent = `Enviar ao Tiny (${prontos().length})`; env.disabled = st.rodando || !st.conectado || !prontos().length; }
  }

  mount.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'pesQ') { st.q = t.value; renderLinhas(); return; }
    const emb = t.closest('[data-emb]');
    if (emb && t.dataset.en) {
      const x = st.emb.find(y => y.id === emb.dataset.emb); if (!x) return;
      x[t.dataset.en] = t.dataset.en === 'pesoG' ? gNum(t.value) : t.value;
      marcarSujo();
      if (t.dataset.en === 'pesoG') for (const tr of mount.querySelectorAll('#pesBody tr')) { const b = brutoDe(tr.dataset.cod); tr.querySelector('[data-bruto]').innerHTML = b ? gFmt(b) : '<span class="muted">falta</span>'; }
      atualizarContadores(); return;
    }
    const tr = t.closest('#pesBody tr[data-cod]');
    if (tr && t.dataset.pn === 'liquidoG') {
      st.prod[tr.dataset.cod].liquidoG = gNum(t.value);
      const b = brutoDe(tr.dataset.cod); tr.querySelector('[data-bruto]').innerHTML = b ? gFmt(b) : '<span class="muted">falta</span>';
      marcarSujo(); atualizarContadores();
    }
  });
  mount.addEventListener('change', e => {
    const t = e.target, tr = t.closest('#pesBody tr[data-cod]');
    if (tr && t.dataset.pn === 'embalagem') {
      st.prod[tr.dataset.cod].embalagem = t.value;
      marcarSujo();
      // atualiza a contagem de fórmulas por embalagem
      for (const row of mount.querySelectorAll('[data-emb]')) row.children[2].textContent = usos(row.dataset.emb);
      const b = brutoDe(tr.dataset.cod); tr.querySelector('[data-bruto]').innerHTML = b ? gFmt(b) : '<span class="muted">falta</span>';
      atualizarContadores();
    }
  });

  async function salvar({ silencioso = false } = {}) {
    for (const e of st.emb) {
      if (!String(e.nome || '').trim()) { toast('Toda embalagem precisa de um nome.', 'err'); return false; }
      if (Number.isNaN(e.pesoG) || (e.pesoG !== null && e.pesoG <= 0)) { toast(`Peso inválido na embalagem "${e.nome}".`, 'err'); return false; }
    }
    for (const [c, p] of Object.entries(st.prod)) if (Number.isNaN(p.liquidoG) || (p.liquidoG !== null && p.liquidoG <= 0)) { toast(`Peso líquido inválido em ${c}.`, 'err'); return false; }
    const r = await api(ROTA, { method: 'PUT', body: { embalagens: st.emb, produtos: st.prod } });
    if (sessaoExpirou(r)) return false;
    if (!r.ok) { toast(r.data.error || 'Erro ao salvar.', 'err'); return false; }
    aplicar(r.data); render();
    if (!silencioso) toast('Pesos salvos.', 'ok');
    return true;
  }

  async function enviar() {
    if (st.sujo && !(await salvar({ silencioso: true }))) return;
    const fila = prontos().map(i => i.codigo), total = fila.length;
    if (!total) return;
    if (!confirm(`Enviar os pesos de ${total} ${total === 1 ? 'fórmula' : 'fórmulas'} ao Tiny? O nome e as outras informações do produto no Tiny não mudam.`)) return;
    st.rodando = true; render();
    let feitos = 0, erros = 0;
    const prog = t => { const el = $('#pesProg'); if (el) el.textContent = t; };
    prog(`0 de ${total}…`);
    while (fila.length) {
      const lote = fila.splice(0, st.d.lote || 5);
      const r = await api(ROTA, { method: 'POST', body: { codigos: lote } });
      if (sessaoExpirou(r)) { st.rodando = false; return; }
      if (!r.ok) { toast(r.data.error || 'Erro ao enviar.', 'err'); break; }
      const res = r.data.resultados || [];
      if (!res.length) break;
      let pausa = 0;
      for (const x of res) {
        if (x.ok) { feitos++; st.log.push({ ok: true, txt: `${x.codigo}: líquido ${gFmt(x.liquidoG)}, bruto ${gFmt(x.brutoG)}` }); }
        else if (/Limite de chamadas/.test(x.erro || '')) pausa = (Number((x.erro.match(/(\d+) segundos/) || [])[1]) || 60) + 2;
        else { erros++; st.log.push({ ok: false, txt: `${x.codigo}: ${x.erro}` }); if (/Reconectar/.test(x.erro || '')) fila.length = 0; }
      }
      const tentados = new Set(res.filter(x => x.ok || !/Limite de chamadas/.test(x.erro || '')).map(x => x.codigo));
      fila.unshift(...lote.filter(c => !tentados.has(c)));
      prog(`${feitos + erros} de ${total}${erros ? `, ${erros} com erro` : ''}…`);
      if (pausa) { prog(`Limite do Tiny: aguardando ${pausa} s para continuar…`); await espera(pausa * 1000); }
    }
    st.rodando = false;
    toast(erros ? `${feitos} enviados, ${erros} com erro.` : `Pesos de ${feitos} ${feitos === 1 ? 'fórmula enviados' : 'fórmulas enviados'} ao Tiny.`, erros ? 'err' : 'ok');
    const r = await api(ROTA); if (r.ok) aplicar(r.data);
    render();
  }

  mount.addEventListener('click', async e => {
    const f = e.target.closest('[data-pf]');
    if (f) { st.filtro = f.dataset.pf; for (const b of mount.querySelectorAll('[data-pf]')) b.classList.toggle('is-active', b === f); renderLinhas(); return; }
    const b = e.target.closest('[data-p]'); if (!b) return;
    const a = b.dataset.p;
    if (a === 'nova-emb') { st.emb.push({ id: novoId(), nome: 'Nova embalagem', pesoG: null }); st.sujo = true; render(); const ins = mount.querySelectorAll('[data-en="nome"]'); const last = ins[ins.length - 1]; if (last) { last.focus(); last.select(); } }
    else if (a === 'del-emb') {
      const id = b.closest('[data-emb]').dataset.emb, n = usos(id);
      if (n && !confirm(`${n} ${n === 1 ? 'fórmula usa' : 'fórmulas usam'} esta embalagem e ${n === 1 ? 'ficará' : 'ficarão'} sem embalagem. Apagar mesmo assim?`)) return;
      st.emb = st.emb.filter(x => x.id !== id);
      for (const p of Object.values(st.prod)) if (p.embalagem === id) p.embalagem = '';
      st.sujo = true; render();
    } else if (a === 'colar') { st.colar = !st.colar; $('#pesColar').hidden = !st.colar; if (st.colar) $('#pesTxt').focus(); }
    else if (a === 'aplicar-colagem') {
      const { valores, ruins } = lerColagem($('#pesTxt').value);
      let ok = 0; const fora = [];
      for (const [c, g] of Object.entries(valores)) { if (st.prod[c]) { st.prod[c].liquidoG = g; ok++; } else fora.push(c); }
      if (ok) { st.sujo = true; render(); st.colar = true; $('#pesColar').hidden = false; }
      const msg = [`${ok} ${ok === 1 ? 'peso aplicado' : 'pesos aplicados'}`];
      if (fora.length) msg.push(`fora do catálogo ativo: ${fora.slice(0, 6).join(', ')}${fora.length > 6 ? '…' : ''}`);
      if (ruins.length) msg.push(`${ruins.length} ${ruins.length === 1 ? 'linha não entendida' : 'linhas não entendidas'}`);
      $('#pesColarMsg').textContent = `${msg.join('; ')}. Confira e clique em Salvar pesos.`;
    } else if (a === 'tamanho') {
      let n = 0;
      for (const i of st.d.itens) if (i.sugeridoG && !(st.prod[i.codigo].liquidoG > 0)) { st.prod[i.codigo].liquidoG = i.sugeridoG; n++; }
      if (n) { st.sujo = true; render(); }
      toast(n ? `${n} pesos líquidos preenchidos pelo tamanho. Confira e salve.` : 'Nenhuma fórmula vazia com tamanho em gramas.', n ? 'ok' : '');
    } else if (a === 'salvar') salvar();
    else if (a === 'enviar') enviar();
  });

  return { carregar };
}
