/* CapsBR · Admin · Tiny ERP (Parâmetros)
   Ligação com o Tiny (OAuth), dados fiscais padrão e cadastro dos produtos em lote.
   Nenhum token chega ao navegador: o servidor guarda e renova. */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dh = iso => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const espera = ms => new Promise(r => setTimeout(r, ms));
const ROTA = '/api/admin/comercial';

export const ORIGENS = [
  [0, '0 · Nacional'],
  [1, '1 · Estrangeira, importação direta'],
  [2, '2 · Estrangeira, comprada no mercado interno'],
  [3, '3 · Nacional, mais de 40% importado'],
  [4, '4 · Nacional, processos produtivos básicos'],
  [5, '5 · Nacional, até 40% importado'],
  [6, '6 · Estrangeira, importação direta, sem similar'],
  [7, '7 · Estrangeira, mercado interno, sem similar'],
  [8, '8 · Nacional, mais de 70% importado'],
];
const SIT = {
  existe: '<span class="pill pill--on">No Tiny</span>',
  falta: '<span class="pill pill--ended">Falta cadastrar</span>',
  inativo: '<span class="pill pill--off">Inativo no Tiny</span>',
  excluido: '<span class="pill pill--off">Excluído no Tiny</span>',
};

/** monta o card; devolve { carregar } */
export function montarTiny({ mount, api, toast, sessaoExpirou, onMudou = () => {} }) {
  const st = { s: null, prev: null, marcados: new Set(), rodando: false, log: [], cfg: null, opcoes: null };
  const $ = sel => mount.querySelector(sel);

  async function carregar() {
    const r = await api(`${ROTA}?r=tiny`);
    if (sessaoExpirou(r)) return;
    if (!r.ok) { mount.innerHTML = `<div class="card__head"><div><h3>Tiny ERP</h3><p class="err">${esc(r.data.error || 'Erro ao carregar.')}</p></div></div>`; return; }
    st.s = r.data;
    // tudo antes de desenhar, para um redesenho não apagar o que o Admin já marcou
    const [c, o] = await Promise.all([api(`${ROTA}?r=tiny-vendas`), st.s.conectado && !st.opcoes ? api(`${ROTA}?r=tiny-opcoes`) : null]);
    st.cfg = c.ok ? c.data : null;
    if (o && o.ok) st.opcoes = o.data;
    render();
  }

  /* pedidos, notas e contas a receber (4B/4C) */
  function renderVendas() {
    const box = $('#tnVendas'); if (!box) return;
    const c = st.cfg;
    if (!c) { box.innerHTML = ''; return; }
    const o = st.opcoes || { formas: [], categorias: [] };
    const sel = (id, lista, atual, vazio) => `<select id="${id}"><option value="">${vazio}</option>${lista.map(x => `<option value="${x.id}" ${Number(atual) === Number(x.id) ? 'selected' : ''}>${esc(x.nome)}</option>`).join('')}</select>`;
    box.innerHTML = `
      <h4 class="vsub mt">Pedidos e notas</h4>
      <label class="switch-row mt"><input type="checkbox" id="tnPedAuto" ${c.pedidosAtivo ? 'checked' : ''}><span class="switch"></span><span><b>Enviar o pedido ao Tiny quando a venda chegar em Sinal pago</b><small>${c.pedidosAtivo && c.pedidosDesde ? `Ligado em ${esc(dh(c.pedidosDesde))}. Só as vendas com sinal pago depois disso vão sozinhas; as anteriores têm o botão "Enviar pedido ao Tiny" na venda (confira antes se já não foram lançadas à mão).` : 'Vai sem nota. A nota fiscal só sai quando o cliente pagar tudo, pelo botão "Gerar nota no Tiny" na venda.'}</small></span></label>
      <div class="tv-cfg grid">
        <label class="field"><span>Frete na nota</span><select id="tnFrete">
          <option value="diluido" ${c.frete !== 'destacado' ? 'selected' : ''}>Diluído no preço das unidades</option>
          <option value="destacado" ${c.frete === 'destacado' ? 'selected' : ''}>Destacado (campo frete da nota)</option></select></label>
        <label class="field"><span>Enviar a nota por e-mail ao cliente</span><select id="tnEmail"><option value="0" ${c.enviarEmail ? '' : 'selected'}>Não</option><option value="1" ${c.enviarEmail ? 'selected' : ''}>Sim, pelo Tiny</option></select></label>
      </div>
      <p class="hint">O preço por unidade na nota soma produto, rótulo, ANVISA e arte${c.frete !== 'destacado' ? ' e a parte do frete' : ''}, dividido pela quantidade. Os centavos do arredondamento entram como desconto ou outras despesas, para o total bater com a venda.</p>

      <h4 class="vsub mt">Contas a receber</h4>
      <label class="switch-row mt"><input type="checkbox" id="tnContas" ${c.contasAtivo ? 'checked' : ''}><span class="switch"></span><span><b>Lançar cada pagamento confirmado como conta a receber já recebida</b><small>${c.contasAtivo && c.contasDesde ? `Ligado em ${esc(dh(c.contasDesde))}. Pagamentos confirmados antes disso não vão sozinhos (botão "Lançar no Tiny" na venda).` : 'Sinal e saldo, pela InfinitePay ou Pix direto. Na primeira nota real, confira no Tiny se a nota não criou contas também (para não ficar em dobro).'}</small></span></label>
      <div class="tv-cfg grid">
        <label class="field"><span>Forma de recebimento: Pix</span>${sel('tnFPix', o.formas, c.formaPix, '(não informar)')}</label>
        <label class="field"><span>Forma de recebimento: cartão</span>${sel('tnFCartao', o.formas, c.formaCartao, '(não informar)')}</label>
        <label class="field"><span>Categoria</span>${sel('tnCat', o.categorias, c.categoria, '(não informar)')}</label>
      </div>
      ${st.s.conectado && !st.opcoes ? '<p class="hint">Não foi possível carregar as formas e categorias do Tiny. Recarregue a página para tentar de novo.</p>' : ''}
      <div class="acts mt"><button type="button" class="btn btn--ghost btn--sm" data-t="vendas" ${st.s.conectado ? '' : 'disabled'}>Salvar pedidos e contas</button></div>`;
  }

  function cabecalho(s) {
    if (!s.configurado) return `<div class="banner banner--warn">Faltam as variáveis <b>TINY_CLIENT_ID</b> e <b>TINY_CLIENT_SECRET</b> na Vercel (Production). Depois de salvar, faça um novo deploy.</div>`;
    if (s.conectado) {
      const nome = s.conta && (s.conta.fantasia || s.conta.razaoSocial);
      return `<div class="tiny-st tiny-st--ok"><span class="pill pill--on">Conectado</span><div><b>${esc(nome || 'Conta do Tiny')}</b>
        <small>Ligado em ${esc(dh(s.conectadoEm))}. A autorização se renova sozinha duas vezes por dia${s.renovadoEm ? ` (última: ${esc(dh(s.renovadoEm))})` : ''}.</small></div></div>
        ${s.erro ? `<p class="banner banner--warn mt">${esc(s.erro)}</p>` : ''}`;
    }
    return `<div class="tiny-st"><span class="pill pill--off">${s.expirou ? 'Autorização vencida' : 'Não conectado'}</span><div>
      <small>${s.expirou ? 'Ficou mais de um dia sem renovar. Clique em Reconectar e autorize de novo no Tiny.' : 'Clique em Conectar, entre no Tiny com o seu usuário e autorize o aplicativo.'}</small></div></div>
      ${s.erro ? `<p class="banner banner--warn mt">${esc(s.erro)}</p>` : ''}`;
  }

  function render() {
    const s = st.s, f = s.fiscal;
    mount.innerHTML = `
      <div class="card__head">
        <div><h3>Tiny ERP</h3><p class="muted">Cadastro dos produtos, pedidos e notas fiscais no Tiny. Custos e fornecedores nunca vão para lá.</p></div>
        <div class="acts">
          ${s.configurado && !s.conectado ? `<button type="button" class="btn btn--primary" data-t="conectar">${s.expirou ? 'Reconectar' : 'Conectar ao Tiny'}</button>` : ''}
          ${s.conectado ? '<button type="button" class="btn btn--ghost" data-t="testar">Testar conexão</button><button type="button" class="btn btn--ghost" data-t="conectar">Reconectar</button><button type="button" class="btn btn--danger-ghost" data-t="desconectar">Desconectar</button>' : ''}
        </div>
      </div>
      ${cabecalho(s)}
      <p class="hint">Endereço de retorno cadastrado no aplicativo do Tiny: <code>${esc(s.redirectUri)}</code></p>

      <h4 class="vsub mt">Dados fiscais dos produtos</h4>
      <p class="muted">Usados ao cadastrar os produtos no Tiny. Confira com o seu contador.</p>
      <div class="grid3">
        <label class="field"><span>NCM</span><input type="text" id="tnNcm" inputmode="numeric" maxlength="10" value="${esc(f.ncm)}"></label>
        <label class="field"><span>Origem da mercadoria</span><select id="tnOrigem">${ORIGENS.map(([v, l]) => `<option value="${v}" ${Number(f.origem) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="field"><span>Unidade</span><input type="text" id="tnUn" maxlength="6" value="${esc(f.unidade)}"></label>
      </div>
      <div class="acts mt"><button type="button" class="btn btn--ghost btn--sm" data-t="fiscal">Salvar dados fiscais</button></div>

      <h4 class="vsub mt">Produtos no Tiny</h4>
      <p class="muted">Compara o catálogo com o Tiny pelo código (C-002, L-005...). Cada produto entra com o código, o nome com o tamanho, a unidade, o NCM, a origem e o preço por unidade da menor faixa. Produtos que já existem no Tiny não são criados de novo. Preço abaixo de R$ 1 fica desmarcado para você conferir.</p>
      <div class="acts"><button type="button" class="btn btn--ghost" data-t="comparar" ${s.conectado ? '' : 'disabled'}>Comparar com o Tiny</button></div>
      <div id="tnProd"></div>
      <div id="tnVendas"></div>`;
    if (st.prev) renderPrevia();
    renderVendas();
  }

  function renderPrevia() {
    const p = st.prev, box = $('#tnProd');
    const faltam = p.itens.filter(i => i.situacao === 'falta');
    const no = p.itens.filter(i => i.situacao === 'existe').length;
    box.innerHTML = `
      <div class="tiny-sum mt"><span><b>${p.itens.length}</b> fórmulas ativas no catálogo</span><span><b>${no}</b> já no Tiny</span><span><b>${faltam.length}</b> faltam</span></div>
      ${faltam.length ? `<div class="acts mt">
        <button type="button" class="btn btn--ghost btn--sm" data-t="um" ${st.rodando ? 'disabled' : ''}>Cadastrar 1 para testar</button>
        <button type="button" class="btn btn--primary btn--sm" data-t="todos" ${st.rodando || !st.marcados.size ? 'disabled' : ''}>Cadastrar ${st.marcados.size} ${st.marcados.size === 1 ? 'selecionado' : 'selecionados'}</button>
        <span class="hint" id="tnProg"></span>
      </div>` : '<p class="banner banner--info mt">Todos os produtos ativos do catálogo já estão no Tiny.</p>'}
      ${st.log.length ? `<ul class="tiny-log">${st.log.slice(-8).map(l => `<li class="${l.ok ? '' : 'err'}">${esc(l.txt)}</li>`).join('')}</ul>` : ''}
      <div class="table-wrap mt"><table class="table"><thead><tr><th class="c-chk"><input type="checkbox" id="tnTodos" ${faltam.length && faltam.every(i => st.marcados.has(i.codigo)) ? 'checked' : ''} aria-label="Selecionar todos os que faltam"></th><th>Código</th><th>Nome no Tiny</th><th class="num">Preço de lista</th><th>Situação</th></tr></thead><tbody>
        ${p.itens.map(i => `<tr><td class="c-chk">${i.situacao === 'falta' ? `<input type="checkbox" data-cod="${esc(i.codigo)}" ${st.marcados.has(i.codigo) ? 'checked' : ''}>` : ''}</td>
          <td><b>${esc(i.codigo)}</b></td><td>${esc(i.descricao)}</td><td class="num">${i.preco ? brl(i.preco) : '<span class="err">sem preço</span>'}${i.preco > 0 && i.preco < 1 && i.situacao === 'falta' ? '<br><span class="err">Confira o preço</span>' : ''}</td><td>${SIT[i.situacao] || esc(i.situacao)}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="hint">Fiscal: NCM ${esc(p.fiscal.ncm)}, origem ${esc(p.fiscal.origem)}, unidade ${esc(p.fiscal.unidade)}.</p>`;
  }

  async function comparar() {
    const b = mount.querySelector('[data-t="comparar"]'); if (b) { b.disabled = true; b.textContent = 'Comparando…'; }
    const r = await api(`${ROTA}?r=tiny-produtos`);
    if (sessaoExpirou(r)) return;
    if (b) { b.disabled = false; b.textContent = 'Comparar com o Tiny'; }
    if (!r.ok) { toast(r.data.error || 'Erro ao comparar.', 'err'); if (r.data.codigo === 'reconectar') carregar(); return; }
    st.prev = r.data;
    st.marcados = new Set(r.data.itens.filter(i => i.situacao === 'falta' && i.preco >= 1).map(i => i.codigo));
    renderPrevia();
  }

  async function cadastrar(codigos) {
    if (!codigos.length || st.rodando) return;
    st.rodando = true; renderPrevia();
    const fila = [...codigos], total = fila.length;
    let feitos = 0, erros = 0;
    const prog = () => { const el = $('#tnProg'); if (el) el.textContent = `${feitos + erros} de ${total}${erros ? `, ${erros} com erro` : ''}…`; };
    prog();
    while (fila.length) {
      const lote = fila.splice(0, st.prev.lote || 5);
      const r = await api(`${ROTA}?r=tiny-produtos`, { method: 'POST', body: { codigos: lote } });
      if (sessaoExpirou(r)) { st.rodando = false; return; }
      if (!r.ok) { toast(r.data.error || 'Erro ao cadastrar.', 'err'); break; }
      const res = r.data.resultados || [];
      if (!res.length) break;
      let pausa = 0;
      for (const x of res) {
        if (x.ok) { feitos++; st.marcados.delete(x.codigo); st.log.push({ ok: true, txt: `${x.codigo}: ${x.jaExistia ? 'já estava no Tiny' : 'cadastrado'}` }); }
        else if (/Limite de chamadas/.test(x.erro || '')) { pausa = (Number((x.erro.match(/(\d+) segundos/) || [])[1]) || 60) + 2; }
        else { erros++; st.log.push({ ok: false, txt: `${x.codigo}: ${x.erro}` }); if (/Reconectar/.test(x.erro || '')) { fila.length = 0; } }
      }
      // o que não foi tentado volta para a fila (limite do Tiny)
      const tentados = new Set(res.filter(x => x.ok || !/Limite de chamadas/.test(x.erro || '')).map(x => x.codigo));
      fila.unshift(...lote.filter(c => !tentados.has(c)));
      prog();
      if (pausa) { const el = $('#tnProg'); if (el) el.textContent = `Limite do Tiny: aguardando ${pausa} s para continuar…`; await espera(pausa * 1000); }
    }
    st.rodando = false;
    toast(erros ? `${feitos} cadastrados, ${erros} com erro.` : `${feitos} ${feitos === 1 ? 'produto cadastrado' : 'produtos cadastrados'} no Tiny.`, erros ? 'err' : 'ok');
    await comparar();
    onMudou();
  }

  mount.addEventListener('change', e => {
    if (e.target.id === 'tnTodos') {
      const faltam = st.prev.itens.filter(i => i.situacao === 'falta' && i.preco >= 1).map(i => i.codigo);
      st.marcados = e.target.checked ? new Set(faltam) : new Set();
      renderPrevia(); return;
    }
    const c = e.target.closest('[data-cod]'); if (!c) return;
    if (c.checked) st.marcados.add(c.dataset.cod); else st.marcados.delete(c.dataset.cod);
    renderPrevia();
  });

  mount.addEventListener('click', async e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    const t = b.dataset.t;
    if (t === 'conectar') {
      b.disabled = true;
      const r = await api(`${ROTA}?r=tiny-conectar`, { method: 'POST', body: {} });
      if (sessaoExpirou(r)) return;
      if (!r.ok) { b.disabled = false; return toast(r.data.error || 'Erro ao conectar.', 'err'); }
      location.href = r.data.url;
    } else if (t === 'testar') {
      b.disabled = true; b.textContent = 'Testando…';
      const r = await api(`${ROTA}?r=tiny-testar`, { method: 'POST', body: {} });
      if (sessaoExpirou(r)) return;
      if (!r.ok) { toast(r.data.error || 'O Tiny não respondeu.', 'err'); return carregar(); }
      st.s = r.data; render(); toast('Conexão com o Tiny funcionando.', 'ok');
    } else if (t === 'desconectar') {
      if (!confirm('Desconectar o Tiny? O painel para de enviar pedidos até conectar de novo.')) return;
      const r = await api(`${ROTA}?r=tiny-desconectar`, { method: 'POST', body: {} });
      if (sessaoExpirou(r)) return;
      if (!r.ok) return toast(r.data.error || 'Erro ao desconectar.', 'err');
      st.s = r.data; st.prev = null; render(); toast('Tiny desconectado.'); onMudou();
    } else if (t === 'fiscal') {
      const r = await api(`${ROTA}?r=tiny`, { method: 'PUT', body: { ncm: $('#tnNcm').value, origem: $('#tnOrigem').value, unidade: $('#tnUn').value } });
      if (sessaoExpirou(r)) return;
      if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
      st.s = r.data; render(); toast('Dados fiscais salvos.', 'ok');
      if (st.prev) comparar();
    } else if (t === 'vendas') {
      const liga = $('#tnPedAuto').checked && !st.cfg.pedidosAtivo, ligaC = $('#tnContas').checked && !st.cfg.contasAtivo;
      if (liga && !confirm('Ligar o envio automático de pedidos? A partir de agora, toda venda que chegar em Sinal pago vai para o Tiny como pedido aprovado (sem nota).')) return;
      if (ligaC && !confirm('Ligar o lançamento das contas a receber? A partir de agora, cada pagamento confirmado vira uma conta já recebida no Tiny.')) return;
      const r = await api(`${ROTA}?r=tiny-vendas`, { method: 'PUT', body: {
        pedidosAtivo: $('#tnPedAuto').checked, contasAtivo: $('#tnContas').checked, frete: $('#tnFrete').value, enviarEmail: $('#tnEmail').value === '1',
        formaPix: $('#tnFPix').value || null, formaCartao: $('#tnFCartao').value || null, categoria: $('#tnCat').value || null,
      } });
      if (sessaoExpirou(r)) return;
      if (!r.ok) return toast(r.data.error || 'Erro ao salvar.', 'err');
      st.cfg = r.data; renderVendas(); toast('Pedidos e contas salvos.', 'ok');
    } else if (t === 'comparar') comparar();
    else if (t === 'um') { const c = st.prev.itens.find(i => i.situacao === 'falta' && i.preco >= 1); if (c) cadastrar([c.codigo]); }
    else if (t === 'todos') {
      const lista = st.prev.itens.filter(i => st.marcados.has(i.codigo)).map(i => i.codigo);
      if (!confirm(`Cadastrar ${lista.length} ${lista.length === 1 ? 'produto' : 'produtos'} no Tiny? Produtos que já existirem lá não são duplicados.`)) return;
      cadastrar(lista);
    }
  });

  return { carregar };
}
