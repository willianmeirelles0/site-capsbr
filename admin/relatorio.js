/* CapsBR · relatórios no navegador (Admin e área do vendedor)
   CSV para Excel (separador ";", UTF-8 com BOM) e página de impressão para salvar em PDF.
   Tudo é gerado no navegador a partir do que a tela já recebeu; nada vai para outro serviço. */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function celula(c) {
  if (c == null) return '';
  if (typeof c === 'number') return Number.isInteger(c) ? String(c) : c.toFixed(2).replace('.', ',');
  let s = String(c);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // evita fórmula ao abrir no Excel
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const csv = linhas => '﻿' + linhas.map(l => l.map(celula).join(';')).join('\r\n');

function baixar(nome, conteudo, tipo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  a.download = nome;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
export const baixarCSV = (nome, linhas) => baixar(nome, csv(linhas), 'text/csv;charset=utf-8');
export const baixarJSON = (nome, obj) => baixar(nome, JSON.stringify(obj, null, 2), 'application/json');
export const hojeArquivo = () => new Date().toLocaleDateString('en-CA');

/** abre uma página limpa para imprimir ou salvar em PDF. html já deve vir escapado. */
export function imprimir({ titulo, subtitulo = '', html }) {
  const w = window.open('', '_blank');
  if (!w) return false;
  const logo = `${location.origin}/assets/img/capsbr-logo-header.svg`;
  w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)} · CapsBR</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  *{box-sizing:border-box}
  body{font:13px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#16201e;margin:0;padding:32px;background:#fff}
  header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;border-bottom:2px solid #14483f;padding-bottom:14px;margin-bottom:18px}
  header img{height:28px}
  h1{font-size:20px;margin:0 0 4px}
  h2{font-size:14px;margin:22px 0 8px;color:#14483f}
  .sub{color:#6b716e;font-size:12.5px}
  table{width:100%;border-collapse:collapse;margin-top:6px}
  th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b716e;border-bottom:1px solid #d9d4ca;padding:6px 8px}
  td{border-bottom:1px solid #eee9df;padding:6px 8px;vertical-align:top}
  .num{text-align:right;white-space:nowrap}
  .neg{color:#b42318}
  .tot td{font-weight:700;border-top:1px solid #16201e}
  .cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:8px 0}
  .cards div{border:1px solid #e6e1d8;border-radius:10px;padding:10px 12px}
  .cards span{display:block;font-size:11px;color:#6b716e;font-weight:600}
  .cards b{font-size:16px}
  .nota{font-size:12px;color:#3d4542;margin:8px 0}
  .ass{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:60px}
  .ass div{border-top:1px solid #16201e;padding-top:6px;text-align:center;font-size:12px}
  .acao{position:fixed;bottom:14px;right:14px}
  .acao button{font:inherit;font-weight:600;padding:8px 14px;border-radius:999px;border:0;background:#14483f;color:#fff;cursor:pointer}
  footer{margin-top:28px;font-size:11px;color:#9aa09d}
  @media print{.acao{display:none} body{padding:0} @page{margin:16mm}}
</style></head><body>
<div class="acao"><button type="button">Imprimir ou salvar PDF</button></div>
<header><div><h1>${esc(titulo)}</h1>${subtitulo ? `<div class="sub">${esc(subtitulo)}</div>` : ''}</div><img src="${esc(logo)}" alt="CapsBR"></header>
${html}
<footer>Gerado em ${esc(new Date().toLocaleString('pt-BR'))} · CapsBR</footer>
</body></html>`);
  w.document.close();
  const b = w.document.querySelector('.acao button');
  if (b) b.addEventListener('click', () => w.print());
  w.focus();
  setTimeout(() => { try { w.print(); } catch { } }, 400);
  return true;
}
export { esc };

/* ---------- extrato de comissões (mesmo formato para Admin e vendedor) ---------- */
export const brl = n => 'R$ ' + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export const dBR = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
const SIT_EX = { liberada: 'Liberada', paga: 'Paga', debito: 'Débito' };
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** atalhos de período: tudo, mes, ant (mês passado), ano */
export function periodo(p) {
  const h = new Date();
  if (p === 'mes') return { de: ymd(new Date(h.getFullYear(), h.getMonth(), 1)), ate: ymd(new Date(h.getFullYear(), h.getMonth() + 1, 0)) };
  if (p === 'ant') return { de: ymd(new Date(h.getFullYear(), h.getMonth() - 1, 1)), ate: ymd(new Date(h.getFullYear(), h.getMonth(), 0)) };
  if (p === 'ano') return { de: `${h.getFullYear()}-01-01`, ate: `${h.getFullYear()}-12-31` };
  return { de: '', ate: '' };
}
export const periodoTxt = e => (e.de || e.ate ? `Período: ${e.de ? dBR(e.de) : 'início'} a ${e.ate ? dBR(e.ate) : 'hoje'}` : 'Período: todo o histórico');
export function extratoCSV(e) {
  const rows = [['Data', 'Descrição', 'Valor', 'Saldo', 'Pagamento até', 'Situação']];
  if (e.de) rows.push([dBR(e.de), 'Saldo anterior', '', e.saldoInicial, '', '']);
  for (const l of e.linhas) rows.push([dBR(l.data), l.descricao + (l.obs ? ` (${l.obs})` : ''), l.valor, l.saldo, l.pagarAte ? dBR(l.pagarAte) : '', l.tipo === 'pagamento' ? 'Pagamento' : SIT_EX[l.situacao] || '']);
  rows.push(['', 'Saldo final', '', e.saldoFinal, '', '']);
  if (e.previstas && e.previstas.length) {
    rows.push([], ['', 'Comissões previstas (vendas em andamento, ainda fora do saldo)', '', '', '', '']);
    for (const p of e.previstas) rows.push(['', `Venda para ${p.cliente || 'cliente'}`, p.valor, '', '', 'Prevista']);
  }
  return rows;
}
/** HTML (já escapado) do extrato para a página de impressão */
export function extratoHtml(e, { previstas = true } = {}) {
  const t = e.totais;
  return `<div class="cards">
      <div><span>Saldo anterior</span><b>${brl(e.saldoInicial)}</b></div>
      <div><span>Créditos</span><b>${brl(t.creditos)}</b></div>
      <div><span>Débitos e pagamentos</span><b>${brl(t.debitos + t.pagamentos)}</b></div>
      <div><span>Saldo final</span><b class="${e.saldoFinal < 0 ? 'neg' : ''}">${brl(e.saldoFinal)}</b></div>
    </div>
    <p class="nota">Saldo positivo: valor que a CapsBR tem a pagar ao vendedor. Saldo negativo: débito do vendedor, descontado dos próximos pagamentos.</p>
    <table><thead><tr><th>Data</th><th>Descrição</th><th class="num">Valor</th><th class="num">Saldo</th><th>Pagamento até</th></tr></thead><tbody>
      ${e.de ? `<tr><td>${esc(dBR(e.de))}</td><td>Saldo anterior</td><td></td><td class="num">${brl(e.saldoInicial)}</td><td></td></tr>` : ''}
      ${e.linhas.map(l => `<tr><td>${esc(dBR(l.data))}</td><td>${esc(l.descricao)}${l.obs ? ` <span class="sub">(${esc(l.obs)})</span>` : ''}</td><td class="num ${l.valor < 0 ? 'neg' : ''}">${brl(l.valor)}</td><td class="num ${l.saldo < 0 ? 'neg' : ''}">${brl(l.saldo)}</td><td>${l.pagarAte ? esc(dBR(l.pagarAte)) : ''}</td></tr>`).join('') || '<tr><td colspan="5">Nenhuma movimentação no período.</td></tr>'}
      <tr class="tot"><td></td><td>Saldo final</td><td></td><td class="num">${brl(e.saldoFinal)}</td><td></td></tr>
    </tbody></table>
    ${previstas && e.previstas && e.previstas.length ? `<h2>Comissões previstas</h2><p class="nota">Vendas em andamento. Entram no saldo quando a venda for quitada.</p>
      <table><thead><tr><th>Venda</th><th class="num">Comissão prevista</th></tr></thead><tbody>
      ${e.previstas.map(p => `<tr><td>${esc(p.cliente || 'cliente')}</td><td class="num">${brl(p.valor)}</td></tr>`).join('')}
      <tr class="tot"><td>Total previsto</td><td class="num">${brl(t.previstas)}</td></tr></tbody></table>` : ''}`;
}
