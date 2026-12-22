/* Volta do login do Tiny (OAuth): entrega o código ao servidor, que troca pelos tokens.
   O código é de uso único e sai da barra de endereço na hora. */
const q = new URLSearchParams(location.search);
const code = q.get('code') || '', state = q.get('state') || '', erro = q.get('error') || '';
history.replaceState(null, '', location.pathname);
const $ = id => document.getElementById(id);
const fim = (titulo, msg, ok) => {
  $('trTitulo').textContent = titulo; $('trMsg').textContent = msg; $('trVoltar').hidden = false;
  if (ok) setTimeout(() => location.replace('/admin/#parametros'), 1500);
};
(async () => {
  if (erro || !code) return fim('Conexão não concluída', erro === 'access_denied' ? 'A autorização foi recusada no Tiny.' : 'O Tiny não enviou a autorização. Tente conectar de novo.', false);
  let res, data = {};
  try {
    res = await fetch('/api/admin/comercial?r=tiny-retorno', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'x-capsbr-admin': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    });
    data = await res.json().catch(() => ({}));
  } catch { return fim('Sem conexão', 'Não foi possível falar com o painel. Tente de novo.', false); }
  if (res.status === 401) return fim('Entre no painel primeiro', 'Sua sessão do painel expirou. Entre de novo e clique em Conectar ao Tiny.', false);
  if (!res.ok) return fim('Conexão não concluída', data.error || 'Tente conectar de novo.', false);
  const nome = data.conta && (data.conta.fantasia || data.conta.razaoSocial);
  fim('Tiny conectado', nome ? `Conta ${nome} ligada ao painel. Voltando…` : 'Conta ligada ao painel. Voltando…', true);
})();
