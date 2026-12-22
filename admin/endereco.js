/* CapsBR · endereço do cliente na venda (Admin e área do vendedor)
   A nota fiscal exige o endereço. O CEP preenche rua, bairro, cidade e UF
   pelo ViaCEP, direto do navegador (só o CEP sai daqui). */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
const CAMPOS = ['cep', 'logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'uf'];

/** campos do endereço; p = prefixo dos ids (ex.: 'vd' ou 'va') */
export function enderecoHTML(p, e = {}, ie = '', { disabled = false } = {}) {
  e = e || {};
  const d = disabled ? 'disabled' : '';
  const campo = (k, rotulo, attrs = '', cls = '') => `<label class="field end-${k} ${cls}"><span>${rotulo}</span><input type="text" id="${p}End_${k}" value="${esc(e[k] || '')}" autocomplete="off" ${attrs} ${d}></label>`;
  return `<div class="end-grid">
    ${campo('cep', 'CEP', 'inputmode="numeric" maxlength="9" placeholder="00000-000"')}
    ${campo('logradouro', 'Rua ou avenida', 'maxlength="120"')}
    ${campo('numero', 'Número', 'maxlength="20"')}
    ${campo('complemento', 'Complemento <em class="opt">opcional</em>', 'maxlength="60"')}
    ${campo('bairro', 'Bairro', 'maxlength="60"')}
    ${campo('cidade', 'Cidade', 'maxlength="60"')}
    <label class="field end-uf"><span>UF</span><select id="${p}End_uf" ${d}><option value=""></option>${UFS.map(u => `<option ${e.uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
    <label class="field end-ie"><span>Inscrição estadual <em class="opt">se tiver</em></span><input type="text" id="${p}End_ie" value="${esc(ie || '')}" maxlength="20" placeholder="Só números ou ISENTO" autocomplete="off" ${d}></label>
  </div>
  <p class="help end-msg" id="${p}End_msg" hidden></p>`;
}

/** lê os campos; devolve { endereco, ie } */
export function lerEndereco(root, p) {
  const v = k => { const el = root.querySelector(`#${p}End_${k}`); return el ? el.value.trim() : ''; };
  const endereco = {};
  for (const k of CAMPOS) endereco[k] = v(k);
  return { endereco: Object.values(endereco).some(Boolean) ? endereco : null, ie: v('ie') };
}

/** liga o preenchimento pelo CEP (uma vez por raiz) */
export function ligarCep(root, p) {
  if (root.dataset.cepLigado === p) return;
  root.dataset.cepLigado = p;
  root.addEventListener('input', e => {
    const el = e.target;
    if (el.id !== `${p}End_cep`) return;
    const d = el.value.replace(/\D/g, '').slice(0, 8);
    const fmt = d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
    if (el.value !== fmt) el.value = fmt;
    if (d.length === 8 && el.dataset.buscado !== d) { el.dataset.buscado = d; buscarCep(root, p, d); }
  });
}

async function buscarCep(root, p, cep) {
  const msg = root.querySelector(`#${p}End_msg`);
  const set = (k, val) => { const el = root.querySelector(`#${p}End_${k}`); if (el && val && !el.value.trim()) el.value = val; };
  const avisa = t => { if (msg) { msg.textContent = t; msg.hidden = !t; } };
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    clearTimeout(t);
    const j = await r.json();
    if (j.erro) return avisa('CEP não encontrado. Preencha o endereço à mão.');
    // CEP novo: troca os campos que vieram do CEP anterior
    for (const k of ['logradouro', 'bairro', 'cidade']) { const el = root.querySelector(`#${p}End_${k}`); if (el && el.dataset.doCep === '1') el.value = ''; }
    set('logradouro', j.logradouro); set('bairro', j.bairro); set('cidade', j.localidade);
    for (const k of ['logradouro', 'bairro', 'cidade']) { const el = root.querySelector(`#${p}End_${k}`); if (el) el.dataset.doCep = '1'; }
    const uf = root.querySelector(`#${p}End_uf`); if (uf && j.uf) uf.value = j.uf;
    avisa('');
    const num = root.querySelector(`#${p}End_numero`); if (num && !num.value) num.focus();
  } catch { avisa('Não foi possível buscar o CEP agora. Preencha o endereço à mão.'); }
}

/** texto curto para listas: "Rua X, 100, Centro, Caxias do Sul/RS" */
export function enderecoTexto(e) {
  if (!e) return '';
  const rua = [e.logradouro, e.numero].filter(Boolean).join(', ');
  const cid = [e.cidade, e.uf].filter(Boolean).join('/');
  return [rua, e.complemento, e.bairro, cid, e.cep].filter(Boolean).join(' · ');
}
